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

// Streets removed (M7 stage 7): the land over the base map's road, as wide as it draws it from afar and as the street was up
// close: a green strip with its path, or bare ground. Under everything of ours (streets that cross it stay whole).
const GONE_W = { big: [2.5, 3.5, 6, 26, 205], major: [1.5, 2, 4.5, 20, 158], minor: [0, 0, 2.5, 13, 102] };
const goneWidth = ['interpolate', ['exponential', 2], ['zoom'], ...[7, 10, 13, 16, 19].flatMap((z, i) => [z,
  ['match', ['get', 'w'], 'big', GONE_W.big[i], 'major', GONE_W.major[i], GONE_W.minor[i]]])];
export function addRemovedLayers(map, before) {
  map.addSource('removed-streets', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'removed-streets', type: 'line', source: 'removed-streets', filter: ['==', ['get', 'type'], 'land'], layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': ['match', ['get', 'land'], 'green', '#dfe8d0', '#f7f2e8'], 'line-width': goneWidth } }, before); // (basemap.js park, residential)
  map.addLayer({ id: 'removed-paths', type: 'line', source: 'removed-streets', minzoom: 13, filter: ['==', ['get', 'type'], 'path'],
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#d9c9a3', 'line-width': width() } }, before);
}
const BIG = new Set(['motorway', 'trunk']);
const MAJOR = new Set(['primary', 'secondary', 'tertiary']);
const TRIM_M = 8; // kept clear of a street still there at its end
// list: game/streets.js removedLines().
export function setRemovedStreets(map, list) {
  map.getSource('removed-streets')?.setData({ type: 'FeatureCollection',
    features: list.flatMap((s) => [
      line(trimmed(s.ll, s.ends), { type: 'land', land: s.land, w: BIG.has(s.cls) ? 'big' : MAJOR.has(s.cls) ? 'major' : 'minor' }),
      ...(s.land === 'green' ? [line(s.ll, { type: 'path' })] : [])]) });
}
function trimmed(ll, ends) {
  const kx = 111320 * Math.cos((43.7 * Math.PI) / 180);
  const len = (a, b) => Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 111132);
  const total = ll.slice(1).reduce((t, p, i) => t + len(ll[i], p), 0);
  const cut = (pts, by) => {
    const out = pts.slice();
    while (out.length > 2 && len(out[0], out[1]) <= by) { by -= len(out[0], out[1]); out.shift(); }
    const f = Math.min(0.9, by / (len(out[0], out[1]) || 1));
    out[0] = [out[0][0] + (out[1][0] - out[0][0]) * f, out[0][1] + (out[1][1] - out[0][1]) * f];
    return out;
  };
  const by = Math.min(TRIM_M, total * 0.35);
  let out = ends[0] ? cut(ll, by) : ll;
  if (ends[1]) out = cut(out.slice().reverse(), by).reverse();
  return out;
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
