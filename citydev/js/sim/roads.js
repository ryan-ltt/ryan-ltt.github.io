// Roads (SPEC §5.7): zone-to-zone car times on the congested network, and bike times by comfort.
//
// Cars use the simulated roads only (motorway to unclassified); local streets are connectors, priced as a short
// drive at LOCAL_KMH from each zone's centre to its nearest junctions. Nodes with exactly two neighbours are
// merged away, leaving ≈6.5k junctions, so one search from a zone takes a fraction of a millisecond.
//
// Cars also wait at signals (R.sig, transit.js signalDelays): added to each arc's time in the searches, not to its
// learned running time, so the slowdowns (and buses and streetcars, which wait at signals their own way) are as before.
//
// Congestion is learned per kind of day (weekday, Saturday, Sunday) and period. A skim job for one period: from
// every zone, one shortest-path search on the period's learned times gives that zone's row of car times, and
// loads the car trips made in the same period last time onto the path tree. The loads (per hour, with a peak
// factor and a background of trucks and through traffic) set new times with a volume–delay curve, blended into
// the learned ones: drivers adjust over a few days instead of all at once. Jobs are generators, so the worker
// runs them a few milliseconds a tick.
//
// Bikes: one search per zone over every street but motorways, each metre weighted by how comfortable it is
// (protected lanes and trails best, busy arterials with no lane worst), capped at BIKE_MAX_MIN.
//
// A congestion charge of yours (tollArcs) counts as time in the searches, so drivers passing by may go round its area; the
// table of car times leaves it out, and one beside it (skim.toll) has the dollars each way pays.
//
// Trucks are a background load on every road, or (freightFlows: a setting) make trips of their own.
//
// Bus lanes in force take a traffic lane from cars (laneArcs: the arc's capacity in the volume–delay curve), and a
// transit-only street is driven only to reach it (a penalty in the searches).

import { laneCapShare } from './buslanes.js';
import { CLEARED, lostWay, mayDrive, reach } from './playerstreets.js';

export const PERIODS = [
  { id: 'am', label: 'Morning rush', from: 6, to: 10, peak: 1.3, background: 0.15 },
  { id: 'midday', label: 'Midday', from: 10, to: 15, peak: 1.1, background: 0.15 },
  { id: 'pm', label: 'Evening rush', from: 15, to: 19, peak: 1.3, background: 0.15 },
  { id: 'off', label: 'Evening and night', from: 19, to: 30, peak: 1.8, background: 0.06 },
];
export const periodOf = (hour) => (hour >= 6 && hour < 10 ? 0 : hour >= 10 && hour < 15 ? 1 : hour >= 15 && hour < 19 ? 2 : 3);
export const periodHours = (p) => PERIODS[p].to - PERIODS[p].from;

const SIMULATED = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified'];
const LOCAL_KMH = 25; // driving on local streets to and from the simulated roads
const LOCAL_DETOUR = 1.3;
const ACCESS_NODES = 3;
const BPR_ALPHA = 0.15; // volume–delay curve: t = t0 (1 + α (v/c)^β)
const BPR_BETA = 4;
const MAX_SLOWDOWN = 6;
const LEARN = 0.5; // share of the new times taken each time a period is learned
const INTRAZONAL_MIN = 3;
export const NO_ROUTE = 255;

// Bikes: metres a minute, and how much longer each metre feels by lane and by road.
const BIKE_M_PER_MIN = 250;
export const BIKE_LANE_FEEL = { trail: 0.9, protected: 1.0, painted: 1.2, shared: 1.4 };
const BIKE_WALKED_FEEL = 3.5; // a pedestrian street: bikes walked through
export const BIKE_ROAD_FEEL = { primary: 2.4, secondary: 2.0, tertiary: 1.6, unclassified: 1.4, residential: 1.15,
  living_street: 1.1, trail: 0.9 };
// Riding among slower cars (M7 stage 4): how a metre of edge k feels, with your lower limit or calming there. Each
// 10 km/h off the city's limit takes a quarter off what the traffic adds, calming itself a third.
const CALM_FEEL = 1.05;
export function calmFeel(E, k, feel) {
  if (!E.kmh0?.[k] || feel <= CALM_FEEL) return feel;
  const cut = 0.025 * Math.max(0, E.kmh0[k] - E.kmh[k]) + (E.calm[k] ? 0.33 : 0);
  return CALM_FEEL + (feel - CALM_FEEL) * (1 - Math.min(0.9, cut));
}
const BIKE_MAX_MIN = 60; // perceived minutes; beyond this a bike is not an option

export function buildRoads(streets, city, gateways) {
  const { kx, ky } = city;
  const E = streets.edges;
  const N = streets.nodes.length / 2;
  const nx = new Float64Array(N);
  const ny = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    nx[i] = (streets.nodes[2 * i] / 1e5) * kx;
    ny[i] = (streets.nodes[2 * i + 1] / 1e5) * ky;
  }
  const cls = (k) => streets.classes[E.cls[k]];
  const sim = new Uint8Array(E.a.length);
  // (streets.skip: streets outside the city, in a graph with yours: playerstreets.js)
  for (let k = 0; k < E.a.length; k++) sim[k] = !streets.skip?.[k] && SIMULATED.includes(cls(k)) ? 1 : 0;
  // A collector or arterial of yours carries traffic only where it reaches the city's simulated roads: on its own
  // (joined only to local streets) it would be an island, and the zones nearest it would reach no road at all.
  const P0 = streets.playerFrom ?? E.a.length;
  if (P0 < E.a.length) {
    const up = Int32Array.from({ length: N }, (_, i) => i);
    const root = (x) => { while (up[x] !== x) x = up[x] = up[up[x]]; return x; };
    for (let k = 0; k < E.a.length; k++) if (sim[k]) up[root(E.a[k])] = root(E.b[k]);
    const city = new Uint8Array(N);
    for (let k = 0; k < P0; k++) if (sim[k]) city[root(E.a[k])] = 1;
    for (let k = P0; k < E.a.length; k++) if (sim[k] && !city[root(E.a[k])]) sim[k] = 0;
  }

  // Roads cut off from the rest by a street removed carry no simulated traffic (local traffic only).
  if (streets.removed) {
    const W = streets.removed;
    const g = { nodes: streets.nodes, edges: E };
    const was = reach(g, (k) => !streets.skip?.[k] && SIMULATED.includes(streets.classes[W.cls[k]]), W.oneway);
    const now = reach(g, (k) => sim[k] === 1);
    for (let k = 0; k < E.a.length; k++) if (sim[k] && lostWay(E, k, was, now)) sim[k] = 0;
  }

  // Directed arcs of the simulated roads.
  const outs = Array.from({ length: N }, () => []);
  const ins = Array.from({ length: N }, () => []);
  for (let k = 0; k < E.a.length; k++) {
    if (!sim[k]) continue;
    if (mayDrive(E.oneway[k], 1)) {
      outs[E.a[k]].push([E.b[k], k]);
      ins[E.b[k]].push([E.a[k], k]);
    }
    if (mayDrive(E.oneway[k], 0)) {
      outs[E.b[k]].push([E.a[k], k]);
      ins[E.a[k]].push([E.b[k], k]);
    }
  }
  // A node can be merged away if the road just passes through it.
  const through = new Uint8Array(N);
  for (let v = 0; v < N; v++) {
    const nb = new Set([...outs[v].map((o) => o[0]), ...ins[v].map((o) => o[0])]);
    if (nb.size !== 2) continue;
    const o = outs[v];
    const i = ins[v];
    if ((o.length === 1 && i.length === 1 && o[0][0] !== i[0][0]) || (o.length === 2 && i.length === 2)) through[v] = 1;
  }
  // Junctions, renumbered.
  const junction = new Int32Array(N).fill(-1);
  const jx = [];
  const jy = [];
  for (let v = 0; v < N; v++) {
    if ((outs[v].length || ins[v].length) && !through[v]) {
      junction[v] = jx.length;
      jx.push(nx[v]);
      jy.push(ny[v]);
    }
  }
  // Merged arcs between junctions: their original edges, free-flow minutes, bottleneck capacity.
  const arcFrom = [];
  const arcTo = [];
  const arcEdges = [];
  const arcT0 = [];
  const arcTb = []; // free-flow minutes at the city's own limits: what a jam adds goes by these (a lower limit slows the free road, not the jam)
  const arcCap = [];
  const arcNode0 = []; // the street node each arc leaves from
  const arcFwd = []; // each of its edges driven along a->b (1) or against (0)
  for (let u = 0; u < N; u++) {
    if (junction[u] < 0) continue;
    for (const [first, k0] of outs[u]) {
      const edges = [k0];
      const fwd = [E.a[k0] === u ? 1 : 0];
      let prev = u;
      let cur = first;
      let guard = 0;
      while (junction[cur] < 0 && guard++ < 5000) {
        const next = outs[cur].find((o) => o[0] !== prev) || outs[cur][0];
        if (!next) break;
        edges.push(next[1]);
        fwd.push(E.a[next[1]] === cur ? 1 : 0);
        prev = cur;
        cur = next[0];
      }
      if (junction[cur] < 0) continue;
      let t0 = 0;
      let tb = 0;
      let cap = Infinity;
      for (const k of edges) {
        tb += (E.len[k] / 1000 / Math.max(5, E.kmh0?.[k] || E.kmh[k])) * 60;
        t0 += (E.len[k] / 1000 / Math.max(5, E.kmh[k])) * 60;
        cap = Math.min(cap, E.cap[k] || 600);
      }
      arcFrom.push(junction[u]);
      arcNode0.push(u);
      arcTo.push(junction[cur]);
      arcEdges.push(edges);
      arcFwd.push(Uint8Array.from(fwd));
      arcT0.push(t0);
      arcTb.push(tb);
      arcCap.push(cap);
    }
  }
  const J = jx.length;
  const A = arcFrom.length;
  const start = new Int32Array(J + 1);
  for (const a of arcFrom) start[a + 1]++;
  for (let i = 0; i < J; i++) start[i + 1] += start[i];
  const fill = start.slice(0, J);
  const order = new Int32Array(A); // CSR slot -> arc
  for (let a = 0; a < A; a++) order[fill[arcFrom[a]]++] = a;
  const to = Int32Array.from(order, (a) => arcTo[a]);

  // Each zone (then each gateway) reaches the simulated roads at its nearest junctions.
  const grid = new Map();
  const G = 1000;
  for (let j = 0; j < J; j++) {
    const key = `${Math.floor(jx[j] / G)},${Math.floor(jy[j] / G)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(j);
  }
  const points = [];
  for (let z = 0; z < city.nz; z++) points.push([city.zx[z], city.zy[z]]);
  for (const g of gateways) points.push([g.lon * kx, g.lat * ky]);
  const Z = points.length;
  const accNode = new Int32Array(Z * ACCESS_NODES).fill(-1);
  const accMin = new Float32Array(Z * ACCESS_NODES).fill(Infinity);
  points.forEach(([x, y], z) => {
    const near = [];
    for (let r = 1; near.length < ACCESS_NODES && r < 8; r++) {
      near.length = 0;
      const gx = Math.floor(x / G);
      const gy = Math.floor(y / G);
      for (let i = gx - r; i <= gx + r; i++) {
        for (let j = gy - r; j <= gy + r; j++) {
          for (const n of grid.get(`${i},${j}`) || []) near.push([Math.hypot(jx[n] - x, jy[n] - y), n]);
        }
      }
    }
    near.sort((a, b) => a[0] - b[0]);
    near.slice(0, ACCESS_NODES).forEach(([m, n], i) => {
      accNode[z * ACCESS_NODES + i] = n;
      accMin[z * ACCESS_NODES + i] = (LOCAL_DETOUR * m) / ((LOCAL_KMH * 1000) / 60);
    });
  });

  // Which simulated arcs cover each original edge (for the traffic overlay).
  const edgeArcs = new Map();
  arcEdges.forEach((edges, a) => edges.forEach((k) => {
    if (!edgeArcs.has(k)) edgeArcs.set(k, []);
    edgeArcs.get(k).push(a);
  }));

  return {
    J, A, Z, nz: city.nz, start, to, order, arcFrom: Int32Array.from(arcFrom), arcEdges, arcFwd, arcNode0: Int32Array.from(arcNode0), E, names: streets.names, origin: streets.origin ?? null, kx, ky, nodes: streets.nodes,
    t0: Float32Array.from(arcT0), tb: Float32Array.from(arcTb), cap: Float32Array.from(arcCap), cap0: Float32Array.from(arcCap), accNode, accMin, edgeArcs,
    jx: Float64Array.from(jx), jy: Float64Array.from(jy), arcTo: Int32Array.from(arcTo),
    simEdges: Int32Array.from([...edgeArcs.keys()]).sort(), points, // (zones' centres, then gateways', metres)
    ...skimScratch({ J, A, Z }),
  };
}

// A period's driving on the roads as drivers know them (a skim's volume over the times it used): vehicle-km,
// vehicle-hours, the same at free flow, and the vehicle-hours lost to delay by street name. For Statistics.
function arcInfo(R) {
  if (R.arcKm) return;
  R.arcKm = Float32Array.from(R.arcEdges, (edges) => edges.reduce((t, k) => t + R.E.len[k], 0) / 1000);
  R.arcName = Int32Array.from(R.arcEdges, (edges) => R.E.name[edges[0]] ?? -1);
}

// A stretch of road one way, as "ways": each edge (the city's edge, for a piece of one split by a street of yours)
// × 2, + 1 if driven from its b end. Stretches are named by these, so they outlast the roads being built again.
function wayInfo(R) {
  if (R.wayArcs) return;
  arcInfo(R);
  const { E } = R;
  R.wayArcs = new Map(); // way -> [[arc, share of the arc's length]]
  R.arcWays = R.arcEdges.map((edges, a) => {
    let cur = R.arcNode0[a];
    return edges.map((k) => {
      const back = E.a[k] !== cur;
      cur = back ? E.a[k] : E.b[k];
      const o = R.origin?.[k] >= 0 ? R.origin[k] : k;
      const w = o * 2 + (back ? 1 : 0);
      if (!R.wayArcs.has(w)) R.wayArcs.set(w, []);
      R.wayArcs.get(w).push([a, E.len[k] / 1000 / (R.arcKm[a] || 1)]);
      return w;
    });
  });
  R.outArcs = Array.from({ length: R.J }, () => []);
  R.inArcs = Array.from({ length: R.J }, () => []);
  R.jNode = new Int32Array(R.J).fill(-1);
  for (let a = 0; a < R.A; a++) {
    R.outArcs[R.arcFrom[a]].push(a);
    R.inArcs[R.arcTo[a]].push(a);
    R.jNode[R.arcFrom[a]] = R.arcNode0[a];
  }
}

// A stretch's drive, minutes, on the roads as drivers know them (ratio: learned over free-flow, by arc; with the
// signals' waits): [now, at free flow]. Ways the roads no longer drive count nothing.
export function stretchMinutes(R, ratio, ways) {
  wayInfo(R);
  let now = 0;
  let free = 0;
  for (const w of ways) {
    for (const [a, f] of R.wayArcs.get(w) ?? []) {
      now += f * (R.t0[a] * ratio[a] + (R.sig?.[a] ?? 0));
      free += f * R.t0[a];
    }
  }
  return [now, free];
}

// The period's worst stretches (traffic relief offers, M7 stage 1 part 2): from the arc losing the most
// vehicle-hours on each road, on along the same road the same way while it stays slow (×1.2), up to 5 km.
// [{name, dir, from, to, ways, km, mins, free, lost (vehicle-hours a period), at: [lon, lat] of its middle}].
export function worstStretches(R, ratio, volume, n = 6) {
  wayInfo(R);
  const { E } = R;
  const lost = new Float64Array(R.A);
  for (let a = 0; a < R.A; a++) lost[a] = (volume[a] * R.t0[a] * (ratio[a] - 1)) / 60;
  const seeds = [...lost.keys()].filter((a) => lost[a] > 0 && ratio[a] >= 1.3 && R.arcName[a] >= 0 && R.names?.[R.arcName[a]]).sort((x, y) => lost[y] - lost[x]);
  const used = new Set();
  const out = [];
  const dirOf = (a) => [R.jx[R.arcTo[a]] - R.jx[R.arcFrom[a]], R.jy[R.arcTo[a]] - R.jy[R.arcFrom[a]]];
  const next = (a, list, end) => { // the arc on from a (or before it) along the same road, the straightest
    const [ux, uy] = dirOf(a);
    let best = -1;
    let bd = 0.3;
    for (const b of list) {
      if (b === a || R.arcName[b] !== R.arcName[a] || ratio[b] < 1.2 || (end ? R.arcTo[b] === R.arcFrom[a] : R.arcFrom[b] === R.arcTo[a])) continue;
      const [vx, vy] = dirOf(b);
      const d = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1);
      if (d > bd) { bd = d; best = b; }
    }
    return best;
  };
  for (const a0 of seeds) {
    if (out.length >= n) break;
    const name = R.names[R.arcName[a0]];
    const [ux, uy] = dirOf(a0);
    const dir = ['eastbound', 'northbound', 'westbound', 'southbound'][Math.round(Math.atan2(uy, ux) / (Math.PI / 2) + 4) % 4];
    if (used.has(`${name}|${dir}`)) continue;
    const arcs = [a0];
    let km = R.arcKm[a0];
    for (let a = a0, b; km < 5 && (b = next(a, R.outArcs[R.arcTo[a]], false)) >= 0 && !arcs.includes(b); a = b) { arcs.push(b); km += R.arcKm[b]; }
    for (let a = a0, b; km < 5 && (b = next(a, R.inArcs[R.arcFrom[a]], true)) >= 0 && !arcs.includes(b); a = b) { arcs.unshift(b); km += R.arcKm[b]; }
    if (km < 0.8) continue;
    used.add(`${name}|${dir}`);
    // Its ends by the streets that cross there (the biggest other road at the junction; on a highway, whose
    // junctions are ramps, the nearest street within 800 m).
    const cross = (node) => {
      if (!R.nodeEdges) {
        R.nodeEdges = new Map();
        for (let k = 0; k < E.a.length; k++) for (const v of [E.a[k], E.b[k]]) { if (!R.nodeEdges.has(v)) R.nodeEdges.set(v, []); R.nodeEdges.get(v).push(k); }
      }
      const ok = (k) => E.name[k] !== R.arcName[a0] && E.cls[k] > 0 && E.cls[k] < 8 && R.names[E.name[k]] && !/Ramp|Collector|Express|^Highway/.test(R.names[E.name[k]]);
      const ks = (R.nodeEdges.get(node) ?? []).filter(ok).sort((x, y) => E.cls[x] - E.cls[y]);
      if (ks.length) return R.names[E.name[ks[0]]];
      const x0 = R.nodes[2 * node];
      const y0 = R.nodes[2 * node + 1];
      let best = null;
      let bd = (800 / R.ky) * 1e5;
      for (let k = 0; k < E.a.length; k++) {
        if (E.cls[k] > 4 || !ok(k)) continue;
        const d = Math.hypot(((R.nodes[2 * E.a[k]] - x0) * R.kx) / R.ky, R.nodes[2 * E.a[k] + 1] - y0);
        if (d < bd) { bd = d; best = k; }
      }
      return best === null ? null : R.names[E.name[best]];
    };
    const endNode = R.jNode[R.arcTo[arcs.at(-1)]];
    const ways = arcs.flatMap((a) => R.arcWays[a]);
    const [mins, free] = stretchMinutes(R, ratio, ways);
    const mid = arcs[Math.floor(arcs.length / 2)];
    out.push({ name, dir, from: cross(R.arcNode0[arcs[0]]), to: endNode >= 0 ? cross(endNode) : null, ways, km: Math.round(km * 10) / 10,
      mins: Math.round(mins * 10) / 10, free: Math.round(free * 10) / 10, lost: Math.round(arcs.reduce((t, a) => t + lost[a], 0)),
      at: [R.jx[R.arcFrom[mid]] / R.kx, R.jy[R.arcFrom[mid]] / R.ky].map((x) => +x.toFixed(5)) });
  }
  return out;
}

export function roadFigures(R, ratio, volume) {
  arcInfo(R);
  let vkm = 0;
  let vh = 0;
  let vh0 = 0;
  const lost = new Map(); // name -> [vehicle-hours lost, worst slowdown]
  for (let a = 0; a < R.A; a++) {
    const v = volume[a];
    if (!v) continue;
    const h0 = (v * R.t0[a]) / 60;
    const h = h0 * ratio[a] + (v * (R.sig?.[a] ?? 0)) / 60; // (time at red lights counts as lost)
    vkm += v * R.arcKm[a];
    vh += h;
    vh0 += h0;
    const n = R.arcName[a];
    if (n < 0 || !R.names?.[n] || h - h0 < 1e-6) continue;
    const x = lost.get(n) ?? [0, 1];
    x[0] += h - h0;
    x[1] = Math.max(x[1], ratio[a]);
    lost.set(n, x);
  }
  return { vkm, vh, vh0, lost };
}

// Car trips made in a period, zone (or gateway) pair -> vehicles.
export class Flows {
  constructor(Z) {
    this.Z = Z;
    this.byOrigin = new Map();
  }

  add(o, d, vehicles) {
    if (o < 0 || d < 0) return;
    let m = this.byOrigin.get(o);
    if (!m) this.byOrigin.set(o, (m = new Map()));
    m.set(d, (m.get(d) || 0) + vehicles);
  }
}

// Flows as plain arrays, to save or send to another worker, and back: {od: [from, to, …], cars}.
export function packFlows(F) {
  let n = 0;
  for (const m of F.byOrigin.values()) n += m.size;
  const od = new Uint16Array(2 * n);
  const cars = new Float64Array(n);
  let i = 0;
  for (const [o, m] of F.byOrigin) for (const [d, x] of m) { od[2 * i] = o; od[2 * i + 1] = d; cars[i++] = x; }
  return { od, cars };
}
export function unpackFlows(Z, p) {
  const F = new Flows(Z);
  for (let i = 0; i < p.cars.length; i++) F.add(p.od[2 * i], p.od[2 * i + 1], p.cars[i]);
  return F;
}

// Learned times as a warm start (data/toronto/traffic.json, made by pipeline/warm_traffic.mjs): per period key,
// slowdown over free flow per arc, Uint8 0..255 = 1×..6×, base64.
export const encodeSlowdown = (R, times) => Buffer.from(Uint8Array.from(times, (t, a) => Math.round(((t / R.t0[a] - 1) / (MAX_SLOWDOWN - 1)) * 255))).toString('base64');
export function decodeSlowdown(R, b64) {
  const bin = atob(b64);
  const out = new Float32Array(R.A);
  for (let a = 0; a < R.A; a++) out[a] = R.t0[a] * (1 + ((MAX_SLOWDOWN - 1) * bin.charCodeAt(a)) / 255);
  return out;
}
// Times learned on one road graph carried to another (a street of yours opened, M7): each street edge's slowdown,
// by the direction it is driven, from the old graph (a piece of a city street split by a junction of yours, the
// whole street's); a new arc takes its edges' mean (free flow on new streets). What is carried is the delay over the free
// time at the city's own limit (tb): a limit of yours slows the free road, not the jam.
export function remapTimes(old, times, R) {
  const slow = new Map();
  for (let a = 0; a < old.A; a++) {
    let node = old.arcNode0[a];
    const r = (times[a] - old.t0[a]) / old.tb[a];
    for (const k of old.arcEdges[a]) {
      const fwd = old.E.a[k] === node;
      slow.set(2 * k + (fwd ? 0 : 1), r);
      node = fwd ? old.E.b[k] : old.E.a[k];
    }
  }
  const out = new Float32Array(R.A);
  for (let a = 0; a < R.A; a++) {
    let node = R.arcNode0[a];
    let sum = 0;
    let n = 0;
    for (const k of R.arcEdges[a]) {
      const fwd = R.E.a[k] === node;
      const o = R.origin?.[k] ?? k;
      const r = slow.get(2 * k + (fwd ? 0 : 1)) ?? (o >= 0 && o !== k ? slow.get(2 * o + (fwd ? 0 : 1)) : undefined);
      if (r !== undefined) { sum += r; n++; }
      node = fwd ? R.E.b[k] : R.E.a[k];
    }
    out[a] = R.t0[a] + (n ? (sum / n) * R.tb[a] : 0);
  }
  return out;
}

// A fingerprint of the car network, so a warm start built for another street graph is ignored.
export const roadsKey = (R) => `${R.J}:${R.A}:${Math.round(R.t0.reduce((x, y) => x + y, 0))}`;

// Bus lanes and transit-only streets for cars in one kind of day and road period (st: buslanes.js laneState): per
// arc, the share of its capacity left (cap; its narrowest block) and minutes added to searches (block: a transit-only
// street, driven only to reach it), or null when no lane is in force then.
const TRANSIT_ONLY_MIN = 20;

// ---------------------------------------------------------------- your congestion charge (M7 stage 6)
// Areas ('pricing' message): [{id, type: 'charge' | 'levy', ring: [[lon, lat], …], price, hours}]. A charge's hours are
// road periods, by the kind of day.
export const CHARGE_HOURS = {
  peaks: { label: 'Weekday rush hours', note: '6–10am and 3–7pm', on: (kind, p) => kind === 'weekday' && (p === 0 || p === 2) },
  days: { label: 'Weekdays', note: '6am–7pm', on: (kind, p) => kind === 'weekday' && p < 3 },
  daily: { label: 'Every day', note: '6am–7pm', on: (kind, p) => p < 3 },
};
// How much a dollar of a charge or levy counts with drivers, beside one of a fare or of parking: employers pay part, and those
// who drive downtown value their time most. The charge's is set so it does about what London's and New York's did, the levy's to
// an elasticity of about -0.3 (SPEC §12.5).
export const CHARGE_WEIGHT = 0.08;
export const LEVY_WEIGHT = 0.15;
const ROUTE_WEIGHT = 0.03; // …and against the way round it: less, as every driver between two places takes the same way here
const TOLL_VOT = 22 / 60 / ROUTE_WEIGHT; // dollars a minute

export function inRing([x, y], ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

// The arcs that drive into an area (1), and the zones and gateways in it (1).
export function enterArcs(R, ring) {
  const N = R.nodes.length / 2;
  const node = new Uint8Array(N);
  for (let v = 0; v < N; v++) if (inRing([R.nodes[2 * v] / 1e5, R.nodes[2 * v + 1] / 1e5], ring)) node[v] = 1;
  const enter = new Uint8Array(R.A);
  for (let a = 0; a < R.A; a++) {
    let v = R.arcNode0[a];
    for (const k of R.arcEdges[a]) {
      const next = R.E.a[k] === v ? R.E.b[k] : R.E.a[k];
      if (!node[v] && node[next]) { enter[a] = 1; break; }
      v = next;
    }
  }
  return { enter, zone: Uint8Array.from(R.points, ([x, y]) => (inRing([x / R.kx, y / R.ky], ring) ? 1 : 0)) };
}

// The charges in force in a kind of day and road period: {price: dollars by arc, areas: [{price, zone}]}, or null.
export function tollArcs(R, areas, kind, period) {
  const on = areas.filter((a) => a.type === 'charge' && a.price > 0 && CHARGE_HOURS[a.hours]?.on(kind, period));
  if (!on.length) return null;
  const price = new Float32Array(R.A);
  const list = on.map((a) => {
    const { enter, zone } = enterArcs(R, a.ring);
    for (let k = 0; k < R.A; k++) if (enter[k]) price[k] = Math.max(price[k], a.price);
    return { price: a.price, zone };
  });
  return { price, areas: list };
}

// ---------------------------------------------------------------- trucks with trips of their own (a setting)
// A weekday's truck trips: from factories, warehouses and the city's edges to where goods go (shops and factories most),
// nearer places more. Each counts as two cars on the road. They drive about 6% of the kilometres.
export const FREIGHT = { trips: 160e3, cars: 2, pairs: 12000, gates: 0.3, decayKm: 9, share: [0.27, 0.42, 0.19, 0.12], weekend: 0.35, background: 0.35 };
export function freightFlows(R, zones, gateways) {
  const nz = R.nz;
  const J = zones.jobs;
  const from = Float64Array.from({ length: nz }, (_, z) => J.manufacturing[z] + 0.15 * J.retail[z]);
  const goods = Float64Array.from({ length: nz }, (_, z) => J.manufacturing[z] + J.retail[z] + 0.3 * J.service[z] + 0.05 * (J.office[z] + J.institutional[z]));
  const cum = (w) => { let t = 0; return Float64Array.from(w, (x) => (t += x)); };
  const at = (c, u) => { let lo = 0; let hi = c.length - 1; const x = u * c[hi]; while (lo < hi) { const m = (lo + hi) >> 1; if (c[m] > x) hi = m; else lo = m + 1; } return lo; };
  let s = 12345;
  const rng = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const cFrom = cum(from);
  const cGoods = cum(goods);
  const cGate = cum(gateways.map((g) => (g.mode === 'road' ? g.capIn + g.capOut : 0)));
  const flows = new Flows(R.Z);
  for (let n = 0; n < FREIGHT.pairs; n++) {
    const gate = rng() < FREIGHT.gates;
    const o = gate ? nz + at(cGate, rng()) : at(cFrom, rng());
    let d = at(cGoods, rng());
    for (let k = 0; k < 40; k++) {
      const km = Math.hypot(R.points[o][0] - R.points[d][0], R.points[o][1] - R.points[d][1]) / 1000;
      if (d !== o && rng() < Math.exp(-km / FREIGHT.decayKm)) break;
      d = at(cGoods, rng());
    }
    if (rng() < 0.5) flows.add(o, d, 1); else flows.add(d, o, 1); // (full out, empty back)
  }
  return flows;
}
// Trucks each pair of freightFlows stands for, in a kind of day and period.
export const trucksPer = (kind, period) => (FREIGHT.trips / FREIGHT.pairs) * FREIGHT.share[period] * (kind === 'weekday' ? 1 : FREIGHT.weekend);

export function laneArcs(R, st, kind, period, holds = null) {
  if (!st?.n) return null;
  const cap = new Float32Array(R.A).fill(1);
  const block = new Float32Array(R.A);
  let any = false;
  for (let a = 0; a < R.A; a++) {
    const edges = R.arcEdges[a];
    const fwd = R.arcFwd[a];
    for (let i = 0; i < edges.length; i++) {
      const k = edges[i];
      if (k >= st.only.length) continue;
      if (st.only[k]) { block[a] = TRANSIT_ONLY_MIN; any = true; continue; }
      const f = laneCapShare(st, R.E, k, fwd[i] === 1, kind, period) * (1 - (holds?.get(2 * k + (fwd[i] ? 0 : 1)) ?? 0));
      if (f < cap[a]) { cap[a] = f; any = true; }
    }
  }
  return any ? { cap, block } : null;
}

// Vehicles an hour on each arc in a period, for the cars on the map: what its slowdown (ratio) says is on it, by the
// volume–delay curve turned round, and never less than the background.
export function arcFlows(R, ratio, period, lanes = null) {
  return Float32Array.from(R.cap, (cap, a) => (lanes?.block[a] ? 0 : Math.max(PERIODS[period].background * cap,
    cap * (lanes ? lanes.cap[a] : 1) * (Math.max(0, ratio[a] - 1) * R.t0[a] / (R.tb[a] * BPR_ALPHA)) ** (1 / BPR_BETA))));
}

// What skimJob reads of the roads, for running it in another worker (skimworker.js): with its own scratch arrays.
const SKIM_READS = ['J', 'A', 'Z', 'start', 'to', 'order', 'arcFrom', 'accNode', 'accMin', 't0', 'tb', 'cap', 'sig'];
export const skimRoads = (R) => Object.fromEntries(SKIM_READS.map((k) => [k, R[k]]));
export const skimScratch = ({ J, A, Z }) => ({ dist: new Float64Array(J), pred: new Int32Array(J), settled: new Int32Array(J), nodeFlow: new Float64Array(J),
  best: new Int32Array(Z), heap: new Heap(4 * A) });

// One period's skim job: car minutes from every zone to every zone on `times` (Uint8, NO_ROUTE if none), the
// last occurrence's `flows` loaded, and the newly learned times. Yields after each origin. lanes: laneArcs's; tolls:
// tollArcs's; freight: {flows: freightFlows's, per: trucksPer's}, or null for the background load. The result's `trucks` is
// their part of the load (in trucks), and `truckTolls` what they pay in charges.
export function* skimJob(R, times, flows, period, lanes = null, tolls = null, freight = null) {
  const { J, Z, start, to, order, accNode, accMin, dist, pred, settled, nodeFlow, best, heap } = R;
  const skim = new Uint8Array(Z * Z);
  const trucks = freight ? new Float64Array(R.A) : null;
  const truckFlow = freight ? new Float64Array(J) : null;
  let truckTolls = 0;
  const toll = tolls ? new Uint8Array(Z * Z) : null; // dollars
  const paid = tolls ? new Uint8Array(J) : null; // the dearest charge met on the way to each junction…
  const lost = tolls ? new Float32Array(J) : null; // …and the minutes the search counted for them
  const volume = new Float64Array(R.A);
  const w = new Float32Array(order.length);
  for (let e = 0; e < order.length; e++) w[e] = times[order[e]] + (R.sig?.[order[e]] ?? 0) + (lanes ? lanes.block[order[e]] : 0) + (tolls ? tolls.price[order[e]] / TOLL_VOT : 0); // (and the signals' waits)
  for (let o = 0; o < Z; o++) {
    dist.fill(Infinity);
    pred.fill(-1);
    heap.size = 0;
    for (let i = 0; i < ACCESS_NODES; i++) {
      const n = accNode[o * ACCESS_NODES + i];
      if (n >= 0 && accMin[o * ACCESS_NODES + i] < dist[n]) {
        dist[n] = accMin[o * ACCESS_NODES + i];
        heap.push(n, dist[n]);
        if (tolls) { paid[n] = 0; lost[n] = 0; }
      }
    }
    let ns = 0;
    while (heap.size) {
      const u = heap.pop();
      const du = heap.lastKey;
      if (du > dist[u]) continue;
      settled[ns++] = u;
      for (let e = start[u]; e < start[u + 1]; e++) {
        const v = to[e];
        const c = du + w[e];
        if (c < dist[v]) {
          dist[v] = c;
          pred[v] = e;
          if (tolls) {
            const p = tolls.price[order[e]];
            paid[v] = Math.max(paid[u], p);
            lost[v] = lost[u] + p / TOLL_VOT;
          }
          heap.push(v, c);
        }
      }
    }
    for (let d = 0; d < Z; d++) {
      let b = Infinity;
      let bn = -1;
      for (let i = 0; i < ACCESS_NODES; i++) {
        const n = accNode[d * ACCESS_NODES + i];
        if (n < 0) continue;
        const c = dist[n] + accMin[d * ACCESS_NODES + i];
        if (c < b) { b = c; bn = n; }
      }
      best[d] = bn;
      if (tolls && bn >= 0 && b < Infinity) {
        b -= lost[bn];
        let p = o === d ? 0 : paid[bn];
        for (const a of tolls.areas) {
          if (a.zone[d] && a.zone[o]) { p = 0; break; } // (all inside: nothing to pay)
          if (a.zone[d]) p = Math.max(p, a.price);
        }
        toll[o * Z + d] = Math.min(255, p);
      }
      skim[o * Z + d] = o === d ? INTRAZONAL_MIN : b === Infinity ? NO_ROUTE : Math.min(NO_ROUTE - 1, Math.round(b));
    }
    const tm = freight?.flows.byOrigin.get(o);
    if (tm) {
      for (const [d, n] of tm) {
        if (best[d] < 0 || d === o) continue;
        truckFlow[best[d]] += n * freight.per;
        if (toll) truckTolls += toll[o * Z + d] * n * freight.per;
      }
      for (let s = ns - 1; s >= 0; s--) {
        const f = truckFlow[settled[s]];
        if (!f) continue;
        truckFlow[settled[s]] = 0;
        const e = pred[settled[s]];
        if (e < 0) continue;
        trucks[order[e]] += f;
        truckFlow[R.arcFrom[order[e]]] += f;
      }
    }
    // Load last time's trips from this origin on the path tree, from the far end back.
    const m = flows?.byOrigin.get(o);
    if (m) {
      for (const [d, veh] of m) if (best[d] >= 0 && d !== o) nodeFlow[best[d]] += veh;
      for (let s = ns - 1; s >= 0; s--) {
        const v = settled[s];
        const f = nodeFlow[v];
        if (!f) continue;
        nodeFlow[v] = 0;
        const e = pred[v];
        if (e < 0) continue;
        const a = order[e];
        volume[a] += f;
        nodeFlow[R.arcFrom[a]] += f;
      }
    }
    yield;
  }
  // Learn: hourly volume with a peak factor and background traffic, then the volume–delay curve.
  const P = PERIODS[period];
  const hours = periodHours(period);
  const learned = new Float32Array(R.A);
  const ratio = new Float32Array(R.A);
  for (let a = 0; a < R.A; a++) {
    const cap = R.cap[a] * (lanes ? lanes.cap[a] : 1);
    const vph = ((volume[a] + (trucks ? FREIGHT.cars * trucks[a] : 0)) / hours) * P.peak + P.background * (trucks ? FREIGHT.background : 1) * R.cap[a];
    const vc = vph / cap;
    const t = R.t0[a] * Math.min(MAX_SLOWDOWN, 1 + (R.tb[a] / R.t0[a]) * BPR_ALPHA * vc ** BPR_BETA);
    learned[a] = flows ? (1 - LEARN) * times[a] + LEARN * t : times[a]; // nothing driven yet: keep what is known
    ratio[a] = times[a] / R.t0[a];
  }
  if (toll) skim.toll = toll;
  return { skim, learned, ratio, volume, trucks, truckTolls };
}

// Construction sites (SPEC §5.7): each [lon, lat, metres, factor] leaves roads within that distance that share
// of their capacity (the lanes left open). Arcs are measured by their two ends and middle.
export function applyWorks(R, sites, kx, ky) {
  R.cap.set(R.cap0);
  if (!sites.length) return;
  const G = 500;
  const grid = new Map();
  for (const [lon, lat, r, f] of sites) {
    const x = lon * kx;
    const y = lat * ky;
    const key = `${Math.floor(x / G)},${Math.floor(y / G)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push([x, y, r, f]);
  }
  const near = (x, y) => {
    let f = 1;
    const gx = Math.floor(x / G);
    const gy = Math.floor(y / G);
    for (let i = gx - 1; i <= gx + 1; i++) {
      for (let j = gy - 1; j <= gy + 1; j++) {
        for (const [sx, sy, r, sf] of grid.get(`${i},${j}`) || []) if (Math.hypot(sx - x, sy - y) <= r) f = Math.min(f, sf);
      }
    }
    return f;
  };
  for (let a = 0; a < R.A; a++) {
    const fx = R.jx[R.arcFrom[a]];
    const fy = R.jy[R.arcFrom[a]];
    const tx = R.jx[R.arcTo[a]];
    const ty = R.jy[R.arcTo[a]];
    const f = Math.min(near(fx, fy), near(tx, ty), near((fx + tx) / 2, (fy + ty) / 2));
    if (f < 1) R.cap[a] = R.cap0[a] * f;
  }
}

// Per original street edge, how much slower than free flow (the worst direction), 0..255 = 1×..6×.
export function edgeRatios(R, ratio) {
  const out = new Uint8Array(R.simEdges.length);
  R.simEdges.forEach((k, i) => {
    let r = 1;
    for (const a of R.edgeArcs.get(k)) r = Math.max(r, ratio[a]);
    out[i] = Math.min(255, Math.round(((r - 1) / (MAX_SLOWDOWN - 1)) * 255));
  });
  return out;
}

// Bike skim: perceived minutes between zones (Uint8, NO_ROUTE beyond reach). Yields after each zone.
// st: the lane state (buslanes.js laneState: your bike lanes and car-free streets) for these streets, or null.
// cleared: protected lanes and trails are cleared of snow in winter (finance setting): the skim's `uncleared` (Uint8,
// same layout) is then the share of each trip's perceived minutes on streets that aren't, in 255ths.
export function* bikeJob(streets, city, st = null, cleared = false) {
  const { kx, ky, nz } = city;
  const E = streets.edges;
  const N = streets.nodes.length / 2;
  const deg = new Int32Array(N + 1);
  const arcs = [];
  const classes = streets.bikeClasses;
  for (let k = 0; k < E.a.length; k++) {
    const c = streets.classes[E.cls[k]];
    if (c === 'motorway' || c === 'trunk' || c === CLEARED) continue;
    const car = st?.carfree?.[k] ?? 0; // 1 pedestrian street (bikes walked), 2 cycling street
    for (const fwd of [1, 0]) {
      const lane = classes[Math.max(E.bike[k], st?.bike?.[2 * k + (fwd ? 0 : 1)] ?? 0)];
      const feel = car === 1 ? BIKE_WALKED_FEEL : car === 2 ? BIKE_LANE_FEEL.trail : calmFeel(E, k, BIKE_LANE_FEEL[lane] ?? BIKE_ROAD_FEEL[c] ?? 1.3);
      let m = (E.len[k] / BIKE_M_PER_MIN) * feel;
      if (!mayDrive(E.oneway[k], fwd) && lane !== 'trail' && !car && !st?.bike?.[2 * k + (fwd ? 0 : 1)]) m *= 1.5; // against one-way traffic (no lane of yours that way)
      const clear = car === 2 || lane === 'protected' || lane === 'trail';
      arcs.push(fwd ? E.a[k] : E.b[k], fwd ? E.b[k] : E.a[k], m, clear ? 1 : 0);
    }
    if (k % 8192 === 0) yield;
  }
  const A = arcs.length / 4;
  for (let i = 0; i < arcs.length; i += 4) deg[arcs[i] + 1]++;
  for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
  const fill = deg.slice(0, N);
  const to = new Int32Array(A);
  const w = new Float32Array(A);
  const clr = new Uint8Array(A);
  for (let i = 0; i < arcs.length; i += 4) { const e = fill[arcs[i]]++; to[e] = arcs[i + 1]; w[e] = arcs[i + 2]; clr[e] = arcs[i + 3]; }
  arcs.length = 0;
  yield;
  // Each zone's nearest street node.
  const grid = new Map();
  for (let i = 0; i < N; i++) {
    if (deg[i + 1] === deg[i]) continue;
    const x = (streets.nodes[2 * i] / 1e5) * kx;
    const y = (streets.nodes[2 * i + 1] / 1e5) * ky;
    const key = `${Math.floor(x / 500)},${Math.floor(y / 500)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push([i, x, y]);
  }
  const node = new Int32Array(nz).fill(-1);
  const acc = new Float32Array(nz);
  for (let z = 0; z < nz; z++) {
    let b = Infinity;
    const gx = Math.floor(city.zx[z] / 500);
    const gy = Math.floor(city.zy[z] / 500);
    for (let i = gx - 2; i <= gx + 2; i++) {
      for (let j = gy - 2; j <= gy + 2; j++) {
        for (const [n, x, y] of grid.get(`${i},${j}`) || []) {
          const m = Math.hypot(x - city.zx[z], y - city.zy[z]);
          if (m < b) { b = m; node[z] = n; }
        }
      }
    }
    acc[z] = (1.3 * b) / BIKE_M_PER_MIN;
  }
  yield;
  const nodeZones = new Map();
  for (let z = 0; z < nz; z++) {
    if (node[z] < 0) continue;
    if (!nodeZones.has(node[z])) nodeZones.set(node[z], []);
    nodeZones.get(node[z]).push(z);
  }
  const skim = new Uint8Array(nz * nz).fill(NO_ROUTE);
  const un = cleared ? new Uint8Array(nz * nz) : null;
  const dirty = cleared ? new Float64Array(N) : null; // perceived minutes on uncleared streets on the way
  const dist = new Float64Array(N);
  const heap = new Heap(to.length);
  for (let o = 0; o < nz; o++) {
    if (node[o] < 0) { yield; continue; }
    dist.fill(Infinity);
    heap.size = 0;
    dist[node[o]] = acc[o];
    if (dirty) dirty[node[o]] = acc[o];
    heap.push(node[o], acc[o]);
    while (heap.size) {
      const u = heap.pop();
      const du = heap.lastKey;
      if (du > dist[u]) continue;
      if (du > BIKE_MAX_MIN) break;
      const zs = nodeZones.get(u);
      if (zs) {
        for (const d of zs) {
          skim[o * nz + d] = Math.min(NO_ROUTE - 1, Math.round(du + acc[d]));
          if (un) un[o * nz + d] = Math.round((255 * (dirty[u] + acc[d])) / (du + acc[d]));
        }
      }
      for (let e = deg[u]; e < deg[u + 1]; e++) {
        const c = du + w[e];
        if (c < dist[to[e]]) {
          dist[to[e]] = c;
          if (dirty) dirty[to[e]] = dirty[u] + (clr[e] ? 0 : w[e]);
          heap.push(to[e], c);
        }
      }
    }
    yield;
  }
  skim.uncleared = un;
  return skim;
}

export class Heap {
  constructor(n) {
    this.ids = new Int32Array(n);
    this.keys = new Float64Array(n);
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
    const topKey = keys[0];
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
    this.lastKey = topKey;
    return top;
  }
}
