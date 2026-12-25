// Your pricing areas on the map (M7 stage 6): a congestion charge and a parking levy as dashed outlines with their name and
// price, and the points of the one being drawn.

const EMPTY = { type: 'FeatureCollection', features: [] };
export const AREA_LAYER = 'price-area-line';
export const POINT_LAYER = 'price-points';
/** The corner of a ring at a point on the screen, the first of them if several; -1 for none. (Not from what is drawn: a quick click comes before that.) */
export const cornerAt = (map, ring, point) => ring.findIndex((p) => { const q = map.project(p); return Math.hypot(q.x - point.x, q.y - point.y) <= 9; });
export const AREA_COLOURS = { charge: '#b5483a', levy: '#2f6fa8' };
const COLOUR = ['match', ['get', 'type'], 'levy', AREA_COLOURS.levy, AREA_COLOURS.charge];

export function addAreaLayers(map, before) {
  map.addSource('price-areas', { type: 'geojson', data: EMPTY });
  map.addSource('price-points', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'price-area-fill', type: 'fill', source: 'price-areas', filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': COLOUR, 'fill-opacity': ['case', ['get', 'draft'], 0.14, 0.05] } }, before);
  map.addLayer({ id: AREA_LAYER, type: 'line', source: 'price-areas', layout: { 'line-join': 'round' },
    paint: { 'line-color': COLOUR, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 3.5], 'line-dasharray': [2.5, 1.5] } }, before);
  map.addLayer({ id: 'price-area-label', type: 'symbol', source: 'price-areas', filter: ['==', ['geometry-type'], 'Polygon'], minzoom: 11,
    layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'symbol-placement': 'line', 'text-offset': [0, -0.9], 'symbol-spacing': 600 },
    paint: { 'text-color': COLOUR, 'text-halo-color': '#fbf7f0', 'text-halo-width': 1.8 } });
  map.addLayer({ id: POINT_LAYER, type: 'circle', source: 'price-points',
    paint: { 'circle-radius': 6, 'circle-color': '#fff', 'circle-stroke-color': COLOUR, 'circle-stroke-width': 2.5 } });
}

// list: [{id, type, ring, label}]; draft: the one being drawn ({type, ring, closed, label}) or null; cursor: where its next side would go.
export function drawAreas(map, list, draft = null, cursor = null) {
  const poly = (a, draft_) => ({ type: 'Feature', properties: { id: a.id ?? '', type: a.type, label: a.label ?? '', draft: draft_ },
    geometry: { type: 'Polygon', coordinates: [[...a.ring, a.ring[0]]] } });
  const features = list.map((a) => poly(a, false));
  if (draft?.closed) features.push(poly(draft, true));
  else if (draft?.ring.length) {
    const line = [...draft.ring, ...(cursor ? [cursor] : [])];
    if (line.length > 1) features.push({ type: 'Feature', properties: { id: '', type: draft.type, label: '', draft: true }, geometry: { type: 'LineString', coordinates: line } });
  }
  map.getSource('price-areas')?.setData({ type: 'FeatureCollection', features });
  map.getSource('price-points')?.setData({ type: 'FeatureCollection', features: (draft?.ring ?? []).map((p, i) => ({ type: 'Feature',
    properties: { i, type: draft.type }, geometry: { type: 'Point', coordinates: p } })) });
}
