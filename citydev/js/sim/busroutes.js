// Bus routes on real streets (SPEC §6.3): the street graph buses may use, each direction's route through the
// player's waypoints, and the stops. Runs in the worker, which has the streets; the map asks by message.
//
// Graph: every street but trails (and those removed or closed to buses), and one-way streets only their way. Cost is minutes at the speed limit, more
// on local streets (a route keeps to the main roads unless told otherwise).
//
// Directions: outbound goes through the waypoints in order, inbound through them in reverse, each on streets it
// may legally drive. A waypoint is a place, not a node: a direction passes any street node within WAYPOINT_M of
// it, paying PENALTY_PER_M for the distance. So on a divided road each direction takes its own carriageway, and
// on a one-way pair (Richmond and Adelaide) the inbound buses take the other street.
//
// Stops: outbound gets a stop at every rail station or streetcar stop it passes (shared, so riders can
// transfer), then at cross streets about every STOP_SPACING_M. Each is paired with a platform on the inbound
// route: the same street node on a two-way street, the nearest junction across a divided road, or nothing
// where inbound runs on another street; inbound gaps get stops of their own. A stop's key is its outbound id
// (or its own, inbound-only), and adding or removing a stop by key changes both platforms. A street stop's id is
// its street node, so routes crossing at an intersection share the stop there.

import { CLEARED, mayDrive } from './playerstreets.js';
import { Heap } from './roads.js';

const CLASS_FACTOR = { motorway: 1, trunk: 1, primary: 1, secondary: 1, tertiary: 1.05, unclassified: 1.2,
  residential: 1.6, living_street: 3 };
const SNAP_M = 400; // a waypoint farther than this from any street is refused
const WAYPOINT_M = 150; // a direction may pass any street node this close to a waypoint…
const PENALTY_PER_M = 0.01; // …at this many minutes per metre from it
const MAX_CANDIDATES = 16;
const STATION_CLICK_M = 60; // a waypoint this close to a station…
const LOOP_M = 300; // …goes to bus-only road this close to it (its loop), if there is any
const STOP_SPACING_M = 400;
const STOP_WINDOW = [300, 550]; // metres after the last stop where the next one may go
const STATION_NEAR_M = 150; // a station this close to the route gets a stop
const STREETCAR_STOP_NEAR_M = 40;
const PAIR_M = 80; // the inbound platform of a stop is at most this far away (across a divided road)
const MID_M = 40; // a stop you place partway along (Stops mode) goes on a direction's path this close to where you clicked
const GRID_M = 250;

// The city's streets with the main roads past the boundary to hubs (outside.json, feedback after M6) added after
// them, for buses only: the city's node and edge indices are unchanged, and an outside node at the same point as a
// city node is that node.
export function withOutside(streets, outside) {
  if (!outside?.edges?.a.length) return streets;
  const S = streets.edges;
  const O = outside.edges;
  const nodes = streets.nodes.slice();
  const at = new Map();
  for (let i = 0; i < nodes.length; i += 2) at.set(`${nodes[i]},${nodes[i + 1]}`, i / 2);
  const id = new Int32Array(outside.nodes.length / 2);
  for (let i = 0; i < id.length; i++) {
    const key = `${outside.nodes[2 * i]},${outside.nodes[2 * i + 1]}`;
    if (!at.has(key)) { at.set(key, nodes.length / 2); nodes.push(outside.nodes[2 * i], outside.nodes[2 * i + 1]); }
    id[i] = at.get(key);
  }
  const names = streets.names.slice();
  const nameAt = new Map(names.map((n, i) => [n, i]));
  const nameOf = outside.names.map((n) => { if (!nameAt.has(n)) { nameAt.set(n, names.length); names.push(n); } return nameAt.get(n); });
  const cls = O.cls.map((c) => streets.classes.indexOf(outside.classes[c]));
  const edges = {};
  for (const f of Object.keys(S)) {
    const extra = f === 'a' || f === 'b' ? O[f].map((n) => id[n]) : f === 'name' ? O.name.map((n) => nameOf[n])
      : f === 'cls' ? cls : O[f] ?? new Array(O.a.length).fill(0);
    edges[f] = [...S[f], ...extra];
  }
  const busOnly = Uint8Array.from([...new Array(S.a.length).fill(0), ...(O.busonly ?? O.a.map(() => 0))]);
  return { ...streets, names, nodes, edges, geom: [...streets.geom, ...outside.geom], cityEdges: S.a.length, hubs: outside.hubs, busOnly };
}

// oneWays: false ignores one-way rules (streetcar track, which is matched to the streets it runs on).
export function buildBusGraph(streets, kx, ky, oneWays = true) {
  const E = streets.edges;
  const N = streets.nodes.length / 2;
  const lon = new Float64Array(N);
  const lat = new Float64Array(N);
  for (let i = 0; i < N; i++) { lon[i] = streets.nodes[2 * i] / 1e5; lat[i] = streets.nodes[2 * i + 1] / 1e5; }
  const trail = streets.classes.indexOf('trail');
  const cleared = streets.classes.indexOf(CLEARED); // (streets removed)
  const open = Uint8Array.from({ length: E.a.length }, (_, k) => (E.cls[k] !== trail && E.cls[k] !== cleared && !streets.noBus?.[k] ? 1 : 0));
  const use = (k) => open[k] === 1;
  const minutes = (k) => ((E.len[k] / 1000 / Math.max(10, E.kmh[k])) * 60) * (CLASS_FACTOR[streets.classes[E.cls[k]]] ?? 1.5);
  const drive = (k, fwd) => !oneWays || mayDrive(E.oneway[k], fwd) || E.contra?.[k] === 1; // (or in a contraflow lane)
  // Directed slots (one-way streets one way) for routing; incident edges (both ways) for names and junctions.
  const deg = new Int32Array(N + 1);
  const inc0 = new Int32Array(N + 1);
  for (let k = 0; k < E.a.length; k++) {
    if (!use(k)) continue;
    if (drive(k, 1)) deg[E.a[k] + 1]++;
    if (drive(k, 0)) deg[E.b[k] + 1]++;
    inc0[E.a[k] + 1]++;
    inc0[E.b[k] + 1]++;
  }
  for (let i = 0; i < N; i++) { deg[i + 1] += deg[i]; inc0[i + 1] += inc0[i]; }
  const fill = deg.slice(0, N);
  const ifill = inc0.slice(0, N);
  const to = new Int32Array(deg[N]);
  const edge = new Int32Array(deg[N]);
  const w = new Float32Array(deg[N]);
  const inc = new Int32Array(inc0[N]);
  let vmax = 0;
  for (let k = 0; k < E.a.length; k++) {
    if (!use(k)) continue;
    vmax = Math.max(vmax, E.kmh[k], 10);
    const t = minutes(k);
    let e;
    if (drive(k, 1)) { e = fill[E.a[k]]++; to[e] = E.b[k]; edge[e] = k; w[e] = t; }
    if (drive(k, 0)) { e = fill[E.b[k]]++; to[e] = E.a[k]; edge[e] = k; w[e] = t; }
    inc[ifill[E.a[k]]++] = k;
    inc[ifill[E.b[k]]++] = k;
  }
  // Nodes only on bus-only roads (outside.json's busonly: stations' loops, busways).
  const own = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (inc0[i + 1] === inc0[i] || !streets.busOnly) continue;
    own[i] = 1;
    for (let j = inc0[i]; j < inc0[i + 1]; j++) if (!streets.busOnly[inc[j]]) { own[i] = 0; break; }
  }
  // Junctions: three or more distinct neighbouring nodes.
  const junction = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const nb = new Set();
    for (let j = inc0[i]; j < inc0[i + 1]; j++) nb.add(E.a[inc[j]] === i ? E.b[inc[j]] : E.a[inc[j]]);
    junction[i] = nb.size >= 3 ? 1 : 0;
  }
  const grid = new Map();
  for (let i = 0; i < N; i++) {
    if (inc0[i + 1] === inc0[i]) continue;
    const key = `${Math.floor((lon[i] * kx) / GRID_M)},${Math.floor((lat[i] * ky) / GRID_M)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(i);
  }
  return { streets, N, lon, lat, kx, ky, use: open, minutes, start: deg, to, edge, w, inc0, inc, own, junction, grid, minPerM: 60 / 1000 / vmax,
    dist: new Float64Array(N).fill(Infinity), pred: new Int32Array(N).fill(-1), touched: [], heap: new Heap(1024) };
}

const metres = (G, n, lon, lat) => Math.hypot((G.lon[n] - lon) * G.kx, (G.lat[n] - lat) * G.ky);

// Street nodes near a point: [[node, metres]], nearest first, within `radius`.
function near(G, lon, lat, radius) {
  const x = lon * G.kx;
  const y = lat * G.ky;
  const gx = Math.floor(x / GRID_M);
  const gy = Math.floor(y / GRID_M);
  const r = Math.ceil(radius / GRID_M);
  const out = [];
  for (let i = gx - r; i <= gx + r; i++) {
    for (let j = gy - r; j <= gy + r; j++) {
      for (const n of G.grid.get(`${i},${j}`) || []) {
        const m = metres(G, n, lon, lat);
        if (m < radius) out.push([n, m]);
      }
    }
  }
  return out.sort((a, b) => a[1] - b[1]);
}

// The nodes a direction may pass for a waypoint: Map node -> penalty minutes, or null if no street is near.
function candidates(G, lon, lat, stations = []) {
  // On a station (its marker, which may be over the platforms, away from the street): its bus loop, if it has one.
  const st = stations.find((s) => !s.streetcar && Math.hypot((s.lon - lon) * G.kx, (s.lat - lat) * G.ky) < STATION_CLICK_M);
  const loop = st ? near(G, st.lon, st.lat, LOOP_M).filter(([n]) => G.own[n]) : [];
  if (loop.length) return new Map(loop.slice(0, MAX_CANDIDATES).map(([n, m]) => [n, (m - loop[0][1]) * PENALTY_PER_M]));
  let all = near(G, lon, lat, SNAP_M);
  if (!all.length) return null;
  // Nearest a bus-only road (a station's loop, between two of a street's nodes): held to it, or the street wins.
  if (G.own[all[0][0]]) all = all.filter(([n]) => G.own[n]);
  const reach = all[0][1] + WAYPOINT_M;
  const c = new Map();
  for (const [n, m] of all) {
    if (m > reach || c.size >= MAX_CANDIDATES) break;
    c.set(n, (m - all[0][1]) * PENALTY_PER_M);
  }
  return c;
}

// A* from sources (Map node -> {cost, arr: the edge the route arrived by, which it may not go back along}) to
// every target (Map node -> penalty), toward the point (lon, lat). Returns Map target -> {cost (with penalty),
// from (source node), slots}.
function search(G, sources, targets, lon, lat, within = SNAP_M + WAYPOINT_M) {
  const { start, to, w, dist, pred, heap, minPerM } = G;
  for (const n of G.touched) { dist[n] = Infinity; pred[n] = -1; }
  G.touched = [];
  const h = (n) => Math.max(0, metres(G, n, lon, lat) - within) * minPerM; // targets are within this of it
  heap.size = 0;
  for (const [n, s] of sources) {
    if (s.cost < dist[n]) { if (dist[n] === Infinity) G.touched.push(n); dist[n] = s.cost; pred[n] = -1; heap.push(n, s.cost + h(n)); }
  }
  const E = G.streets.edges;
  const found = new Map();
  while (heap.size && found.size < targets.size) {
    const u = heap.pop();
    const du = dist[u];
    if (heap.lastKey > du + h(u) + 1e-9 || found.has(u)) continue;
    if (targets.has(u)) found.set(u, du + targets.get(u));
    const noBack = pred[u] < 0 ? sources.get(u).arr : -1; // no U-turn at a waypoint
    for (let e = start[u]; e < start[u + 1]; e++) {
      if (G.edge[e] === noBack) continue;
      const v = to[e];
      const c = du + w[e];
      if (c < dist[v]) {
        if (dist[v] === Infinity) G.touched.push(v);
        dist[v] = c;
        pred[v] = e;
        heap.push(v, c + h(v));
      }
    }
  }
  const out = new Map();
  for (const [t, cost] of found) {
    const slots = [];
    let n = t;
    while (pred[n] >= 0) {
      const e = pred[n];
      slots.push(e);
      n = E.a[G.edge[e]] === n ? E.b[G.edge[e]] : E.a[G.edge[e]];
    }
    out.set(t, { cost, from: n, slots: slots.reverse() });
  }
  return out;
}

// One direction through the waypoints (cands: per waypoint, from candidates()): {path ([lon, lat] with street
// geometry), nodes: [{node, i, m, edge}], wpAt (path index of each waypoint), lengthM}, or {error}. The node
// passed for each waypoint is chosen for the cheapest whole route (one search per leg, from every candidate).
function direction(G, cands, points) {
  const E = G.streets.edges;
  let layer = new Map([...cands[0]].map(([n, pen]) => [n, { cost: pen, arr: -1 }]));
  const layers = [layer];
  for (let k = 1; k < cands.length; k++) {
    const found = search(G, layer, cands[k], ...points[k]);
    if (!found.size) return { error: `No street route buses may drive between points ${k} and ${k + 1} (one-way streets?).` };
    layer = new Map();
    for (const [t, r] of found) {
      const arr = r.slots.length ? G.edge[r.slots[r.slots.length - 1]] : layers[k - 1].get(r.from).arr;
      layer.set(t, { ...r, arr });
    }
    layers.push(layer);
  }
  // The cheapest end, then back through the legs.
  let node = -1;
  let best = Infinity;
  for (const [n, r] of layer) if (r.cost < best) { best = r.cost; node = n; }
  const legs = [];
  for (let k = layers.length - 1; k > 0; k--) {
    const r = layers[k].get(node);
    legs.push(r.slots);
    node = r.from;
  }
  legs.reverse();
  const d = follow(G, node, legs.flatMap((slots) => slots.map((e) => G.edge[e]))); // (from the first waypoint's node)
  if (d.nodes.length < 2) return { error: 'The route needs two points on different streets.' };
  let n = 0;
  return { ...d, wpAt: [0, ...legs.map((slots) => d.nodes[n += slots.length].i)] };
}

// The path along these street edges from node u: {path, nodes, lengthM} (see direction()).
function follow(G, u, edges) {
  const E = G.streets.edges;
  const path = [];
  let m = 0;
  const put = (p) => {
    if (path.length) { const q = path[path.length - 1]; m += Math.hypot((p[0] - q[0]) * G.kx, (p[1] - q[1]) * G.ky); }
    path.push(p);
  };
  put([G.lon[u], G.lat[u]]);
  const nodes = [{ node: u, i: 0, m: 0, edge: -1 }];
  for (const ek of edges) {
    const v = E.a[ek] === u ? E.b[ek] : E.a[ek];
    // The edge's interior points, from its first node; reversed when driven the other way.
    const pts = [];
    let x = G.streets.nodes[2 * E.a[ek]];
    let y = G.streets.nodes[2 * E.a[ek] + 1];
    const g = G.streets.geom[ek];
    for (let j = 0; j < g.length; j += 2) { x += g[j]; y += g[j + 1]; pts.push([x / 1e5, y / 1e5]); }
    if (E.a[ek] !== u) pts.reverse();
    for (const p of pts) put(p);
    put([G.lon[v], G.lat[v]]);
    nodes.push({ node: v, i: path.length - 1, m, edge: ek });
    u = v;
  }
  return { path, nodes, lengthM: m };
}

// A saved route found again on the streets as they are now (M7 stage 7). Its streets are saved by number, so each is
// checked against where the route goes (its path): one that is closed to buses now, or whose number is another street's
// since, is found again from the places either side of it, the quickest way round (an end on one moves to the nearest
// street). r: the saved route. null if nothing changed, {dirs: [{path, lengthM, stops, edges, ends}], count}, or {error}.
// Its stops stay where it still runs; the new stretches get the stops a route drawn there would.
const REJOIN_M = [0, 400, 1500, 4000]; // how far before and after a closed stretch it may turn off and come back…
const REJOIN_MIN = 1; // …farther only where that saves this many minutes
const SHORT_END = 0.25; // of the route: an end up to this long may be given up where there is no way back to it
const SAME_M = 3; // a street's ends are this close to the path's points, or it is another street
export function refit(G, r, railStops) {
  const saved = r.dirs.map((d) => streetsOf(G, d));
  if (saved.every((list) => list.every((s) => s.ok))) return null;
  // (an end at a station stays at it)
  const terminals = r.dirs.map((d) => [d.stops[0], d.stops.at(-1)].map((s) => railStops.find((x) => x.id === s?.id && !x.streetcar)));
  const found = saved.map((list, i) => refitDirection(G, list, r.dirs[i].path, terminals[i]));
  if (found.includes(null)) return { error: 'No way round the closed street' };
  const fresh = routeStops(G, { out: found[0], back: found[1] }, railStops, r.removed, r.added);
  const dirs = found.map((d, i) => {
    const stops = r.dirs[i].stops.map((s) => ({ ...s, m: d.moved(s.m) })).filter((s) => s.m !== null);
    const have = new Set(stops.map((s) => s.id));
    const near = (s) => stops.some((o) => Math.abs(o.m - s.m) < STOP_WINDOW[0] / 2);
    const more = fresh[i ? 'back' : 'out'].filter((s) => !have.has(s.id) && d.isNew(s.m) && !near(s));
    let all = [...stops, ...more].sort((a, b) => a.m - b.m);
    terminals[i].forEach((st, e) => {
      const p = e ? d.path.at(-1) : d.path[0];
      if (!st || all.some((s) => s.id === st.id) || Math.hypot((p[0] - st.lon) * G.kx, (p[1] - st.lat) * G.ky) > LOOP_M) return;
      const m = e ? Math.round(d.lengthM) : 0;
      all = all.filter((s) => Math.abs(s.m - m) >= STOP_WINDOW[0] / 2);
      const stop = { ...r.dirs[i].stops.at(e ? -1 : 0), m };
      all = e ? [...all, stop] : [stop, ...all];
    });
    return { path: d.path, lengthM: d.lengthM, stops: all, ...roadAlong(G, d) };
  });
  if (dirs.some((d) => d.stops.length < 2)) return { error: 'Too little of the route is left' };
  return { dirs, count: new Set(dirs.flatMap((d) => d.stops.map((s) => s.key))).size };
}

// A saved direction's streets: [{k, u, v (its nodes, as driven), m0, m1 (metres along the saved path), ok}].
function streetsOf(G, { path, edges, ends }) {
  const E = G.streets.edges;
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot((path[i][0] - path[i - 1][0]) * G.kx, (path[i][1] - path[i - 1][1]) * G.ky));
  let at = 0; // the path's point at the street's start
  return edges.map((k, i) => {
    const from = at;
    while (at < path.length - 1 && Math.abs(cum[at + 1] - ends[i]) <= Math.abs(cum[at] - ends[i])) at++;
    const off = (n, p) => (n < G.N ? metres(G, n, p[0], p[1]) : Infinity);
    const way = (u, v) => ({ u, v, d: Math.max(off(u, path[from]), off(v, path[at])) });
    const [f, b] = [way(E.a[k], E.b[k]), way(E.b[k], E.a[k])];
    const { u, v, d } = f.d <= b.d ? f : b;
    return { k, u, v, m0: cum[from], m1: cum[at], ok: d <= SAME_M && G.use[k] === 1 };
  });
}

// Where an end on a closed street may move to: any street node within SNAP_M, at a cost for how far; at a station (st),
// one that still serves it (its loop, or the street beside it).
const endsNear = (G, p, st) => {
  const beside = (q, within) => near(G, q[0], q[1], within).map(([n, m]) => [n, m * PENALTY_PER_M]);
  const at = st ? new Map([...beside([st.lon, st.lat], STATION_NEAR_M).map(([n, c]) => [n, c + 1]), ...(candidates(G, st.lon, st.lat, [st]) ?? [])]) : null;
  return at?.size ? at : beside(p, SNAP_M);
};

function refitDirection(G, saved, path, stations = []) {
  const E = G.streets.edges;
  let list = saved;
  const ends = () => [list[0].ok ? list[0].u : -1, list.at(-1).ok ? list.at(-1).v : -1];
  for (let guard = 0; guard < 40; guard++) {
    if (!list.length) return null;
    const g0 = list.findIndex((s) => !s.ok);
    if (g0 < 0) {
      const now = follow(G, list[0].u, list.map((s) => s.k));
      const place = new Map(list.map((s, i) => [s, i]));
      return { ...now,
        // (a place m metres along the saved route, now: null where it no longer runs)
        moved: (m) => {
          const s = saved.find((x) => place.has(x) && m >= x.m0 - 1 && m <= x.m1 + 1);
          return s ? Math.round(Math.max(0, Math.min(now.lengthM, now.nodes[place.get(s)].m + m - s.m0))) : null;
        },
        isNew: (m) => list.some((s, i) => s.m0 === undefined && m >= now.nodes[i].m - 1 && m <= now.nodes[i + 1].m + 1) };
    }
    let g1 = g0 + 1; // (the closed stretch: g0 up to g1)
    while (g1 < list.length && !list[g1].ok) g1++;
    let next = list.findIndex((s, i) => i > g1 && !s.ok); // (the one after it, for another round)
    if (next < 0) next = list.length;
    const [first, last] = ends();
    const min = [0]; // minutes and metres to each street
    const m = [0];
    list.forEach((s, i) => { min.push(min[i] + (s.ok ? G.minutes(s.k) : 0)); m.push(m[i] + (s.ok ? E.len[s.k] : 0)); });
    let best = null;
    for (const reach of REJOIN_M) {
      const from = new Map(); // node -> cost and the street it came by; and its place in the list
      const back = new Map();
      if (first < 0) { for (const [n, pen] of endsNear(G, path[0], stations[0])) { from.set(n, { cost: pen, arr: -1 }); back.set(n, 0); } }
      else for (let i = g0; i >= 0 && m[g0] - m[i] <= reach; i--) {
        const n = i ? list[i - 1].v : first;
        if (!from.has(n)) { from.set(n, { cost: min[i], arr: i ? list[i - 1].k : -1 }); back.set(n, i); }
      }
      const to = new Map(); // node -> the minutes left from it; and its place
      const on = new Map();
      if (g1 === list.length) { for (const [n, pen] of endsNear(G, path.at(-1), stations[1])) { to.set(n, pen); on.set(n, g1); } }
      else for (let i = g1; i <= next && m[i] - m[g1] <= reach; i++) {
        const n = i < list.length && list[i].ok ? list[i].u : i === list.length ? last : list[i - 1].v;
        if (!to.has(n)) { to.set(n, min.at(-1) - min[i]); on.set(n, i); }
      }
      if (!from.size || !to.size) break;
      const aim = g1 === list.length ? path.at(-1) : [G.lon[list[g1].u], G.lat[list[g1].u]];
      for (const [n, r] of search(G, from, to, ...aim, reach + SNAP_M + WAYPOINT_M)) {
        const by = r.slots.length ? G.edge[r.slots.at(-1)] : from.get(r.from).arr;
        const j = on.get(n);
        if (j < list.length && by === list[j].k) continue; // (it would turn round there)
        const i = back.get(r.from);
        const score = r.cost + 2 * (min[g0] - min[i] + min[j] - min[g1]); // (leaving out open streets is worse than a longer way)
        if (!best || score < best.score - (reach > best.reach ? REJOIN_MIN : 0)) best = { ...r, score, reach, i, j };
      }
    }
    if (!best) { // no way back to what is left: the shorter side goes, and it ends near where it did
      const total = m.at(-1);
      if (g1 < list.length && total - m[g1] <= Math.min(SHORT_END * total, m[g0])) list = list.slice(0, g0 + 1);
      else if (g0 > 0 && m[g0] <= SHORT_END * total) list = list.slice(g1 - 1);
      else return null;
      continue;
    }
    let u = best.from;
    const round = best.slots.map((e) => { const s = { k: G.edge[e], u, v: G.to[e], ok: true }; u = s.v; return s; });
    list = [...list.slice(0, best.i), ...round, ...list.slice(best.j)];
  }
  return null;
}

// Both directions through the waypoints ([lon, lat] each): {out, back} (see direction()), or {error}.
// stations: rail stations and streetcar stops ([{lon, lat, streetcar}]); a point on a station takes its bus loop.
export function routeThrough(G, waypoints, stations = []) {
  if (waypoints.length < 2) return { error: 'The route needs two points.' };
  const cands = waypoints.map(([lo, la]) => candidates(G, lo, la, stations));
  const bad = cands.indexOf(null);
  if (bad >= 0) return { error: `Point ${bad + 1} is not near a street buses can use.` };
  const out = direction(G, cands, waypoints);
  if (out.error) return out;
  const back = direction(G, cands.slice().reverse(), waypoints.slice().reverse());
  if (back.error) return { error: back.error.replace(/points (\d+) and (\d+)/, (s, a, b) => `points ${waypoints.length + 1 - a} and ${waypoints.length + 1 - b} (coming back)`) };
  back.wpAt.reverse();
  return { out, back };
}

const nameOf = (G, k) => (k >= 0 ? G.streets.names[G.streets.edges.name[k]] || '' : '');

// A station's name, the TTC way: the street crossing the line at the nearest junction of named streets, without
// its type ("Victoria Park Avenue" → "Victoria Park", "Lawrence Avenue East" → "Lawrence East"). `bearing`:
// the track's heading there, radians from east. '' if no named street is within 300 m.
const STREET_TYPE = / (Avenue|Street|Road|Boulevard|Drive|Parkway|Crescent|Way|Court|Lane|Trail|Circle|Place|Gardens|Square|Terrace)\b/;
export function placeName(G, lon, lat, bearing) {
  const E = G.streets.edges;
  const rankOf = (k) => (E.cls[k] <= 1 ? 5 : E.cls[k]); // stations aren't named after highways
  let best = null;
  let bs = Infinity;
  for (const [n, d] of near(G, lon, lat, 300)) {
    const names = new Set();
    let rank = Infinity;
    for (let j = G.inc0[n]; j < G.inc0[n + 1]; j++) {
      const s = nameOf(G, G.inc[j]);
      if (s) { names.add(s); rank = Math.min(rank, rankOf(G.inc[j])); }
    }
    if (!names.size) continue;
    const score = d / 150 + 2 * rank + (names.size > 1 ? 0 : 4); // a big street first, then a junction, then near
    if (score < bs) { bs = score; best = n; }
  }
  if (best === null) return '';
  // Of the streets there, the one most across the track (then the biggest).
  let pick = '';
  let ps = -Infinity;
  for (let j = G.inc0[best]; j < G.inc0[best + 1]; j++) {
    const k = G.inc[j];
    const s = nameOf(G, k);
    if (!s) continue;
    const o = E.a[k] === best ? E.b[k] : E.a[k];
    const h = Math.atan2((G.lat[o] - G.lat[best]) * G.ky, (G.lon[o] - G.lon[best]) * G.kx);
    const across = Math.abs(Math.sin(h - bearing));
    const score = across * 3 - rankOf(k) * 0.3;
    if (score > ps) { ps = score; pick = s; }
  }
  return pick.replace(STREET_TYPE, '').trim();
}

// The stop at position k of a direction: id, name ("Street at Cross street"), place, metres along.
function stopAt(G, route, k) {
  const { node, m } = route.nodes[k];
  const along = nameOf(G, route.nodes[k].edge) || nameOf(G, route.nodes[k + 1]?.edge ?? -1);
  const E = G.streets.edges;
  let cross = '';
  let rank = Infinity;
  for (let j = G.inc0[node]; j < G.inc0[node + 1]; j++) {
    const n = nameOf(G, G.inc[j]);
    const c = E.cls[G.inc[j]];
    if (n && n !== along && c < rank) { rank = c; cross = n; }
  }
  const name = along && cross ? `${along} at ${cross}` : along || cross || 'Bus stop';
  return { id: `P${node}`, name, lon: G.lon[node], lat: G.lat[node], m: Math.round(m), node, rank, named: Boolean(cross) };
}

// Junctions along a direction (where a stop can go): positions k into route.nodes.
const junctions = (G, route) => route.nodes.flatMap(({ node }, k) =>
  (G.junction[node] || k === 0 || k === route.nodes.length - 1 ? [k] : []));

// Rail stations and streetcar stops a direction passes: stops at the nearest point along it.
function railOn(G, route, railStops) {
  const out = [];
  for (const s of railStops) {
    const reach = s.streetcar ? STREETCAR_STOP_NEAR_M : STATION_NEAR_M;
    let best = -1;
    let bestM = reach;
    route.nodes.forEach(({ node }, k) => {
      const d = metres(G, node, s.lon, s.lat);
      if (d < bestM) { bestM = d; best = k; }
    });
    if (best < 0) continue;
    // A streetcar stop is named for the street crossing the streetcar's: name it from the bus's street instead.
    const name = s.streetcar ? stopAt(G, route, best).name : s.name;
    out.push({ id: s.id, name, lon: s.lon, lat: s.lat, m: Math.round(route.nodes[best].m), k: best });
  }
  return out;
}

// Stops along a direction: the anchors given (sorted by m), plus stops at cross streets about every
// STOP_SPACING_M where the gaps are long, and at the ends if no anchor is near them.
function fillStops(G, route, anchorsIn) {
  const kept = [];
  for (const f of anchorsIn.slice().sort((a, b) => a.m - b.m)) {
    if (!kept.length || f.m - kept[kept.length - 1].m > STOP_SPACING_M / 2) kept.push(f);
  }
  const last = route.nodes.length - 1;
  const ends = [];
  if (!kept.length || kept[0].m > STOP_SPACING_M / 2) ends.push(stopAt(G, route, 0));
  if (!kept.length || route.lengthM - kept[kept.length - 1].m > STOP_SPACING_M / 2) ends.push(stopAt(G, route, last));
  const anchors = [...kept, ...ends].sort((a, b) => a.m - b.m);
  const J = junctions(G, route);
  const stops = [];
  for (let a = 0; a < anchors.length; a++) {
    stops.push(anchors[a]);
    if (a === anchors.length - 1) break;
    let at = anchors[a].m;
    const until = anchors[a + 1].m;
    while (until - at > STOP_WINDOW[1]) {
      let pick = null;
      let score = -Infinity;
      for (const k of J) {
        const m = route.nodes[k].m;
        if (m < at + STOP_WINDOW[0] || m > Math.min(at + STOP_WINDOW[1], until - STOP_WINDOW[0] * 0.8)) continue;
        const s = stopAt(G, route, k);
        const sc = -Math.abs(m - at - STOP_SPACING_M) / 100 + (s.rank <= 3 ? 4 - s.rank : 0) + (s.named ? 0 : -3);
        if (sc > score) { score = sc; pick = s; }
      }
      if (!pick) { // a long stretch with no junctions: the next one after it, named if possible
        const after = J.filter((j) => route.nodes[j].m >= at + STOP_WINDOW[0] && route.nodes[j].m < until - 150);
        if (!after.length) break;
        const first = route.nodes[after[0]].m;
        const named = after.map((k) => stopAt(G, route, k)).find((st) => st.named && st.m < first + 250);
        pick = named ?? stopAt(G, route, after[0]);
      }
      stops.push(pick);
      at = pick.m;
    }
  }
  return stops;
}

// A stop you placed partway along a street (the route tool's Stops mode): its key is 'M' and the point clicked, lon_lat
// × 1e5. Each direction's platform is the nearest point on its path, within `within` metres. A street stop named for
// the nearest cross street ("Dufferin Street near Bloor Street West"); or null.
export const midKey = (lon, lat) => `M${Math.round(lon * 1e5)}_${Math.round(lat * 1e5)}`;
const midPoint = (key) => key.slice(1).split('_').map((x) => Number(x) / 1e5);
function midStop(G, route, J, key, within) {
  const [lon, lat] = midPoint(key);
  const P = route.path;
  let best = null;
  let bestD = within;
  let m = 0;
  for (let i = 1; i < P.length; i++) {
    const [ax, ay] = P[i - 1];
    const dx = (P[i][0] - ax) * G.kx;
    const dy = (P[i][1] - ay) * G.ky;
    const L = Math.hypot(dx, dy);
    const px = (lon - ax) * G.kx;
    const py = (lat - ay) * G.ky;
    const t = L ? Math.max(0, Math.min(1, (px * dx + py * dy) / (L * L))) : 0;
    const d = Math.hypot(px - t * dx, py - t * dy);
    if (d < bestD) { bestD = d; best = { lon: ax + (P[i][0] - ax) * t, lat: ay + (P[i][1] - ay) * t, m: m + t * L, i }; }
    m += L;
  }
  if (!best) return null;
  const along = nameOf(G, route.nodes.find((s) => s.i >= best.i)?.edge ?? -1);
  let near = -1;
  for (const k of J) if (near < 0 || Math.abs(route.nodes[k].m - best.m) < Math.abs(route.nodes[near].m - best.m)) near = k;
  const at = near >= 0 ? stopAt(G, route, near) : null;
  const cross = at?.named ? at.name.split(' at ').pop() : '';
  const name = along && cross && cross !== along ? `${along} near ${cross}` : along || at?.name || 'Bus stop';
  return { id: key, key, name, lon: best.lon, lat: best.lat, m: Math.round(best.m) };
}

// The inbound platform for an outbound stop s: same id if inbound passes it, else the nearest inbound junction
// within PAIR_M; or null.
function pairOf(G, back, s, backJ) {
  const own = s.id.startsWith('P') ? back.nodes.findIndex(({ node }) => `P${node}` === s.id) : -1;
  if (own >= 0) return { ...s, m: Math.round(back.nodes[own].m) };
  if (!s.id.startsWith('P')) return null; // stations are matched separately
  let best = -1;
  let bestM = PAIR_M;
  for (const k of backJ) {
    const d = metres(G, back.nodes[k].node, s.lon, s.lat);
    if (d < bestM) { bestM = d; best = k; }
  }
  if (best < 0) return null;
  const p = stopAt(G, back, best);
  return { ...p, name: s.name };
}

// The stops of both directions, with the player's changes (keys removed, junction ids and midKeys added):
// {out: [stop], back: [stop], choices: [{id, name, lon, lat}], count}. A stop: {id, key, name, lon, lat, m}.
export function routeStops(G, r, railStops, removed = [], added = []) {
  const { out, back } = r;
  const rem = new Set(removed);
  const add = new Set(added);
  const outJ = junctions(G, out);
  const backJ = junctions(G, back);
  // Your stops partway along: outbound where it passes the point, its inbound platform nearby (or inbound's alone).
  const mids = [...add].filter((k) => k.startsWith('M'));
  const midOut = mids.map((k) => midStop(G, out, outJ, k, MID_M)).filter(Boolean);
  // Outbound: suggestions, plus your stops and the junctions you added (the suggestions stay where they were).
  const outStops = fillStops(G, out, railOn(G, out, railStops)).map((s) => ({ ...s, key: s.id }));
  const have = new Set(outStops.map((s) => s.id));
  const midBack = [];
  for (const k of outJ) {
    const s = stopAt(G, out, k);
    if (add.has(s.id) && !have.has(s.id)) { outStops.push({ ...s, key: s.id }); have.add(s.id); }
  }
  // Inbound: the pairs, rail stops on its own way, then its own stops in the gaps.
  const anchors = new Map();
  for (const s of outStops) {
    const p = pairOf(G, back, s, backJ);
    if (p && !anchors.has(p.id)) anchors.set(p.id, { ...p, key: s.key });
  }
  for (const s of midOut) {
    const p = midStop(G, back, backJ, s.key, PAIR_M);
    // (the same id where it is the same place, a two-way street; its own across a divided road)
    if (p) midBack.push({ ...p, id: Math.hypot((p.lon - s.lon) * G.kx, (p.lat - s.lat) * G.ky) < 3 ? s.id : midKey(p.lon, p.lat) });
  }
  for (const k of mids) {
    if (midOut.some((s) => s.key === k)) continue;
    const p = midStop(G, back, backJ, k, MID_M);
    if (p) midBack.push(p);
  }
  for (const s of midOut) { outStops.push(s); have.add(s.id); }
  for (const s of railOn(G, back, railStops)) if (!anchors.has(s.id)) anchors.set(s.id, { ...s, key: s.id });
  const backStops = fillStops(G, back, [...anchors.values()]).map((s) => ({ ...s, key: s.key ?? s.id }));
  const haveBack = new Set(backStops.map((s) => s.id));
  for (const s of midBack) if (!haveBack.has(s.id)) { backStops.push(s); haveBack.add(s.id); }
  for (const k of backJ) {
    const s = stopAt(G, back, k);
    if (add.has(s.id) && !haveBack.has(s.id) && !have.has(s.id)) { backStops.push({ ...s, key: s.id }); haveBack.add(s.id); }
  }
  const clean = (list) => {
    const seen = new Set();
    return list.filter((s) => !rem.has(s.key) && !seen.has(s.id) && seen.add(s.id)).sort((a, b) => a.m - b.m)
      .map(({ id, key, name, lon, lat, m }) => ({ id, key, name, lon, lat, m }));
  };
  const o = clean(outStops);
  const b = clean(backStops);
  const choices = new Map();
  for (const [route, J] of [[out, outJ], [back, backJ]]) {
    for (const k of J) {
      const { id, name, lon, lat } = stopAt(G, route, k);
      choices.set(id, { id, name, lon, lat });
    }
  }
  return { out: o, back: b, choices: [...choices.values()], count: new Set([...o, ...b].map((s) => s.key)).size };
}

// A route along the streets through these points in order (streetcar stops), as one direction (see direction()).
export function streetPath(G, points) {
  const cands = points.map(([lo, la]) => candidates(G, lo, la));
  if (cands.includes(null)) return { error: 'A point is not near a street.' };
  return direction(G, cands, points);
}

// A bus route's turnaround: the streets a bus drives from the end of one direction (a service def: path,
// road.edges) to the first stop of the other ([lon, lat] points, after the first direction's last point), going
// on the way it came (round the block) where it can, else turning back; null if there is no way.
export function turnaround(G, a, b) {
  const E = G.streets.edges;
  const ea = a.road?.edges?.at(-1);
  const eb = b.road?.edges?.[0];
  if (ea === undefined || eb === undefined) return null;
  const nearer = (e, [lon, lat]) => (metres(G, E.a[e], lon, lat) <= metres(G, E.b[e], lon, lat) ? E.a[e] : E.b[e]);
  const n0 = nearer(ea, a.path.at(-1));
  const n1 = nearer(eb, b.path[0]);
  const pts = [];
  if (n0 !== n1) {
    let r = null;
    for (const arr of [ea, -1]) {
      r = search(G, new Map([[n0, { cost: 0, arr }]]), new Map([[n1, 0]]), G.lon[n1], G.lat[n1]).get(n1);
      if (r) break;
    }
    if (!r) return null;
    let u = n0;
    for (const e of r.slots) {
      const ek = G.edge[e];
      const seg = [];
      let x = G.streets.nodes[2 * E.a[ek]];
      let y = G.streets.nodes[2 * E.a[ek] + 1];
      const g = G.streets.geom[ek];
      for (let j = 0; j < g.length; j += 2) { x += g[j]; y += g[j + 1]; seg.push([x / 1e5, y / 1e5]); }
      if (E.a[ek] !== u) seg.reverse();
      pts.push(...seg);
      u = G.to[e];
      pts.push([G.lon[u], G.lat[u]]);
    }
  }
  // Then along the other direction to its first stop.
  const stop = b.stops[0][1];
  let m = 0;
  for (let i = 1; i < b.path.length && m < stop; i++) {
    const [p, q] = [b.path[i - 1], b.path[i]];
    const d = Math.hypot((q[0] - p[0]) * G.kx, (q[1] - p[1]) * G.ky);
    if (m + d >= stop) { const f = (stop - m) / (d || 1); pts.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]); break; }
    pts.push(q);
    m += d;
  }
  return pts;
}

// The streets of a direction, for transit.js (roadOf): street edges in order and metres along at each end.
export const roadAlong = (G, route) => ({
  edges: route.nodes.slice(1).map((n) => n.edge),
  ends: route.nodes.slice(1).map((n) => Math.round(n.m)),
});

// Metres along a direction at each waypoint.
export const waypointMetres = (route) => {
  const at = new Map(route.nodes.map((n) => [n.i, n.m]));
  return route.wpAt.map((i) => Math.round(at.get(i)));
};
