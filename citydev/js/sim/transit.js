// Transit (SPEC §5.3, §5.4, §12.1): the network, frequency-based path costs, and the vehicles that actually run.
//
// Network: stops, lines, and each line's services (a path with ordered stops, run in one or both directions;
// a bus route's two directions are one-way services, oneWay 'out' and 'back', as they may use different streets).
// It is append-only while the game runs: stops, lines and services keep their index for good, and a line that
// is changed or removed is retired (no more departures, no longer offered) and, if changed, added again as a
// new line. So trip legs, vehicles and waiting riders can hold indices across edits.
//
// Path costs (generalized minutes: waits count 2×, walks 2× (1.5× in dense areas, walkWeights), time on a train
// 0.9× (subway, LRT, GO; buses and streetcars 1×), 5 min per boarding) between every pair of stops,
// for one kind of day and service period, from a round-based search: round k finds the cheapest way to each
// stop with k boardings, scanning each route touched from the first stop improved in the round before, with
// chained walks of up to TRANSFER_WALK_M between stops after each round. Waits are half the period's average
// headway. Only the costs are kept (Uint16, tenths of a minute); a trip's legs are rebuilt from them when it is
// chosen. Built in slices, five times a day and after each edit.
//
// Vehicles leave each terminal on the headway implied by the line's trips per hour, stop at every stop, let
// riders off, and take on whoever is waiting until they are full. Run times are a cruise speed and a dwell per
// mode, or the streets' congested times for buses and streetcars.
//
// At the last stop a vehicle turns around: it waits at the start of the opposite direction (the other direction
// of its service, the other one-way service of a bus route, or its own start on a loop) for a layover, then
// leaves on the next departure there. A departure with no vehicle ready takes a new one from the depot; vehicles
// with no departure coming go back to the depot. So the vehicles on the road settle at what the timetable needs.
//
// Buses and streetcars on streets run live (SPEC §12.2 M4 stage 7): each leg is worked out as the vehicle reaches
// a stop, from the congestion at that time, a random factor, and the real traffic signals it meets (signalPlan);
// it dwells by the people getting on and off; it waits at timepoints if early. Their timetable is padded
// (PADDING), and a line runs only its buses: with none ready and none spare, a departure leaves late. So
// lateness carries over from trip to trip, and bunching emerges.

import { dateOf } from './calendar.js';

export const MODE = {
  subway: { cruiseKmh: 40, dwellMin: 0.5, accessM: 1200, label: 'train' },
  lrt: { cruiseKmh: 28, dwellMin: 0.4, accessM: 1000, label: 'train' },
  // Streetcars and buses on streets run at the congested road speed (see profileOf) when their streets are known;
  // cruiseKmh is the fallback.
  streetcar: { cruiseKmh: 16, dwellMin: 0.35, accessM: 600, label: 'streetcar', road: { maxKmh: 50, accelMin: 0.25 } },
  regional: { cruiseKmh: 70, dwellMin: 1, accessM: 1500, label: 'train' },
  bus: { cruiseKmh: 20, dwellMin: 0.3, accessM: 500, label: 'bus', road: { maxKmh: 60, accelMin: 0.25 } },
};
export const WALK_M_PER_MIN = 80;
const ROAD_CRUISE = 0.85; // share of the speed limit kept between stops (signals, merging, pulling out)
const DEFAULT_KMH = 40; // streets with no speed limit in the data
export const PADDING = { tight: 1.05, normal: 1.12, generous: 1.25 }; // scheduled ÷ expected run time
// Random variation of driving times (log-normal, 1 sd): the street's traffic today against its usual for the hour
// (per line and hour, shared by its vehicles), the trip (driver, loads), and each leg (signals, merging).
const VARY = { hour: 0.12, trip: 0.08, leg: 0.15 };
const INCIDENT = { chance: 0.01, min: 2, max: 8 }; // per leg: a blocked lane, a slow boarding, a breakdown ahead
const DWELL = { base: 0.15, boardSec: 3, alightSec: 1.5, min: 0.3, max: 3 }; // minutes, or seconds a person
const TIMEPOINT_EVERY = 5; // every fifth stop (and every station) is a timepoint: early vehicles wait there
export const ON_TIME = [-1, 5]; // minutes early and late that count as on time (TTC's standard)
const BUNCHED = 0.25; // a vehicle this share of the headway or less behind the one ahead is bunched
export const LATE_MIN = 5; // late enough to show
const STARTUP_MIN = 3 / 60; // getting going again after a red light
const LOST_SEC = 4; // amber and all-red between the two greens of a signal
const WAVE_MS = 40 / 3.6; // signals along an arterial are timed for this speed towards downtown
const DOWNTOWN = [-79.383, 43.652];
const SERVICE_TO_ROAD = [3, 0, 1, 2, 3]; // service period -> road period (roads.js PERIODS)
// Streetcars on their own right-of-way (Harbourfront, Spadina, St. Clair): no car traffic in their way.
const OWN_WAY = new Set(['509', '510', '512']);
export const DETOUR = 1.3; // street distance per straight-line metre
// Generalized minutes per real minute: walking (2× in sparse areas, 1.5× in dense ones: walkWeights), waiting, time
// on board a train (subway, LRT, GO; buses and streetcars 1×), plus minutes per boarding.
export const WEIGHT = { walk: 2, walkDense: 1.5, wait: 2, rail: 0.9, transfer: 5 };
// Crowding (SPEC §5.4), learned per route stop, kind of day and service period from the last time that period ran:
// time on board counts more as a vehicle fills (×1 up to `seatedLoad` of its capacity, × `fullRide` when full: tested 1.25, 1.5 and 2, SPEC §11.2), and
// being left on the platform adds that many headways of waiting (counted at the wait weight). `learn`: weight of
// each new day in what is known.
export const CROWD = { seatedLoad: 0.5, fullRide: 1.5, learn: 0.5 };
export const crowdRide = (load) => 1 + (CROWD.fullRide - 1) * Math.min(1, Math.max(0, (load - CROWD.seatedLoad) / (1 - CROWD.seatedLoad)));
export const WALK_DENSE = [5000, 15000]; // residents + jobs per km² where walking starts to count less, and 1×
const RAIL_RIDE = new Set(['subway', 'lrt', 'regional']);
const HEX_KM2 = (Math.sqrt(3) / 2) * 0.25; // a zone: a hexagon 0.5 km across the flats

// How much walking counts in each zone, by its density, and at any point (the nearest zone centre; outside the
// city, the sparse weight): {zone: Float32Array, at(x, y)} with x, y in metres (lon × kx, lat × ky).
export function walkWeights(city) {
  const [lo, hi] = WALK_DENSE;
  const zone = Float32Array.from(city.zones.residents, (r, z) => {
    const d = (r + city.zones.jobsTotal[z]) / HEX_KM2;
    const t = Math.min(1, Math.max(0, (d - lo) / (hi - lo)));
    return WEIGHT.walk + (WEIGHT.walkDense - WEIGHT.walk) * t;
  });
  const grid = new Map();
  for (let z = 0; z < city.nz; z++) {
    const k = `${Math.floor(city.zx[z] / GRID_M)},${Math.floor(city.zy[z] / GRID_M)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(z);
  }
  const at = (x, y) => {
    const gx = Math.floor(x / GRID_M);
    const gy = Math.floor(y / GRID_M);
    let best = -1;
    let bestM = 400; // past this from any zone centre: outside the city
    for (let i = gx - 1; i <= gx + 1; i++) {
      for (let j = gy - 1; j <= gy + 1; j++) {
        for (const z of grid.get(`${i},${j}`) || []) {
          const m = Math.hypot(city.zx[z] - x, city.zy[z] - y);
          if (m < bestM) { best = z; bestM = m; }
        }
      }
    }
    return best < 0 ? WEIGHT.walk : zone[best];
  };
  return { zone, at };
}
const TRANSFER_WALK_M = 300;
const NEAREST_ACCESS = 8; // stops considered at each end of a trip
const GRID_M = 500;
const ROUNDS = 5; // most boardings a path may have
const SOURCES_PER_STEP = 8; // path search: stops per background step
export const NO_PATH = 65535;

// Service periods (SPEC §6.2): path costs use each line's average frequency over the period.
export const SERVICE_PERIODS = [
  { id: 'night', label: 'Night', from: 0, to: 6 },
  { id: 'am', label: 'Morning rush', from: 6, to: 10 },
  { id: 'midday', label: 'Midday', from: 10, to: 15 },
  { id: 'pm', label: 'Evening rush', from: 15, to: 19 },
  { id: 'evening', label: 'Evening', from: 19, to: 24 },
];
export const servicePeriodOf = (hour) => (hour < 6 ? 0 : hour < 10 ? 1 : hour < 15 ? 2 : hour < 19 ? 3 : 4);

export const kindOf = (minute) => {
  const dow = dateOf(minute).dow;
  return dow === 0 ? 'sunday' : dow === 6 ? 'saturday' : 'weekday';
};

// The network from rail.json (and any player lines, same format: see addLines).
// walkAt(x, y): how much walking counts there (walkWeights().at), for walks between stops.
export function buildNetwork(rail, kx, ky, walkAt = () => WEIGHT.walk) {
  const net = {
    kx, ky, stops: [], stopIndex: new Map(), info: new Map(), lines: [], services: [], dirRefs: [], routeStops: 0,
    version: 0, walkAt,
  };
  for (const s of [...rail.stations, ...rail.stops]) net.info.set(s.id, s);
  for (const l of rail.lines) addLine(net, l);
  finalize(net);
  return net;
}

// Replace the player's lines (a full list, rail.json line format plus `stops` for new stop definitions):
// unchanged lines stay, changed ones are retired and added again, missing ones are retired. A line is known by
// its `key` (default its id): the open pieces of a line closed for works share its id, so its numbers stay
// together. `suspend`: ids of the city's own lines out of service (closed for works, their pieces among the
// defs); a city line no longer listed runs again.
// Returns {added: [service indices], retired: [service indices]}.
export function setPlayerLines(net, defs, suspend = []) {
  const added = [];
  const retired = [];
  const keep = new Set();
  for (const def of defs) {
    for (const s of def.stops ?? []) if (!net.info.has(s.id)) net.info.set(s.id, s);
    const key = def.key ?? def.id;
    const hash = JSON.stringify([def.mode, def.vehicle, def.tripsPerHour, def.services]);
    const cur = net.lines.find((l) => l.player && !l.retired && l.key === key);
    if (cur && cur.hash === hash) { keep.add(cur); Object.assign(cur, { name: def.name, colour: def.colour }); continue; }
    const li = addLine(net, def, hash);
    net.lines[li].key = key;
    keep.add(net.lines[li]);
    added.push(...net.lines[li].services);
  }
  for (const l of net.lines) {
    if (l.player) continue;
    const off = suspend.includes(l.id);
    if (off === l.retired) continue;
    l.retired = off;
    for (const v of l.services) {
      net.services[v].retired = off;
      (off ? retired : added).push(v);
    }
  }
  for (const l of net.lines) {
    if (!l.player || l.retired || keep.has(l)) continue;
    l.retired = true;
    for (const v of l.services) { net.services[v].retired = true; retired.push(v); }
  }
  finalize(net);
  return { added, retired };
}

function addLine(net, l, hash = null) {
  const { kx, ky } = net;
  const li = net.lines.length;
  const line = {
    id: l.id, name: l.name, mode: l.mode, colour: l.colour, cap: l.vehicle.capacity, player: hash !== null, hash,
    retired: false, services: [], pad: PADDING[l.padding] ?? PADDING.normal, buses: l.buses ?? null,
    tph: l.tripsPerHour ?? { weekday: l.weekdayTripsPerHour, saturday: l.weekdayTripsPerHour, sunday: l.weekdayTripsPerHour },
  };
  net.lines.push(line);
  const m = MODE[l.mode];
  for (const sv of l.services) {
    if (sv.stops.length < 2) continue;
    const path = new Float64Array(sv.path.flat());
    const cum = new Float64Array(sv.path.length);
    for (let i = 1; i < sv.path.length; i++) {
      cum[i] = cum[i - 1] + Math.hypot((path[2 * i] - path[2 * i - 2]) * kx, (path[2 * i + 1] - path[2 * i - 1]) * ky);
    }
    const st = sv.stops.map(([id]) => stopOf(net, id));
    const at = sv.stops.map(([, d]) => d);
    const v = net.services.length;
    const road = sv.road ? roadOf(sv.road) : null;
    const dirs = [];
    for (const d of sv.loop || sv.oneWay ? [0] : [0, 1]) {
      const order = st.map((_, k) => k);
      if (d === 1) order.reverse();
      const s = order.map((k) => st[k]);
      const pos = order.map((k) => at[k]);
      const arrive = [0];
      const depart = [0];
      // A leg's minutes: given with the service (`legMin`, outbound order: opened rail lines, railservice.js),
      // else at the mode's speed.
      const n = st.length;
      for (let k = 1; k < s.length; k++) {
        const given = sv.legMin?.[d === 0 ? k - 1 : n - 1 - k];
        arrive.push(depart[k - 1] + (given ?? (Math.abs(pos[k] - pos[k - 1]) / 1000 / m.cruiseKmh) * 60));
        depart.push(arrive[k] + m.dwellMin);
      }
      // node0: this direction's first route stop, a stable key for riders waiting at its stops.
      const dir = { stops: s, pos, arrive, depart, node0: net.routeStops, roadAt: road ? order.map((k) => road.stopAt[k]) : null };
      dirs.push(dir);
      net.routeStops += s.length;
      net.dirRefs.push([v, dirs.length - 1]);
    }
    // The share of the route inside the city (by distance between stops): the player runs, and is paid for,
    // only that part of lines that cross the boundary (GO, UP, Line 1 to Vaughan; SPEC §8).
    let all = 0;
    let inside = 0;
    for (let k = 1; k < st.length; k++) {
      const m = Math.abs(at[k] - at[k - 1]);
      all += m;
      if (!net.stops[st[k]].outside && !net.stops[st[k - 1]].outside) inside += m;
    }
    const service = { line: li, path, cum, loop: sv.loop, oneWay: sv.oneWay ?? null, dirs, share: 1, retired: false, road,
      inCity: all ? inside / all : 1 };
    net.services.push(service);
    if (road) freeProfiles(net, service);
    line.services.push(v);
  }
  // A line's frequency is shared among its services: those running both ways together, and one-way services
  // (a bus route's outbound and inbound, which may use different streets) per direction.
  const group = (v) => net.services[v].oneWay ?? 'both';
  for (const v of line.services) net.services[v].share = 1 / line.services.filter((u) => group(u) === group(v)).length;
  return li;
}

// A service's streets: {edges (street edge ids, in order), ends (metres along at each edge's end), stopAt (each
// stop's metres along, in the service's stop order)}, in its own road coordinates. Its signals are found when
// first needed (roadSignals).
const roadOf = (r) => ({ edges: Int32Array.from(r.edges), ends: Float64Array.from(r.ends), stopAt: Float64Array.from(r.stopAt) });

// Give road-running services their streets after the network is built (streetcars, matched by the worker):
// Map service -> road (see roadOf). Services not in the map keep their timetable.
export function attachRoads(net, roads) {
  for (const [v, r] of roads) {
    const sv = net.services[v];
    sv.road = roadOf(r);
    sv.dirs.forEach((dir, d) => {
      dir.roadAt = d === 0 ? sv.road.stopAt : Float64Array.from(sv.road.stopAt).reverse();
      dir.prof = null;
    });
    freeProfiles(net, sv);
  }
  finalize(net);
}

// Minutes to the end of each of a road's edges for a vehicle of `mode` (ratio: slowdown per street edge, or null
// for free flow).
function roadClock(net, road, mode, ratio) {
  const { len, kmh } = net.streets;
  const max = MODE[mode].road.maxKmh;
  const T = new Float64Array(road.edges.length);
  let t = 0;
  let prev = 0;
  for (let i = 0; i < road.edges.length; i++) {
    const e = road.edges[i];
    const v = Math.min(max, (kmh[e] || DEFAULT_KMH) * ROAD_CRUISE);
    t += ((road.ends[i] - prev) / 1000 / v) * 60 * (ratio ? ratio[e] : 1);
    prev = road.ends[i];
    T[i] = t;
  }
  return T;
}

// Minutes from the road's start to metres x along it, with the expected wait at each signal before x (the road's
// signals must be found first: roadSignals).
function clockAt(road, T, x) {
  const { ends } = road;
  const sig = road.sig;
  let n = 0;
  while (sig && n < sig.m.length && sig.m[n] < x) n++;
  const wait = sig ? sig.cum[n] : 0;
  let lo = 0;
  let hi = ends.length - 1;
  if (x <= 0) return 0;
  if (x >= ends[hi]) return T[hi] + wait;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ends[mid] < x) lo = mid + 1; else hi = mid; }
  const e0 = lo ? ends[lo - 1] : 0;
  const t0 = lo ? T[lo - 1] : 0;
  return t0 + ((T[lo] - t0) * (x - e0)) / (ends[lo] - e0 || 1) + wait;
}

// Arrival and departure minutes at each stop of a direction on its road.
function roadTimes(net, sv, dir, ratio) {
  roadSignals(net, sv.road);
  const mode = net.lines[sv.line].mode;
  const m = MODE[mode];
  const T = roadClock(net, sv.road, mode, ratio);
  const arrive = [0];
  const depart = [0];
  for (let k = 1; k < dir.stops.length; k++) {
    const run = Math.abs(clockAt(sv.road, T, dir.roadAt[k]) - clockAt(sv.road, T, dir.roadAt[k - 1]));
    arrive.push(depart[k - 1] + run + m.road.accelMin);
    depart.push(arrive[k] + m.dwellMin);
  }
  return { arrive, depart };
}

// End-to-end minutes on a road (roadOf's shape, stops at road.stopAt) for vehicles leaving in this period, for the
// route tool's estimates.
export function roadRunMinutes(net, mode, road, kind, period) {
  const r = roadOf(road);
  roadSignals(net, r);
  const rr = net.roadRatio?.(kind, SERVICE_TO_ROAD[period]);
  const T = roadClock(net, r, mode, rr?.ratio ?? null);
  const m = MODE[mode];
  const n = r.stopAt.length;
  return Math.abs(clockAt(r, T, r.stopAt[n - 1]) - clockAt(r, T, r.stopAt[0])) + (n - 1) * m.road.accelMin + Math.max(0, n - 2) * m.dwellMin;
}

// Free-flow times become the default timetable (used when no congestion is known).
function freeProfiles(net, sv) {
  if (!net.streets) return;
  for (const dir of sv.dirs) Object.assign(dir, roadTimes(net, sv, dir, null));
}

// A direction's timetable for vehicles leaving in this kind of day and service period: {arrive, depart}
// (minutes from leaving the first stop). On streets, from the period's congested road times (net.roadRatio,
// set by the worker; cached until those change); otherwise the fixed one.
export function profileOf(net, v, d, kind, period) {
  const sv = net.services[v];
  const dir = sv.dirs[d];
  if (!sv.road || !net.streets || !net.roadRatio) return dir;
  const line = net.lines[sv.line];
  const rp = SERVICE_TO_ROAD[period];
  const rr = OWN_WAY.has(line.id) ? null : net.roadRatio(kind, rp);
  const key = `${kind}:${rp}`;
  const epoch = rr?.epoch ?? 0;
  if (!dir.prof) dir.prof = new Map();
  const hit = dir.prof.get(key);
  if (hit && hit.epoch === epoch) return hit;
  const p = { epoch, ...roadTimes(net, sv, dir, rr?.ratio ?? null) };
  dir.prof.set(key, p);
  return p;
}

// ------------------------------------------------------------------ traffic signals
// Each signalised intersection (a cluster of signals.json's points) gets a fixed plan: a cycle C seconds long by
// the roads crossing there, a green for the major road from `off` (gMaj seconds), LOST_SEC of amber and all-red,
// a green for the minor road (gMin), LOST_SEC again. Offsets put arterials on a green wave towards downtown. A
// pedestrian crossing (or a signal with no crossing road found) gives the road 80% of a 60 s cycle. Returns
// {C, off, gMaj, gMin, ped, majName, majB, x, y (metres), minB, nodeSig: Map node -> cluster, edgeSig: Map edge ->
// [[metres from its a end, cluster], …]}.
export function signalPlan(streets, sig, kx, ky) {
  const E = streets.edges;
  const N = streets.nodes;
  const n = sig.ped.length;
  const P = { C: new Float32Array(n), off: new Float32Array(n), gMaj: new Float32Array(n), gMin: new Float32Array(n),
    ped: Uint8Array.from(sig.ped), majName: new Int32Array(n), majB: new Float32Array(n), minB: new Float32Array(n),
    x: new Float64Array(n), y: new Float64Array(n), nodeSig: new Map(), edgeSig: new Map(), E, N, kx, ky };
  const cand = Array.from({ length: n }, () => []);
  const cnt = new Float64Array(n);
  sig.cluster.forEach((c, i) => {
    let x;
    let y;
    if (sig.nodes[i] >= 0) {
      P.nodeSig.set(sig.nodes[i], c);
      x = N[2 * sig.nodes[i]] / 1e5;
      y = N[2 * sig.nodes[i] + 1] / 1e5;
    } else {
      const k = sig.edges[i];
      if (!P.edgeSig.has(k)) P.edgeSig.set(k, []);
      P.edgeSig.get(k).push([sig.at[i], c]);
      cand[c].push(k);
      const f = Math.min(1, sig.at[i] / (E.len[k] || 1));
      x = (N[2 * E.a[k]] + (N[2 * E.b[k]] - N[2 * E.a[k]]) * f) / 1e5;
      y = (N[2 * E.a[k] + 1] + (N[2 * E.b[k] + 1] - N[2 * E.a[k] + 1]) * f) / 1e5;
    }
    P.x[c] += x * kx;
    P.y[c] += y * ky;
    cnt[c]++;
  });
  for (let k = 0; k < E.a.length; k++) {
    if (E.cls[k] >= 8) continue; // trails
    const ca = P.nodeSig.get(E.a[k]);
    const cb = P.nodeSig.get(E.b[k]);
    if (ca !== undefined) cand[ca].push(k);
    if (cb !== undefined && cb !== ca) cand[cb].push(k);
  }
  const rank = (k) => E.cls[k] * 10 - E.lanes[k];
  const [dx, dy] = [DOWNTOWN[0] * kx, DOWNTOWN[1] * ky];
  for (let c = 0; c < n; c++) {
    P.x[c] /= cnt[c] || 1;
    P.y[c] /= cnt[c] || 1;
    let best = -1;
    for (const k of cand[c]) if (best < 0 || rank(k) < rank(best)) best = k;
    if (best < 0) { P.C[c] = 60; P.gMaj[c] = 0.8 * (60 - 2 * LOST_SEC); P.gMin[c] = 0.2 * (60 - 2 * LOST_SEC); continue; }
    P.majName[c] = E.name[best];
    P.majB[c] = bearingOf(P, best);
    let minor = -1;
    for (const k of cand[c]) {
      if (P.majName[c] && E.name[k] === P.majName[c]) continue;
      if (angleApart(bearingOf(P, k), P.majB[c]) < Math.PI / 5) continue;
      if (minor < 0 || rank(k) < rank(minor)) minor = k;
    }
    let C = 60;
    let share = 0.8;
    if (minor >= 0 && !P.ped[c]) {
      const mc = E.cls[minor];
      [C, share] = mc <= 3 ? [120, 0.55] : mc === 4 ? [100, 0.6] : [80, 0.65];
      P.minB[c] = bearingOf(P, minor);
    } else {
      P.ped[c] = 1;
      P.minB[c] = P.majB[c] + Math.PI / 2;
    }
    P.C[c] = C;
    P.gMaj[c] = share * (C - 2 * LOST_SEC);
    P.gMin[c] = (1 - share) * (C - 2 * LOST_SEC);
    // Green wave: a vehicle going towards downtown at WAVE_MS reaches each signal as its green starts.
    let ux = Math.cos(P.majB[c]);
    let uy = Math.sin(P.majB[c]);
    if ((dx - P.x[c]) * ux + (dy - P.y[c]) * uy < 0) { ux = -ux; uy = -uy; }
    const s = P.x[c] * ux + P.y[c] * uy;
    P.off[c] = (((s / WAVE_MS) % C) + C) % C;
  }
  return P;
}

// A street edge's direction (radians, a to b, in metres), and how far apart two directions are as lines (0–π/2).
function bearingOf(P, k) {
  const { E, N, kx, ky } = P;
  return Math.atan2((N[2 * E.b[k] + 1] - N[2 * E.a[k] + 1]) * ky, (N[2 * E.b[k]] - N[2 * E.a[k]]) * kx);
}
function angleApart(a, b) {
  const d = Math.abs(a - b) % Math.PI;
  return Math.min(d, Math.PI - d);
}

// Which green a vehicle arriving at signal c along street edge k waits for: 0 the major road's, 1 the minor's.
function phaseOf(P, c, k) {
  if (P.ped[c]) return 0;
  if (P.majName[c] && P.E.name[k] === P.majName[c]) return 0;
  return angleApart(bearingOf(P, k), P.majB[c]) < Math.PI / 4 ? 0 : 1;
}

// Minutes a vehicle reaching signal c on green `ph` at game minute t waits (0 on green).
export function signalWait(P, c, ph, t) {
  const C = P.C[c];
  const into0 = (((t * 60 - P.off[c]) % C) + C) % C - (ph ? P.gMaj[c] + LOST_SEC : 0);
  const into = into0 < 0 ? into0 + C : into0;
  const green = ph ? P.gMin[c] : P.gMaj[c];
  return into < green ? 0 : (C - into) / 60 + STARTUP_MIN;
}

// The average of that wait over a cycle, for timetables.
function signalMean(P, c, ph) {
  const C = P.C[c];
  const red = C - (ph ? P.gMin[c] : P.gMaj[c]);
  return (red * red) / (2 * C) / 60 + (red / C) * STARTUP_MIN;
}

// The signals along a road, found once: {m (metres along, ascending), c (cluster), ph and phB (the green
// waited for going forwards and backwards), cum (expected minutes of waiting before each)}. Two signals of one
// intersection in a row count once. Empty when the city has no signal data.
export function roadSignals(net, road) {
  if (road.sig) return road.sig;
  const P = net.signals;
  const out = [];
  if (P) {
    const { E } = P;
    const { edges, ends } = road;
    for (let i = 0; i < edges.length; i++) {
      const k = edges[i];
      const start = i ? ends[i - 1] : 0;
      let endNode = E.b[k];
      if (i + 1 < edges.length) {
        const k2 = edges[i + 1];
        endNode = E.a[k] === E.a[k2] || E.a[k] === E.b[k2] ? E.a[k] : E.b[k];
      } else if (i > 0) {
        const k0 = edges[i - 1];
        endNode = E.a[k] === E.a[k0] || E.a[k] === E.b[k0] ? E.b[k] : E.a[k];
      }
      const ab = endNode === E.b[k];
      for (const [at, c] of P.edgeSig.get(k) ?? []) {
        const f = Math.min(1, at / (E.len[k] || 1));
        const ph = phaseOf(P, c, k);
        out.push([start + (ends[i] - start) * (ab ? f : 1 - f), c, ph, ph]);
      }
      if (i + 1 < edges.length) {
        const c = P.nodeSig.get(endNode);
        if (c !== undefined) out.push([ends[i], c, phaseOf(P, c, k), phaseOf(P, c, edges[i + 1])]);
      }
    }
    out.sort((a, b) => a[0] - b[0]);
  }
  const keep = out.filter((s, i) => !i || s[1] !== out[i - 1][1]);
  const sig = { m: Float64Array.from(keep, (s) => s[0]), c: Int32Array.from(keep, (s) => s[1]),
    ph: Uint8Array.from(keep, (s) => s[2]), phB: Uint8Array.from(keep, (s) => s[3]), cum: new Float64Array(keep.length + 1) };
  keep.forEach((s, i) => { sig.cum[i + 1] = sig.cum[i] + (signalMean(P, s[1], s[2]) + signalMean(P, s[1], s[3])) / 2; });
  road.sig = sig;
  return sig;
}

// Minutes driving a road from metres a to b (a < b), at the given slowdown per street edge.
function driveMin(net, road, mode, ratio, a, b) {
  const { len, kmh } = net.streets;
  const max = MODE[mode].road.maxKmh;
  const { edges, ends } = road;
  let lo = 0;
  let hi = ends.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ends[mid] <= a) lo = mid + 1; else hi = mid; }
  let t = 0;
  for (let i = lo; i < edges.length; i++) {
    const s = i ? ends[i - 1] : 0;
    if (s >= b) break;
    const e = edges[i];
    const over = Math.min(b, ends[i]) - Math.max(a, s);
    if (over > 0) t += (over / 1000 / Math.min(max, (kmh[e] || DEFAULT_KMH) * ROAD_CRUISE)) * 60 * (ratio ? ratio[e] : 1);
  }
  return t;
}

// A leg on the street, live: minutes from metres x0 to x1 along service sv's road, leaving at game minute t —
// driving at the congestion of that time × `noise`, and waiting at each signal met on red.
function legMinutes(net, sv, x0, x1, t, noise) {
  const road = sv.road;
  const line = net.lines[sv.line];
  const sig = roadSignals(net, road);
  const rr = OWN_WAY.has(line.id) ? null
    : net.roadRatio?.(kindOf(t), SERVICE_TO_ROAD[servicePeriodOf(Math.floor(t / 60) % 24)]);
  const ratio = rr?.ratio ?? null;
  const drive = (a, b) => driveMin(net, road, line.mode, ratio, Math.min(a, b), Math.max(a, b)) * noise;
  let at = x0;
  let clock = t;
  const P = net.signals;
  if (P && sig.m.length) {
    const fwd = x1 >= x0;
    // The signals strictly between the two stops, in the order met.
    let i = 0;
    while (i < sig.m.length && sig.m[i] <= Math.min(x0, x1)) i++;
    let j = i;
    while (j < sig.m.length && sig.m[j] < Math.max(x0, x1)) j++;
    for (let n = 0; n < j - i; n++) {
      const s = fwd ? i + n : j - 1 - n;
      clock += drive(at, sig.m[s]);
      at = sig.m[s];
      clock += signalWait(P, sig.c[s], fwd ? sig.ph[s] : sig.phB[s], clock);
    }
  }
  return clock + drive(at, x1) - t;
}

// A street direction's usual run for vehicles leaving at game minute t: {arrive, depart} (minutes from the first
// stop), learned from its vehicles' runs in this kind of day and road period, leaving out time held at
// timepoints; until it has a run, the timetable estimate (profileOf). The padded timetable is this × the line's
// padding, as agencies schedule from observed run times.
function scheduleOf(net, v, d, t) {
  const dir = net.services[v].dirs[d];
  const kind = kindOf(t);
  const p = servicePeriodOf(Math.floor(t / 60) % 24);
  return dir.learned?.get(`${kind}:${SERVICE_TO_ROAD[p]}`) ?? profileOf(net, v, d, kind, p);
}

const LEARN = 0.2; // weight of each new run in the usual run

function learnRun(net, tr) {
  const dir = net.services[tr.v].dirs[tr.d];
  const key = `${kindOf(tr.s0)}:${SERVICE_TO_ROAD[servicePeriodOf(Math.floor(tr.s0 / 60) % 24)]}`;
  dir.learned ??= new Map();
  let L = dir.learned.get(key);
  // The run's own times less what it was held: tr.base, kept as it went.
  const base = tr.base;
  if (!base) return;
  if (!L) {
    L = { arrive: Float64Array.from(base.arrive), depart: Float64Array.from(base.depart) };
    dir.learned.set(key, L);
    return;
  }
  for (let k = 0; k < L.arrive.length; k++) {
    L.arrive[k] += LEARN * (base.arrive[k] - L.arrive[k]);
    L.depart[k] += LEARN * (base.depart[k] - L.depart[k]);
  }
}

// Seeded random numbers, the same for the same inputs (so a reload repeats them): uniform in (0, 1), and a
// log-normal factor with mean 1 and the given sd.
function uniform(a, b, c) {
  let h = (Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663) ^ Math.imul(c | 0, 83492791)) >>> 0;
  h = (Math.imul(h ^ (h >>> 15), 2246822507) + 0x6d2b79f5) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296 + 1e-10;
}
function lognormal(sd, a, b, c) {
  const z = Math.sqrt(-2 * Math.log(uniform(a, b, c))) * Math.cos(2 * Math.PI * uniform(b, c, a));
  return Math.exp(sd * z - (sd * sd) / 2);
}

// The share of a transit trip's riding inside the city, by distance: [0, 1] (1 for a trip with no rides).
export function inCityShare(net, legs) {
  let all = 0;
  let inside = 0;
  for (const l of legs) {
    if (!l.ride) continue;
    const dir = net.services[l.v].dirs[l.d];
    for (let k = l.from + 1; k <= l.to; k++) {
      const m = Math.abs(dir.pos[k] - dir.pos[k - 1]);
      all += m;
      if (!net.stops[dir.stops[k]].outside && !net.stops[dir.stops[k - 1]].outside) inside += m;
    }
  }
  return all ? inside / all : 1;
}

function stopOf(net, id) {
  if (!net.stopIndex.has(id)) {
    const s = net.info.get(id);
    if (!s) throw new Error(`unknown stop ${id}`);
    net.stopIndex.set(id, net.stops.length);
    net.stops.push({ id, name: s.name, lon: s.lon, lat: s.lat, x: s.lon * net.kx, y: s.lat * net.ky,
      outside: s.outside ?? s.inCity === false, accessM: 0, lines: [] });
  }
  return net.stopIndex.get(id);
}

// Derived structures over the active lines: stop catchments, the stop grid, walks between stops, and flat route
// arrays for the path search. Rebuilt after every change (new arrays, so a search in progress keeps its own).
function finalize(net) {
  const { stops, services } = net;
  const S = stops.length;
  for (const s of stops) { s.lines = []; s.accessM = 0; s.walkW ??= net.walkAt(s.x, s.y); }
  for (const v of services) {
    if (v.retired) continue;
    const m = MODE[net.lines[v.line].mode];
    for (const s of v.dirs[0].stops) {
      if (!stops[s].lines.includes(v.line)) stops[s].lines.push(v.line);
      stops[s].accessM = Math.max(stops[s].accessM, m.accessM);
    }
  }
  const grid = new Map();
  stops.forEach((s, i) => {
    if (!s.lines.length) return;
    const key = `${Math.floor(s.x / GRID_M)},${Math.floor(s.y / GRID_M)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(i);
  });
  // Walks between active stops, chained by the search: [to, cost] pairs per stop.
  const w0 = new Int32Array(S + 1);
  const W = [];
  for (let a = 0; a < S; a++) {
    const s = stops[a];
    if (s.lines.length) {
      const gx = Math.floor(s.x / GRID_M);
      const gy = Math.floor(s.y / GRID_M);
      for (let i = gx - 1; i <= gx + 1; i++) {
        for (let j = gy - 1; j <= gy + 1; j++) {
          for (const b of grid.get(`${i},${j}`) || []) {
            if (b === a) continue;
            const m = Math.hypot(stops[b].x - s.x, stops[b].y - s.y);
            if (m < TRANSFER_WALK_M) W.push(b, s.walkW * (1 + (DETOUR * m) / WALK_M_PER_MIN));
          }
        }
      }
    }
    w0[a + 1] = W.length / 2;
  }
  // Route directions as flat arrays, and per stop the (route, position) pairs where a vehicle can be boarded.
  const nR = net.dirRefs.length;
  const R0 = new Int32Array(nR + 1);
  net.dirRefs.forEach(([v, d], r) => { R0[r + 1] = R0[r] + services[v].dirs[d].stops.length; });
  const rStop = new Int32Array(R0[nR]);
  const rT = new Float32Array(R0[nR]);
  const at = Array.from({ length: S }, () => []);
  net.dirRefs.forEach(([v, d], r) => {
    const dir = services[v].dirs[d];
    for (let k = 0; k < dir.stops.length; k++) {
      rStop[R0[r] + k] = dir.stops[k];
      rT[R0[r] + k] = dir.arrive[k];
      if (!services[v].retired && k < dir.stops.length - 1) at[dir.stops[k]].push(r, k);
    }
  });
  const SR0 = new Int32Array(S + 1);
  for (let s = 0; s < S; s++) SR0[s + 1] = SR0[s] + at[s].length;
  Object.assign(net, {
    S, grid, w0, W: Float32Array.from(W), nR, R0, rStop, rT, SR0, SR: Int32Array.from(at.flat()), version: net.version + 1,
  });
}

// Minutes between vehicles of a service at this hour of this kind of day (Infinity if none run).
export function headway(net, v, kind, hour) {
  const s = net.services[v];
  if (s.retired) return Infinity;
  const tph = net.lines[s.line].tph[kind][hour] * s.share;
  return tph > 0 ? 60 / tph : Infinity;
}

// The same over a service period, from the average trips per hour.
function periodHeadway(net, v, kind, period) {
  const s = net.services[v];
  if (s.retired) return Infinity;
  const P = SERVICE_PERIODS[period];
  const tph = net.lines[s.line].tph[kind];
  let sum = 0;
  for (let h = P.from; h < P.to; h++) sum += tph[h];
  const avg = (sum / (P.to - P.from)) * s.share;
  return avg > 0 ? 60 / avg : Infinity;
}

// Stops within walking distance of a metric point: [[stop, metres], …], nearest first.
export function stopsNear(net, x, y) {
  const out = [];
  const gx = Math.floor(x / GRID_M);
  const gy = Math.floor(y / GRID_M);
  for (let i = gx - 3; i <= gx + 3; i++) {
    for (let j = gy - 3; j <= gy + 3; j++) {
      for (const s of net.grid.get(`${i},${j}`) || []) {
        const m = Math.hypot(net.stops[s].x - x, net.stops[s].y - y);
        if (m <= net.stops[s].accessM) out.push([s, m]);
      }
    }
  }
  out.sort((a, b) => a[1] - b[1]);
  return out.slice(0, NEAREST_ACCESS);
}

// A path search over the network as it is now, for one kind of day and service period: run(seeds) returns the
// generalized minutes from the seeds ([[stop, cost], …]) to every stop (Infinity where none), in an array it
// reuses. pathJob runs it from every stop; projections (worker 'project') from a few, on a draft network.
// plain: clock minutes instead (waits half a headway, every minute counting once, no crowding or transfer
// penalty; walks between stops at their real time), for reach in clock minutes (access.js).
export function pathSearch(net, kind, period, crowd = net.crowd?.get(`${kind}:${period}`), plain = false) {
  if (plain) crowd = null;
  const { S, nR, R0, rStop, SR0, SR, w0, W, dirRefs } = net;
  // Generalized time on board to each stop for vehicles leaving in this period (congested, on streets; more where
  // they are usually crowded), and the cost of boarding at each stop (half a headway of waiting, more where
  // people are usually left behind, and the transfer penalty). R0[r] + k is route stop node0 + k (crowd's index).
  const rT = new Float32Array(R0[nR]);
  const board = new Float32Array(R0[nR]);
  const known = crowd ? crowd.load.length : 0;
  for (let r = 0; r < nR; r++) {
    const [v, d] = dirRefs[r];
    const prof = profileOf(net, v, d, kind, period);
    const w = !plain && RAIL_RIDE.has(net.lines[net.services[v].line].mode) ? WEIGHT.rail : 1;
    const h = periodHeadway(net, v, kind, period);
    for (let k = 0; k < R0[r + 1] - R0[r]; k++) {
      const p = R0[r] + k;
      if (k) rT[p] = rT[p - 1] + w * (prof.arrive[k] - prof.arrive[k - 1]) * (p - 1 < known ? crowdRide(crowd.load[p - 1]) : 1);
      board[p] = h === Infinity ? Infinity : plain ? 0.5 * h : WEIGHT.wait * h * (0.5 + (p < known ? crowd.left[p] : 0)) + WEIGHT.transfer;
    }
  }
  const cur = new Float32Array(S);
  const prev = new Float32Array(S);
  const mark = new Uint8Array(S);
  const next = new Uint8Array(S);
  const qpos = new Int32Array(nR).fill(-1);
  const qlist = new Int32Array(nR);
  const wq = new Int32Array(S); // a ring: each stop is in it at most once
  const queued = new Uint8Array(S);
  const unW = plain ? Float32Array.from({ length: S }, (_, i) => 1 / net.stops[i].walkW) : null; // walk weights undone
  // Chained walks from the stops in wq[0..n), improving cur and marking.
  const walk = (mk, n) => {
    for (let i = 0; i < n; i++) queued[wq[i]] = 1;
    let h = 0;
    while (n > 0) {
      const s = wq[h];
      h = (h + 1) % S;
      n--;
      queued[s] = 0;
      for (let j = w0[s]; j < w0[s + 1]; j++) {
        const w = W[2 * j];
        const c = cur[s] + (unW ? W[2 * j + 1] * unW[s] : W[2 * j + 1]);
        if (c < cur[w]) {
          cur[w] = c;
          mk[w] = 1;
          if (!queued[w]) { queued[w] = 1; wq[(h + n) % S] = w; n++; }
        }
      }
    }
  };
  const run = (seeds) => {
    cur.fill(Infinity);
    mark.fill(0);
    for (const [s, c] of seeds) if (s < S && c < cur[s]) { cur[s] = c; mark[s] = 1; }
    let n0 = 0;
    for (let s = 0; s < S; s++) if (mark[s]) wq[n0++] = s;
    walk(mark, n0);
    for (let k = 0; k < ROUNDS; k++) {
      prev.set(cur);
      let nq = 0;
      for (let s = 0; s < S; s++) {
        if (!mark[s]) continue;
        for (let j = SR0[s]; j < SR0[s + 1]; j += 2) {
          const r = SR[j];
          const p = SR[j + 1];
          if (board[R0[r] + p] === Infinity) continue;
          if (qpos[r] < 0) { qlist[nq++] = r; qpos[r] = p; } else if (p < qpos[r]) qpos[r] = p;
        }
      }
      if (!nq) break;
      next.fill(0);
      for (let i = 0; i < nq; i++) {
        const r = qlist[i];
        let off = Infinity; // cheapest boarding so far, less the ride time to its stop
        for (let p = R0[r] + qpos[r]; p < R0[r + 1]; p++) {
          const s = rStop[p];
          const arr = off + rT[p];
          if (arr < cur[s]) { cur[s] = arr; next[s] = 1; }
          if (mark[s]) {
            const o = prev[s] + board[p] - rT[p];
            if (o < off) off = o;
          }
        }
        qpos[r] = -1;
      }
      let n = 0;
      for (let s = 0; s < S; s++) if (next[s]) wq[n++] = s;
      walk(next, n);
      mark.set(next);
    }
    return cur;
  };
  return { rT, board, run };
}

// Path costs between every pair of stops for one kind of day and service period: a generator yielding after
// every SOURCES_PER_STEP stops. The result holds its own snapshot of the network arrays, so it stays valid
// (for the stops and routes it knew) after later edits.
export function* pathJob(net, kind, period) {
  const { S, nR, R0, rStop, SR0, SR, w0, W } = net;
  const search = pathSearch(net, kind, period);
  const D = new Uint16Array(S * S).fill(NO_PATH);
  for (let a = 0; a < S; a++) {
    const cur = search.run([[a, 0]]);
    const row = a * S;
    for (let b = 0; b < S; b++) if (cur[b] !== Infinity) D[row + b] = Math.min(NO_PATH - 1, Math.round(cur[b] * 10));
    if (a % SOURCES_PER_STEP === SOURCES_PER_STEP - 1) yield;
  }
  return { kind, period, version: net.version, S, nR, board: search.board, D, R0, rStop, rT: search.rT, SR0, SR, w0, W };
}
export const pathJobSteps = (net) => Math.ceil(net.S / SOURCES_PER_STEP) + 1;

// All at once (tests, tools).
export function computePaths(net, kind, period) {
  const g = pathJob(net, kind, period);
  let r;
  do r = g.next(); while (!r.done);
  return r.value;
}

// Generalized transit minutes between zone centres (Uint8, 255 = none), for choosing where to go (trips.js):
// as a trip would be costed (travel.js bestTransit), from the access walk to each of the nearest stops at each end
// and the stop-to-stop costs. A generator over origin zones; zx, zy: zone centres in metres.
export const NO_ZONE_PATH = 255;
export function* zoneTransitJob(net, paths, zx, zy) {
  const nz = zx.length;
  const S = paths.S;
  const access = [];
  for (let z = 0; z < nz; z++) {
    const w = (net.walkAt(zx[z], zy[z]) * DETOUR) / WALK_M_PER_MIN;
    access.push(stopsNear(net, zx[z], zy[z]).filter(([s]) => s < S).map(([s, m]) => [s, w * m]));
  }
  yield;
  const out = new Uint8Array(nz * nz).fill(NO_ZONE_PATH);
  const best = new Float32Array(S);
  for (let a = 0; a < nz; a++) {
    if (!access[a].length) continue;
    best.fill(Infinity);
    for (const [s, w] of access[a]) {
      const row = s * S;
      for (let b = 0; b < S; b++) {
        const c = paths.D[row + b];
        if (c !== NO_PATH && w + c / 10 < best[b]) best[b] = w + c / 10;
      }
      if (w + WEIGHT.transfer < best[s]) best[s] = w + WEIGHT.transfer; // walking on past the stop, no ride
    }
    for (let b = 0; b < nz; b++) {
      let c = Infinity;
      for (const [s, w] of access[b]) if (best[s] + w < c) c = best[s] + w;
      if (c < Infinity) out[a * nz + b] = Math.min(NO_ZONE_PATH - 1, Math.round(c - WEIGHT.transfer));
    }
    if ((a & 63) === 63) yield;
  }
  return out;
}

// Generalized minutes from stop a to stop b (Infinity if no path, or a stop the costs don't know yet).
export function pathCost(paths, a, b) {
  if (a >= paths.S || b >= paths.S) return Infinity;
  const c = paths.D[a * paths.S + b];
  return c === NO_PATH ? Infinity : c / 10;
}

// The legs between two stops, rebuilt from the costs: from each stop, the next walk or ride whose cost plus
// the cost onward from where it ends is cheapest. [{ride: true, v, d, from, to}, {walk: true, a, b}], or null.
export function legsBetween(net, paths, a, b) {
  const { S, D, board, R0, rStop, rT, SR0, SR, w0, W } = paths;
  if (a >= S || b >= S) return null;
  const to = (s) => (s === b ? 0 : D[s * S + b] === NO_PATH ? Infinity : D[s * S + b] / 10);
  const legs = [];
  let u = a;
  for (let guard = 0; u !== b && guard < 2 * ROUNDS + 4; guard++) {
    const cu = to(u);
    if (cu === Infinity) return null;
    let best = Infinity;
    let pick = null;
    for (let j = w0[u]; j < w0[u + 1]; j++) {
      const w = W[2 * j];
      const tw = to(w);
      if (tw >= cu) continue;
      const c = W[2 * j + 1] + tw;
      if (c < best) { best = c; pick = [w]; }
    }
    for (let j = SR0[u]; j < SR0[u + 1]; j += 2) {
      const r = SR[j];
      const p = SR[j + 1];
      const [v, d] = net.dirRefs[r];
      if (board[R0[r] + p] === Infinity || net.services[v].retired) continue;
      for (let q = R0[r] + p + 1; q < R0[r + 1]; q++) {
        const tq = to(rStop[q]);
        if (tq >= cu) continue;
        const c = board[R0[r] + p] + rT[q] - rT[R0[r] + p] + tq;
        if (c < best) { best = c; pick = [rStop[q], v, d, p, q - R0[r]]; }
      }
    }
    if (!pick) return null;
    if (pick.length === 1) legs.push({ walk: true, a: u, b: pick[0] });
    else legs.push({ ride: true, v: pick[1], d: pick[2], from: pick[3], to: pick[4] });
    u = pick[0];
  }
  return u === b ? legs : null;
}

// Where along a service's path (metres) is a lon/lat point.
export function pointAt(service, metres) {
  const { cum, path } = service;
  let lo = 0;
  let hi = cum.length - 1;
  if (metres <= 0) return [path[0], path[1]];
  if (metres >= cum[hi]) return [path[2 * hi], path[2 * hi + 1]];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= metres) lo = mid;
    else hi = mid;
  }
  const f = (metres - cum[lo]) / (cum[hi] - cum[lo] || 1);
  return [path[2 * lo] + (path[2 * hi] - path[2 * lo]) * f, path[2 * lo + 1] + (path[2 * hi + 1] - path[2 * lo + 1]) * f];
}

// ------------------------------------------------------------------ trains
export const LAYOVER_MIN = 2; // the least rest at the end of the line before a vehicle can leave again
const IDLE_KEEP_MIN = 30; // a vehicle waits at the terminal this long (or 1.5 headways) before going to the depot

export class Trains {
  constructor(net, k) {
    this.net = net;
    this.k = k; // people per agent
    this.list = [];
    this.next = []; // next departure from the terminal, per service direction
    this.idle = new Map(); // service direction (v * 2 + d) -> vehicles waiting at its first stop, in arrival order
    this.calls = null; // when an array: each stop call with people on or off, [service, direction, stop index, on,
    // off] (agents), for drawing
    this.queues = new Map(); // route node -> riders waiting there for that service direction
    this.boardings = new Float64Array(net.lines.length); // people, today
    this.leftBehind = new Float64Array(net.lines.length); // people left on the platform at least once, today
    this.stopBoardings = new Float64Array(net.stops.length); // people, today
    this.leftAt = new Float64Array(net.routeStops); // people first left on the platform at each route stop, today
    // Live (street) lines, today: timepoint departures and those on time, stop departures and those bunched.
    this.timed = new Float64Array(net.lines.length);
    this.onTime = new Float64Array(net.lines.length);
    this.departed = new Float64Array(net.lines.length);
    this.bunched = new Float64Array(net.lines.length);
    this.lastDeparture = new Float64Array(net.routeStops).fill(-Infinity); // per route stop, game minute
    // This service period so far, per route stop: riders leaving it (agents), the same weighted by how full the
    // vehicle was, people boarding, and times someone was left on the platform (crowding, learned in endPeriod).
    this.crowdNow = { ride: new Float64Array(net.routeStops), full: new Float64Array(net.routeStops),
      on: new Float64Array(net.routeStops), left: new Float64Array(net.routeStops) };
    this.on = 0; // people on and off at the last atStop
    this.off = 0;
  }

  // Start a new day's counts.
  newDay() {
    for (const a of [this.boardings, this.leftBehind, this.stopBoardings, this.leftAt, this.timed, this.onTime, this.departed, this.bunched]) a.fill(0);
  }

  // People waiting at stop s now.
  waitingAt(s) {
    let n = 0;
    for (const [v, d] of this.net.dirRefs) {
      const dir = this.net.services[v].dirs[d];
      for (let k = 0; k < dir.stops.length; k++) if (dir.stops[k] === s) n += this.queues.get(dir.node0 + k)?.length ?? 0;
    }
    return n * this.k;
  }

  // Vehicles already on the line when the game starts (or a line opens): dispatch from a full trip ago.
  start(minute, services = this.net.services.map((_, v) => v)) {
    for (const vi of services) {
      this.net.services[vi].dirs.forEach((d, di) => {
        this.next.push({ v: vi, d: di, t: minute - d.arrive[d.stops.length - 1] });
      });
    }
    const grow = (a, n) => { if (a.length >= n) return a; const b = new Float64Array(n); b.set(a); return b; };
    for (const key of ['boardings', 'leftBehind', 'timed', 'onTime', 'departed', 'bunched']) this[key] = grow(this[key], this.net.lines.length);
    this.stopBoardings = grow(this.stopBoardings, this.net.stops.length);
    this.leftAt = grow(this.leftAt, this.net.routeStops);
    if (this.lastDeparture.length < this.net.routeStops) {
      const b = new Float64Array(this.net.routeStops).fill(-Infinity);
      b.set(this.lastDeparture);
      this.lastDeparture = b;
    }
    for (const key of Object.keys(this.crowdNow)) this.crowdNow[key] = grow(this.crowdNow[key], this.net.routeStops);
  }

  // A service period of this kind of day has ended: what it saw becomes part of what riders expect of it next
  // time (net.crowd 'kind:period' -> {load: riders' mean load factor leaving each route stop, left: times left
  // behind per boarding there}), and the counts start again.
  endPeriod(kind, period) {
    const net = this.net;
    if (!net.crowd) net.crowd = new Map();
    const key = `${kind}:${period}`;
    const n = net.routeStops;
    let c = net.crowd.get(key);
    if (!c || c.load.length < n) {
      const load = new Float32Array(n);
      const left = new Float32Array(n);
      if (c) { load.set(c.load); left.set(c.left); }
      c = { load, left, days: c?.days ?? 0 };
      net.crowd.set(key, c);
    }
    const { ride, full, on, left } = this.crowdNow;
    const a = c.days ? CROWD.learn : 1;
    for (let i = 0; i < n; i++) {
      c.load[i] += a * ((ride[i] ? full[i] / ride[i] : 0) - c.load[i]);
      c.left[i] += a * ((on[i] ? Math.min(3, left[i] / on[i]) : left[i] ? 3 : 0) - c.left[i]);
    }
    c.days++;
    for (const arr of Object.values(this.crowdNow)) arr.fill(0);
  }

  // A retired service sends no more vehicles; those on the road finish their run. Returns riders still waiting
  // for it, taken off its platforms.
  retire(services) {
    const gone = new Set(services);
    this.next = this.next.filter((n) => !gone.has(n.v));
    const stranded = [];
    for (const v of services) {
      for (const d of this.net.services[v].dirs) {
        for (let k = 0; k < d.stops.length; k++) {
          const q = this.queues.get(d.node0 + k);
          if (q?.length) stranded.push(...q);
          this.queues.delete(d.node0 + k);
        }
      }
    }
    return stranded;
  }

  wait(node, trip) {
    if (!this.queues.has(node)) this.queues.set(node, []);
    this.queues.get(node).push(trip);
  }

  step(minute, onAlight) {
    const net = this.net;
    let gone = false;
    const keep = [];
    for (const tr of this.list) if (this.advance(tr, minute, onAlight)) keep.push(tr); else gone = true;
    this.list = keep;
    // Vehicles out per line (on the road or waiting at a terminal), for lines that run only the buses they have.
    const out = new Int32Array(net.lines.length);
    for (const tr of this.list) out[net.services[tr.v].line]++;
    // Departures: a vehicle waiting at the terminal and ready, else a spare from the depot if the line has one,
    // else the first vehicle to get ready there (leaving late), else wait for one.
    for (const n of this.next) {
      while (n.t <= minute) {
        const h = headway(net, n.v, kindOf(n.t), Math.floor(n.t / 60) % 24);
        if (h === Infinity) { n.t = (Math.floor(n.t / 60) + 1) * 60; continue; }
        const sv = net.services[n.v];
        const line = net.lines[sv.line];
        const live = sv.road && net.streets;
        let tr = this.takeIdle(n.v, n.d, n.t);
        let start = n.t;
        if (!tr) {
          if (live && out[sv.line] >= this.fleetOf(sv.line, n.t, h)) {
            tr = this.takeIdle(n.v, n.d, minute);
            if (!tr) break; // no bus: this departure waits
            start = Math.max(n.t, tr.readyAt);
          } else {
            tr = { v: n.v, d: n.d, riders: [] };
            this.list.push(tr);
            out[sv.line]++;
          }
        }
        // Room in agents: capacity / K, rounded up or down in proportion so small vehicles average right.
        const cap = line.cap / this.k;
        const room = Math.max(1, Math.floor(cap + ((n.t * 7.31) % 1)));
        // Rail keeps the timetable for when it leaves; a street vehicle starts from it and works out each leg.
        const prof = profileOf(net, n.v, n.d, kindOf(n.t), servicePeriodOf(Math.floor(n.t / 60) % 24));
        const sched = live ? scheduleOf(net, n.v, n.d, n.t) : null;
        Object.assign(tr, { t0: start, s0: n.t, k: 0, room, live, sched: sched?.depart, pad: line.pad, held: 0,
          base: live ? { arrive: new Float64Array(sched.arrive.length), depart: new Float64Array(sched.arrive.length) } : null,
          arrive: live ? Float64Array.from(sched.arrive) : prof.arrive, depart: live ? Float64Array.from(sched.depart) : prof.depart });
        if (!this.advance(tr, minute, onAlight)) { tr.gone = true; gone = true; } // caught up past its run
        n.t += h;
      }
    }
    if (gone) this.list = this.list.filter((tr) => !tr.gone);
  }

  // The most vehicles a street line may have out at game minute t: its buses (the player's routes), or what its
  // padded timetable needs (a round trip with the least layover at each end ÷ the headway).
  fleetOf(li, t, h) {
    const line = this.net.lines[li];
    const kind = kindOf(t);
    const p = servicePeriodOf(Math.floor(t / 60) % 24);
    if (line.buses) return line.buses[kind][p];
    let cycle = 0;
    for (const v of line.services) {
      const sv = this.net.services[v];
      for (let d = 0; d < sv.dirs.length; d++) {
        const prof = scheduleOf(this.net, v, d, t);
        cycle += prof.arrive[prof.arrive.length - 1] * line.pad + LAYOVER_MIN;
      }
    }
    return Math.ceil(cycle / h);
  }

  // Move a vehicle to game time `minute`: through its stops, then around at the end of the line. Returns false
  // when it leaves the road (to the depot).
  advance(tr, minute, onAlight) {
    const net = this.net;
    if (tr.t0 === Infinity) { // waiting at a terminal
      const h = headway(net, tr.v, kindOf(minute), Math.floor(minute / 60) % 24);
      if (!net.services[tr.v].retired && h !== Infinity && minute - tr.idleSince <= Math.max(IDLE_KEEP_MIN, 1.5 * h)) return true;
      this.dropIdle(tr);
      return false;
    }
    const dir = net.services[tr.v].dirs[tr.d];
    const last = dir.stops.length - 1;
    while (tr.k <= last && tr.t0 + tr.arrive[tr.k] <= minute) {
      this.atStop(tr, dir, tr.t0 + tr.arrive[tr.k], onAlight);
      if (tr.live) this.onward(tr, dir);
      tr.k++;
    }
    if (tr.k <= last) return true;
    if (tr.live) learnRun(net, tr);
    // The end of the line: turn around.
    const p = this.partner(tr.v, tr.d);
    if (!p || net.services[p[0]].retired) return false;
    const end = tr.t0 + tr.arrive[last];
    // The run just ended, kept for drawing: a frame that began before it ended finishes it on its own path.
    tr.ended = { v: tr.v, d: tr.d, t0: tr.t0, k: 0, arrive: tr.arrive, depart: tr.depart, end };
    Object.assign(tr, { v: p[0], d: p[1], k: 0, t0: Infinity, riders: [], idleSince: end, readyAt: end + LAYOVER_MIN });
    const key = p[0] * 2 + p[1];
    if (!this.idle.has(key)) this.idle.set(key, []);
    this.idle.get(key).push(tr);
    return this.advance(tr, minute, onAlight); // may go straight to the depot
  }

  // A street vehicle at stop k (people just got on and off): its dwell, holding there if early at a timepoint, and
  // its leg to the next stop. Later stops' times shift with it, as the forecast for drawing.
  onward(tr, dir) {
    const net = this.net;
    const k = tr.k;
    const last = dir.stops.length - 1;
    const sv = net.services[tr.v];
    const shift = (from, delta) => {
      if (!delta) return;
      for (let j = from; j <= last; j++) { tr.arrive[j] += delta; tr.depart[j] += delta; }
    };
    let stopped = k === 0;
    tr.base.arrive[k] = tr.arrive[k] - tr.held;
    if (k > 0 && k < last) {
      const people = (this.on * DWELL.boardSec + this.off * DWELL.alightSec) / 60;
      let dep = tr.arrive[k];
      if (this.on || this.off) { dep += Math.min(DWELL.max, Math.max(DWELL.min, DWELL.base + people)); stopped = true; }
      const timepoint = k % TIMEPOINT_EVERY === 0 || /^S\d/.test(net.stops[dir.stops[k]].id);
      const due = tr.s0 + tr.sched[k] * tr.pad - tr.t0; // relative to this run's start
      if (timepoint && dep < due) { tr.held += due - dep; dep = due; stopped = true; }
      const delta = dep - tr.depart[k];
      tr.depart[k] = dep;
      if (k < last) shift(k + 1, delta);
      if (timepoint) this.record(tr, sv.line, tr.t0 + dep - (tr.s0 + tr.sched[k] * tr.pad));
    } else if (k === 0) this.record(tr, sv.line, tr.t0 - tr.s0);
    tr.base.depart[k] = tr.depart[k] - tr.held;
    if (k < last) {
      // Bunching: how close behind the vehicle before it this one leaves.
      const node = dir.node0 + k;
      const when = tr.t0 + tr.depart[k];
      const h = headway(net, tr.v, kindOf(when), Math.floor(when / 60) % 24);
      if (this.lastDeparture[node] > -Infinity && h < Infinity) {
        this.departed[sv.line]++;
        if (when - this.lastDeparture[node] < BUNCHED * h) this.bunched[sv.line]++;
      }
      this.lastDeparture[node] = when;
      const hour = Math.floor(when / 60);
      const noise = lognormal(VARY.hour, sv.line, hour, 1) * lognormal(VARY.trip, tr.v * 2 + tr.d, Math.round(tr.s0 * 10), 2)
        * lognormal(VARY.leg, tr.v * 2 + tr.d, Math.round(tr.s0 * 10), k + 3);
      const u = uniform(tr.v * 2 + tr.d, Math.round(tr.s0 * 10), -1 - k);
      const incident = u < INCIDENT.chance ? INCIDENT.min + (INCIDENT.max - INCIDENT.min) * (u / INCIDENT.chance) : 0;
      const leg = legMinutes(net, sv, dir.roadAt[k], dir.roadAt[k + 1], when, noise) + incident
        + (stopped ? MODE[net.lines[sv.line].mode].road.accelMin : 0);
      shift(k + 1, tr.depart[k] + leg - tr.arrive[k + 1]);
    }
  }

  // A timepoint departure `late` minutes behind schedule.
  record(tr, li, late) {
    tr.late = late;
    this.timed[li]++;
    if (late >= ON_TIME[0] && late <= ON_TIME[1]) this.onTime[li]++;
  }

  // What to draw for a vehicle from game time `from` to `until`: the run it's on; or, waiting at a terminal, the
  // run it just ended (if that ended after `from`) or the run it will start before `until` (the departures it can
  // take, after the vehicles ahead of it). Frames run minutes ahead in fast play, so without this a waiting vehicle
  // would sit out its departure and then jump down the line. {v, d, t0, k, arrive, depart} (a Trains vehicle's
  // fields, for metresAt and stopsBetween).
  drawnRun(tr, from, until) {
    if (tr.t0 !== Infinity) return tr;
    if (tr.ended && tr.ended.end > from) return tr.ended;
    const n = this.next.find((x) => x.v === tr.v && x.d === tr.d);
    if (!n || n.t >= until) return tr;
    const h = headway(this.net, tr.v, kindOf(n.t), Math.floor(n.t / 60) % 24);
    if (h === Infinity) return tr;
    const ahead = (this.idle.get(tr.v * 2 + tr.d) ?? []).indexOf(tr);
    const t = Math.max(n.t + Math.max(0, ahead) * h, tr.readyAt);
    if (t >= until) return tr;
    const prof = profileOf(this.net, tr.v, tr.d, kindOf(t), servicePeriodOf(Math.floor(t / 60) % 24));
    return { v: tr.v, d: tr.d, t0: t, k: 0, arrive: prof.arrive, depart: prof.depart };
  }

  // The first vehicle waiting at this direction's terminal that is ready by time t, taken off the terminal.
  takeIdle(v, d, t) {
    const q = this.idle.get(v * 2 + d);
    const i = q ? q.findIndex((tr) => tr.readyAt <= t) : -1;
    return i < 0 ? null : q.splice(i, 1)[0];
  }

  dropIdle(tr) {
    const q = this.idle.get(tr.v * 2 + tr.d);
    const i = q ? q.indexOf(tr) : -1;
    if (i >= 0) q.splice(i, 1);
  }

  // Where a vehicle goes at the end of direction d of service v: [service, direction], or null (to the depot).
  partner(v, d) {
    const net = this.net;
    const sv = net.services[v];
    const dir = sv.dirs[d];
    if (dir.partner !== undefined) return dir.partner;
    let p = null;
    if (sv.loop) p = [v, 0];
    else if (sv.dirs.length === 2) p = [v, 1 - d];
    else if (sv.oneWay) { // a bus route's other direction: the one starting nearest where this one ends
      const end = net.stops[dir.stops[dir.stops.length - 1]];
      let best = Infinity;
      for (const u of net.lines[sv.line].services) {
        const o = net.services[u];
        if (u === v || o.oneWay === sv.oneWay) continue;
        const s0 = net.stops[o.dirs[0].stops[0]];
        const m = Math.hypot(s0.x - end.x, s0.y - end.y);
        if (m < best) { best = m; p = [u, 0]; }
      }
    }
    dir.partner = p;
    return p;
  }

  // People off and on at stop k (this.off, this.on: agents).
  atStop(tr, dir, time, onAlight) {
    const k = tr.k;
    this.on = 0;
    const before = tr.riders.length;
    if (before) {
      const stay = [];
      for (const r of tr.riders) {
        if (r.legs[r.leg].to === k || k === dir.stops.length - 1) onAlight(r, time);
        else stay.push(r);
      }
      tr.riders = stay;
    }
    const off = before - tr.riders.length;
    this.off = off;
    const q = k === dir.stops.length - 1 ? null : this.queues.get(dir.node0 + k);
    if (!q || !q.length) {
      if (off && this.calls) this.calls.push(tr.v, tr.d, k, 0, off);
      this.ridden(tr, dir, k);
      return;
    }
    const line = this.net.services[tr.v].line;
    const room = tr.room - tr.riders.length;
    const waiting = [];
    let boarded = 0;
    let left = 0;
    for (const r of q) {
      if (r.readyAt > time) waiting.push(r);
      else if (boarded < room) {
        tr.riders.push(r);
        boarded++;
      } else {
        if (!r.leftBehind) left++;
        r.leftBehind = true;
        waiting.push(r);
        this.crowdNow.left[dir.node0 + k]++;
      }
    }
    this.crowdNow.on[dir.node0 + k] += boarded;
    this.ridden(tr, dir, k);
    this.on = boarded;
    if ((boarded || off) && this.calls) this.calls.push(tr.v, tr.d, k, boarded, off);
    this.boardings[line] += boarded * this.k;
    this.leftBehind[line] += left * this.k;
    this.leftAt[dir.node0 + k] += left * this.k;
    this.stopBoardings[dir.stops[k]] += boarded * this.k;
    this.queues.set(dir.node0 + k, waiting);
  }

  // Riders leaving stop k, and how full the vehicle is (crowding).
  ridden(tr, dir, k) {
    const n = tr.riders.length;
    if (!n || k >= dir.stops.length - 1) return;
    const node = dir.node0 + k;
    this.crowdNow.ride[node] += n;
    this.crowdNow.full[node] += (n * n) / tr.room;
  }

  // How far along its service's path (metres) a train is at game time t. Trains run a fixed profile from their
  // departure, so this is a pure function of time (nothing about the drawing is stepped).
  metresAt(tr, t) {
    const dir = this.net.services[tr.v].dirs[tr.d];
    const rel = t - tr.t0;
    const last = dir.stops.length - 1;
    let k = Math.max(1, tr.k);
    while (k > 1 && tr.arrive[k - 1] > rel) k--; // a time a little before the train's current stop (drawing)
    while (k <= last && tr.arrive[k] <= rel) k++;
    if (k > last) return dir.pos[last];
    const p = k - 1;
    let m = dir.pos[p];
    if (rel > tr.depart[p]) {
      const f = Math.min(1, (rel - tr.depart[p]) / (tr.arrive[k] - tr.depart[p]));
      m += (dir.pos[k] - dir.pos[p]) * f;
    }
    return m;
  }

  // The stops a vehicle makes between game times a and b (dwells overlapping them), for drawing: written to out
  // from index o as [from, to, metres] each (from and to as fractions of b − a), at most `max`. Returns how many;
  // none if it makes more than max (very fast play), so it glides evenly rather than pausing at only some.
  stopsBetween(tr, a, b, out, o, max) {
    if (tr.t0 === Infinity || b <= a) return 0;
    const dir = this.net.services[tr.v].dirs[tr.d];
    const r0 = a - tr.t0;
    const r1 = b - tr.t0;
    let n = 0;
    for (let p = 1; p < dir.stops.length; p++) {
      if (tr.arrive[p] >= r1) break;
      if (tr.depart[p] > r0 && tr.depart[p] > tr.arrive[p]) {
        if (n === max) return 0;
        out[o + 3 * n] = Math.max(0, (tr.arrive[p] - r0) / (r1 - r0));
        out[o + 3 * n + 1] = Math.min(1, (tr.depart[p] - r0) / (r1 - r0));
        out[o + 3 * n + 2] = dir.pos[p];
        n++;
      }
    }
    return n;
  }

  positionAt(tr, t) {
    return pointAt(this.net.services[tr.v], this.metresAt(tr, t));
  }
}
