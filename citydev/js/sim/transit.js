// Transit (SPEC §5.3, §5.4, §12.1): the network, frequency-based path costs, and the vehicles that actually run.
//
// Network: stops, lines, and each line's services (a path with ordered stops, run in one or both directions).
// It is append-only while the game runs: stops, lines and services keep their index for good, and a line that
// is changed or removed is retired (no more departures, no longer offered) and, if changed, added again as a
// new line. So trip legs, vehicles and waiting riders can hold indices across edits.
//
// Path costs (generalized minutes: walk and wait count double, 5 min per boarding) between every pair of stops,
// for one kind of day and service period, from a round-based search: round k finds the cheapest way to each
// stop with k boardings, scanning each route touched from the first stop improved in the round before, with
// chained walks of up to TRANSFER_WALK_M between stops after each round. Waits are half the period's average
// headway. Only the costs are kept (Uint16, tenths of a minute); a trip's legs are rebuilt from them when it is
// chosen. Built in slices, five times a day and after each edit.
//
// Vehicles leave each terminal on the headway implied by the line's trips per hour, stop at every stop, let
// riders off, and take on whoever is waiting until they are full. Run times are a cruise speed and a dwell per
// mode: knobs, not timetables.

import { dateOf } from './calendar.js';

export const MODE = {
  subway: { cruiseKmh: 40, dwellMin: 0.5, accessM: 1200, label: 'train' },
  lrt: { cruiseKmh: 28, dwellMin: 0.4, accessM: 1000, label: 'train' },
  streetcar: { cruiseKmh: 16, dwellMin: 0.35, accessM: 600, label: 'streetcar' },
  regional: { cruiseKmh: 70, dwellMin: 1, accessM: 1500, label: 'train' },
  bus: { cruiseKmh: 20, dwellMin: 0.3, accessM: 500, label: 'bus' }, // until buses use road times (M3 stage 3)
};
export const WALK_M_PER_MIN = 80;
export const DETOUR = 1.3; // street distance per straight-line metre
export const WEIGHT = { walk: 2, wait: 2, transfer: 5 };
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
export function buildNetwork(rail, kx, ky) {
  const net = {
    kx, ky, stops: [], stopIndex: new Map(), info: new Map(), lines: [], services: [], dirRefs: [], routeStops: 0,
    version: 0,
  };
  for (const s of [...rail.stations, ...rail.stops]) net.info.set(s.id, s);
  for (const l of rail.lines) addLine(net, l);
  finalize(net);
  return net;
}

// Replace the player's lines (a full list, rail.json line format plus `stops` for new stop definitions):
// unchanged lines stay, changed ones are retired and added again, missing ones are retired.
// Returns {added: [service indices], retired: [service indices]}.
export function setPlayerLines(net, defs) {
  const added = [];
  const retired = [];
  const keep = new Set();
  for (const def of defs) {
    for (const s of def.stops ?? []) if (!net.info.has(s.id)) net.info.set(s.id, s);
    const hash = JSON.stringify([def.mode, def.vehicle, def.tripsPerHour, def.services]);
    const cur = net.lines.find((l) => l.player && !l.retired && l.id === def.id);
    if (cur && cur.hash === hash) { keep.add(cur); continue; }
    const li = addLine(net, def, hash);
    keep.add(net.lines[li]);
    added.push(...net.lines[li].services);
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
    retired: false, services: [],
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
    const dirs = [];
    for (const d of sv.loop ? [0] : [0, 1]) {
      const order = st.map((_, k) => k);
      if (d === 1) order.reverse();
      const s = order.map((k) => st[k]);
      const pos = order.map((k) => at[k]);
      const arrive = [0];
      const depart = [0];
      for (let k = 1; k < s.length; k++) {
        arrive.push(depart[k - 1] + (Math.abs(pos[k] - pos[k - 1]) / 1000 / m.cruiseKmh) * 60);
        depart.push(arrive[k] + m.dwellMin);
      }
      // node0: this direction's first route stop, a stable key for riders waiting at its stops.
      dirs.push({ stops: s, pos, arrive, depart, node0: net.routeStops });
      net.routeStops += s.length;
      net.dirRefs.push([v, dirs.length - 1]);
    }
    net.services.push({ line: li, path, cum, loop: sv.loop, dirs, share: 1, retired: false });
    line.services.push(v);
  }
  for (const v of line.services) net.services[v].share = 1 / line.services.length;
  return li;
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
  for (const s of stops) { s.lines = []; s.accessM = 0; }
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
            if (m < TRANSFER_WALK_M) W.push(b, WEIGHT.walk * (1 + (DETOUR * m) / WALK_M_PER_MIN));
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

// Path costs between every pair of stops for one kind of day and service period: a generator yielding after
// every SOURCES_PER_STEP stops. The result holds its own snapshot of the network arrays, so it stays valid
// (for the stops and routes it knew) after later edits.
export function* pathJob(net, kind, period) {
  const { S, nR, R0, rStop, rT, SR0, SR, w0, W, dirRefs } = net;
  const board = new Float32Array(nR);
  for (let r = 0; r < nR; r++) {
    const h = periodHeadway(net, dirRefs[r][0], kind, period);
    board[r] = h === Infinity ? Infinity : WEIGHT.wait * (h / 2) + WEIGHT.transfer;
  }
  const D = new Uint16Array(S * S).fill(NO_PATH);
  const cur = new Float32Array(S);
  const prev = new Float32Array(S);
  const mark = new Uint8Array(S);
  const next = new Uint8Array(S);
  const qpos = new Int32Array(nR).fill(-1);
  const qlist = new Int32Array(nR);
  const wq = new Int32Array(S); // a ring: each stop is in it at most once
  const queued = new Uint8Array(S);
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
        const c = cur[s] + W[2 * j + 1];
        if (c < cur[w]) {
          cur[w] = c;
          mk[w] = 1;
          if (!queued[w]) { queued[w] = 1; wq[(h + n) % S] = w; n++; }
        }
      }
    }
  };
  for (let a = 0; a < S; a++) {
    cur.fill(Infinity);
    mark.fill(0);
    cur[a] = 0;
    mark[a] = 1;
    wq[0] = a;
    walk(mark, 1);
    for (let k = 0; k < ROUNDS; k++) {
      prev.set(cur);
      let nq = 0;
      for (let s = 0; s < S; s++) {
        if (!mark[s]) continue;
        for (let j = SR0[s]; j < SR0[s + 1]; j += 2) {
          const r = SR[j];
          const p = SR[j + 1];
          if (board[r] === Infinity) continue;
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
            const o = prev[s] + board[r] - rT[p];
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
    const row = a * S;
    for (let b = 0; b < S; b++) if (cur[b] !== Infinity) D[row + b] = Math.min(NO_PATH - 1, Math.round(cur[b] * 10));
    if (a % SOURCES_PER_STEP === SOURCES_PER_STEP - 1) yield;
  }
  return { kind, period, version: net.version, S, nR, board, D, R0, rStop, rT, SR0, SR, w0, W };
}
export const pathJobSteps = (net) => Math.ceil(net.S / SOURCES_PER_STEP) + 1;

// All at once (tests, tools).
export function computePaths(net, kind, period) {
  const g = pathJob(net, kind, period);
  let r;
  do r = g.next(); while (!r.done);
  return r.value;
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
      if (board[r] === Infinity || net.services[v].retired) continue;
      for (let q = R0[r] + p + 1; q < R0[r + 1]; q++) {
        const tq = to(rStop[q]);
        if (tq >= cu) continue;
        const c = board[r] + rT[q] - rT[R0[r] + p] + tq;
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
export class Trains {
  constructor(net, k) {
    this.net = net;
    this.k = k; // people per agent
    this.list = [];
    this.next = []; // next departure from the terminal, per service direction
    this.queues = new Map(); // route node -> riders waiting there for that service direction
    this.boardings = new Float64Array(net.lines.length); // people, today
    this.leftBehind = new Float64Array(net.lines.length); // people left on the platform at least once, today
  }

  // Vehicles already on the line when the game starts (or a line opens): dispatch from a full trip ago.
  start(minute, services = this.net.services.map((_, v) => v)) {
    for (const vi of services) {
      this.net.services[vi].dirs.forEach((d, di) => {
        this.next.push({ v: vi, d: di, t: minute - d.arrive[d.stops.length - 1] });
      });
    }
    const n = this.net.lines.length;
    if (this.boardings.length < n) {
      const grow = (a) => { const b = new Float64Array(n); b.set(a); return b; };
      this.boardings = grow(this.boardings);
      this.leftBehind = grow(this.leftBehind);
    }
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
    for (const n of this.next) {
      while (n.t <= minute) {
        const h = headway(net, n.v, kindOf(n.t), Math.floor(n.t / 60) % 24);
        if (h === Infinity) { n.t = (Math.floor(n.t / 60) + 1) * 60; continue; }
        // Room in agents: capacity / K, rounded up or down in proportion so small vehicles average right.
        const cap = net.lines[net.services[n.v].line].cap / this.k;
        const room = Math.max(1, Math.floor(cap + ((n.t * 7.31) % 1)));
        this.list.push({ v: n.v, d: n.d, t0: n.t, k: 0, riders: [], room });
        n.t += h;
      }
    }
    const still = [];
    for (const tr of this.list) {
      const dir = net.services[tr.v].dirs[tr.d];
      while (tr.k < dir.stops.length && tr.t0 + dir.arrive[tr.k] <= minute) {
        this.atStop(tr, dir, tr.t0 + dir.arrive[tr.k], onAlight);
        tr.k++;
      }
      if (tr.k < dir.stops.length) still.push(tr);
    }
    this.list = still;
  }

  atStop(tr, dir, time, onAlight) {
    const k = tr.k;
    if (tr.riders.length) {
      const stay = [];
      for (const r of tr.riders) {
        if (r.legs[r.leg].to === k || k === dir.stops.length - 1) onAlight(r, time);
        else stay.push(r);
      }
      tr.riders = stay;
    }
    if (k === dir.stops.length - 1) return;
    const q = this.queues.get(dir.node0 + k);
    if (!q || !q.length) return;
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
      }
    }
    this.boardings[line] += boarded * this.k;
    this.leftBehind[line] += left * this.k;
    this.queues.set(dir.node0 + k, waiting);
  }

  // How far along its service's path (metres) a train is at game time t. Trains run a fixed profile from their
  // departure, so this is a pure function of time (nothing about the drawing is stepped).
  metresAt(tr, t) {
    const dir = this.net.services[tr.v].dirs[tr.d];
    const rel = t - tr.t0;
    const last = dir.stops.length - 1;
    let k = Math.max(1, tr.k);
    while (k <= last && dir.arrive[k] <= rel) k++;
    if (k > last) return dir.pos[last];
    const p = k - 1;
    let m = dir.pos[p];
    if (rel > dir.depart[p]) {
      const f = Math.min(1, (rel - dir.depart[p]) / (dir.arrive[k] - dir.depart[p]));
      m += (dir.pos[k] - dir.pos[p]) * f;
    }
    return m;
  }

  positionAt(tr, t) {
    return pointAt(this.net.services[tr.v], this.metresAt(tr, t));
  }
}
