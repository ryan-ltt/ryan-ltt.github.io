// Walking paths: the trails (streets.json) and the footpaths (paths.json: park paths, pedestrian streets, steps), the
// ones people walk in the simulation. Not the basemap's paths: those are mostly the sidewalks of every street.

const TRAILS_FROM = 12.5;
const FOOT_FROM = 14;
const CELL = 0.02; // degrees: the lines are grouped by place, a feature each

/** streets: () → Promise of the city's streets (game/streets.js). The paths load the first time the map is close enough. */
export function addPathLayers(map, streets) {
  map.addSource('paths', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const layer = (id, kind, minzoom, width) => map.addLayer({ id, type: 'line', source: 'paths', minzoom, filter: ['==', ['get', 'kind'], kind],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#dccfb2', 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], ...width] } }, 'building'); // (what runs indoors stays hidden)
  layer('paths-foot', 'foot', FOOT_FROM, [14, 0.6, 16, 1.6, 19, 5]);
  layer('paths-trail', 'trail', TRAILS_FROM, [12.5, 0.8, 14, 1.4, 16, 2.6, 19, 7]);
  const load = () => {
    if (map.getZoom() < TRAILS_FROM) return;
    map.off('zoomend', load);
    Promise.all([streets(), fetch('data/toronto/paths.json').then((r) => r.json())])
      .then(([S, P]) => map.getSource('paths').setData(pathFeatures(S, P)))
      .catch((e) => console.warn('No walking paths', e));
  };
  map.on('zoomend', load);
  load();
}

function pathFeatures(S, P) {
  const groups = new Map();
  const add = (kind, ll) => {
    const key = `${kind}:${Math.floor(ll[0][0] / CELL)}:${Math.floor(ll[0][1] / CELL)}`;
    if (!groups.has(key)) groups.set(key, { type: 'Feature', properties: { kind }, geometry: { type: 'MultiLineString', coordinates: [] } });
    groups.get(key).geometry.coordinates.push(ll);
  };
  // A path's nodes: the streets' own, then paths.json's.
  const N = S.raw.nodes;
  const at = (n) => (n < P.streets ? [N[2 * n], N[2 * n + 1]] : [P.nodes[2 * (n - P.streets)], P.nodes[2 * (n - P.streets) + 1]]);
  const line = (a, g, b) => {
    let [x, y] = at(a);
    const pts = [[x, y]];
    for (let i = 0; i < (g?.length ?? 0); i += 2) { x += g[i]; y += g[i + 1]; pts.push([x, y]); }
    return [...pts, at(b)].map(([lon, lat]) => [lon / 1e5, lat / 1e5]);
  };
  const E = S.raw.edges;
  const trail = S.classes.indexOf('trail');
  E.cls.forEach((c, k) => { if (c === trail) add('trail', line(E.a[k], S.raw.geom[k], E.b[k])); });
  const F = P.edges;
  const joins = new Set(['link', 'street'].map((x) => P.kinds.indexOf(x))); // (not paths: how they reach the streets)
  F.kind.forEach((kind, k) => { if (!joins.has(kind)) add('foot', line(F.a[k], P.geom[k], F.b[k])); });
  return { type: 'FeatureCollection', features: [...groups.values()] };
}
