// Zone density overlay (SPEC §5.2): the 500 m hexagons coloured by residents or jobs, with the buildings
// people live and work in drawn as dots when zoomed in. A click on a hex selects it.

const MODES = {
  residents: {
    label: 'People',
    stops: [0, '#fbf3e3', 500, '#f6d9a8', 2000, '#eeaa62', 5000, '#d9723a', 10000, '#a8402a'],
    dot: '#8a3320',
  },
  present: {
    label: 'Here now',
    stops: [0, '#f4f0fa', 500, '#ddd3ef', 2000, '#b3a2db', 6000, '#8169bd', 20000, '#4d3a8c'],
    dot: null,
  },
  value: {
    label: 'Land value',
    stops: [0, '#f5f1e8', 50e6, '#e9dcc0', 200e6, '#cdb27a', 600e6, '#a07b3c', 2000e6, '#5e4420'],
    dot: null,
    state: 'value',
  },
  valueChange: {
    label: 'Value change',
    stops: [-0.2, '#b5523b', -0.05, '#f0d2c4', 0, '#f6f2ea', 0.05, '#cfe6c9', 0.3, '#2f7a45'],
    dot: null,
    state: 'change',
  },
  parkPrice: {
    label: 'Parking price',
    stops: [0, '#f7eef1', 3, '#ecccd8', 8, '#d592ae', 16, '#ab4e79', 30, '#6a1c47'],
    dot: null,
    state: 'parkPrice',
  },
  stranded: {
    label: 'Stranded',
    stops: [0, '#f6f2ee', 50, '#f0cfc8', 200, '#df8f82', 500, '#bf4f45', 1200, '#7d1f22'],
    dot: null,
    state: 'stranded',
  },
  growth: { // residents and jobs gained since the start (property `growth`), with new buildings gold (stage 9)
    label: 'Growth',
    stops: [0, '#f4f1ea', 200, '#f6e3a6', 1000, '#ebc25a', 3000, '#cf912b', 8000, '#8a5a14'],
    dot: null,
  },
  jobs: {
    label: 'Jobs',
    stops: [0, '#eef4f1', 300, '#c6e2d6', 2000, '#7fbfaa', 10000, '#3c8f86', 40000, '#1f5866'],
    dot: '#174450',
  },
};
export const DENSITY_MODES = [null, 'residents', 'jobs', 'present', 'value', 'valueChange', 'parkPrice', 'stranded', 'growth'];
// For the overlay list and the legend: {label, title, colours (low to high), max (the top stop)}.
const TITLES = { residents: 'Residents per zone', jobs: 'Jobs per zone', present: 'People here now, per zone',
  value: 'Land value per zone', valueChange: 'Land value since you took over',
  parkPrice: 'Parking for a work day, with your levy',
  stranded: 'Stranded trips (a lift, for want of any other way), a weekday',
  growth: 'Residents and jobs gained since you took over; new buildings in gold' };
const ENDS = { value: ['$0', '$2B+'], parkPrice: ['Free', '$30+'], valueChange: ['−20%', '+30%'], growth: ['0', '+8,000'] };
export const densityInfo = (mode) => ({
  label: MODES[mode].label,
  title: TITLES[mode],
  colours: MODES[mode].stops.filter((_, i) => i % 2),
  max: MODES[mode].stops.at(-2),
  ends: ENDS[mode] ?? ['0', `${MODES[mode].stops.at(-2).toLocaleString('en-CA')}+`],
});
const DOTS_FROM_ZOOM = 13.5;

function hexGeoJSON(zones) {
  const { acrossM, kx, ky } = zones.hex;
  const R = acrossM / Math.sqrt(3); // centre to corner
  const corners = [0, 1, 2, 3, 4, 5, 0].map((i) => {
    const a = ((60 * i + 30) * Math.PI) / 180; // pointy-top
    return [(R * Math.cos(a)) / kx, (R * Math.sin(a)) / ky];
  });
  return {
    type: 'FeatureCollection',
    features: zones.lon.map((lon, i) => ({
      type: 'Feature',
      id: i,
      properties: { zone: i, residents: zones.residents[i], jobs: zones.jobsTotal[i],
        growth: zones.start ? Math.max(0, Math.round(zones.residents[i] + zones.jobsTotal[i] - zones.start[i])) : 0 },
      geometry: { type: 'Polygon', coordinates: [corners.map(([dx, dy]) => [lon + dx, zones.lat[i] + dy])] },
    })),
  };
}

// buildings.json is columnar with running deltas (see the pipeline); unpack it into point features.
function buildingGeoJSON(b) {
  const jobs = new Map();
  let w = 0;
  b.work.forEach((d, k) => { w += d; jobs.set(w, b.jobs[k]); });
  const features = new Array(b.lon.length);
  let lon = 0;
  let lat = 0;
  for (let i = 0; i < b.lon.length; i++) {
    lon += b.lon[i];
    lat += b.lat[i];
    features[i] = {
      type: 'Feature',
      properties: { residents: b.residents[i], jobs: jobs.get(i) || 0 },
      geometry: { type: 'Point', coordinates: [lon / 1e5, lat / 1e5] },
    };
  }
  return { type: 'FeatureCollection', features };
}

export function addZones(map, zones) {
  map.addSource('zones', { type: 'geojson', data: hexGeoJSON(zones) });
  map.addLayer({
    id: 'zones-fill',
    type: 'fill',
    source: 'zones',
    layout: { visibility: 'none' },
    paint: {
      'fill-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.75, 13, 0.55, 15.5, 0.25],
      'fill-outline-color': 'rgba(255,255,255,0.35)',
    },
  }, 'outside-mask');
  map.addLayer({
    id: 'zones-selected',
    type: 'line',
    source: 'zones',
    filter: ['==', ['id'], -1],
    paint: { 'line-color': '#3b2f22', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 3] },
  }, 'outside-mask');
}

let buildingsLoading = null;
function loadBuildings(map) {
  buildingsLoading ??= fetch('data/toronto/buildings.json')
    .then((r) => r.json())
    .then((b) => {
      map.addSource('buildings-occupied', { type: 'geojson', data: buildingGeoJSON(b) });
      map.addLayer({
        id: 'zones-buildings',
        type: 'circle',
        source: 'buildings-occupied',
        minzoom: DOTS_FROM_ZOOM,
        layout: { visibility: 'none' },
        paint: { 'circle-opacity': ['interpolate', ['linear'], ['zoom'], DOTS_FROM_ZOOM, 0, DOTS_FROM_ZOOM + 0.5, 0.75] },
      }, 'outside-mask');
    });
  return buildingsLoading;
}

export async function setDensity(map, mode) {
  map.setLayoutProperty('zones-fill', 'visibility', mode ? 'visible' : 'none');
  map.setLayoutProperty('zones-selected', 'visibility', mode ? 'visible' : 'none');
  if (mode) {
    const state = mode === 'present' ? 'present' : MODES[mode].state;
    const value = state ? ['coalesce', ['feature-state', state], 0] : ['get', mode];
    map.setPaintProperty('zones-fill', 'fill-color', ['interpolate', ['linear'], value, ...MODES[mode].stops]);
    await loadBuildings(map);
  }
  if (!map.getLayer('zones-buildings')) return;
  map.setLayoutProperty('zones-buildings', 'visibility', MODES[mode]?.dot ? 'visible' : 'none');
  if (MODES[mode]?.dot) {
    // Dot area grows with the count; zooming in scales them up.
    const size = ['sqrt', ['get', mode]];
    map.setFilter('zones-buildings', ['>', ['get', mode], 0]);
    map.setPaintProperty('zones-buildings', 'circle-color', MODES[mode].dot);
    map.setPaintProperty('zones-buildings', 'circle-radius', ['interpolate', ['linear'], ['zoom'],
      DOTS_FROM_ZOOM, ['min', 9, ['+', 0.8, ['*', 0.12, size]]],
      17, ['min', 30, ['+', 2.5, ['*', 0.45, size]]]]);
  }
}

export function selectZone(map, index) {
  map.setFilter('zones-selected', ['==', ['id'], index ?? -1]);
}

export function zoneAt(map, point) {
  const hit = map.queryRenderedFeatures(point, { layers: ['zones-fill'] });
  return hit.length ? hit[0].properties.zone : null;
}

// Residents and jobs changed (developments): redraw the zones' figures.
export function refreshZones(map, zones) {
  map.getSource('zones')?.setData(hexGeoJSON(zones));
}

// Land value and its change in each zone (landvalue.js).
export function setLandValue(map, lv) {
  if (!lv.v) return;
  for (let i = 0; i < lv.nz; i++) map.setFeatureState({ source: 'zones', id: i }, { value: lv.v[i], change: lv.change(i) });
}

// What a work day's parking costs in each zone, dollars (main.js parkPrice).
export function setParkingPrice(map, prices) {
  prices.forEach((p, i) => map.setFeatureState({ source: 'zones', id: i }, { parkPrice: p }));
}

// Stranded trips by the zone of who took them (contracts.js, each weekday).
export function setStranded(map, counts) {
  if (counts) for (let i = 0; i < counts.length; i++) map.setFeatureState({ source: 'zones', id: i }, { stranded: counts[i] });
}

// People in each zone right now (from the simulation, hourly).
export function setPresence(map, counts) {
  for (let i = 0; i < counts.length; i++) map.setFeatureState({ source: 'zones', id: i }, { present: counts[i] });
}
