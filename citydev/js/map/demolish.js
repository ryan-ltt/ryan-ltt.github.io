// Demolished buildings on the map (M7 stage 7): the land left (a green space or bare ground, under the roads), the ones being
// torn down, and those picked in the tool. The buildings themselves are hidden with those under lots (developments.js).

const EMPTY = { type: 'FeatureCollection', features: [] };
const poly = (ring, properties) => ({ type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } });

export function addDemolishLayers(map, before) {
  map.addSource('demolished', { type: 'geojson', data: EMPTY });
  map.addSource('demolish-picks', { type: 'geojson', data: EMPTY });
  const road = map.getStyle().layers.find((l) => l['source-layer'] === 'transportation')?.id;
  map.addLayer({ id: 'demolished-land', type: 'fill', source: 'demolished', filter: ['!=', ['get', 'land'], 'works'],
    paint: { 'fill-color': ['match', ['get', 'land'], 'green', '#dfe8d0', '#f7f2e8'] } }, road); // (basemap.js park, residential)
  map.addLayer({ id: 'demolish-works', type: 'line', source: 'demolished', filter: ['==', ['get', 'land'], 'works'],
    paint: { 'line-color': '#e3a92b', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.5, 17, 4], 'line-dasharray': [2, 1.2] } }, before);
  map.addLayer({ id: 'demolish-picks', type: 'fill', source: 'demolish-picks', paint: { 'fill-color': '#b5483a', 'fill-opacity': 0.45, 'fill-outline-color': '#b5483a' } }, before);
}

// list: game/demolish.js's.
export function drawDemolished(map, list) {
  map.getSource('demolished')?.setData({ type: 'FeatureCollection',
    features: list.filter((x) => !x.done || x.land !== 'street').flatMap((x) => (x.area ? [x.area] : x.rings).map((r) => poly(r, { land: x.done ? x.land : 'works' }))) });
}
export function drawPicks(map, rings) {
  map.getSource('demolish-picks')?.setData({ type: 'FeatureCollection', features: rings.map((r) => poly(r, {})) });
}

// The city's buildings in a ring, or within `half` metres of a line, or (with ids) those of them: a promise of
// [{id, sim, h, floor (m²), m2 (on the ground), rings (its outline)}], from the building tiles (lotworker.js).
let worker = null;
let asked = 0;
const waiting = new Map();
export function buildingsAt({ ring = null, line = null, half = 0, ids = null }) {
  if (!worker) {
    worker = new Worker(new URL('./lotworker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => { waiting.get(data.req)?.(data.list); waiting.delete(data.req); };
  }
  return new Promise((resolve) => {
    waiting.set(++asked, resolve);
    worker.postMessage({ req: asked, url: new URL('data/toronto/buildings/', location.href).href, take: { ring, line, half, ids } });
  });
}
