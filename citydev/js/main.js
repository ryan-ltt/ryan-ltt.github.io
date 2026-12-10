// CityDev: the Toronto map with the inherited rail network, the zones, and the people simulation (in a worker).

import { loadBasemapStyle } from './map/basemap.js';
import { addBoundary, addBuildings3D, addRail, highlightLine, LINE_LAYERS, STATION_LAYERS } from './map/layers.js';
import { addZones, DENSITY_MODES, densityLabel, selectZone, setDensity, setPresence, zoneAt } from './map/zones.js';
import { Movers } from './map/movers.js';
import { Traffic, TRAFFIC_BANDS } from './map/traffic.js';
import { formatClock, MAX_SPEED } from './sim/calendar.js';
import { renderLineList, markSelected, showLine, showStation, showZone, hidePanel, updateLineLive } from './ui/panels.js';

const PAUSE_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2.5" y="2" width="2.6" height="8" rx="0.8"/><rect x="6.9" y="2" width="2.6" height="8" rx="0.8"/></svg>';
const PLAY_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 2.2v7.6a.6.6 0 0 0 .9.5l6-3.8a.6.6 0 0 0 0-1L4.4 1.7a.6.6 0 0 0-.9.5z"/></svg>';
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
  let lastStats = null;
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
    if (lastStats) updateLineLive(panel, lastStats.lines[id]);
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
    return best ? `Zone ${i} · near ${best.name}` : `Zone ${i}`;
  };
  const cityTotals = Object.fromEntries(Object.entries(zones.attract).filter(([k]) => k !== 'note')
    .map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) || 1]));
  const selectZoneAt = (i) => {
    clear();
    selectZone(map, i);
    showZone(panel, zones, i, zoneName(i), cityTotals, clear);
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

  // ---------------- Traffic overlay: roads coloured by the slowdown the simulation expects this period
  const btnTraffic = document.getElementById('btn-traffic');
  const legend = document.getElementById('traffic-legend');
  document.getElementById('traffic-scale').innerHTML = TRAFFIC_BANDS.map(([, c]) => `<i style="background:${c}"></i>`).join('');
  let traffic = null;
  let trafficOn = false;
  const toggleTraffic = () => {
    if (!traffic) return;
    trafficOn = !trafficOn;
    btnTraffic.setAttribute('aria-pressed', String(trafficOn));
    legend.hidden = !trafficOn;
    traffic.show(trafficOn);
  };
  btnTraffic.onclick = toggleTraffic;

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
    if (e.key === 't' || e.key === 'T') toggleTraffic();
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

  // ---------------- simulation: the worker runs the clock and the people; this draws them
  const clock = document.getElementById('clock');
  const speedInput = document.getElementById('speed');
  const speedLabel = document.getElementById('speed-label');
  const btnPause = document.getElementById('btn-pause');
  status.textContent = 'Settling 2.8 million people into their homes…';
  const sim = new Worker(new URL('./sim/worker.js', import.meta.url), { type: 'module' });
  window.citydev.sim = sim; // console: citydev.sim.postMessage({ type: 'speed', value: 2000 }) to test ahead
  let simInfo = null;
  let movers = null;
  let paused = false;
  const setSpeed = () => {
    const speed = Math.round(MAX_SPEED ** (speedInput.value / 100));
    speedLabel.textContent = `${speed}×`;
    sim.postMessage({ type: 'speed', value: speed });
    movers?.setSpeed(speed);
  };
  const setPaused = (p) => {
    paused = p;
    btnPause.setAttribute('aria-pressed', String(p));
    btnPause.innerHTML = p ? PLAY_ICON : PAUSE_ICON;
    btnPause.setAttribute('aria-label', p ? 'Resume' : 'Pause');
    sim.postMessage({ type: 'pause', value: p });
  };
  speedInput.oninput = setSpeed;
  btnPause.onclick = () => setPaused(!paused);
  document.addEventListener('keydown', (e) => {
    if (e.key === ' ' && e.target === document.body) { e.preventDefault(); setPaused(!paused); }
  });
  sim.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') {
      simInfo = m;
      movers = new Movers(map, m, 'station-connectors-outline');
      window.citydev.movers = movers;
      traffic = new Traffic(map, m.trafficEdges, 'rail-regional');
      window.citydev.traffic = traffic;
      setSpeed();
    } else if (m.type === 'frame' && simInfo) {
      clock.textContent = formatClock(m.minute);
      movers.update(m);
      const n = (x) => Math.round(x).toLocaleString('en-CA');
      status.textContent = `${n(m.travelling)} people on the move · ${n(m.onTransit)} on transit · ${m.trains.n} trains running`;
    } else if (m.type === 'stats') {
      lastStats = m;
      if (selected) updateLineLive(panel, m.lines[selected]);
    } else if (m.type === 'network') {
      movers?.setNetwork(m);
    } else if (m.type === 'traffic') {
      traffic?.update(m.ratios);
      const kind = { weekday: 'weekday', saturday: 'Saturday', sunday: 'Sunday' }[m.kind] ?? m.kind;
      document.getElementById('traffic-period').textContent = `· ${m.period}, ${kind}`;
    } else if (m.type === 'presence') {
      zones.presentNow = m.counts;
      setPresence(map, m.counts);
    } else if (m.type === 'error') {
      status.textContent = `The simulation failed to start: ${m.message}`;
    }
  };
}

boot().catch((err) => {
  console.error(err);
  status.textContent = `Could not load the map: ${err.message}`;
});
