// Streets you build (SPEC §6.7, M7 stage 1): a plan of kind 'street' in the plans store, built as a project like a
// rail line, and opened into the street graph (sim/playerstreets.js).
//
// A street plan: {id, kind: 'street', ref, name, type ('local' | 'collector' | 'arterial'), points: [[lon, lat]]}.
// Each point joins the nearest street junction within SNAP_M (a city street's, or a point of a street of yours
// already open), else a city street partway along a block within SNAP_M (a new junction there: "k<edge>@<t>",
// playerstreets.js), else it is a new corner or dead end. Once open, the joins are fixed on the plan (`plan.opened =
// {seq, joins}`), so the graph is the same each time the game loads.

import { edgeJoin, edgeJoins, MAX_LANES, STREET_KINDS, WIDEN } from '../sim/playerstreets.js';

export { MAX_LANES, STREET_KINDS, WIDEN };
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
function loadBase() {
  base ??= fetch('data/toronto/streets.json').then((r) => r.json()).then((s) => {
    const E = s.edges;
    const deg = new Int32Array(s.nodes.length / 2);
    const trail = s.classes.indexOf('trail');
    const segs = new Map();
    const nodes = new Map();
    const lines = new Array(E.a.length);
    const adj = new Map(); // node → its edges (not trails)
    for (let k = 0; k < E.a.length; k++) {
      if (E.cls[k] === trail) continue;
      for (const n of [E.a[k], E.b[k]]) { if (!adj.has(n)) adj.set(n, []); adj.get(n).push(k); }
      deg[E.a[k]]++;
      deg[E.b[k]]++;
      let x = s.nodes[2 * E.a[k]];
      let y = s.nodes[2 * E.a[k] + 1];
      const pts = [[x / 1e5, y / 1e5]];
      const g = s.geom[k];
      for (let j = 0; j < g.length; j += 2) { x += g[j]; y += g[j + 1]; pts.push([x / 1e5, y / 1e5]); }
      pts.push([s.nodes[2 * E.b[k]] / 1e5, s.nodes[2 * E.b[k] + 1] / 1e5]);
      lines[k] = pts;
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
    return { nodes, segs, names: s.names, E, classes: s.classes, lines, adj, raw: { nodes: s.nodes } };
  });
  return base;
}
let baseNow = null; // once loaded
loadBase().then((b) => { baseNow = b; });
// Traffic signals (signals.json: on junction nodes, or on a road just before one), for grade separations:
// [[lon, lat]] by cell.
let sigNodes = null;
const sigReady = Promise.all([fetch('data/toronto/signals.json').then((r) => r.json()), loadBase()]).then(([sig, b]) => {
  const out = new Map();
  const put = (p) => { const key = cellOf(p[0], p[1]); if (!out.has(key)) out.set(key, []); out.get(key).push(p); };
  sig.nodes.forEach((n, i) => {
    if (n >= 0) return put([b.raw.nodes[2 * n] / 1e5, b.raw.nodes[2 * n + 1] / 1e5]);
    const pts = b.lines[sig.edges[i]];
    if (!pts) return;
    let left = sig.at[i];
    for (let j = 1; j < pts.length; j++) {
      const d = metres(pts[j - 1], pts[j]);
      if (left <= d || j === pts.length - 1) {
        const f = d ? Math.min(1, left / d) : 0;
        return put([pts[j - 1][0] + (pts[j][0] - pts[j - 1][0]) * f, pts[j - 1][1] + (pts[j][1] - pts[j - 1][1]) * f]);
      }
      left -= d;
    }
  });
  sigNodes = out;
});
export const baseReady = () => baseNow !== null && sigNodes !== null;
// The city's streets and signals, once both are loaded.
export const loadBaseStreets = () => Promise.all([loadBase(), sigReady]).then(([b]) => b);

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
// ("k<edge>@<t>", t: how far along it, 0–1; on a divided road both carriageways, "k1@0.4|k2@0.6"), one partway
// along a street of yours ("S3:2@<t>": on its stretch from point 2 to 3), or null.
// ramp: a ramp's point, which may join a highway partway along (one carriageway: the nearest).
export function snapPoint(pt, opened = [], ramp = false) {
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
  // Partway along a stretch of a street of yours (not a ramp's).
  let mine = null;
  for (const p of opened) {
    if (p.type === 'ramp' || ramp) continue;
    for (let j = 1; j < p.points.length; j++) {
      const [a, b] = [p.points[j - 1], p.points[j]];
      const dx = (b[0] - a[0]) * KX;
      const dy = (b[1] - a[1]) * KY;
      const len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const u = Math.max(0, Math.min(1, (((pt[0] - a[0]) * KX) * dx + ((pt[1] - a[1]) * KY) * dy) / len2));
      const at = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      const d = metres(pt, at);
      if (d <= SNAP_M && u > 0.001 && u < 0.999 && (!mine || d < mine.d)) mine = { d, join: `${p.id}:${j - 1}@${u.toFixed(5)}`, at };
    }
  }
  // Partway along a block (never a motorway, but for a ramp: those are crossed over).
  const onSeg = (p, max) => {
    let near = null;
    for (const [a, b, na, nb, name, cls, k, m0, total] of around(baseNow.segs, p[0], p[1])) {
      if ((cls === 'motorway' && !ramp) || !total) continue;
      const dx = (b[0] - a[0]) * KX;
      const dy = (b[1] - a[1]) * KY;
      const len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const u = Math.max(0, Math.min(1, (((p[0] - a[0]) * KX) * dx + ((p[1] - a[1]) * KY) * dy) / len2));
      const at = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      const d = metres(p, at);
      const t = (m0 + u * Math.sqrt(len2)) / total;
      if (d <= max && t > 0.001 && t < 0.999 && (!near || d < near.d)) near = { d, at, k, t, na, nb, name, cls, dir: [dx, dy] };
    }
    return near;
  };
  const one = onSeg(pt, SNAP_M);
  if (mine && (!one || mine.d <= one.d)) return mine;
  if (!one) return null;
  let join = `k${one.k}@${one.t.toFixed(5)}`;
  // A divided road: the other carriageway (same name, not the same one going on) across the median, joined too.
  if (one.cls === 'motorway') return { d: one.d, join, at: one.at, motorway: { name: one.name === 'a street' ? '' : one.name, dir: one.dir } };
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
  const ramp = plan.type === 'ramp';
  // (a ramp's points between its ends only shape it: it bridges what it passes over)
  const snaps = plan.points.map((pt, i) => (ramp && i > 0 && i < plan.points.length - 1 ? null : snapPoint(pt, others, ramp)));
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
  if (baseNow && !ramp) {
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
          const on = `${p.id}:${j - 1}@`; // (a junction partway along this stretch)
          if ([joins[i - 1], joins[i]].some((x) => x === ka || x === kb || (typeof x === 'string' && x.startsWith(on))) || seen.has(p.id)) continue;
          if (cross(a, b, p.points[j - 1], p.points[j])) { seen.add(p.id); problems.push(`It crosses ${p.name} without a junction: put a point where they meet`); }
        }
      }
    }
  }
  const joined = joins.filter((j) => j !== null).length;
  if (ll.length >= 2 && !joined) problems.push('It must join a street at one end at least');
  if (ramp && ll.length >= 2) {
    if (joins[0] === null || joins.at(-1) === null) problems.push('A ramp must join a road at both ends');
    // Where it joins a highway, it runs the way the highway's traffic does (its first and last stretches).
    snaps.forEach((s, i) => {
      if (!s?.motorway) return;
      const [a, b] = i === 0 ? [ll[0], ll[1]] : [ll.at(-2), ll.at(-1)];
      const [ux, uy] = [(b[0] - a[0]) * KX, (b[1] - a[1]) * KY];
      const [vx, vy] = s.motorway.dir;
      if ((ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1) < 0.2) {
        problems.push(`It must meet ${s.motorway.name || 'the highway'} running the same way as its traffic (${i === 0 ? 'leave it going' : 'merge going'} its way)`);
      }
    });
  }
  const lengthKm = m / 1000;
  const cost = lengthKm * K.perKm;
  const days = STREET_SETUP_DAYS + lengthKm * K.daysPerKm;
  return { ll, joins, lengthKm, cost, days, problems, joined };
}

// A stretch of one named road between two points on it (widenings, bus lanes, transit-only streets, signal priority):
// ok(k), the blocks it may use; what, the kind of road for the problem text. {main (its blocks in order from the
// first point), fwd (each driven along a->b going from the first point to the second), other (a divided road: the
// other carriageway's one-way blocks beside it, Map edge -> 1 if it runs from the first point to the second), ll (its
// line), name, kA, problems}.
function roadStretch(points, ok, what) {
  const { E, lines, adj } = baseNow;
  // The pieces of road a point may pick: those that may be used within SNAP_M, the nearest on each edge.
  const near = (p) => {
    const out = new Map();
    for (const [a, b, , , , , k] of around(baseNow.segs, p[0], p[1])) {
      if (!ok(k)) continue;
      const dx = (b[0] - a[0]) * KX;
      const dy = (b[1] - a[1]) * KY;
      const u = Math.max(0, Math.min(1, (((p[0] - a[0]) * KX) * dx + ((p[1] - a[1]) * KY) * dy) / (dx * dx + dy * dy || 1)));
      const d = metres(p, [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
      if (d <= SNAP_M && d < (out.get(k) ?? Infinity)) out.set(k, d);
    }
    return [...out].sort((x, y) => x[1] - y[1]);
  };
  if (points.length < 2) return { problems: [] };
  const [cA, cB] = points.slice(0, 2).map(near);
  if (!cA.length || !cB.length) return { problems: [`Both ends must be on ${what}`] };
  // Both ends on one road where they can be (a point at a corner is near the cross street too).
  let pair = [cA[0][0], cB[0][0]];
  let bestD = Infinity;
  for (const [ka, da] of cA) for (const [kb, db] of cB) if (E.name[ka] && E.name[ka] === E.name[kb] && da + db < bestD) { bestD = da + db; pair = [ka, kb]; }
  const [kA, kB] = pair;
  const nameIdx = E.name[kA];
  const name = baseNow.names[nameIdx] || '';
  if (!name || E.name[kB] !== nameIdx) return { problems: ['Both ends must be on the same named road'] };
  // Block by block along the road (either way along a one-way piece: its other carriageway is taken in below).
  const dist = new Map();
  const via = new Map();
  const heap = [];
  for (const n of [E.a[kA], E.b[kA]]) { dist.set(n, 0); heap.push([0, n]); }
  const goal = new Set([E.a[kB], E.b[kB]]);
  let end = null;
  while (heap.length) {
    heap.sort((x, y) => y[0] - x[0]);
    const [d, n] = heap.pop();
    if (d > dist.get(n)) continue;
    if (goal.has(n)) { end = n; break; }
    if (d > 30000) break;
    for (const k of adj.get(n) ?? []) {
      if (E.name[k] !== nameIdx || !ok(k) || k === kA) continue;
      const m = E.a[k] === n ? E.b[k] : E.a[k];
      const c = d + E.len[k];
      if (c < (dist.get(m) ?? Infinity)) { dist.set(m, c); via.set(m, k); heap.push([c, m]); }
    }
  }
  if (end === null) return { name, problems: [`${name} does not run on unbroken between the two ends`] };
  const path = [];
  for (let n = end; via.has(n); n = E.a[via.get(n)] === n ? E.b[via.get(n)] : E.a[via.get(n)]) path.unshift(via.get(n));
  const main = [kA, ...path.filter((k) => k !== kA && k !== kB), ...(kA !== kB ? [kB] : [])];
  // Its line, block after block (and which way each block is driven going along it).
  let node = main.length > 1 ? (E.a[main[0]] === E.a[main[1]] || E.a[main[0]] === E.b[main[1]] ? E.b[main[0]] : E.a[main[0]]) : E.a[main[0]];
  const ll = [];
  const fwd = [];
  for (const k of main) {
    fwd.push(E.a[k] === node ? 1 : 0);
    const pts = E.a[k] === node ? lines[k] : lines[k].slice().reverse();
    ll.push(...(ll.length ? pts.slice(1) : pts));
    node = E.a[k] === node ? E.b[k] : E.a[k];
  }
  // A divided road: the other carriageway's one-way blocks beside it, running the other way.
  const other = new Map();
  main.forEach((k, i) => {
    if (!E.oneway[k]) return;
    const p = lines[k];
    const mid = p[Math.floor(p.length / 2)];
    const ux = (p.at(-1)[0] - p[0][0]) * KX;
    const uy = (p.at(-1)[1] - p[0][1]) * KY;
    for (const [a, b, , , , , k2] of around(baseNow.segs, mid[0], mid[1])) {
      if (main.includes(k2) || other.has(k2) || E.name[k2] !== nameIdx || !E.oneway[k2] || !ok(k2)) continue;
      const vx = (b[0] - a[0]) * KX;
      const vy = (b[1] - a[1]) * KY;
      const dot = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1);
      if (dot < -0.8 && ll.some((q) => metres(q, a) < 60)) other.set(k2, fwd[i] ? 0 : 1);
    }
  });
  return { main, fwd, other, ll, name, kA, problems: [] };
}

// A widening (M7 stage 1 part 2): a plan of kind 'street', type 'widen', whose two points pick the ends of a stretch of
// one road (any class but local). The stretch runs block by block along that road between them, and on a divided
// road takes in the other carriageway too. opened: widenings already open ({opened: {edges}}), for the lanes now.
// {ll (the stretch's line), joins (none), edges, name, cls, lengthKm, laneKm, lanes (most each way now), cost, days,
// problems, joined}.
export function evaluateWiden(plan, opened = []) {
  const none = { ll: plan.points.slice(), joins: plan.points.map(() => null), edges: [], name: '', cls: null, lengthKm: 0, laneKm: 0,
    lanes: 0, cost: 0, days: 0, problems: [], joined: 0 };
  if (!baseNow) return none;
  const { E, classes } = baseNow;
  const st = roadStretch(plan.points, (k) => WIDEN[classes[E.cls[k]]] !== undefined,
    'a road that can be widened (a highway, arterial or collector, not a local street)');
  if (!st.main) return { ...none, name: st.name ?? '', problems: st.problems };
  const { main, ll, name, kA } = st;
  const edges = new Set([...main, ...st.other.keys()]);
  // Lanes now (the city's and widenings open), what it costs.
  const extra = new Map();
  for (const q of opened) for (const k of q.opened?.edges ?? []) extra.set(k, (extra.get(k) ?? 0) + 1);
  let lengthM = 0;
  let laneKm = 0;
  let cost = 0;
  let lanes = 0;
  let full = 0;
  let worst = 'tertiary';
  const order = Object.keys(WIDEN);
  for (const k of edges) {
    const now = E.lanes[k] + (extra.get(k) ?? 0);
    lanes = Math.max(lanes, now);
    if (main.includes(k)) lengthM += E.len[k];
    if (now >= MAX_LANES) { full++; continue; }
    const cls = classes[E.cls[k]];
    if (order.indexOf(cls) < order.indexOf(worst)) worst = cls;
    const km = (E.len[k] / 1000) * (E.oneway[k] ? 1 : 2);
    laneKm += km;
    cost += km * WIDEN[cls].perLaneKm;
  }
  const problems = full === edges.size ? [`${name} already has ${MAX_LANES} lanes each way there`] : [];
  const lengthKm = lengthM / 1000;
  return { ll, joins: ll.map(() => null), edges: [...edges], name, cls: classes[E.cls[kA]], lengthKm, laneKm, lanes, cost,
    days: STREET_SETUP_DAYS + lengthKm * WIDEN[worst].daysPerKm, problems, joined: 2 };
}

// A one-click interchange (M7 stage 1 part 2): where a highway crosses a road without one (pt: near the crossing),
// the ramps of a diamond (an off-ramp and an on-ramp each way, straight to the road) or a parclo (each way, an off-ramp
// and a loop on-ramp, both on the side before the road). Each ramp is a plan of its own, to edit and build like any
// street: [{name, points}] or {error}. Positions are laid out in metres along the highway and out from it, from where
// each carriageway crosses the road.
export function interchangeRamps(pt, style) {
  if (!baseNow) return { error: 'The city’s streets are still loading' };
  const near = around(baseNow.segs, pt[0], pt[1]).map(([a, b, , , name, cls, k]) => {
    const dx = (b[0] - a[0]) * KX;
    const dy = (b[1] - a[1]) * KY;
    const L = Math.hypot(dx, dy) || 1;
    const px = (pt[0] - a[0]) * KX;
    const py = (pt[1] - a[1]) * KY;
    const u = Math.max(0, Math.min(1, (px * dx + py * dy) / (L * L)));
    return { a: [a[0] * KX, a[1] * KY], u: [dx / L, dy / L], d: Math.hypot(px - u * dx, py - u * dy), name, cls, k };
  }).filter((s) => s.d < 120);
  const hw = near.filter((s) => s.cls === 'motorway').sort((x, y) => x.d - y.d);
  if (!hw.length) return { error: 'Click where a highway crosses a road' };
  const u = hw[0].u;
  const road = near.filter((s) => s.cls !== 'motorway' && s.cls !== 'trail' && Math.abs(s.u[0] * u[0] + s.u[1] * u[1]) < 0.6).sort((x, y) => x.d - y.d)[0];
  if (!road) return { error: `Click where ${hw[0].name || 'the highway'} crosses a road` };
  // Where the road's line meets each carriageway's line (the nearest piece running each way).
  const meet = (s) => {
    const [ax, ay] = road.a;
    const [rx, ry] = road.u;
    const den = rx * s.u[1] - ry * s.u[0];
    if (Math.abs(den) < 1e-6) return null;
    const t = ((s.a[0] - ax) * s.u[1] - (s.a[1] - ay) * s.u[0]) / den;
    return [ax + rx * t, ay + ry * t];
  };
  const fwd = hw.find((s) => s.u[0] * u[0] + s.u[1] * u[1] > 0.8);
  const back = hw.find((s) => s.u[0] * u[0] + s.u[1] * u[1] < -0.8);
  if (!fwd || !back) return { error: `${hw[0].name || 'The highway'} must have a carriageway each way there` };
  const ways = [[fwd, 1], [back, -1]].map(([s, sign]) => ({ s, at: meet(s), dir: [u[0] * sign, u[1] * sign] }));
  if (ways.some((w) => !w.at)) return { error: 'Click where the highway crosses the road' };
  const C = [(ways[0].at[0] + ways[1].at[0]) / 2, (ways[0].at[1] + ways[1].at[1]) / 2];
  const hwName = hw.find((s) => s.name && s.name !== 'a street')?.name ?? 'Highway';
  const roadName = road.name && road.name !== 'a street' ? road.name : 'the road';
  const bearing = (d) => ['eastbound', 'northbound', 'westbound', 'southbound'][Math.round((Math.atan2(d[1], d[0]) / (Math.PI / 2)) + 4) % 4];
  const out = [];
  for (const w of ways) {
    const [dx, dy] = w.dir;
    const n = [-dy, dx]; // left of this way's traffic
    const b0 = (w.at[0] - C[0]) * n[0] + (w.at[1] - C[1]) * n[1]; // the carriageway, out from the middle
    const side = Math.sign(b0) || -1; // (to the right: driving on the right)
    // The road at b out from the middle, along this way: (along, out) → lon/lat.
    const vn = road.u[0] * n[0] + road.u[1] * n[1];
    const roadAt = (b) => (b - 0) / (vn || 1e-6);
    const P = (a, b) => [(C[0] + dx * a + n[0] * b) / KX, (C[1] + dy * a + n[1] * b) / KY].map((x) => +x.toFixed(6));
    const onRoad = (off) => { const b = b0 + side * off; const t = roadAt(b); return P(t * (road.u[0] * dx + road.u[1] * dy), b); };
    const a0 = (off) => roadAt(b0 + side * off) * (road.u[0] * dx + road.u[1] * dy); // the road's place along the highway there
    const tag = `${bearing(w.dir)}`;
    if (style === 'diamond') {
      out.push({ name: `${hwName} at ${roadName}: ${tag} off-ramp`, points: [P(-450, b0), P(-180, b0 + side * 45), onRoad(55)] });
      out.push({ name: `${hwName} at ${roadName}: ${tag} on-ramp`, points: [onRoad(55), P(180, b0 + side * 45), P(450, b0)] });
    } else {
      // Off-ramp out wide, then the loop inside it: from the road it turns off the far way and around to merge.
      const L = (a, off) => P(a0(off) + a, b0 + side * off);
      out.push({ name: `${hwName} at ${roadName}: ${tag} off-ramp`, points: [P(-500, b0), L(-240, 140), L(-75, 185), onRoad(185)] });
      out.push({ name: `${hwName} at ${roadName}: ${tag} loop on-ramp`, points: [onRoad(80), L(-36, 114), L(-114, 114), L(-114, 36), L(-25, 0)] });
    }
  }
  return out;
}

// A grade separation (M7 stage 1 part 2): a plan of kind 'street', type 'grade', at a signalled junction (its one point),
// whose through road (plan.through, a street name; the junction's biggest road if not given) is taken over or under
// it: that road's traffic no longer stops at the junction's signal. opened: grade separations already open.
// {ll (the through road 150 m each side, where the work is), at, roads (the names it may take), through, cost, days,
// lengthKm, problems, joins, joined}.
export const GRADE = { cost: 60e6, days: 56 }; // (two years of 28 days)
export function evaluateGrade(plan, opened = []) {
  const pt = plan.points[0];
  const none = { ll: pt ? [pt] : [], joins: pt ? [null] : [], at: pt ?? null, roads: [], through: null, cost: 0, days: 0, lengthKm: 0, problems: [], joined: 0 };
  if (!pt || !baseNow || !sigNodes) return none;
  let sig = null;
  for (const p of around(sigNodes, pt[0], pt[1])) {
    const d = metres(pt, p);
    if (d <= 40 && (!sig || d < sig.d)) sig = { d, p };
  }
  if (!sig) return { ...none, problems: ['Click a junction with traffic signals'] };
  // The junction's nodes near the signal (a divided road meets it at two or more), its roads and their names.
  const { E, classes, lines, adj } = baseNow;
  const order = Object.keys(WIDEN);
  const named = (n) => new Set((adj.get(n) ?? []).filter((k) => order.includes(classes[E.cls[k]]) && E.name[k]).map((k) => E.name[k])).size;
  const near = around(baseNow.nodes, sig.p[0], sig.p[1]).filter(([n, lon, lat]) => metres(sig.p, [lon, lat]) < 45 && named(n) >= 2);
  if (!near.length) return { ...none, at: sig.p, ll: [sig.p], problems: ['It must be where two roads (not local streets) cross'] };
  const best = { at: [near.reduce((t, x) => t + x[1], 0) / near.length, near.reduce((t, x) => t + x[2], 0) / near.length] };
  const nodes = near.map(([n]) => n);
  const roads = new Map(); // name → [class rank, lanes, its longest edge out of the junction, node]
  for (const n of nodes) for (const k of adj.get(n) ?? []) {
    const name = baseNow.names[E.name[k]];
    const rank = order.indexOf(classes[E.cls[k]]);
    if (!name || rank < 0) continue;
    const r = roads.get(name);
    if (!r) roads.set(name, [rank, E.lanes[k], k, n]);
    else roads.set(name, [Math.min(r[0], rank), Math.max(r[1], E.lanes[k]), E.len[k] > E.len[r[2]] ? k : r[2], E.len[k] > E.len[r[2]] ? n : r[3]]); // (not the link between a divided road's halves)
  }
  const names = [...roads].sort((a, b) => a[1][0] - b[1][0] || b[1][1] - a[1][1]).map(([nm]) => nm);
  if (names.length < 2) return { ...none, at: best.at, ll: [best.at], roads: names, problems: ['It must be where two roads (not local streets) cross'] };
  const through = names.includes(plan.through) ? plan.through : names[0];
  const [, , k, n] = roads.get(through);
  const pts = E.a[k] === n ? lines[k] : lines[k].slice().reverse();
  const far = pts.find((p) => metres(p, best.at) > 40) ?? pts.at(-1);
  const L = metres(far, best.at) || 1;
  const u = [(far[0] - best.at[0]) / L, (far[1] - best.at[1]) / L]; // degrees per metre, along it
  const ll = [[best.at[0] - u[0] * 150, best.at[1] - u[1] * 150], best.at, [best.at[0] + u[0] * 150, best.at[1] + u[1] * 150]];
  const problems = opened.some((q) => q.points[0] && metres(q.points[0], best.at) < 40) ? ['This junction is already separated'] : [];
  return { ll, joins: ll.map(() => null), at: best.at, roads: names, through, cross: names.filter((x) => x !== through),
    cost: GRADE.cost, days: GRADE.days, lengthKm: 0.3, problems, joined: 1 };
}

// A stretch's line (traffic relief contracts' "ways": edge × 2, + 1 driven from its b end), [[lon, lat]]; [] before
// the city's streets have loaded. (City edges only: a piece of one split by a street of yours is its whole edge.)
export function waysLine(ways) {
  if (!baseNow) return [];
  const out = [];
  for (const w of ways) {
    const pts = baseNow.lines[w >> 1];
    if (!pts) continue;
    const p = w & 1 ? pts.slice().reverse() : pts;
    out.push(...(out.length ? p.slice(1) : p));
  }
  return out;
}

// Bus lanes, transit-only streets and signal priority (M7 stage 2): plans of kind 'street', types 'buslane',
// 'transit' and 'priority', whose two points pick a stretch of one road as a widening's do (any street but highways).
// A bus lane runs both ways or one (plan.way: 'both', 'with' from the first point to the second, 'against'), in the
// curb traffic lane (cars lose it) or the parking lane (plan.lane: 'curb' | 'parking'), all day or in the weekday rush
// hours (plan.hours: 'all' | 'rush'). Paint and signs: built overnight.
export const LANE_WORK = {
  buslane: { perKm: 1e6, days: 1 }, // a km of lane one way
  transit: { perKm: 2e6, days: 2 }, // a km of street (signs, turn bans, curbs at the ends)
  priority: { perSignal: 50e3, days: 1 }, // transit detectors and new signal timing
};
const LANE_CLASSES = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential']);
const laneRoad = (k) => LANE_CLASSES.has(baseNow.classes[baseNow.E.cls[k]]);
const LANE_ROAD_TEXT = 'a street (not a highway)';

// {ll, joins, edges (the stretch's blocks, both carriageways), ways ([edge, 1 along a->b | 0 against] the lane takes),
// name, lengthKm, laneKm, cost, days, problems, joined, skipped (blocks left out and why)}. opened: bus lanes open.
export function evaluateBusLane(plan, opened = []) {
  const none = { ll: plan.points.slice(), joins: plan.points.map(() => null), edges: [], ways: [], name: '', lengthKm: 0, laneKm: 0,
    cost: 0, days: 0, problems: [], joined: 0, skipped: [] };
  if (!baseNow) return none;
  const { E } = baseNow;
  const st = roadStretch(plan.points, laneRoad, LANE_ROAD_TEXT);
  if (!st.main) return { ...none, name: st.name ?? '', problems: st.problems };
  // Each way along each block: [edge, 1 along a->b, 1 from the first point to the second].
  const all = [];
  st.main.forEach((k, i) => {
    if (E.oneway[k]) all.push([k, 1, st.fwd[i]]);
    else all.push([k, st.fwd[i], 1], [k, 1 - st.fwd[i], 0]);
  });
  for (const [k, w] of st.other) all.push([k, 1, w]);
  const way = plan.way ?? 'both';
  const have = new Set();
  for (const q of opened) for (const [k, f] of q.opened?.ways ?? []) have.add(2 * k + (f ? 0 : 1));
  const ways = [];
  const skip = { lane: 0, park: 0, have: 0 };
  let m = 0;
  for (const [k, f, w] of all) {
    if (way !== 'both' && w !== (way === 'with' ? 1 : 0)) continue;
    const h = E.busHrs?.[k] ?? 0;
    const real = f ? h & 15 : (h >> 4) & 15;
    if (have.has(2 * k + (f ? 0 : 1)) || real === 15) { skip.have++; continue; }
    if (plan.lane === 'parking') {
      const curb = E.curb?.[k] ?? 10;
      if (!(f ? curb & 3 : (curb >> 2) & 3)) { skip.park++; continue; }
    } else if (((f ? E.lanesF?.[k] : E.lanesB?.[k]) || E.lanes[k]) < 2) { skip.lane++; continue; }
    ways.push([k, f]);
    m += E.len[k];
  }
  const skipped = [skip.lane && `${skip.lane} with one lane that way (a parking lane or a transit-only street can be used there)`,
    skip.park && `${skip.park} with no parking on that side`, skip.have && `${skip.have} with a bus lane already`].filter(Boolean);
  const lengthKm = st.main.reduce((t, k) => t + E.len[k], 0) / 1000;
  const laneKm = m / 1000;
  return { ll: st.ll, joins: st.ll.map(() => null), edges: [...st.main, ...st.other.keys()], ways, name: st.name, lengthKm, laneKm,
    cost: laneKm * LANE_WORK.buslane.perKm, days: LANE_WORK.buslane.days,
    problems: ways.length ? [] : [`No block here can take a bus lane${skipped.length ? `: ${skipped.join(', ')}` : ''}`], joined: 2, skipped };
}

// A transit-only street: cars may cross it, and drive a block of it only to reach a place on it; buses and streetcars
// run free of traffic both ways all day.
export function evaluateTransitOnly(plan) {
  const none = { ll: plan.points.slice(), joins: plan.points.map(() => null), edges: [], name: '', lengthKm: 0, cost: 0, days: 0,
    problems: [], joined: 0 };
  if (!baseNow) return none;
  const st = roadStretch(plan.points, laneRoad, LANE_ROAD_TEXT);
  if (!st.main) return { ...none, name: st.name ?? '', problems: st.problems };
  const lengthKm = st.main.reduce((t, k) => t + baseNow.E.len[k], 0) / 1000;
  return { ll: st.ll, joins: st.ll.map(() => null), edges: [...st.main, ...st.other.keys()], name: st.name, lengthKm,
    cost: lengthKm * LANE_WORK.transit.perKm, days: LANE_WORK.transit.days, problems: [], joined: 2 };
}

// Signal priority along a stretch: its signals (those within 30 m of the road, one per junction) wait buses and
// streetcars on it half as long; the crossing roads' traffic waits a little longer (transit.js carPriority).
export function evaluatePriority(plan) {
  const none = { ll: plan.points.slice(), joins: plan.points.map(() => null), edges: [], name: '', lengthKm: 0, signals: 0, cost: 0,
    days: 0, problems: [], joined: 0 };
  if (!baseNow || !sigNodes) return none;
  const st = roadStretch(plan.points, laneRoad, LANE_ROAD_TEXT);
  if (!st.main) return { ...none, name: st.name ?? '', problems: st.problems };
  const found = [];
  for (let i = 1; i < st.ll.length; i++) {
    const [a, b] = [st.ll[i - 1], st.ll[i]];
    const n = Math.max(1, Math.ceil(metres(a, b) / 25));
    for (let j = 0; j <= n; j++) {
      const p = [a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n];
      for (const q of around(sigNodes, p[0], p[1])) if (metres(p, q) < 30 && !found.some((x) => metres(x, q) < 45)) found.push(q);
    }
  }
  const lengthKm = st.main.reduce((t, k) => t + baseNow.E.len[k], 0) / 1000;
  return { ll: st.ll, joins: st.ll.map(() => null), edges: [...st.main, ...st.other.keys()], name: st.name, lengthKm, signals: found.length,
    cost: found.length * LANE_WORK.priority.perSignal, days: LANE_WORK.priority.days,
    problems: found.length ? [] : [`There are no traffic signals on ${st.name} between the two ends`], joined: 2 };
}

// Bike lanes, car-free streets and bike parking (M7 stage 3). A bike lane runs both ways or one (plan.way, as a bus
// lane's), painted (fitted in: no lane taken) or protected (plan.bike: 'painted' | 'protected'); a protected lane takes
// a traffic lane (a road diet: cars lose it) or the parking (plan.take: 'traffic' | 'parking'). A car-free street:
// a pedestrian street (cyclists walk their bikes) or a cycling street (plan.who: 'walk' | 'bike'); cars drive a block
// of it only to reach a place on it, buses and streetcars keep running on it. Bike parking: one point; at a station
// (rail, LRT, GO or a streetcar stop, within BIKE_PARK.stationM), a bike station riders can leave their bikes at and
// take transit from (bike and ride); anywhere else, racks that make cycling there more likely.
LANE_WORK.bikelane = { painted: { perKm: 0.2e6, days: 1 }, protected: { perKm: 1.5e6, days: 7 } }; // a km of lane one way
LANE_WORK.carfree = { perKm: 3e6, days: 7 }; // a km of street: paving, planters, signs, loading bays
export const BIKE_PARK = { station: { cost: 1.5e6, days: 14, spaces: 200 }, place: { cost: 0.1e6, days: 1, spaces: 40 }, stationM: 150 };
let parkStations = []; // [{id, name, lon, lat}] (main.js setBikeParkStations)
export const setBikeParkStations = (list) => { parkStations = list; };

export function evaluateBikeLane(plan, opened = []) {
  const none = { ll: plan.points.slice(), joins: plan.points.map(() => null), edges: [], ways: [], name: '', lengthKm: 0, laneKm: 0,
    cost: 0, days: 0, problems: [], joined: 0, skipped: [] };
  if (!baseNow) return none;
  const { E } = baseNow;
  const st = roadStretch(plan.points, laneRoad, LANE_ROAD_TEXT);
  if (!st.main) return { ...none, name: st.name ?? '', problems: st.problems };
  const all = [];
  st.main.forEach((k, i) => {
    if (E.oneway[k]) all.push([k, 1, st.fwd[i]]);
    else all.push([k, st.fwd[i], 1], [k, 1 - st.fwd[i], 0]);
  });
  for (const [k, w] of st.other) all.push([k, 1, w]);
  const way = plan.way ?? 'both';
  const want = plan.bike === 'protected' ? 3 : 2;
  const have = new Map();
  for (const q of opened) for (const [k, f] of q.opened?.ways ?? []) have.set(2 * k + (f ? 0 : 1), Math.max(have.get(2 * k + (f ? 0 : 1)) ?? 0, q.bike === 'protected' ? 3 : 2));
  const ways = [];
  const skip = { lane: 0, park: 0, have: 0 };
  let m = 0;
  for (const [k, f, w] of all) {
    if (way !== 'both' && w !== (way === 'with' ? 1 : 0)) continue;
    if (Math.max(E.bike?.[k] ?? 0, have.get(2 * k + (f ? 0 : 1)) ?? 0) >= want) { skip.have++; continue; }
    if (want === 3 && plan.take === 'parking') {
      const curb = E.curb?.[k] ?? 10;
      if (!(f ? curb & 3 : (curb >> 2) & 3)) { skip.park++; continue; }
    } else if (want === 3 && ((f ? E.lanesF?.[k] : E.lanesB?.[k]) || E.lanes[k]) < 2) { skip.lane++; continue; }
    ways.push([k, f]);
    m += E.len[k];
  }
  const skipped = [skip.lane && `${skip.lane} with one lane that way (the parking can be used there, or a painted lane)`,
    skip.park && `${skip.park} with no parking on that side`, skip.have && `${skip.have} with as good a bike lane already`].filter(Boolean);
  const lengthKm = st.main.reduce((t, k) => t + E.len[k], 0) / 1000;
  const laneKm = m / 1000;
  const work = LANE_WORK.bikelane[want === 3 ? 'protected' : 'painted'];
  return { ll: st.ll, joins: st.ll.map(() => null), edges: [...st.main, ...st.other.keys()], ways, name: st.name, lengthKm, laneKm,
    cost: laneKm * work.perKm, days: work.days,
    problems: ways.length ? [] : [`No block here can take this bike lane${skipped.length ? `: ${skipped.join(', ')}` : ''}`], joined: 2, skipped };
}

export function evaluateCarFree(plan) {
  const none = { ll: plan.points.slice(), joins: plan.points.map(() => null), edges: [], name: '', lengthKm: 0, cost: 0, days: 0,
    problems: [], joined: 0 };
  if (!baseNow) return none;
  const st = roadStretch(plan.points, laneRoad, LANE_ROAD_TEXT);
  if (!st.main) return { ...none, name: st.name ?? '', problems: st.problems };
  const lengthKm = st.main.reduce((t, k) => t + baseNow.E.len[k], 0) / 1000;
  return { ll: st.ll, joins: st.ll.map(() => null), edges: [...st.main, ...st.other.keys()], name: st.name, lengthKm,
    cost: lengthKm * LANE_WORK.carfree.perKm, days: LANE_WORK.carfree.days, problems: [], joined: 2 };
}

export function evaluateBikePark(plan, opened = []) {
  const pt = plan.points[0];
  const none = { ll: pt ? [pt] : [], joins: pt ? [null] : [], at: pt ?? null, station: null, name: '', spaces: 0, cost: 0, days: 0,
    lengthKm: 0, problems: [], joined: 0 };
  if (!pt) return none;
  let st = null;
  for (const s of parkStations) {
    const d = metres(pt, [s.lon, s.lat]);
    if (d <= BIKE_PARK.stationM && (!st || d < st.d)) st = { d, s };
  }
  // Bike parking of yours there already: this adds its spaces to it.
  const kind = st ? BIKE_PARK.station : BIKE_PARK.place;
  const same = opened.filter((q) => (st ? q.opened?.station === st.s.id : q.opened && !q.opened.station && metres(q.opened.at, pt) < 60));
  const at = st ? [st.s.lon, st.s.lat] : same[0]?.opened.at ?? pt;
  return { ...none, ll: [at], at, station: st ? st.s.id : null, name: st ? st.s.name : '', spaces: kind.spaces, cost: kind.cost, days: kind.days,
    more: same.length * kind.spaces, joined: 1 };
}

// Kinds that pick a stretch of one road with two points.
export const STRETCH_TYPES = new Set(['widen', 'buslane', 'transit', 'priority', 'bikelane', 'carfree']);

// Any street plan: a widening, or a street (opened: your plans open, of both sorts).
export const NOT_STREETS = new Set(['widen', 'grade', 'buslane', 'transit', 'priority', 'bikelane', 'carfree', 'bikepark']); // plans of kind 'street' that build no street
export const evaluateStreetPlan = (plan, opened = []) => (plan.type === 'widen' ? evaluateWiden(plan, opened.filter((q) => q.type === 'widen'))
  : plan.type === 'grade' ? evaluateGrade(plan, opened.filter((q) => q.type === 'grade'))
    : plan.type === 'buslane' ? evaluateBusLane(plan, opened.filter((q) => q.type === 'buslane'))
      : plan.type === 'transit' ? evaluateTransitOnly(plan)
        : plan.type === 'priority' ? evaluatePriority(plan)
          : plan.type === 'bikelane' ? evaluateBikeLane(plan, opened.filter((q) => q.type === 'bikelane'))
            : plan.type === 'carfree' ? evaluateCarFree(plan)
              : plan.type === 'bikepark' ? evaluateBikePark(plan, opened.filter((q) => q.type === 'bikepark'))
                : evaluateStreet(plan, opened.filter((q) => !NOT_STREETS.has(q.type))));

// A street is built in one phase.
export const streetPhases = (plan, ev, name = plan.name || `New street ${plan.ref}`) => [{ p: 0, from: name, to: '', cost: ev.cost, days: ev.days,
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
  .map((p) => (p.type === 'widen' ? { id: p.id, type: 'widen', edges: p.opened.edges }
    : p.type === 'grade' ? { id: p.id, type: 'grade', lon: p.points[0][0], lat: p.points[0][1], through: p.opened.through }
    : p.type === 'buslane' ? { id: p.id, type: 'buslane', ways: p.opened.ways, lane: p.lane ?? 'curb', hours: p.hours ?? 'all' }
    : p.type === 'transit' || p.type === 'priority' ? { id: p.id, type: p.type, edges: p.opened.edges }
    : p.type === 'bikelane' ? { id: p.id, type: 'bikelane', ways: p.opened.ways, bike: p.bike ?? 'painted', lane: p.take ?? 'traffic' }
    : p.type === 'carfree' ? { id: p.id, type: 'carfree', edges: p.opened.edges, who: p.who ?? 'walk' }
    : p.type === 'bikepark' ? null
    : { id: p.id, type: p.type, name: p.name || `New street ${p.ref}`, pts: p.points, joins: p.opened.joins })).filter(Boolean);

// Km of protected bike lane and trail to clear of snow in winter (finance setting): the city's, and yours open
// (protected lanes, cycling streets, paths).
let baseClear = null;
export function clearableKm(opened) {
  if (!baseNow) return 0;
  const { E } = baseNow;
  if (baseClear === null) { baseClear = 0; for (let k = 0; k < E.a.length; k++) if (E.bike[k] >= 3) baseClear += E.len[k]; }
  let m = baseClear;
  for (const p of opened) {
    if (p.type === 'bikelane' && p.bike === 'protected') for (const [k] of p.opened.ways ?? []) m += E.len[k] ?? 0;
    else if (p.type === 'carfree' && p.who === 'bike') for (const k of p.opened.edges ?? []) m += E.len[k] ?? 0;
    else if (p.type === 'path') for (let i = 1; i < p.points.length; i++) m += metres(p.points[i - 1], p.points[i]);
  }
  return m / 1000;
}

// Your open bike parking for the worker (travel.js setBikeParks): [{id, lon, lat, stop: the station's id or null, spaces}].
export const bikeParksForSim = (opened) => opened.filter((p) => p.type === 'bikepark')
  .map((p) => ({ id: p.id, lon: p.opened.at[0], lat: p.opened.at[1], stop: p.opened.station, spaces: BIKE_PARK[p.opened.station ? 'station' : 'place'].spaces }));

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
