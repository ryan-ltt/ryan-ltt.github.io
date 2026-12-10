// Transit (SPEC §5.3, §5.4): the stop graph, frequency-based shortest paths, and the trains that actually run.
//
// Graph: one platform node per stop, and one node per stop of each service direction. Boarding costs the
// expected wait (half the headway) plus a transfer penalty, riding costs the run time, alighting is free, and
// stops within a short walk are linked. Costs are generalized minutes (walk and wait count double). Paths
// between every pair of stops are recomputed whenever the hour's frequencies change.
//
// Trains leave each terminal on the headway implied by the line's real trips per hour, stop at every stop,
// let riders off, and take on whoever is waiting until they are full. Run times are a cruise speed and a dwell
// per mode: knobs, not timetables.

import { dateOf } from './calendar.js';

export const MODE = {
  subway: { cruiseKmh: 40, dwellMin: 0.5, accessM: 1200, label: 'train' },
  lrt: { cruiseKmh: 28, dwellMin: 0.4, accessM: 1000, label: 'train' },
  streetcar: { cruiseKmh: 16, dwellMin: 0.35, accessM: 600, label: 'streetcar' },
  regional: { cruiseKmh: 70, dwellMin: 1, accessM: 1500, label: 'train' },
};
export const WALK_M_PER_MIN = 80;
export const DETOUR = 1.3; // street distance per straight-line metre
export const WEIGHT = { walk: 2, wait: 2, transfer: 5 };
const TRANSFER_WALK_M = 300;
const NEAREST_ACCESS = 8; // stops considered at each end of a trip
const GRID_M = 500;

export const kindOf = (minute) => {
  const dow = dateOf(minute).dow;
  return dow === 0 ? 'sunday' : dow === 6 ? 'saturday' : 'weekday';
};

export function buildNetwork(rail, kx, ky) {
  const info = new Map([...rail.stations, ...rail.stops].map((s) => [s.id, s]));
  const stops = [];
  const index = new Map();
  const stopOf = (id, accessM) => {
    if (!index.has(id)) {
      const s = info.get(id);
      index.set(id, stops.length);
      stops.push({ id, name: s.name, lon: s.lon, lat: s.lat, x: s.lon * kx, y: s.lat * ky,
        outside: s.outside ?? s.inCity === false, accessM: 0, lines: [] });
    }
    const s = stops[index.get(id)];
    s.accessM = Math.max(s.accessM, accessM);
    return index.get(id);
  };

  const lines = rail.lines.map((l) => ({
    id: l.id, name: l.name, mode: l.mode, colour: l.colour, cap: l.vehicle.capacity,
    tph: l.tripsPerHour ?? { weekday: l.weekdayTripsPerHour, saturday: l.weekdayTripsPerHour, sunday: l.weekdayTripsPerHour },
    services: [],
  }));
  const services = [];
  rail.lines.forEach((l, li) => {
    const m = MODE[l.mode];
    for (const sv of l.services) {
      if (sv.stops.length < 2) continue;
      const path = new Float64Array(sv.path.flat());
      const cum = new Float64Array(sv.path.length);
      for (let i = 1; i < sv.path.length; i++) {
        cum[i] = cum[i - 1] + Math.hypot((path[2 * i] - path[2 * i - 2]) * kx, (path[2 * i + 1] - path[2 * i - 1]) * ky);
      }
      const st = sv.stops.map(([id]) => stopOf(id, m.accessM));
      const at = sv.stops.map(([, d]) => d);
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
        dirs.push({ stops: s, pos, arrive, depart, node0: 0 });
      }
      services.push({ line: li, path, cum, loop: sv.loop, dirs, share: 1 });
      lines[li].services.push(services.length - 1);
      for (const s of st) if (!stops[s].lines.includes(li)) stops[s].lines.push(li);
    }
  });
  for (const l of lines) for (const v of l.services) services[v].share = 1 / l.services.length;

  // Nodes: platforms first, then each stop of each service direction.
  const S = stops.length;
  let N = S;
  const nodeSvc = [];
  const nodeDir = [];
  const nodePos = [];
  services.forEach((v, vi) => v.dirs.forEach((d, di) => {
    d.node0 = N;
    for (let k = 0; k < d.stops.length; k++) { nodeSvc.push(vi); nodeDir.push(di); nodePos.push(k); }
    N += d.stops.length;
  }));

  // Edges, as a CSR over nodes. Kinds: 0 board, 1 ride, 2 alight, 3 walk between stops.
  const edges = [];
  services.forEach((v, vi) => v.dirs.forEach((d) => {
    for (let k = 0; k < d.stops.length; k++) {
      const node = d.node0 + k;
      if (k < d.stops.length - 1) {
        edges.push([d.stops[k], node, 0, 0, vi]);
        edges.push([node, node + 1, 1, d.arrive[k + 1] - d.arrive[k], vi]);
      }
      if (k > 0) edges.push([node, d.stops[k], 2, 0, vi]);
    }
  }));
  const walkLinks = [];
  for (let a = 0; a < S; a++) {
    for (let b = 0; b < S; b++) {
      if (a === b) continue;
      const m = Math.hypot(stops[a].x - stops[b].x, stops[a].y - stops[b].y);
      if (m < TRANSFER_WALK_M) {
        edges.push([a, b, 3, WEIGHT.walk * (1 + (DETOUR * m) / WALK_M_PER_MIN), -1]);
        walkLinks.push([a, b]);
      }
    }
  }
  const E = edges.length;
  const start = new Int32Array(N + 1);
  for (const e of edges) start[e[0] + 1]++;
  for (let i = 0; i < N; i++) start[i + 1] += start[i];
  const fill = start.slice(0, N);
  const to = new Int32Array(E);
  const kind = new Uint8Array(E);
  const base = new Float32Array(E);
  const svc = new Int32Array(E);
  for (const [a, b, k, c, v] of edges) {
    const e = fill[a]++;
    to[e] = b; kind[e] = k; base[e] = c; svc[e] = v;
  }

  // Stops on a grid, for finding the ones in walking distance of a point.
  const grid = new Map();
  stops.forEach((s, i) => {
    const key = `${Math.floor(s.x / GRID_M)},${Math.floor(s.y / GRID_M)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(i);
  });

  return {
    stops, lines, services, S, N, nodeSvc: Int32Array.from(nodeSvc), nodeDir: Int8Array.from(nodeDir),
    nodePos: Int32Array.from(nodePos), start, to, kind, base, svc, grid, kx, ky,
  };
}

// Minutes between trains of a service at this hour of this kind of day (Infinity if none run).
export function headway(net, v, kind, hour) {
  const s = net.services[v];
  const tph = net.lines[s.line].tph[kind][hour] * s.share;
  return tph > 0 ? 60 / tph : Infinity;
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

// Shortest generalized-cost paths between all stops for one hour. Cached on the hour's frequencies.
export function computePaths(net, kind, hour, previous) {
  const heads = net.services.map((_, v) => headway(net, v, kind, hour));
  const signature = heads.join(',');
  if (previous && previous.signature === signature) return previous;
  const { S, N, start, to, kind: ek, base, svc } = net;
  const E = to.length;
  const cost = new Float32Array(E);
  for (let e = 0; e < E; e++) {
    cost[e] = ek[e] === 0 ? WEIGHT.wait * (heads[svc[e]] / 2) + WEIGHT.transfer : base[e];
  }
  const D = new Float32Array(S * S);
  const pred = new Int32Array(S * N);
  const dist = new Float64Array(N);
  const heap = new Heap(N);
  for (let a = 0; a < S; a++) {
    dist.fill(Infinity);
    const P = pred.subarray(a * N, (a + 1) * N);
    P.fill(-1);
    dist[a] = 0;
    heap.push(a, 0);
    while (heap.size) {
      const u = heap.pop();
      const du = dist[u];
      for (let e = start[u]; e < start[u + 1]; e++) {
        const c = du + cost[e];
        const v = to[e];
        if (c < dist[v]) {
          dist[v] = c;
          P[v] = u;
          heap.push(v, c);
        }
      }
    }
    for (let b = 0; b < S; b++) D[a * S + b] = dist[b];
  }
  return { signature, heads, D, pred };
}

// The legs between two stops: [{ride: true, v, d, from, to}, {walk: true, a, b}], following the path tree.
export function legsBetween(net, paths, a, b) {
  const { N, S, nodeSvc, nodeDir, nodePos } = net;
  const P = paths.pred.subarray(a * N, (a + 1) * N);
  const chain = [];
  for (let u = b; u !== -1 && chain.length < 10000; u = P[u]) {
    chain.push(u);
    if (u === a) break;
  }
  chain.reverse();
  if (chain[0] !== a) return null;
  const legs = [];
  for (let i = 1; i < chain.length; i++) {
    const u = chain[i - 1];
    const w = chain[i];
    if (u < S && w < S) legs.push({ walk: true, a: u, b: w });
    else if (u < S && w >= S) legs.push({ ride: true, v: nodeSvc[w - S], d: nodeDir[w - S], from: nodePos[w - S], to: nodePos[w - S] });
    else if (u >= S && w >= S) legs[legs.length - 1].to = nodePos[w - S];
  }
  return legs;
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

  // Trains already on the line when the game starts: dispatch from a full trip ago.
  start(minute) {
    this.net.services.forEach((v, vi) => v.dirs.forEach((d, di) => {
      this.next.push({ v: vi, d: di, t: minute - d.arrive[d.stops.length - 1] });
    }));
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
        const room = Math.floor(cap + ((n.t * 7.31) % 1));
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

class Heap {
  constructor(n) {
    this.ids = new Int32Array(n * 4);
    this.keys = new Float64Array(n * 4);
    this.size = 0;
  }

  push(id, key) {
    if (this.size >= this.ids.length) {
      const ids = new Int32Array(this.ids.length * 2); ids.set(this.ids); this.ids = ids;
      const keys = new Float64Array(this.keys.length * 2); keys.set(this.keys); this.keys = keys;
    }
    let i = this.size++;
    const { ids, keys } = this;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      ids[i] = ids[p]; keys[i] = keys[p]; i = p;
    }
    ids[i] = id; keys[i] = key;
  }

  pop() {
    const { ids, keys } = this;
    const top = ids[0];
    const n = --this.size;
    const id = ids[n];
    const key = keys[n];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && keys[c + 1] < keys[c]) c++;
      if (keys[c] >= key) break;
      ids[i] = ids[c]; keys[i] = keys[c]; i = c;
    }
    ids[i] = id; keys[i] = key;
    return top;
  }
}
