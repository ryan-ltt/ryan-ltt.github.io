// Rail plans on the map (SPEC §6.1, §12.3 stage 1): saved plans dashed in their line's colour, with hollow
// stations; the plan being drawn on top, by grade (surface solid, elevated with a dark edge, tunnel dashed),
// red where there is a problem, with its stations, names and interchange links.

import { CONNECTOR_OUTLINE, CONNECTOR_WIDTH } from './layers.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const width = (extra = 0) => ['interpolate', ['exponential', 1.4], ['zoom'], ...[[9, 1.6], [12, 3.4], [14, 6], [17, 11]]
  .flatMap(([z, w]) => [z, w + extra])];
const STATION_R = ['interpolate', ['linear'], ['zoom'], 9, 2.5, 13, 5, 17, 9];
const PLATFORM_STATES = ['ready', 'busy', 'todo', 'skip'];
const PLATFORM_STATE = ['in', ['get', 'state'], ['literal', PLATFORM_STATES]]; // (Change → Platforms: css .plat-sw)
export const PLAN_LAYER = 'rail-plans';
export const PLAN_STATIONS = 'rail-plan-stations';
export const DRAFT_TRACK = ['plan-draft-solid', 'plan-draft-tunnel'];
export const DRAFT_STATIONS = 'plan-draft-stations';
export const CHANGE_TRACK = ['change-solid', 'change-tunnel'];
export const CHANGE_STATIONS = 'change-stations';
const SOURCES = ['rail-plans', 'rail-plan-stations', 'plan-draft', 'plan-draft-bad', 'plan-draft-stations', 'plan-draft-links',
  'change-track', 'change-stations', 'works'];

const CASING_OPACITY = 0.8;
const PLAN_OPACITY = ['case', ['get', 'dim'], 0.3, 0.9];
export function addPlanLayers(map, before) {
  for (const id of SOURCES) map.addSource(id, { type: 'geojson', data: EMPTY });
  map.addLayer({
    id: 'rail-plans-casing', type: 'line', source: 'rail-plans',
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#fffaf2', 'line-width': width(2), 'line-opacity': CASING_OPACITY },
  }, before);
  map.addLayer({
    id: PLAN_LAYER, type: 'line', source: 'rail-plans',
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': width(), 'line-dasharray': [1.6, 1.1],
      'line-opacity': PLAN_OPACITY },
  }, before);
  // Projects (stage 2): built phases solid, closed stretches of a line dashed red, work in progress hatched.
  map.addImage('works-hatch', hatch());
  map.addLayer({
    id: 'works-closed', type: 'line', source: 'works', filter: ['==', ['get', 'state'], 'closed'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#d63a2f', 'line-width': width(-1), 'line-dasharray': [0.6, 1.2] },
  }, before);
  map.addLayer({
    id: 'works-built', type: 'line', source: 'works', filter: ['==', ['get', 'state'], 'built'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': width() },
  }, before);
  map.addLayer({
    id: 'works-edge', type: 'line', source: 'works', filter: ['==', ['get', 'state'], 'active'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#2f2a24', 'line-width': width(4) },
  }, before);
  map.addLayer({
    id: 'works-active', type: 'line', source: 'works', filter: ['==', ['get', 'state'], 'active'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-pattern': 'works-hatch', 'line-width': width(2.5) },
  }, before);
  // Joined interchanges' connectors, as the city's (layers.js station-connectors).
  map.addLayer({
    id: 'works-connectors-outline', type: 'line', source: 'works', minzoom: 9.5, filter: ['==', ['get', 'state'], 'connector'],
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#2f2a24', 'line-width': CONNECTOR_OUTLINE },
  }, before);
  map.addLayer({
    id: 'works-connectors', type: 'line', source: 'works', minzoom: 9.5, filter: ['==', ['get', 'state'], 'connector'],
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': CONNECTOR_WIDTH },
  }, before);
  // Stations of opened lines, extensions and infill stations (the city's own come from rail.json).
  map.addLayer({
    id: 'works-stations', type: 'circle', source: 'works', filter: ['==', ['get', 'state'], 'station'],
    paint: { 'circle-radius': STATION_R, 'circle-color': '#fffaf2', 'circle-stroke-color': '#2f2a24',
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 15, 2.5] },
  }, before);
  // …and their names, as the city's stations have theirs (layers.js station-labels).
  map.addLayer({
    id: 'works-names', type: 'symbol', source: 'works', minzoom: 11,
    filter: ['all', ['==', ['get', 'state'], 'station'], ['!', ['get', 'joined']], ['any', ['get', 'interchange'], ['>=', ['zoom'], 12.5]]],
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10.5, 15, 13],
      'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
      'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 11, 0.9, 16, 1.6], 'text-optional': true },
    paint: { 'text-color': '#3c352d', 'text-halo-color': '#fbf7f0', 'text-halo-width': 1.6 },
  }, before);
  map.addLayer({
    id: PLAN_STATIONS, type: 'circle', source: 'rail-plan-stations', minzoom: 10,
    paint: { 'circle-radius': STATION_R, 'circle-color': '#fffaf2', 'circle-stroke-color': ['get', 'colour'],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 2.5],
      'circle-opacity': ['case', ['get', 'dim'], 0.3, 1], 'circle-stroke-opacity': ['case', ['get', 'dim'], 0.3, 1] },
  }, before);

  // The draft, on top of everything.
  map.addLayer({
    id: 'plan-draft-casing', type: 'line', source: 'plan-draft',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#fffaf2', 'line-width': width(4) },
  });
  map.addLayer({
    id: 'plan-draft-elevated', type: 'line', source: 'plan-draft', filter: ['==', ['get', 'grade'], 'elevated'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#3a332b', 'line-width': width(3.5) },
  });
  map.addLayer({
    id: 'plan-draft-solid', type: 'line', source: 'plan-draft', filter: ['!=', ['get', 'grade'], 'tunnel'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': width() },
  });
  map.addLayer({
    id: 'plan-draft-tunnel', type: 'line', source: 'plan-draft', filter: ['==', ['get', 'grade'], 'tunnel'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': width(), 'line-dasharray': [0.9, 0.6], 'line-opacity': 0.85 },
  });
  map.addLayer({
    id: 'plan-draft-bad', type: 'line', source: 'plan-draft-bad',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#d63a2f', 'line-width': width(1.5), 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: 'plan-draft-links-outline', type: 'line', source: 'plan-draft-links',
    layout: { 'line-cap': 'round' },
    paint: { 'line-color': '#2f2a24', 'line-width': width(2.5) },
  });
  map.addLayer({
    id: 'plan-draft-links', type: 'line', source: 'plan-draft-links',
    layout: { 'line-cap': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': width(0.5) },
  });
  map.addLayer({
    id: DRAFT_STATIONS, type: 'circle', source: 'plan-draft-stations',
    paint: { 'circle-radius': STATION_R, 'circle-color': ['case', ['get', 'terminal'], '#e6ded2', '#fffaf2'],
      'circle-stroke-color': ['case', ['get', 'bad'], '#d63a2f', '#2f2a24'],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 15, 2.5] },
  });
  // A line being changed (stage 1c): its stretches by grade, the selected ones edged dark, closures dashed red.
  map.addLayer({
    id: 'change-sel', type: 'line', source: 'change-track', filter: ['get', 'sel'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#2f2a24', 'line-width': width(8) },
  });
  map.addLayer({
    id: 'change-casing', type: 'line', source: 'change-track',
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#fffaf2', 'line-width': width(4) },
  });
  map.addLayer({
    id: 'change-elevated', type: 'line', source: 'change-track', filter: ['==', ['get', 'grade'], 'elevated'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#3a332b', 'line-width': width(3.5) },
  });
  map.addLayer({
    id: 'change-solid', type: 'line', source: 'change-track', filter: ['!=', ['get', 'grade'], 'tunnel'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': width() },
  });
  map.addLayer({
    id: 'change-tunnel', type: 'line', source: 'change-track', filter: ['==', ['get', 'grade'], 'tunnel'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': width(), 'line-dasharray': [0.9, 0.6], 'line-opacity': 0.85 },
  });
  map.addLayer({
    id: 'change-closed', type: 'line', source: 'change-track', filter: ['get', 'closed'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#d63a2f', 'line-width': width(-0.5), 'line-dasharray': [0.5, 1.5], 'line-opacity': 0.95 },
  });
  map.addLayer({
    id: CHANGE_STATIONS, type: 'circle', source: 'change-stations',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], ...[[9, 2.5, 4], [13, 5, 8.5], [17, 9, 13]].flatMap(([z, r, big]) => [z, ['case', PLATFORM_STATE, big, r]])],
      'circle-color': ['match', ['get', 'state'], 'closed', '#e6ded2', 'shut', '#d8d0c4', 'new', ['get', 'colour'], 'ready', '#4c9a5d', 'busy', '#f3dfae', 'todo', '#f0a21e', '#fffaf2'],
      'circle-stroke-color': ['match', ['get', 'state'], 'closed', '#d63a2f', 'shut', '#9a8f80', 'reopen', '#2f6b3a', 'busy', '#b8770c', 'skip', '#9a8f80', '#2f2a24'],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 15, 2.5] },
  });
  map.addLayer({
    id: 'change-names', type: 'symbol', source: 'change-stations', minzoom: 10,
    layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11, 15, 13.5],
      'text-variable-anchor': ['left', 'right', 'top', 'bottom'], 'text-radial-offset': 1.1, 'text-optional': true },
    paint: { 'text-color': ['match', ['get', 'state'], 'closed', '#b5302a', 'shut', '#9a8f80', 'reopen', '#2f6b3a', '#3c352d'],
      'text-halo-color': '#fbf7f0', 'text-halo-width': 1.6 },
  });
  map.addLayer({
    id: 'plan-draft-names', type: 'symbol', source: 'plan-draft-stations', minzoom: 11,
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11, 15, 13.5],
      'text-variable-anchor': ['left', 'right', 'top', 'bottom'], 'text-radial-offset': 1.1, 'text-optional': true },
    paint: { 'text-color': ['case', ['get', 'bad'], '#b5302a', '#3c352d'], 'text-halo-color': '#fbf7f0', 'text-halo-width': 1.6 },
  });
}

const line = (coords, props) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } });
const point = (lonlat, props) => ({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: lonlat } });

// Consecutive track points sharing a value, as lines (each run keeps its last point joined to the next).
function runs(ll, key) {
  const out = [];
  let start = 0;
  for (let i = 1; i <= ll.length; i++) {
    if (i === ll.length || key(i) !== key(start)) {
      if (i - start >= 1) out.push({ value: key(start), coords: ll.slice(start, Math.min(i + 1, ll.length)) });
      start = i;
    }
  }
  return out.filter((r) => r.coords.length >= 2);
}

// Saved plans (their evaluations: {plan, ev}); `editing` is left out, `selected` keeps full colour.
export function setPlans(map, items, { editing = null, selected = null } = {}) {
  planned = [items, { editing, selected }];
  const shown = items.filter(({ plan, ev }) => plan.id !== editing && ev.ll.length >= 2);
  const dim = (p) => Boolean(selected) && p.id !== selected;
  map.getSource('rail-plans').setData({ type: 'FeatureCollection',
    features: shown.flatMap(({ plan, ev }) => inParts(plan.extend?.line ?? plan.id, ev.ll)
      .map(([c, up]) => line(c, { plan: plan.id, colour: plan.colour, dim: dim(plan), up }))) });
  map.getSource('rail-plan-stations').setData({ type: 'FeatureCollection',
    features: shown.flatMap(({ plan, ev }) => ev.stations.filter((s) => !s.terminal)
      .map((s) => point([s.lon, s.lat], { plan: plan.id, colour: plan.colour, name: s.name, dim: dim(plan) }))) });
}

export function setPlanDraft(map, plan, ev) {
  const has = plan && ev.ll.length >= 2;
  map.getSource('plan-draft').setData({ type: 'FeatureCollection',
    features: has ? runs(ev.ll, (i) => ev.grade[Math.min(i, ev.grade.length - 1)]).map((r) => line(r.coords, { grade: r.value, colour: plan.colour })) : [] });
  map.getSource('plan-draft-bad').setData({ type: 'FeatureCollection',
    features: has ? runs(ev.ll, (i) => ev.bad[Math.min(i, ev.bad.length - 1)] || '').filter((r) => r.value).map((r) => line(r.coords, {})) : [] });
  map.getSource('plan-draft-stations').setData({ type: 'FeatureCollection',
    features: plan ? ev.stations.map((s, k) => point([s.lon, s.lat], { k, name: s.name, terminal: Boolean(s.terminal), bad: Boolean(s.bad) })) : [] });
  map.getSource('plan-draft-links').setData({ type: 'FeatureCollection',
    features: plan ? ev.links.map((l) => line([l.from, l.to], {})) : [] });
}

// A line being changed: its stretches (from stretchesOf) with which parts are selected and which stretches closed, its stations (and
// those added or closed by the change); more: parts of its other pieces, only drawn. Null clears it.
export function setChangeView(map, view) {
  const t = map.getSource('change-track');
  const st = map.getSource('change-stations');
  map.getContainer().classList.toggle('platforms', !!view?.stations.some((x) => PLATFORM_STATES.includes(x.state))); // (fades the vehicles off them)
  if (!view) {
    t.setData(EMPTY);
    st.setData(EMPTY);
    return;
  }
  const { stretches, more = [], colour, sel, closed, stations } = view;
  t.setData({ type: 'FeatureCollection', features: [...stretches.units.map((p) =>
    line(p.coords, { u: p.u, k: p.k, grade: p.grade, colour, sel: sel.includes(p.u), closed: closed.includes(p.k) })),
    ...more.map((p) => line(p.coords, { grade: p.grade, colour, sel: false, closed: false }))] });
  st.setData({ type: 'FeatureCollection', features: stations.map((x) =>
    point([x.lon, x.lat], { id: x.id, state: x.state, colour,
      label: `${x.name}${{ closed: ' (closing)', shut: ' (closed)', reopen: ' (reopening)' }[x.state] ?? ''}` })) });
}

// Work in progress: amber and dark diagonal stripes, like site hoarding.
function hatch() {
  const n = 16;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const on = (x + y) % n < n / 2;
      data.set(on ? [240, 170, 40, 255] : [47, 42, 36, 255], (y * n + x) * 4);
    }
  }
  return { width: n, height: n, data };
}

// Projects on the map: [{state: 'active' | 'built' | 'closed', colour, coords}] and [{state: 'station', point, id,
// name, line}].
export const WORKS_STATIONS = 'works-stations';
let works = [];
let planned = null; // setPlans' last
const inParts = (line, coords) => (upOf && line ? upOf(line, coords) : [[coords, 0]]);
let upOf = null; // decks.js: splitUp's parts of a line's track
/** 3D on or off: up close, opened track up on its deck is drawn there (3D: decks.js, from further out; flat: lanes.js). */
export function setWorksUp(map, on, f = null) {
  for (const [layer, flat] of [['works-built', 1], ['rail-plans-casing', CASING_OPACITY], [PLAN_LAYER, PLAN_OPACITY]]) {
    map.setPaintProperty(layer, 'line-opacity', ['interpolate', ['linear'], ['zoom'], on ? 13.5 : 16, flat, on ? 14.5 : 17, ['case', ['>=', ['number', ['get', 'up'], 0], on ? 1 : 2], 0, flat]]);
  }
  if (f) { upOf = f; setWorks(map, works); if (planned) setPlans(map, ...planned); }
}
export function setWorks(map, items) {
  works = items;
  map.getSource('works')?.setData({ type: 'FeatureCollection', features: items.flatMap((x) => (x.point
    ? [point(x.point, { state: x.state, id: x.id, name: x.name ?? '', line: x.line, joined: !!x.joined, interchange: !!x.interchange })] // (joined: named by its interchange's other station)
    : x.coords.length < 2 ? [] : inParts(x.line, x.coords).map(([c, up]) => line(c, { state: x.state, colour: x.colour, up })))) });
}
