// Fetches OpenFreeMap's Positron style and restyles it in the warm-paper look (SPEC §9.3)
// before the map is created, so the default style never paints.

const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';

export const PALETTE = {
  paper: '#fbf7f0',
  residential: '#f7f2e8',
  park: '#dfe8d0',
  wood: '#e4ebd8',
  water: '#c4e0de',
  waterLabel: '#6f9c99',
  road: '#ebe2d4',
  roadMinor: '#f1eadf',
  building: '#f0e9dc',
  buildingEdge: '#e5dccc',
  airport: '#f3ede2',
  runway: '#e9e1d3',
  label: '#8b8174',
  labelStrong: '#5f564b',
};

// A building whose panel is open (main.js selectBuilding).
export const PICKED = '#e3a92b';

// Layers that make the map noisy: casings, the basemap's own railways, shields, minor names.
const HIDE = [
  /_casing$/,
  /^railway/,
  /shield/,
  /^highway-name-(path|minor)$/,
  /^highway_(major|motorway)_subtle$/,
  /^highway_path$/,
  /^road_pier$/,
  /^road_area_pier$/,
  /^aeroway-taxiway$/,
  /^boundary_3$/,
  /^boundary_disputed$/,
  /^landcover_(ice_shelf|glacier)$/,
  /^label_state$/,
  /^waterway_line_label$/,
];

const widths = {
  motorway: ['interpolate', ['exponential', 1.5], ['zoom'], 7, 0.6, 10, 1.6, 13, 3.5, 16, 10, 19, 26],
  major: ['interpolate', ['exponential', 1.5], ['zoom'], 9, 0.4, 12, 1.2, 14, 3, 16, 7, 19, 20],
  minor: ['interpolate', ['exponential', 1.5], ['zoom'], 12, 0.3, 14, 1.2, 16, 4, 19, 12],
};

function restyleLayer(layer) {
  const p = (layer.paint = layer.paint || {});
  const id = layer.id;

  if (id === 'background') p['background-color'] = PALETTE.paper;
  else if (id === 'park') p['fill-color'] = PALETTE.park;
  else if (id === 'landcover_wood') { p['fill-color'] = PALETTE.wood; }
  else if (id === 'landuse_residential') { p['fill-color'] = PALETTE.residential; p['fill-opacity'] = 1; }
  else if (id === 'water') p['fill-color'] = PALETTE.water;
  else if (id === 'waterway') p['line-color'] = PALETTE.water;
  else if (id === 'building') {
    p['fill-color'] = ['case', ['boolean', ['feature-state', 'pick'], false], PICKED, PALETTE.building];
    p['fill-outline-color'] = PALETTE.buildingEdge;
    p['fill-opacity'] = ['interpolate', ['linear'], ['zoom'], 13, 0, 14.5, 1];
  }
  else if (id === 'aeroway-area') p['fill-color'] = PALETTE.airport;
  else if (id.startsWith('aeroway-runway')) p['line-color'] = PALETTE.runway;
  // Roads: three weights, one muted colour, no casings.
  else if (/motorway_(inner|bridge_inner)$/.test(id)) { p['line-color'] = PALETTE.road; p['line-width'] = widths.motorway; p['line-opacity'] = 1; }
  else if (id === 'highway_major_inner') { p['line-color'] = PALETTE.road; p['line-width'] = widths.major; }
  else if (id === 'highway_minor') { p['line-color'] = PALETTE.roadMinor; p['line-width'] = widths.minor; p['line-opacity'] = 1; }
  else if (id === 'boundary_2') p['line-color'] = '#d6cbb8';
  // Labels: faint, warm.
  else if (layer.type === 'symbol') {
    const water = id.startsWith('water_name');
    p['text-color'] = water ? PALETTE.waterLabel : (id === 'label_city' ? PALETTE.labelStrong : PALETTE.label);
    p['text-halo-color'] = PALETTE.paper;
    p['text-halo-width'] = 1.4;
    p['text-halo-blur'] = 0.4;
    if (id === 'label_other') {
      // Neighbourhood names: small and faint, only once zoomed in a little.
      layer.minzoom = Math.max(layer.minzoom || 0, 11);
      p['text-color'] = '#a99f91';
    }
    if (id === 'highway-name-major') {
      layer.minzoom = Math.max(layer.minzoom || 0, 14);
      p['text-color'] = '#a69c8e';
    }
  }
}

export async function loadBasemapStyle() {
  const res = await fetch(STYLE_URL);
  if (!res.ok) throw new Error(`basemap style: ${res.status}`);
  const style = await res.json();
  style.layers = style.layers.filter((l) => !HIDE.some((re) => re.test(l.id)));
  // The shaded-relief raster only shows at world zooms; drop it.
  style.layers = style.layers.filter((l) => l.source !== 'ne2_shaded');
  delete style.sources.ne2_shaded;
  style.layers.forEach(restyleLayer);
  // Driveways and other service roads (the simulation has none) in a layer of their own under the streets, so land that is
  // demolished or built on can cover them (landLayer).
  const minor = style.layers.find((l) => l.id === 'highway_minor');
  if (minor) {
    const drives = structuredClone(minor);
    const kinds = ['match', ['get', 'class'], ['service', 'track'], true, false];
    Object.assign(drives, { id: 'highway_service', filter: ['all', minor.filter, kinds] });
    minor.filter = ['all', minor.filter, ['!', kinds]];
    style.layers.splice(style.layers.findIndex((l) => l['source-layer'] === 'transportation'), 0, drives);
  }
  // Toronto's buildings are our own (City of Toronto 3D Massing, pipeline/massing.py), drawn where the basemap
  // drew its own; none past the city's edge, where the map is greyed anyway.
  style.sources.city = { type: 'vector', tiles: [`${new URL('data/toronto/buildings/', location.href).href}{z}/{x}/{y}.pbf`],
    minzoom: 12, maxzoom: 14, bounds: [-79.66, 43.57, -79.10, 43.87] };
  const b = style.layers.find((l) => l.id === 'building');
  // (MapLibre tests a layer's minzoom against each tile's own zoom, and these 512-pixel tiles are one less than the
  // map's: at 13 a tilted view's far tiles are zoom 12, and they'd draw nothing. Below map zoom 13 none are asked for.)
  if (b) { b.source = 'city'; b['source-layer'] = 'buildings'; delete b.filter; b.minzoom = 12; }
  return style;
}

/** Adds a layer of land: over the driveways, under the streets. */
export function landLayer(map, layer) {
  map.addLayer(layer, map.getStyle().layers.find((l) => l['source-layer'] === 'transportation' && l.id !== 'highway_service')?.id);
}

/** The first label layer, so our own layers can sit under the basemap labels. */
export function firstSymbolLayer(map) {
  return map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
}
