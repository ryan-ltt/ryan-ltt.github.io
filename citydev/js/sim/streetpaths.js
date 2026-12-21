// Walkers and cyclists drawn along the streets (SPEC §12.1, M3 stage 4). Drawing only: trip times and choices
// still come from the straight-line walk and the bike table (travel.js), so nothing here changes the simulation.
//
// A leg's street path is found when it is first drawn where the player is looking (zoom 13 and closer, inside
// the view), within a time budget per frame; until then, or if none is found, it is drawn straight. Walkers use
// every street but motorways, by length; cyclists keep off motorways and trunk roads and prefer comfortable
// streets (the bike table's weights, roads.js), going against one-way traffic only reluctantly. Up close they keep to
// their side (each path point's ox, oy): walkers on the sidewalk, cyclists in the bike lane (map/section.js).

import { sideOffsets } from '../map/section.js';
import { BIKE_LANE_FEEL, BIKE_ROAD_FEEL, Heap } from './roads.js';

const GRID_M = 250;
const SNAP_M = 300; // an end farther than this from any street is drawn straight
const MIN_M = 80; // shorter legs are drawn straight
const MAX_SETTLED = 30000; // give up (draw straight) after settling this many street nodes
const BIKE_MIN_FEEL = 0.9; // the lowest bike weight per metre (A* heuristic)

export function buildStreetPaths(streets, kx, ky) {
  const E = streets.edges;
  const N = streets.nodes.length / 2;
  const lon = new Float64Array(N);
  const lat = new Float64Array(N);
  for (let i = 0; i < N; i++) { lon[i] = streets.nodes[2 * i] / 1e5; lat[i] = streets.nodes[2 * i + 1] / 1e5; }
  const motorway = streets.classes.indexOf('motorway');
  const trunk = streets.classes.indexOf('trunk');
  const deg = new Int32Array(N + 1);
  for (let k = 0; k < E.a.length; k++) {
    if (E.cls[k] === motorway) continue;
    deg[E.a[k] + 1]++;
    deg[E.b[k] + 1]++;
  }
  for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
  const fill = deg.slice(0, N);
  const to = new Int32Array(deg[N]);
  const edge = new Int32Array(deg[N]);
  const walk = new Float32Array(deg[N]);
  const bike = new Float32Array(deg[N]);
  for (let k = 0; k < E.a.length; k++) {
    if (E.cls[k] === motorway) continue;
    const c = streets.classes[E.cls[k]];
    const lane = streets.bikeClasses[E.bike[k]];
    const feel = E.cls[k] === trunk ? Infinity : BIKE_LANE_FEEL[lane] ?? BIKE_ROAD_FEEL[c] ?? 1.3;
    for (const [u, v, back] of [[E.a[k], E.b[k], false], [E.b[k], E.a[k], true]]) {
      const e = fill[u]++;
      to[e] = v;
      edge[e] = k;
      walk[e] = E.len[k];
      bike[e] = E.len[k] * feel * (back && E.oneway[k] && lane !== 'trail' ? 1.5 : 1);
    }
  }
  const grid = new Map();
  for (let i = 0; i < N; i++) {
    if (deg[i + 1] === deg[i]) continue;
    const key = `${Math.floor((lon[i] * kx) / GRID_M)},${Math.floor((lat[i] * ky) / GRID_M)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(i);
  }
  return { streets, N, lon, lat, kx, ky, start: deg, to, edge, walk, bike, grid, sides: new Map(), trail: streets.classes.indexOf('trail'),
    dist: new Float64Array(N).fill(Infinity), pred: new Int32Array(N).fill(-1), touched: [], heap: new Heap(1024) };
}

function snap(P, lon, lat) {
  const x = lon * P.kx;
  const y = lat * P.ky;
  const gx = Math.floor(x / GRID_M);
  const gy = Math.floor(y / GRID_M);
  let best = -1;
  let bestM = SNAP_M;
  for (let i = gx - 1; i <= gx + 1; i++) {
    for (let j = gy - 1; j <= gy + 1; j++) {
      for (const n of P.grid.get(`${i},${j}`) || []) {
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
  const s = snap(P, fx, fy);
  const t = snap(P, tx, ty);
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
  const E = P.streets.edges;
  const pts = [[tx, ty], [P.lon[t], P.lat[t]]];
  const seg = [0]; // (per piece, built backwards: its edge + 1, negative going b→a; 0 to or from the street)
  for (let n = t; n !== s;) {
    const e = pred[n];
    const k = P.edge[e];
    const from = E.a[k] === n ? E.b[k] : E.a[k];
    const inner = [];
    let x = P.streets.nodes[2 * E.a[k]];
    let y = P.streets.nodes[2 * E.a[k] + 1];
    const g = P.streets.geom[k];
    for (let j = 0; j < g.length; j += 2) { x += g[j]; y += g[j + 1]; inner.push([x / 1e5, y / 1e5]); }
    if (E.a[k] === n) inner.reverse(); // listed from a; walking back from n toward `from`
    const sg = (E.a[k] === from ? 1 : -1) * (k + 1);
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

// Each point's place up close (ox, oy: metres east and north of it): each piece on its street keeps the walker or
// cyclist's side of it (sideOffsets), joined at corners; pieces to and from the street keep to the middle.
function keepSide(P, out, seg, isBike) {
  const E = P.streets.edges;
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
    const k = Math.abs(e) - 1;
    if (E.cls[k] === P.trail) continue;
    if (!P.sides.has(k)) P.sides.set(k, sideOffsets(E, k));
    off[i] = P.sides.get(k)[(isBike ? 2 : 0) + (e > 0 ? 0 : 1)];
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
