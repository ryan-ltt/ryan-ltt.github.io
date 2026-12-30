// Streets drawn lane by lane up close (SPEC §12.5 stage 2 groundwork, player's ask 2026-12-20: see changes take
// effect). From zoom MIN_Z, the streets in view are drawn at their real width from streets.json's lane fields
// (pipeline/streets.py): the carriageway, each traffic lane with its lines, a centre turn lane, bus lanes (red),
// painted or protected bike lanes (green), street parking (curb: the City's parking by-laws over OpenStreetMap,
// pipeline/curbs.py; parking only outside rush hours is drawn in its curb lane, in shorter bays) and sidewalks.
// Where a street's layout changes partway along, the two layouts blend into each other. Junctions are drawn whole: the road surface between the streets' mouths, curb corners rounded, sidewalks around
// the corners, and crosswalks where there are signals (signals.json, mid-block crossings too). Streetcar and LRT track
// at street level (streettrack.json) is drawn rail by rail on its bed, with platforms at the stops that have them;
// elevated LRT track on a deck above the street, with its shadow.
// Streets you build are drawn from their kind (playerstreets.js); streets you changed (widened, bus and bike lanes,
// one-way, slower), as they are now: arrows down one-way streets, humps and new speed limits on those you slowed.
//
// Widths and offsets are metres, turned into pixels by zoom (MapLibre draws 512-pixel tiles), so the lanes keep their
// real size as the map zooms. Offsets are to the right of a street's a→b direction, where its forward lanes run.

import { setTrackLines } from './layers.js';
import { applyRules, removedStreets, RULE_FIELDS } from '../sim/playerstreets.js';
import { drawnLanes, laneState } from '../sim/buslanes.js';
import { insideOf, joinHalves, joinRamps, joinStubs } from '../sim/stubs.js';
import { deckPlatforms, deckTracks, quadTracks } from './decks.js';
import { CENTRE_M, edgeSection, LANE_M, section, VERGE_M, WALK_M } from './section.js';

export const LANES_MIN_Z = 16;
const TRIM_M = 9; // lane lines stop short of a junction (your streets; the city's stop at the crossing road's curb)
const INSIDE_M = 30; // a piece shorter than this at a junction is part of it: plain road
const CROSS_M = 3; // a crosswalk's width
const NEAR_SIGNAL_M = 35; // a signal on a street this close to a junction is the junction's
const CORNER_M = { minor: 5, major: 8 }; // curb radius at a corner, by the bigger street
const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary']);
const SEAM_M = 10; // where a street's layout changes partway along, the two are blended over this each side
const MEDIAN_M = 45; // a road's two halves (one-way, same name, opposite ways) within this are one divided road
const KX = 111320 * Math.cos((43.7 * Math.PI) / 180); // metres per degree of longitude here (latitude: 111132)
const UPPER_M = 10.5; // a deck higher than this is over another line's (decks.js)
const SHADOW_M = 5; // an elevated deck's shadow falls this far east
const CELL = 0.004;
const ARROW_EVERY_M = 70; // along a one-way street
const HUMP_EVERY_M = 80; // along a street with traffic calming
const HUMP_M = 3.5; // a hump's length along the street
const MAX_EDGES = 6000; // in view at once (a dense downtown view at zoom 16 is about 3,000)

const EMPTY = { type: 'FeatureCollection', features: [] };
// Metres to pixels at zoom 16 and 22, at Toronto's latitude (MapLibre: 512-pixel tiles).
const PX16 = 1 / ((40075016.686 * Math.cos((43.7 * Math.PI) / 180)) / (512 * 2 ** 16));
const px = (prop) => ['interpolate', ['exponential', 2], ['zoom'], LANES_MIN_Z, ['*', ['get', prop], PX16], 22, ['*', ['get', prop], PX16 * 64]];

// Colours (theme.js darkens each: keep them unique to these layers).
export const LANE_COLOURS = {
  walk: '#ece3d4', asphalt: '#c8bfae', park: '#b8af9d', bus: '#df9286', bike: '#8cc091', offpeak: '#bfb6a5',
  line: '#fbf9f4', centre: '#e2b43c', plaza: '#dcc49c',
  trackbed: '#bdb4a3', lrtbed: '#aaa294', rail: '#8a8377', platform: '#e6ddcc', platedge: '#e8c14a',
  deck: '#ddd3c1', deckedge: '#a39a8b', shadow: '#6b6051', hump: '#e0c48e', limit: '#3b2f23', limitHalo: '#fffaf1',
};

/** The flat decks' layers (3D raises them instead: decks.js; their shadows stay). */
export const FLAT_DECKS = ['', '2'].flatMap((n) => ['deckedge', 'deck', 'upband', 'upplatform', 'upplatedge', 'uprail'].map((t) => `lanes-${t}${n}`));

export function addLaneLayers(map, before) {
  map.addSource('lanes', { type: 'geojson', data: EMPTY });
  const layer = (id, filter, paint, layout = {}) => map.addLayer({
    id, type: 'line', source: 'lanes', minzoom: LANES_MIN_Z, filter,
    layout: { 'line-cap': 'butt', 'line-join': 'round', ...layout }, paint,
  }, before);
  const fill = (t, colour, cap = 'butt') => layer(`lanes-${t}`, ['==', ['get', 't'], t],
    { 'line-color': colour, 'line-width': px('w'), 'line-offset': px('o') }, { 'line-cap': cap });
  fill('walk', LANE_COLOURS.walk);
  fill('asphalt', LANE_COLOURS.asphalt, 'round');
  map.addLayer({ id: 'lanes-junction', type: 'fill', source: 'lanes', minzoom: LANES_MIN_Z,
    filter: ['==', ['get', 't'], 'junction'], paint: { 'fill-color': LANE_COLOURS.asphalt } }, before);
  fill('plaza', LANE_COLOURS.plaza); // (a car-free street of yours, paved kerb to kerb)
  layer('lanes-park', ['==', ['get', 't'], 'park'], { 'line-color': LANE_COLOURS.park, 'line-width': px('w'),
    'line-offset': px('o'), 'line-dasharray': [2.6, 0.12] }); // (bays about 6 m long)
  layer('lanes-offpeak', ['==', ['get', 't'], 'offpeak'], { 'line-color': LANE_COLOURS.offpeak, 'line-width': px('w'),
    'line-offset': px('o'), 'line-dasharray': [1.2, 0.5] });
  fill('bus', LANE_COLOURS.bus);
  fill('bike', LANE_COLOURS.bike);
  layer('lanes-line', ['==', ['get', 't'], 'line'], { 'line-color': LANE_COLOURS.line, 'line-width': px('w'),
    'line-offset': px('o'), 'line-dasharray': [3, 4] });
  layer('lanes-edge', ['==', ['get', 't'], 'edge'], { 'line-color': LANE_COLOURS.line, 'line-width': px('w'),
    'line-offset': px('o') });
  layer('lanes-centre', ['==', ['get', 't'], 'centre'], { 'line-color': LANE_COLOURS.centre, 'line-width': px('w'),
    'line-offset': px('o') });
  fill('trackbed', LANE_COLOURS.trackbed);
  fill('lrtbed', LANE_COLOURS.lrtbed);
  // A line's colour along its tracks (both of a double track), fading in as its route line fades out (layers.js).
  layer('lanes-band', ['==', ['get', 't'], 'band'], { 'line-color': ['get', 'c'], 'line-width': px('w'),
    'line-offset': px('o'), 'line-opacity': ['interpolate', ['linear'], ['zoom'], 16, 0.3, 17, 0.7] });
  layer('lanes-tunnel', ['==', ['get', 't'], 'tunnel'], { 'line-color': ['get', 'c'], 'line-width': px('w'),
    'line-opacity': ['interpolate', ['linear'], ['zoom'], 16, 0.25, 17, 0.5], 'line-dasharray': [1.5, 1] });
  layer('lanes-cross', ['==', ['get', 't'], 'cross'], { 'line-color': LANE_COLOURS.line, 'line-width': px('w'),
    'line-dasharray': [0.2, 0.2] }); // (zebra bars 0.6 m wide, the width of the crosswalk 3 m)
  fill('hump', LANE_COLOURS.hump); // (across the street)
  layer('lanes-mark', ['==', ['get', 't'], 'mark'], { 'line-color': LANE_COLOURS.line, 'line-width': px('w') });
  map.addLayer({ id: 'lanes-limit', type: 'symbol', source: 'lanes', minzoom: LANES_MIN_Z + 0.5, filter: ['==', ['get', 't'], 'limit'],
    layout: { 'text-field': ['get', 'c'], 'text-font': ['Noto Sans Bold'], 'text-size': 13 },
    paint: { 'text-color': LANE_COLOURS.limit, 'text-halo-color': LANE_COLOURS.limitHalo, 'text-halo-width': 1.5 } }, before);
  fill('platform', LANE_COLOURS.platform);
  fill('platedge', LANE_COLOURS.platedge);
  fill('rail', LANE_COLOURS.rail);
  // Elevated track: over all of the street, its shadow to the south-east; where two lines meet, the upper over the lower.
  const [sx, sy] = [SHADOW_M * PX16, 0.7 * SHADOW_M * PX16];
  for (const n of ['', '2']) {
    const id = (t) => `${t}${n}`;
    const of = (t) => ['==', ['get', 't'], id(t)];
    layer(`lanes-${id('shadow')}`, of('shadow'), { 'line-color': LANE_COLOURS.shadow, 'line-width': px('w'), 'line-offset': px('o'),
      'line-opacity': 0.5, 'line-translate': ['interpolate', ['exponential', 2], ['zoom'], LANES_MIN_Z, ['literal', [sx, sy]], 22, ['literal', [sx * 64, sy * 64]]],
      'line-blur': ['interpolate', ['exponential', 2], ['zoom'], LANES_MIN_Z, PX16, 22, PX16 * 64] });
    fill(id('deckedge'), LANE_COLOURS.deckedge);
    fill(id('deck'), LANE_COLOURS.deck);
    layer(`lanes-${id('upband')}`, of('upband'), { 'line-color': ['get', 'c'], 'line-width': px('w'),
      'line-opacity': ['interpolate', ['linear'], ['zoom'], 16, 0.3, 17, 0.7] });
    for (const t of ['platform', 'platedge', 'rail']) fill(id(`up${t}`), LANE_COLOURS[t]);
  }
}

// Long work here is done in slices, so the map keeps drawing: await breathe() lets it, once SLICE_MS have gone by.
const SLICE_MS = 6;
let sliceFrom = 0;
async function breathe() {
  if (performance.now() - sliceFrom < SLICE_MS) return;
  await new Promise((r) => { setTimeout(r); });
  sliceFrom = performance.now();
}

// The city's streets, indexed by cell once loaded.
let data = null;
let raw = null;
let curbState = null; // {nodes, edges, curb0 (the city's), curb (with your plans), skip}: curbs()
let changes = []; // your open plans that change the city's streets, in order (streetsForSim's: playerstreets.js applyRules, buslanes.js laneState)
function load() {
  raw ??= Promise.all(['streets', 'signals', 'streettrack'].map((n) => fetch(`data/toronto/${n}.json`).then((r) => r.json())));
  data ??= raw.then(async ([s0, signalsData, trackData]) => {
    // (widened, one-way and slower streets: their fields as they are now, the junctions shaped around them)
    // (and bus lanes, the city's and yours: red, a lane added where one takes the parking)
    const s = { ...s0, edges: { ...s0.edges } };
    for (const f of [...RULE_FIELDS, 'bike', 'bikeSide']) if (s0.edges[f]) s.edges[f] = Array.from(s0.edges[f]);
    applyRules(s.edges, changes);
    const st = laneState(s.edges, changes);
    if (st.n) {
      const X = s.edges;
      X.carfree = st.carfree;
      X.mid = new Uint8Array(X.a.length);
      for (let k = 0; k < X.a.length; k++) {
        if (st.hrs[2 * k] || st.hrs[2 * k + 1] || st.only[k]) {
          const d = drawnLanes(st, X, k, { f: X.lanesF[k], b: X.lanesB[k], busF: X.busF[k], busB: X.busB[k], curb: X.curb?.[k] ?? 10 });
          X.lanesF[k] = d.f;
          X.lanesB[k] = d.b;
          X.busF[k] = d.busF;
          X.busB[k] = d.busB;
          X.mid[k] = d.mid ?? 0;
          if (X.curb) X.curb[k] = d.curb;
        }
        // (your bike lanes: on that side, in a traffic lane taken or the parking; along a->b, forward is the right side)
        for (const [i, f, side] of [[2 * k, 'lanesF', 1], [2 * k + 1, 'lanesB', 2]]) {
          if (!st.bike[i] || !X.bike) continue;
          X.bike[k] = Math.max(X.bike[k], st.bike[i]);
          if (X.bikeSide) X.bikeSide[k] |= side;
          if (st.diet[i] && X[f][k]) X[f][k] = Math.max(1, X[f][k] - 1);
          if (st.bikePark[i] && X.curb) X.curb[k] &= side === 1 ? ~3 : ~12;
        }
      }
    }
    const E = s.edges;
    const gone = removedStreets(changes);
    for (const k of gone.twoway) E.oneway[k] = 0;
    if (E.curb) for (const k of gone.city.keys()) E.curb[k] = 0;
    curbState = { nodes: s.nodes, edges: E, curb0: s0.edges.curb, curb: E.curb, skip: s.classes.map((c) => c === 'motorway' || c === 'trail') };
    const lines = new Array(E.a.length);
    const cells = new Map();
    const deg = new Uint16Array(s.nodes.length / 2);
    const trail = s.classes.indexOf('trail');
    for (let k = 0; k < E.a.length; k++) {
      if (!(k & 255)) await breathe();
      if (E.cls[k] === trail || !E.lanesF || gone.city.has(k)) continue;
      deg[E.a[k]]++;
      deg[E.b[k]]++;
      let x = s.nodes[2 * E.a[k]];
      let y = s.nodes[2 * E.a[k] + 1];
      const pts = [[x / 1e5, y / 1e5]];
      const g = s.geom[k];
      for (let j = 0; j < g.length; j += 2) { x += g[j]; y += g[j + 1]; pts.push([x / 1e5, y / 1e5]); }
      pts.push([s.nodes[2 * E.b[k]] / 1e5, s.nodes[2 * E.b[k] + 1] / 1e5]);
      lines[k] = pts;
      const seen = new Set();
      for (const [lon, lat] of pts) {
        const key = `${Math.floor(lon / CELL)},${Math.floor(lat / CELL)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(k);
      }
    }
    // A stub at a junction is part of the street it leads to.
    const skip = (k) => !lines[k];
    const J0 = joinStubs(E, skip);
    for (const [k, [o, end, same, mid]] of J0.into) {
      const own = same ? lines[k] : lines[k].slice().reverse();
      lines[o] = end ? [...lines[o], ...own.slice(1)] : [...own, ...lines[o].slice(1)];
      deg[mid] = 0;
      lines[k] = undefined;
      for (const [lon, lat] of own) {
        const key = `${Math.floor(lon / CELL)},${Math.floor(lat / CELL)}`;
        const list = cells.get(key);
        if (!list) cells.set(key, [o]); else if (!list.includes(o)) list.push(o);
      }
    }
    const whole = { a: E.a, b: E.b, len: E.len };
    Object.assign(E, { a: J0.a, b: J0.b, len: J0.len });
    for (let k = 0; k < lines.length; k++) if (lines[k]) lines[k] = simplify(lines[k], 2);
    const spots = signalsData.edges.map((k, i) => (k >= 0 ? J0.spot(k, signalsData.at[i]) : [k, signalsData.at[i]]));
    const signals = { ...signalsData, edges: spots.map((x) => x[0]), at: spots.map((x) => x[1]) };
    // Divided roads (Spadina, University): each half is its own one-way edge, or near a junction a one-way piece
    // runs beside the two-way street (a turn lane, a streetcar platform). The side facing the other half is the
    // median: no sidewalk, parking or bike lane there, and the median itself filled in.
    // (by the city's own one-way halves: a median stays when you turn one)
    const oneway = s0.edges.oneway;
    const medSide = new Uint8Array(E.a.length);
    const medGap = new Float32Array(E.a.length);
    for (let k = 0; k < E.a.length; k++) {
      if (!(k & 255)) await breathe();
      if (!lines[k] || !E.name[k]) continue;
      const [m, u] = middle(lines[k]);
      let best = null;
      const cx = Math.floor(m[0] / CELL);
      const cy = Math.floor(m[1] / CELL);
      for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) {
        for (const o of cells.get(`${i},${j}`) ?? []) {
          if (o === k || !lines[o] || E.name[o] !== E.name[k] || (!oneway[k] && !oneway[o])) continue;
          const [p, v] = nearest(lines[o], m);
          const dx = (p[0] - m[0]) * KX;
          const dy = (p[1] - m[1]) * 111132;
          const d = Math.hypot(dx, dy);
          const dot = u[0] * v[0] + u[1] * v[1];
          if (d < 2 || d > MEDIAN_M || (oneway[k] && oneway[o] ? dot > -0.7 : Math.abs(dot) < 0.7)) continue;
          const across = Math.abs(dx * u[1] - dy * u[0]); // (perpendicular to this half)
          if (across < 0.8 * d) continue;
          if (!best || d < best.d) best = { d, side: dx * u[1] - dy * u[0] > 0 ? 1 : 2 };
        }
      }
      if (best) { medSide[k] = best.side; medGap[k] = best.d; }
    }
    E.medSide = medSide;
    E.medGap = medGap;
    for (const [k, [o,, same]] of [...J0.into].reverse()) {
      medSide[k] = same ? medSide[o] : [0, 2, 1][medSide[o]];
      medGap[k] = medGap[o];
    }
    curbState.edges = { ...E, ...whole };
    // A divided road's halves join into one street side by side, and ramps leave and join at the outside lanes: no
    // junction there, and nothing between the two where they still touch.
    const noses = [];
    const at = new Map();
    for (let k = 0; k < lines.length; k++) if (lines[k] && E.a[k] !== E.b[k]) for (const v of [E.a[k], E.b[k]]) { if (!at.has(v)) at.set(v, []); at.get(v).push(k); }
    const lineFrom = (k, v) => (E.a[k] === v ? lines[k] : lines[k].slice().reverse());
    const halfLanes = (k) => { const d = edgeSection(E, k); return Math.max(1, d.f || d.b) * LANE_M / 2; };
    const joins = joinHalves(E, at, lineFrom, halfLanes, (k) => (E.centre[k] ? CENTRE_M / 2 : 0), KX, 111132);
    const ramps = joinRamps(E, at, lineFrom, halfLanes, KX, 111132);
    for (const [v, { halves, long, ramp, main, side }] of [...joins, ...ramps]) {
      for (const [k, bend] of halves) lines[k] = E.a[k] === v ? bend(lines[k]) : bend(lines[k].slice().reverse()).reverse();
      if (!long) continue;
      deg[v] = 2;
      const two = ramp === undefined ? halves.map(([k]) => k) : [ramp, main];
      const [p, q] = two.map((k) => lineFrom(k, v));
      const [half, other] = two.map((k) => section(edgeSection(E, k))[0].w / 2);
      const L = Math.min(lengthM(p), lengthM(q)) - 1;
      let m = 4; // (how far on the two roads still touch)
      while (m < Math.min(L, 60) && Math.hypot(...toM(along(p, m)[0], nearest(q, along(p, m)[0])[0])) < half + other + 1.5) m += 2;
      m = Math.min(m, L);
      // (each one's side towards the other: 0 right, 1 left, along its line)
      const inner = two.map((k) => [k, (ramp !== undefined && (k === main) === side > 0 ? 0 : 1) ^ (E.oneway[k] === 2 ? 1 : 0)]);
      noses.push({ v, m, inner, ring: [...sub(p, 0, m), ...sub(q, 0, m).reverse(), p[0]] });
    }
    const J = await junctions(s, E, lines, deg, signals, cells, noses);
    return { s, E, lines, cells, deg, ...J, trackData, strips: new Map(), motorway: s.classes.indexOf('motorway') };
  });
  return data;
}

// Local metres around a point and back.
const toM = (p, o) => [(p[0] - o[0]) * KX, (p[1] - o[1]) * 111132];
const toLL = (m, o) => [o[0] + m[0] / KX, o[1] + m[1] / 111132];

// The point m metres along a line from its start (metres from lon/lat), and the line's direction there.
function along(pts, m) {
  for (let i = 0; i < pts.length - 1; i++) {
    const d = toM(pts[i + 1], pts[i]);
    const L = Math.hypot(d[0], d[1]);
    if (!L) continue;
    if (m <= L || i === pts.length - 2) {
      const f = Math.min(1, m / L);
      return [[pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f], [d[0] / L, d[1] / L]];
    }
    m -= L;
  }
  return [pts[pts.length - 1], [1, 0]];
}

// The shape round some points.
function hull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const side = (list) => {
    const h = [];
    for (const q of list) {
      while (h.length > 1 && (h.at(-1)[0] - h.at(-2)[0]) * (q[1] - h.at(-2)[1]) - (h.at(-1)[1] - h.at(-2)[1]) * (q[0] - h.at(-2)[0]) <= 0) h.pop();
      h.push(q);
    }
    return h.slice(0, -1);
  };
  const r = [...side(p), ...side(p.reverse())];
  return [...r, r[0]];
}

// An arc around c (metres) of radius r from angle a0 to a1 the short way, as points.
function arc(c, r, a0, a1, n = 8) {
  let d = a1 - a0;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  const out = [];
  for (let i = 0; i <= n; i++) out.push([c[0] + r * Math.cos(a0 + (d * i) / n), c[1] + r * Math.sin(a0 + (d * i) / n)]);
  return out;
}

// Every junction drawn whole. Each street leaving a junction has a mouth: its curbs (the road surface's edges,
// parking and bike lanes in) left and right of its way out. Going round the junction, the corner between one street's
// left curb and the next one's right curb is rounded where the streets meet at a corner (not straight through, not a
// median, not a piece inside the junction). The road surface is the shape round all the mouths and corners; each
// street's strips stop at its corner's end on that side (trims), and its markings before a crosswalk.
// Returns trims (per edge end and side: index 4k + 2·end + side, side 0 right 1 left along a→b), stops (markings, per
// edge end: 2k + end), shapes [{v, ring, arcs: [{t, pts}], cross: [[p, q]]}] and a cell index of the shapes.
async function junctions(s, E, lines, deg, signals, cells, noses) {
  const nE = E.a.length;
  const trims = new Float32Array(4 * nE);
  const stops = new Float32Array(2 * nE);
  const at = new Map();
  const marks = []; // each junction node's signals
  signals.nodes.forEach((v, i) => {
    const k = signals.edges[i];
    if (v >= 0) marks.push([v, signals.cluster[i]]);
    else if (k >= 0 && signals.at[i] < NEAR_SIGNAL_M) marks.push([E.a[k], signals.cluster[i]]);
    else if (k >= 0 && E.len[k] - signals.at[i] < NEAR_SIGNAL_M) marks.push([E.b[k], signals.cluster[i]]);
  });
  const between = insideOf(E, (v) => deg[v], marks);
  const inside = (k) => between(k) || (E.len[k] < INSIDE_M && (deg[E.a[k]] > 2 || deg[E.b[k]] > 2));
  for (let k = 0; k < nE; k++) {
    if (!lines[k] || E.a[k] === E.b[k]) continue;
    for (const v of [E.a[k], E.b[k]]) if (deg[v] > 2) { if (!at.has(v)) at.set(v, []); at.get(v).push(k); }
  }
  // Signalled junctions: a signal on the node, or one mapped on a street within NEAR_SIGNAL_M of it (OSM often tags
  // the approaches), spread across the short pieces inside a junction (a divided road crosses it twice).
  const signalled = new Set();
  const midBlock = [];
  signals.nodes.forEach((v, i) => {
    if (v >= 0) { signalled.add(v); return; }
    const k = signals.edges[i];
    if (k < 0 || !lines[k]) return;
    const m = signals.at[i];
    if (m < NEAR_SIGNAL_M && deg[E.a[k]] > 2) signalled.add(E.a[k]);
    else if (E.len[k] - m < NEAR_SIGNAL_M && deg[E.b[k]] > 2) signalled.add(E.b[k]);
    else if (signals.ped[signals.cluster[i]]) midBlock.push(i);
  });
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < nE; k++) {
      if (!lines[k] || !inside(k)) continue;
      if (signalled.has(E.a[k]) && deg[E.b[k]] > 2) signalled.add(E.b[k]);
      if (signalled.has(E.b[k]) && deg[E.a[k]] > 2) signalled.add(E.a[k]);
    }
  }
  const shapes = [];
  const shapeCells = new Map();
  const nodeRoads = new Map(); // junction node -> {o, roads}, for its crosswalks
  const file = (sh, o) => {
    const key = `${Math.floor(o[0] / CELL)},${Math.floor(o[1] / CELL)}`;
    if (!shapeCells.has(key)) shapeCells.set(key, []);
    shapeCells.get(key).push(sh);
  };
  let count = 0;
  for (const [v, ks] of at) {
    if (!(++count & 63)) await breathe();
    const o = [s.nodes[2 * v] / 1e5, s.nodes[2 * v + 1] / 1e5];
    const roads = ks.map((k) => {
      const atA = E.a[k] === v;
      const pts = atA ? lines[k] : lines[k].slice().reverse();
      const [pm] = along(pts, Math.min(20, E.len[k] / 2)); // (its way out: towards a point down it, past any curve into the junction)
      const dm = toM(pm, o);
      const dl = Math.hypot(dm[0], dm[1]) || 1;
      const u = [dm[0] / dl, dm[1] / dl];
      const a = section(edgeSection(E, k))[0];
      const rab = a.o + a.w / 2;
      const lab = a.w / 2 - a.o;
      const walk = E.walk[k];
      const med = E.medSide[k];
      return {
        k, end: atA ? 0 : 1, u, n: [-u[1], u[0]], ang: Math.atan2(u[1], u[0]),
        R: atA ? rab : lab, L: atA ? lab : rab,
        walkR: atA ? walk & 1 : walk & 2, walkL: atA ? walk & 2 : walk & 1,
        medR: med === (atA ? 1 : 2), medL: med === (atA ? 2 : 1),
        inside: inside(k), major: MAJOR.has(s.classes[E.cls[k]]), tr: 0, tl: 0,
      };
    }).sort((p, q) => p.ang - q.ang);
    const corners = [];
    const arcs = [];
    for (let i = 0; i < roads.length; i++) {
      const p = roads[i];
      const q = roads[(i + 1) % roads.length];
      let turn = q.ang - p.ang;
      if (turn <= 0) turn += 2 * Math.PI;
      // where p's left curb meets q's right curb: p.L·n_p + a·u_p = −q.R·n_q + b·u_q
      const A = [p.L * p.n[0], p.L * p.n[1]];
      const B = [-q.R * q.n[0], -q.R * q.n[1]];
      const det = -p.u[0] * q.u[1] + q.u[0] * p.u[1];
      let a = 0;
      let b = 0;
      if (Math.abs(det) > 0.17) {
        const rx = B[0] - A[0];
        const ry = B[1] - A[1];
        a = (-rx * q.u[1] + q.u[0] * ry) / det;
        b = (p.u[0] * ry - p.u[1] * rx) / det;
      }
      const round = !p.inside && !q.inside && !p.medL && !q.medR && turn > 0.44 && turn < 2.8 && Math.abs(det) > 0.17;
      const r = (p.major || q.major) ? CORNER_M.major : CORNER_M.minor;
      const d = round ? r / Math.tan(turn / 2) : 0;
      if (round && a > -6 && b > -6 && a + d < 45 && b + d < 45) {
        p.tl = Math.max(0, a + d);
        q.tr = Math.max(0, b + d);
        const Ti = [A[0] + p.tl * p.u[0], A[1] + p.tl * p.u[1]];
        const Tj = [B[0] + q.tr * q.u[0], B[1] + q.tr * q.u[1]];
        // the centre: r in from both curbs, on the block's side (p's left, q's right)
        const c = [Ti[0] + r * p.n[0], Ti[1] + r * p.n[1]];
        const a0 = Math.atan2(Ti[1] - c[1], Ti[0] - c[0]);
        const a1 = Math.atan2(Tj[1] - c[1], Tj[0] - c[0]);
        corners.push(arc(c, r, a0, a1));
        arcs.push({ t: 'edge', pts: arc(c, r + 0.3, a0, a1), w: 0.12 });
        if (p.walkL && q.walkR) arcs.push({ t: 'walk', pts: arc(c, r - VERGE_M - WALK_M / 2, a0, a1), w: WALK_M });
      } else {
        const ok = Math.abs(det) > 0.17 && turn < Math.PI;
        p.tl = ok ? Math.min(30, Math.max(0, a)) : 0;
        q.tr = ok ? Math.min(30, Math.max(0, b)) : 0;
        corners.push([[A[0] + p.tl * p.u[0], A[1] + p.tl * p.u[1]], [B[0] + q.tr * q.u[0], B[1] + q.tr * q.u[1]]]);
      }
    }
    // The road surface: each mouth, then the corner after it.
    const ring = [];
    roads.forEach((p, i) => {
      ring.push([-p.R * p.n[0] + p.tr * p.u[0], -p.R * p.n[1] + p.tr * p.u[1]]);
      ring.push(...corners[i]);
    });
    ring.push(ring[0]);
    for (const p of roads) {
      const side = (left) => (p.end === 0 ? (left ? 1 : 0) : (left ? 0 : 1));
      trims[4 * p.k + 2 * p.end + side(false)] = p.tr;
      trims[4 * p.k + 2 * p.end + side(true)] = p.tl;
      stops[2 * p.k + p.end] = Math.max(p.tr, p.tl);
    }
    const sh = { ring: ring.map((m) => toLL(m, o)), arcs: arcs.map((x) => ({ ...x, pts: x.pts.map((m) => toLL(m, o)) })), cross: [] };
    shapes.push(sh);
    file(sh, o);
    nodeRoads.set(v, { o, roads });
  }
  // Crosswalks, per junction as people see it: the nodes a divided road makes (joined by the short pieces inside the
  // junction) are one, so each leg's crosswalk runs on one line across both halves, with a gap at the median. Pieces of
  // a street leaving side by side (a turn lane beside it) share one.
  const parent = new Map();
  const root = (v) => { while (parent.get(v) !== v) { parent.set(v, parent.get(parent.get(v))); v = parent.get(v); } return v; };
  for (const v of nodeRoads.keys()) parent.set(v, v);
  for (let k = 0; k < nE; k++) {
    if (lines[k] && inside(k) && parent.has(E.a[k]) && parent.has(E.b[k])) parent.set(root(E.a[k]), root(E.b[k]));
  }
  const groups = new Map();
  for (const v of nodeRoads.keys()) {
    const g = root(v);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(v);
  }
  for (const vs of groups.values()) {
    if (!vs.some((v) => signalled.has(v))) continue;
    const c = [0, 1].map((i) => vs.reduce((t, v) => t + nodeRoads.get(v).o[i], 0) / vs.length);
    const roads = vs.flatMap((v) => nodeRoads.get(v).roads.filter((p) => !p.inside).map((p) => ({ ...p, P: toM(nodeRoads.get(v).o, c) })));
    const legs = [];
    for (const p of roads) {
      const leg = legs.find((g) => E.name[g[0].k] === E.name[p.k] && g[0].u[0] * p.u[0] + g[0].u[1] * p.u[1] > 0.7);
      if (leg) leg.push(p); else legs.push([p]);
    }
    const cross = [];
    for (const leg of legs) {
      if (!leg.some((p) => p.walkR || p.walkL)) continue;
      let ux = 0;
      let uy = 0;
      for (const p of leg) { ux += p.u[0]; uy += p.u[1]; }
      const L = Math.hypot(ux, uy);
      const u = [ux / L, uy / L];
      const n = [-u[1], u[0]];
      const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
      const m = Math.max(...leg.map((p) => dot(p.P, u) + Math.max(p.tr, p.tl))) + 1 + CROSS_M / 2;
      const spans = leg.map((p) => {
        const sp = (m - dot(p.P, u)) / Math.max(0.3, dot(p.u, u)); // (along its own way out)
        stops[2 * p.k + p.end] = Math.max(stops[2 * p.k + p.end], sp + CROSS_M / 2 + 1);
        const at = [p.P[0] + sp * p.u[0], p.P[1] + sp * p.u[1]];
        const a = dot([at[0] - p.R * p.n[0], at[1] - p.R * p.n[1]], n);
        const b = dot([at[0] + p.L * p.n[0], at[1] + p.L * p.n[1]], n);
        return [Math.min(a, b), Math.max(a, b)];
      }).sort((x, y) => x[0] - y[0]);
      const merged = [];
      for (const sp of spans) {
        const last = merged[merged.length - 1];
        if (last && sp[0] <= last[1] + 1.5) last[1] = Math.max(last[1], sp[1]); else merged.push([...sp]);
      }
      for (const [lo, hi] of merged) {
        cross.push([[lo * n[0] + m * u[0], lo * n[1] + m * u[1]], [hi * n[0] + m * u[0], hi * n[1] + m * u[1]]].map((q) => toLL(q, c)));
      }
    }
    // (the middle of a wide one, between its halves, is road)
    const sh = { ring: vs.length > 2 ? hull(vs.map((v) => nodeRoads.get(v).o)) : null, arcs: [], cross };
    shapes.push(sh);
    file(sh, c);
  }
  // Signalled crossings partway along a street.
  midBlock.forEach((i) => {
    const k = signals.edges[i];
    const [p, u] = along(lines[k], signals.at[i]);
    const a = section(edgeSection(E, k))[0];
    const rn = [u[1], -u[0]];
    const R = a.o + a.w / 2;
    const L = a.w / 2 - a.o;
    const sh = { ring: null, arcs: [], cross: [[toLL([rn[0] * R, rn[1] * R], p), toLL([-rn[0] * L, -rn[1] * L], p)]] };
    shapes.push(sh);
    file(sh, p);
  });
  // Seams: where a street changes its layout partway along (a bike lane starts, parking ends, a lane is added), the
  // two layouts blend over SEAM_M each side of the join (drawn in slices, seamSlices) instead of meeting in a step.
  // Each strip pairs with the same kind on the same side, in order outward; one with no partner narrows to nothing.
  const seamCut = new Float32Array(2 * nE); // (per edge end: its strips, road surface too, stop short by this)
  const at2 = new Map();
  for (const { v, m, inner, ring } of noses) {
    for (const [k, side] of inner) trims[4 * k + (E.a[k] === v ? 0 : 2) + side] = m;
    const sh = { ring, arcs: [], cross: [] };
    shapes.push(sh);
    file(sh, [s.nodes[2 * v] / 1e5, s.nodes[2 * v + 1] / 1e5]);
  }
  for (let k = 0; k < nE; k++) {
    if (!lines[k] || E.a[k] === E.b[k]) continue;
    for (const v of [E.a[k], E.b[k]]) if (deg[v] === 2) { if (!at2.has(v)) at2.set(v, []); at2.get(v).push(k); }
  }
  const sig = (d) => JSON.stringify(d.map((p) => [p.t, Math.round(p.o * 2), Math.round(p.w * 2)]).sort());
  const byKind = (d) => {
    const g = new Map();
    for (const p of d) {
      const key = `${p.t}|${p.o > 0.5 ? 1 : p.o < -0.5 ? -1 : 0}`;
      if (!g.has(key)) g.set(key, []);
      g.get(key).push(p);
    }
    for (const list of g.values()) list.sort((a, b) => Math.abs(a.o) - Math.abs(b.o));
    return g;
  };
  for (const [v, ks] of at2) {
    if (!(++count & 63)) await breathe();
    if (ks.length !== 2 || ks[0] === ks[1] || inside(ks[0]) || inside(ks[1])) continue;
    const [k1, k2] = ks;
    const in1 = E.b[k1] === v; // (k1 runs into the join a→b, k2 out of it)
    const out2 = E.a[k2] === v;
    const into = in1 ? lines[k1] : lines[k1].slice().reverse();
    const out = out2 ? lines[k2] : lines[k2].slice().reverse();
    const L1 = lengthM(into);
    const L2 = lengthM(out);
    if (L1 < 9 || L2 < 9) continue;
    const A = section(edgeSection(E, k1)).map((p) => (in1 ? p : { ...p, o: -p.o }));
    const B = section(edgeSection(E, k2)).map((p) => (out2 ? p : { ...p, o: -p.o }));
    if (sig(A) === sig(B)) continue;
    const [, ua] = along(into, L1);
    const [, ub] = along(out, 0);
    if (ua[0] * ub[0] + ua[1] * ub[1] < 0.7) continue; // (not one street carrying on)
    const T1 = Math.min(SEAM_M, L1 / 3);
    const T2 = Math.min(SEAM_M, L2 / 3);
    seamCut[2 * k1 + (in1 ? 1 : 0)] = T1;
    seamCut[2 * k2 + (out2 ? 0 : 1)] = T2;
    const ga = byKind(A);
    const gb = byKind(B);
    const pairs = [];
    for (const key of new Set([...ga.keys(), ...gb.keys()])) {
      const la = ga.get(key) ?? [];
      const lb = gb.get(key) ?? [];
      for (let i = 0; i < Math.max(la.length, lb.length); i++) pairs.push([la[i], lb[i]]);
    }
    // (one with no partner ends against its neighbour towards the middle, wherever that goes)
    const ends = (p, to) => {
      const side = Math.sign(p.o);
      let by = null;
      for (const x of pairs) {
        if (!x[0] || !x[1] || x[0].t === 'asphalt') continue;
        const [own, far] = to ? x : [x[1], x[0]];
        if (own.o * side > 0 && own.o * side < p.o * side && (!by || own.o * side > by[0])) by = [own.o * side, far.o + (side * far.w) / 2];
      }
      return { ...p, w: 0, o: by ? by[1] : p.o };
    };
    const both = pairs.map(([a, b]) => { const [x, y] = [a ?? ends(b, false), b ?? ends(a, true)]; return [x.t, x.o, x.w, y.o, y.w]; });
    const sh = { ring: null, arcs: [], cross: [], seam: { path: [...sub(into, L1 - T1, L1), ...sub(out, 0, T2).slice(1)], pairs: both } };
    shapes.push(sh);
    file(sh, [s.nodes[2 * v] / 1e5, s.nodes[2 * v + 1] / 1e5]);
  }
  return { trims, stops, seamCut, shapes, shapeCells, inside };
}

// A seam drawn as short slices along its path, each strip's offset and width eased from one layout to the other.
function seamSlices(seam) {
  const out = [];
  const L = lengthM(seam.path);
  const n = Math.max(4, Math.ceil(L));
  const at = [];
  for (let i = 0; i <= n; i++) {
    const m = (i * L) / n;
    const [p] = along(seam.path, m);
    const d = toM(along(seam.path, Math.min(L, m + 2))[0], along(seam.path, Math.max(0, m - 2))[0]); // (its bends eased)
    const l = Math.hypot(d[0], d[1]) || 1;
    at.push([p, [d[1] / l, -d[0] / l]]);
  }
  const ease = (f) => f * f * (3 - 2 * f);
  for (const [t, oa, wa, ob, wb] of seam.pairs) {
    const pts = at.map(([p, r], i) => { const o = oa + (ob - oa) * ease(i / n); return toLL([r[0] * o, r[1] * o], p); });
    if (Math.abs(wa - wb) < 0.05) { out.push([t, pts, 0, wa]); continue; }
    for (let i = 0; i < n; i++) {
      const w = wa + (wb - wa) * ease((i + 0.5) / n);
      if (w < 0.05) continue;
      const [p, q] = [pts[i], pts[i + 1]]; // (each a little into the next: no gaps round a bend)
      const over = i < n - 1 ? 0.3 : 0;
      out.push([t, [p, [q[0] + (q[0] - p[0]) * over, q[1] + (q[1] - p[1]) * over]], 0, w]);
    }
  }
  return out;
}

// A line's length in metres, and the piece of it from s0 to s1 metres along.
function lengthM(pts) {
  let L = 0;
  for (let i = 0; i < pts.length - 1; i++) L += Math.hypot(...toM(pts[i + 1], pts[i]));
  return L;
}
function sub(pts, s0, s1) {
  const out = [];
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const L = Math.hypot(...toM(pts[i + 1], pts[i]));
    const a = acc;
    acc += L;
    if (!L || acc < s0 || a > s1) continue;
    const p = (m) => [pts[i][0] + ((pts[i + 1][0] - pts[i][0]) * (m - a)) / L, pts[i][1] + ((pts[i + 1][1] - pts[i][1]) * (m - a)) / L];
    if (!out.length) out.push(p(Math.max(a, s0)));
    out.push(p(Math.min(acc, s1)));
  }
  return out;
}

// How a line's track runs at a point (D: decks.js): whether in a tunnel, and the storey it is up on (1, 2; 0: at the
// street; ramp: on its way up to it). city: whether it is in a tunnel in the city's data, kept for a line you never re-graded.
function runsAt(D, line, [lon, lat], city) {
  const a = D.at(line, lon, lat);
  const under = a && D.changed.has(line) ? a.grade === 'tunnel' : !!city;
  return { under, up: under || a?.grade !== 'elevated' ? 0 : a.h > UPPER_M ? 2 : 1, ramp: !under && a?.grade === 'surface' && a.h > 0.3 };
}

// A track cut where its line goes into a tunnel or up or down a storey: [{pts, under, up, ramp}].
function byGrade(pts, city, D, line) {
  const out = [];
  const put = (p, vertex) => {
    const { under, up, ramp } = runsAt(D, line, p, city);
    const last = out.at(-1);
    const same = last?.under === under && last.up === up && last.ramp === ramp;
    if (last && (vertex || !same)) last.pts.push(p); // (at a cut the two meet)
    if (!same) out.push({ pts: [p], under, up, ramp });
  };
  put(pts[0], true);
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const n = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * 111132) / 5));
    for (let j = 1; j <= n; j++) put([a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n], j === n);
  }
  return out.filter((x) => x.pts.length > 1);
}

// A line without its first and last m metres.
function within(pts, m) {
  const cut = (p) => {
    let left = m;
    for (let i = 1; i < p.length; i++) {
      const d = Math.hypot((p[i][0] - p[i - 1][0]) * KX, (p[i][1] - p[i - 1][1]) * 111132);
      if (d > left) { const f = left / d; return [[p[i - 1][0] + (p[i][0] - p[i - 1][0]) * f, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * f], ...p.slice(i)]; }
      left -= d;
    }
    return [];
  };
  return cut(cut(pts).reverse()).reverse();
}

// Streetcar and LRT track and platforms, indexed by cell: the LRT lines by their grades now, and every other line's
// where it is up on its deck.
function trackIndex(t, D) {
  const unpack = (c) => { const out = []; for (let i = 0; i < c.length; i += 2) out.push([c[i] / 1e5, c[i + 1] / 1e5]); return out; };
  const ids = D.lines.filter((l) => l.street.includes(1)).map((l) => l.id);
  const items = [
    ...t.tracks.flatMap((x) => {
      const pts = unpack(x.c);
      const id = ids.find((y) => x.lines?.includes(y));
      return (id ? byGrade(pts, x.under, D, id) : [{ pts, under: x.under }]).map((y) => ({ kind: x.kind, platform: 0, colour: x.colour, ...y }));
    }),
    ...t.platforms.flatMap((x) => {
      const pts = unpack(x.c);
      const on = x.kind ? ids.filter((id) => D.at(id, ...pts[pts.length >> 1])?.street).map((id) => runsAt(D, id, pts[pts.length >> 1], false)) : [];
      if (on.some((r) => r.under)) return []; // (none in the street where the line was buried)
      return [{ kind: x.kind, pts, platform: x.side, up: Math.max(0, ...on.map((r) => r.up)) }];
    }),
    ...deckTracks(D).flatMap((x) => byGrade(x.pts, false, D, x.line).filter((y) => y.up).map((y) => ({ kind: 1, platform: 0, colour: x.colour, ...y }))),
    // (four-track stretches: always by the line's grades now)
    ...quadTracks(D, t).flatMap((x) => byGrade(x.pts, false, { at: D.at, changed: new Set([x.line]) }, x.line).map((y) => ({ kind: 1, platform: 0, colour: x.colour, ...y }))),
    ...deckPlatforms(D).map((x) => ({ kind: 1, pts: x.pts, platform: x.side, up: runsAt(D, x.line, x.pts[x.pts.length >> 1], false).up })),
  ];
  const cells = new Map();
  items.forEach((it, i) => {
    const seen = new Set();
    for (const [lon, lat] of it.pts) {
      const key = `${Math.floor(lon / CELL)},${Math.floor(lat / CELL)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(i);
    }
  });
  return { items, cells, covered: t.covered ?? [] };
}

// A line without wiggles under tol metres (Douglas–Peucker): a strip drawn far off a line spikes at each kink.
function simplify(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const ax = pts[i][0] * KX, ay = pts[i][1] * 111132;
    const vx = pts[j][0] * KX - ax, vy = pts[j][1] * 111132 - ay;
    const L = Math.hypot(vx, vy) || 1;
    let far = -1, fd = tol;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs((pts[k][0] * KX - ax) * vy - (pts[k][1] * 111132 - ay) * vx) / L;
      if (d > fd) { fd = d; far = k; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([i, far], [far, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}

// The middle point of a line and its direction there (unit, in metres).
function middle(pts) {
  const i = Math.max(0, Math.floor((pts.length - 2) / 2));
  const a = pts[i];
  const b = pts[i + 1];
  const dx = (b[0] - a[0]) * KX;
  const dy = (b[1] - a[1]) * 111132;
  const d = Math.hypot(dx, dy) || 1;
  return [[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], [dx / d, dy / d]];
}

// The point of a line nearest p, and the line's direction there.
function nearest(pts, p) {
  let best = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = (pts[i][0] - p[0]) * KX;
    const ay = (pts[i][1] - p[1]) * 111132;
    const bx = (pts[i + 1][0] - p[0]) * KX;
    const by = (pts[i + 1][1] - p[1]) * 111132;
    const vx = bx - ax;
    const vy = by - ay;
    const L = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L));
    const d = Math.hypot(ax + vx * t, ay + vy * t);
    if (!best || d < best[0]) {
      const n = Math.sqrt(L);
      best = [d, [p[0] + (ax + vx * t) / KX, p[1] + (ay + vy * t) / 111132], [vx / n, vy / n]];
    }
  }
  return [best[1], best[2]];
}

// A line cut short by m metres at each end that meets a junction.
function trim(pts, m0, m1) {
  if (!m0 && !m1) return pts;
  const kx = 111320 * Math.cos((43.7 * Math.PI) / 180);
  const seg = pts.slice(1).map((p, i) => Math.hypot((p[0] - pts[i][0]) * kx, (p[1] - pts[i][1]) * 111132));
  const total = seg.reduce((a, b) => a + b, 0);
  if (total <= m0 + m1 + 2) return null;
  const at = (m) => {
    let i = 0;
    while (i < seg.length - 1 && m > seg[i]) m -= seg[i++];
    const f = seg[i] ? m / seg[i] : 0;
    return [i, [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f]];
  };
  const [i0, p0] = at(m0);
  const [i1, p1] = at(total - m1);
  return [p0, ...pts.slice(i0 + 1, i1 + 1), p1];
}

const KIND_SECTION = { // streets you build
  local: { f: 1, b: 1, busF: 0, busB: 0, centre: 0, walk: 3, curb: 10, bike: 0 },
  collector: { f: 1, b: 1, busF: 0, busB: 0, centre: 1, walk: 3, curb: 10, bike: 0 },
  arterial: { f: 2, b: 2, busF: 0, busB: 0, centre: 0, walk: 3, curb: 5, bike: 0 },
  ramp: { f: 1, b: 0, busF: 0, busB: 0, centre: 0, walk: 0, curb: 0, bike: 0 },
};

let own = []; // [{ll, type}] your open streets
let handed = null; // the map whose covered lines were handed to their tracks
let pending = null;

// The cells whose lanes the camera sees up close, nearest first: in its view (margin metres past its edges), and no
// further than where a street is drawn as small as at zoom FAR_Z looking straight down. A tilted camera's view runs
// on to the horizon: its bounds held up to 100,000 lane strips, nearly all too far off to see.
const FAR_Z = 15.5;
function cellsInView(map, margin) {
  const canvas = map.getCanvas();
  const at = map.getCenter();
  const zoom = map.getZoom();
  const mpp = (40075016.686 * Math.cos((at.lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  const tanV = Math.tan((map.getVerticalFieldOfView() * Math.PI) / 360);
  const tanH = (tanV * canvas.clientWidth) / canvas.clientHeight;
  const D = (canvas.clientHeight / 2 / tanV) * mpp; // camera to the centre of the view
  const far = D * Math.max(1, 2 ** (zoom - FAR_Z)) + margin;
  const p = (map.getPitch() * Math.PI) / 180;
  const b = (map.getBearing() * Math.PI) / 180;
  const w = CELL * KX;
  const h = CELL * 111132;
  const r = margin + Math.hypot(w, h) / 2;
  const reach = Math.hypot(far, far * tanH) + D + r;
  const cx0 = Math.floor(at.lng / CELL);
  const cy0 = Math.floor(at.lat / CELL);
  const nx = Math.ceil(reach / w);
  const ny = Math.ceil(reach / h);
  const out = [];
  for (let i = cx0 - nx; i <= cx0 + nx; i++) {
    for (let j = cy0 - ny; j <= cy0 + ny; j++) {
      const [x, y] = toM([(i + 0.5) * CELL, (j + 0.5) * CELL], [at.lng, at.lat]);
      const f = x * Math.sin(b) + y * Math.cos(b) + D * Math.sin(p); // metres ahead of the camera, over the ground
      const depth = f * Math.sin(p) + D * Math.cos(p) * Math.cos(p); // along its line of sight
      const up = f * Math.cos(p) - D * Math.cos(p) * Math.sin(p);
      const side = x * Math.cos(b) - y * Math.sin(b);
      const d = Math.max(0, depth) + r;
      if (depth > far + r || depth < -r || Math.abs(side) > d * tanH + r || Math.abs(up) > d * tanV + r) continue;
      out.push([depth, `${i},${j}`]);
    }
  }
  return out.sort((p1, p2) => p1[0] - p2[0]).map((c) => c[1]);
}

// Strips gathered into one feature per kind, offset and width. (MapLibre sends a source's data back to the page after
// every change: tens of thousands of features took it 60 ms and more to unpack, a dropped frame or three.)
const JUNCTION = JSON.stringify({ t: 'junction' });
const cm = ([x, y]) => [Math.round(x * 1e7) / 1e7, Math.round(y * 1e7) / 1e7];
function collect(lists) {
  const by = new Map();
  for (const list of lists) {
    for (const [what, coordinates] of list) {
      const g = by.get(what);
      if (g) g.push(coordinates);
      else by.set(what, [coordinates]);
    }
  }
  return [...by].map(([what, coordinates]) => {
    const properties = JSON.parse(what);
    return { type: 'Feature', properties, geometry: { type: what === JUNCTION ? 'MultiPolygon' : properties.t === 'limit' ? 'MultiPoint' : 'MultiLineString', coordinates } };
  });
}

// The lanes of the streets in view, drawn again after a move past what is drawn, or when your streets change.
const AHEAD_M = 250; // drawn this far past the view, so short moves draw nothing
let decksShown = []; // the elevated track drawn: [{pts [lon, lat], off, half (metres), up (its storey)}]: it hides the cars under it
export const decksOver = () => decksShown;
let drawn = null; // {map, data, own, cells} drawn now
export async function drawLanes(map) {
  if (map.getZoom() < LANES_MIN_Z) {
    drawn = null;
    decksShown = [];
    if (pending !== 'empty') { map.getSource('lanes')?.setData(EMPTY); pending = 'empty'; }
    return;
  }
  const from = load();
  const D = await from;
  if (from !== data) return; // (your streets changed meanwhile: drawn again by that)
  if (D.T?.decks !== trackDecks) D.T = Object.assign(trackIndex(D.trackData, trackDecks.get()), { decks: trackDecks });
  const { E, lines, cells, deg, trims, stops, seamCut, shapeCells, inside, T, strips, motorway } = D;
  if (handed !== map) { setTrackLines(map, T.covered); handed = map; }
  if (map.getZoom() < LANES_MIN_Z) return; // (moved out while they loaded)
  if (drawn?.map === map && drawn.data === data && drawn.own === own && drawn.T === T && drawn.three === three && cellsInView(map, 0).every((c) => drawn.cells.has(c))) return;
  const mine = drawn = { map, data, own, T, three, cells: new Set(cellsInView(map, AHEAD_M)) };
  const ks = new Set();
  const shapes = new Set();
  const tracks = new Set();
  for (const key of drawn.cells) {
    for (const k of cells.get(key) ?? []) if (lines[k]) ks.add(k);
    for (const sh of shapeCells.get(key) ?? []) shapes.add(sh);
    for (const i of T.cells.get(key) ?? []) tracks.add(i);
  }
  // Strips as [what (their properties), coordinates]: those alike go to the map as one feature (collect).
  let features = [];
  const line = (t, pts, o, w, c = undefined) => features.push([JSON.stringify({ t, o: +o.toFixed(2), w: +w.toFixed(2), c }), pts.map(cm)]);
  // (cut: [right side a end, right b end, left a end, left b end, markings a end, markings b end, road surface a end,
  // road surface b end] metres trimmed; inside: the road surface only)
  const add = (pts, d, cut, inside = false) => {
    const pieces = new Map();
    const piece = (m0, m1) => {
      const key = `${m0.toFixed(1)},${m1.toFixed(1)}`;
      if (!pieces.has(key)) pieces.set(key, trim(pts, m0, m1));
      return pieces.get(key);
    };
    for (const p of section(d)) {
      let g = pts;
      if (p.t === 'asphalt') {
        if (cut[6] || cut[7]) g = piece(cut[6] || 0, cut[7] || 0);
        if (!g) continue;
      } else {
        if (inside) continue;
        const marking = p.t === 'line' || p.t === 'centre' || p.t === 'bus';
        const r = p.o > 0.5;
        const l = p.o < -0.5;
        const m0 = marking ? cut[4] : r ? cut[0] : l ? cut[2] : Math.max(cut[0], cut[2]);
        const m1 = marking ? cut[5] : r ? cut[1] : l ? cut[3] : Math.max(cut[1], cut[3]);
        g = piece(m0, m1);
        if (!g) continue;
      }
      line(p.t, g, p.o, p.w);
    }
  };
  // What is painted on street k between m0 and m1 metres along it (clear of its junctions): arrows down each lane of a
  // one-way street (not the halves of a divided road), humps, a new speed limit.
  const paint = (k, m0, m1) => {
    const calm = E.calm?.[k];
    const slower = E.kmh0 && E.kmh[k] < E.kmh0[k];
    const arrows = E.oneway[k] && !E.medSide[k] && E.cls[k] !== motorway;
    if (m1 - m0 < 8 || !(calm || slower || arrows)) return;
    const d = edgeSection(E, k);
    const road = section(d)[0];
    // (every so many metres, evenly: the points and which way the street runs there)
    const spots = (every, shift = 0.5) => {
      const n = Math.max(1, Math.round((m1 - m0) / every));
      return Array.from({ length: n }, (_, i) => along(lines[k], m0 + ((i + shift) * (m1 - m0)) / n));
    };
    if (calm) for (const [p, u] of spots(HUMP_EVERY_M)) line('hump', [road.o - road.w / 2, road.o + road.w / 2].map((o) => toLL([u[1] * o, -u[0] * o], p)), 0, HUMP_M);
    if (arrows) {
      const back = E.oneway[k] === 2;
      const cars = back ? d.b - d.busB : d.f - d.busF;
      const two = d.f > 0 && d.b > 0; // (a contraflow lane beside)
      for (const [p, u0] of spots(ARROW_EVERY_M, 0.25)) {
        const u = back ? [-u0[0], -u0[1]] : u0;
        const n = [u[1], -u[0]]; // to its right
        for (let i = 0; i < cars; i++) {
          const o = (two ? i + 0.5 : i + 0.5 - (back ? d.b : d.f) / 2) * LANE_M + (back ? -d.shift : d.shift);
          const at = (x, y) => toLL([n[0] * (o + x) + u[0] * y, n[1] * (o + x) + u[1] * y], p);
          line('mark', [at(0, -1.8), at(0, 1.6)], 0, 0.22);
          line('mark', [at(-0.7, 0.5), at(0, 1.8), at(0.7, 0.5)], 0, 0.22);
        }
      }
    }
    // (the limit halfway, or between two humps)
    const humps = calm ? Math.max(1, Math.round((m1 - m0) / HUMP_EVERY_M)) : 0;
    const half = humps % 2 ? (humps > 1 ? 0.5 + 0.5 / humps : 0.25) : 0.5;
    if (slower && m1 - m0 > 30) features.push([JSON.stringify({ t: 'limit', c: String(E.kmh[k]) }), cm(along(lines[k], m0 + half * (m1 - m0))[0])]);
  };
  let n = 0;
  const all = [];
  for (const k of ks) {
    if (++n > MAX_EDGES) break;
    // (a street's strips are worked out once, and kept)
    if (strips.has(k)) { all.push(strips.get(k)); continue; }
    if (!(n & 15)) { await breathe(); if (drawn !== mine) return; }
    features = [];
    all.push(features);
    strips.set(k, features);
    const sa = seamCut[2 * k];
    const sb = seamCut[2 * k + 1];
    add(lines[k], edgeSection(E, k), [Math.max(trims[4 * k], sa), Math.max(trims[4 * k + 2], sb), Math.max(trims[4 * k + 1], sa),
      Math.max(trims[4 * k + 3], sb), Math.max(stops[2 * k], trims[4 * k], trims[4 * k + 1], sa),
      Math.max(stops[2 * k + 1], trims[4 * k + 2], trims[4 * k + 3], sb), sa, sb],
    inside(k));
    if (E.len[k] >= INSIDE_M && !inside(k)) paint(k, Math.max(stops[2 * k], sa) + 4, E.len[k] - Math.max(stops[2 * k + 1], sb) - 4);
  }
  for (const sh of shapes) {
    if (sh.features) { all.push(sh.features); continue; }
    if (!(++n & 15)) { await breathe(); if (drawn !== mine) return; }
    features = sh.features = [];
    all.push(features);
    if (sh.seam) for (const [t, g, o, w] of seamSlices(sh.seam)) line(t, g, o, w);
    if (sh.ring) features.push([JUNCTION, [sh.ring.map(cm)]]);
    for (const x of sh.arcs) line(x.t, x.pts, 0, x.w);
    for (const c of sh.cross) line('cross', c, 0, CROSS_M);
  }
  decksShown = [...tracks].map((i) => T.items[i]).filter((it) => it.up && !it.ramp).map((it) => ({ pts: it.pts, off: it.platform * 2.95, half: it.platform ? 2.1 : 3.1, up: it.up }));
  features = [];
  all.push(features);
  for (const i of tracks) {
    const it = T.items[i];
    if (it.ramp && three) continue; // (drawn by decks.js)
    const band = (t, w) => line(t, it.pts, 0, w, it.colour);
    const up = it.up ? 'up' : '';
    const n = it.up === 2 ? '2' : ''; // (its storey's layers)
    if (it.platform) {
      if (up) for (const [t, w] of [['shadow', 4.2], ['deckedge', 4.2]]) line(t + n, it.pts, it.platform * 2.95, w);
      line(`${up}platform${n}`, it.pts, it.platform * 2.95, 3);
      line(`${up}platedge${n}`, it.pts, it.platform * 1.65, 0.4);
    } else if (it.under) {
      if (it.colour) band('tunnel', it.kind ? 3.8 : 3.4);
    } else {
      if (up) for (const [t, w] of [['shadow', 6.2], ['deckedge', 6.2], ['deck', 5]]) line(t + n, n && t === 'shadow' ? within(it.pts, 1.5 * SHADOW_M) : it.pts, 0, w); // (the upper's shadow not past its ends, on the same line's deck)
      else line(it.kind ? 'lrtbed' : 'trackbed', it.pts, 0, it.kind ? 3.4 : 2.6);
      if (it.colour) band(`${up}band${n}`, up ? 3 : it.kind ? 3.8 : 3.4);
      line(`${up}rail${n}`, it.pts, 0.72, 0.14);
      line(`${up}rail${n}`, it.pts, -0.72, 0.14);
    }
  }
  for (const s of own) if (s.type !== 'path') add(s.ll, KIND_SECTION[s.type] ?? KIND_SECTION.local, [TRIM_M, TRIM_M, TRIM_M, TRIM_M, TRIM_M, TRIM_M]);
  map.getSource('lanes')?.setData({ type: 'FeatureCollection', features: collect(all) });
  pending = null;
}

// Your open plans that change the city's streets (streetsForSim's, in the order they opened): drawn again, junctions
// too, if they changed.
// Parking along the curbs, as your open plans leave it (parkingsupply.js): {nodes, edges, curb0, curb, skip}.
export const curbs = () => load().then(() => curbState);
// Where traffic stops at each street's ends, as drawn (short of the crosswalk): metres back from the junction, per edge
// end (2k at its node a, 2k + 1 at b).
export const stopLines = () => load().then(({ E, stops }) => ({ a: E.a, b: E.b, stops }));
// The streetcar platforms in the street: each one's points, [lon, lat].
export const streetcarPlatforms = () => load().then(({ trackData }) => trackData.platforms.filter((p) => p.kind === 0)
  .map((p) => Array.from({ length: p.c.length / 2 }, (_, i) => [p.c[2 * i] / 1e5, p.c[2 * i + 1] / 1e5])));

export function setStreetChanges(map, list) {
  if (JSON.stringify(list) === JSON.stringify(changes)) return;
  changes = list;
  data = null;
  drawLanes(map);
}

// How the subway and LRT lines run now (decks.js), worked out when first needed: {get() → its lines, at()}.
let trackDecks = { get: () => ({ lines: [], changed: new Set(), at: () => null }) };
export function setTrackDecks(map, decks) {
  trackDecks = decks;
  drawLanes(map);
}

// 3D on or off.
let three = false;
export function setLanesUp(map, on) {
  if (three === on) return;
  three = on;
  drawLanes(map);
}

// Your open streets, drawn from their kind.
export function setOwnLanes(map, list) {
  own = list;
  drawLanes(map);
}
