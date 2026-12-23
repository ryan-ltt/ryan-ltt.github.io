// Walking on the street network (SPEC §12.5 M7 stage 3). Walks are timed from how far people really walk, not the
// straight line: every street but motorways (its sidewalks), the trails, and the footpaths (paths.json: footways,
// park paths, pedestrian streets, steps; pipeline/paths.py), with streets you build.
//
// Searching the network for every walk would be too slow, so each zone keeps how many metres are walked per
// straight-line metre (its detour) in each of 8 headings, near (to stops, up to NEAR_M) and far (to other places,
// up to FAR_M): from one search over the network from the zone's centre, sampling every node at those distances.
// The walk from the centre first crosses the lot to the nearest street or path (LOT: lots aren't crossed in a
// straight line), and a node not reached within the search's reach counts as MAX_DETOUR (across a ravine, a rail
// line or a highway with no crossing). A heading with few nodes leans on the zone's average.
//
// The detours are worked out in the pipeline (pipeline/walk_detours.mjs → walk.json) for the city's own streets
// and paths; streets you build redo the zones near them in the worker.

import { CLEARED } from './playerstreets.js';
import { Heap } from './roads.js';

export const SECTORS = 8;
export const BANDS = 2;
export const NEAR_M = 1200;
export const FAR_M = 3000;
const MIN_M = 250; // nodes nearer the centre than this say little about the detour
const MAX_DETOUR = 2.5;
const REACH = 2.2; // the search stops at this times the farthest sample
const LOT = 1.2; // metres walked per straight-line metre from a zone's centre to the street
const SNAP = 3; // street and path nodes the centre is joined to
const SNAP_M = 400;
const PRIOR = 4; // nodes' worth of the zone's average in each heading
const STEPS = 2; // steps count as walking this many times their length
const GRID_M = 250;
export const DEFAULT_DETOUR = 1.3;

// The walking graph: streets (with yours: withPlayerStreets) and paths.json, in compressed rows.
export function buildWalkGraph(streets, paths, kx, ky) {
  const NS = streets.nodes.length / 2;
  const NP = paths ? paths.nodes.length / 2 : 0;
  const N = NS + NP;
  const x = new Float64Array(N);
  const y = new Float64Array(N);
  for (let i = 0; i < NS; i++) { x[i] = (streets.nodes[2 * i] / 1e5) * kx; y[i] = (streets.nodes[2 * i + 1] / 1e5) * ky; }
  for (let i = 0; i < NP; i++) { x[NS + i] = (paths.nodes[2 * i] / 1e5) * kx; y[NS + i] = (paths.nodes[2 * i + 1] / 1e5) * ky; }
  const E = streets.edges;
  const motorway = streets.classes.indexOf('motorway');
  const arcs = [];
  const cleared = streets.classes.indexOf(CLEARED); // (streets removed)
  for (let k = 0; k < E.a.length; k++) if (E.cls[k] !== motorway && E.cls[k] !== cleared) arcs.push(E.a[k], E.b[k], E.len[k]);
  if (paths) {
    const base = paths.streets; // its street node count: path nodes come after them
    const at = (n) => (n < base ? n : NS + n - base);
    const steps = paths.kinds.indexOf('steps');
    const P = paths.edges;
    for (let k = 0; k < P.a.length; k++) arcs.push(at(P.a[k]), at(P.b[k]), P.len[k] * (P.kind[k] === steps ? STEPS : 1));
  }
  const deg = new Int32Array(N + 1);
  for (let i = 0; i < arcs.length; i += 3) { deg[arcs[i] + 1]++; deg[arcs[i + 1] + 1]++; }
  for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
  const fill = deg.slice(0, N);
  const to = new Int32Array(deg[N]);
  const w = new Float32Array(deg[N]);
  for (let i = 0; i < arcs.length; i += 3) {
    const [a, b, m] = [arcs[i], arcs[i + 1], arcs[i + 2]];
    to[fill[a]] = b; w[fill[a]++] = m;
    to[fill[b]] = a; w[fill[b]++] = m;
  }
  // The main walking network: the largest piece. Only its street nodes are sampled (where people go: paths are
  // ways through), and pieces cut off from it (indoor walkways, paths not joined up) are not joined to.
  const piece = new Int32Array(N).fill(-1);
  const sizes = [];
  const stack = [];
  for (let s = 0; s < N; s++) {
    if (piece[s] >= 0 || deg[s + 1] === deg[s]) continue;
    const id = sizes.length;
    let size = 0;
    piece[s] = id;
    stack.push(s);
    while (stack.length) {
      const u = stack.pop();
      size++;
      for (let e = deg[u]; e < deg[u + 1]; e++) if (piece[to[e]] < 0) { piece[to[e]] = id; stack.push(to[e]); }
    }
    sizes.push(size);
  }
  const main = sizes.indexOf(Math.max(...sizes));
  const grid = new Map(); // main-network nodes
  const sample = new Uint8Array(N); // and of those, street nodes
  for (let i = 0; i < N; i++) {
    if (piece[i] !== main) continue;
    if (i < NS) sample[i] = 1;
    const key = `${Math.floor(x[i] / GRID_M)},${Math.floor(y[i] / GRID_M)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(i);
  }
  return { N, NS, x, y, deg, to, w, grid, sample };
}

// Nodes within r metres of (cx, cy), straight.
function nodesNear(G, cx, cy, r, out) {
  out.length = 0;
  const g = Math.ceil(r / GRID_M);
  const gx = Math.floor(cx / GRID_M);
  const gy = Math.floor(cy / GRID_M);
  for (let i = gx - g; i <= gx + g; i++) {
    for (let j = gy - g; j <= gy + g; j++) {
      for (const n of G.grid.get(`${i},${j}`) || []) if (Math.hypot(G.x[n] - cx, G.y[n] - cy) <= r) out.push(n);
    }
  }
  return out;
}

export const sectorOf = (dx, dy) => Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * SECTORS + 0.5) % SECTORS;

// Detours of the zones listed (all by default), written into f (Float32Array, nz × SECTORS × BANDS: zone, then
// band, then heading). A generator: yields after each zone.
export function* walkDetourJob(G, zx, zy, f, zones = null) {
  const dist = new Float64Array(G.N).fill(Infinity);
  const touched = [];
  const heap = new Heap(G.to.length + SNAP);
  const near = [];
  const sum = new Float64Array(SECTORS * BANDS);
  const cnt = new Float64Array(SECTORS * BANDS);
  const list = zones ?? Array.from(zx, (_, z) => z);
  for (const z of list) {
    const cx = zx[z];
    const cy = zy[z];
    const o = z * SECTORS * BANDS;
    nodesNear(G, cx, cy, SNAP_M, near);
    if (!near.length) { f.fill(DEFAULT_DETOUR, o, o + SECTORS * BANDS); yield; continue; }
    near.sort((a, b) => Math.hypot(G.x[a] - cx, G.y[a] - cy) - Math.hypot(G.x[b] - cx, G.y[b] - cy));
    heap.size = 0;
    for (const n of near.slice(0, SNAP)) {
      const d = LOT * Math.hypot(G.x[n] - cx, G.y[n] - cy);
      if (d < dist[n]) { if (dist[n] === Infinity) touched.push(n); dist[n] = d; heap.push(n, d); }
    }
    const reach = REACH * FAR_M;
    while (heap.size) {
      const u = heap.pop();
      const du = heap.lastKey;
      if (du > dist[u]) continue;
      if (du > reach) break;
      for (let e = G.deg[u]; e < G.deg[u + 1]; e++) {
        const v = G.to[e];
        const c = du + G.w[e];
        if (c < dist[v]) { if (dist[v] === Infinity) touched.push(v); dist[v] = c; heap.push(v, c); }
      }
    }
    sum.fill(0);
    cnt.fill(0);
    nodesNear(G, cx, cy, FAR_M, near);
    for (const n of near) {
      if (!G.sample[n]) continue;
      const dx = G.x[n] - cx;
      const dy = G.y[n] - cy;
      const m = Math.hypot(dx, dy);
      if (m < MIN_M) continue;
      const r = dist[n] <= reach ? Math.max(1, Math.min(MAX_DETOUR, dist[n] / m)) : MAX_DETOUR;
      const i = (m < NEAR_M ? 0 : SECTORS) + sectorOf(dx, dy);
      sum[i] += r;
      cnt[i]++;
    }
    for (let b = 0; b < BANDS; b++) {
      let s = 0;
      let c = 0;
      for (let k = 0; k < SECTORS; k++) { s += sum[b * SECTORS + k]; c += cnt[b * SECTORS + k]; }
      const avg = c ? s / c : DEFAULT_DETOUR;
      for (let k = 0; k < SECTORS; k++) {
        const i = b * SECTORS + k;
        f[o + i] = (sum[i] + PRIOR * avg) / (cnt[i] + PRIOR);
      }
    }
    for (const n of touched) dist[n] = Infinity;
    touched.length = 0;
    yield;
  }
  return f;
}

// The detour from a zone's centre in a heading, at a distance: the near and far values blended between them.
export function zoneDetour(f, z, dx, dy, m) {
  const o = z * SECTORS * BANDS + sectorOf(dx, dy);
  const t = Math.min(1, Math.max(0, (m - NEAR_M * 0.7) / (NEAR_M * 0.6)));
  return f[o] + (f[o + SECTORS] - f[o]) * t;
}

// walk.json: the detours as bytes, (detour − 1) × 100, base64.
export function encodeDetours(f) {
  const b = Uint8Array.from(f, (v) => Math.max(0, Math.min(255, Math.round((v - 1) * 100))));
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}
export function decodeDetours(b64) {
  const s = atob(b64);
  return Float32Array.from({ length: s.length }, (_, i) => 1 + s.charCodeAt(i) / 100);
}
