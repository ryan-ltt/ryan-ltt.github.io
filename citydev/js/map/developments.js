// Developments on the map (SPEC §6.6, M6 stage 3): each project's lot, fitted to its street, and its massing
// going through the construction stages: announced (outline and sign), demolition (the old buildings go and
// the lot turns to bare ground), rising (pale, floor by floor, a crane on tall ones), complete (gold for a
// couple of days), then its normal colour while people move in.

import { firstSymbolLayer, PICKED } from './basemap.js';
import { stageOf } from '../game/developments.js';

const M_LAT = 110540; // metres per degree of latitude
const mLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);
const COLOUR = { rising: '#f7f3ea', gold: '#e9c15a', crane: '#d99a2b', ground: '#d8c6a5', outline: '#9c7c4a', park: '#b9d9a4',
  landmark: '#c9d8e6' }; // a district's skyline (an arc's finale), glassy once open
const SEARCH_M = 150; // how far a site looks for its street
const CELL = 0.002; // street index cell, degrees

// ---------------------------------------------------------------- streets

let streets = null;
// The street network as segments in a grid, for finding the street a site faces (motorways kept to measure how
// far a site is from one: fitStreet never faces them).
function loadStreets() {
  streets ??= fetch('data/toronto/streets.json').then((r) => r.json()).then((s) => {
    const E = s.edges;
    const grid = new Map();
    const skip = new Set(['trail']);
    for (let k = 0; k < E.a.length; k++) {
      const cls = s.classes[E.cls[k]];
      if (skip.has(cls)) continue;
      let x = s.nodes[2 * E.a[k]];
      let y = s.nodes[2 * E.a[k] + 1];
      const pts = [[x, y]];
      const g = s.geom[k];
      for (let j = 0; j < g.length; j += 2) pts.push([(x += g[j]), (y += g[j + 1])]);
      pts.push([s.nodes[2 * E.b[k]], s.nodes[2 * E.b[k] + 1]]);
      for (let j = 1; j < pts.length; j++) {
        const seg = [pts[j - 1][0] / 1e5, pts[j - 1][1] / 1e5, pts[j][0] / 1e5, pts[j][1] / 1e5, cls];
        const key = `${Math.floor((seg[0] + seg[2]) / 2 / CELL)},${Math.floor((seg[1] + seg[3]) / 2 / CELL)}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(seg);
      }
    }
    return grid;
  });
  return streets;
}

// The street a site faces: the lot's frame, its origin on the street's edge nearest the site, x along the
// street and y toward the site. {lon, lat, ux, uy, vx, vy, cls, highwayM}; with no street near, a north-facing
// frame centred on the site. A lot never faces a motorway; highwayM is how far the site is from one (Infinity
// past the search), so infill keeps off them.
export async function fitStreet(lon, lat) {
  const grid = await loadStreets();
  const kx = mLon(lat);
  const cx = Math.floor(lon / CELL);
  const cy = Math.floor(lat / CELL);
  let best = null;
  let highwayM = Infinity;
  for (let i = -2; i <= 2; i++) {
    for (let j = -2; j <= 2; j++) {
      for (const [x0, y0, x1, y1, cls] of grid.get(`${cx + i},${cy + j}`) ?? []) {
        const ax = (x0 - lon) * kx;
        const ay = (y0 - lat) * M_LAT;
        const dx = (x1 - x0) * kx;
        const dy = (y1 - y0) * M_LAT;
        const len2 = dx * dx + dy * dy;
        if (len2 < 1) continue;
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
        const px = ax + t * dx;
        const py = ay + t * dy;
        const d = Math.hypot(px, py);
        if (cls === 'motorway') { highwayM = Math.min(highwayM, d); continue; }
        if (d <= SEARCH_M && (!best || d < best.d)) best = { d, px, py, dx, dy, cls };
      }
    }
  }
  if (!best) return { lon, lat, ux: 1, uy: 0, vx: 0, vy: 1, cls: null, centre: true, highwayM };
  const len = Math.hypot(best.dx, best.dy);
  let ux = best.dx / len;
  let uy = best.dy / len;
  // y points from the street to the site (to the left of the street when the site is on it).
  let vx = -uy;
  let vy = ux;
  if (best.d > 1 && -best.px * vx - best.py * vy < 0) { vx = -vx; vy = -vy; ux = -ux; uy = -uy; }
  // The street's edge: a few metres off its centre line.
  const half = { trunk: 12, primary: 10, secondary: 9, tertiary: 7 }[best.cls] ?? 5;
  const ox = best.px + vx * half;
  const oy = best.py + vy * half;
  return { lon: lon + ox / kx, lat: lat + oy / M_LAT, ux, uy, vx, vy, cls: best.cls, highwayM };
}

// ---------------------------------------------------------------- geometry

// A point in a lot's frame (metres) on the map.
function toMap(f, x, y) {
  return [f.lon + (x * f.ux + y * f.vx) / mLon(f.lat), f.lat + (x * f.uy + y * f.vy) / M_LAT];
}
const ring = (f, x0, y0, x1, y1) => [[toMap(f, x0, y0), toMap(f, x1, y0), toMap(f, x1, y1), toMap(f, x0, y1), toMap(f, x0, y0)]];
// A frame centred on its site has its lot centred too.
export const frameOf = (d) => (d.frame.centre ? { ...d.frame, lon: d.frame.lon, lat: d.frame.lat - (d.massing.lot.y1 / 2) / M_LAT } : d.frame);

export function devGeoJSON(list) {
  const lots = [];
  const parts = [];
  const signs = [];
  for (const d of list) {
    const f = frameOf(d);
    const { lot, parts: boxes, height } = d.massing;
    const { stage, rise } = stageOf(d);
    const centre = toMap(f, (lot.x0 + lot.x1) / 2, lot.y1 / 2);
    if (stage !== 'open' && stage !== 'complete') {
      lots.push({ type: 'Feature', properties: { dev: d.id, bare: stage !== 'announced', stage }, geometry: { type: 'Polygon', coordinates: ring(f, lot.x0, lot.y0 + 1, lot.x1, lot.y1) } });
      signs.push({ type: 'Feature', properties: { dev: d.id, label: d.name }, geometry: { type: 'Point', coordinates: centre } });
    }
    if (stage === 'announced' || stage === 'demolition') continue;
    // Rising: the whole building to the current floor.
    const now = stage === 'rising' ? Math.max(3, Math.floor((rise * height) / 3.2) * 3.2) : Infinity;
    const colour = stage === 'rising' ? COLOUR.rising : stage === 'complete' ? COLOUR.gold : d.landmark ? COLOUR.landmark : '';
    for (const p of boxes) {
      if (p.base >= now) continue;
      parts.push({ type: 'Feature', properties: { dev: d.id, base: p.base, top: Math.min(p.top, now), colour: p.park ? (stage === 'rising' ? COLOUR.ground : COLOUR.park) : colour },
        geometry: { type: 'Polygon', coordinates: ring(f, p.x0, p.y0, p.x1, p.y1) } });
    }
    // A crane on tall projects, beside the tallest part, a little above the work.
    if (stage === 'rising' && height > 30) {
      const t = boxes.reduce((a, b) => (b.top > a.top ? b : a));
      const x = t.x1 + 2;
      const y = (t.y0 + t.y1) / 2;
      const h = Math.min(now, t.top) + 12;
      parts.push({ type: 'Feature', properties: { dev: d.id, base: 0, top: h, colour: COLOUR.crane }, geometry: { type: 'Polygon', coordinates: ring(f, x, y - 1.5, x + 3, y + 1.5) } });
      parts.push({ type: 'Feature', properties: { dev: d.id, base: h - 2, top: h, colour: COLOUR.crane }, geometry: { type: 'Polygon', coordinates: ring(f, x - 35, y - 0.8, x + 12, y + 0.8) } });
    }
  }
  const fc = (features) => ({ type: 'FeatureCollection', features });
  return { lots: fc(lots), parts: fc(parts), signs: fc(signs) };
}

// ---------------------------------------------------------------- layers

const HEIGHT_COLOUR = ['interpolate', ['linear'], ['get', 'top'], 0, '#f2ebdf', 30, '#ebe2d3', 120, '#e0d5c3', 250, '#d6cab6'];

export function addDevelopments(map) {
  const empty = { type: 'FeatureCollection', features: [] };
  for (const id of ['dev-lots', 'dev-signs']) map.addSource(id, { type: 'geojson', data: empty });
  map.addSource('dev-parts', { type: 'geojson', data: empty, promoteId: 'dev' }); // (by development, for pickDev)
  // A development whose panel is open: gold like a city building's (its crane stays the crane's colour).
  const picked = (normal) => ['case', ['all', ['boolean', ['feature-state', 'pick'], false], ['!=', ['get', 'colour'], COLOUR.crane]], PICKED, normal];
  const before = firstSymbolLayer(map);
  map.addLayer({ id: 'dev-ground', type: 'fill', source: 'dev-lots', filter: ['get', 'bare'],
    paint: { 'fill-color': COLOUR.ground } }, before);
  map.addLayer({ id: 'dev-outline', type: 'line', source: 'dev-lots',
    paint: { 'line-color': COLOUR.outline, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 16, 2], 'line-dasharray': [2, 1.5] } }, before);
  map.addLayer({ id: 'dev-flat', type: 'fill', source: 'dev-parts',
    paint: { 'fill-color': picked(['case', ['==', ['get', 'colour'], ''], '#e6dccb', ['get', 'colour']]), 'fill-outline-color': '#cdbfa8' } }, before);
  map.addLayer({ id: 'dev-3d', type: 'fill-extrusion', source: 'dev-parts', layout: { visibility: 'none' },
    paint: {
      'fill-extrusion-color': picked(['case', ['==', ['get', 'colour'], ''], HEIGHT_COLOUR, ['get', 'colour']]),
      'fill-extrusion-height': ['get', 'top'], 'fill-extrusion-base': ['get', 'base'],
      'fill-extrusion-opacity': 0.95, 'fill-extrusion-vertical-gradient': true,
    } }, before);
  map.addLayer({ id: 'dev-sign', type: 'circle', source: 'dev-signs',
    paint: { 'circle-radius': 6, 'circle-color': COLOUR.crane, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'dev-label', type: 'symbol', source: 'dev-signs', minzoom: 13,
    layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-offset': [0, 1.2], 'text-anchor': 'top' },
    paint: { 'text-color': '#6b5530', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
}
// The development whose panel is open, highlighted (null: none).
let pickedDev = null;
export function pickDev(map, id) {
  if (pickedDev !== null) map.setFeatureState({ source: 'dev-parts', id: pickedDev }, { pick: false });
  pickedDev = id;
  if (id !== null) map.setFeatureState({ source: 'dev-parts', id }, { pick: true });
}

export const DEV_LAYERS = ['dev-sign', 'dev-3d', 'dev-flat', 'dev-ground', 'dev-outline'];

// The 3D view shows the massing extruded, the flat view its footprints. MapLibre draws flat fills over 3D
// buildings, so in 3D the bare ground shows only while the lot is cleared, before anything rises.
export function setDevView(map, three) {
  map.setFilter('dev-ground', three ? ['==', ['get', 'stage'], 'demolition'] : ['get', 'bare']);
  map.setLayoutProperty('dev-3d', 'visibility', three ? 'visible' : 'none');
  map.setLayoutProperty('dev-flat', 'visibility', three ? 'none' : 'visible');
}

// The growth overlay (stage 9): every development gold (parks green) over the basemap's buildings greyed.
const GROWTH = { gold: '#e3a92b', grey: '#dcd9d3', paint: null };
export function setDevGrowth(map, on) {
  if ((!on && !GROWTH.paint) || !map.getLayer('dev-3d')) return; // never on, or the layers aren't there yet
  GROWTH.paint ??= { dev3d: map.getPaintProperty('dev-3d', 'fill-extrusion-color'), devFlat: map.getPaintProperty('dev-flat', 'fill-color'),
    b3d: map.getPaintProperty('buildings-3d', 'fill-extrusion-color'), bFlat: map.getLayer('building') ? map.getPaintProperty('building', 'fill-color') : null };
  const P = GROWTH.paint;
  const gold = ['match', ['get', 'colour'], COLOUR.park, COLOUR.park, COLOUR.crane, COLOUR.crane, GROWTH.gold];
  map.setPaintProperty('dev-3d', 'fill-extrusion-color', on ? gold : P.dev3d);
  map.setPaintProperty('dev-flat', 'fill-color', on ? gold : P.devFlat);
  map.setPaintProperty('buildings-3d', 'fill-extrusion-color', on ? GROWTH.grey : P.b3d);
  if (P.bFlat !== null) map.setPaintProperty('building', 'fill-color', on ? GROWTH.grey : P.bFlat);
}

// The before/after view (stage 9): developments left out of the drawing (their lots' old buildings come back).
const hidden = { ids: new Set() };
export function setHiddenDevs(ids) { hidden.ids = new Set(ids); }

// A building shown before it exists (a developer's offer, main.js), drawn with the developments until taken away.
let offer = null;
let lastAll = [];
export function setOfferPreview(map, d) {
  offer = d;
  drawDevelopments(map, lastAll);
}

// Draw the developments, and hide the basemap's buildings on lots being cleared or built on.
export function drawDevelopments(map, all) {
  lastAll = all;
  const list = [...(hidden.ids.size ? all.filter((d) => !hidden.ids.has(d.id)) : all), ...(offer ? [offer] : [])];
  const g = devGeoJSON(list);
  map.getSource('dev-lots')?.setData(g.lots);
  map.getSource('dev-parts')?.setData(g.parts);
  map.getSource('dev-signs')?.setData(g.signs);
  cleared.list = list.filter((d) => stageOf(d).stage !== 'announced');
  hideCleared(map);
}

// The city's buildings on cleared lots, by id, gathered from what the map draws whenever a cleared lot is in view,
// and kept for each lot (a design preview moving away gives its buildings back). A building goes when most of its
// corners are on the lot.
const cleared = { list: [], byLot: new Map(), applied: '', base: null, timer: 0, hooked: false };
const lotKey = (d) => { const f = frameOf(d); const l = d.massing.lot; return `${d.id}|${f.lon}|${f.lat}|${l.x0}|${l.x1}|${l.y1}`; };
function hideCleared(map) {
  if (!cleared.hooked) {
    cleared.hooked = true;
    const later = () => {
      if (!cleared.list.length) return;
      clearTimeout(cleared.timer);
      cleared.timer = setTimeout(() => hideCleared(map), 300);
    };
    map.on('moveend', later);
    map.on('sourcedata', (e) => { if (e.sourceId === 'city' && e.isSourceLoaded) later(); });
  }
  const layer = map.getLayoutProperty('buildings-3d', 'visibility') === 'visible' ? 'buildings-3d' : 'building';
  const canLook = map.getLayer(layer) && map.getZoom() >= 13;
  const canvas = map.getCanvas();
  const keys = new Set();
  for (const d of cleared.list) {
    const key = lotKey(d);
    keys.add(key);
    if (!cleared.byLot.has(key)) cleared.byLot.set(key, new Set());
    if (!canLook) continue;
    const ids = cleared.byLot.get(key);
    const f = frameOf(d);
    const kx = mLon(f.lat);
    const { lot } = d.massing;
    const corners = [[lot.x0, lot.y0], [lot.x1, lot.y0], [lot.x1, lot.y1], [lot.x0, lot.y1]].map(([x, y]) => map.project(toMap(f, x, y)));
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    const box = [[Math.max(0, Math.min(...xs)), Math.max(0, Math.min(...ys))], [Math.min(canvas.clientWidth, Math.max(...xs)), Math.min(canvas.clientHeight, Math.max(...ys))]];
    if (box[0][0] >= box[1][0] || box[0][1] >= box[1][1]) continue; // off screen
    const onLot = ([lon, lat]) => {
      const ex = (lon - f.lon) * kx;
      const ey = (lat - f.lat) * M_LAT;
      const x = ex * f.ux + ey * f.uy;
      const y = ex * f.vx + ey * f.vy;
      return x >= lot.x0 && x <= lot.x1 && y >= lot.y0 && y <= lot.y1;
    };
    for (const ft of map.queryRenderedFeatures(box, { layers: [layer] })) {
      if (ft.id == null || ids.has(ft.id)) continue;
      const rings = ft.geometry.type === 'Polygon' ? [ft.geometry.coordinates[0]] : ft.geometry.coordinates.map((poly) => poly[0]);
      let on = 0;
      let all = 0;
      for (const r of rings) for (const pt of r) { all++; if (onLot(pt)) on++; }
      if (all && on / all > 0.5) ids.add(ft.id);
    }
  }
  for (const k of cleared.byLot.keys()) if (!keys.has(k)) cleared.byLot.delete(k);
  const hidden = [...new Set([...cleared.byLot.values()].flatMap((x) => [...x]))].sort((a, b) => a - b);
  const sig = hidden.join(',');
  if (sig === cleared.applied) return;
  cleared.applied = sig;
  cleared.base ??= { '3d': map.getFilter('buildings-3d') ?? null, flat: map.getFilter('building') ?? null };
  const not = ['!', ['in', ['id'], ['literal', hidden]]];
  const join = (f) => (f ? ['all', f, not] : not);
  map.setFilter('buildings-3d', hidden.length ? join(cleared.base['3d']) : cleared.base['3d']);
  if (map.getLayer('building')) map.setFilter('building', hidden.length ? join(cleared.base.flat) : cleared.base.flat);
}
