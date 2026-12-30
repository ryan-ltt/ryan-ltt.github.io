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
// of its service, the other one-way service of a bus route, which it drives round to on the streets first, or
// its own start on a loop) for a layover, then leaves on the next departure there. Vehicles waiting there stand
// side by side at a rail terminal's two platforms, the rest one behind the other on the way in, and move up as
// each leaves. A
// departure with no vehicle ready takes a new one from the depot; vehicles with no departure coming go back to
// the depot. So the vehicles on the road settle at what the timetable needs.
//
// Vehicles move by a motion profile (SPEC §12.4, motion rewrite stages 1-4): each leg is worked out as the vehicle
// leaves a stop, as pieces of even acceleration along its drawn path (driveLeg), so where it is at any moment is
// exact, and it never goes past its top speed or speeds up or brakes harder than it can. Whether it stops at the
// next stop is decided then too. It keeps behind the vehicle ahead in its lane, of any route (on its own track, a
// train's braking distance behind, as signals keep them); one held by it past what is known of that one is worked
// out again then (a continue event). The map draws these pieces as they are. Trains on their own track (subway,
// GO) run each leg to their timetable, stopping at every station; a held train holds up those behind it.
//
// Buses and streetcars on streets run live (SPEC §12.2 M4 stage 7): each leg is worked out as the vehicle reaches
// a stop, from the congestion at that time, a random factor, and the real traffic signals it meets (signalPlan);
// it dwells by the people getting on and off; it waits at timepoints if early. Their timetable is padded
// (PADDING), and a line runs only its buses: with none ready and none spare, a departure leaves late. So
// lateness carries over from trip to trip, and bunching emerges.

import { dateOf } from './calendar.js';
import { Heap } from './roads.js';
import { zoneDetour } from './walk.js';

// rampMin: how long a vehicle takes to get up to top speed from a stop, or to brake to one from it (so it speeds up
// and brakes at topKmh / rampMin: accelOf), and topKmh the fastest it goes. Queuing: lengthM, a vehicle's length with the gap left to the one ahead (gapM), for one of unknown length (lenOf has each line's); berths,
// how many can serve a stop at once, one behind the other (a second bus pulls in behind the first; a streetcar
// waits behind for the stop to clear); passes, whether it may drive past one standing at a stop it isn't calling
// at; tracks, how many wait side by side at the end of the line (rail terminals have two platforms), the rest
// lining up behind on the way in. Only the front ones leave.
export const MODE = {
  subway: { cruiseKmh: 40, dwellMin: 0.5, accessM: 1200, label: 'train', rampMin: 0.35, topKmh: 80, lengthM: 145, gapM: 7, berths: 1, passes: false, tracks: 2 },
  // LRT legs at street level (Line 5 east of Laird, Line 6) run on their street's signals, in their own lanes: see
  // street in addLine. Other legs keep cruiseKmh or the line's given leg times; offStreetKmh: the city's LRT track in
  // tunnels and on bridges (Line 5's tunnel as the TTC schedules it: 30 km/h with its stops), see cityLegMin.
  lrt: { cruiseKmh: 28, offStreetKmh: 39, dwellMin: 0.4, accessM: 1000, label: 'train', rampMin: 0.3, topKmh: 80, road: { maxKmh: 60, accelMin: 0.25, cruise: 0.85 },
    lengthM: 64, gapM: 4, berths: 1, passes: false, tracks: 2 },
  // Streetcars and buses on streets run at the congested road speed (see profileOf) when their streets are known;
  // cruiseKmh is the fallback.
  streetcar: { cruiseKmh: 16, dwellMin: 0.35, accessM: 600, label: 'streetcar', rampMin: 0.25, topKmh: 50, road: { maxKmh: 50, accelMin: 0.25, cruise: 0.75 },
    lengthM: 34, gapM: 4, berths: 1, passes: false, tracks: 1 },
  regional: { cruiseKmh: 70, dwellMin: 1, accessM: 1500, label: 'train', rampMin: 0.6, topKmh: 130, lengthM: 305, gapM: 5, berths: 1, passes: false, tracks: 2 },
  bus: { cruiseKmh: 20, dwellMin: 0.3, accessM: 500, label: 'bus', rampMin: 0.25, topKmh: 60, road: { maxKmh: 60, accelMin: 0.25, cruise: 0.95 },
    lengthM: 16, gapM: 4, berths: 2, passes: true, tracks: 1 },
};
// Metres of the vehicles the city's lines came with (rail.json); others bring theirs (vehicle.lengthM).
const LENGTHS = { TR6: 138, T1_6: 138, TR4: 92, LFLRV: 60, LRV48: 48, TTC_LFSC: 30, TTC_BUS: 12, GO_T8: 226, GO_T10: 278, GO_T12: 330, UP_TRAIN: 78 };
// Minutes a city line's track takes between a and b metres along it, as it was built (grades: [[m0, m1, grade]]).
export function cityLegMin(mode, grades, a, b) {
  const { cruiseKmh, offStreetKmh } = MODE[mode];
  const off = !offStreetKmh ? 0 : grades.reduce((t, [x, y, g]) => t + (g === 'surface' ? 0 : Math.max(0, Math.min(y, b) - Math.max(x, a))), 0);
  return ((off / (offStreetKmh ?? cruiseKmh) + (b - a - off) / cruiseKmh) * 60) / 1000;
}
/** A vehicle's length, metres (v: {code, lengthM}). */
export const lengthOf = (v, mode) => v.lengthM ?? LENGTHS[v.code] ?? MODE[mode].lengthM - MODE[mode].gapM;
// The road or track one of a line's vehicles takes up, with the gap left to the one ahead.
const lenOf = (line) => line.lengthM + MODE[line.mode].gapM;
// Metres a minute per minute a vehicle speeds up and brakes at.
const accelOf = (mode) => (mode.topKmh * 1000) / 60 / mode.rampMin;
// A bus route's turnaround (from its last stop round to the first stop of its other direction): this speed, plus
// the turns.
const TURN = { kmh: 15, extraMin: 0.3 };
export const WALK_M_PER_MIN = 80;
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
const LOST_SEC = 4; // amber and all-red between the two greens of a signal
// Cars queue at lights (2026-12-30): a street's traffic, for what its lights let through (load: the volume–delay curve
// turned round, roads.js), arrives evenly and stands from the start of red; on green, sat cars a minute a lane go. A bus or
// streetcar among them waits behind those there before it, carM metres each, a green or more if they are many: near
// and over what the green lets through, some are left from the last one (over: the usual delay formula of the Highway
// Capacity Manual, for a quarter of an hour), more in some cycles than others. share: how much of a street's slowdown is
// left for between the lights. Set with the TTC's timetabled speeds (SPEC §12.2).
const QUEUE = { sat: 30, carM: 7.5, alpha: 0.15, beta: 4, maxLoad: 0.9, maxCars: 20, share: 0.15, few: 0.3, nearM: 150, day: [0.8, 1.1, 1, 1.15] };
// How fast buses and streetcars among cars go between the lights, by road period (roads.js PERIODS), of the pace they
// keep in a lane of their own: parked and turning cars, deliveries and people crossing are fewest in the morning.
const FRICTION = [1, 0.65, 0.9, 0.7];
const TURN_SEC = 15; // the left-turn arrow, before the green of tracks of their own down the middle of a street
const WAVE_MS = 40 / 3.6; // signals along an arterial are timed for this speed towards downtown
const DOWNTOWN = [-79.383, 43.652];
const SERVICE_TO_ROAD = [3, 0, 1, 2, 3]; // service period -> road period (roads.js PERIODS)
// Streetcars on their own right-of-way (Harbourfront, Spadina, St. Clair), and LRT: no car traffic in their way.
const OWN_WAY = new Set(['509', '510', '512']);
export const ownWay = (line) => line.mode === 'lrt' || OWN_WAY.has(line.id);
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

// A point in metres as one number, to the nearest 10 cm (for remembering what was worked out there).
const pointKey = (x, y) => Math.round(Math.abs(x) * 10) * 67108864 + Math.round(Math.abs(y) * 10);
const POINT_BITS = 19;
const POINT_SLOTS = 1 << POINT_BITS;
const NEAR_KEPT = 60000;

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
  // (people and stops keep to the same places: each point's zone is kept, until another point takes its slot)
  const known = new Float64Array(POINT_SLOTS).fill(-1);
  const knownZone = new Int32Array(POINT_SLOTS);
  const zoneAt = (x, y) => {
    const key = pointKey(x, y);
    const slot = (Math.imul(key / 67108864, 73856093) ^ Math.imul(key % 67108864, 19349663)) >>> (32 - POINT_BITS);
    if (known[slot] === key) return knownZone[slot];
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
    known[slot] = key;
    knownZone[slot] = best;
    return best;
  };
  const at = (x, y) => { const z = zoneAt(x, y); return z < 0 ? WEIGHT.walk : zone[z]; };
  return { zone, at, zoneAt };
}

// Walking on the street network (SPEC §12.5 M7 stage 3, walk.js): metres walked per straight-line metre between two
// points, from each end's zone (its detour in that heading, at that distance), averaged; DETOUR until the detours
// are known, and at an end outside the city. zoneAt: walkWeights().zoneAt.
let walkDet = null;
export function setWalkDetours(f, zoneAt) { walkDet = f ? { f, zoneAt } : null; }
export function walkFactor(x0, y0, x1, y1, z0 = -2, z1 = -2) {
  if (!walkDet) return DETOUR;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const m = Math.hypot(dx, dy);
  if (z0 === -2) z0 = walkDet.zoneAt(x0, y0);
  if (z1 === -2) z1 = walkDet.zoneAt(x1, y1);
  const a = z0 >= 0 ? zoneDetour(walkDet.f, z0, dx, dy, m) : DETOUR;
  const b = z1 >= 0 ? zoneDetour(walkDet.f, z1, -dx, -dy, m) : DETOUR;
  return (a + b) / 2;
}
export const walkMetres = (x0, y0, x1, y1, z0 = -2, z1 = -2) => Math.hypot(x1 - x0, y1 - y0) * walkFactor(x0, y0, x1, y1, z0, z1);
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

// City stations renamed by the player: {id: name}.
export function nameStations(net, names) {
  for (const [id, name] of Object.entries(names)) {
    if (net.info.has(id)) net.info.get(id).name = name;
    const k = net.stopIndex.get(id);
    if (k !== undefined) net.stops[k].name = name;
  }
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
    for (const s of def.stops ?? []) {
      if (!net.info.has(s.id)) { net.info.set(s.id, s); continue; }
      // (renamed by the player)
      net.info.get(s.id).name = s.name;
      const k = net.stopIndex.get(s.id);
      if (k !== undefined) net.stops[k].name = s.name;
    }
    const key = def.key ?? def.id;
    const hash = JSON.stringify([def.mode, def.vehicle, def.tripsPerHour, def.services, def.express]);
    const cur = net.lines.find((l) => l.player && !l.retired && l.key === key);
    if (cur && cur.hash === hash) { keep.add(cur); Object.assign(cur, { name: def.name, colour: def.colour }); continue; }
    const li = addLine(net, def, hash);
    net.lines[li].key = key;
    net.lines[li].express = def.express ?? null;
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
  pairExpress(net);
  finalize(net);
  return { added, retired };
}

// An express leg partly on the street and partly off it takes the minutes (`fixed`) the locals' legs there do, their
// lights and all, less the braking and speeding up at the stations it skips.
function mixedLegs(net, v, u) {
  const sv = net.services[v];
  const M = MODE[net.lines[sv.line].mode];
  sv.dirs.forEach((dir, d) => {
    if (!dir.fixed) return;
    const L = profileOf(net, u, d, 'weekday', 1);
    const local = net.services[u].dirs[d];
    const was = dir.arrive.map((t, k) => (k ? t - dir.depart[k - 1] : 0));
    for (let k = 1; k < dir.stops.length; k++) {
      const [a, b] = [sv.sib.at[d][k - 1], sv.sib.at[d][k]];
      if (dir.fixed[k - 1] >= 0 && local.fixed.subarray(a, b).some(Number.isNaN)) {
        let min = 0;
        for (let j = a; j < b; j++) min += L.arrive[j + 1] - L.depart[j];
        const top = (Math.abs(dir.pos[k] - dir.pos[k - 1]) / 1000 / M.topKmh) * 60 + M.rampMin;
        dir.fixed[k - 1] = Math.max(top, min - M.rampMin * (b - a - 1));
      }
      const leg = dir.fixed[k - 1] >= 0 ? dir.fixed[k - 1] : was[k];
      const dwell = dir.depart[k] - dir.arrive[k];
      dir.arrive[k] = dir.depart[k - 1] + leg;
      dir.depart[k] = dir.arrive[k] + dwell;
    }
    dir.prof = undefined;
  });
}

// A line's express trains (a line of their own here, its `express` the key of the locals' on the same track) and its
// locals, each other's sib: {v: the other service, r: its route directions (dirRefs), at: by direction, each stop's
// place among the other's (−1: it doesn't stop there), quad: the metre ranges with four tracks, where they can pass,
// from: by direction, whether both start at the same station}.
function pairExpress(net) {
  for (const sv of net.services) sv.sib = null;
  for (const x of net.lines) {
    if (!x.express || x.retired) continue;
    const l = net.lines.find((o) => o.player && !o.retired && o.key === x.express);
    if (!l) continue;
    const pair = [x.services[0], l.services[0]];
    const quad = net.services[pair[0]].quad ?? [];
    for (const [v, u] of [pair, [...pair].reverse()]) {
      const B = net.services[u];
      net.services[v].sib = { v: u, quad, from: net.services[v].dirs.map((dir, d) => Math.abs(dir.pos[0] - B.dirs[d].pos[0]) < 1), r: B.dirs.map((_, d) => net.dirRefs.findIndex(([w, e]) => w === u && e === d)),
        at: net.services[v].dirs.map((dir, d) => dir.pos.map((m) => B.dirs[d].pos.findIndex((y) => Math.abs(y - m) < 1))) };
    }
    if (net.services[pair[1]].road && net.streets) mixedLegs(net, ...pair);
  }
}

function addLine(net, l, hash = null) {
  const { kx, ky } = net;
  const li = net.lines.length;
  const line = {
    id: l.id, name: l.name, mode: l.mode, colour: l.colour, cap: l.vehicle.capacity, lengthM: lengthOf(l.vehicle, l.mode), player: hash !== null, hash,
    retired: false, services: [], pad: PADDING[l.padding] ?? PADDING.normal, buses: l.buses ?? null,
    tph: l.tripsPerHour ?? { weekday: l.weekdayTripsPerHour, saturday: l.weekdayTripsPerHour, sunday: l.weekdayTripsPerHour },
  };
  net.lines.push(line);
  const m = MODE[l.mode];
  for (const sv of l.services) {
    if (sv.stops.length < 2) continue;
    // A bus route's turnaround (sv.turn, from the worker: the streets on from the end of this direction to its other
    // direction's first stop) carries on the path past the last stop, so a bus drives it after its run.
    // A loop whose path ends away from where it starts (the 510's ends at Queens Quay, its first stop at Union) drives
    // back to its start the same way after its last stop, so it sets off again where it is (loopBack).
    const back = sv.loop ? loopBack(sv.path, kx, ky) : null;
    const pts = sv.turn?.length ? [...sv.path, ...sv.turn] : back ? [...sv.path, ...back] : sv.path;
    const path = new Float64Array(pts.flat());
    const cum = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) {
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
      // else at the mode's speed. `street` (outbound order, LRT): legs at street level, run on the road and its
      // signals once the worker gives the service its streets; the others keep these minutes (`fixed`, NaN for a
      // street leg).
      const n = st.length;
      const fixed = sv.street ? new Float64Array(n - 1) : null;
      for (let k = 1; k < s.length; k++) {
        const i = d === 0 ? k - 1 : n - 1 - k;
        const given = sv.legMin?.[i];
        const leg = given ?? (Math.abs(pos[k] - pos[k - 1]) / 1000 / m.cruiseKmh) * 60;
        if (fixed) fixed[k - 1] = sv.street[i] ? NaN : leg;
        arrive.push(depart[k - 1] + leg);
        depart.push(arrive[k] + m.dwellMin);
      }
      // node0: this direction's first route stop, a stable key for riders waiting at its stops.
      const dir = { stops: s, pos, arrive, depart, fixed, node0: net.routeStops, roadAt: road ? order.map((k) => road.stopAt[k]) : null };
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
    const service = { line: li, path, cum, loop: sv.loop, oneWay: sv.oneWay ?? null, dirs, share: 1, retired: false, road, street: sv.street ?? null, quad: sv.quad ?? null, sib: null,
      inCity: all ? inside / all : 1, turn: null };
    if ((sv.turn || back) && cum[cum.length - 1] - at[at.length - 1] > 1) {
      const end = cum[cum.length - 1];
      service.turn = { end, min: ((end - at[at.length - 1]) / 1000 / TURN.kmh) * 60 + TURN.extraMin };
    }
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

// The way back to a loop's start from the end of its path ([lon, lat] points): back along the path from its point
// nearest the end (within 60 m, else straight across). Null when the path already ends where it starts.
function loopBack(path, kx, ky) {
  const d = (a, b) => Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * ky);
  const end = path[path.length - 1];
  if (d(path[0], end) < 1) return null;
  let best = 0;
  for (let i = 1; i < path.length / 2; i++) if (d(path[i], end) < d(path[best], end)) best = i;
  return d(path[best], end) < 60 ? path.slice(0, best + 1).reverse() : [path[0]];
}

// A service's streets: {edges (street edge ids, in order), ends (metres along at each edge's end), stopAt (each
// stop's metres along, in the service's stop order)}, in its own road coordinates. Its signals are found when
// first needed (roadSignals).
const roadOf = (r) => ({ edges: Int32Array.from(r.edges), ends: Float64Array.from(r.ends), stopAt: Float64Array.from(r.stopAt) });

// Give road-running services their streets after the network is built (streetcars, matched by the worker):
// Map service -> road (see roadOf). Services not in the map keep their timetable.
export function attachRoads(net, roads) {
  net.roadEpoch = (net.roadEpoch ?? 0) + 1;
  for (const [v, r] of roads) {
    const sv = net.services[v];
    sv.road = roadOf(r);
    sv.dirs.forEach((dir, d) => {
      dir.roadAt = d === 0 ? sv.road.stopAt : Float64Array.from(sv.road.stopAt).reverse();
      dir.prof = null;
      dir.stand = null;
    });
    freeProfiles(net, sv);
  }
  finalize(net);
}

// Which way a road runs along each of its edges (1: along a->b), found once.
export function roadFwd(net, road) {
  if (road.fwd) return road.fwd;
  const { a, b } = net.streets;
  const { edges } = road;
  const fwd = new Uint8Array(edges.length).fill(1);
  if (a) {
    for (let i = 0; i < edges.length; i++) {
      const k = edges[i];
      if (i + 1 < edges.length) {
        const k2 = edges[i + 1];
        fwd[i] = b[k] === a[k2] || b[k] === b[k2] ? 1 : 0;
      } else if (i > 0) {
        const k0 = edges[i - 1];
        fwd[i] = a[k] === a[k0] || a[k] === b[k0] ? 1 : 0;
      }
    }
  }
  road.fwd = fwd;
  return fwd;
}

// The slowdown on a road's edge i for a vehicle going along the road (back: the other way): rr is net.transitRatio's
// {F, B, own} (per street edge, each way, 1 where a bus lane frees it; own: by way, 1 where a streetcar has its own lane), or
// null for free flow.
function edgeRatio(rr, road, i, back) {
  if (!rr) return 1;
  return slowed(rawRatio(rr, road, i, back), rr.period);
}
const slowed = (raw, period) => (1 + QUEUE.share * (raw - 1)) / (raw > 1.0005 ? FRICTION[period] ?? 1 : 1);
// The pace a street's buses or streetcars keep (of `cruise`), as its routes' timetables have it (data pace.json).
const paceOn = (net, mode, e) => (mode === 'bus' ? net.streets.pace?.bus : net.streets.pace?.rail)?.[e] ?? 1;
// How fast they go along street edge e between the lights with no traffic, km/h. own: on rails in a lane of their own, where the
// street's speed limit isn't theirs (user's rule, 2026-12-30).
function runKmh(net, mode, e, own) {
  const { maxKmh, cruise } = MODE[mode].road;
  return Math.min(maxKmh, own ? maxKmh * cruise : (net.streets.kmh[e] || DEFAULT_KMH) * cruise) * paceOn(net, mode, e);
}
const ownLane = (rr, road, i, back) => rr?.own?.[2 * road.edges[i] + ((road.fwd[i] === 1) !== back ? 0 : 1)] === 1;
const rawRatio = (rr, road, i, back) => ((road.fwd[i] === 1) !== back ? rr.F : rr.B)[road.edges[i]];

// Minutes to the end of each of a road's edges for a vehicle of `mode` going along it (back: the other way; minutes
// still counted from the road's start). rr: see edgeRatio. own: its line has its own tracks all the way.
function roadClock(net, road, mode, rr, back = false, own = false) {
  const T = new Float64Array(road.edges.length);
  roadFwd(net, road);
  let t = 0;
  let prev = 0;
  for (let i = 0; i < road.edges.length; i++) {
    const v = runKmh(net, mode, road.edges[i], own || ownLane(rr, road, i, back));
    t += ((road.ends[i] - prev) / 1000 / v) * 60 * edgeRatio(rr, road, i, back);
    prev = road.ends[i];
    T[i] = t;
  }
  return T;
}

// Expected minutes of waiting before each of a road's signals (a last one: in all), going along it (back: the other way),
// with the queues of rr's traffic.
function waitsAlong(net, road, mode, rr, back, turn = 0) {
  const sig = roadSignals(net, road);
  const cum = new Float64Array(sig.m.length + 1);
  for (let i = 0; i < sig.m.length; i++) cum[i + 1] = cum[i] + signalMeanQueued(net.signals, sig, i, back, lineAt(net, road, sig, i, rr, back), turn);
  return cum;
}

// Minutes from the road's start to metres x along it, with the expected wait at each signal before x (cum: waitsAlong).
function clockAt(road, T, x, cum) {
  const { ends } = road;
  const sig = road.sig;
  let n = 0;
  while (sig && n < sig.m.length && sig.m[n] < x) n++;
  const wait = sig ? cum[n] : 0;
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
function roadTimes(net, sv, dir, rr) {
  const mode = net.lines[sv.line].mode;
  const m = MODE[mode];
  const back = dir.roadAt.length > 1 && dir.roadAt[0] > dir.roadAt[dir.roadAt.length - 1];
  const own = ownWay(net.lines[sv.line]);
  const T = roadClock(net, sv.road, mode, rr, back, own);
  const cum = waitsAlong(net, sv.road, mode, rr, back, own ? TURN_SEC : 0);
  const arrive = [0];
  const depart = [0];
  for (let k = 1; k < dir.stops.length; k++) {
    const f = dir.fixed?.[k - 1];
    const run = f >= 0 ? f : Math.abs(clockAt(sv.road, T, dir.roadAt[k], cum) - clockAt(sv.road, T, dir.roadAt[k - 1], cum)) + m.road.accelMin;
    arrive.push(depart[k - 1] + run);
    depart.push(arrive[k] + m.dwellMin);
  }
  return { arrive, depart };
}

// End-to-end minutes on a road (roadOf's shape, stops at road.stopAt) for vehicles leaving in this period, for the
// route tool's estimates.
export function roadRunMinutes(net, mode, road, kind, period) {
  const r = roadOf(road);
  const rr = net.transitRatio?.(kind, SERVICE_TO_ROAD[period], mode) ?? null;
  const T = roadClock(net, r, mode, rr);
  const cum = waitsAlong(net, r, mode, rr, false);
  const m = MODE[mode];
  const n = r.stopAt.length;
  return Math.abs(clockAt(r, T, r.stopAt[n - 1], cum) - clockAt(r, T, r.stopAt[0], cum)) + (n - 1) * m.road.accelMin + Math.max(0, n - 2) * m.dwellMin;
}

// Minutes a line's vehicles take between two of its stops ([lon, lat] each) at a time, on average both ways, stops and lights
// included; null if it doesn't run between them.
export function lineRunMinutes(net, id, from, to, kind, period) {
  const near = (dir, [lon, lat]) => dir.stops.findIndex((s) => Math.hypot((net.stops[s].lon - lon) * 80, (net.stops[s].lat - lat) * 111) < 0.15);
  const ways = [[], []];
  net.services.forEach((sv, v) => {
    if (net.lines[sv.line].id !== id) return;
    sv.dirs.forEach((dir, d) => {
      const [i, j] = [near(dir, from), near(dir, to)];
      if (i < 0 || j < 0 || i === j) return;
      const p = profileOf(net, v, d, kind, period);
      ways[i < j ? 0 : 1].push(p.arrive[Math.max(i, j)] - p.depart[Math.min(i, j)]);
    });
  });
  const runs = ways.filter((w) => w.length).map((w) => w.reduce((a, b) => a + b, 0) / w.length);
  return runs.length ? runs.reduce((a, b) => a + b, 0) / runs.length : null;
}

// Free-flow times become the default timetable (used when no congestion is known).
function freeProfiles(net, sv) {
  if (!net.streets) return;
  for (const dir of sv.dirs) Object.assign(dir, roadTimes(net, sv, dir, null));
}

// A direction's timetable for vehicles leaving in this kind of day and service period: {arrive, depart}
// (minutes from leaving the first stop). On streets, from the period's congested road times (net.transitRatio,
// set by the worker; cached until those change); otherwise the fixed one.
export function profileOf(net, v, d, kind, period) {
  const sv = net.services[v];
  const dir = sv.dirs[d];
  if (!sv.road || !net.streets || !net.transitRatio) return dir;
  const line = net.lines[sv.line];
  const rp = SERVICE_TO_ROAD[period];
  const rr = ownWay(line) ? null : net.transitRatio(kind, rp, line.mode);
  const key = `${kind}:${rp}`;
  const epoch = rr?.epoch ?? 0;
  if (!dir.prof) dir.prof = new Map();
  const hit = dir.prof.get(key);
  if (hit && hit.epoch === epoch) return hit;
  const p = { epoch, ...roadTimes(net, sv, dir, rr) };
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
const CROSS_ANGLE = Math.PI / 9; // two named roads meeting at more than this cross, each with its own green
const PHASE_M = 25;
export function signalPlan(streets, sig, kx, ky) {
  const E = streets.edges;
  const N = streets.nodes;
  const n = sig.ped.length;
  const P = { C: new Float32Array(n), off: new Float32Array(n), gMaj: new Float32Array(n), gMin: new Float32Array(n),
    ped: Uint8Array.from(sig.ped), majName: new Int32Array(n), majB: new Float32Array(n), minB: new Float32Array(n),
    x: new Float64Array(n), y: new Float64Array(n), nodeSig: new Map(), edgeSig: new Map(), E, N, kx, ky, geom: streets.geom,
    minName: new Int32Array(n), phases: new Map() };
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
  // A junction's signals are often mapped on each road into it (each its own cluster, within 35 m of it): they share
  // one plan, the junction's, from all its roads (a divided road's two crossings are one junction), so its roads take
  // turns. The first cluster of a junction works it out; the others take it (same).
  const adj = new Map();
  for (let k = 0; k < E.a.length; k++) {
    if (E.cls[k] >= 8 || E.a[k] === E.b[k]) continue;
    for (const v of [E.a[k], E.b[k]]) { if (!adj.has(v)) adj.set(v, []); adj.get(v).push(k); }
  }
  const deg = (v) => adj.get(v)?.length ?? 0;
  const node = new Int32Array(n).fill(-1);
  for (const [v, c] of P.nodeSig) if (node[c] < 0 && deg(v) > 2) node[c] = v;
  for (const [k, list] of P.edgeSig) {
    for (const [at, c] of list) {
      if (node[c] >= 0) continue;
      if (at < 35 && deg(E.a[k]) > 2) node[c] = E.a[k];
      else if (E.len[k] - at < 35 && deg(E.b[k]) > 2) node[c] = E.b[k];
    }
  }
  P.node = node; // (the junction each cluster is at, -1: partway along a street)
  const same = new Int32Array(n).fill(-1);
  P.adj = adj; // node -> the streets at it (no trails)
  P.root = Int32Array.from(same, (_, c) => c); // the cluster that works out each one's plan
  P.juncOf = new Map(); // node -> its junction's first cluster
  const first = new Map();
  for (let c = 0; c < n; c++) {
    if (node[c] < 0) continue;
    P.ped[c] = 0; // (signals.json calls a cluster with none on a junction node a crossing: these are the junction's)
    const group = [node[c]];
    for (let i = 0; i < group.length && group.length < 6; i++) {
      for (const k of adj.get(group[i]) ?? []) {
        const o = E.a[k] === group[i] ? E.b[k] : E.a[k];
        if (E.len[k] < 30 && deg(o) > 2 && !group.includes(o)) group.push(o);
      }
    }
    const key = Math.min(...group);
    if (first.has(key)) { same[c] = P.root[c] = first.get(key); continue; }
    first.set(key, c);
    for (const g of group) P.juncOf.set(g, c);
    for (const g of group) for (const k of adj.get(g)) if (!cand[c].includes(k)) cand[c].push(k);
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
    P.majB[c] = headingAt(P, c, best);
    let minor = -1;
    for (const k of cand[c]) {
      if (P.majName[c] && E.name[k] === P.majName[c]) continue;
      if (angleApart(headingAt(P, c, k), P.majB[c]) < (E.name[k] ? CROSS_ANGLE : Math.PI / 5)) continue;
      if (minor < 0 || rank(k) < rank(minor)) minor = k;
    }
    let C = 60;
    let share = 0.8;
    if (minor >= 0 && !P.ped[c]) {
      const mc = E.cls[minor];
      [C, share] = mc <= 3 ? [120, 0.55] : mc === 4 ? [100, 0.6] : [80, 0.65];
      P.minB[c] = headingAt(P, c, minor);
      P.minName[c] = E.name[minor];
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
  for (let c = 0; c < n; c++) {
    const o = same[c];
    if (o < 0) continue;
    for (const f of ['C', 'off', 'gMaj', 'gMin', 'ped', 'majName', 'minName', 'majB', 'minB']) P[f][c] = P[f][o];
  }
  return P;
}

// A street edge's direction (radians, a to b, in metres), and how far apart two directions are as lines (0–π/2).
function bearingOf(P, k) {
  const { E, N, kx, ky } = P;
  return Math.atan2((N[2 * E.b[k] + 1] - N[2 * E.a[k] + 1]) * ky, (N[2 * E.b[k]] - N[2 * E.a[k]]) * kx);
}
// Its direction where it meets signal c: over its last PHASE_M there, whatever way it bends further on.
function headingAt(P, c, k) {
  const { E, N, kx, ky } = P;
  const [a, b] = [E.a[k], E.b[k]];
  const v = P.node[c];
  const [x, y] = v >= 0 ? [(N[2 * v] / 1e5) * kx, (N[2 * v + 1] / 1e5) * ky] : [P.x[c], P.y[c]];
  const off = (o) => Math.hypot((N[2 * o] / 1e5) * kx - x, (N[2 * o + 1] / 1e5) * ky - y);
  const g = P.geom?.[k];
  if (!g?.length || a === b) return bearingOf(P, k);
  const pts = [[N[2 * a], N[2 * a + 1]]];
  for (let j = 0; j < g.length; j += 2) pts.push([pts.at(-1)[0] + g[j], pts.at(-1)[1] + g[j + 1]]);
  pts.push([N[2 * b], N[2 * b + 1]]);
  if (off(b) < off(a)) pts.reverse();
  const to = (p) => [((p[0] - pts[0][0]) / 1e5) * kx, ((p[1] - pts[0][1]) / 1e5) * ky];
  const p = to(pts.find((q, i) => i && Math.hypot(...to(q)) >= PHASE_M) ?? pts.at(-1));
  return Math.atan2(p[1], p[0]);
}
function angleApart(a, b) {
  const d = Math.abs(a - b) % Math.PI;
  return Math.min(d, Math.PI - d);
}

// Which green a vehicle arriving at signal c along street edge k waits for: 0 the major road's, 1 the minor's.
export function phaseOf(P, c, k) {
  if (P.ped[c]) return 0;
  const name = P.E.name[k];
  if (name && name === P.majName[c]) return 0;
  if (name && name === P.minName[c]) return 1;
  const key = c * 1e6 + k;
  let ph = P.phases.get(key);
  if (ph === undefined) {
    const h = headingAt(P, c, k);
    P.phases.set(key, (ph = angleApart(h, P.majB[c]) <= angleApart(h, P.minB[c]) ? 0 : 1));
  }
  return ph;
}

// Minutes a vehicle reaching signal c on green `ph` at game minute t waits (0 on green).
// turn: seconds of that green it waits first (turnOf).
export function signalWait(P, c, ph, t, turn = 0) {
  const called = P.calls?.get(P.root[c]);
  if (called) {
    const x = t * 60;
    const [from, to] = greenAt(P, called, c, ph, x);
    return Math.max(0, from + Math.min(turn, to - from - 1) - x) / 60;
  }
  const C = P.C[c];
  const into0 = (((t * 60 - P.off[c]) % C) + C) % C - (ph ? P.gMaj[c] + LOST_SEC : 0);
  const into = into0 < 0 ? into0 + C : into0;
  const green = ph ? P.gMin[c] : P.gMaj[c];
  return into < green ? Math.max(0, turn - into) / 60 : (C - into + turn) / 60;
}

// Signal priority, live (2026-12-30, player's ask; applyPriority): at a junction on a stretch with priority, a bus or streetcar
// calls for the light as it sets off towards it. Its green is held until it is through, or else comes early: the crossing
// street keeps leastShare of its own green, leastSec at the fewest. P.calls: junction -> {pri (the greens with priority: 1, 2 or
// both), d: Map switch -> seconds it is moved by, lo and hi: how far it can be, for those already on their way across}. The
// switches are counted along: 2n ends the major green of cycle n, 2n + 1 its minor.
const CALL = { leastShare: 0.4, leastSec: 14, holdSec: 30, clearSec: 2, earlySec: 3 };

// The green `ph` under way at game second x, or else the next: [from, to, its cycle].
function greenAt(P, called, c, ph, x) {
  const C = P.C[c];
  const base = P.off[c] + (ph ? P.gMaj[c] + LOST_SEC : 0);
  const len = ph ? P.gMin[c] : P.gMaj[c];
  for (let n = Math.floor((x - base) / C) - 1; ; n++) {
    const to = base + n * C + len + (called.d.get(2 * n + ph) ?? 0);
    if (x < to) return [base + n * C + (called.d.get(2 * n + ph - 1) ?? 0), to, n];
  }
}

// One coming to signal c on green `ph` calls for it at game minute now: it would be there at minute at, behind n cars.
function callLight(P, c, ph, at, now, n = 0) {
  const called = P.calls?.get(P.root[c]);
  if (!called || !(called.pri & (1 << ph))) return;
  const x = at * 60;
  const nowS = now * 60;
  const least = Math.max(CALL.leastSec, CALL.leastShare * (ph ? P.gMaj[c] : P.gMin[c]));
  const need = x + (60 / QUEUE.sat) * n + CALL.clearSec; // (green until then)
  const [from, to, k] = greenAt(P, called, c, ph, x);
  const hold = (n0, end) => { // the green of cycle n0 (to `end` as it is) held until `need`
    const b = 2 * n0 + ph;
    const by = need - end;
    const has = called.d.get(b) ?? 0;
    const [f2, t2] = greenAt(P, called, c, 1 - ph, end + LOST_SEC + 1); // (the crossing street's, after it)
    if (by <= 0) return true;
    if (end <= nowS || has < 0 || has + by > CALL.holdSec || t2 - f2 - by < least || has + by > (called.hi.get(b) ?? Infinity)) return false;
    called.d.set(b, has + by);
    called.n++; called.sec += by;
    return true;
  };
  if (x >= from) { hold(k, to); return; }
  const before = greenAt(P, called, c, ph, from - P.C[c]); // (the one before; its end may still be ahead)
  if (before[2] === k - 1 && hold(k - 1, before[1])) return;
  // Early: the crossing street's green, under way or still to come, cut short.
  const b = 2 * k + ph - 1;
  const has = called.d.get(b) ?? 0;
  if (has > 0) return;
  const other = greenAt(P, called, c, 1 - ph, from - LOST_SEC - 1);
  const start = Math.max(x - (60 / QUEUE.sat) * n - CALL.earlySec, other[0] + least + LOST_SEC, nowS + LOST_SEC, from - has + (called.lo.get(b) ?? -Infinity));
  if (start >= from - 0.5) return;
  called.d.set(b, has + start - from);
  called.n++; called.sec += from - start;
  if (called.d.size > 24) for (const m of [called.d, called.lo, called.hi]) for (const q of m.keys()) if (q < b - 8) m.delete(q);
}

// One will go through signal c on green `ph` at game minute t: the light is kept for it.
function keepLight(P, c, ph, t) {
  const called = P.calls?.get(P.root[c]);
  if (!called) return;
  const x = t * 60;
  const [from, to, n] = greenAt(P, called, c, ph, x);
  if (x < from) return;
  const b = 2 * n + ph;
  called.hi.set(b - 1, Math.min(called.hi.get(b - 1) ?? Infinity, x - from + (called.d.get(b - 1) ?? 0)));
  called.lo.set(b, Math.max(called.lo.get(b) ?? -Infinity, x + 1 - to + (called.d.get(b) ?? 0)));
}

// The lights called for, as they are about game minute t, for the map: a light's green (clusters and greens as c × 2 + ph in
// `lights`, −1 none) as [its place there, the second it starts (mod 1200), its length], where it isn't the usual one.
export function calledNow(P, lights, t) {
  const out = [];
  if (!P.calls?.size) return out;
  const x = t * 60;
  if (lights.calls !== P.calls) { // (those that can be called for, looked up once)
    lights.calls = P.calls;
    lights.on = [...lights.keys()].filter((i) => lights[i] >= 0 && P.calls.has(P.root[lights[i] >> 1]));
  }
  for (const i of lights.on) {
    const c = lights[i] >> 1;
    const called = P.calls.get(P.root[c]);
    if (!called.d.size) continue;
    const [from, to] = greenAt(P, called, c, lights[i] & 1, x - LOST_SEC);
    out.push(i, ((from % 1200) + 1200) % 1200, to - from);
  }
  return out;
}

// The traffic coming up to signal c on green `ph` where its street is `ratio` times slower than free: {q (cars a minute
// a lane), over (those left from the last green, on average)}, or null: next to none.
function traffic(P, c, ph, ratio, period) {
  if (!(ratio > 1.0005)) return null;
  const load = Math.min(QUEUE.maxLoad, (QUEUE.day[period] ?? 1) * ((ratio - 1) / QUEUE.alpha) ** (1 / QUEUE.beta));
  const cap = (QUEUE.sat * (ph ? P.gMin[c] : P.gMaj[c])) / P.C[c];
  const x = load - 1;
  return { q: Math.min(0.98, load) * cap, over: Math.min(QUEUE.maxCars, 3.75 * (x + Math.sqrt(x * x + load / (3.75 * cap))) * cap) };
}
// The same at signal i of a road (sig: roadSignals), by the street it is come to on, going along the road or back.
function lineAt(net, road, sig, i, rr, back) {
  return rr ? traffic(net.signals, sig.c[i], back ? sig.phB[i] : sig.ph[i], rawRatio(rr, road, back ? sig.inB[i] : sig.in[i], back), rr.period) : null;
}

// The cars standing in a lane at signal c on green `ph` at game minute t (tr: traffic).
function carsWaiting(P, c, ph, tr, t) {
  if (!tr) return 0;
  const C = P.C[c];
  const called = P.calls?.get(P.root[c]);
  let cycle;
  let into; // (green, then red)
  let red;
  let since; // minutes since it turned red
  if (called) {
    const x = t * 60;
    const [from, , n] = greenAt(P, called, c, ph, x);
    red = x < from;
    cycle = red ? n - 1 : n;
    into = red ? 0 : x - from;
    since = Math.max(0, x - (P.off[c] + (ph ? P.gMaj[c] + LOST_SEC + P.gMin[c] : P.gMaj[c]) + (n - 1) * C + (called.d.get(2 * (n - 1) + ph) ?? 0))) / 60;
  } else {
    const x = t * 60 - P.off[c] - (ph ? P.gMaj[c] + LOST_SEC : 0);
    const green = ph ? P.gMin[c] : P.gMaj[c];
    cycle = Math.floor(x / C);
    into = x - cycle * C;
    red = into >= green;
    since = (red ? into - green : into + C - green) / 60;
  }
  const over = tr.over * 2 * uniform(c * 2 + ph, red ? cycle : cycle - 1, 7);
  return Math.min(QUEUE.maxCars, Math.max(0, over + tr.q * since - (red ? 0 : (QUEUE.sat * into) / 60)));
}

// Minutes until n cars have gone through signal c on green `ph` from game minute t, and it is green (0: now).
function clearWait(P, c, ph, n, t) {
  const called = P.calls?.get(P.root[c]);
  if (called) {
    for (let x = t * 60, guard = 0; ; guard++) {
      const [from, to] = greenAt(P, called, c, ph, x);
      const at = Math.max(x, from);
      if ((60 / QUEUE.sat) * n < to - at || guard > 50) return (at + (60 / QUEUE.sat) * n) / 60 - t;
      n -= ((to - at) * QUEUE.sat) / 60;
      x = to;
    }
  }
  const C = P.C[c] / 60;
  const green = (ph ? P.gMin[c] : P.gMaj[c]) / 60;
  let w = signalWait(P, c, ph, t);
  if (n <= 0) return w;
  // (what is left of the green under way, then whole ones)
  let left = green;
  if (w === 0) {
    const x = ((((t * 60 - P.off[c]) % P.C[c]) + P.C[c]) % P.C[c]) - (ph ? P.gMaj[c] + LOST_SEC : 0);
    left = green - (x < 0 ? x + P.C[c] : x) / 60;
  }
  for (let guard = 0; guard < 50; guard++) {
    if (n / QUEUE.sat < left) return w + n / QUEUE.sat;
    n -= left * QUEUE.sat;
    w += left + C - green;
    left = green;
  }
  return w;
}

// How many cars go through signal c on green `ph` between game minutes t0 and t1.
function carsThrough(P, c, ph, t0, t1) {
  const called = P.calls?.get(P.root[c]);
  if (called) {
    let sec = 0;
    for (let x = t0 * 60; x < t1 * 60;) {
      const [from, to] = greenAt(P, called, c, ph, x);
      sec += Math.max(0, Math.min(to, t1 * 60) - Math.max(x, from));
      x = to;
    }
    return (sec * QUEUE.sat) / 60;
  }
  const C = P.C[c] / 60;
  const green = (ph ? P.gMin[c] : P.gMaj[c]) / 60;
  const from = (P.off[c] + (ph ? P.gMaj[c] + LOST_SEC : 0)) / 60;
  const G = (t) => { const n = Math.floor((t - from) / C); return n * green + Math.min(green, t - from - n * C); };
  return Math.max(0, G(t1) - G(t0)) * QUEUE.sat;
}

// The average wait at signal i of a road behind its queue (tr: traffic), for timetables: with priority, CALL_LEFT of it.
const CALL_LEFT = 0.5; // (as measured: SPEC §12.2)
function signalMeanQueued(P, sig, i, back, tr, turn = 0) {
  const c = sig.c[i];
  const ph = back ? sig.phB[i] : sig.ph[i];
  const plain = signalMean(P, c, ph, turnOf(P, c, ph, turn));
  const cap = (QUEUE.sat * (ph ? P.gMin[c] : P.gMaj[c])) / P.C[c];
  return (tr ? plain / (1 - tr.q / QUEUE.sat) + tr.over / cap : plain) * (callsFor(P, c, ph) ? CALL_LEFT : 1);
}

// Whether one on green `ph` of signal c has priority there.
const callsFor = (P, c, ph) => ((P.calls?.get(P.root[c])?.pri ?? 0) & (1 << ph)) !== 0;
// Seconds of its green one on tracks of its own waits for the left-turn arrow: none at a pedestrian crossing, or with priority.
const turnOf = (P, c, ph, turn) => (P.ped[c] || callsFor(P, c, ph) ? 0 : turn);
// The average of that wait over a cycle, for timetables.
function signalMean(P, c, ph, turn = 0) {
  const C = P.C[c];
  const red = C - (ph ? P.gMin[c] : P.gMaj[c]) + turn;
  return (red * red) / (2 * C) / 60;
}

// What other traffic waits on average (signalDelays): at a junction with your signal priority (P.tsp, carPriority) with
// the green its buses and streetcars call for taken from the crossing road.
function signalMeanCars(P, c, ph) {
  const t = P.tsp?.get(c);
  const C = P.C[c];
  const g = (ph ? P.gMin : P.gMaj)[c] + (t ? (ph === t.ph ? t.d : -t.d) : 0);
  return ((C - g) ** 2) / (2 * C) / 60;
}

// Signal priority (M7 stage 2, player's choice 2026-12-21; live since 2026-12-30): along a stretch you give it, buses and
// streetcars call for the light (callLight). priority: [{edges}] → P.priority: Map cluster -> Set of the stretch's edges
// at it; P.calls.
const PRIORITY_EXT_SEC = 14; // green moved to the priority road per bus or streetcar calling for it, on average
export function applyPriority(P, streets, priority) {
  P.priority = new Map();
  P.tsp = new Map();
  P.calls = new Map();
  const E = streets.edges;
  const add = (c, k) => {
    if (c === undefined) return;
    if (!P.priority.has(c)) P.priority.set(c, new Set());
    P.priority.get(c).add(k);
  };
  for (const s of priority) {
    for (const k of s.edges ?? []) {
      if (k >= E.a.length) continue;
      for (const [, c] of P.edgeSig.get(k) ?? []) add(c, k);
      add(P.nodeSig.get(E.a[k]), k);
      add(P.nodeSig.get(E.b[k]), k);
    }
  }
  for (const [c, ks] of P.priority) {
    const r = P.root[c];
    if (!P.calls.has(r)) P.calls.set(r, { pri: 0, d: new Map(), lo: new Map(), hi: new Map(), n: 0, sec: 0 });
    for (const k of ks) P.calls.get(r).pri |= 1 << phaseOf(P, c, k);
  }
}

// Minutes a bus takes along a stretch of road (ways: city edge × 2 + 1 going against a->b, in order) at a period's
// transit slowdowns (rr: the worker's transitRatio, null for empty roads), with the signals' average waits. [now, on empty roads].
export function busStretchMinutes(net, rr, ways) {
  const { len, a, b } = net.streets;
  const P = net.signals;
  let now = 0;
  let free = 0;
  for (const w of ways) {
    const k = w >> 1;
    const fwd = (w & 1) === 0;
    const run = (len[k] / 1000 / runKmh(net, 'bus', k, false)) * 60;
    const slow = rr ? (fwd ? rr.F : rr.B)[k] : 1;
    let sig = 0;
    let queued = 0;
    if (P) {
      const wait = (c) => {
        if (freeAt(P, c, k)) return;
        const at = { c: [c], ph: [phaseOf(P, c, k)] };
        sig += signalMeanQueued(P, at, 0, false, null);
        queued += signalMeanQueued(P, at, 0, false, traffic(P, c, at.ph[0], slow, rr?.period));
      };
      for (const [, c] of P.edgeSig.get(k) ?? []) wait(c);
      const c = P.nodeSig.get(fwd ? b[k] : a[k]);
      if (c !== undefined) wait(c);
    }
    now += run * slowed(slow, rr?.period) + queued;
    free += run + sig;
  }
  return [now, free];
}

// What signal priority costs other traffic, junction by junction: each bus or streetcar on the priority road moves
// PRIORITY_EXT_SEC of green to it when it comes (calls a cycle: weekday daytime trips through the junction), up to
// leaving the crossing road what callLight does. Sets P.tsp: Map cluster -> {ph (the priority road's green), d (seconds moved)}.
export function carPriority(net) {
  const P = net.signals;
  if (!P?.priority) return;
  P.tsp = new Map();
  if (!P.priority.size) return;
  const calls = new Map(); // cluster -> transit vehicles an hour through it on the priority road
  net.services.forEach((sv, v) => {
    if (!sv.road || sv.retired) return;
    let tph = 0;
    for (let h = 7; h < 19; h++) { const hw = headway(net, v, 'weekday', h); if (hw !== Infinity) tph += 60 / hw; }
    tph = (tph / 12) * sv.dirs.length;
    if (!tph) return;
    const seen = new Set();
    for (const k of sv.road.edges) {
      for (const [c, ks] of P.priority) if (!seen.has(c) && ks.has(k)) { seen.add(c); calls.set(c, (calls.get(c) ?? 0) + tph); }
    }
  });
  for (const [c, ks] of P.priority) {
    const n = calls.get(c);
    if (!n) continue;
    const ph = phaseOf(P, c, ks.values().next().value);
    const other = ph ? P.gMaj[c] : P.gMin[c];
    const d = Math.max(0, Math.min(PRIORITY_EXT_SEC * Math.min(1, (n * P.C[c]) / 3600), other - Math.max(CALL.leastSec, CALL.leastShare * other)));
    if (d > 0) P.tsp.set(c, { ph, d });
  }
}

// Grade separations (M7 stage 1 part 2): a junction whose through road passes over or under it. grades: [{lon, lat,
// through (a street name)}]. The through road's edges at the junction are kept on the plan (P.grades), and its traffic
// (cars, buses, streetcars) no longer meets that junction's signal; the crossing road still does.
const GRADE_M = 60;
export function applyGrades(P, streets, grades) {
  P.grades = [];
  const E = streets.edges;
  const N = streets.nodes;
  for (const g of grades) {
    const x = g.lon * P.kx;
    const y = g.lat * P.ky;
    const name = streets.names.indexOf(g.through);
    if (name < 0) continue;
    const edges = new Set();
    for (let k = 0; k < E.a.length; k++) {
      if (E.name[k] !== name) continue;
      const near = (n) => Math.hypot((N[2 * n] / 1e5) * P.kx - x, (N[2 * n + 1] / 1e5) * P.ky - y) < GRADE_M;
      if (near(E.a[k]) || near(E.b[k])) edges.add(k);
    }
    if (edges.size) P.grades.push({ x, y, edges });
  }
}
// Whether traffic coming along edge k passes signal cluster c on a grade separation.
export const freeAt = (P, c, k) => !!P.grades?.some((g) => g.edges.has(k) && Math.hypot(P.x[c] - g.x, P.y[c] - g.y) < GRADE_M);

// Cars wait at signals too (M7 stage 1 part 2, player's choice 2026-12-21): per arc of the roads (roads.js), the
// average wait at each signal it meets, minutes, by the green of the road it comes in on. Each signal counts once
// an arc, and not within 35 m after the junction it leaves (that one's approaches belong to the arc ending there).
export function signalDelays(R, P) {
  const out = new Float32Array(R.A);
  const { E } = P;
  for (let a = 0; a < R.A; a++) {
    let cur = R.arcNode0[a];
    let m = 0;
    let wait = 0;
    const met = new Set();
    const meet = (c, k, at) => {
      if (at < 35 || met.has(c) || freeAt(P, c, k)) return;
      met.add(c);
      wait += signalMeanCars(P, c, phaseOf(P, c, k));
    };
    for (const k of R.arcEdges[a]) {
      const ab = E.a[k] === cur;
      for (const [at, c] of P.edgeSig.get(k) ?? []) meet(c, k, m + (ab ? at : E.len[k] - at));
      m += E.len[k];
      cur = ab ? E.b[k] : E.a[k];
      const c = P.nodeSig.get(cur);
      if (c !== undefined) meet(c, k, m);
    }
    out[a] = wait;
  }
  return out;
}

// The signals along a road, found once: {m (metres along, ascending), c (cluster), ph and phB (the green
// waited for going forwards and backwards), in and inB (the road's edge it is come to on, each way)}. Two signals of one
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
        if (freeAt(P, c, k)) continue; // (over or under it)
        const f = Math.min(1, at / (E.len[k] || 1));
        const ph = phaseOf(P, c, k);
        out.push([start + (ends[i] - start) * (ab ? f : 1 - f), c, ph, ph, i, i]);
      }
      if (i + 1 < edges.length) {
        const c = P.nodeSig.get(endNode);
        if (c !== undefined && !(freeAt(P, c, k) && freeAt(P, c, edges[i + 1]))) {
          out.push([ends[i], c, phaseOf(P, c, k), phaseOf(P, c, edges[i + 1]), i, i + 1]);
        }
      }
    }
    out.sort((a, b) => a[0] - b[0]);
  }
  // (of one intersection's, each way takes the first it comes to: its street in, not the one it turns onto)
  const keep = [];
  for (const x of out) {
    const o = keep[keep.length - 1];
    if (o?.[1] === x[1]) { o[3] = x[3]; o[5] = x[5]; } else keep.push(x);
  }
  const sig = { m: Float64Array.from(keep, (s) => s[0]), c: Int32Array.from(keep, (s) => s[1]),
    ph: Uint8Array.from(keep, (s) => s[2]), phB: Uint8Array.from(keep, (s) => s[3]),
    in: Int32Array.from(keep, (s) => s[4]), inB: Int32Array.from(keep, (s) => s[5]) };
  road.sig = sig;
  return sig;
}

// Minutes driving a road from metres a to b (a < b), going along it (back: the other way). rr, own: see roadClock.
function driveMin(net, road, mode, rr, a, b, back = false, own = false) {
  roadFwd(net, road);
  const { edges, ends } = road;
  let lo = 0;
  let hi = ends.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ends[mid] <= a) lo = mid + 1; else hi = mid; }
  let t = 0;
  for (let i = lo; i < edges.length; i++) {
    const s = i ? ends[i - 1] : 0;
    if (s >= b) break;
    const over = Math.min(b, ends[i]) - Math.max(a, s);
    if (over > 0) t += (over / 1000 / runKmh(net, mode, edges[i], own || ownLane(rr, road, i, back))) * 60 * edgeRatio(rr, road, i, back);
  }
  return t;
}

// Where a street direction's vehicles stand, clear of the junctions (a vehicle's metres are its middle, but its front
// waits at the stop line, and at a stop on a corner the whole of it stands before or after the junction): {at (each
// stop's metres along the drawn path), r (metres along the road, between the lights met before the stop and after it),
// lights (each leg's: legLights)}. Kept until its signals or the vehicles' length change. The ends of a
// rail line, and LRT stops (their platforms are drawn), stay where they are.
// boxM: a junction's stop line back from the edge of the street across (as the lines drawn, on average), at a signal and
// elsewhere; nearM: how far from a stop junctions count; farM: a stop this far past the middle is a far-side one.
const STAND = { boxM: [14, 3], nearM: 90, farM: 15, maxM: 70, orderM: 5 };
function standsOf(net, sv, dir) {
  const sig = roadSignals(net, sv.road);
  const line = net.lines[sv.line];
  if (dir.stand?.sig === sig && dir.stand.len === line.lengthM) return dir.stand;
  const at = dir.pos.slice();
  const r = Float64Array.from(dir.roadAt);
  const n = at.length;
  const st = (dir.stand = { sig, len: line.lengthM, at, r, lights: [], boxes: null });
  if (!net.signals) return st;
  const boxes = (st.boxes = junctionBoxes(net, sv, dir));
  const sp = Math.sign(dir.pos[n - 1] - dir.pos[0]) || 1;
  const sr = Math.sign(dir.roadAt[n - 1] - dir.roadAt[0]) || 1;
  const h = line.lengthM / 2 + 0.5;
  for (let k = 0; k < n; k++) {
    const p = dir.pos[k];
    // (metres past the stop, the way it goes)
    const by = boxes.filter((b) => Math.abs(b.r - dir.roadAt[k]) < STAND.nearM).map((b) => ({ a: (b.a - p) * sp, b: (b.b - p) * sp, c: b.c }));
    let x = 0;
    if (k > 0 && (k < n - 1 || sv.turn) && line.mode !== 'lrt') {
      const lo = Math.max(-STAND.maxM, (at[k - 1] - p) * sp + STAND.orderM);
      const hi = k < n - 1 ? Math.min(STAND.maxM, (dir.pos[k + 1] - p) * sp - STAND.orderM) : 0;
      let best = Infinity;
      for (const y of [0, ...by.map((b) => b.a - h), ...by.map((b) => b.b + h)]) {
        if (y !== 0 && (y < lo || y > hi)) continue;
        let cost = Math.abs(y);
        for (const b of by) {
          if (y + h > b.a + 0.01 && y - h < b.b - 0.01) cost += b.c >= 0 ? 1000 : 30;
          else if (y > 0 && b.c >= 0 && b.b <= y && (b.a + b.b) / 2 > -STAND.farM) cost += 40; // (before the lights, unless the stop is well past them)
        }
        if (cost < best - 0.01) { best = cost; x = y; }
      }
    }
    at[k] = p + sp * x;
    r[k] = dir.roadAt[k] + sr * x;
    // Every light of a junction it stands before comes after the stop, and the other way round.
    for (const b of by) {
      if (b.c < 0) continue;
      const before = x < (b.a + b.b) / 2;
      for (let i = 0; i < sig.m.length; i++) {
        if (net.signals.root[sig.c[i]] !== b.c || Math.abs(sig.m[i] - dir.roadAt[k]) > STAND.nearM) continue;
        if (before ? (sig.m[i] - r[k]) * sr <= 0 : (sig.m[i] - r[k]) * sr >= 0) r[k] = sig.m[i] + (before ? -0.1 : 0.1) * sr;
      }
    }
    if (k > 0 && (r[k] - r[k - 1]) * sr < 0) r[k] = r[k - 1];
  }
  return st;
}

// The junctions along a street direction in the order met, each from its first stop line to clear of its far side:
// {a, b (metres along the drawn path), r (the road's, its first node), c (its signals' cluster, −1: none)}. The nodes
// of one with signals (a divided road's two) are one.
function junctionBoxes(net, sv, dir) {
  const P = net.signals;
  const { E, N } = P;
  const { road } = sv;
  const n = dir.pos.length;
  const sp = Math.sign(dir.pos[n - 1] - dir.pos[0]) || 1;
  const back = dir.roadAt[n - 1] < dir.roadAt[0];
  const out = [];
  let k = 0;
  for (let j = 0; j + 1 < road.edges.length; j++) {
    const i = back ? road.edges.length - 2 - j : j;
    const e = road.edges[i];
    const o = road.edges[i + 1];
    const node = E.a[e] === E.a[o] || E.a[e] === E.b[o] ? E.a[e] : E.b[e];
    const at = P.adj.get(node);
    if (!at || at.length < 3) continue;
    let c = P.juncOf.get(node) ?? -1;
    if (c >= 0 && freeAt(P, c, e) && freeAt(P, c, o)) continue; // (over or under it)
    const m = road.ends[i];
    while (k < n - 2 && (back ? m < dir.roadAt[k + 1] : m > dir.roadAt[k + 1])) k++;
    const [ra, rb, pa, pb] = [dir.roadAt[k], dir.roadAt[k + 1], dir.pos[k], dir.pos[k + 1]];
    const p = nearPath(net, sv, pa + ((pb - pa) * (m - ra)) / (rb - ra || 1), (N[2 * node] / 1e5) * P.kx, (N[2 * node + 1] / 1e5) * P.ky);
    // Half the street across: its widest edge here that isn't this one's.
    let half = 0;
    for (const x of at) {
      if (x === e || x === o || angleApart(bearingOf(P, x), bearingOf(P, e)) < Math.PI / 6) continue;
      half = Math.max(half, (E.lanes[x] || 1) * (E.oneway[x] ? 1.7 : 3.3));
    }
    if (!half) { if (c < 0) continue; half = 3.3; }
    const w = half + STAND.boxM[c >= 0 ? 0 : 1];
    const prev = out[out.length - 1];
    if (prev && c >= 0 && prev.c === c && Math.abs(prev.r - m) < 60) { if ((p + sp * w - prev.b) * sp > 0) prev.b = p + sp * w; continue; }
    out.push({ a: p - sp * w, b: p + sp * w, r: m, c });
  }
  return out;
}

// A street leg's lights, found once per direction and leg: {p0, p1 (where vehicles stand at its stops, metres along
// the drawn path), r0, r1 (along the road), lights: [{p (drawn path metres of a vehicle waiting at it, its front at
// the stop line), r (road metres), s (the road's signal index)}] in the order met}. The sim times the leg on the drawn
// path's own metres (the road's only for congestion, between the same points), so the map shows a vehicle covering the
// distance the sim gave it time for. An intersection met at two points a few metres apart (its stop lines) is one place
// to wait.
const OFF_PATH_M = 70;
function legLights(net, sv, dir, k) {
  const st = standsOf(net, sv, dir);
  const cache = st.lights;
  if (cache[k]) return cache[k];
  const p0 = st.at[k];
  const p1 = st.at[k + 1];
  const r0 = st.r[k];
  const r1 = st.r[k + 1];
  const { sig } = st;
  const lights = [];
  if (net.signals && sig.m.length) {
    const P = net.signals;
    const h = st.len / 2 + 0.5;
    const fwd = r1 >= r0;
    let i = 0;
    while (i < sig.m.length && sig.m[i] <= Math.min(r0, r1)) i++;
    let j = i;
    while (j < sig.m.length && sig.m[j] < Math.max(r0, r1)) j++;
    const sgn = Math.sign(p1 - p0) || 1;
    const end = Math.max(1, Math.abs(p1 - p0) - 1);
    for (let n = 0; n < j - i; n++) {
      const s = fwd ? i + n : j - 1 - n;
      const c = P.root[sig.c[s]];
      const prev = lights[lights.length - 1];
      if (prev && P.root[sig.c[prev.s]] === c && Math.abs(sig.m[s] - prev.m) < 60) continue;
      // The stop line of its junction, or (a crossing on its own) just before it.
      const box = st.boxes.find((b) => b.c === c && Math.abs(b.r - sig.m[s]) < 60);
      const line = box ? box.a : nearPath(net, sv, p0 + ((p1 - p0) * (sig.m[s] - r0)) / (r1 - r0 || 1), P.x[sig.c[s]], P.y[sig.c[s]], p0, p1) - sgn * 3;
      const x = Math.min(end, Math.max(1, (line - p0) * sgn - h, prev ? (prev.p - p0) * sgn : 0));
      // Where the road and the drawn path part, a light may be nowhere near the path, or two land on one spot: the nearer.
      const [lon, lat] = pointAt(sv, p0 + sgn * (x + h));
      const off = Math.hypot(lon * net.kx - P.x[sig.c[s]], lat * net.ky - P.y[sig.c[s]]);
      if (off > OFF_PATH_M) continue;
      const l = { p: p0 + sgn * x, r: 0, m: sig.m[s], s, off };
      if (prev && Math.abs(prev.p - l.p) < 1) { if (off < prev.off) lights[lights.length - 1] = l; } else lights.push(l);
    }
    // (the road's metres there: its share of the way, as the stops at both ends stand back from their junctions too)
    for (const l of lights) l.r = r0 + ((r1 - r0) * (l.p - p0)) / (p1 - p0 || 1);
  }
  return (cache[k] = { p0, p1, r0, r1, lights });
}

// Road metres for drawn-path metres p on a leg (between the points where the two meet: stops and lights).
function roadOfPath(leg, p) {
  const { p0, p1, r0, r1, lights } = leg;
  let pa = p0;
  let ra = r0;
  for (let i = 0; i <= lights.length; i++) {
    const pb = i < lights.length ? lights[i].p : p1;
    const rb = i < lights.length ? lights[i].r : r1;
    if ((p - pb) * (p1 - p0) <= 0 || i === lights.length) return ra + ((rb - ra) * (p - pa)) / (pb - pa || 1);
    pa = pb;
    ra = rb;
  }
  return r1;
}

// ------------------------------------------------------------------ motion
// A motion profile (SPEC §12.4, motion rewrite): pieces of even acceleration, PIECE numbers each in a flat array:
// [start (minutes; into its run, on a vehicle), metres along the drawn path, speed (metres a minute, signed along
// the path), acceleration (signed), stop (1: standing at a stop for riders)]. Each lasts until the next one starts
// (a later piece starting at the same minute replaces it).
const PIECE = 5;

// The piece of a profile under way at minute t (its index in M).
function pieceAt(M, t) {
  let lo = 0;
  let hi = M.length / PIECE - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (M[mid * PIECE] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo * PIECE;
}

// Where a profile has a vehicle at minute t.
function motionAt(M, t) {
  let lo = 0;
  let hi = M.length / PIECE - 1;
  if (t <= M[0]) return M[1];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (M[mid * PIECE] <= t) lo = mid;
    else hi = mid - 1;
  }
  const o = lo * PIECE;
  const dt = t - M[o];
  return M[o + 1] + M[o + 2] * dt + 0.5 * M[o + 3] * dt * dt;
}

// One stretch of d metres from speed u to w, no faster than C (u, w ≤ C), speeding up and braking at A: pieces
// from minute t and metres s appended to out ([minute, metres, speed, acceleration, 0]). Returns the minutes taken.
function stretch(out, t, s, u, w, C, d, A) {
  if (d <= 1e-6) return 0;
  const vp = Math.sqrt((u * u + w * w) / 2 + A * d); // the fastest it gets, speeding up and then braking
  if (vp < u - 1e-6) { // (it came in too fast to brake at A: it brakes harder)
    out.push(t, s, u, (w * w - u * u) / (2 * d), 0);
    return (2 * d) / (u + w);
  }
  const top = Math.max(u, w, Math.min(vp, C));
  const da = (top * top - u * u) / (2 * A);
  const db = (top * top - w * w) / (2 * A);
  let T = 0;
  if (top > u + 1e-9) { out.push(t, s, u, A, 0); T += (top - u) / A; }
  if (d - da - db > 1e-6) { out.push(t + T, s + da, top, 0, 0); T += (d - da - db) / top; }
  if (top > w + 1e-9) { out.push(t + T, s + d - db, top, -A, 0); T += (top - w) / A; }
  return T;
}

// The quickest way on from metres s0 (minute t0, speed v0) through a leg's points (pts: metres from its start,
// ascending, the last its end; caps[i] the most speed between pts[i] and pts[i + 1]), speeding up and braking at A:
// standing at the points in `stand` (point index -> minutes, or −1 − the minute it may go on) and at the end if
// stopEnd (else going through it no faster than endCap). Returns {P: pieces from t0 (metres from the leg's start),
// at: the minute it reaches each point ahead, t, v: at the end}.
function plan(s0, t0, v0, pts, caps, stand, stopEnd, endCap, A) {
  const n = pts.length - 1;
  let i0 = 0;
  while (i0 < n - 1 && pts[i0 + 1] <= s0 + 1e-6) i0++;
  // Braking from v0, it may go faster than a stretch allows until it has slowed for it: the envelope E.
  const E = (x) => Math.sqrt(Math.max(0, v0 * v0 - 2 * A * (x - s0)));
  const xs = [s0];
  const raw = []; // each stretch's own most speed
  const C = []; // and allowing for the envelope
  const idx = [-1]; // the point at each node (−1: none)
  for (let i = i0; i < n; i++) {
    const a = Math.max(s0, pts[i]);
    const b = pts[i + 1];
    const cut = s0 + (v0 * v0 - caps[i] * caps[i]) / (2 * A);
    if (E(a) > caps[i] && cut < b - 1e-6 && cut > a + 1e-6) {
      xs.push(cut); raw.push(caps[i]); C.push(E(a)); idx.push(-1);
    }
    raw.push(caps[i]);
    C.push(Math.max(caps[i], E(xs[xs.length - 1])));
    xs.push(b);
    idx.push(i + 1);
  }
  const m = xs.length - 1;
  const v = new Float64Array(m + 1);
  v[0] = v0;
  for (let j = 1; j <= m; j++) {
    let cap;
    if (j === m) cap = stopEnd ? 0 : Math.max(Math.min(raw[j - 1], endCap), E(xs[j]));
    else if (stand.has(idx[j])) cap = 0;
    else cap = Math.max(Math.min(raw[j - 1], raw[j]), E(xs[j]));
    v[j] = Math.min(cap, Math.sqrt(v[j - 1] * v[j - 1] + 2 * A * (xs[j] - xs[j - 1])));
  }
  for (let j = m - 1; j >= 1; j--) v[j] = Math.min(v[j], Math.sqrt(v[j + 1] * v[j + 1] + 2 * A * (xs[j + 1] - xs[j])));
  const P = [];
  const at = [];
  let t = t0;
  for (let j = 0; j < m; j++) {
    t += stretch(P, t, xs[j], v[j], v[j + 1], C[j], xs[j + 1] - xs[j], A);
    const i = idx[j + 1];
    if (i < 0) continue;
    at[i] = t;
    if (j + 1 < m && stand.has(i)) {
      const w = stand.get(i);
      P.push(t, xs[j + 1], 0, 0, 0);
      t = w >= 0 ? t + w : Math.max(t, -1 - w);
    }
  }
  return { P, at, t, v: v[m] };
}

const AT_STOP_M = 5; // a light within this far past a stop is at it

// A street leg as a vehicle sets off along it (SPEC §12.4, motion rewrite): from metres p0 of its path at game minute
// t at speed v0 to p1 (its next stop; `leg` its lights: legLights). Its fixed limits, in metres from p0: the points it
// may stand at, in the order met (pts, from 0 to the leg's length S; what: each one's signal, −2 the incident, −1 the
// ends), and the most speed between each two (caps): the congestion of the time × noise on its streets, one even
// speed between lights as timetables have it, never past top. It is stuck `incident` minutes halfway (inc: where,
// how long, and the game minute it got there once it has), and stops at p1 if stopEnd, else goes through no faster
// than endCap. `fixed` (minutes): a leg off the street (LRT in a tunnel), driven to take that long.
function legModel(net, sv, leg, p0, p1, t, v0, noise, incident, stopEnd, endCap, A, fixed, near) {
  const line = net.lines[sv.line];
  const mode = MODE[line.mode];
  const top = (mode.topKmh * 1000) / 60;
  const S = Math.abs(p1 - p0);
  const M = { S, A, top, stopEnd, endCap, fixed, lengthM: lenOf(line), pts: [0, S], what: [-1, -1], caps: [top],
    inc: null, incAt: -1, sig: null, fwd: true, SIG: net.signals, tr: [], over: 0, joined: new Map(), calledAt: new Map(), turn: ownWay(line) ? TURN_SEC : 0 };
  if (fixed >= 0) return M;
  const rr = ownWay(line) ? null
    : net.transitRatio?.(kindOf(t), SERVICE_TO_ROAD[servicePeriodOf(Math.floor(t / 60) % 24)], line.mode) ?? null;
  const sgn = Math.sign(p1 - p0) || 1;
  const items = [];
  for (const l of leg.lights) {
    const x = (l.p - p0) * sgn;
    if (x > 0.5 && x < S - 0.5) items.push([x, l.s]);
  }
  if (incident > 0 && S > 2) items.push([Math.min(S - 1, Math.max(S / 2, (v0 * v0) / (2 * A) + 1)), -2]);
  items.sort((a, b) => a[0] - b[0]);
  const pts = [0, ...items.map((x) => x[0]), S];
  const what = [-1, ...items.map((x) => x[1]), -1];
  const caps = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const d = pts[i + 1] - pts[i];
    const ra = roadOfPath(leg, p0 + sgn * pts[i]);
    const rb = roadOfPath(leg, p0 + sgn * pts[i + 1]);
    const min = driveMin(net, sv.road, line.mode, rr, Math.min(ra, rb), Math.max(ra, rb), leg.r1 < leg.r0, ownWay(line)) * noise;
    caps.push(d > 1e-6 && min > 0 ? Math.min(top, d / min) : top);
  }
  const incAt = what.indexOf(-2);
  const sig = roadSignals(net, sv.road);
  const fwd = leg.r1 >= leg.r0;
  // The cars at each light, and at one just past the end of the leg (near: {s, m: how far past}): its queue may reach back over the stop.
  M.tr = what.map((s) => (s >= 0 ? lineAt(net, sv.road, sig, s, rr, !fwd) : null));
  if (near) { what[what.length - 1] = near.s; M.over = near.m; M.tr[M.tr.length - 1] = lineAt(net, sv.road, sig, near.s, rr, !fwd); }
  return Object.assign(M, { pts, what, caps, incAt, sig, fwd,
    inc: incAt >= 0 ? { s: pts[incAt], min: incident, at: NaN } : null });
}

// Minutes a vehicle reaching light i of a leg (legModel; what[i] a signal) at game minute x waits there (0 on green).
const lightWait = (M, i, x) => signalWait(M.SIG, M.sig.c[M.what[i]], phOf(M, i), x, turnOf(M.SIG, M.sig.c[M.what[i]], phOf(M, i), M.turn));
// It calls for light i, if it has priority there: it would be there at game minute at, behind n cars; now: the minute it is.
const call = (M, i, at, now, n = 0) => callLight(M.SIG, M.sig.c[M.what[i]], phOf(M, i), at, now, n);
const phOf = (M, i) => (M.fwd ? M.sig.ph : M.sig.phB)[M.what[i]];
// The cars between a vehicle at metres s of the leg and light i's stop line (the leg's end, for the light past it) at game
// minute t: those there when it joined them that haven't gone since (M.joined: light -> {t, n}); before that, all that
// have room.
function carsBefore(M, i, t, s) {
  const j = M.joined.get(i);
  const c = M.sig.c[M.what[i]];
  if (j && j.t <= t) return Math.max(0, j.n - carsThrough(M.SIG, c, phOf(M, i), j.t, t));
  const past = i === M.pts.length - 1 ? M.over : 0;
  return Math.max(0, Math.min(carsWaiting(M.SIG, c, phOf(M, i), M.tr[i], t) - past / QUEUE.carM, (M.pts[i] - s) / QUEUE.carM));
}

// The incident on a leg for a vehicle at metres s at game minute t: minutes it still has to stand there (Infinity:
// it is still ahead, and it will stand there inc.min once there), or 0 (past, or none).
function incidentLeft(M, s, t) {
  const inc = M.inc;
  if (!inc || s > inc.s + 0.01) return 0;
  if (s < inc.s - 0.01) return Infinity;
  return Math.max(0, (inc.at >= 0 ? inc.at : t) + inc.min - t);
}

// The quickest way on through a leg (legModel) from metres s0 at game minute t0 and speed v0, by its fixed limits
// alone: it stops at a light it would reach on red (one too close to stop for, it goes through), or, if it turns
// green as it brakes, speeds up again from there, and it stands at the incident. Returns {P: pieces from t0 (game
// minutes, metres from the leg's start), T: the game minute it gets to the end, v: its speed there}.
function planFrom(M, s0, t0, v0) {
  const { pts, what, caps, A, stopEnd, endCap, S } = M;
  if (M.fixed >= 0) {
    // As fast as it needs to be to take `fixed` minutes (from rest, or at the speed it comes in at), up to top.
    const want = (M.fixed * (S - s0)) / (S || 1);
    const T = (c) => plan(s0, t0, v0, pts, [c], new Map(), stopEnd, endCap, A).t - t0;
    let lo = 1;
    let hi = Math.max(M.top, v0);
    if (v0 < 1e-9 && stopEnd) { // (from rest to rest it takes d / c + c / A at speed c)
      const D = A * A * want * want - 4 * A * (S - s0);
      if (D >= 0) hi = Math.max(lo, Math.min(hi, (A * want - Math.sqrt(D)) / 2));
    } else if (T(hi) < want) for (let i = 0; i < 30; i++) { const c = (lo + hi) / 2; if (T(c) > want) lo = c; else hi = c; }
    const r = plan(s0, t0, v0, pts, [hi], new Map(), stopEnd, endCap, A);
    return { P: r.P, T: r.t, v: r.v };
  }
  const P = [];
  let s = s0;
  let tt = t0;
  let v = v0;
  const stand = new Map();
  const passed = new Set(); // lights too close to stop for, or the one it stands at now
  const called = new Set(); // lights with priority it has called for
  // Standing at the incident, or at a light on red: it waits there first.
  const inc = incidentLeft(M, s, tt);
  if (inc === Infinity) stand.set(M.incAt, M.inc.min);
  if (inc > 0 && inc < Infinity) { P.push(tt, s, 0, 0, 0); tt += inc; v = 0; }
  // Where it stands, the lights there (two junctions may share a stop line): on until all are green at once.
  const allGreen = () => {
    for (let guard = 0; guard < 8; guard++) {
      let wait = 0;
      for (let i = 1; i + 1 < pts.length; i++) {
        if (what[i] < 0 || Math.abs(pts[i] - s) > 0.5) continue;
        passed.add(i);
        if (!guard) call(M, i, tt, tt);
        wait = Math.max(wait, lightWait(M, i, tt));
      }
      if (!wait) return;
      P.push(tt, s, 0, 0, 0);
      tt += wait + 1e-6;
      v = 0;
    }
  };
  if (v < 1) allGreen();
  // The first light ahead of metres s, before point `upto`, it reaches on red in plan r.
  const red = (r, s, upto) => {
    for (let i = 1; i < upto; i++) {
      if (what[i] < 0 || pts[i] <= s + 1e-6 || passed.has(i) || stand.has(i) || r.at[i] === undefined) continue;
      if (lightWait(M, i, r.at[i]) > 0 || (M.tr[i] && carsBefore(M, i, r.at[i], s) > QUEUE.few)) return i;
    }
    return -1;
  };
  // Behind the n cars waiting at light j (or over the stop at the end: n those to clear) for one that would get there at
  // minute tc: it stops at the back of them, moves up with each green they need, and goes on once they have gone. false:
  // one before it is on red.
  const behind = (j, n, tc) => {
    const line = pts[j];
    const brake = (v * v) / (2 * A);
    const hold = Math.min(line, Math.max(line - n * QUEUE.carM, s + brake));
    const c = M.sig.c[what[j]];
    const ph = phOf(M, j);
    const go = tc + clearWait(M.SIG, c, ph, n, tc);
    const start = (d) => { const C = caps[j - 1]; return d < (C * C) / (2 * A) ? Math.sqrt((2 * d) / A) : d / C + C / (2 * A); };
    let q = { P: [], t: tt };
    if (hold > s + 1e-3) {
      let m = 1;
      while (pts[m] < hold - 1e-6) m++;
      q = plan(s, tt, v, [...pts.slice(0, m), hold], caps.slice(0, m), stand, true, Infinity, A);
      if (red(q, s, m) >= 0) return red(q, s, m);
    }
    M.joined.set(j, { t: Math.max(tc, q.t), n: Math.max(0, n - carsThrough(M.SIG, c, ph, tc, Math.max(tc, q.t))) });
    // The greens before the one it goes on, moving up in each.
    let at = hold;
    let t = q.t;
    const gone = go - start(line - at);
    const out = [];
    const C = M.SIG.C[c] / 60;
    for (let g = t + signalWait(M.SIG, c, ph, t); g + C <= go + 1e-6 && out.length < 40 * PIECE; g += C) {
      const n1 = n - carsThrough(M.SIG, c, ph, tc, g + C - 1e-6);
      const to = Math.min(line, line - n1 * QUEUE.carM);
      if (to < at + 1) continue;
      const set = Math.max(t, g + (line - at) / QUEUE.carM / 60);
      out.push(t, at, 0, 0, 0);
      t = set + stretch(out, set, at, 0, 0, caps[j - 1], to - at, A);
      at = to;
    }
    const free = out.length ? go - start(line - at) : gone;
    passed.add(j);
    if (!out.length && free < q.t) { // they go before it has stopped: it speeds up again
      if (free <= tt) return -1;
      let o = 0;
      while (o < q.P.length && q.P[o] < free) o += PIECE;
      P.push(...q.P.slice(0, o));
      const b = o - PIECE;
      const dt = free - q.P[b];
      s = q.P[b + 1] + q.P[b + 2] * dt + 0.5 * q.P[b + 3] * dt * dt;
      v = Math.max(0, q.P[b + 2] + q.P[b + 3] * dt);
      tt = free;
      return -1;
    }
    P.push(...q.P, ...out, t, at, 0, 0, 0);
    s = at;
    v = 0;
    tt = Math.max(t, free);
    if (at > line - 0.5) allGreen();
    return -1;
  };
  for (let guard = 0; guard < 4 * pts.length + 8; guard++) {
    const r = plan(s, tt, v, pts, caps, stand, stopEnd, endCap, A);
    let j = red(r, s, pts.length - 1);
    const last = pts.length - 1;
    if (j < 0 && M.tr[last] && !passed.has(last) && pts[last] > s + 1 && carsBefore(M, last, r.at[last], s) > QUEUE.few) j = last;
    if (j < 0 || guard === 4 * pts.length + 7) { P.push(...r.P); return { P, T: r.t, v: r.v }; }
    if (!called.has(j) && callsFor(M.SIG, M.sig.c[what[j]], phOf(M, j))) {
      called.add(j);
      if (r.at[j] !== undefined) call(M, j, r.at[j], tt, M.tr[j] ? carsBefore(M, j, r.at[j], s) : 0);
      continue;
    }
    let n = 0;
    for (let k = j; k >= 0 && M.tr[k] && (v * v) / (2 * A) <= pts[k] - s + 1e-6;) {
      n = carsBefore(M, k, (r.at[k] ?? tt), s);
      if (n <= QUEUE.few) { j = k; break; }
      k = behind(k, n, r.at[k]);
      if (k < 0) break;
      j = k;
      n = 0;
    }
    if (n > QUEUE.few || j === last) { if (j === last) passed.add(last); continue; }
    // Braking for it may bring it to one before it on red: then it stops for that one first.
    let tc = r.at[j];
    let q = null;
    for (;;) {
      if ((v * v) / (2 * A) > pts[j] - s + 1e-6) { passed.add(j); break; }
      stand.set(j, -1 - (tc + lightWait(M, j, tc)));
      q = plan(s, tt, v, pts, caps, stand, stopEnd, endCap, A);
      const k = red(q, s, j);
      if (k < 0) break;
      stand.delete(j);
      tc = q.at[k];
      j = k;
      q = null;
    }
    if (!q) continue;
    const go = tc + lightWait(M, j, tc); // green
    stand.delete(j);
    // Turning green before it has stopped: from there it speeds up again. Else it stands until then.
    let o = 0;
    while (o < q.P.length && q.P[o] < go) o += PIECE;
    P.push(...q.P.slice(0, o));
    if (go >= q.at[j]) { s = pts[j]; tt = go; v = 0; P.push(q.at[j], s, 0, 0, 0); allGreen(); continue; }
    const b = o - PIECE;
    const dt = go - q.P[b];
    s = q.P[b + 1] + q.P[b + 2] * dt + 0.5 * q.P[b + 3] * dt * dt;
    v = Math.max(0, q.P[b + 2] + q.P[b + 3] * dt);
    tt = go;
  }
  return { P, T: tt, v };
}

// ------------------------------------------------------------------ following
// The vehicle ahead is a moving limit (SPEC §12.4, motion rewrite stage 2): whoever is ahead on the same street and
// way, any route. A follower keeps to where, after a moment to react and braking at its own rate, it could stop
// behind where the one ahead could stop braking at its own (Gipps' rule), half of each one's length apart (a
// vehicle's metres are its middle). The one ahead's motion is known exactly as far as it has been worked out (its
// firm minute); past that it is taken as braking to a stop. A leg is planned by its fixed limits (planFrom); where
// that would bring it too close it is worked out a second at a time (Trains.stepFrom) until the way is clear.
// reactMin: the moment to react; stepMin: the second; freeSteps: seconds clear of the one ahead before it tries
// planning freely again, which it does if that keeps clear for clearMin; leaders: how many ahead it watches; lookM:
// how far past its leg's end; maxMin: the longest it is worked out a second at a time. On its own track (a train,
// or LRT off the street) signals keep it apart instead: it must be able to stop behind where the one ahead is now,
// marginM short of it, whatever that one does (a train's braking distance plus a margin, so a held train holds up
// those behind it). Trains on their own track follow only their own service's (they share no track with others here), as far ahead as they could need to stop.
// tieM: how close (metres) one on another route counts as side by side (the paths of two routes along one street
// differ by up to a metre or so), where the one that set off first is ahead.
const FOLLOW = { reactMin: 1 / 60, stepMin: 1 / 60, freeSteps: 5, clearMin: 10 / 60, leaders: 3, lookM: 150, maxMin: 240, marginM: 50, tieM: 2 };

// Where a profile has a vehicle at minute t and its speed: [metres, metres a minute].
function motionState(M, t) {
  let lo = 0;
  let hi = M.length / PIECE - 1;
  if (t <= M[0]) return [M[1], M[2]];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (M[mid * PIECE] <= t) lo = mid;
    else hi = mid - 1;
  }
  const o = lo * PIECE;
  const dt = t - M[o];
  return [M[o + 1] + M[o + 2] * dt + 0.5 * M[o + 3] * dt * dt, M[o + 2] + M[o + 3] * dt];
}

// The most speed at the end of a step of h minutes, from metres s at speed v, that still lets a vehicle braking at
// A after reacting for tau stop by metres X (negative: it can't, even standing still).
function gippsV(s, v, X, tau, A, h) {
  const c = s + (v * h) / 2 - X;
  const b = h / 2 + tau;
  const D = b * b - (2 * c) / A;
  return D < 0 ? -1 : A * (-b + Math.sqrt(D));
}

// The first moment (checked a second at a time) pieces P, from game minute t0 to T, come too close to a vehicle
// ahead (leaders, Trains.leadersOf): {t: the last moment before then that was clear}, or null.
function firstBad(P, t0, T, leaders, A) {
  if (!leaders.length || !P.length) return null;
  const tau = FOLLOW.reactMin;
  let i = 0;
  let prev = t0;
  for (let t = t0; ; t = Math.min(T, t + FOLLOW.stepMin)) {
    while (i + PIECE < P.length && P[i + PIECE] <= t) i += PIECE;
    const dt = t - P[i];
    const s = P[i + 1] + P[i + 2] * dt + 0.5 * P[i + 3] * dt * dt;
    const v = Math.max(0, P[i + 2] + P[i + 3] * dt);
    const need = s + v * tau + (v * v) / (2 * A);
    for (const L of leaders) {
      const b = L.bound(t, s);
      if (b !== null && need > b + 1e-6) return { t: prev };
    }
    prev = t;
    if (t >= T) return null;
  }
}

// Where other routes share a leg's lane, by the drawn paths (what the map shows): points of theirs within withinM
// of the leg's, heading the same way (cos), sampled every stepM, found by cellM squares.
const NEAR = { stepM: 4, cellM: 20, withinM: 8, cos: 0.7 };
const cellOf = (x, y) => Math.floor(x / NEAR.cellM) * 1e7 + Math.floor(y / NEAR.cellM);

// A service's drawn path sampled every NEAR.stepM metres (x, y in metres), by square, found once.
function pathGrid(net, sv) {
  if (sv.grid) return sv.grid;
  const len = sv.cum[sv.cum.length - 1];
  const n = Math.max(2, Math.ceil(len / NEAR.stepM) + 1);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const cells = new Map();
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const [lon, lat] = pointAt(sv, Math.min(len, i * NEAR.stepM));
    x[i] = lon * net.kx;
    y[i] = lat * net.ky;
    const c = cellOf(x[i], y[i]);
    if (!cells.has(c)) cells.set(c, []);
    cells.get(c).push(i);
    box[0] = Math.min(box[0], x[i]); box[1] = Math.min(box[1], y[i]);
    box[2] = Math.max(box[2], x[i]); box[3] = Math.max(box[3], y[i]);
  }
  return (sv.grid = { x, y, n, len, cells, box });
}

// Where vehicles of service u going its direction d are on a leg (legLights: shared by every vehicle on it, which
// may start it short of its stop, behind another) of service svX, and FOLLOW.lookM either side of it: runs of
// {yp: their path metres, x: svX's path metres} where they share its lane, or null. In path metres, not the leg's
// own: each vehicle has its own start (L.p0).
function crossRuns(net, svX, leg, u, d) {
  const svY = net.services[u];
  const dir = svY.dirs[d];
  const ysgn = Math.sign(dir.pos[dir.pos.length - 1] - dir.pos[0]) || 1;
  const G = pathGrid(net, svY);
  const lenX = svX.cum[svX.cum.length - 1];
  const sgn = Math.sign(leg.p1 - leg.p0) || 1;
  const runs = [];
  let run = null;
  for (let s = -FOLLOW.lookM; s <= Math.abs(leg.p1 - leg.p0) + FOLLOW.lookM; s += NEAR.stepM) {
    const p = leg.p0 + sgn * s;
    if (p < 0 || p > lenX) { run = null; continue; }
    const a = pointAt(svX, p);
    const b = pointAt(svX, p + sgn * 2);
    const x = a[0] * net.kx;
    const y = a[1] * net.ky;
    let hx = b[0] * net.kx - x;
    let hy = b[1] * net.ky - y;
    const hl = Math.hypot(hx, hy) || 1;
    hx /= hl;
    hy /= hl;
    let best = -1;
    let bd = NEAR.withinM * NEAR.withinM;
    const cx = Math.floor(x / NEAR.cellM);
    const cy = Math.floor(y / NEAR.cellM);
    for (let i0 = cx - 1; i0 <= cx + 1; i0++) for (let j0 = cy - 1; j0 <= cy + 1; j0++) {
      for (const i of G.cells.get(i0 * 1e7 + j0) ?? []) {
        const d2 = (G.x[i] - x) ** 2 + (G.y[i] - y) ** 2;
        if (d2 >= bd) continue;
        const k = Math.min(i, G.n - 2);
        const gx = (G.x[k + 1] - G.x[k]) * ysgn;
        const gy = (G.y[k + 1] - G.y[k]) * ysgn;
        if ((gx * hx + gy * hy) / (Math.hypot(gx, gy) || 1) < NEAR.cos) continue;
        best = i;
        bd = d2;
      }
    }
    if (best < 0) { run = null; continue; }
    // (the nearest point on the sampled path either side of it)
    let yp = best * NEAR.stepM;
    let pd = Infinity;
    for (const k of [best - 1, best]) {
      if (k < 0 || k + 1 >= G.n) continue;
      const sx = G.x[k + 1] - G.x[k];
      const sy = G.y[k + 1] - G.y[k];
      const f = Math.min(1, Math.max(0, ((x - G.x[k]) * sx + (y - G.y[k]) * sy) / (sx * sx + sy * sy || 1)));
      const dd = (G.x[k] + sx * f - x) ** 2 + (G.y[k] + sy * f - y) ** 2;
      if (dd < pd) { pd = dd; yp = Math.min(G.len, (k + f) * NEAR.stepM); }
    }
    // (a new run where their path jumps: it passes this lane again elsewhere)
    if (run && Math.abs(yp - run.yp[run.yp.length - 1]) > 3 * NEAR.stepM) run = null;
    if (!run) { run = { yp: [], x: [] }; runs.push(run); }
    run.yp.push(yp);
    run.x.push(p);
  }
  const keep = runs.filter((r) => r.x.length > 1);
  for (const r of keep) { r.lo = Math.min(r.yp[0], r.yp[r.yp.length - 1]); r.hi = Math.max(r.yp[0], r.yp[r.yp.length - 1]); }
  return keep.length ? keep : null;
}

// The leg's own path metres for path metres p of another service (its crossRuns), or null where they don't share
// its lane.
function crossAt(runs, p) {
  for (const r of runs) {
    if (p < r.lo - 1 || p > r.hi + 1) continue;
    const { yp, x: s } = r;
    const up = yp[yp.length - 1] >= yp[0];
    let a = 0;
    let b = yp.length - 1;
    while (b - a > 1) { const m = (a + b) >> 1; if ((yp[m] <= p) === up) a = m; else b = m; }
    const f = Math.min(1, Math.max(0, (p - yp[a]) / (yp[b] - yp[a] || 1)));
    return s[a] + (s[b] - s[a]) * f;
  }
  return null;
}

// The other street services whose vehicles can share a leg's lane (L, of service v; not a bus and a streetcar or LRT
// in its own lanes, which are apart): [[u, d, runs (crossRuns)]], found once per leg (key: the services' version).
function legCross(net, v, L, key) {
  const leg = L.leg;
  if (leg.cross && leg.crossKey === key) return leg.cross;
  const svX = net.services[v];
  const lane = (line) => (line.mode === 'bus' ? 'bus' : ownWay(line) ? 'own' : 'rail');
  const own = lane(net.lines[svX.line]);
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const sgn = Math.sign(leg.p1 - leg.p0) || 1;
  const lenX = svX.cum[svX.cum.length - 1];
  const to = Math.abs(leg.p1 - leg.p0) + FOLLOW.lookM;
  for (let s = -FOLLOW.lookM; s <= to; s += 50) {
    const [lon, lat] = pointAt(svX, Math.min(lenX, Math.max(0, leg.p0 + sgn * Math.min(s, to))));
    box[0] = Math.min(box[0], lon * net.kx); box[1] = Math.min(box[1], lat * net.ky);
    box[2] = Math.max(box[2], lon * net.kx); box[3] = Math.max(box[3], lat * net.ky);
  }
  const out = [];
  net.services.forEach((sv, u) => {
    const other = lane(net.lines[sv.line]);
    if (u === v || !sv.road || (other === 'bus' && own === 'own') || (own === 'bus' && other === 'own')) return;
    const g = pathGrid(net, sv).box;
    const m = NEAR.withinM + 50;
    if (g[0] > box[2] + m || g[2] < box[0] - m || g[1] > box[3] + m || g[3] < box[1] - m) return;
    for (let d = 0; d < sv.dirs.length; d++) {
      const runs = crossRuns(net, svX, leg, u, d);
      if (runs) out.push([u, d, runs]);
    }
  });
  leg.cross = out;
  leg.crossKey = key;
  return out;
}

// Where a service's drawn path (metres) passes nearest a point (x, y in metres), within 150 m of `m` (its share of the
// way between two stops, which is off where track and street differ), kept between path metres lo and hi.
function nearPath(net, sv, m, x, y, lo = 0, hi = sv.cum[sv.cum.length - 1]) {
  const [a, b] = [Math.min(lo, hi), Math.max(lo, hi)];
  let best = m;
  let bd = Infinity;
  const look = (from, to, step) => {
    for (let q = Math.max(a, from); q <= Math.min(b, to); q += step) {
      const [lon, lat] = pointAt(sv, q);
      const d = (lon * net.kx - x) ** 2 + (lat * net.ky - y) ** 2;
      if (d < bd) { bd = d; best = q; }
    }
  };
  look(m - 150, m + 150, 6);
  look(best - 5, best + 5, 1);
  return best;
}

// Whether stop k of a direction is a timepoint (every fifth stop, and every station).
function isTimepoint(net, dir, k) {
  return k % TIMEPOINT_EVERY === 0 || /^S\d/.test(net.stops[dir.stops[k]].id);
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
// The nearest stops in reach of (x, y) in metres, nearest first: [[stop, metres walked], …] (in reach: within
// the stop's accessM, straight). z: the zone at (x, y) if known.
// The answers are kept until the network or the walking detours change (don't change the array returned).
export function stopsNear(net, x, y, z = -2) {
  let near = net.near;
  if (near?.version !== net.version || near.det !== walkDet) near = net.near = { version: net.version, det: walkDet, at: new Map(), cells: new Map() };
  const key = pointKey(x, y);
  const hit = near.at.get(key);
  if (hit) return hit;
  const out = [];
  const gx = Math.floor(x / GRID_M);
  const gy = Math.floor(y / GRID_M);
  const cell = gx * 100003 + gy;
  let around = near.cells.get(cell); // the stops around this grid square: [stop, x, y, accessM] each
  if (!around) {
    const list = [];
    for (let i = gx - 3; i <= gx + 3; i++) {
      for (let j = gy - 3; j <= gy + 3; j++) {
        for (const s of net.grid.get(`${i},${j}`) || []) list.push(s, net.stops[s].x, net.stops[s].y, net.stops[s].accessM);
      }
    }
    near.cells.set(cell, (around = Float64Array.from(list)));
  }
  for (let i = 0; i < around.length; i += 4) {
    const dx = around[i + 1] - x;
    const dy = around[i + 2] - y;
    const r = around[i + 3];
    if (Math.abs(dx) > r || Math.abs(dy) > r) continue;
    const m = Math.hypot(dx, dy);
    if (m <= r) out.push([around[i], m]);
  }
  if (walkDet) {
    if (z === -2) z = walkDet.zoneAt(x, y);
    for (const p of out) {
      const s = net.stops[p[0]];
      s.walkZ ??= walkDet.zoneAt(s.x, s.y);
      p[1] *= walkFactor(x, y, s.x, s.y, z, s.walkZ);
    }
  } else for (const p of out) p[1] *= DETOUR;
  out.sort((a, b) => a[1] - b[1]);
  const best = out.slice(0, NEAREST_ACCESS);
  if (near.at.size >= NEAR_KEPT) near.at.clear();
  near.at.set(key, best);
  return best;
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
  // Where an express and a local both go, riders take whichever comes first (Trains.fromSib), so an express's costs are
  // of both: the wait for either, and the ride on each by how often it comes.
  for (let r = 0; r < nR; r++) {
    const [v, d] = dirRefs[r];
    const sib = net.services[v].sib;
    if (!sib || !net.lines[net.services[v].line].express) continue;
    const x = 1 / periodHeadway(net, v, kind, period);
    const l = 1 / periodHeadway(net, sib.v, kind, period);
    if (!x || !l) continue;
    const f = l / (x + l);
    const h = 1 / (x + l);
    for (let k = 0; k < R0[r + 1] - R0[r]; k++) {
      const p = R0[r] + k;
      const q = R0[sib.r[d]] + sib.at[d][k];
      const left = (p < known ? (1 - f) * crowd.left[p] : 0) + (q < known ? f * crowd.left[q] : 0);
      rT[p] += f * (rT[q] - rT[p]);
      board[p] = plain ? 0.5 * h : WEIGHT.wait * h * (0.5 + left) + WEIGHT.transfer;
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
    const w = net.walkAt(zx[z], zy[z]) / WALK_M_PER_MIN;
    access.push(stopsNear(net, zx[z], zy[z], z).filter(([s]) => s < S).map(([s, m]) => [s, w * m]));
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
// A move from rest at metres a to rest at b from game minute t, speeding up and braking at A, no faster than C, added
// to motion M (minutes from t0), standing there after. Returns the minute it gets there.
function moveRest(M, t0, t, a, b, A, C = Infinity) {
  const sgn = Math.sign(b - a) || 1;
  const P = [];
  const T = stretch(P, t, 0, 0, 0, C, Math.abs(b - a), A);
  for (let i = 0; i < P.length; i += PIECE) M.push(P[i] - t0, a + sgn * P[i + 1], sgn * P[i + 2], sgn * P[i + 3], 0);
  M.push(t + T - t0, b, 0, 0, 0);
  return t + T;
}
// When the one ahead in a line (lineUp u) is a vehicle length on from where it set off on its last move (from rest,
// at its rate, no faster than its cap): when the one behind may set off after it.
function clearOf(u) {
  if (u.go === -Infinity) return -Infinity;
  const d = u.len;
  const x = (u.C * u.C) / (2 * u.A);
  return u.go + (d <= x ? Math.sqrt((2 * d) / u.A) : u.C / u.A + (d - x) / u.C);
}
// The place (vehicle lengths behind the front) of the i-th vehicle (from 0) in the line at the end of the line: the
// first `tracks` at the front, side by side on a terminal's platforms (rail: two), the rest one behind the other on
// the way in.
const placeOf = (i, tracks) => (i < tracks ? 0 : i - tracks + 1);

export const LAYOVER_MIN = 2; // the least rest at the end of the line before a vehicle can leave again
const IDLE_KEEP_MIN = 30; // a vehicle waits at the terminal this long (or 1.5 headways) before going to the depot

export class Trains {
  constructor(net, k) {
    this.net = net;
    this.k = k; // people per agent
    this.list = [];
    this.next = []; // next departure from the terminal, per service direction
    this.idle = new Map(); // service direction (v * 2 + d) -> vehicles waiting at its first stop, in arrival order
    this.onRoad = new Map(); // service direction -> its street vehicles on a run (finding the one ahead: leadersOf)
    this.inbound = new Map(); // service direction -> vehicles on their last leg to the line where it starts
    this.nextOff = new Map(); // service direction -> the soonest the next vehicle may leave its first stop
    this.setOff = new Map(); // service direction -> when the last one left it
    this.onIdle = null; // (inOrder) a vehicle joining the line at a terminal
    this.onWake = null; // (inOrder) a vehicle setting off sooner (wake)
    this.seq = 0; // departures so far (which of two in the same place is ahead)
    this.ids = 0; // vehicles out of the depot so far (each one's number, for its panel)
    this.calls = null; // when an array: each stop call with people on or off, [service, direction, stop index, on,
    // off (agents), game minute], for drawing
    this.queues = new Map(); // route node -> riders waiting there for that service direction
    // The day's counts (the books; the worker keeps the last 24 hours from them, by the hour).
    this.boardings = new Float64Array(net.lines.length); // people, today
    this.leftBehind = new Float64Array(net.lines.length); // people left on the platform at least once, each wait of a trip on its own, today
    // By route stop (so by line): people boarding; of them, those who came out of a development and start their ride here; and
    // those who end it here, bound for one (a rider's fromDev and toDev, set by the worker).
    this.stopOn = new Float64Array(net.routeStops);
    this.devOn = new Float64Array(net.routeStops);
    this.devOff = new Float64Array(net.routeStops);
    // People first left on the platform at each route stop today, by service period: [route stop × period].
    this.leftAt = new Float64Array(net.routeStops * SERVICE_PERIODS.length);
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
    this.boarded = null; // when an array: riders who got on, [trip, game minute], for drawing
    this.on = 0; // people on and off at the last atStop
    this.off = 0;
  }

  // Start a new day's counts.
  newDay() {
    for (const a of [this.boardings, this.leftBehind, this.stopOn, this.devOn, this.devOff, this.leftAt, this.timed, this.onTime, this.departed, this.bunched]) a.fill(0);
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
    for (const key of ['stopOn', 'devOn', 'devOff']) this[key] = grow(this[key], this.net.routeStops);
    this.leftAt = grow(this.leftAt, this.net.routeStops * SERVICE_PERIODS.length);
    if (this.lastDeparture.length < this.net.routeStops) {
      const b = new Float64Array(this.net.routeStops).fill(-Infinity);
      b.set(this.lastDeparture);
      this.lastDeparture = b;
    }
    for (const key of Object.keys(this.crowdNow)) this.crowdNow[key] = grow(this.crowdNow[key], this.net.routeStops);
  }

  // A service period of this kind of day has ended: what it saw becomes part of what riders expect of it next
  // time (net.crowd 'kind:period' -> {load: riders' mean load factor leaving each route stop, left: times left
  // behind per boarding there}), and the counts start again. One seen only in part (whole: false, the game was
  // loaded during it) teaches nothing if there is something known already.
  endPeriod(kind, period, whole = true) {
    const net = this.net;
    if (!net.crowd) net.crowd = new Map();
    const key = `${kind}:${period}`;
    if (!whole && net.crowd.has(key)) {
      for (const arr of Object.values(this.crowdNow)) arr.fill(0);
      return;
    }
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
    const keep = [];
    const running = [];
    for (const tr of this.list) {
      if (tr.t0 !== Infinity) { keep.push(tr); running.push(tr); } else if (this.advance(tr, minute, onAlight)) keep.push(tr); else tr.gone = true;
    }
    this.list = keep;
    // Vehicles out per line (on the road or waiting at a terminal), for lines that run only the buses they have.
    const out = new Int32Array(net.lines.length);
    for (const tr of this.list) out[net.services[tr.v].line]++;
    if (this.inOrder(running, minute, onAlight, out)) this.list = this.list.filter((tr) => !tr.gone);
  }

  // The next departure n ({v, d, t}) from a terminal, at game minute now (≥ n.t): a vehicle waiting there and ready,
  // else a spare from the depot if the line has one (out: vehicles out per line), else the first to get ready there,
  // leaving late; with none ready, it waits (n.blocked; n.retry: when one waiting there will be). Returns the vehicle
  // sent, or null.
  depart(n, now, out) {
    const net = this.net;
    n.blocked = false;
    const h = headway(net, n.v, kindOf(n.t), Math.floor(n.t / 60) % 24);
    if (h === Infinity) { n.t = (Math.floor(n.t / 60) + 1) * 60; return null; }
    const sv = net.services[n.v];
    const line = net.lines[sv.line];
    const live = sv.road && net.streets;
    // (never before now: a departure held up waits, and those after it on the timetable leave late too)
    let start = Math.max(n.t, now);
    let tr = this.takeIdle(n.v, n.d, start);
    if (!tr) {
      if (live && out[sv.line] >= this.fleetOf(sv.line, n.t, h)) {
        tr = this.takeIdle(n.v, n.d, now);
        if (!tr) {
          const q = this.idle.get(n.v * 2 + n.d) ?? [];
          const mode = MODE[line.mode];
          n.retry = Infinity;
          for (let j = 0; j < Math.min(q.length, mode.tracks); j++) n.retry = Math.min(n.retry, q[j].readyAt);
          n.blocked = true;
          return null;
        }
        start = Math.max(start, tr.readyAt);
      } else {
        tr = { id: ++this.ids, v: n.v, d: n.d, riders: [], since: start, runs: 0 };
        this.list.push(tr);
        out[sv.line]++;
      }
    }
    // Room in agents: capacity / K, rounded up or down in proportion so small vehicles average right.
    const cap = line.cap / this.k;
    const room = Math.max(1, Math.floor(cap + ((n.t * 7.31) % 1)));
    // Every vehicle works out each leg as it goes (motion); on streets from its usual run, padded; off them (trains
    // on their own track) from its timetable.
    const prof = profileOf(net, n.v, n.d, kindOf(n.t), servicePeriodOf(Math.floor(n.t / 60) % 24));
    const sched = live ? scheduleOf(net, n.v, n.d, n.t) : prof;
    // Still moving up in the line, it leaves once there; waiting further back, or where it got off its last run
    // (another platform), it pulls up to the stop first (from rest to rest).
    if (tr.ended?.lineUp && tr.t0 === Infinity) {
      const e = tr.ended;
      const u = e.lineUp;
      const esv = net.services[e.v];
      const to = esv.turn ? esv.turn.end : e.v === n.v ? sv.dirs[n.d].pos[0] : esv.dirs[e.d].pos[esv.dirs[e.d].stops.length - 1];
      start = Math.max(start, u.free);
      if (Math.abs(to - u.m) > 1) start = moveRest(u.M, u.t0, start, u.m, to, u.A);
    }
    // (no sooner than the one that left before it is a length on: two sent at once leave one after the other)
    const dk = n.v * 2 + n.d;
    start = Math.max(start, this.nextOff.get(dk) ?? -Infinity);
    // (an express and a local: spread out, not one right behind the other)
    let wait = 0;
    if (sv.sib?.from[n.d]) {
      const off = this.setOff.get(sv.sib.v * 2 + n.d);
      const gap = 0.75 / (1 / h + 1 / headway(net, sv.sib.v, kindOf(n.t), Math.floor(n.t / 60) % 24));
      if (Math.abs(start - off) < gap) { wait = off + gap - start; start += wait; }
    }
    this.setOff.set(dk, start);
    this.nextOff.set(dk, start + Math.sqrt((2 * lenOf(line)) / accelOf(MODE[line.mode])));
    // (the platform it leaves from: where it stood, or one free for a train from the depot)
    const track0 = tr.lineUp ? tr.lineUp.track : this.freeTrack(n.v * 2 + n.d, MODE[line.mode].tracks);
    if (tr.lineUp) this.moveUp(n.v * 2 + n.d, start); // those waiting behind it move up
    tr.runs++;
    Object.assign(tr, { t0: start, s0: n.t + wait, k: 0, room, live, sched: sched?.depart, pad: live ? line.pad : 1, held: 0,
      motion: [], stopAt: new Uint8Array(prof.arrive.length), vNow: 0, rank: 0, stands: null, lineUp: null,
      cont: Infinity, legCtx: null, seq: this.seq++, track0, track: -1,
      base: live ? { arrive: new Float64Array(sched.arrive.length), depart: new Float64Array(sched.arrive.length) } : null,
      arrive: Float64Array.from(sched.arrive), depart: Float64Array.from(sched.depart) });
    const key = n.v * 2 + n.d;
    if (!this.onRoad.has(key)) this.onRoad.set(key, new Set());
    this.onRoad.get(key).add(tr);
    n.t += h;
    return tr;
  }

  // Everything that happens to vehicles up to game minute `minute`, one at a time in the order it happens across all
  // of them (a tick holds many in fast play): their stops, the legs they carry on along once more is known of one
  // ahead (tr.cont), and departures from the terminals (out: vehicles out per line). Returns whether any went to the
  // depot (gone).
  inOrder(vehicles, minute, onAlight, out) {
    const net = this.net;
    const heap = new Heap(Math.max(16, vehicles.length + this.next.length));
    const ev = [];
    let gone = false;
    const arrival = (tr) => (tr.k < net.services[tr.v].dirs[tr.d].stops.length ? tr.t0 + tr.arrive[tr.k] : -Infinity);
    const push = (tr) => {
      if (tr.t0 === Infinity || tr.gone) return;
      const arr = arrival(tr);
      const t = tr.cont < arr ? tr.cont + 1e-7 : arr; // (after stops at the same minute)
      // (an earlier entry for it is stale, also when its next event is now past this tick: else that entry comes round
      // before it can carry on, changes nothing and is handed back a moment later, over and over: a frozen game)
      tr.evAt = t;
      if (t > minute) return;
      heap.push(ev.length, t);
      ev.push(tr);
    };
    const pushDep = (n, t) => {
      if (n.queued || t > minute) return;
      n.queued = true;
      heap.push(ev.length, t);
      ev.push(n);
    };
    for (const tr of vehicles) push(tr);
    const nextOf = new Map();
    for (const n of this.next) {
      n.queued = false;
      n.blocked = false;
      nextOf.set(n.v * 2 + n.d, n);
      pushDep(n, n.t);
    }
    // A vehicle joining the line at a terminal whose departure is waiting for one.
    this.onIdle = (key, tr) => {
      const n = nextOf.get(key);
      if (n?.blocked) { n.blocked = false; pushDep(n, Math.max(n.t, tr.readyAt)); }
    };
    this.onWake = push; // (one passed: it sets off again sooner)
    while (heap.size) {
      const x = ev[heap.pop()];
      const now = heap.lastKey;
      if (!x.riders) { // a departure
        x.queued = false;
        const tr = this.depart(x, now, out);
        if (tr && tr.t0 <= now) this.advance(tr, minute, onAlight, true); // (it plans its first leg before the next leaves)
        if (tr) push(tr);
        if (!x.blocked) pushDep(x, Math.max(x.t, now));
        else if (x.retry <= minute) { x.blocked = false; pushDep(x, x.retry); }
        continue;
      }
      if (x.t0 === Infinity || x.gone || x.evAt !== now) continue;
      if (x.cont < arrival(x)) {
        const c = x.cont;
        this.continueLeg(x);
        // Held by one carrying on at this same moment: it goes after that one (the heap would hand it back first).
        if (x.cont === c) { x.evAt = now + 1e-9; if (x.evAt <= minute) { heap.push(ev.length, x.evAt); ev.push(x); } continue; }
      } else if (!this.advance(x, minute, onAlight, true)) {
        x.gone = true;
        gone = true;
        out[net.services[x.v].line]--;
        continue;
      }
      push(x);
    }
    this.onIdle = null;
    this.onWake = null;
    return gone;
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
  advance(tr, minute, onAlight, one = false) {
    const net = this.net;
    if (tr.t0 === Infinity) { // waiting at a terminal
      const h = headway(net, tr.v, kindOf(minute), Math.floor(minute / 60) % 24);
      if (!net.services[tr.v].retired && h !== Infinity && minute - tr.idleSince <= Math.max(IDLE_KEEP_MIN, 1.5 * h)) return true;
      this.dropIdle(tr);
      this.moveUp(tr.v * 2 + tr.d, minute);
      return false;
    }
    const dir = net.services[tr.v].dirs[tr.d];
    const last = dir.stops.length - 1;
    while (tr.k <= last && tr.t0 + tr.arrive[tr.k] <= minute) {
      this.atStop(tr, dir, tr.t0 + tr.arrive[tr.k], onAlight);
      this.onward(tr, dir);
      if (tr.k === last) this.lineUpAt(tr, dir); // the end of the line: behind those waiting there
      tr.k++;
      if (one && tr.k <= last) return true; // one stop at a time (inOrder)
    }
    if (tr.k <= last) return true;
    if (tr.live) learnRun(net, tr);
    this.onRoad.get(tr.v * 2 + tr.d)?.delete(tr);
    // The end of the line: turn around.
    const p = this.partner(tr.v, tr.d);
    if (!p || net.services[p[0]].retired) return false;
    const sv = net.services[tr.v];
    // Once its riders are off, a bus drives round to its other direction's first stop (sv.turn); then it waits
    // there in line.
    const end = tr.t0 + tr.depart[last] + (sv.turn?.min ?? 0);
    // A train not needed for a departure within a headway of being ready goes out of service (to the yard) rather
    // than wait on the line, as when fewer run after a peak. (Buses keep waiting: the fleet limit may want them.)
    if (MODE[net.lines[sv.line].mode].tracks > 1) {
      const ready = end + LAYOVER_MIN;
      const h = headway(net, p[0], kindOf(ready), Math.floor(ready / 60) % 24);
      const n = this.next.find((x) => x.v === p[0] && x.d === p[1]);
      const need = !n || h === Infinity || n.t > ready + h ? 0 : Math.floor((ready + h - n.t) / h) + 1;
      if ((this.idle.get(p[0] * 2 + p[1])?.length ?? 0) >= need) return false;
    }
    // The run just ended, kept for drawing: its motion goes on with its moves in the line at the end of the line
    // (lineUp), on that path, until it leaves.
    tr.ended = { v: tr.v, d: tr.d, t0: tr.t0, k: tr.arrive.length, arrive: tr.arrive, depart: tr.depart, motion: tr.motion, stands: tr.stands,
      lineUp: tr.lineUp, end, track0: tr.track0, track: tr.track, seq: tr.seq, legCtx: tr.legCtx, cont: Infinity };
    Object.assign(tr, { v: p[0], d: p[1], k: 0, t0: Infinity, riders: [], idleSince: end, readyAt: end + LAYOVER_MIN, cont: Infinity, legCtx: null });
    const key = p[0] * 2 + p[1];
    if (!this.idle.has(key)) this.idle.set(key, []);
    this.idle.get(key).push(tr);
    this.onIdle?.(key, tr);
    return this.advance(tr, minute, onAlight); // may go straight to the depot
  }

  // A vehicle reaching the last stop of its run: its place in the line of vehicles waiting at the start of the
  // direction it goes on to (placeOf; at the front: the stop, or the end of a bus's turnaround). It stopped behind
  // those waiting there and those on their way there when it set off on its last leg (tr.rank, onward), and moves
  // up to its place now once its riders are off (a bus first drives round, if its place is past the stop); one
  // moving up to a platform takes the free one (lineUp.track).
  lineUpAt(tr, dir) {
    const sv = this.net.services[tr.v];
    const p = this.partner(tr.v, tr.d);
    const key = p ? p[0] * 2 + p[1] : -1;
    this.inbound.get(key)?.delete(tr);
    const q = this.idle.get(key) ?? [];
    const mode = MODE[this.net.lines[sv.line].mode];
    const last = dir.stops.length - 1;
    const rank = placeOf(q.length, mode.tracks);
    const track = rank > 0 ? -1 : tr.track >= 0 ? tr.track : this.freeTrack(key, mode.tracks);
    // The line: its place (r1, from the front: places len long back from metres `front`, heading sgn), where it
    // stands or is going to (m), the minutes its last move starts (go) and ends (free), and its motion (M, from
    // minute t0) to add its moves to.
    const u = { r1: rank, track, front: sv.turn ? sv.turn.end : dir.pos[last], sgn: Math.sign(dir.pos[last] - dir.pos[last - 1]) || 1,
      len: lenOf(this.net.lines[sv.line]), A: accelOf(mode), m: this.stopM(tr, dir, last), go: -Infinity, C: Infinity, free: tr.t0 + tr.depart[last],
      M: tr.motion, t0: tr.t0 };
    tr.lineUp = u;
    // Once its riders are off, to its place, once those ahead are clear of it: round a turnaround at its speed.
    let after = u.free;
    for (const o of q) if (o.lineUp) after = Math.max(after, clearOf(o.lineUp));
    this.moveTo(u, rank, after, sv.turn ? (TURN.kmh * 1000) / 60 : Infinity);
  }

  // A vehicle in the line at the end of the line (lineUp u) moves up to place r from game minute t (or once its last
  // move is done), from rest to rest, no faster than C, never back. Returns whether it moves.
  moveTo(u, r, t, C = Infinity) {
    const to = u.front - u.sgn * r * u.len;
    if (u.sgn * (to - u.m) <= 0.01) return false;
    u.go = Math.max(t, u.free);
    u.C = C;
    u.free = moveRest(u.M, u.t0, u.go, u.m, to, u.A, C);
    u.m = to;
    return true;
  }

  // The vehicles waiting at the start of service direction `key` move up as one leaves at game minute T: each once
  // the one ahead is a vehicle length on, from rest (after any move it is making) to rest; one reaching the front
  // takes the platform left free.
  moveUp(key, T) {
    const q = this.idle.get(key);
    if (!q?.length) return;
    const line = this.net.lines[this.net.services[q[0].v].line];
    const mode = MODE[line.mode];
    const tracks = mode.tracks;
    let after = T + Math.sqrt((2 * lenOf(line)) / accelOf(mode)); // (the one leaving a length on)
    q.forEach((o, i) => {
      const r = placeOf(i, tracks);
      const u = o.lineUp;
      if (!u || r >= u.r1) return;
      u.r1 = r;
      u.track = r > 0 ? -1 : u.track >= 0 ? u.track : this.freeTrack(key, tracks);
      // (once the one ahead is clear of it, and its own last move is done: one still driving round to the line gets
      // there first)
      if (this.moveTo(u, r, after)) after = clearOf(u);
    });
  }

  // A platform at the start of service direction `key` that no vehicle there, or on its way there, has: 0 to
  // tracks − 1 (0 if none).
  freeTrack(key, tracks) {
    if (tracks < 2) return 0;
    const used = new Set();
    const sib = this.net.services[key >> 1]?.sib; // (express and local trains share them)
    for (const q of sib?.from[key & 1] ? [key, sib.v * 2 + (key & 1)] : [key]) {
      for (const o of this.idle.get(q) ?? []) if (o.lineUp?.track >= 0) used.add(o.lineUp.track);
      for (const o of this.inbound.get(q) ?? []) if (o.track >= 0) used.add(o.track);
    }
    for (let j = 0; j < tracks; j++) if (!used.has(j)) return j;
    return 0;
  }

  // A vehicle at stop k: its dwell there if it stops (on streets, by the people who just got on and off, holding if
  // early at a timepoint; a train on its own track, its timetable's), and its leg on to the next stop, planned now (driveLeg): whether it stops there (someone to get off,
  // someone waiting who can get on, early at a timepoint, the end of the line; an LRT always) and how it drives, added to its
  // motion profile. Later stops' times shift with it, as the forecast.
  onward(tr, dir) {
    const net = this.net;
    const k = tr.k;
    const last = dir.stops.length - 1;
    const sv = net.services[tr.v];
    const mode = MODE[net.lines[sv.line].mode];
    const A = accelOf(mode);
    const shift = (from, delta) => {
      if (!delta) return;
      for (let j = from; j <= last; j++) { tr.arrive[j] += delta; tr.depart[j] += delta; }
    };
    const stopped = k === 0 || k === last || tr.stopAt[k] === 1;
    if (tr.base) tr.base.arrive[k] = tr.arrive[k] - tr.held;
    if (k > 0 && k < last && !tr.live) { // a train on its own track: its timetable's dwell
      shift(k + 1, tr.arrive[k] + mode.dwellMin - tr.depart[k]);
      tr.depart[k] = tr.arrive[k] + mode.dwellMin;
    } else if (k > 0 && k < last) {
      let dep = tr.arrive[k];
      const timepoint = isTimepoint(net, dir, k);
      const due = tr.s0 + tr.sched[k] * tr.pad - tr.t0; // relative to this run's start
      if (stopped) {
        const people = (this.on * DWELL.boardSec + this.off * DWELL.alightSec) / 60;
        dep += this.on || this.off ? Math.min(DWELL.max, Math.max(DWELL.min, DWELL.base + people)) : DWELL.base;
        if (timepoint && dep < due) { tr.held += due - dep; dep = due; }
      }
      shift(k + 1, dep - tr.depart[k]);
      tr.depart[k] = dep;
      if (timepoint) this.record(tr, sv.line, tr.t0 + dep - (tr.s0 + tr.sched[k] * tr.pad));
    } else if (k === 0 && tr.live) this.record(tr, sv.line, tr.t0 - tr.s0);
    if (tr.base) tr.base.depart[k] = tr.depart[k] - tr.held;
    if (k > 0 && stopped) tr.motion.push(tr.arrive[k], this.stopM(tr, dir, k), 0, 0, 1); // standing at the stop
    if (k === last) return;
    // Bunching: how close behind the vehicle before it this one leaves.
    const node = dir.node0 + k;
    const when = tr.t0 + tr.depart[k];
    const h = headway(net, tr.v, kindOf(when), Math.floor(when / 60) % 24);
    if (tr.live && this.lastDeparture[node] > -Infinity && h < Infinity) {
      this.departed[sv.line]++;
      if (when - this.lastDeparture[node] < BUNCHED * h) this.bunched[sv.line]++;
    }
    this.lastDeparture[node] = when;
    const hour = Math.floor(when / 60);
    const noise = lognormal(VARY.hour, sv.line, hour, 1) * lognormal(VARY.trip, tr.v * 2 + tr.d, Math.round(tr.s0 * 10), 2)
      * lognormal(VARY.leg, tr.v * 2 + tr.d, Math.round(tr.s0 * 10), k + 3);
    const u = uniform(tr.v * 2 + tr.d, Math.round(tr.s0 * 10), -1 - k);
    const incident = u < INCIDENT.chance ? INCIDENT.min + (INCIDENT.max - INCIDENT.min) * (u / INCIDENT.chance) : 0;
    // A leg off the street (a train on its own track; LRT in a tunnel or up on a structure): its timetable's minutes.
    const f = tr.live ? dir.fixed?.[k] ?? NaN : dir.arrive[k + 1] - dir.depart[k];
    // Whether it stops at the next stop: decided now, so it brakes for it in time (a train stops at every station,
    // an LRT's too, on the street or not: only buses and streetcars pass a stop no one wants).
    const next = k + 1;
    let stop = next === last || !tr.live || mode === MODE.lrt;
    for (const r of tr.riders) if (r.legs[r.leg].to === next) stop = true;
    if (!stop && tr.riders.length < tr.room) {
      const eta = tr.t0 + tr.arrive[next];
      stop = !!this.queues.get(dir.node0 + next)?.some((r) => r.readyAt <= eta);
    }
    // At the end of the line it stops at its place behind those waiting there for their next run and those on
    // their way there (a bus whose place is past the stop, round its turnaround, stops at the stop).
    if (next === last) {
      const p = this.partner(tr.v, tr.d);
      if (p) {
        const key = p[0] * 2 + p[1];
        if (!this.inbound.has(key)) this.inbound.set(key, new Set());
        const ib = this.inbound.get(key);
        tr.rank = placeOf((this.idle.get(key)?.length ?? 0) + ib.size, mode.tracks);
        tr.track = tr.rank > 0 ? -1 : this.freeTrack(key, mode.tracks); // (the platform it pulls in at)
        ib.add(tr);
        const behind = tr.rank * lenOf(net.lines[sv.line]) - (sv.turn ? Math.abs(sv.turn.end - dir.pos[last]) : 0);
        const off = Math.min(behind, Math.max(0, Math.abs(dir.pos[last] - dir.pos[k]) - 1));
        if (off > 0) (tr.stands ??= new Map()).set(last, dir.pos[last] - Math.sign(dir.pos[last] - dir.pos[k]) * off);
      }
    }
    const p0 = this.stopM(tr, dir, k);
    const p1 = this.stopM(tr, dir, next);
    // Going straight through, no faster than it can still stop at the stop or light after. A light right at the stop
    // (a stop before the lights) counts only if it would reach it on red.
    let endCap = Infinity;
    let atRed = null;
    let near = null; // the light just past the stop
    if (next < last) {
      const capTo = (x) => Math.sqrt(2 * A * x);
      endCap = capTo(Math.abs(dir.pos[next + 1] - dir.pos[next]));
      if (tr.live && !(dir.fixed?.[next] >= 0)) {
        const on = legLights(net, sv, dir, next);
        const [l, after] = on.lights;
        const x = (y) => Math.abs(y.p - on.p0);
        if (l && x(l) < QUEUE.nearM) near = { s: l.s, m: x(l) };
        if (l && x(l) > AT_STOP_M) endCap = Math.min(endCap, capTo(x(l)));
        else if (l) {
          if (after) endCap = Math.min(endCap, capTo(x(after)));
          const P = net.signals;
          const c = sv.road.sig.c[l.s];
          const ph = (on.r1 >= on.r0 ? sv.road.sig.ph : sv.road.sig.phB)[l.s];
          const red = (t) => signalWait(P, c, ph, t, turnOf(P, c, ph, ownWay(net.lines[sv.line]) ? TURN_SEC : 0)) > 0;
          atRed = { cap: Math.min(endCap, capTo(x(l))), wait: (t, now) => { if (red(t)) callLight(P, c, ph, t, now); return red(t); } };
        }
      }
    }
    const leg = f >= 0 ? null : legLights(net, sv, dir, k);
    const v0 = stopped ? 0 : tr.vNow;
    // (on its last leg, one at a time at the end of the line: those got there are ahead of it too)
    const endKey = next === last && mode.tracks === 1 && this.partner(tr.v, tr.d);
    const L = { p0, p1, sgn: Math.sign(p1 - p0) || 1, leg, model: null, end: endKey ? endKey[0] * 2 + endKey[1] : -1 };
    const drive = () => {
      L.model = legModel(net, sv, leg, p0, p1, when, v0, noise, incident, stop, endCap, A, f, near);
      // (where it may stop behind another: its berths; at the end of the line, behind one still there)
      L.model.zone = next === last ? (L.end >= 0 ? L.model.lengthM : 0) : stop ? (mode.berths - 1) * L.model.lengthM : 0;
      return this.driveLeg(tr, L, when, 0, v0);
    };
    let r = drive();
    if (!stop && atRed?.wait(r.T, when)) { endCap = atRed.cap; r = drive(); }
    L.atRed = stop ? null : atRed;
    if (!stop && tr.live && isTimepoint(net, dir, next) && r.T - tr.t0 < tr.s0 + tr.sched[next] * tr.pad - tr.t0) {
      stop = true; // early: it stops to wait
      r = drive();
    }
    tr.stopAt[next] = stop ? 1 : 0;
    tr.legCtx = L;
    this.commit(tr, L, r, next);
  }

  // The game minute up to which a vehicle's motion is settled: its next stop (where its dwell is decided), or sooner
  // where it carries on once more is known of one ahead.
  firmOf(tr) {
    // (a run ended: it stands where its moves in the line take it till another move is added, only ever forward,
    // so one behind may count on it standing there)
    if (tr.k >= tr.arrive.length) return Infinity;
    return Math.min(tr.cont, tr.t0 + tr.arrive[tr.k]);
  }

  // The vehicles ahead of tr on its leg's streets (L: the leg, legCtx) from game minute t, it at metres s of the leg,
  // any route, as limits: {firm (firmOf), bound(t, x): the metres of the leg it must be able to stop by at minute t
  // when at metres x (where that one could stop, less the gap), or null while that one is not on these streets ahead
  // of it}. The FOLLOW.leaders nearest on them now, and any that turn onto them later in what is known of them. Of
  // two in the same place, the one that left its terminal first is ahead. Other routes are found by their drawn
  // paths (legCross): where they run in this one's lane, by what the map shows.
  leadersOf(tr, L, t, s) {
    const net = this.net;
    const signalled = !L.leg; // (on its own track: see FOLLOW.marginM)
    const reach = L.model.S + FOLLOW.lookM + (signalled ? (L.model.top * L.model.top) / (2 * L.model.A) : 0);
    const on = [];
    const later = [];
    const look = (Y, map, tie = FOLLOW.tieM) => {
      if (Y === tr || !Y.legCtx || Y.t0 === Infinity || Y.gone) return;
      const firm = this.firmOf(Y);
      const sy = map(motionState(Y.motion, Math.min(t, firm) - Y.t0)[0]);
      // (side by side, the one that set off first is ahead: on its own path only exactly level, as both places are
      // worked out the same way, so who is ahead is a strict order and a cluster can never wait on itself in a ring;
      // on another route's, within what mapping one path onto the other can be off by, so two never each wait for
      // the other)
      if (sy !== null && (sy > reach || sy < s - tie || (sy <= s + tie && Y.seq > tr.seq))) return;
      const lineY = net.lines[net.services[Y.v].line];
      const AY = accelOf(MODE[lineY.mode]);
      const gap = (L.model.lengthM + lenOf(lineY)) / 2 + (signalled ? FOLLOW.marginM : 0);
      (sy === null ? later : on).push({ Y, sy, firm, gap, same: map === same, ended: Y.k >= Y.arrive.length, bound: (q, x) => {
        const [p, v] = motionState(Y.motion, Math.min(q, firm) - Y.t0);
        const y = map(p);
        // (past where it is known, it is still ahead: it only goes on from there)
        if (y === null || (q <= firm && (y < x - tie || (y <= x + tie && Y.seq > tr.seq)))) return null;
        return signalled ? y - gap : y + (v * v) / (2 * AY) - gap;
      }, standAt: (q) => { // standing at a stop at minute q (as far as known): [where (metres of the leg), until], or null
        const i = pieceAt(Y.motion, Math.min(q, firm) - Y.t0);
        if (Y.motion[i + 4] !== 1) return null;
        const y = map(Y.motion[i + 1]);
        return y === null ? null : [y, i + PIECE < Y.motion.length ? Y.t0 + Y.motion[i + PIECE] : Infinity];
      } });
    };
    const same = (p) => (p - L.p0) * L.sgn;
    for (const Y of this.onRoad.get(tr.v * 2 + tr.d) ?? []) look(Y, same, 0);
    // (at the end of the line: those already there, on this path, at the stop or moving off it: their run ended)
    if (L.end >= 0) for (const Y of this.idle.get(L.end) ?? []) if (Y.ended?.lineUp && Y.ended.v === tr.v && Y.ended.d === tr.d) look(Y.ended, same, 0);
    // (express and local trains: those of the other kind, but not on four tracks, where each has its own)
    const sib = net.services[tr.v].sib;
    if (sib) {
      const stops = net.services[tr.v].dirs[tr.d].pos;
      const far = L.p1 + L.sgn * (reach - L.model.S);
      const end = L.sgn * (far - stops[stops.length - 1]) > 0 ? stops[stops.length - 1] : far; // (it goes no further than its last stop)
      if (!sib.quad.some(([a, b]) => Math.min(L.p0, end) > a - 1 && Math.max(L.p0, end) < b + 1)) {
        const two = (p) => (sib.quad.some(([a, b]) => p > a - 1 && p < b + 1) ? null : same(p));
        for (const Y of this.onRoad.get(sib.v * 2 + tr.d) ?? []) look(Y, two, 0);
      }
    }
    for (const [u, d, runs] of signalled ? [] : legCross(net, tr.v, L, `${net.services.length}:${net.roadEpoch ?? 0}`)) {
      const ys = u === sib?.v ? null : this.onRoad.get(u * 2 + d);
      if (!ys?.size) continue;
      for (const Y of ys) {
        const yl = Y.legCtx?.leg; // (on the street, and its leg within the shared stretch)
        if (!yl || !runs.some((r) => Math.max(yl.p0, yl.p1) >= r.lo - 1 && Math.min(yl.p0, yl.p1) <= r.hi + 1)) continue;
        look(Y, (p) => { const x = crossAt(runs, p); return x === null ? null : (x - L.p0) * L.sgn; });
      }
    }
    on.sort((a, b) => a.sy - b.sy);
    return [...on.slice(0, FOLLOW.leaders), ...later];
  }

  // A leg (L, legCtx) from game minute t at metres s of it and speed v: by its fixed limits (planFrom) as far as that
  // keeps clear of the vehicles ahead, a second at a time where it doesn't (stepFrom). Returns {P: pieces (game
  // minutes, metres of the leg), T: the minute it gets to the end, s: where that is (short of the leg's end: behind
  // another at the stop), v: its speed there, cont: the minute it carries on from once more is known of one ahead
  // (Infinity: no need), past which P is only a forecast}. A vehicle that passes drives past those standing at a stop
  // it isn't calling at, if it is clear of each (a gap ahead) before it leaves; each then sets off again once it
  // does, from where it stands, behind it (a continue event: wake).
  driveLeg(tr, L, t, s, v) {
    const M = L.model;
    let leaders = this.leadersOf(tr, L, t, s);
    // (standing, it doesn't wait for one that is itself waiting for it: where two routes' paths meet, each can see the
    // other as ahead, and they and all behind them would stand there for good)
    if (v < 1e-9) leaders = leaders.filter((Ld) => Ld.same || !this.waitsFor(Ld.Y, tr));
    if (MODE[this.net.lines[this.net.services[tr.v].line].mode].passes) {
      const by = leaders.filter((Ld) => {
        const st = Ld.standAt(t);
        return st && st[0] > s + 0.01 && st[1] < Infinity && (!M.stopEnd || st[0] < M.S - M.zone - 0.5);
      });
      if (by.length) {
        const r = this.followLeg(L, leaders.filter((Ld) => !by.includes(Ld)), t, s, v);
        const at = (q) => (q >= r.T || !r.P.length ? r.s : motionState(r.P, q)[0]);
        if (by.every((Ld) => { const [y, until] = Ld.standAt(t); return at(until) >= y + Ld.gap + 1; })) {
          for (const Ld of by) this.wake(Ld.Y, Ld.standAt(t)[1]);
          return r;
        }
      }
    }
    return this.followLeg(L, leaders, t, s, v);
  }

  // Whether a vehicle standing behind another (waits), and that one behind the next, and so on, comes back to tr.
  waitsFor(Y, tr) {
    for (let o = Y.waits, n = 0; o && !o.gone && n < 100; o = o.waits, n++) if (o === tr) return true;
    return false;
  }

  // A vehicle sets off again at game minute c from where it stands (one passed it): its leg is worked out then.
  // (Y may be a run that has ended, kept for drawing: no vehicle to set off. Woken, it went into inOrder's events as a
  // departure with no time, and the departures looped there for ever: a frozen game.)
  wake(Y, c) {
    if (!Y.riders || !(c < Y.cont)) return;
    Y.cont = c;
    this.onWake?.(Y);
  }

  // driveLeg's leg, behind the given vehicles ahead (leaders).
  followLeg(L, leaders, t, s, v) {
    const M = L.model;
    const P = [];
    // Those of its own direction already too far ahead to reach on this leg, whatever it does, are left out (where one
    // could stop only ever moves on).
    const reachM = M.S + M.top * FOLLOW.reactMin + (M.stopEnd ? 0 : (M.top * M.top) / (2 * M.A)) + 1;
    leaders = leaders.filter((Ld) => !Ld.same || !(Ld.bound(t, s) >= reachM));
    // When it gets to the incident (pieces Q, the first n settled): it stands there from then.
    const mark = (Q, n) => {
      if (!M.inc || M.inc.at >= 0) return;
      for (let i = 0; i < n; i += PIECE) {
        if (Math.abs(Q[i + 1] - M.inc.s) < 1e-6 && Q[i + 2] === 0 && Q[i + 3] === 0) { M.inc.at = Q[i]; return; }
      }
    };
    for (let guard = 0; ; guard++) {
      const F = planFrom(M, s, t, v);
      const bad = guard < 40 ? firstBad(F.P, t, F.T, leaders, M.A) : null;
      if (!bad) {
        mark(F.P, F.P.length);
        P.push(...F.P);
        return { P, T: F.T, s: M.S, v: F.v, cont: Infinity };
      }
      let n = 0;
      while (n < F.P.length && F.P[n] < bad.t) n += PIECE;
      mark(F.P, n);
      P.push(...F.P.slice(0, n));
      if (n) {
        const o = n - PIECE;
        const dt = bad.t - F.P[o];
        s = F.P[o + 1] + F.P[o + 2] * dt + 0.5 * F.P[o + 3] * dt * dt;
        v = Math.max(0, F.P[o + 2] + F.P[o + 3] * dt);
      }
      t = bad.t;
      const r = this.stepFrom(L, leaders, P, t, s, v);
      ({ t, s, v } = r);
      if (r.why === 'end') return { P, T: t, s, v, cont: Infinity };
      if (r.why === 'cut') {
        const G = planFrom(M, s, t, v);
        P.push(...G.P);
        return { P, T: G.T, s: M.S, v: G.v, cont: t, waits: v < 1e-9 ? r.who : null };
      }
    }
  }

  // A follower worked out a second at a time (FOLLOW) from game minute t at metres s of its leg (L) and speed v, as
  // pieces appended to P. Each second it goes as fast as its leg lets it (its streets' speeds, braking in time for
  // slower ones), and no faster than still lets it stop in time where it must (its stop, a light on red it can stop
  // for, the incident) and, after a moment to react, behind each vehicle ahead (leaders). Returns {why: 'end' (it got
  // to the end of the leg, or stopped behind one standing at the stop it calls at, within its berths: M.zone),
  // 'free' (the ones ahead are far enough to plan by planFrom again) or 'cut' (held by one ahead past that one's
  // firm minute: it carries on once more is known; who: that one), t, s, v}.
  stepFrom(L, leaders, P, t, s, v) {
    const M = L.model;
    const { pts, what, caps, A, S, stopEnd, endCap } = M;
    const h = FOLLOW.stepMin;
    const tau = FOLLOW.reactMin;
    const push = (a) => { if (!P.length || Math.abs(P[P.length - 2] - a) > 1e-9) P.push(t, s, v, a, 0); };
    // Coming to rest d metres on: as gently as it can in that room, or, too slow for that (one held just short of it
    // creeps, and would take days over the last centimetres), speeding up first.
    const stopIn = (d) => {
      if (d > 1e-3 && v * v >= A * d) { push(-(v * v) / (2 * d)); t += (2 * d) / v; }
      else if (d > 1e-3) t += stretch(P, t, s, v, 0, Infinity, d, A);
      s += d;
      v = 0;
    };
    let free = 0;
    for (const end = t + FOLLOW.maxMin; t < end;) {
      let ci = 0;
      while (ci + 2 < pts.length && pts[ci + 1] <= s) ci++;
      const ahead = s + v * h;
      let soft = caps[ci];
      for (let j = ci + 1; j < caps.length; j++) soft = Math.min(soft, Math.sqrt(caps[j] * caps[j] + 2 * A * Math.max(0, pts[j] - ahead)));
      if (!stopEnd) soft = Math.min(soft, Math.sqrt(endCap * endCap + 2 * A * Math.max(0, S - ahead)));
      const want = Math.min(v + A * h, Math.max(soft, v - A * h));
      const t1 = t + h;
      let hard = Infinity;
      let who = null; // the one ahead that limits it most (where it could stop behind it: wb), or null: a place it
      let wb = Infinity; // must stop at (xf)
      let xf = Infinity;
      const stopAt = (X) => { const w = gippsV(s, v, X, 0, A, h); if (w < hard) { hard = w; who = null; xf = X; } };
      const stopBehind = (i, n) => {
        const X = Math.max(pts[i] - n * QUEUE.carM, s + (v * v) / (2 * A));
        stopAt(X);
        if (!M.joined.has(i) || M.joined.get(i).t > t1) if (X - s < (v * v) / (2 * A) + QUEUE.carM) M.joined.set(i, { t: t1, n });
      };
      if (stopEnd) stopAt(S);
      const inc = incidentLeft(M, s, t);
      if (inc === Infinity) stopAt(M.inc.s);
      else if (inc > 0) { if (!(M.inc.at >= 0)) M.inc.at = t; stopAt(s); }
      for (let i = 1; i + 1 < pts.length; i++) {
        if (what[i] < 0 || pts[i] < s - 0.01 || s + (v * v) / (2 * A) > pts[i] + 0.5) continue;
        const eta = t1 + (pts[i] - s) / Math.max(v, 0.6 * caps[i - 1]);
        if (!(M.calledAt.get(i) > t1 - 3 / 60) && eta < t1 + 0.5) { M.calledAt.set(i, t1); if (callsFor(M.SIG, M.sig.c[what[i]], phOf(M, i))) call(M, i, eta, t, M.tr[i] ? carsBefore(M, i, eta, s) : 0); }
        const n = M.tr[i] ? carsBefore(M, i, t1, s) : 0;
        if (n > QUEUE.few) stopBehind(i, n);
        else if (lightWait(M, i, t1) > 0) stopAt(pts[i]);
      }
      const le = pts.length - 1;
      if (M.tr[le] && s < S - 0.5) { const n = carsBefore(M, le, t1, s); if (n > QUEUE.few) stopBehind(le, n); }
      for (const Ld of leaders) {
        const b = Ld.bound(t1, s);
        if (b === null) continue;
        const w = gippsV(s, v, b, tau, A, h);
        if (w < hard) { hard = w; who = Ld; wb = b; }
      }
      const held = hard < want - 1e-9;
      // Stopping in its berth behind one standing at the stop: it has got there. At the end of the line, others may
      // have passed it on the way and taken its place: it joins the line behind the last of them, wherever that is.
      const berth = who && held && M.zone && (s >= S - M.zone - 0.5 ? who.standAt(t1) || who.ended : who.ended && who.bound(t1 + 1, s) === wb);
      if (berth && wb - s < 0.5 && v * v <= 2 * A * Math.max(0, wb - s) + 1e-9) {
        stopIn(Math.max(0, wb - s));
        return { why: 'end', t, s, v };
      }
      if (who && held && t >= who.firm) return { why: 'cut', t, s, v, who: who.Y };
      free = who && held ? 0 : free + 1;
      if (free >= FOLLOW.freeSteps) {
        const F = planFrom(M, s, t, v);
        const bad = firstBad(F.P, t, F.T, leaders, A);
        if (!bad || bad.t > t + FOLLOW.clearMin) return { why: 'free', t, s, v };
        free = -2 * FOLLOW.freeSteps;
      }
      if (v < 1e-9 && hard < 1e-9) { push(0); t = t1; continue; } // standing
      // Close to a place it must stop at: it stops there exactly.
      const d = xf - s;
      if (!who && held && d < 0.5 && v * v <= 2 * A * d + 1e-9) {
        stopIn(d);
        if (stopEnd && xf === S) return { why: 'end', t, s, v };
        continue;
      }
      let w = Math.min(want, hard);
      if (w < v - A * h) w = v - A * h; // never brakes harder than it can (it eats into the gap instead)
      if (w < 0) w = 0;
      const a = (w - v) / h;
      const s1 = s + ((v + w) * h) / 2;
      if (s1 >= S - 1e-9) {
        const dd = S - s;
        const dt = Math.abs(a) < 1e-9 ? dd / Math.max(v, 1e-9) : (-v + Math.sqrt(Math.max(0, v * v + 2 * a * dd))) / a;
        push(a);
        return { why: 'end', t: t + dt, s: S, v: Math.max(0, v + a * dt) };
      }
      push(a);
      t = t1;
      s = s1;
      v = w;
    }
    return { why: 'free', t, s, v };
  }

  // A leg's pieces (driveLeg's r) into the vehicle's motion; its forecast for the stops from `next` on moves to match.
  // Where it stopped short of the stop (behind another there) is where it stands there (tr.stands).
  commit(tr, L, r, next) {
    const M = tr.motion;
    const P = r.P;
    for (let i = 0; i < P.length; i += PIECE) M.push(P[i] - tr.t0, L.p0 + L.sgn * P[i + 1], L.sgn * P[i + 2], L.sgn * P[i + 3], 0);
    // The lights it goes through on a street with signal priority are kept for it.
    const G = L.model;
    if (G.sig && G.SIG?.calls?.size) {
      for (let i = 1, o = 0; i + 1 < G.pts.length; i++) {
        if (G.what[i] < 0 || !G.SIG.calls.has(G.SIG.root[G.sig.c[G.what[i]]])) continue;
        const x = G.pts[i] + 0.5;
        while (o + PIECE < P.length && P[o + PIECE + 1] < x) o += PIECE;
        if (o + PIECE >= P.length || P[o + 1] > x) continue;
        const [s0, v, a] = [P[o + 1], P[o + 2], P[o + 3]];
        const root = Math.sqrt(Math.max(0, v * v + 2 * a * (x - s0)));
        keepLight(G.SIG, G.sig.c[G.what[i]], phOf(G, i), P[o] + (v + root > 1e-9 ? (2 * (x - s0)) / (v + root) : 0));
      }
    }
    const at = L.p0 + L.sgn * r.s;
    M.push(r.T - tr.t0, at, L.model.stopEnd ? 0 : L.sgn * r.v, 0, 0); // (there: standing, or going through)
    tr.stands?.delete(next);
    if (Math.abs(at - this.stopM(tr, this.net.services[tr.v].dirs[tr.d], next)) > 0.01) (tr.stands ??= new Map()).set(next, at);
    tr.vNow = r.v;
    tr.cont = r.cont;
    tr.waits = r.waits ?? null; // (the one it stands behind: waitsFor)
    const delta = r.T - tr.t0 - tr.arrive[next];
    if (delta) for (let j = next; j < tr.arrive.length; j++) { tr.arrive[j] += delta; tr.depart[j] += delta; }
  }

  // Carrying on along a leg once more is known of a vehicle ahead (tr.cont): planned again from where it is then.
  continueLeg(tr) {
    const c = tr.cont;
    const L = tr.legCtx;
    const rel = c - tr.t0;
    const [m, vel] = motionState(tr.motion, rel);
    const M = tr.motion;
    let n = M.length;
    while (n > 0 && M[n - PIECE] >= rel) n -= PIECE;
    M.length = n;
    const drive = () => this.driveLeg(tr, L, c, (m - L.p0) * L.sgn, Math.max(0, vel * L.sgn));
    const joined = new Map(L.model.joined);
    let r = drive();
    // (got there later than it first would have: the light at the stop it goes through may be red by now)
    if (!L.model.stopEnd && L.atRed && L.model.endCap > L.atRed.cap && L.atRed.wait(r.T, c)) {
      Object.assign(L.model, { endCap: L.atRed.cap, joined });
      r = drive();
    }
    this.commit(tr, L, r, tr.k);
  }

  // A timepoint departure `late` minutes behind schedule.
  record(tr, li, late) {
    tr.late = late;
    this.timed[li]++;
    if (late >= ON_TIME[0] && late <= ON_TIME[1]) this.onTime[li]++;
  }

  // What to draw for a vehicle at time t: the run it's on; or, waiting at the end of the line, the run it ended (its last
  // stretch, a bus's turnaround, then its place in the line there: metresAt). {v, d, t0, k, arrive, depart, …} (a
  // vehicle's fields, for metresAt and drawPieces).
  drawnRun(tr, t) {
    return (tr.t0 === Infinity || t < tr.t0) && tr.ended ? tr.ended : tr; // (drawn behind the sim: not left yet)
  }

  // The first vehicle waiting at this direction's terminal that is ready by time t, taken off the terminal.
  // Only those at the front can leave (one a track): those behind wait their turn.
  takeIdle(v, d, t) {
    const q = this.idle.get(v * 2 + d);
    if (!q) return null;
    const mode = MODE[this.net.lines[this.net.services[v].line].mode];
    const reach = Math.min(q.length, mode.tracks);
    let i = -1;
    for (let j = 0; j < reach && i < 0; j++) if (q[j].readyAt <= t) i = j;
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
    // Going straight through (planned as it set off: onward): no one on or off.
    if (tr.stopAt && k > 0 && k < dir.stops.length - 1 && !tr.stopAt[k]) { this.off = 0; this.ridden(tr, dir, k); return; }
    const before = tr.riders.length;
    if (before) {
      const stay = [];
      // Off where the vehicle stands (behind another at the stop, or in the line at the end of the line).
      const m = this.stopM(tr, dir, k);
      const offAt = m !== dir.pos[k] ? pointAt(this.net.services[tr.v], m) : null;
      for (const r of tr.riders) {
        if (r.legs[r.leg].to === k || k === dir.stops.length - 1) {
          if (r.toDev && !r.legs.some((l, i) => i > r.leg && l.ride)) this.devOff[dir.node0 + k] += this.k;
          r.offAt = offAt;
          onAlight(r, time);
        }
        else stay.push(r);
      }
      tr.riders = stay;
    }
    const off = before - tr.riders.length;
    this.off = off;
    if (k < dir.stops.length - 1) this.fromSib(tr, dir, k, time);
    const q = k === dir.stops.length - 1 ? null : this.queues.get(dir.node0 + k);
    if (!q || !q.length) {
      if (off && this.calls) this.calls.push(tr.v, tr.d, k, 0, off, time);
      this.ridden(tr, dir, k);
      return;
    }
    const line = this.net.services[tr.v].line;
    const room = tr.room - tr.riders.length;
    const waiting = [];
    let boarded = 0;
    let devOn = 0;
    let left = 0;
    for (const r of q) {
      if (r.readyAt > time) waiting.push(r);
      else if (boarded < room) {
        tr.riders.push(r);
        boarded++;
        if (r.fromDev) { devOn++; r.fromDev = false; } // (only where the ride starts, not at a change of lines)
        this.boarded?.push({ px: r.px, py: r.py, wt0: r.wt0, wfx: r.wfx, wfy: r.wfy, readyAt: r.readyAt, joinAt: r.joinAt, until: time });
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
    if ((boarded || off) && this.calls) this.calls.push(tr.v, tr.d, k, boarded, off, time);
    this.boardings[line] += boarded * this.k;
    this.leftBehind[line] += left * this.k;
    if (left) this.leftAt[(dir.node0 + k) * SERVICE_PERIODS.length + servicePeriodOf(Math.floor(time / 60) % 24)] += left * this.k;
    this.stopOn[dir.node0 + k] += boarded * this.k;
    if (devOn) this.devOn[dir.node0 + k] += devOn * this.k;
    this.queues.set(dir.node0 + k, waiting);
  }

  // Riders waiting at stop k for the line's other trains (express or local) join the queue for this one, as far as it
  // has room, where it gets them there no later than the next of theirs would (the one after, if left behind already).
  fromSib(tr, dir, k, time) {
    const net = this.net;
    const sib = net.services[tr.v].sib;
    const j = sib ? sib.at[tr.d][k] : -1;
    if (j < 0) return;
    const other = net.services[sib.v];
    const node = other.dirs[tr.d].node0 + j;
    const theirs = this.queues.get(node);
    if (!theirs?.length) return;
    let room = tr.room - tr.riders.length;
    for (const r of this.queues.get(dir.node0 + k) ?? []) if (r.readyAt <= time) room--;
    if (room <= 0) return;
    const kind = kindOf(time);
    const hour = Math.floor(time / 60) % 24;
    const A = profileOf(net, tr.v, tr.d, kind, servicePeriodOf(hour)).arrive;
    const B = profileOf(net, sib.v, tr.d, kind, servicePeriodOf(hour)).arrive;
    const h = headway(net, sib.v, kind, hour);
    const off = this.lastDeparture[node];
    const next = h === Infinity ? Infinity : off > -Infinity ? Math.max(0, off + h - time) : h / 2;
    const stay = [];
    for (const r of theirs) {
      const l = r.legs[r.leg];
      const to = other.sib.at[tr.d][l.to];
      if (room > 0 && r.readyAt <= time && to > k && A[to] - A[k] - (B[l.to] - B[j]) <= next + (r.leftBehind ? h : 0)) {
        r.legs = r.legs.slice();
        r.legs[r.leg] = { ...l, v: tr.v, d: tr.d, from: k, to };
        this.wait(dir.node0 + k, r);
        room--;
      } else stay.push(r);
    }
    this.queues.set(node, stay);
  }

  // Riders leaving stop k, and how full the vehicle is (crowding).
  ridden(tr, dir, k) {
    const n = tr.riders.length;
    if (!n || k >= dir.stops.length - 1) return;
    const node = dir.node0 + k;
    this.crowdNow.ride[node] += n;
    this.crowdNow.full[node] += (n * n) / tr.room;
  }

  // How far along its service's path (metres) a vehicle is at game time t, by its motion profile (a run that ended:
  // and its moves in the line at the end of the line after): a pure function of time.
  metresAt(tr, t) {
    const M = tr.motion;
    if (tr.t0 === Infinity || !M?.length) return this.net.services[tr.v].dirs[tr.d].pos[0]; // (not set off yet)
    return motionAt(M, t - tr.t0);
  }

  // Where (metres along its path) a vehicle stands at stop k: the stop, or where it stopped short of it (tr.stands:
  // behind another at the stop, or its place in the line at the end of the line).
  stopM(tr, dir, k) {
    if (tr.stands?.has(k)) return tr.stands.get(k);
    const sv = this.net.services[tr.v];
    return sv.road && tr.live ? standsOf(this.net, sv, dir).at[k] : dir.pos[k];
  }

  // How a vehicle on `run` (the vehicle, or the run it ended: drawnRun) moves between game minutes a and b, for
  // drawing: pieces appended to out as [minute, metres, speed (metres a minute), acceleration, kind (1: standing at a
  // stop, 2: standing elsewhere)], its motion profile as it is. Coarse (its line out of view): one straight piece.
  drawPieces(run, a, b, out, coarse) {
    if (b <= a) return;
    const M = run.motion;
    if (coarse || !M?.length) {
      const m0 = this.metresAt(run, a);
      const m1 = this.metresAt(run, b);
      out.push(a, m0, (m1 - m0) / (b - a), 0, Math.abs(m1 - m0) < 1e-3 ? 2 : 0);
      return;
    }
    for (let i = pieceAt(M, a - run.t0); i < M.length && run.t0 + M[i] < b; i += PIECE) {
      const ts = Math.max(a, run.t0 + M[i]);
      if (i + PIECE < M.length && run.t0 + M[i + PIECE] <= ts) continue; // (replaced)
      const dt = ts - run.t0 - M[i];
      const v = M[i + 2] + M[i + 3] * dt;
      out.push(ts, M[i + 1] + M[i + 2] * dt + 0.5 * M[i + 3] * dt * dt, v, M[i + 3], M[i + 4] ? 1 : v === 0 && M[i + 3] === 0 ? 2 : 0);
    }
  }

  // How far to the side of its line a vehicle on `run` (drawnRun) is drawn at game minute t, in platform widths: at a
  // terminal with platforms side by side (MODE tracks), the one it pulls in at or leaves from, from where the way in
  // meets them, a vehicle length out, to the platform (0 on the way in and elsewhere).
  sideAt(run, t) {
    const sv = this.net.services[run.v];
    const mode = MODE[this.net.lines[sv.line].mode];
    if (mode.tracks < 2) return 0;
    const dir = sv.dirs[run.d];
    const m = this.metresAt(run, t);
    const near = (x, j) => (j >= 0 ? (j - (mode.tracks - 1) / 2) * Math.max(0, 1 - Math.abs(m - x) / lenOf(this.net.lines[sv.line])) : 0);
    return near(dir.pos[0], run.track0 ?? -1) + near(dir.pos[dir.pos.length - 1], run.lineUp ? run.lineUp.track : run.track ?? -1);
  }

  positionAt(tr, t) {
    return pointAt(this.net.services[tr.v], this.metresAt(tr, t));
  }
}
