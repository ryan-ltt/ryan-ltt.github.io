// Elevated track (player's ask 2026-12-24): how high each subway and LRT line runs, and its decks in 3D. An elevated
// stretch is LOW_M up; where two lines' elevated track meet, the later one goes a storey over the earlier. It ramps down on
// the ground track on either side, or, beside a tunnel, on its own way there. The flat map draws the same decks as lines
// (lanes.js); the vehicles ride at the same heights (movers.js).

import { setRailUp } from './layers.js';
import { setWorksUp } from './railplans.js';
import { outerAt, TRACK_M, TrackSides } from './tracksides.js';
import { FLAT_DECKS, LANE_COLOURS, setLanesUp, setTrackDecks } from './lanes.js';

const KX = 111320 * Math.cos((43.7 * Math.PI) / 180); // metres per degree here
const KY = 111132;
const STEP_M = 5;
const CELL_M = 50;
const LOW_M = 7; // the top of the deck; also from one storey to the next
const SLOPE = 0.08;
const MEET_M = 12; // two lines' middles nearer than this can't be at one height
const FLAT_M = 40; // level this far either side of where they meet
const STATION_M = 50; // and of a station's middle
const DIP_M = 240; // it stays up between a short bridge and more elevated track this near (most of it would be ramps)
const MOUTH_M = 40; // a city subway's ramp starts this far inside the tunnel, clear of the streets on both sides of its mouth
const OFF_LINE_M = 40;
const DECK_M = 1.2; // thick
const HALF_M = 3; // half its width, a track
const PIER_M = 30; // apart
const BAND_TINT = 0.45; // how much of the line's colour its track has, so trains stand out on it

// The stretches of a line's track on its street's own bridge: left on the street (the flat land has the street there too), unless
// you raised the track beside them.
function roadBridges(p) {
  return (p.onRoad ?? []).filter(([a, b]) => p.grades.every(([m0, m1, g]) => g !== 'elevated' || m1 < a - 1 || m0 > b + 1 || (m0 >= a - 1 && m1 <= b + 1)));
}

// The decks as they are now, worked out when something first needs them (up close, or 3D).
let key = '[]';
let made = null;
let three = false;
export const decksNow = () => (made ??= buildDecks(JSON.parse(key)));
export function setDecks(map, lines) {
  const k = JSON.stringify(lines);
  if (k === key) return;
  key = k;
  made = null;
  setTrackDecks(map, { get: decksNow });
  setDecks3D(map, three);
}
let street = null; // streettrack.json
let drawn = null; // the decks last drawn in 3D
let split = null; // the decks the lines on the map were last cut for
/** Shows the decks in 3D, or not. */
export async function setDecks3D(map, on) {
  three = on;
  map.setLayoutProperty('decks-3d', 'visibility', on ? 'visible' : 'none');
  for (const l of FLAT_DECKS) map.setLayoutProperty(l, 'visibility', on ? 'none' : 'visible');
  setRailUp(map, on);
  setWorksUp(map, on);
  setLanesUp(map, on);
  if (key === '[]') return;
  const D = decksNow();
  if (split !== D) {
    split = D;
    const upOf = (id, coords) => splitUp(D, id, coords);
    setRailUp(map, on, upOf);
    setWorksUp(map, on, upOf);
  }
  if (!on || drawn === D) return;
  street ??= fetch('data/toronto/streettrack.json').then((r) => r.json());
  const t = await street;
  if (drawn === D || D !== made) return; // (drawn, or changed, meanwhile)
  drawn = D;
  const ids = new Set(D.lines.map((l) => l.id));
  const unpack = (c) => { const o = []; for (let i = 0; i < c.length; i += 2) o.push([c[i] / 1e5, c[i + 1] / 1e5]); return o; };
  const onStreet = (id, p) => { const a = D.at(id, ...p); return a?.street && a.h > 0.3; };
  drawDecks(map, D,
    [...t.tracks.flatMap((x) => { const id = x.lines?.find((y) => ids.has(y)); return id ? [{ line: id, colour: x.colour, pts: unpack(x.c) }] : []; }), ...deckTracks(D), ...quadTracks(D, t)],
    [...t.platforms.flatMap((x) => { const pts = unpack(x.c); const id = x.kind && [...ids].find((y) => onStreet(y, pts[pts.length >> 1])); return id ? [{ line: id, pts, side: x.side, at: 2.95 }] : []; }),
      ...deckPlatforms(D)]);
}

/**
 * lines: [{id, colour, changed (re-graded by you), trainM, path, cum, stops: [[id, m]], pieces: [{path, cum, grades: [[m0, m1,
 * grade]], bridges ([[m0, m1]]: short ones on its surface track; the city's lines only), onRoad ([[m0, m1]]: elevated, but on
 * its street's bridge), street (its track is in streettrack.json)}], quad ([[m0, m1]] of its path with four tracks; or none)}], in
 * the order they were built.
 * Returns {lines: [{…, x, y (metres), h, grade, street: by sample}], changed: Set of ids, at(id, lon, lat) → {grade, h, street} or null off the line}.
 */
export function buildDecks(lines) {
  const out = [];
  for (const l of lines) {
    const n = Math.max(2, Math.round(l.cum.at(-1) / STEP_M) + 1);
    const S = { ...l, n, stepM: l.cum.at(-1) / (n - 1), x: new Float64Array(n), y: new Float64Array(n), h: new Float32Array(n), grade: new Array(n), street: new Uint8Array(n), city: new Uint8Array(n) };
    const segs = new Map(); // the pieces' segments, by the cells they are within OFF_LINE_M of
    const flat = new Map(l.pieces.map((p) => [p, roadBridges(p)]));
    for (const p of l.pieces) {
      const pts = p.path.map(([a, b]) => [a * KX, b * KY]);
      for (let j = 0; j + 1 < pts.length; j++) {
        const [a, b] = [pts[j], pts[j + 1]];
        const cell = (v) => Math.floor(v / CELL_M);
        for (let cx = cell(Math.min(a[0], b[0]) - OFF_LINE_M); cx <= cell(Math.max(a[0], b[0]) + OFF_LINE_M); cx++) {
          for (let cy = cell(Math.min(a[1], b[1]) - OFF_LINE_M); cy <= cell(Math.max(a[1], b[1]) + OFF_LINE_M); cy++) {
            const key = cellKey(cx, cy);
            if (!segs.has(key)) segs.set(key, []);
            segs.get(key).push([p, j, a, b]);
          }
        }
      }
    }
    let i = 0;
    let up = null; // the last elevated sample: [its number, on a short bridge]
    for (let k = 0; k < n; k++) {
      const m = k * S.stepM;
      let short = false;
      while (i < l.path.length - 2 && l.cum[i + 1] < m) i++;
      const f = Math.min(1, Math.max(0, (m - l.cum[i]) / (l.cum[i + 1] - l.cum[i] || 1)));
      S.x[k] = (l.path[i][0] + (l.path[i + 1][0] - l.path[i][0]) * f) * KX;
      S.y[k] = (l.path[i][1] + (l.path[i + 1][1] - l.path[i][1]) * f) * KY;
      let best = OFF_LINE_M;
      for (const [p, j, a, b] of segs.get(cellOf(S.x[k], S.y[k])) ?? []) {
        const [ax, ay] = [a[0] - S.x[k], a[1] - S.y[k]];
        const [vx, vy] = [b[0] - a[0], b[1] - a[1]];
        const g = Math.min(1, Math.max(0, -(ax * vx + ay * vy) / (vx * vx + vy * vy || 1)));
        const d = Math.hypot(ax + vx * g, ay + vy * g);
        if (d >= best) continue;
        best = d;
        const at = p.cum[j] + (p.cum[j + 1] - p.cum[j]) * g;
        S.grade[k] = (p.grades.find(([, m]) => at <= m) ?? p.grades.at(-1))?.[2];
        if (S.grade[k] === 'surface' && p.bridges?.some(([a, b]) => at >= a && at <= b)) { S.grade[k] = 'elevated'; short = true; }
        if (S.grade[k] === 'elevated' && flat.get(p).some(([a, b]) => at >= a && at <= b)) S.grade[k] = 'surface';
        S.street[k] = p.street ? 1 : 0;
        S.city[k] = p.bridges && !p.street ? 1 : 0;
      }
      S.grade[k] ??= S.grade[k - 1] ?? 'surface';
      if (S.grade[k] === 'tunnel') up = null;
      if (S.grade[k] !== 'elevated') continue;
      if (up && (short || up[1]) && (k - up[0]) * S.stepM <= DIP_M) S.grade.fill('elevated', up[0], k);
      up = [k, short];
    }
    raise(S, out);
    S.grid = gridOf(S);
    out.push(S);
  }
  const byId = new Map(out.map((s) => [s.id, s]));
  return { lines: out, changed: new Set(lines.filter((l) => l.changed).map((l) => l.id)), at: (id, lon, lat) => { const s = byId.get(id); return s ? atOf(s, lon * KX, lat * KY) : null; } };
}

const cellKey = (cx, cy) => cx * 1e6 + cy;
const cellOf = (x, y) => cellKey(Math.floor(x / CELL_M), Math.floor(y / CELL_M));
function gridOf(S) {
  const grid = new Map();
  for (let k = 0; k < S.n; k++) {
    const key = cellOf(S.x[k], S.y[k]);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(k);
  }
  return grid;
}
// The sample of a line nearest a point, within r metres (r up to CELL_M): its number, or -1.
function nearest(S, x, y, r) {
  const [cx, cy] = [Math.floor(x / CELL_M), Math.floor(y / CELL_M)];
  let best = r * r;
  let at = -1;
  for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) {
    for (const k of S.grid.get(cellKey(i, j)) ?? []) {
      const d = (S.x[k] - x) ** 2 + (S.y[k] - y) ** 2;
      if (d < best) { best = d; at = k; }
    }
  }
  return at;
}
function atOf(S, x, y) {
  const k = nearest(S, x, y, OFF_LINE_M);
  if (k < 0) return null;
  // (between this sample and the next one nearer the point, so ramps are smooth)
  const [a, b] = [Math.max(0, k - 1), Math.min(S.n - 1, k + 1)];
  const [vx, vy] = [S.x[b] - S.x[a], S.y[b] - S.y[a]];
  const f = (vx * vx + vy * vy) ? Math.min(1, Math.max(0, ((x - S.x[a]) * vx + (y - S.y[a]) * vy) / (vx * vx + vy * vy))) : 0;
  return { grade: S.grade[k], h: S.h[a] + (S.h[b] - S.h[a]) * f, street: S.street[k] };
}

// How high line S runs: on its deck where elevated, over the decks of the lines before it, and its ramps.
function raise(S, before) {
  const { n, h, grade } = S;
  const dh = SLOPE * S.stepM;
  const wide = (r) => Math.ceil(r / S.stepM);
  const need = new Float32Array(n);
  const over = (k, v, r) => { for (let j = Math.max(0, k - wide(r)); j <= Math.min(n - 1, k + wide(r)); j++) if (grade[j] === 'elevated') need[j] = Math.max(need[j], v); };
  for (let k = 0; k < n; k++) {
    if (grade[k] !== 'elevated') continue;
    need[k] = Math.max(need[k], LOW_M);
    for (const o of before) {
      const j = nearest(o, S.x[k], S.y[k], MEET_M);
      if (j >= 0 && o.h[j] > 1) over(k, o.h[j] + LOW_M, FLAT_M);
    }
  }
  // (into a tunnel: down to the ground by its mouth; the city's subway, whose bridges cross streets right there, a little further in,
  // but not through a station)
  const cap = Float32Array.from(grade, (g) => (g === 'tunnel' ? 0 : Infinity));
  for (let k = 0; k < n; k++) {
    if (grade[k] !== 'elevated' || !S.city[k]) continue;
    for (const d of [-1, 1]) for (let j = k + d, i = 1; i <= wide(MOUTH_M) && S.city[j] && grade[j] === 'tunnel'; j += d, i++) cap[j] = Infinity;
  }
  for (const [, m] of S.stops) {
    for (let k = Math.max(0, Math.round((m - STATION_M) / S.stepM)); k <= Math.min(n - 1, Math.round((m + STATION_M) / S.stepM)); k++) if (grade[k] === 'tunnel') cap[k] = 0;
  }
  for (let k = 1; k < n; k++) cap[k] = Math.min(cap[k], cap[k - 1] + dh);
  for (let k = n - 2; k >= 0; k--) cap[k] = Math.min(cap[k], cap[k + 1] + dh);
  const slopes = () => {
    h.set(need);
    for (let k = 1; k < n; k++) h[k] = cap[k] ? Math.max(h[k], h[k - 1] - dh) : 0;
    for (let k = n - 2; k >= 0; k--) h[k] = cap[k] ? Math.max(h[k], h[k + 1] - dh) : 0;
    for (let k = 0; k < n; k++) h[k] = Math.min(h[k], cap[k]);
  };
  slopes();
  // Level through its stations.
  for (const [, m] of S.stops) {
    const k = Math.min(n - 1, Math.max(0, Math.round(m / S.stepM)));
    if (grade[k] !== 'elevated') continue;
    let top = 0;
    for (let j = Math.max(0, k - wide(STATION_M)); j <= Math.min(n - 1, k + wide(STATION_M)); j++) top = Math.max(top, h[j]);
    if (top > LOW_M + 0.1) over(k, top, STATION_M);
  }
  slopes();
  // Level to its ends, where it would start down just before one.
  if (grade[0] === 'elevated') { let k = 0; while (k + 1 < n && h[k + 1] > h[k]) k++; h.fill(h[k], 0, k); }
  if (grade[n - 1] === 'elevated') { let k = n - 1; while (k > 0 && h[k - 1] > h[k]) k--; h.fill(h[k], k); }
}

/** The tracks of lines the city's track data doesn't have, where elevated or on a ramp: [{line, colour, pts: [[lon, lat]]}]. */
export function deckTracks(D) {
  const out = [];
  for (const S of D.lines) {
    for (const o of [TRACK_M, -TRACK_M]) {
      let cur = null;
      for (let k = 0; k < S.n; k++) {
        const on = !S.street[k] && (S.h[k] > 0.3 || S.grade[k] === 'elevated');
        if (on) (cur ??= []).push(sideOf(S, k, o));
        if ((!on || k === S.n - 1) && cur) { if (cur.length > 1) out.push({ line: S.id, colour: S.colour, pts: cur }); cur = null; }
      }
    }
  }
  return out;
}
/**
 * The tracks of four-track stretches that nothing else draws, as deckTracks(): the two outer ones, and the two between them
 * where the line is not up and not in the city's track data (t: streettrack.json).
 */
export function quadTracks(D, t) {
  const out = [];
  let sides = null;
  for (const S of D.lines) {
    if (!S.quad?.length) continue;
    sides ??= new TrackSides(t.tracks, KX, KY);
    const every = Math.max(1, Math.round(20 / S.stepM)); // (as often as the trains' own sides: worker.js servicePaths)
    const length = (S.n - 1) * S.stepM;
    const turn = { at: S.turns, trainM: S.trainM };
    const cur = [null, null, null, null];
    const end = (i) => { if (cur[i]?.length > 1) out.push({ line: S.id, colour: S.colour, pts: cur[i] }); cur[i] = null; };
    for (let k = 0; k < S.n; k += every) {
      const o = outerAt(S.quad, k * S.stepM, length, turn);
      const on = S.quad.some(([a, b]) => k * S.stepM >= a && k * S.stepM <= b);
      if (!o && !on) { cur.forEach((_, i) => end(i)); continue; }
      const [a, b] = [Math.max(0, k - 1), Math.min(S.n - 1, k + 1)];
      const [r, l] = sides.at(S.id, S.x[k], S.y[k], S.x[b] - S.x[a], S.y[b] - S.y[a]);
      const inner = on && !S.street[k] && !(S.h[k] > 0.3 || S.grade[k] === 'elevated');
      [[o, r + o], [o, l - o], [inner, r], [inner, l]].forEach(([on, x], i) => { if (on) (cur[i] ??= []).push(sideOf(S, k, x)); else end(i); });
    }
    cur.forEach((_, i) => end(i));
  }
  return out;
}
// The point o metres to the right of sample k.
function sideOf(S, k, o) {
  const [a, b] = [Math.max(0, k - 1), Math.min(S.n - 1, k + 1)];
  const [vx, vy] = [S.x[b] - S.x[a], S.y[b] - S.y[a]];
  const L = Math.hypot(vx, vy) || 1;
  return [(S.x[k] + (vy / L) * o) / KX, (S.y[k] - (vx / L) * o) / KY];
}

/** The platforms of those lines' elevated stations: [{line, pts, side (1: to the track's right)}]. */
export function deckPlatforms(D) {
  const out = [];
  for (const S of D.lines) {
    for (const [, m] of S.stops) {
      const c = Math.min(S.n - 1, Math.max(0, Math.round(m / S.stepM)));
      if (S.street[c] || S.grade[c] !== 'elevated') continue;
      const w = Math.round(S.trainM / 2 / S.stepM);
      const [a, b] = [Math.max(0, c - w), Math.min(S.n - 1, c + w)];
      if (b - a < 2) continue;
      for (const side of [1, -1]) {
        const pts = [];
        for (let k = a; k <= b; k++) pts.push(sideOf(S, k, side * TRACK_M));
        out.push({ line: S.id, pts, side });
      }
    }
  }
  return out;
}

export function addDeckLayers(map, before) {
  map.addSource('decks', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0.05, maxzoom: 16 });
  map.addLayer({ id: 'decks-3d', type: 'fill-extrusion', source: 'decks', minzoom: 12, layout: { visibility: 'none' },
    paint: {
      'fill-extrusion-color': ['match', ['get', 't'], 'deck', LANE_COLOURS.deck, 'platform', LANE_COLOURS.platform, 'band',
        ['interpolate', ['linear'], BAND_TINT, 0, LANE_COLOURS.deck, 1, ['to-color', ['get', 'c']]], LANE_COLOURS.deckedge],
      'fill-extrusion-height': ['get', 'top'], 'fill-extrusion-base': ['get', 'base'],
      'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14, 1], 'fill-extrusion-vertical-gradient': true,
    } }, before);
}

/** Draws the decks in 3D: the tracks ([{line, colour, pts}]) and platforms ([{line, pts, side}]) wherever they are up. */
export function drawDecks(map, D, tracks, platforms) {
  const groups = new Map(); // what (its properties) → polygons
  const put = (props, ring) => { const k = JSON.stringify(props); if (!groups.has(k)) groups.set(k, []); groups.get(k).push([ring.map(([x, y]) => [+(x / KX).toFixed(7), +(y / KY).toFixed(7)])]); };
  // Each track in metres every few metres, with its height, by line (to tell where the other track is).
  const lines = new Map();
  for (const t of tracks) {
    const pts = [];
    t.pts.forEach(([lon, lat], i) => {
      const p = [lon * KX, lat * KY];
      const q = i && [t.pts[i - 1][0] * KX, t.pts[i - 1][1] * KY];
      const c = i ? Math.max(1, Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / STEP_M)) : 1;
      for (let j = 1; j <= c; j++) { const f = j / c; pts.push(i ? [q[0] + (p[0] - q[0]) * f, q[1] + (p[1] - q[1]) * f] : p); }
    });
    for (const p of pts) p[2] = D.at(t.line, p[0] / KX, p[1] / KY)?.h ?? 0;
    if (!pts.some((p) => p[2] > 0.3)) continue;
    if (!lines.has(t.line)) lines.set(t.line, []);
    lines.get(t.line).push({ colour: t.colour, pts });
  }
  for (const [id, ts] of lines) {
    const grid = new Map(); // the line's tracks' points, by 10 m cell
    for (const t of ts) for (const p of t.pts) { const k = `${Math.floor(p[0] / 10)},${Math.floor(p[1] / 10)}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push([t, p]); }
    const near = (self, x, y, r) => {
      const [cx, cy] = [Math.floor(x / 10), Math.floor(y / 10)];
      for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) for (const [t, p] of grid.get(`${i},${j}`) ?? []) if (t !== self && Math.hypot(p[0] - x, p[1] - y) < r) return true;
      return false;
    };
    const others = D.lines.filter((l) => l.id !== id);
    for (const t of ts) {
      const N = normals(t.pts);
      const [r, l] = [1, -1].map((s) => t.pts.map((p, i) => p[2] > 0.3 && !near(t, p[0] + N[i][0] * s * HALF_M, p[1] + N[i][1] * s * HALF_M, HALF_M)));
      for (const [a, b, h] of levels(t.pts)) {
        const strip = (o, w) => ring(t.pts, N, a, b, o, w);
        const base = h - DECK_M < 1.5 ? 0 : h - DECK_M; // (low down the ramp is solid)
        put({ t: 'deck', base, top: h }, strip(0, HALF_M));
        put({ t: 'band', c: t.colour, base: h, top: +(h + 0.3).toFixed(2) }, strip(0, 1.3));
        for (const [s, on] of [[1, r], [-1, l]]) for (const [x, y] of runs(on, a, b)) put({ t: 'edge', base, top: +(h + 1).toFixed(2) }, ring(t.pts, N, x, y, s * HALF_M, 0.2));
      }
      let m = PIER_M / 2;
      for (let i = 1; i < t.pts.length; i++) {
        const [p, q] = [t.pts[i - 1], t.pts[i]];
        m += Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (m < PIER_M || q[2] < 3) continue;
        // (none through a deck below)
        if (others.some((o) => { const k = nearest(o, q[0], q[1], MEET_M); return k >= 0 && o.h[k] > 1 && o.h[k] < q[2]; })) continue;
        m = 0;
        const n = N[i];
        const c = (u, v) => [q[0] + n[0] * u - n[1] * v, q[1] + n[1] * u + n[0] * v];
        put({ t: 'pier', base: 0, top: +(q[2] - DECK_M).toFixed(1) }, [c(-0.8, -0.8), c(0.8, -0.8), c(0.8, 0.8), c(-0.8, 0.8), c(-0.8, -0.8)]);
      }
    }
  }
  for (const f of platforms) {
    const pts = f.pts.map(([lon, lat]) => [lon * KX, lat * KY]);
    const mid = pts[pts.length >> 1];
    const h = D.at(f.line, mid[0] / KX, mid[1] / KY)?.h ?? 0;
    if (h > 0.3) put({ t: 'platform', base: +(h - DECK_M).toFixed(2), top: +(h + 0.9).toFixed(2) }, ring(pts, normals(pts), 0, pts.length - 1, f.side * (f.at ?? 3.2), 1.6));
  }
  map.getSource('decks')?.setData({ type: 'FeatureCollection', features: [...groups].map(([k, coordinates]) => (
    { type: 'Feature', properties: JSON.parse(k), geometry: { type: 'MultiPolygon', coordinates } })) });
}

// A line's track in parts: [[coords, up: 0 on the ground, 1 on a ramp (the flat map draws the line there), 2 on its deck]].
function splitUp(D, id, coords) {
  const S = D.lines.find((l) => l.id === id);
  if (!S || !S.h.some((h) => h > 0.3)) return [[coords, 0]];
  const out = [];
  let was = null; // the point before
  const put = (p, vertex) => {
    const a = D.at(id, ...p);
    const up = !(a?.h > 0.3) ? 0 : a.grade === 'elevated' ? 2 : 1;
    const last = out.at(-1);
    if (last && (vertex || last[1] !== up)) last[0].push(p);
    if (last?.[1] !== up) out.push([was && up < last[1] ? [was, p] : [p], up]); // (the lower part starts under the higher's end, so no gap)
    was = p;
  };
  put(coords[0], true);
  for (let i = 1; i < coords.length; i++) {
    const [a, b] = [coords[i - 1], coords[i]];
    const n = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY) / STEP_M));
    for (let j = 1; j <= n; j++) put([a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n], j === n);
  }
  return out.filter(([c]) => c.length > 1);
}

// To the right of a line at each of its points (metres).
function normals(pts) {
  return pts.map((_, i) => {
    const [a, b] = [pts[Math.max(0, i - 1)], pts[Math.min(pts.length - 1, i + 1)]];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / L, -(b[0] - a[0]) / L];
  });
}
// A strip 2w wide, o to the right of points a to b of a line.
function ring(pts, N, a, b, o, w) {
  const out = [];
  for (let i = a; i <= b; i++) out.push([pts[i][0] + N[i][0] * (o + w), pts[i][1] + N[i][1] * (o + w)]);
  for (let i = b; i >= a; i--) out.push([pts[i][0] + N[i][0] * (o - w), pts[i][1] + N[i][1] * (o - w)]);
  out.push(out[0]);
  return out;
}
// The parts of a track that are up, in pieces of one height (ramps in small steps) and up to 40 points: [[first point, last, height]].
function levels(pts) {
  const out = [];
  const q = (i) => Math.round(((pts[i][2] + pts[i + 1][2]) / 2) * 5) / 5;
  for (let i = 0; i + 1 < pts.length; i++) {
    const h = q(i);
    if (h < 0.3) continue;
    const last = out.at(-1);
    if (last && last[1] === i && last[2] === h && last[1] - last[0] < 40) last[1] = i + 1;
    else out.push([i, i + 1, h]);
  }
  return out;
}
// Runs of true between points a and b: [[first, last]].
function runs(on, a, b) {
  const out = [];
  let from = -1;
  for (let i = a; i <= b; i++) {
    if (on[i] && from < 0) from = i;
    if ((!on[i] || i === b) && from >= 0) { const to = on[i] ? i : i - 1; if (to > from) out.push([from, to]); from = -1; }
  }
  return out;
}
