// A contract's areas on the map (SPEC §7.4): its neighbourhoods' hexes tinted by role (where people come from,
// where they go, or the area itself) and, for a commute, a dashed line from one to the other. Lines to relieve
// are shown with the line highlight instead (main.js). A gateway contract also marks the hubs past the boundary its
// people can be brought to by bus (outside.json).
//
// Hubs: [{name, lon, lat}].

const ROLE = { from: 1, to: 2, area: 3 };
const COLOURS = ['match', ['coalesce', ['feature-state', 'contract'], 0], 1, '#3c78c8', 2, '#e0883c', 3, '#8a5cc8', '#000000'];

let shown = []; // zones with a role now

export function addContractLayers(map) {
  map.addLayer({
    id: 'contract-fill',
    type: 'fill',
    source: 'zones',
    paint: {
      'fill-color': COLOURS,
      'fill-opacity': ['case', ['>', ['coalesce', ['feature-state', 'contract'], 0], 0], 0.3, 0],
    },
  }, 'outside-mask');
  map.addLayer({
    id: 'contract-edge',
    type: 'line',
    source: 'zones',
    paint: {
      'line-color': COLOURS,
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.4, 14, 1.2],
      'line-opacity': ['case', ['>', ['coalesce', ['feature-state', 'contract'], 0], 0], 0.55, 0],
    },
  }, 'outside-mask');
  map.addSource('contract-link', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'contract-link',
    type: 'line',
    source: 'contract-link',
    layout: { 'line-cap': 'round' },
    paint: { 'line-color': '#3b2f22', 'line-width': 2.5, 'line-dasharray': [1.5, 1.5], 'line-opacity': 0.8 },
  });
  map.addSource('contract-hubs', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'contract-hubs',
    type: 'circle',
    source: 'contract-hubs',
    paint: { 'circle-radius': 7, 'circle-color': '#8a5cc8', 'circle-stroke-color': '#fbf7f0', 'circle-stroke-width': 2.5 },
  });
  map.addLayer({
    id: 'contract-hub-labels',
    type: 'symbol',
    source: 'contract-hubs',
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 12,
      'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
      'text-radial-offset': 1.1,
    },
    paint: { 'text-color': '#3c352d', 'text-halo-color': '#fbf7f0', 'text-halo-width': 1.6 },
  });
}

// areas: [[zones, 'from' | 'to' | 'area']]; link: [[lon, lat], [lon, lat]] or null. No arguments: clear.
export function showContractAreas(map, areas = [], link = null, hubs = []) {
  map.getSource('contract-hubs').setData({ type: 'FeatureCollection', features: hubs.map((h) => ({ type: 'Feature',
    properties: { name: `${h.name} (bus hub)` }, geometry: { type: 'Point', coordinates: [h.lon, h.lat] } })) });
  for (const z of shown) map.removeFeatureState({ source: 'zones', id: z }, 'contract');
  shown = [];
  for (const [zones, role] of areas) {
    for (const z of zones) {
      map.setFeatureState({ source: 'zones', id: z }, { contract: ROLE[role] });
      shown.push(z);
    }
  }
  map.getSource('contract-link').setData({ type: 'FeatureCollection', features: link
    ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: link } }] : [] });
}
