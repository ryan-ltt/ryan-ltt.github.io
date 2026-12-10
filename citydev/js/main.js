// CityDev: the restyled Toronto map with the inherited rail network, a 2D/3D toggle and a zone density check.

import { loadBasemapStyle } from './map/basemap.js';
import { addBoundary, addBuildings3D, addRail, highlightLine, LINE_LAYERS, STATION_LAYERS } from './map/layers.js';
import { addZones, DENSITY_MODES, densityLabel, selectZone, setDensity, zoneAt } from './map/zones.js';
import { renderLineList, markSelected, showLine, showStation, showZone, hidePanel } from './ui/panels.js';

const TORONTO = { center: [-79.385, 43.708], zoom: 10.4 };
const GRID_BEARING = -17; // Toronto's street grid runs about 17° off north
const status = document.getElementById('status');
const panel = document.getElementById('info');
const lineList = document.getElementById('line-list');

async function loadJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

async function boot() {
  const [style, rail, boundary, zones] = await Promise.all([
    loadBasemapStyle(),
    loadJSON('data/toronto/rail.json'),
    loadJSON('data/toronto/boundary.geojson'),
    loadJSON('data/toronto/zones.json'),
  ]);

  const map = new maplibregl.Map({
    container: 'map',
    style,
    center: TORONTO.center,
    zoom: TORONTO.zoom,
    minZoom: 8.5,
    maxZoom: 18,
    maxPitch: 65,
    maxBounds: [[-80.4, 43.2], [-78.4, 44.25]],
    dragRotate: false,
    pitchWithRotate: false,
    attributionControl: { compact: true, customAttribution: 'Transit: OpenStreetMap, TTC / Metrolinx GTFS' },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'bottom-right');
  map.touchZoomRotate.disableRotation();
  window.citydev = { map, rail, zones }; // handy in the console

  await new Promise((resolve) => map.on('load', resolve));
  addBoundary(map, boundary);
  addZones(map, zones);
  addBuildings3D(map);
  addRail(map, rail);

  const linesById = Object.fromEntries(rail.lines.map((l) => [l.id, l]));
  const stationsById = Object.fromEntries(rail.stations.map((s) => [s.id, s]));
  const stationCount = {};
  for (const s of rail.stations) for (const l of s.lines) stationCount[l] = (stationCount[l] || 0) + 1;

  // ---------------- selection
  let selected = null;
  const clear = () => {
    selected = null;
    highlightLine(map, null);
    markSelected(lineList, null);
    selectZone(map, null);
    hidePanel(panel);
  };
  const selectLine = (id, fly = false) => {
    selected = id;
    const line = linesById[id];
    highlightLine(map, id);
    markSelected(lineList, id);
    showLine(panel, line, stationCount[id], clear);
    if (fly) {
      const b = new maplibregl.LngLatBounds();
      line.paths.forEach((p) => p.forEach((c) => b.extend(c)));
      const left = document.getElementById('dock').hidden ? 40 : 270;
      map.fitBounds(b, { padding: { top: 90, bottom: 60, left, right: 340 }, maxZoom: 14, duration: 900 });
    }
  };
  const selectStation = (id) => {
    const st = stationsById[id];
    selected = null;
    highlightLine(map, st.lines.length === 1 ? st.lines[0] : null);
    markSelected(lineList, null);
    showStation(panel, st, linesById, (lineId) => selectLine(lineId, true), clear);
  };

  // Zones are named after the nearest station within 1 km.
  const zoneName = (i) => {
    const kx = Math.cos((zones.lat[i] * Math.PI) / 180);
    let best = null;
    let bestD = 0.009; // ≈1 km in degrees of latitude
    for (const s of rail.stations) {
      const d = Math.hypot((s.lon - zones.lon[i]) * kx, s.lat - zones.lat[i]);
      if (d < bestD) { best = s; bestD = d; }
    }
    return best ? `Near ${best.name}` : `Zone ${i}`;
  };
  const selectZoneAt = (i) => {
    clear();
    selectZone(map, i);
    showZone(panel, zones, i, zoneName(i), clear);
  };

  renderLineList(lineList, rail, (id) => (selected === id ? clear() : selectLine(id, true)));

  // ---------------- Lines dock: hidden by default, toggled from the top bar or with L
  const dock = document.getElementById('dock');
  const btnLines = document.getElementById('btn-lines');
  const setDock = (open) => {
    dock.hidden = !open;
    btnLines.setAttribute('aria-expanded', String(open));
  };
  btnLines.onclick = () => setDock(dock.hidden);

  // ---------------- Density overlay: off, residents, jobs
  const btnDensity = document.getElementById('btn-density');
  let density = 0;
  const cycleDensity = () => {
    density = (density + 1) % DENSITY_MODES.length;
    const mode = DENSITY_MODES[density];
    setDensity(map, mode);
    if (!mode) clear();
    btnDensity.textContent = densityLabel(mode);
    btnDensity.setAttribute('aria-pressed', String(Boolean(mode)));
  };
  btnDensity.onclick = cycleDensity;

  // Lines are thin: hit-test a small box around the pointer.
  const hit = (point) => {
    const box = [[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]];
    const st = map.queryRenderedFeatures(box, { layers: STATION_LAYERS });
    if (st.length) return { station: st[0].properties.id };
    const ln = map.queryRenderedFeatures(box, { layers: [...LINE_LAYERS].reverse() });
    if (ln.length) return { line: ln[0].properties.line };
    return null;
  };
  map.on('click', (e) => {
    const h = hit(e.point);
    if (!h) {
      const zone = DENSITY_MODES[density] ? zoneAt(map, e.point) : null;
      return zone === null ? clear() : selectZoneAt(zone);
    }
    if (h.station) selectStation(h.station);
    else selectLine(h.line);
  });
  map.on('mousemove', (e) => {
    map.getCanvas().style.cursor = hit(e.point) || (DENSITY_MODES[density] && zoneAt(map, e.point) !== null) ? 'pointer' : '';
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') clear();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'v' || e.key === 'V') setView(!is3D);
    if (e.key === 'l' || e.key === 'L') setDock(dock.hidden);
    if (e.key === 'd' || e.key === 'D') cycleDensity();
  });

  // ---------------- 2D / 3D
  let is3D = false;
  const btn2d = document.getElementById('btn-2d');
  const btn3d = document.getElementById('btn-3d');
  function setView(three) {
    is3D = three;
    btn2d.classList.toggle('active', !three);
    btn3d.classList.toggle('active', three);
    map.setLayoutProperty('buildings-3d', 'visibility', three ? 'visible' : 'none');
    map.setLayoutProperty('building', 'visibility', three ? 'none' : 'visible');
    if (three) {
      map.dragRotate.enable();
      map.touchZoomRotate.enableRotation();
      map.easeTo({ pitch: 55, bearing: GRID_BEARING, zoom: Math.max(map.getZoom(), 14.2), duration: 1100 });
    } else {
      map.dragRotate.disable();
      map.touchZoomRotate.disableRotation();
      map.easeTo({ pitch: 0, bearing: 0, duration: 800 });
    }
  }
  btn2d.onclick = () => setView(false);
  btn3d.onclick = () => setView(true);

  const inCity = rail.stations.filter((s) => s.inCity).length;
  status.textContent = `${rail.lines.length} inherited lines · ${inCity} stations in the city · Day one, no buses yet`;
}

boot().catch((err) => {
  console.error(err);
  status.textContent = `Could not load the map: ${err.message}`;
});
