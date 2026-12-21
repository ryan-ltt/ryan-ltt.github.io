// Streets you build on the map (SPEC §6.7, M7 stage 1): open ones drawn like the city's main roads, with an edge
// so they read as new, plans dashed, the one being drawn on top with its points: a filled point joins a junction.
// Work in progress is hatched with the other projects (railplans.js works layers).

const EMPTY = { type: 'FeatureCollection', features: [] };
const W = { local: [12, 1, 14, 2.4, 16, 6, 19, 16], collector: [11, 1, 14, 3, 16, 7.5, 19, 19], arterial: [10, 1, 14, 3.6, 16, 9, 19, 22], ramp: [11, 1, 14, 2.4, 16, 5, 19, 12],
  path: [12, 0.8, 14, 1.4, 16, 2.6, 19, 6] };
const width = (extra = 0) => ['interpolate', ['exponential', 1.5], ['zoom'],
  ...W.local.map((v, i) => (i % 2 ? ['match', ['get', 'type'], 'collector', W.collector[i] + extra, 'arterial', W.arterial[i] + extra, 'ramp', W.ramp[i] + extra, 'path', W.path[i] + extra, v + extra] : v))];
const OPEN_STREET = ['all', ['==', ['get', 'state'], 'open'], ['!=', ['get', 'type'], 'path']];
export const STREET_LAYER = 'player-streets';
const LANES_FROM = 16; // closer in, open streets are drawn lane by lane (lanes.js)
export const STREET_DRAFT_LINE = 'street-draft-line';

export function addStreetLayers(map, before) {
  map.addSource('player-streets', { type: 'geojson', data: EMPTY });
  map.addSource('street-draft', { type: 'geojson', data: EMPTY });
  map.addLayer({
    id: 'player-streets-casing', type: 'line', source: 'player-streets', filter: OPEN_STREET, maxzoom: LANES_FROM,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#d6cbb8', 'line-width': width(1.2) }, // (theme.js darkens these with the city's roads)
  }, before);
  map.addLayer({
    id: STREET_LAYER, type: 'line', source: 'player-streets', filter: OPEN_STREET, maxzoom: LANES_FROM,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ebe2d4', 'line-width': width() },
  }, before);
  // (your paths: at every zoom, not drawn lane by lane)
  map.addLayer({
    id: 'player-paths', type: 'line', source: 'player-streets', filter: ['all', ['==', ['get', 'state'], 'open'], ['==', ['get', 'type'], 'path']],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#d9c9a3', 'line-width': width() },
  }, before);
  map.addLayer({
    id: 'player-streets-plans', type: 'line', source: 'player-streets', filter: ['==', ['get', 'state'], 'plan'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#8a7a62', 'line-width': ['case', ['get', 'selected'], 3.5, 2], 'line-dasharray': [1.4, 1] },
  }, before);
  map.addLayer({
    id: 'street-draft-casing', type: 'line', source: 'street-draft', filter: ['==', ['geometry-type'], 'LineString'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#fffaf0', 'line-width': 6 },
  });
  map.addLayer({
    id: STREET_DRAFT_LINE, type: 'line', source: 'street-draft', filter: ['==', ['geometry-type'], 'LineString'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['case', ['get', 'bad'], '#d63a2f', '#3b2f22'], 'line-width': 3 },
  });
  map.addLayer({
    id: 'street-draft-points', type: 'circle', source: 'street-draft', filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-radius': 5, 'circle-color': ['case', ['get', 'joined'], '#3b2f22', '#fffaf0'],
      'circle-stroke-color': '#3b2f22', 'circle-stroke-width': 2 },
  });
}

const line = (coords, props) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } });

// items: [{id, type, state ('open' | 'plan'), ll, selected}] (being built: drawn by the works layers).
export function setStreets(map, items) {
  map.getSource('player-streets')?.setData({ type: 'FeatureCollection',
    features: items.filter((s) => s.ll.length >= 2).map((s) => line(s.ll, { id: s.id, type: s.type, state: s.state, selected: !!s.selected })) });
}

// The street being drawn: its line (red with a problem) and its points (filled where they join a junction). marks:
// points to draw instead (a widening's two ends, a grade separation's junction), filled.
export function setStreetDraft(map, ev, marks = null) {
  const features = [];
  if (ev) {
    if (ev.ll.length >= 2) features.push(line(ev.ll, { bad: ev.problems.length > 0 }));
    (marks ?? ev.ll).forEach((p, i) => features.push({ type: 'Feature', properties: { joined: marks ? true : ev.joins[i] !== null, i },
      geometry: { type: 'Point', coordinates: p } }));
  }
  map.getSource('street-draft')?.setData({ type: 'FeatureCollection', features });
}
