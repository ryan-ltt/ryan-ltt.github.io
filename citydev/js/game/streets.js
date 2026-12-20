// Streets you build (SPEC §6.7, M7 stage 1): a plan of kind 'street' in the plans store, built as a project like a
// rail line, and opened into the street graph (sim/playerstreets.js).
//
// A street plan: {id, kind: 'street', ref, name, type ('local' | 'collector' | 'arterial'), points: [[lon, lat]]}.
// Each point joins the nearest street junction within SNAP_M (a city street's, or a point of a street of yours
// already open), else a city street partway along a block within SNAP_M (a new junction there: "k<edge>@<t>",
// playerstreets.js), else it is a new corner or dead end. Once open, the joins are fixed on the plan (`plan.opened =
// {seq, joins}`), so the graph is the same each time the game loads.

import { edgeJoin, edgeJoins, STREET_KINDS } from '../sim/playerstreets.js';

export { STREET_KINDS };
export const SNAP_M = 30; // a point this close to a junction joins it
export const STREET_SETUP_DAYS = 4; // surveying and mobilizing, before the first metre
const MIN_M = 40; // a stretch shorter than this is a problem (two points on one corner)
const KX = 111320 * Math.cos((43.7 * Math.PI) / 180);
const KY = 111132;
const CELL = 0.002; // ≈ 160 × 220 m
const metres = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);
const cellOf = (lon, lat) => `${Math.floor(lon / CELL)},${Math.floor(lat / CELL)}`;

// The city's streets: their junctions (nodes) and segments, in cells.
let base = null;
export function loadBaseStreets() {
  base ??= fetch('data/toronto/streets.json').then((r) => r.json()).then((s) => {
    const E = s.edges;
    const deg = new Int32Array(s.nodes.length / 2);
    const trail = s.classes.indexOf('trail');
    const segs = new Map();
    const nodes = new Map();
    for (let k = 0; k < E.a.length; k++) {
      if (E.cls[k] === trail) continue;
      deg[E.a[k]]++;
      deg[E.b[k]]++;
      let x = s.nodes[2 * E.a[k]];
      let y = s.nodes[2 * E.a[k] + 1];
      const pts = [[x / 1e5, y / 1e5]];
      const g = s.geom[k];
      for (let j = 0; j < g.length; j += 2) { x += g[j]; y += g[j + 1]; pts.push([x / 1e5, y / 1e5]); }
      pts.push([s.nodes[2 * E.b[k]] / 1e5, s.nodes[2 * E.b[k] + 1] / 1e5]);
      const name = s.names[E.name[k]] || 'a street';
      let total = 0;
      for (let j = 1; j < pts.length; j++) total += metres(pts[j - 1], pts[j]);
      let m0 = 0;
      for (let j = 1; j < pts.length; j++) {
        const key = cellOf((pts[j - 1][0] + pts[j][0]) / 2, (pts[j - 1][1] + pts[j][1]) / 2);
        if (!segs.has(key)) segs.set(key, []);
        // [from, to, its edge's nodes, name, class, the edge, metres along it to here, its length]
        segs.get(key).push([pts[j - 1], pts[j], E.a[k], E.b[k], name, s.classes[E.cls[k]], k, m0, total]);
        m0 += metres(pts[j - 1], pts[j]);
      }
    }
    for (let n = 0; n < deg.length; n++) {
      if (!deg[n]) continue;
      const lon = s.nodes[2 * n] / 1e5;
      const lat = s.nodes[2 * n + 1] / 1e5;
      const key = cellOf(lon, lat);
      if (!nodes.has(key)) nodes.set(key, []);
      nodes.get(key).push([n, lon, lat]);
    }
    return { nodes, segs, names: s.names };
  });
  return base;
}
let baseNow = null; // once loaded
loadBaseStreets().then((b) => { baseNow = b; });
export const baseReady = () => baseNow !== null;

const around = (grid, lon, lat, r = 1) => {
  const cx = Math.floor(lon / CELL);
  const cy = Math.floor(lat / CELL);
  const out = [];
  for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (const v of grid.get(`${cx + i},${cy + j}`) ?? []) out.push(v);
  return out;
};

// Your opened streets' points, as junctions to join: [[key "S3:2", lon, lat]].
const openPoints = (opened) => opened.flatMap((p) => p.points.map((pt, i) => [`${p.id}:${i}`, pt[0], pt[1]]));

// The junction a point joins: a city node index, "S3:2", a new junction partway along a city street
// ("k<edge>@<t>", t: how far along it, 0–1; on a divided road both carriageways, "k1@0.4|k2@0.6"), or null.
export function snapPoint(pt, opened = []) {
  let best = null;
  for (const [n, lon, lat] of baseNow ? around(baseNow.nodes, pt[0], pt[1]) : []) {
    const d = metres(pt, [lon, lat]);
    if (d <= SNAP_M && (!best || d < best.d)) best = { d, join: n, at: [lon, lat] };
  }
  for (const [key, lon, lat] of openPoints(opened)) {
    const d = metres(pt, [lon, lat]);
    if (d <= SNAP_M && (!best || d < best.d)) best = { d, join: key, at: [lon, lat] };
  }
  if (best || !baseNow) return best;
  // Partway along a block (never a motorway: those are crossed over).
  const onSeg = (p, max) => {
    let near = null;
    for (const [a, b, na, nb, name, cls, k, m0, total] of around(baseNow.segs, p[0], p[1])) {
      if (cls === 'motorway' || !total) continue;
      const dx = (b[0] - a[0]) * KX;
      const dy = (b[1] - a[1]) * KY;
      const len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const u = Math.max(0, Math.min(1, (((p[0] - a[0]) * KX) * dx + ((p[1] - a[1]) * KY) * dy) / len2));
      const at = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      const d = metres(p, at);
      const t = (m0 + u * Math.sqrt(len2)) / total;
      if (d <= max && t > 0.001 && t < 0.999 && (!near || d < near.d)) near = { d, at, k, t, na, nb, name };
    }
    return near;
  };
  const one = onSeg(pt, SNAP_M);
  if (!one) return null;
  let join = `k${one.k}@${one.t.toFixed(5)}`;
  // A divided road: the other carriageway (same name, not the same one going on) across the median, joined too.
  if (one.name && one.name !== 'a street') {
    let other = null;
    for (const [a, b, na, nb, name, cls, k, m0, total] of around(baseNow.segs, one.at[0], one.at[1])) {
      if (name !== one.name || k === one.k || cls === 'motorway' || !total || [na, nb].some((n) => n === one.na || n === one.nb)) continue;
      const dx = (b[0] - a[0]) * KX;
      const dy = (b[1] - a[1]) * KY;
      const len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const u = Math.max(0, Math.min(1, (((one.at[0] - a[0]) * KX) * dx + ((one.at[1] - a[1]) * KY) * dy) / len2));
      const at = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      const d = metres(one.at, at);
      const t = (m0 + u * Math.sqrt(len2)) / total;
      if (d <= 1.5 * SNAP_M && t > 0.001 && t < 0.999 && (!other || d < other.d)) other = { d, k, t };
    }
    if (other) join += `|k${other.k}@${other.t.toFixed(5)}`;
  }
  return { d: one.d, join, at: one.at };
}

// Whether segments a–b and c–d cross (not at their ends).
function cross(a, b, c, d) {
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

// A street plan costed and checked: {ll (its points, snapped), joins, lengthKm, cost, days, problems, joined
// (how many points join a street)}. opened: your streets already open (plans).
export function evaluateStreet(plan, opened = []) {
  const K = STREET_KINDS[plan.type] ?? STREET_KINDS.local;
  const others = opened.filter((p) => p.id !== plan.id);
  const snaps = plan.points.map((pt) => snapPoint(pt, others));
  const ll = plan.points.map((pt, i) => snaps[i]?.at ?? pt);
  const joins = snaps.map((s) => s?.join ?? null);
  let m = 0;
  const problems = [];
  for (let i = 1; i < ll.length; i++) {
    const d = metres(ll[i - 1], ll[i]);
    m += d;
    if (d < MIN_M && !problems.some((x) => x.startsWith('Two points'))) problems.push('Two points are too close together');
  }
  // Crossing a street needs a junction: a point on it (a street of yours that crosses another of yours too).
  if (baseNow) {
    const seen = new Set();
    for (let i = 1; i < ll.length; i++) {
      const a = ll[i - 1];
      const b = ll[i];
      const steps = Math.max(1, Math.ceil(metres(a, b) / 150));
      const cands = new Set();
      for (let s = 0; s <= steps; s++) for (const g of around(baseNow.segs, a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps)) cands.add(g);
      for (const [c, d, na, nb, name, cls, k] of cands) {
        if (cls === 'motorway' || seen.has(name)) continue; // (a motorway is crossed over: no junction)
        if (joins[i - 1] === na || joins[i - 1] === nb || joins[i] === na || joins[i] === nb) continue;
        if ([...edgeJoins(joins[i - 1]), ...edgeJoins(joins[i])].some((x) => x.k === k)) continue; // a junction on it
        if (cross(a, b, c, d)) { seen.add(name); problems.push(`It crosses ${name} without a junction: put a point where they meet`); }
      }
      for (const p of others) {
        for (let j = 1; j < p.points.length; j++) {
          const ka = `${p.id}:${j - 1}`;
          const kb = `${p.id}:${j}`;
          if ([joins[i - 1], joins[i]].some((x) => x === ka || x === kb) || seen.has(p.id)) continue;
          if (cross(a, b, p.points[j - 1], p.points[j])) { seen.add(p.id); problems.push(`It crosses ${p.name} without a junction: put a point where they meet`); }
        }
      }
    }
  }
  const joined = joins.filter((j) => j !== null).length;
  if (ll.length >= 2 && !joined) problems.push('It must join a street at one end at least');
  const lengthKm = m / 1000;
  const cost = lengthKm * K.perKm;
  const days = STREET_SETUP_DAYS + lengthKm * K.daysPerKm;
  return { ll, joins, lengthKm, cost, days, problems, joined };
}

// A street is built in one phase.
export const streetPhases = (plan, ev) => [{ p: 0, from: plan.name || `New street ${plan.ref}`, to: '', cost: ev.cost, days: ev.days,
  workDays: Math.max(1, Math.ceil(ev.days)), tunnel: 0 }];

// Where it is being built: the hatch along it, and open-air work every 50 m (road lanes near it narrow).
export function streetSites(ev) {
  const open = [];
  for (let i = 1; i < ev.ll.length; i++) {
    const [a, b] = [ev.ll[i - 1], ev.ll[i]];
    const n = Math.max(1, Math.round(metres(a, b) / 50));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) open.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return { hatch: [ev.ll], open, boxes: [] };
}

// Your opened streets for the worker, in the order they opened.
export const streetsForSim = (opened) => [...opened].sort((a, b) => a.opened.seq - b.opened.seq)
  .map((p) => ({ id: p.id, type: p.type, name: p.name || `New street ${p.ref}`, pts: p.points, joins: p.opened.joins }));

// Segments of your opened streets, for development lots to face: [[lon0, lat0, lon1, lat1, cls]].
export const streetSegments = (opened) => opened.flatMap((p) => p.points.slice(1).map((b, i) =>
  [p.points[i][0], p.points[i][1], b[0], b[1], (STREET_KINDS[p.type] ?? STREET_KINDS.local).cls]));

// A street-link contract (contracts.js 'link'): of its places [{name, lon, lat, r, join?}], how many one connected
// set of your opened streets reaches: a place with `join` needs the set to join the city's streets within r of it;
// any other, a street of the set to pass within r. The set must join the city's streets somewhere. 0–1.
export function linkReached(places, opened) {
  if (!opened.length) return 0;
  // Connected sets: streets joined through each other's points.
  const parent = new Map(opened.map((p) => [p.id, p.id]));
  const find = (x) => (parent.get(x) === x ? x : find(parent.get(x)));
  for (const p of opened) {
    for (const j of p.opened.joins) if (typeof j === 'string' && !edgeJoin(j) && parent.has(j.split(':')[0])) parent.set(find(p.id), find(j.split(':')[0]));
  }
  const sets = new Map();
  for (const p of opened) { const r = find(p.id); if (!sets.has(r)) sets.set(r, []); sets.get(r).push(p); }
  const toSeg = (pt, a, b) => {
    const dx = (b[0] - a[0]) * KX;
    const dy = (b[1] - a[1]) * KY;
    const px = (pt[0] - a[0]) * KX;
    const py = (pt[1] - a[1]) * KY;
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(px - t * dx, py - t * dy);
  };
  let best = 0;
  for (const set of sets.values()) {
    const cityJoins = set.flatMap((p) => p.points.filter((_, i) => typeof p.opened.joins[i] === 'number' || edgeJoin(p.opened.joins[i])));
    if (!cityJoins.length) continue;
    let n = 0;
    for (const pl of places) {
      const at = [pl.lon, pl.lat];
      const ok = pl.join ? cityJoins.some((q) => metres(q, at) <= pl.r)
        : set.some((p) => p.points.some((q, i) => i > 0 && toSeg(at, p.points[i - 1], q) <= pl.r));
      if (ok) n++;
    }
    best = Math.max(best, n / places.length);
  }
  return best;
}
