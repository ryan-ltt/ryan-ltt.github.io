// Our own map layers: the city boundary, 3D buildings, rail lines and stations (SPEC §9.3, §9.4).

import { firstSymbolLayer, PICKED } from './basemap.js';

const MODE_ORDER = ['regional', 'streetcar', 'lrt', 'subway']; // bottom to top

// Line width in pixels by zoom, per mode: [zoom, width] stops.
const WIDTH_STOPS = {
  regional: [[8, 1.2], [11, 2.6], [14, 5], [17, 9]],
  streetcar: [[8, 0.5], [12, 1.8], [14, 3.2], [17, 6]],
  lrt: [[8, 1.4], [11, 3.2], [14, 6], [17, 11]],
  subway: [[8, 1.8], [11, 4], [14, 7.5], [17, 13]],
};
const zoomCurve = (stops, f) => ['interpolate', ['exponential', 1.4], ['zoom'], ...stops.flatMap(([z, w]) => [z, f(w)])];
// Up close, a streetcar or LRT line whose track is drawn in the street (lanes.js, streettrack.json "covered") hands
// over to it: the line's colour runs along its real tracks there instead.
let trackLines = [];
let raised = false; // 3D: track up on its deck is drawn there from further out (decks.js; flat: lanes.js)
const lineOpacity = (layer, picked = null) => {
  const base = picked ? ['case', ['==', ['get', 'line'], picked], 1, 0.18] : layer === 'rail-streetcar' ? 0.85 : 1;
  const near = picked || !trackLines.length || (layer !== 'rail-streetcar' && layer !== 'rail-lrt') ? base
    : ['case', ['in', ['get', 'line'], ['literal', trackLines]], 0, base];
  const off = (x) => ['case', ['>=', ['number', ['get', 'up'], 0], raised ? 1 : 2], 0, x];
  if (!raised) return ['interpolate', ['linear'], ['zoom'], 16, base, 17, off(near)];
  return ['interpolate', ['linear'], ['zoom'], 13.5, base, 14.5, off(base), 16, off(base), 17, off(near)];
};
/** 3D on or off. upOf(line, coords) → [[coords, up (decks.js splitUp)]], when that has changed. */
export function setRailUp(map, on, upOf = null) {
  raised = on;
  if (upOf) map.getSource('rail').setData({ type: 'FeatureCollection', features: railLines.flatMap((f) => upOf(f.properties.line, f.geometry.coordinates).map(([coordinates, up]) => (
    { type: 'Feature', properties: { ...f.properties, up }, geometry: { type: 'LineString', coordinates } }))) });
  for (const layer of LINE_LAYERS) map.setPaintProperty(layer, 'line-opacity', lineOpacity(layer));
}
let railLines = []; // the city's lines' pieces, as drawn

/** The lines drawn along their tracks up close (lanes.js). */
export function setTrackLines(map, ids) {
  trackLines = ids;
  for (const layer of LINE_LAYERS) if (map.getLayer(layer)) map.setPaintProperty(layer, 'line-opacity', lineOpacity(layer));
}
const LINE_WIDTH = Object.fromEntries(Object.entries(WIDTH_STOPS).map(([m, st]) => [m, zoomCurve(st, (w) => w)]));

// Station pills are drawn for a reference line width and scaled to the real one.
const PILL_REF = 10; // px line width the pill images are drawn for
const PILL_D = 1.45; // station diameter, in line widths
const PILL_STROKE = 0.22; // outline, in line widths

const LINE_LAYERS = MODE_ORDER.map((m) => `rail-${m}`);

// ---------------------------------------------------------------- boundary

export function addBoundary(map, boundary) {
  // Everything outside the city is greyed (SPEC §4.1): a world polygon with the city cut out.
  const world = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
  const holes = boundary.geometry.coordinates.map((poly) => poly[0]);
  map.addSource('outside', {
    type: 'geojson',
    data: { type: 'Feature', geometry: { type: 'Polygon', coordinates: [world, ...holes] } },
  });
  map.addSource('boundary', { type: 'geojson', data: boundary });

  const before = firstSymbolLayer(map);
  map.addLayer({
    id: 'outside-mask',
    type: 'fill',
    source: 'outside',
    paint: { 'fill-color': '#ece5d8', 'fill-opacity': 0.55 },
  }, before);
  map.addLayer({
    id: 'boundary-line',
    type: 'line',
    source: 'boundary',
    paint: {
      'line-color': '#b8ab96',
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1, 14, 2],
      'line-dasharray': [3, 2],
    },
  }, before);
}

// ---------------------------------------------------------------- buildings

export function addBuildings3D(map) {
  // Our own buildings (basemap.js): each piece's height h, in metres, from the ground.
  map.addLayer({
    id: 'buildings-3d',
    type: 'fill-extrusion',
    source: 'city',
    'source-layer': 'buildings',
    minzoom: 12, // a layer's zoom range is tested against each tile's zoom: a tilted view's far tiles are 12 (basemap.js)
    layout: { visibility: 'none' },
    paint: {
      'fill-extrusion-color': ['case', ['boolean', ['feature-state', 'pick'], false], PICKED, [
        'interpolate', ['linear'], ['get', 'h'],
        0, '#f2ebdf', 30, '#ebe2d3', 120, '#e0d5c3', 250, '#d6cab6',
      ]],
      'fill-extrusion-height': ['get', 'h'],
      'fill-extrusion-base': 0,
      'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14, 0.95],
      'fill-extrusion-vertical-gradient': true,
    },
  }, firstSymbolLayer(map));
}

// ---------------------------------------------------------------- rail

export function railGeoJSON(rail) {
  // Lines are drawn as pieces along shared corridors, each offset by its slot (pipeline/corridors.py).
  const lines = { type: 'FeatureCollection', features: [] };
  for (const line of rail.lines) {
    for (const piece of line.pieces) {
      lines.features.push({
        type: 'Feature',
        properties: { line: line.id, mode: line.mode, colour: line.colour, slot: piece.slot },
        geometry: { type: 'LineString', coordinates: piece.coords },
      });
    }
  }

  const modeOf = Object.fromEntries(rail.lines.map((l) => [l.id, l.mode]));
  const rank = { subway: 3, lrt: 2, regional: 1, streetcar: 0 };
  const labels = { type: 'FeatureCollection', features: [] };
  const markers = { type: 'FeatureCollection', features: [] };
  const connectors = { type: 'FeatureCollection', features: [] };
  for (const s of rail.stations) {
    const common = { id: s.id, outside: !s.inCity, interchange: s.lines.length > 1 };
    labels.features.push({
      type: 'Feature',
      properties: { ...common, name: s.name, rank: Math.max(...s.lines.map((l) => rank[modeOf[l]] ?? 0)) },
      geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
    });
    for (const m of s.markers) {
      markers.features.push({
        type: 'Feature',
        properties: { ...common, mode: m.mode, bearing: m.bearing, from: m.from, to: m.to },
        geometry: { type: 'Point', coordinates: [m.lon, m.lat] },
      });
    }
    if (s.markers.length > 1) {
      // A star from the main marker (the one covering the most lines) to the others.
      const [hub, ...rest] = s.markers;
      for (const m of rest) {
        connectors.features.push({
          type: 'Feature',
          properties: common,
          geometry: { type: 'LineString', coordinates: [[hub.lon, hub.lat], [m.lon, m.lat]] },
        });
      }
    }
  }
  return { lines, labels, markers, connectors };
}

// A closed station's mark: a dark X with a light edge, drawn over its faded marker.
function closedImage() {
  const ratio = 2;
  const n = 14;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n * ratio;
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  ctx.lineCap = 'round';
  const cross = (w, colour) => {
    ctx.strokeStyle = colour;
    ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(3, 3); ctx.lineTo(n - 3, n - 3); ctx.moveTo(n - 3, 3); ctx.lineTo(3, n - 3); ctx.stroke();
  };
  cross(4.5, '#fbf7f0');
  cross(2, '#2f2a24');
  return { image: ctx.getImageData(0, 0, canvas.width, canvas.height), ratio };
}

/** Draws a white pill with a dark outline spanning slots `from`..`to`, centred on the track. */
function pillImage(from, to) {
  const ratio = 2;
  const d = PILL_D * PILL_REF;
  const stroke = PILL_STROKE * PILL_REF;
  const half = Math.max(Math.abs(from), Math.abs(to)) * PILL_REF + d / 2 + stroke;
  const w = Math.ceil(half * 2);
  const h = Math.ceil(d + stroke * 2);
  const canvas = document.createElement('canvas');
  canvas.width = w * ratio;
  canvas.height = h * ratio;
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  const x0 = w / 2 + from * PILL_REF;
  const x1 = w / 2 + to * PILL_REF;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#2f2a24';
  ctx.lineWidth = d + stroke * 2;
  ctx.beginPath(); ctx.moveTo(x0, h / 2); ctx.lineTo(x1 + 0.01, h / 2); ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = d;
  ctx.beginPath(); ctx.moveTo(x0, h / 2); ctx.lineTo(x1 + 0.01, h / 2); ctx.stroke();
  return { image: ctx.getImageData(0, 0, canvas.width, canvas.height), ratio };
}

export function addRail(map, rail) {
  const { lines, labels, markers, connectors } = railGeoJSON(rail);
  railLines = lines.features;
  map.addSource('rail', { type: 'geojson', data: lines });
  map.addSource('station-labels', { type: 'geojson', data: labels });
  map.addSource('station-markers', { type: 'geojson', data: markers });
  map.addSource('station-connectors', { type: 'geojson', data: connectors });

  // Pill images are made on demand: "pill_<from>_<to>".
  map.on('styleimagemissing', (e) => {
    const m = /^pill_(-?[\d.]+)_(-?[\d.]+)$/.exec(e.id);
    if (!m || map.hasImage(e.id)) return;
    const { image, ratio } = pillImage(Number(m[1]), Number(m[2]));
    map.addImage(e.id, image, { pixelRatio: ratio });
  });

  for (const mode of MODE_ORDER) {
    map.addLayer({
      id: `rail-${mode}`,
      type: 'line',
      source: 'rail',
      filter: ['==', ['get', 'mode'], mode],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'colour'],
        'line-width': LINE_WIDTH[mode],
        // Lines sharing a corridor sit side by side, one line width apart.
        'line-offset': zoomCurve(WIDTH_STOPS[mode], (w) => ['*', ['get', 'slot'], w]),
        'line-opacity': lineOpacity(`rail-${mode}`),
      },
    });
  }

  // Interchange connectors: a white band with a dark outline joining a station's markers.
  const connectorWidth = CONNECTOR_WIDTH;
  map.addLayer({
    id: 'station-connectors-outline',
    type: 'line',
    source: 'station-connectors',
    minzoom: 9.5,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#2f2a24',
      'line-width': CONNECTOR_OUTLINE,
    },
  });
  map.addLayer({
    id: 'station-connectors',
    type: 'line',
    source: 'station-connectors',
    minzoom: 9.5,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': connectorWidth },
  });

  // Station markers: a circle on one line, or a pill across the lines that stop here.
  const sizeByMode = (w) => w / PILL_REF;
  map.addLayer({
    id: 'station-markers',
    type: 'symbol',
    source: 'station-markers',
    minzoom: 9.5,
    layout: {
      'icon-image': ['concat', 'pill_', ['to-string', ['get', 'from']], '_', ['to-string', ['get', 'to']]],
      'icon-rotate': ['get', 'bearing'],
      'icon-rotation-alignment': 'map',
      'icon-pitch-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-size': ['interpolate', ['exponential', 1.4], ['zoom'],
        ...WIDTH_STOPS.subway.map(([z], i) => [z, ['match', ['get', 'mode'],
          'regional', sizeByMode(WIDTH_STOPS.regional[i][1]),
          'lrt', sizeByMode(WIDTH_STOPS.lrt[i][1]),
          'streetcar', sizeByMode(WIDTH_STOPS.streetcar[i][1]),
          sizeByMode(WIDTH_STOPS.subway[i][1])]]).flat()],
    },
    paint: { 'icon-opacity': ['case', ['==', ['get', 'closed'], true], 0.35, ['get', 'outside'], 0.65, 1] },
  });
  // Closed stations (closed on every line they serve; main.js syncWorks): an X over the faded marker.
  const x = closedImage();
  map.addImage('station-closed', x.image, { pixelRatio: x.ratio });
  map.addLayer({
    id: 'station-closed',
    type: 'symbol',
    source: 'station-markers',
    minzoom: 9.5,
    filter: ['==', ['get', 'closed'], true],
    layout: {
      'icon-image': 'station-closed',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 9.5, 0.55, 13, 0.9, 16, 1.2],
    },
  });

  map.addLayer({
    id: 'station-labels',
    type: 'symbol',
    source: 'station-labels',
    minzoom: 11,
    filter: ['any', ['get', 'interchange'], ['>=', ['zoom'], 12.5]],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10.5, 15, 13],
      'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
      'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 11, 0.9, 16, 1.6],
      'text-optional': true,
      'symbol-sort-key': ['-', 10, ['get', 'rank']],
    },
    paint: {
      'text-color': '#3c352d',
      'text-halo-color': '#fbf7f0',
      'text-halo-width': 1.6,
      'text-opacity': ['case', ['==', ['get', 'closed'], true], 0.45, 1],
    },
  });
}

/** The stations a line's expresses pass without stopping: a dark dot on each. */
export function addSkips(map, before) {
  map.addSource('express-skips', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'express-skips', type: 'circle', source: 'express-skips', minzoom: 11,
    paint: { 'circle-color': '#2f2a24', 'circle-pitch-alignment': 'map',
      'circle-radius': ['interpolate', ['exponential', 1.4], ['zoom'], ...WIDTH_STOPS.subway.flatMap(([z, w], i) => [z,
        ['match', ['get', 'mode'], 'subway', 0.42 * w, 'regional', 0.42 * WIDTH_STOPS.regional[i][1], 0.42 * WIDTH_STOPS.lrt[i][1]]])] } }, before);
}
export function setSkips(map, items) { // [{lon, lat, mode}]
  map.getSource('express-skips').setData({ type: 'FeatureCollection', features: items.map(({ lon, lat, ...properties }) => (
    { type: 'Feature', properties, geometry: { type: 'Point', coordinates: [lon, lat] } })) });
}

/** Dim every line except `lineId` (or restore all when null). */
export function highlightLine(map, lineId) {
  for (const layer of LINE_LAYERS) {
    map.setPaintProperty(layer, 'line-opacity', lineOpacity(layer, lineId));
  }
}

export const STATION_LAYERS = ['station-markers', 'station-connectors'];
// (also joined stations' connectors: railplans.js)
export const CONNECTOR_WIDTH = zoomCurve(WIDTH_STOPS.subway, (w) => w * 0.9);
export const CONNECTOR_OUTLINE = zoomCurve(WIDTH_STOPS.subway, (w) => w * (0.9 + 2 * PILL_STROKE));
export { LINE_LAYERS };
