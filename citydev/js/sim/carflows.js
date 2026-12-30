// What the map needs to draw cars (map/cars.js): the simulated roads one way at a time, with their traffic lanes and
// the signal at their far end, and how many cars an hour use each. The cars drawn are for show: nothing comes back.
import { edgeSection, LANE_M, section } from '../map/section.js';
import { drawnLanes } from './buslanes.js';
import { edgeCoords } from './playerstreets.js';
import { insideOf, joinHalves, joinRamps, joinStubs } from './stubs.js';
import { freeAt, phaseOf } from './transit.js';

const NEAR_M = 35; // a signal this close to a junction is the junction's (as signalPlan)
const CROSS_M = 5; // cars stop this far short of the crossing road (its crosswalk; up close at the line drawn, map/cars.js)
const MID_M = 2.5; // and of the middle of a crossing partway along a street
const LOST_SEC = 4;

// The car lanes of edge k going `fwd`: [how many, metres from the centre line to the innermost (to the right, going that way)].
// diet: lanes your bike lanes took.
function carLanes(d, fwd, diet) {
  const n = fwd ? d.f : d.b;
  const mid = (d.mid ?? 0) & (fwd ? 1 : 2) ? 1 : 0; // (streetcars have the inside lane)
  const cars = Math.max(1, n - (fwd ? d.busF : d.busB) - mid - diet);
  const shift = fwd ? d.shift : -d.shift;
  if (d.f && d.b) return [cars, (d.centre ? 1.5 : 0) + (mid + 0.5) * LANE_M + shift];
  return [cars, (mid + 0.5 - Math.max(1, n) / 2) * LANE_M + shift];
}

// roads: buildRoads's. g: their street graph (or one with more streets after them). st: the lane state. P: the signal
// plan. xy: lon, lat → metres on the map (Mercator, y south) from its anchor.
export function carWays(roads, g, st, P, xy) {
  // (a stub at a junction is part of the street it leads to, as drawn: map/lanes.js)
  const J = joinStubs(roads.E, (k) => roads.E.cls[k] >= 8 || roads.E.a[k] === roads.E.b[k]);
  const E = { ...roads.E, a: J.a, b: J.b, len: J.len };
  const whole = (k) => { while (J.into.has(k)) k = J.into.get(k)[0]; return k; };
  const lights = new Map(); // street -> the signals along it: [metres, cluster]
  for (const [k, list] of P?.edgeSig ?? []) {
    for (const [m, c] of list) { const [o, x] = J.spot(k, m); if (lights.has(o)) lights.get(o).push([x, c]); else lights.set(o, [[x, c]]); }
  }
  const arc = [];
  const edge = [];
  const inner = []; // inside a junction
  const mid = []; // beside a middle lane of yours, for streetcars
  const from = [];
  const to = [];
  const start = [0];
  const pts = [];
  const lanes = [];
  const lane0 = [];
  const kmh = [];
  const half = []; // half the road's width
  const rank = []; // its class (0 the biggest)
  const greens = []; // its light: cluster × 2 + the green its traffic goes on (−1 none)
  const signal = []; // metres to its stop line, cycle, green start, green length (seconds); a cycle of 0: none
  const at = new Map(); // node -> the streets there
  for (let k = 0; k < E.a.length; k++) {
    if (E.cls[k] >= 8 || E.a[k] === E.b[k] || J.into.has(k)) continue; // (trails; stubs)
    for (const v of [E.a[k], E.b[k]]) { if (!at.has(v)) at.set(v, []); at.get(v).push(k); }
  }
  const deg = (v) => at.get(v)?.length ?? 0;
  const wide = (k) => (E.lanes[k] || 2) * 1.65 + 1;
  const atNode = new Map(P?.nodeSig ?? []);
  const marks = [...atNode];
  for (const [k, list] of lights) {
    for (const [m, c] of list) {
      for (const [v, back] of [[E.a[k], m], [E.b[k], E.len[k] - m]]) {
        if (back >= NEAR_M || deg(v) <= 2) continue;
        if (!atNode.has(v)) atNode.set(v, c);
        marks.push([v, c]);
      }
    }
  }
  const inside = insideOf(E, deg, marks);
  // The signal a car on edge k meets as it nears node v: [metres back from v, cluster].
  const signalTo = (k, v, fwd) => {
    if (!P || inside(k)) return null;
    let best = null;
    for (const [m, c] of lights.get(k) ?? []) {
      const back = fwd ? E.len[k] - m : m;
      if (E.len[k] - back < NEAR_M && back > NEAR_M && deg(fwd ? E.a[k] : E.b[k]) > 2) continue; // (the junction behind it)
      if (!best || back < best[0]) best = [back, c];
    }
    if (best) return best;
    if (atNode.has(v)) return [0, atNode.get(v)];
    for (const o of deg(v) > 2 ? at.get(v) : []) { // (across a short piece inside the junction)
      const w = E.a[o] === v ? E.b[o] : E.a[o];
      if (o !== k && inside(o) && atNode.has(w)) return [0, atNode.get(w)];
    }
    return null;
  };
  // (a divided road's halves led each to its own side where they join into one street, as drawn)
  const added = new Map(); // street -> its stubs
  for (const [k, [o, end, same]] of J.into) { if (!added.has(o)) added.set(o, []); added.get(o).push([k, end, same]); }
  const lineOf = (k) => (added.get(k) ?? []).reduce((l, [s, end, same]) => {
    const own = same ? lineOf(s) : lineOf(s).reverse();
    return end ? [...l, ...own.slice(1)] : [...own, ...l.slice(1)];
  }, edgeCoords(g, k));
  const laid = (k) => edgeSection(E, k);
  const from0 = (k, v) => (E.a[k] === v ? lineOf(k) : lineOf(k).reverse());
  const halfLanes = (k) => { const d = laid(k); return Math.max(1, d.f || d.b) * LANE_M / 2; };
  const joins = E.lanesF ? joinHalves(E, at, from0, halfLanes, (k) => (laid(k).centre ? 1.5 : 0), roads.kx, roads.ky) : new Map();
  const ramps = E.lanesF ? joinRamps(E, at, from0, halfLanes, roads.kx, roads.ky) : new Map();
  const bends = new Map(); // half -> node -> how it is moved over there
  for (const [v, x] of [...joins, ...ramps]) for (const [k, bend] of x.halves) { if (!bends.has(k)) bends.set(k, new Map()); bends.get(k).set(v, bend); }
  roads.arcEdges.forEach((edges, a) => edges.forEach((k0, i) => {
    const k = whole(k0);
    if (i && whole(edges[i - 1]) === k) return; // (drawn with the piece before)
    const pieces = [];
    for (let j = i; j < edges.length && whole(edges[j]) === k; j++) pieces.push(j);
    const own = pieces.find((j) => edges[j] === k);
    if (own === undefined) return;
    const fwd = roads.arcFwd[a][own] === 1;
    const u = fwd ? E.a[k] : E.b[k];
    const v = fwd ? E.b[k] : E.a[k];
    if (u === v || st?.only[k] || st?.carfree[k]) return;
    const d = E.lanesF?.[k] === undefined ? { f: 1, b: 1, busF: 0, busB: 0, centre: 0, shift: 0 }
      : st ? drawnLanes(st, E, k, edgeSection(E, k)) : edgeSection(E, k);
    const [n, o] = carLanes(d, fwd, st?.diet[2 * k + (fwd ? 0 : 1)] ?? 0);
    let line = pieces.flatMap((j, n) => {
      const c = edgeCoords(g, edges[j]);
      if (roads.arcFwd[a][j] !== 1) c.reverse();
      return n ? c.slice(1) : c;
    });
    const bend = bends.get(k);
    if (bend?.has(u)) line = bend.get(u)(line);
    if (bend?.has(v)) line = bend.get(v)(line.reverse()).reverse();
    for (const [lon, lat] of line) pts.push(...xy(lon, lat));
    start.push(pts.length / 2);
    arc.push(a);
    edge.push(k);
    inner.push(inside(k) ? 1 : 0);
    from.push(u);
    to.push(v);
    lanes.push(n);
    mid.push((st?.mid[2 * k + (fwd ? 0 : 1)] ?? 0) > 1 ? 1 : 0);
    lane0.push(o);
    kmh.push(E.kmh[k] || 40);
    half.push(E.lanesF?.[k] === undefined ? wide(k) : section(d)[0].w / 2);
    rank.push(E.cls[k]);
    const s = signalTo(k, v, fwd);
    if (!s || freeAt(P, s[1], k)) { signal.push(0, 0, 0, 0); greens.push(-1); return; }
    const cross = deg(v) > 2 ? Math.max(0, ...at.get(v).filter((x) => x !== k && E.name[x] !== E.name[k]).map(wide)) : 0;
    const ph = phaseOf(P, s[1], k);
    greens.push(2 * s[1] + ph);
    signal.push(Math.max(2, E.len[k] - Math.max(s[0] + (s[0] > NEAR_M ? MID_M : 0), cross + CROSS_M)), P.C[s[1]], ph ? P.off[s[1]] + P.gMaj[s[1]] + LOST_SEC : P.off[s[1]], ph ? P.gMin[s[1]] : P.gMaj[s[1]]);
  }));
  return { n: edge.length, joins: Int32Array.from([...joins, ...ramps].flatMap(([v, x]) => (x.parts ?? x.long ? [v] : []))),
    ramps: Int32Array.from([...ramps.values()].flatMap((x) => [x.one, x.main, x.ramp, x.side])), arc: Int32Array.from(arc), greens, edge: Int32Array.from(edge), inner: Uint8Array.from(inner), mid: Uint8Array.from(mid), from: Int32Array.from(from), to: Int32Array.from(to), start: Int32Array.from(start),
    pts: Float32Array.from(pts), lanes: Uint8Array.from(lanes), lane0: Float32Array.from(lane0), kmh: Float32Array.from(kmh),
    half: Float32Array.from(half), rank: Uint8Array.from(rank), signal: Float32Array.from(signal) };
}
