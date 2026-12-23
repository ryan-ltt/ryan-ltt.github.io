// Bike share stations on the map (M7 stage 5), shown by their overlay and while the bike share tool is open: sized by
// their docks, coloured by how busy they are.

const EMPTY = { type: 'FeatureCollection', features: [] };
export const DOCK_LAYER = 'bike-docks';
// Rides out and in a day for each dock, and the colour from there up; and where one rider in ten or more was turned away.
export const DOCK_BANDS = [[0, '#b7cbb9'], [2, '#7fb08a'], [5, '#3f8f5b'], [9, '#1d6b3f']];
export const DOCK_FULL = '#d9782b';
export const FULL_SHARE = 0.1;

const size = (small, big) => ['interpolate', ['linear'], ['get', 'docks'], 7, small, 47, big];

export function addDockLayers(map, before) {
  map.addSource('bike-docks', { type: 'geojson', data: EMPTY });
  map.addLayer({
    id: DOCK_LAYER, type: 'circle', source: 'bike-docks',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, size(1.6, 3), 13, size(3.5, 6.5), 16, size(7, 12)],
      'circle-color': ['case', ['get', 'gone'], '#8a8377', ['get', 'full'], DOCK_FULL, ['step', ['get', 'per'], ...DOCK_BANDS.flatMap(([v, c], i) => (i ? [v, c] : [c]))]],
      'circle-opacity': ['case', ['get', 'gone'], 0.35, 0.95],
      'circle-stroke-color': ['case', ['get', 'sel'], '#3c352d', ['get', 'fresh'], '#1f7ae0', '#fffaf3'],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, ['case', ['any', ['get', 'sel'], ['get', 'fresh']], 1.5, 0.3], 14, ['case', ['any', ['get', 'sel'], ['get', 'fresh']], 3, 1.2]],
    },
  }, before);
}

// stations: [{id, lon, lat, docks, rides, missed, gone (to be removed), fresh (new, or its docks changed), sel}]; null: none shown.
export function setDocks(map, stations) {
  map.getSource('bike-docks')?.setData(!stations ? EMPTY : { type: 'FeatureCollection', features: stations.map((s) => ({ type: 'Feature',
    properties: { id: s.id, docks: s.docks, per: s.rides / Math.max(1, s.docks), full: s.missed >= 10 && s.missed >= FULL_SHARE * (s.rides + s.missed),
      gone: !!s.gone, fresh: !!s.fresh, sel: !!s.sel },
    geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })) });
}
