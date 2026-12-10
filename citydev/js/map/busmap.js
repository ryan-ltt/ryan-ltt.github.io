// The player's bus routes on the map, and the route being edited (SPEC §9.3): routes under the rail lines,
// stops as small rings, and while editing, the draft route with its stops and the junctions where a stop can go.

const EMPTY = { type: 'FeatureCollection', features: [] };
// Line width by zoom, plus extra pixels (a zoom curve has to be the whole expression, so each width is its own).
const width = (extra = 0) => ['interpolate', ['exponential', 1.4], ['zoom'], ...[[9, 1], [12, 2.4], [14, 4], [17, 7]]
  .flatMap(([z, w]) => [z, w + extra])];
const WIDTH = width();
const STOP_R = ['interpolate', ['linear'], ['zoom'], 11, 1.5, 14, 3.5, 17, 6];
export const BUS_LAYERS = ['bus-routes'];
export const BUS_STOP_LAYER = 'bus-stops';
export const DRAFT_STOPS = 'draft-stops';
export const DRAFT_CHOICES = 'draft-choices';
export const DRAFT_PATH = 'draft-path';

export function addBusLayers(map, before) {
  for (const id of ['bus-routes', 'bus-stops', 'draft-path', 'draft-stops', 'draft-choices']) {
    map.addSource(id, { type: 'geojson', data: EMPTY });
  }
  map.addLayer({
    id: 'bus-routes-casing', type: 'line', source: 'bus-routes',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#fffaf2', 'line-width': width(2), 'line-opacity': ['case', ['get', 'dim'], 0.3, 0.9] },
  }, before);
  map.addLayer({
    id: 'bus-routes', type: 'line', source: 'bus-routes',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': WIDTH, 'line-opacity': ['case', ['get', 'dim'], 0.25, 1] },
  }, before);
  map.addLayer({
    id: 'bus-stops', type: 'circle', source: 'bus-stops', minzoom: 12.5,
    paint: { 'circle-radius': STOP_R, 'circle-color': '#fffaf2', 'circle-stroke-color': ['get', 'colour'],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12.5, 1, 16, 2] },
  }, before);
  // The draft goes on top of everything we draw.
  map.addLayer({
    id: 'draft-path-casing', type: 'line', source: 'draft-path',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#fffaf2', 'line-width': width(4) },
  });
  map.addLayer({
    id: DRAFT_PATH, type: 'line', source: 'draft-path',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': width(1) },
  });
  map.addLayer({
    id: DRAFT_CHOICES, type: 'circle', source: 'draft-choices', minzoom: 13.5,
    paint: { 'circle-radius': 3, 'circle-color': 'rgba(255,250,242,0.7)', 'circle-stroke-color': '#8a7a66', 'circle-stroke-width': 1 },
  });
  map.addLayer({
    id: DRAFT_STOPS, type: 'circle', source: 'draft-stops',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 14, 5, 17, 8], 'circle-color': '#fffaf2',
      'circle-stroke-color': ['get', 'colour'], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 2.5] },
  });
}

const line = (coords, props) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } });
const point = (s, props) => ({ type: 'Feature', properties: { ...props, id: s.id, name: s.name }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } });

// Every platform of a route's two directions, once each.
function platforms(r) {
  const seen = new Set();
  return (r.dirs ?? []).flatMap((d) => d.stops).filter((s) => !seen.has(s.id) && seen.add(s.id));
}

// All the player's routes; `editing` (a route id) is left out, `selected` keeps full colour and dims the rest.
// Each direction is drawn: on a two-way street they coincide, on a divided road or a one-way pair they don't.
export function setBusRoutes(map, routes, { editing = null, selected = null } = {}) {
  const shown = routes.filter((r) => r.id !== editing && r.dirs?.length);
  const dim = (r) => Boolean(selected) && r.id !== selected;
  map.getSource('bus-routes').setData({ type: 'FeatureCollection',
    features: shown.flatMap((r) => r.dirs.map((d) => line(d.path, { line: r.id, colour: r.colour, dim: dim(r) }))) });
  map.getSource('bus-stops').setData({ type: 'FeatureCollection',
    features: shown.flatMap((r) => platforms(r).map((s) => point(s, { line: r.id, colour: r.colour }))) });
}

export function setDraft(map, draft) {
  const has = draft && draft.dirs.length > 0;
  map.getSource('draft-path').setData({ type: 'FeatureCollection',
    features: has ? draft.dirs.map((d) => line(d.path, { colour: draft.colour })) : [] });
  const stops = has ? platforms(draft) : [];
  map.getSource('draft-stops').setData({ type: 'FeatureCollection',
    features: stops.map((s) => point(s, { colour: draft.colour, key: s.key })) });
  const taken = new Set(stops.map((s) => s.id));
  map.getSource('draft-choices').setData({ type: 'FeatureCollection',
    features: has ? draft.choices.filter((c) => !taken.has(c.id)).map((c) => point(c, {})) : [] });
}
