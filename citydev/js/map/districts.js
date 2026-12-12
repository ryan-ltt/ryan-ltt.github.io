// Districts built (SPEC §7.15, M6 stage 7): a finished arc's name on the map, over its skyline, in bold capitals.

const empty = { type: 'FeatureCollection', features: [] };

export function addDistricts(map) {
  map.addSource('districts', { type: 'geojson', data: empty });
  map.addLayer({ id: 'district-labels', type: 'symbol', source: 'districts', minzoom: 10,
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-transform': 'uppercase',
      'text-letter-spacing': 0.18, 'text-size': ['interpolate', ['linear'], ['zoom'], 10, 11, 13, 15, 16, 20],
      'text-allow-overlap': true, 'text-ignore-placement': true, 'symbol-sort-key': 0 },
    paint: { 'text-color': ['case', ['get', 'strong'], '#8a5a00', '#6b5530'], 'text-halo-color': '#fffaf0', 'text-halo-width': 2 } });
}

// list: [{landmark, lon, lat, grade}]
export function drawDistricts(map, list) {
  map.getSource('districts')?.setData({ type: 'FeatureCollection', features: list.filter((d) => d.lon !== undefined).map((d) => ({
    type: 'Feature', properties: { name: d.landmark, strong: d.grade === 'strong' }, geometry: { type: 'Point', coordinates: [d.lon, d.lat] } })) });
}
