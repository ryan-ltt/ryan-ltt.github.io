// Streets you build (SPEC §6.7, M7 stage 1; player's ask 2026-12-19: streets to put buses on, and road links from
// contracts). Shared by the game (costs, drawing) and the worker (the street graph).
//
// A built street joins the graph after every street it already had: the city's, then those outside it (buses'
// hub runs), then yours in the order they opened. Saved bus routes name streets by their place in that list, so
// nothing already there moves. A street is a run of points; each point is a node of its own, or joins an existing
// node (`joins[i]`: a city street node's index, or "S3:2", point 2 of your street S3, opened before it), or makes a
// junction partway along a city street ("k123@0.41": edge 123, 41% of the way from its first node; on a divided road
// both carriageways, "k123@0.41|k456@0.6", joined by a short link) or along a stretch of yours ("S3:2@0.5": halfway
// from S3's point 2 to 3; 2026-12-21). That street is
// not renumbered (saved routes name it): its two pieces either side of the junction are added with your street, and
// the roads drive the pieces instead of the whole (`skip`); the whole stays in the graph for routes that use it.

// cls: the OpenStreetMap class it is simulated as (local streets are connectors only, like the city's; collectors
// and arterials carry simulated traffic). lanes, kmh, cap (vehicles an hour each way) as the city's medians.
export const STREET_KINDS = {
  local: { label: 'Local street', cls: 'residential', lanes: 1, kmh: 40, cap: 450, perKm: 15e6, daysPerKm: 4,
    note: 'Two lanes with parking and sidewalks: buses can run on it; drivers use it only to get to and from homes and work nearby.' },
  collector: { label: 'Collector', cls: 'tertiary', lanes: 1, kmh: 40, cap: 650, perKm: 25e6, daysPerKm: 6,
    note: 'A through street, a lane each way and turn lanes: buses run well on it and drivers use it to cross the area.' },
  arterial: { label: 'Arterial', cls: 'secondary', lanes: 2, kmh: 50, cap: 1400, perKm: 45e6, daysPerKm: 8,
    note: 'Two lanes each way with signals: carries traffic across the city, and the buses that run with it.' },
  // (M7 stage 3) for walking and cycling only: cars and buses can't use it (a trail).
  path: { label: 'Path', cls: 'trail', lanes: 0, kmh: 0, cap: 0, perKm: 2e6, daysPerKm: 3, bike: 4,
    note: 'A paved path for walking and cycling, closed to cars and buses: a cut-through between streets, a way across a park or a ravine, a bridge over a rail line. Walks and rides that can use it get shorter.' },
  // (M7 stage 1 part 2) one-way, from its first point to its last; it may join a highway partway along.
  ramp: { label: 'Ramp', cls: 'motorway', lanes: 1, kmh: 60, cap: 1500, perKm: 40e6, daysPerKm: 60, oneway: 1,
    note: 'A one-way lane on or off a highway, drawn from where its traffic comes from: it may join the highway partway along, running the same way as the highway’s traffic there, and bridges any street it passes over.' },
};

// Widening (M7 stage 1 part 2): a stretch of a city road (any class but local) gets a lane more each way (one way on
// a one-way carriageway; a divided road's two carriageways both), its capacity up by a lane's share. Cost per lane-km
// added and days per km of the stretch, by the road's class; at most MAX_LANES each way.
export const WIDEN = {
  motorway: { perLaneKm: 20e6, daysPerKm: 12 }, // (a 5 km highway: about 2.3 years of 28 days)
  trunk: { perLaneKm: 15e6, daysPerKm: 10 },
  primary: { perLaneKm: 10e6, daysPerKm: 8 },
  secondary: { perLaneKm: 8e6, daysPerKm: 6 },
  tertiary: { perLaneKm: 6e6, daysPerKm: 5 },
};
export const MAX_LANES = 6;

// A city edge's fields with `extra` lanes each way (E: streets.json's edges, as arrays or typed arrays).
export function widenEdge(E, k, extra) {
  const lanes = Math.min(MAX_LANES, E.lanes[k] + extra);
  const add = lanes - E.lanes[k];
  if (add <= 0) return null;
  const row = { lanes, cap: Math.round((E.cap[k] * lanes) / Math.max(1, E.lanes[k])) };
  if (E.lanesF) {
    row.lanesF = E.oneway[k] === 2 ? E.lanesF[k] : E.lanesF[k] + add; // (not a contraflow bus lane)
    row.lanesB = E.oneway[k] === 1 || !E.lanesB[k] ? E.lanesB[k] : E.lanesB[k] + add;
  }
  return row;
}

// Street rules (M7 stage 4): one-way conversions, speed limits and traffic calming on city streets, and widenings, which
// change the same fields. A one-way street's `oneway` is 1 (along a->b, as the city's are) or 2 (b->a, of yours).
export const CALM = { kmh: 30, cap: 0.85 };
export const RULE_FIELDS = ['oneway', 'lanes', 'cap', 'lanesF', 'lanesB', 'busF', 'busB', 'centre', 'curb', 'kmh']; // of streets.json's edges, those they change
const RULES = new Set(['widen', 'oneway', 'speed', 'calm']);
export const mayDrive = (oneway, fwd) => !oneway || (oneway === 1) === !!fwd; // cars, along a->b (fwd) or against

// City edge k made one-way (f: 1 along a->b, 0 against) or two-way (f: 2), in E; contra: with a lane the other way for
// buses and streetcars (E.contra). Its lanes (a centre turn lane too) go the new way; a street with one lane in all
// makes the second of a lane of its parking. Where streetcars run against it (contra 2) their whole half of the street is
// theirs, as their tracks run along its middle. False, and nothing changed, if it has neither.
export function turnEdge(E, k, f, contra = 0) {
  const per = E.cap[k] / Math.max(1, E.lanes[k]);
  let total = E.lanesF[k] + E.lanesB[k] + (E.centre[k] ? 1 : 0);
  if (total < 2 && (f === 2 || contra)) {
    const curb = E.curb?.[k] ?? 10;
    if (!curb) return false;
    if (E.curb) E.curb[k] = curb >> 2 ? curb & 3 : 0;
    total = 2;
  }
  const was = E.oneway[k];
  const middle = (f1, b1) => (f1 && b1 ? (f1 - b1) / 2 : 0); // of the lanes, right of the street's line as they are drawn (section.js)
  const at = middle(E.lanesF[k], E.lanesB[k]) + E.shift[k];
  const own = contra === 2 ? Math.floor(total / 2) : contra ? 1 : 0;
  const cars = total - own;
  const [F, B] = f === 2 ? [Math.ceil(total / 2), Math.floor(total / 2)] : f ? [cars, own] : [own, cars];
  // (a bus lane drawn there stays where traffic still runs its way)
  E.busF[k] = f === 0 ? F : mayDrive(was, 1) ? Math.min(E.busF[k], F) : 0;
  E.busB[k] = f === 1 ? B : mayDrive(was, 0) ? Math.min(E.busB[k], B) : 0;
  E.shift[k] = at - middle(F, B); // (the road stays where it is)
  E.lanesF[k] = F;
  E.lanesB[k] = B;
  E.centre[k] = 0;
  E.lanes[k] = Math.max(f === 0 ? 0 : F, f === 1 ? 0 : B);
  E.cap[k] = Math.round(per * E.lanes[k]);
  E.oneway[k] = f === 2 ? 0 : f ? 1 : 2;
  E.contra[k] = contra ? 1 : 0;
  return true;
}

// Your rules put on the city's edges (E's fields, changed in place: pass copies), in the order they opened. Adds kmh0
// (the city's limit), calm (1: traffic calming), contra (1: a contraflow bus lane) and shift (lanes' widths the drawn lanes
// move right, so the road stays put) if any but widenings are there.
// n: how many edges are the city's.
export function applyRules(E, list, n = E.a.length) {
  const rules = list.filter((s) => RULES.has(s.type));
  if (rules.some((s) => s.type !== 'widen')) {
    E.kmh0 = Array.from(E.kmh);
    E.calm = new Array(E.a.length).fill(0);
    E.contra = new Array(E.a.length).fill(0);
    E.shift = new Array(E.a.length).fill(0);
  }
  for (const s of rules) {
    if (s.type === 'oneway') { for (const [k, f, contra] of s.ways) if (k < n) turnEdge(E, k, f, contra); continue; }
    for (const k of s.edges) {
      if (k >= n) continue;
      if (s.type === 'widen') for (const [f, v] of Object.entries(widenEdge(E, k, 1) ?? {})) E[f][k] = v;
      else if (s.type === 'speed') E.kmh[k] = s.kmh;
      else if (!E.calm[k]) {
        E.calm[k] = 1;
        E.kmh[k] = Math.min(E.kmh[k], CALM.kmh);
        E.cap[k] = Math.round(E.cap[k] * CALM.cap);
      }
    }
  }
  return rules.length > 0;
}

const KX = 111320 * Math.cos((43.7 * Math.PI) / 180);
const KY = 111132;

// A join partway along city streets: [{k, t}] (one, or both carriageways of a divided road), or [].
export function edgeJoins(j) {
  if (typeof j !== 'string' || j[0] !== 'k') return [];
  return j.split('|').map((x) => x.slice(1).split('@').map(Number)).filter(([k, t]) => Number.isInteger(k) && t > 0 && t < 1)
    .map(([k, t]) => ({ k, t }));
}
// The first of them, or null.
export const edgeJoin = (j) => edgeJoins(j)[0] ?? null;

// An edge's line, [[lon, lat]] (its nodes and its bends).
export function edgeCoords(g, k) {
  let x = g.nodes[2 * g.edges.a[k]];
  let y = g.nodes[2 * g.edges.a[k] + 1];
  const out = [[x / 1e5, y / 1e5]];
  const d = g.geom[k] ?? [];
  for (let j = 0; j < d.length; j += 2) { x += d[j]; y += d[j + 1]; out.push([x / 1e5, y / 1e5]); }
  out.push([g.nodes[2 * g.edges.b[k]] / 1e5, g.nodes[2 * g.edges.b[k] + 1] / 1e5]);
  return out;
}

// base: a street graph (streets.json, or with outside.json's streets: busroutes.js withOutside). list: your opened
// streets in order, [{id, type, name, pts: [[lon, lat]], joins: [node | "S3:2" | null]}]. The result marks the
// streets outside the city and the city streets split by a junction of yours (`skip`) for the roads, where yours
// start (`playerFrom`), the city street each edge is (a piece of) (`origin`, -1 for yours), the street, the city's
// or yours, that each piece is of (`whole`, -1 for one not split), and the stretch of yours it is (`ownOf`, "S3:2").
// Plans of kind 'street' that build no street of their own.
const NOT_BUILT = new Set(['widen', 'grade', 'buslane', 'transit', 'priority', 'bikelane', 'carfree', 'oneway', 'speed', 'calm', 'remove']);

// Streets removed (M7 stage 7): {type: 'remove', edges (the city's), own (stretches of yours, "S3:2"), twoway (one-way streets
// they left with no way in or out: two-way now), land: 'green' | 'clear'}.
// None is taken out of the graph, so nothing is renumbered: a green strip's become trails (walked and cycled), cleared
// land's a class of their own that nothing uses. The graph's `removed`: {mark (per edge, 1 green, 2 cleared), cls, oneway
// (as they were)}. `noBus`: car-free streets closed to buses too.
export const CLEARED = 'cleared';
export function removedStreets(list) {
  const city = new Map(); // edge -> 1 | 2
  const own = new Map(); // "S3:2" -> 1 | 2
  const twoway = new Set();
  for (const s of list) {
    if (s.type !== 'remove') continue;
    for (const k of s.twoway ?? []) twoway.add(k);
    for (const k of s.edges ?? []) city.set(k, s.land === 'clear' ? 2 : 1);
    for (const j of s.own ?? []) own.set(j, s.land === 'clear' ? 2 : 1);
  }
  return { city, own, twoway };
}
function takeAway(g, list) {
  const { city, own, twoway } = removedStreets(list);
  const shut = new Set(list.flatMap((s) => (s.type === 'carfree' && s.closed ? s.edges : [])));
  const n = g.edges.a.length;
  if (shut.size) g.noBus = Uint8Array.from({ length: n }, (_, k) => (shut.has(g.origin[k]) ? 1 : 0));
  if (!city.size && !own.size) return g;
  const E = g.edges;
  g.removed = { mark: new Uint8Array(n), cls: E.cls.slice(), oneway: E.oneway.slice() };
  const trail = g.classes.indexOf('trail');
  g.classes = [...g.classes, CLEARED];
  for (let k = 0; k < n; k++) {
    const m = g.origin[k] >= 0 ? city.get(g.origin[k]) : own.get(g.ownOf[k]);
    if (!m && twoway.has(g.origin[k])) E.oneway[k] = 0;
    if (!m) continue;
    g.removed.mark[k] = m;
    E.cls[k] = m === 1 ? trail : g.classes.length - 1;
    E.oneway[k] = 0;
    E.bike[k] = m === 1 ? g.bikeClasses.indexOf('trail') : 0;
  }
  return g;
}

// Which nodes cars reach from the network's middle (F) and reach it from (R), over the streets use(k) allows: {F, R}
// (Uint8 per node). oneway: each street's, as driven.
export function reach(g, use, oneway = g.edges.oneway) {
  const E = g.edges;
  const N = g.nodes.length / 2;
  const start = new Int32Array(N + 1);
  const ks = [];
  for (let k = 0; k < E.a.length; k++) if (use(k)) { ks.push(k); start[E.a[k] + 1]++; start[E.b[k] + 1]++; }
  for (let i = 0; i < N; i++) start[i + 1] += start[i];
  const fill = start.slice(0, N);
  const at = new Int32Array(start[N]);
  for (const k of ks) { at[fill[E.a[k]]++] = k; at[fill[E.b[k]]++] = k; }
  let live = 0;
  for (let i = 0; i < N; i++) if (start[i + 1] > start[i]) live++;
  const go = (from, back) => {
    const seen = new Uint8Array(N);
    const queue = [from];
    seen[from] = 1;
    for (let q = 0; q < queue.length; q++) {
      const n = queue[q];
      for (let i = start[n]; i < start[n + 1]; i++) {
        const k = at[i];
        const fwd = (E.a[k] === n) !== back;
        const m = E.a[k] === n ? E.b[k] : E.a[k];
        if (!seen[m] && mayDrive(oneway[k], fwd)) { seen[m] = 1; queue.push(m); }
      }
    }
    return [seen, queue.length];
  };
  for (let t = 0; t < 20 && t < ks.length; t++) { // (a node of the main network: most others are reached from it)
    const n = E.a[ks[Math.floor(((t + 0.5) * ks.length) / 20)]];
    const [F, nF] = go(n, false);
    if (nF < live / 2) continue;
    const [R, nR] = go(n, true);
    if (nR >= live / 2) return { F, R };
  }
  return { F: new Uint8Array(N).fill(1), R: new Uint8Array(N).fill(1) };
}
// Was street k of more use before: could cars get to an end of it, or away, that they can't now?
export const lostWay = (E, k, was, now) => [E.a[k], E.b[k]].some((n) => was.F[n] + was.R[n] > now.F[n] + now.R[n]);

export function withPlayerStreets(base, list) {
  const B = base.edges;
  const nB = B.a.length;
  const cityEdges = base.cityEdges ?? nB;
  if (!list.length) {
    if (cityEdges === nB) return base;
    return { ...base, skip: Uint8Array.from({ length: nB }, (_, k) => (k >= cityEdges ? 1 : 0)), playerFrom: nB,
      origin: Int32Array.from({ length: nB }, (_, k) => k) };
  }
  const nodes = base.nodes.slice();
  const edges = Object.fromEntries(Object.keys(B).map((f) => [f, Array.from(B[f])]));
  // The rules first: the pieces of a city street that a junction of yours splits keep them.
  applyRules(edges, list, cityEdges);
  const geom = base.geom.slice();
  const names = base.names.slice();
  const nameAt = new Map(names.map((n, i) => [n, i]));
  const nameOf = (n) => { if (!nameAt.has(n)) { nameAt.set(n, names.length); names.push(n); } return nameAt.get(n); };
  const nodeOf = new Map(); // "S3:2" → node
  const split = new Set(); // edges replaced (for the roads) by their pieces
  const origin = []; // of each added edge
  const whole = []; // and the street it is a piece of, the city's or yours (-1: a whole one)
  const ownOf = []; // and the stretch of yours it is, or is a piece of ("S3:2")
  // A street's pieces so far (a city street's, or a stretch of yours: segEdge), [{t0, t1, e (the edge), line
  // (ints)}], cut at t: the junction's node.
  const pieces = new Map();
  const segEdge = new Map(); // "S3:2" → the edge of your street S3 from its point 2 to 3
  const lineOf = (k) => (k < nB ? edgeCoords(base, k).map(([x, y]) => [Math.round(x * 1e5), Math.round(y * 1e5)])
    : [edges.a[k], edges.b[k]].map((n) => [nodes[2 * n], nodes[2 * n + 1]]));
  const cut = (k, t) => {
    if (!pieces.has(k)) pieces.set(k, [{ t0: 0, t1: 1, e: k, line: lineOf(k) }]);
    const ps = pieces.get(k);
    const i = ps.findIndex((p) => t > p.t0 && t < p.t1);
    if (i < 0) { const p = ps.find((q) => Math.abs(q.t1 - t) < 1e-9); return edges.b[p.e]; } // (cut there already)
    const p = ps[i];
    // The point t of the way along the whole street, on this piece's line.
    const seg = p.line.slice(1).map((b, j) => Math.hypot((b[0] - p.line[j][0]) * KX, (b[1] - p.line[j][1]) * KY));
    const total = seg.reduce((a, b) => a + b, 0);
    let want = ((t - p.t0) / (p.t1 - p.t0)) * total;
    let j = 0;
    while (j < seg.length - 1 && want > seg[j]) want -= seg[j++];
    const f = seg[j] ? want / seg[j] : 0;
    const [a, b] = [p.line[j], p.line[j + 1]];
    const at = [Math.round(a[0] + (b[0] - a[0]) * f), Math.round(a[1] + (b[1] - a[1]) * f)];
    nodes.push(at[0], at[1]);
    const node = nodes.length / 2 - 1;
    const first = [...p.line.slice(0, j + 1), at];
    const second = [at, ...p.line.slice(j + 1)];
    const add = (line, from, to, t0, t1) => {
      const row = Object.fromEntries(Object.keys(edges).map((x) => [x, edges[x][k]]));
      Object.assign(row, { a: from, b: to, len: Math.max(1, Math.round(edges.len[k] * (t1 - t0))) });
      for (const x of Object.keys(edges)) edges[x].push(row[x] ?? 0);
      const g = [];
      for (let q = 1; q < line.length - 1; q++) g.push(line[q][0] - line[q - 1][0], line[q][1] - line[q - 1][1]);
      geom.push(g);
      origin.push(k < nB ? k : origin[k - nB]);
      whole.push(k);
      ownOf.push(k < nB ? undefined : ownOf[k - nB]);
      return { t0, t1, e: edges.a.length - 1, line };
    };
    split.add(p.e);
    ps.splice(i, 1, add(first, edges.a[p.e], node, p.t0, t), add(second, node, edges.b[p.e], t, p.t1));
    return node;
  };
  for (const s of list) {
    if (NOT_BUILT.has(s.type)) continue; // (rules above; grade separations, bus lanes and priority: the signals' and lanes')
    const K = STREET_KINDS[s.type] ?? STREET_KINDS.local;
    const cls = base.classes.indexOf(K.cls);
    const name = nameOf(s.name);
    const link = (a, b) => { // a street of yours between two nodes (unless they are one): the edge, or -1
      if (a === b) return -1;
      const len = Math.hypot((nodes[2 * b] - nodes[2 * a]) / 1e5 * KX, (nodes[2 * b + 1] - nodes[2 * a + 1]) / 1e5 * KY);
      const row = { a, b, len: Math.max(1, Math.round(len)), cls, lanes: K.lanes, kmh: K.kmh, cap: K.cap, oneway: K.oneway ?? 0, name, bike: K.bike ?? 0 };
      for (const f of Object.keys(edges)) edges[f].push(row[f] ?? 0);
      geom.push([]);
      origin.push(-1);
      whole.push(-1);
      ownOf.push(undefined);
      return edges.a.length - 1;
    };
    const both = new Map(); // a point on a divided road: the junction on each carriageway
    const ids = s.pts.map(([lon, lat], i) => {
      const j = s.joins?.[i];
      const on = edgeJoins(j).filter((x) => x.k < nB);
      let id;
      if (typeof j === 'number') id = j;
      else if (on.length) {
        id = cut(on[0].k, on[0].t);
        const ends = [id, ...on.slice(1).map((x) => cut(x.k, x.t))];
        for (const n of ends.slice(1)) link(id, n); // the other carriageway, across the median
        both.set(i, ends);
      } else if (typeof j === 'string' && nodeOf.has(j)) id = nodeOf.get(j);
      else if (typeof j === 'string' && segEdge.has(j.split('@')[0])) id = cut(segEdge.get(j.split('@')[0]), Number(j.split('@')[1]));
      else { nodes.push(Math.round(lon * 1e5), Math.round(lat * 1e5)); id = nodes.length / 2 - 1; }
      nodeOf.set(`${s.id}:${i}`, id);
      return id;
    });
    // Between points, from the carriageway nearer the way it goes.
    const nearest = (i, toward) => {
      const opts = both.get(i) ?? [ids[i]];
      const [x, y] = s.pts[toward];
      const d = (n) => Math.hypot((nodes[2 * n] / 1e5 - x) * KX, (nodes[2 * n + 1] / 1e5 - y) * KY);
      return opts.reduce((a, b) => (d(b) < d(a) ? b : a));
    };
    for (let i = 1; i < ids.length; i++) {
      const e = link(nearest(i - 1, i), nearest(i, i - 1));
      if (e >= 0) { segEdge.set(`${s.id}:${i - 1}`, e); ownOf[e - nB] = `${s.id}:${i - 1}`; }
    }
  }
  const n = edges.a.length;
  const from = Int32Array.from({ length: n }, (_, k) => (k < nB ? k : origin[k - nB]));
  const busOnly = base.busOnly ? Uint8Array.from({ length: n }, (_, k) => (from[k] >= 0 ? base.busOnly[from[k]] : 0)) : undefined;
  const skip = Uint8Array.from({ length: n }, (_, k) => ((k >= cityEdges && k < nB) || split.has(k) ? 1 : 0));
  return takeAway({ ...base, nodes, edges, geom, names, busOnly, skip, playerFrom: nB, origin: from,
    whole: Int32Array.from({ length: n }, (_, k) => (k < nB ? -1 : whole[k - nB])),
    ownOf: Array.from({ length: n }, (_, k) => (k < nB ? undefined : ownOf[k - nB])) }, list);
}
