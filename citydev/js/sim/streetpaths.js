// Walkers and cyclists drawn along the streets (SPEC §12.1, M3 stage 4). Drawing only: trip times and choices
// still come from the straight-line walk and the bike table (travel.js), so nothing here changes the simulation.
//
// A leg's street path is found when it is first drawn where the player is looking (zoom 13 and closer, inside
// the view), within a time budget per frame; until then, or if none is found, it is drawn straight. Walkers use
// every street but motorways, by length; cyclists keep off motorways and trunk roads and prefer comfortable
// streets (the bike table's weights, roads.js), going against one-way traffic only reluctantly. Up close they keep to
// their side (each path point's ox, oy): walkers on the sidewalk, cyclists in the bike lane (map/section.js).
// Walkers also use the footpaths (paths.json, as walk.js times them), and both use the streets you build.

import { sideOffsets } from '../map/section.js';
import { CLEARED, mayDrive } from './playerstreets.js';
import { BIKE_LANE_FEEL, BIKE_ROAD_FEEL, calmFeel, Heap } from './roads.js';

const GRID_M = 250;
const SNAP_M = 300; // an end farther than this from any street is drawn straight
const MIN_M = 80; // shorter legs are drawn straight
const MAX_SETTLED = 30000; // give up (draw straight) after settling this many street nodes
const BIKE_MIN_FEEL = 0.9; // the lowest bike weight per metre (A* heuristic)
const STEPS = 2; // steps count as walking this many times their length (as walk.js)
const ALONG = 1.01; // a footpath's pieces along a street (paths.py 'street') weigh a little more than the street itself

// streets: with yours (withPlayerStreets). paths: paths.json; its edges come after the streets', its nodes too.
export function buildStreetPaths(streets, kx, ky, paths = null) {
  const E = streets.edges;
  const NS = streets.nodes.length / 2;
  const NE = E.a.length;
  const N = NS + (paths ? paths.nodes.length / 2 : 0);
  const lon = new Float64Array(N);
  const lat = new Float64Array(N);
  for (let i = 0; i < NS; i++) { lon[i] = streets.nodes[2 * i] / 1e5; lat[i] = streets.nodes[2 * i + 1] / 1e5; }
  for (let i = NS; i < N; i++) { lon[i] = paths.nodes[2 * (i - NS)] / 1e5; lat[i] = paths.nodes[2 * (i - NS) + 1] / 1e5; }
  // (path nodes are numbered after the city's own streets': yours come between)
  const at = (n) => (n < paths.streets ? n : NS + n - paths.streets);
  const F = paths ? { a: Int32Array.from(paths.edges.a, at), b: Int32Array.from(paths.edges.b, at) } : { a: [], b: [] };
  const motorway = streets.classes.indexOf('motorway');
  const trunk = streets.classes.indexOf('trunk');
  const cleared = streets.classes.indexOf(CLEARED); // (streets removed)
  const deg = new Int32Array(N + 1);
  for (let k = 0; k < E.a.length; k++) {
    if (E.cls[k] === motorway || E.cls[k] === cleared) continue;
    deg[E.a[k] + 1]++;
    deg[E.b[k] + 1]++;
  }
  for (let k = 0; k < F.a.length; k++) { deg[F.a[k] + 1]++; deg[F.b[k] + 1]++; }
  for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
  const fill = deg.slice(0, N);
  const to = new Int32Array(deg[N]);
  const edge = new Int32Array(deg[N]);
  const walk = new Float32Array(deg[N]);
  const bike = new Float32Array(deg[N]);
  for (let k = 0; k < E.a.length; k++) {
    if (E.cls[k] === motorway || E.cls[k] === cleared) continue;
    const c = streets.classes[E.cls[k]];
    const lane = streets.bikeClasses[E.bike[k]];
    const feel = E.cls[k] === trunk ? Infinity : calmFeel(E, k, BIKE_LANE_FEEL[lane] ?? BIKE_ROAD_FEEL[c] ?? 1.3);
    for (const [u, v, back] of [[E.a[k], E.b[k], false], [E.b[k], E.a[k], true]]) {
      const e = fill[u]++;
      to[e] = v;
      edge[e] = k;
      walk[e] = E.len[k];
      bike[e] = E.len[k] * feel * (!mayDrive(E.oneway[k], !back) && lane !== 'trail' ? 1.5 : 1);
    }
  }
  for (let k = 0; k < F.a.length; k++) {
    const kind = paths.kinds[paths.edges.kind[k]];
    const w = paths.edges.len[k] * (kind === 'steps' ? STEPS : kind === 'street' ? ALONG : 1);
    for (const [u, v] of [[F.a[k], F.b[k]], [F.b[k], F.a[k]]]) {
      const e = fill[u]++;
      to[e] = v;
      edge[e] = NE + k;
      walk[e] = w;
      bike[e] = Infinity;
    }
  }
  // The main walking network: an end is joined to it, not to a footpath that goes nowhere.
  const part = new Int32Array(N).fill(-1);
  let main = -1;
  let most = 0;
  const queue = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    if (part[i] >= 0) continue;
    let n = 1;
    queue[0] = i;
    part[i] = i;
    for (let q = 0; q < n; q++) for (let e = deg[queue[q]]; e < deg[queue[q] + 1]; e++) if (part[to[e]] < 0) { part[to[e]] = i; queue[n++] = to[e]; }
    if (n > most) { most = n; main = i; }
  }
  const grid = new Map();
  for (let i = 0; i < N; i++) {
    if (part[i] !== main) continue;
    const key = `${Math.floor((lon[i] * kx) / GRID_M)},${Math.floor((lat[i] * ky) / GRID_M)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(i);
  }
  return { streets, paths, F, NS, NE, N, lon, lat, kx, ky, start: deg, to, edge, walk, bike, grid, sides: new Map(), along: new Map(), trail: streets.classes.indexOf('trail'),
    dist: new Float64Array(N).fill(Infinity), pred: new Int32Array(N).fill(-1), touched: [], heap: new Heap(1024) };
}

// The nearest point of the network (to: only a street's, for cyclists).
function snap(P, lon, lat, to = P.N) {
  const x = lon * P.kx;
  const y = lat * P.ky;
  const gx = Math.floor(x / GRID_M);
  const gy = Math.floor(y / GRID_M);
  let best = -1;
  let bestM = SNAP_M;
  for (let i = gx - 1; i <= gx + 1; i++) {
    for (let j = gy - 1; j <= gy + 1; j++) {
      for (const n of P.grid.get(`${i},${j}`) || []) {
        if (n >= to) continue;
        const m = Math.hypot(P.lon[n] * P.kx - x, P.lat[n] * P.ky - y);
        if (m < bestM) { bestM = m; best = n; }
      }
    }
  }
  return best;
}

// The street path of a walk (bike = false) or bike leg from (fx, fy) to (tx, ty) (lon/lat): {lon, lat, cum, ox, oy}
// (points, metres along at each, and where it keeps to up close: metres east and north of each point), or null to
// draw it straight.
export function streetPath(P, isBike, fx, fy, tx, ty) {
  const { kx, ky } = P;
  if (Math.hypot((tx - fx) * kx, (ty - fy) * ky) < MIN_M) return null;
  const s = snap(P, fx, fy, isBike ? P.NS : P.N);
  const t = snap(P, tx, ty, isBike ? P.NS : P.N);
  if (s < 0 || t < 0 || s === t) return null;
  const { start, to, dist, pred, heap } = P;
  const w = isBike ? P.bike : P.walk;
  const hf = isBike ? BIKE_MIN_FEEL : 1;
  const h = (n) => Math.hypot((P.lon[n] - P.lon[t]) * kx, (P.lat[n] - P.lat[t]) * ky) * hf;
  for (const n of P.touched) { dist[n] = Infinity; pred[n] = -1; }
  P.touched = [s];
  dist[s] = 0;
  heap.size = 0;
  heap.push(s, h(s));
  let settled = 0;
  while (heap.size) {
    const u = heap.pop();
    if (u === t) break;
    const du = dist[u];
    if (heap.lastKey > du + h(u) + 1e-6) continue;
    if (++settled > MAX_SETTLED) return null;
    for (let e = start[u]; e < start[u + 1]; e++) {
      const c = du + w[e];
      const v = to[e];
      if (c < dist[v]) {
        if (dist[v] === Infinity) P.touched.push(v);
        dist[v] = c;
        pred[v] = e;
        heap.push(v, c + h(v));
      }
    }
  }
  if (dist[t] === Infinity) return null;
  // Back from t, with each street's own shape.
  const pts = [[tx, ty], [P.lon[t], P.lat[t]]];
  const seg = [0]; // (per piece, built backwards: its edge + 1, negative going b→a; 0 to or from the street)
  for (let n = t; n !== s;) {
    const e = pred[n];
    const k = P.edge[e];
    const path = k >= P.NE;
    const [a, b] = path ? [P.F.a[k - P.NE], P.F.b[k - P.NE]] : [P.streets.edges.a[k], P.streets.edges.b[k]];
    const from = a === n ? b : a;
    const inner = [];
    let x = Math.round(P.lon[a] * 1e5);
    let y = Math.round(P.lat[a] * 1e5);
    const g = (path ? P.paths.geom[k - P.NE] : P.streets.geom[k]) ?? [];
    for (let j = 0; j < g.length; j += 2) { x += g[j]; y += g[j + 1]; inner.push([x / 1e5, y / 1e5]); }
    if (a === n) inner.reverse(); // listed from a; walking back from n toward `from`
    const sg = (a === from ? 1 : -1) * (k + 1);
    for (let j = inner.length - 1; j >= 0; j--) { pts.push(inner[j]); seg.push(sg); }
    pts.push([P.lon[from], P.lat[from]]);
    seg.push(sg);
    n = from;
  }
  pts.push([fx, fy]);
  seg.push(0);
  pts.reverse();
  seg.reverse();
  const n = pts.length;
  const out = { lon: new Float64Array(n), lat: new Float64Array(n), cum: new Float64Array(n) };
  for (let i = 0; i < n; i++) {
    out.lon[i] = pts[i][0];
    out.lat[i] = pts[i][1];
    if (i) out.cum[i] = out.cum[i - 1] + Math.hypot((pts[i][0] - pts[i - 1][0]) * kx, (pts[i][1] - pts[i - 1][1]) * ky);
  }
  keepSide(P, out, seg, isBike);
  return out;
}

// How far to the right of the way they go a walker or cyclist keeps on edge k, forward (a→b) or back: on a footpath
// or trail, the middle; on a footpath's piece along a street, that street's sidewalk.
function sideOf(P, k, isBike, forward) {
  const E = P.streets.edges;
  if (k >= P.NE) {
    if (P.paths.kinds[P.paths.edges.kind[k - P.NE]] !== 'street') return 0;
    if (!P.along.has(k)) P.along.set(k, streetOf(P, k));
    const on = P.along.get(k); // the street's edge + 1, negative if the piece runs against it
    return on ? sideOf(P, Math.abs(on) - 1, isBike, on > 0 === forward) : 0;
  }
  if (E.cls[k] === P.trail) return 0;
  if (!P.sides.has(k)) P.sides.set(k, sideOffsets(E, k));
  return P.sides.get(k)[(isBike ? 2 : 0) + (forward ? 0 : 1)];
}

// The street a footpath's piece k runs along: a point on it is joined to both its ends (paths.py), so the street is
// the one between this piece's end and its twin's.
function streetOf(P, k) {
  const E = P.streets.edges;
  const [a, b] = [P.F.a[k - P.NE], P.F.b[k - P.NE]];
  const [own, end] = a >= P.NS ? [a, b] : [b, a];
  for (let e = P.start[own]; e < P.start[own + 1]; e++) {
    const j = P.edge[e];
    if (j === k || j < P.NE || P.paths.kinds[P.paths.edges.kind[j - P.NE]] !== 'street') continue;
    for (let i = P.start[end]; i < P.start[end + 1]; i++) {
      const s = P.edge[i];
      if (s < P.NE && P.to[i] === P.to[e]) return (E.b[s] === end) === (b === end) ? s + 1 : -(s + 1);
    }
  }
  return 0;
}

// Each point's place up close (ox, oy: metres east and north of it): each piece on its street keeps the walker or
// cyclist's side of it (sideOffsets), joined at corners; pieces to and from the street keep to the middle.
function keepSide(P, out, seg, isBike) {
  const n = out.lon.length;
  const nx = new Float64Array(n - 1);
  const ny = new Float64Array(n - 1);
  const off = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = (out.lon[i + 1] - out.lon[i]) * P.kx;
    const dy = (out.lat[i + 1] - out.lat[i]) * P.ky;
    const L = Math.hypot(dx, dy);
    if (L) { nx[i] = dy / L; ny[i] = -dx / L; } else if (i) { nx[i] = nx[i - 1]; ny[i] = ny[i - 1]; }
    const e = seg[i];
    if (!e) continue;
    off[i] = sideOf(P, Math.abs(e) - 1, isBike, e > 0);
  }
  out.ox = new Float64Array(n);
  out.oy = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    const [o1, o2] = [off[i - 1], off[i]];
    const mx = nx[i - 1] + nx[i];
    const my = ny[i - 1] + ny[i];
    const ml = Math.hypot(mx, my);
    if (Math.abs(o1 - o2) < 0.5 && ml > 0.6) { // (a corner on one kind of street: where the two sides meet)
      const f = (((o1 + o2) / 2) * Math.min(2, 2 / ml)) / ml;
      out.ox[i] = mx * f;
      out.oy[i] = my * f;
    } else {
      out.ox[i] = (nx[i - 1] * o1 + nx[i] * o2) / 2;
      out.oy[i] = (ny[i - 1] * o1 + ny[i] * o2) / 2;
    }
  }
}

// Where a street path keeps to up close a fraction f of the way along it: [metres east, north].
export function sideAlong(p, f) {
  if (!p.ox) return [0, 0];
  const m = f * p.cum[p.cum.length - 1];
  let lo = 0;
  let hi = p.cum.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (p.cum[mid] <= m) lo = mid; else hi = mid; }
  const g = (m - p.cum[lo]) / (p.cum[hi] - p.cum[lo] || 1);
  return [p.ox[lo] + (p.ox[hi] - p.ox[lo]) * g, p.oy[lo] + (p.oy[hi] - p.oy[lo]) * g];
}

// The point a fraction f of the way along a street path: [lon, lat].
export function along(p, f) {
  const m = f * p.cum[p.cum.length - 1];
  let lo = 0;
  let hi = p.cum.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (p.cum[mid] <= m) lo = mid; else hi = mid; }
  const g = (m - p.cum[lo]) / (p.cum[hi] - p.cum[lo] || 1);
  return [p.lon[lo] + (p.lon[hi] - p.lon[lo]) * g, p.lat[lo] + (p.lat[hi] - p.lat[lo]) * g];
}
