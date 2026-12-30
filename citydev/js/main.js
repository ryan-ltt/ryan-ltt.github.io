// CityDev: the Toronto map with the inherited rail network, the zones, and the people simulation (in a worker).

import { loadBasemapStyle, firstSymbolLayer } from './map/basemap.js';
import { setTheme, themed, themeMap, themeStyle } from './map/theme.js';
import { addBoundary, addBuildings3D, addRail, addSkips, setSkips, highlightLine, LINE_LAYERS, railGeoJSON, STATION_LAYERS } from './map/layers.js';
import { addZones, DENSITY_MODES, densityInfo, refreshZones, selectZone, setDensity, setLandValue, setParkingPrice, setPresence, setStranded, zoneAt } from './map/zones.js';
import { openStore, store } from './game/store.js';
import { DEV, Developments, stageText, USES } from './game/developments.js';
import { LAND, LandValue } from './game/landvalue.js';
import { Movers } from './map/movers.js';
import { Traffic, TRAFFIC_BANDS } from './map/traffic.js';
import { DAY_MIN, formatClock, MAX_SPEED, START_MINUTE } from './sim/calendar.js';
import { chip, showLine, showStation, showStop, showZone, hidePanel, updateLineLive,
  updateStopLive, esc, lotUseText, showArea, showBuilding, showDesign, showParkRide, showDevelopment, showNewStation, showVehicle, updateVehicle, whereLeftHtml } from './ui/panels.js';
import { addDevelopments, DEV_LAYERS, drawDevelopments, blockAround, facesAt, fitStreet, frameOf, fromMap, toMap, limitsOf, LOT_M, setDrawing, pickDev, setCraneMotion, setDesignHandles, setGhostLot, setGoneStreets, hiddenBuildings, setDemolished, setDevGrowth, setDevLook, setDevView, setHiddenDevs, setOfferPreview, showParking, landNear, lotRing, lotWet, onWater, railNear, setRailTrack, setWater, setPlayerStreets } from './map/developments.js';
import { Parking, spacesLost } from './game/parking.js';
import { dayMoney, ledgerStats, StatsLog, tripStats } from './game/stats.js';
import { renderStats, wireCharts } from './ui/stats.js';
import { baseOf, design, EDIT, FORMS, formsFor, fillLot, fillPart, limitsNear, onBlock, outline, plates, setOutline, sizeTo, starter } from './game/designs.js';
import { areaOf, between, boundsOf, ccw, clipTo, innermost, inset, inside, lotArea, lotOf, lotPoly, simple, snapInto, tidy, turned, within } from './game/shapes.js';
import { addBusLayers, BUS_LAYERS, BUS_STOP_LAYER, setBusRoutes } from './map/busmap.js';
import { ELECTRIC, fleetNeeds, lanesFor, lineDef, needsRouting, Network, routeName, routeStats, shortage, VEHICLES } from './game/network.js';
import { ECONOMY, Finance, money } from './game/finance.js';
import { renderFleet, renderOverview } from './ui/finance.js';
import { StopTable } from './ui/stoptable.js';
import { FILTERS as LINE_FILTERS, LineTable } from './ui/linetable.js';
import { FaresPanel } from './ui/fares.js';
import { busChip, RouteEditor, showBusRoute } from './ui/routetool.js';
import { setUpLegend } from './ui/legend.js';
import { CallLabels } from './map/calllabels.js';
import { Arcs, loadArcs, loadTemplates } from './game/arcs.js';
import { addDistricts, drawDistricts } from './map/districts.js';
import { Contracts } from './game/contracts.js';
import { renderArcs } from './ui/arcs.js';
import { renderContracts, showContract } from './ui/contracts.js';
import { renderGuide } from './ui/guide.js';
import { ISSUERS, STANDING } from './game/contractdata.js';
import { Toasts } from './ui/toasts.js';
import { addContractLayers, showContractAreas } from './map/contractmap.js';
import { addPlanLayers, PLAN_LAYER, PLAN_STATIONS, setPlans } from './map/railplans.js';
import { evaluatePlan, GRADE_LABEL, GRADES, lineEnds, planContext, planEnds, planName, RailPlans, reversePlan } from './game/railplan.js';
import { nameField, planChip, RailEditor, showPlan, years } from './ui/railtool.js';
import { showStreet, StreetEditor, streetChip, streetName } from './ui/streettool.js';
import { baseReady, bikeParksForSim, clearableKm, evaluateStreetPlan, NOT_STREETS, isCleared, REMOVED_LAND, linkReached, piecesLeft, REMOVE, removedLines, waysLine, loadBaseStreets, setBikeParkStations, setGoneHomes, setInWay, setLotPlaces, setRemoved, setTracks, setTransitWays, setWatchedStreets, whenPlaces, streetPhases, streetSegments, streetSites, streetsForSim } from './game/streets.js';
import { addRemovedLayers, addStreetLayers, setRemovedStreets, setStreets, STREET_LAYER } from './map/streets.js';
import { BikeShare } from './game/bikeshare.js';
import { addDockLayers, DOCK_BANDS, DOCK_FULL, DOCK_LAYER } from './map/bikeshare.js';
import { BikeTool } from './ui/biketool.js';
import { entering, PRICING, Pricing } from './game/pricing.js';
import { ParkingSupply } from './game/parkingsupply.js';
import { addAreaLayers, AREA_LAYER } from './map/areas.js';
import { DemolishTool } from './ui/demolishtool.js';
import { buildingPrice, Demolitions, demolishStanding, greenLost } from './game/demolish.js';
import { addDemolishLayers, buildingsAt, drawDemolished } from './map/demolish.js';
import { AreaTool, priceText } from './ui/areatool.js';
import { ParkTool, PARKTOOL } from './ui/parktool.js';
import { CHARGE_HOURS, inRing } from './sim/roads.js';
import { KNOBS as TRIP_KNOBS, parkingPressure } from './sim/travel.js';
import { addLaneLayers, curbs, drawLanes, setOwnLanes, setStreetChanges } from './map/lanes.js';
import { addDeckLayers, setDecks, setDecks3D } from './map/decks.js';
import { addPathLayers } from './map/paths.js';
import { changeTitle, evaluateChange, freshChange, moveSelection, partOf, stationGrade, stretchesOf, tunnels } from './game/railchange.js';
import { ChangeEditor, platformView, showChange } from './ui/changetool.js';
import { setChangeView, setWorks, WORKS_STATIONS } from './map/railplans.js';
import { changePhases, changeSites, linePhases, lineSites, schedule, weeklyStanding, workDay, WORKS } from './game/projects.js';
import { constructionSection, progressOf, projectItem } from './ui/projects.js';
import { ARCS, DEVS, DISPLACE, RAIL } from './game/contractdata.js';
import { buildOnCleared, infillWeek } from './game/infill.js';
import { addNeed, asBuiltTrack, atM, canSkip, expressRun, expressSpan, expressTph, ownTracks, turnStops, joinRanges, quietStops, cityLine, cumOf, goTph, headwaysOf, NEW_LINE_HEADWAYS, DEFAULT_MODEL, MODELS, newLine, pathTo, railDefs, shortPlatforms, withExts, withModel, withInfill, RailService, tphOf, trackLimit, TRAINS,
  SURFACE_LIMIT, UP_PLATFORM, openAdded, trainScale, trainsNeeded, KINDS, sliceM } from './game/railservice.js';
import { MODE, SERVICE_PERIODS } from './sim/transit.js';
import { K as PER_AGENT } from './sim/population.js';
import { timetableSection, trainsHtml } from './ui/railservice.js';
import { Team } from './game/team.js';
import { agencyHtml } from './ui/team.js';

const PAUSE_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2.5" y="2" width="2.6" height="8" rx="0.8"/><rect x="6.9" y="2" width="2.6" height="8" rx="0.8"/></svg>';
const PLAY_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 2.2v7.6a.6.6 0 0 0 .9.5l6-3.8a.6.6 0 0 0 0-1L4.4 1.7a.6.6 0 0 0-.9.5z"/></svg>';
const TORONTO = { center: [-79.385, 43.708], zoom: 10.4 };
const GRID_BEARING = -17; // Toronto's street grid runs about 17° off north
const status = document.getElementById('status');
const panel = document.getElementById('info');
// Clear of the dock when fitting the map.
const fitLeft = () => { const d = document.getElementById('dock'); return d.hidden ? 100 : d.offsetLeft + d.offsetWidth + 30; };
const gradient = (colours) => `linear-gradient(to right, ${colours.join(', ')})`;

async function loadJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

// Saved copies (player's ask, 2026-12-19, after a test save was found reset to a new game): the save as the game
// last started cleanly ('start') and as it was when a hard reset erased it ('reset'), in their own IndexedDB
// database, which a hard reset leaves alone. {at: when copied, minute: its game clock, keys: {key: value}}. A game
// less than a day old isn't copied, so a new game never replaces a played one.
const backupDo = (mode, fn) => new Promise((res) => {
  try {
    const r = indexedDB.open('citydev-backup', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onerror = () => res(null);
    r.onsuccess = () => {
      const t = r.result.transaction('kv', mode);
      const q = fn(t.objectStore('kv'));
      t.oncomplete = () => res(q.result ?? null);
      t.onerror = t.onabort = () => res(null);
    };
  } catch { res(null); }
});
const getBackup = (slot) => backupDo('readonly', (s) => s.get(slot));
const putBackup = (slot) => {
  const keys = Object.fromEntries(store.keys().map((k) => [k, store.getItem(k)]));
  const minute = Number(keys['citydev.clock.v1']) || 0;
  if (minute < DAY_MIN) return Promise.resolve(null);
  return backupDo('readwrite', (s) => s.put({ at: Date.now(), minute, keys }, slot));
};

await openStore();
// Hard reset and restore (Settings): asked for before the reload, done here before anything reads the save, so
// nothing the old page saved on its way out survives. The settings and the map key's state stay.
if (sessionStorage.getItem('citydev.reset')) {
  sessionStorage.removeItem('citydev.reset');
  for (const k of store.keys()) store.removeItem(k);
  indexedDB.deleteDatabase('citydev'); // the day so far (below, saveDay)
}
const restoreSlot = sessionStorage.getItem('citydev.restore');
if (restoreSlot) {
  sessionStorage.removeItem('citydev.restore');
  const b = await getBackup(restoreSlot);
  if (b) {
    for (const k of store.keys()) store.removeItem(k);
    for (const [k, v] of Object.entries(b.keys)) store.setItem(k, v);
    indexedDB.deleteDatabase('citydev');
  }
}

async function boot() {
  const [style, rail, boundary, zones, track] = await Promise.all([
    loadBasemapStyle().then(themeStyle),
    loadJSON('data/toronto/rail.json'),
    loadJSON('data/toronto/boundary.geojson'),
    loadJSON('data/toronto/zones.json'),
    loadJSON('data/toronto/track.json?v=3'), // the track under the subway and LRT lines (SPEC §12.3 stage 1b)
  ]);
  // City stations you renamed (`was`: the city's name), before anything reads them.
  const railService = new RailService();
  for (const s of rail.stations) if (railService.names[s.id]) { s.was = s.name; s.name = railService.names[s.id]; }
  const cityRing = boundary.geometry.coordinates[0][0];
  const inCity = (lon, lat) => {
    let inside = false;
    for (let i = 0, j = cityRing.length - 1; i < cityRing.length; j = i++) {
      const [x1, y1] = cityRing[i];
      const [x2, y2] = cityRing[j];
      if ((y1 > lat) !== (y2 > lat) && lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) inside = !inside;
    }
    return inside;
  };
  // GO lines and UP Express (feedback after M6): a surface stretch between each two of their stations in the city, so
  // Build → Change can add infill stations to them like any line's; and one from the last of them to the city limits
  // (player's report, 2026-12-23: no Finch station on GO Barrie), its far end the line's stop outside.
  const cityStation = new Set(rail.stations.filter((s) => s.inCity !== false).map((s) => s.id));
  for (const l of rail.lines.filter((x) => x.mode === 'regional')) {
    const { stops: sts, path } = l.services[0];
    const cum = cumOf(path);
    const limit = (m, dir, end) => { // the metre where the line leaves the city, going from a station
      let x = m;
      while ((end - x) * dir > 0 && inCity(...atM(path, cum, x + 20 * dir))) x += 20 * dir;
      return x;
    };
    track.lines[l.id] = sts.slice(1).map(([to, m1], k) => [sts[k][0], sts[k][1], to, m1])
      .filter(([from, , to]) => cityStation.has(from) || cityStation.has(to))
      .map(([from, m0, to, m1]) => [from, cityStation.has(from) ? m0 : limit(m1, -1, m0), to, cityStation.has(to) ? m1 : limit(m0, 1, m1)])
      .filter(([from, m0, to, m1]) => (cityStation.has(from) && cityStation.has(to)) || m1 - m0 > 1000) // (room for a station)
      .map(([from, m0, to, m1]) => ({ from, to, m0, m1, grades: [[m0, m1, 'surface']], tracks: 2 }));
  }
  // Rail track development lots keep off (player's report 2026-12-19): GO and UP Express, and the subway and LRT
  // wherever not in a tunnel; an LRT at the surface runs on the street (a lot faces it), so only its elevated track.
  // Your own opened lines are added with the network (closedLines: ownRail).
  const cityRail = (changes = {}) => {
    const polys = [];
    for (const l of rail.lines) {
      if (l.mode === 'regional') { polys.push(...l.paths); continue; }
      if (l.mode !== 'subway' && l.mode !== 'lrt') continue;
      const path = l.services[0].path;
      const cum = cumOf(path);
      for (const s of asBuiltTrack(track.lines[l.id], changes[l.id]) ?? []) {
        for (const [m0, m1, g] of s.grades) if (g === 'elevated' || (g === 'surface' && l.mode === 'subway')) polys.push(sliceM(path, cum, m0, m1));
      }
    }
    return polys;
  };
  setRailTrack(cityRail());
  loadJSON('data/toronto/water.json?v=2').then(setWater).catch((e) => console.warn('No water edges', e)); // lots keep off water too
  // Where a line can be extended from: its end station, or a streetcar line's end stop.
  const endStations = [...rail.stations, ...rail.stops];
  // Each zone's residents and jobs as the game began, before any development's people move in (the growth overlay).
  zones.start = Float64Array.from(zones.residents, (r, i) => r + zones.jobsTotal[i]);

  const map = new maplibregl.Map({
    container: 'map',
    style,
    center: TORONTO.center,
    zoom: TORONTO.zoom,
    minZoom: 8.5,
    maxZoom: 18,
    maxPitch: 85, // in 3D the camera can tilt almost level with the ground, to see buildings head on
    maxBounds: [[-80.4, 43.2], [-78.4, 44.25]],
    dragRotate: false, // on in 3D: right-drag (or Ctrl-drag) up and down tilts the camera, left and right turns it
    pitchWithRotate: true,
    attributionControl: { compact: true, customAttribution: ['Transit: OpenStreetMap, TTC / Metrolinx GTFS',
      'Buildings: City of Toronto 3D Massing. Contains information licensed under the Open Government Licence – Toronto'] },
  });
  themeMap(map); // dark mode: our layers drawn in the theme too
  map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'bottom-right');
  // 2D / 3D: a map control above the zoom buttons (V).
  const viewBtn = document.createElement('button');
  map.addControl({
    onAdd() {
      const el = document.createElement('div');
      el.className = 'maplibregl-ctrl maplibregl-ctrl-group view-ctrl';
      viewBtn.type = 'button';
      el.append(viewBtn);
      return el;
    },
    onRemove() {},
  }, 'bottom-right');
  map.touchZoomRotate.disableRotation();
  window.citydev = { map, rail, zones }; // handy in the console

  await new Promise((resolve) => map.on('load', resolve));
  addPathLayers(map, loadBaseStreets);
  addRemovedLayers(map, firstSymbolLayer(map));
  addLaneLayers(map, firstSymbolLayer(map)); // (under everything of ours)
  map.on('moveend', () => drawLanes(map));
  drawLanes(map);
  addBoundary(map, boundary);
  addZones(map, zones);
  addBuildings3D(map);
  addDevelopments(map);
  setDesignHandles(map, null); // (its layer, for the drag listeners below)
  addDistricts(map);
  addRail(map, rail);
  addBusLayers(map, LINE_LAYERS[0]);
  addPlanLayers(map, 'station-connectors-outline');
  addDeckLayers(map, 'works-connectors-outline'); // (over the lines, under the stations and names)
  addSkips(map, 'station-closed');
  addStreetLayers(map, 'bus-routes-casing');
  addContractLayers(map);
  addDockLayers(map, 'station-markers'); // (over the people)
  addAreaLayers(map, 'station-markers');
  addDemolishLayers(map, 'bus-routes-casing');
  const network = new Network(); // the player's bus routes, autosaved
  const finance = new Finance(rail, (id) => network.get(id)); // cash and the bus fleet, autosaved
  // Land value (SPEC §6.4, M6 stage 1): each zone's worth follows its transit access, measured weekly by the worker.
  const landValue = new LandValue(zones);
  window.citydev.landValue = landValue;
  let builtStations = []; // [lon, lat] of stations you built (new lines, extensions, infill), for value capture
  let builtRapid = []; // the subway and LRT ones: {name, lon, lat}
  let builtGo = []; // the GO ones (infill stations): {name, lon, lat, lines}
  // Developments (M6 stage 2): new homes and workplaces filling with people; until contracts make them (stage 4),
  // citydev.developments.add({name, lon, lat, use, homes, jobs, buildDays}) places one for testing.
  const demolitions = new Demolitions(); // (buildings you demolished: the tool is below)
  window.citydev.demolitions = demolitions;
  const developments = new Developments(zones, {
    fit: fitStreet,
    ring: lotRing,
    land: landNear,
    wet: lotWet,
    rapidM: (z) => landValue.access?.rapidM[z] ?? Infinity,
    today: () => today,
    kept: (yours) => demolitions.kept(yours),
  });
  developments.onChange = () => drawDevelopments(map, developments.list);
  developments.onChange();
  window.citydev.developments = developments;
  // Surface parking lots (sites for developments; drivers lose them in M7), loaded in the background.
  let parking = null;
  let supply = null; // car parking by zone (M7 stage 6; syncParking below)
  const startJobs = Float64Array.from(zones.jobsTotal);
  const parkingReady = loadJSON('data/toronto/parking.json').then((j) => {
    parking = new Parking(j);
    supply = new ParkingSupply(zones, parking, startJobs);
    window.citydev.parking = parking;
    window.citydev.parkingSupply = supply;
    return parking;
  });

  const linesById = Object.fromEntries(rail.lines.map((l) => [l.id, l]));
  // A line's track between two places on it (a contract's run: contracts.js), as drawn.
  const runLine = ({ line, from, to }) => {
    const near = (path, [lon, lat]) => path.reduce((b, p, i) => { const m = Math.hypot((p[0] - lon) * 80, (p[1] - lat) * 111); return m < b[0] ? [m, i] : b; }, [Infinity, 0]);
    let best = [from, to];
    let off = 0.3; // (km)
    for (const path of linesById[line]?.paths ?? []) {
      const [a, b] = [near(path, from), near(path, to)];
      if (a[1] !== b[1] && a[0] + b[0] < off) { off = a[0] + b[0]; best = path.slice(Math.min(a[1], b[1]), Math.max(a[1], b[1]) + 1); }
    }
    return best;
  };
  const stationsById = Object.fromEntries(rail.stations.map((s) => [s.id, s]));
  const stationCount = {};
  for (const s of rail.stations) for (const l of s.lines) stationCount[l] = (stationCount[l] || 0) + 1;

  // ---------------- selection
  let selected = null;
  let lastStats = null;
  let openStop = null; // the stop or station whose panel is open (live numbers asked for each second)
  let openVehicle = 0; // the vehicle whose panel is open (its number; asked about each second)
  let vehicleShown = 0; // …and whose panel is drawn (once the simulation has answered)
  let devPick = null; // a partnership's site and design being chosen (below): {c, seed, lon, lat, site, custom, sel, frame, update}
  const clear = () => {
    if (building()) return; // the route or plan being edited keeps the panel
    if (devPick) endDevPick();
    selected = null;
    openStop = null;
    if (openVehicle) { openVehicle = 0; vehicleShown = 0; movers.pick(0); }
    highlightLine(map, null);
    lineTable.select(null);
    setBusRoutes(map, network.routes);
    drawPlans();
    setChangeView(map, null);
    selectZone(map, null);
    showContractAreas(map);
    openContract = null;
    pickBuilding(null);
    pickDev(map, null);
    hideOffer();
    hidePanel(panel);
  };
  // Minutes of a GO line's longest run inside the city (at 50 km/h with its stops), for the cost of your trains.
  const cityMinOf = (line) => Math.max(...line.services.map((s) => s.path.reduce((km, p, i) => (i && inCity(...p) && inCity(...s.path[i - 1])
    ? km + Math.hypot((p[0] - s.path[i - 1][0]) * 80470, (p[1] - s.path[i - 1][1]) * 111130) / 1000 : km), 0))) / 50 * 60;
  // A line's or route's panel: where its riders were left behind on the last weekday, after Today.
  const addWhereLeft = (id) => {
    const el = document.createElement('div');
    el.innerHTML = whereLeftHtml(contracts?.latest?.lines?.[id]?.where);
    if (!el.innerHTML) return;
    panel.querySelector('.line-live').after(el);
    el.querySelectorAll('[data-place]').forEach((a) => { a.onclick = (e) => {
      e.preventDefault();
      map.flyTo({ center: a.dataset.place.split(',').map(Number), zoom: Math.max(map.getZoom(), 15), duration: 800 });
    }; });
  };
  // A line's panel in two subtabs: Overview (all it had before) and Stations (player's ask, 2026-12-19): its
  // stops in order, with who waits there for it now and its own riders in the last 24 hours (the worker's 'lineStops',
  // each second). The sort is kept across lines.
  let lineSub = 'overview';
  const addLineTabs = (id) => {
    const kind = panel.querySelector('.kind');
    const over = document.createElement('div');
    over.dataset.subpane = 'overview';
    while (kind.nextSibling) over.append(kind.nextSibling);
    const list = document.createElement('div');
    list.dataset.subpane = 'stations';
    lineStops = new StopTable(list, { columns: ['waiting', 'on', 'from', 'to'], sort: lineStopSort, onPick: (s) => openStation(s, id) });
    const tabs = document.createElement('div');
    tabs.className = 'subtabs';
    tabs.innerHTML = '<button data-sub="overview">Overview</button><button data-sub="stations">Stations</button>';
    kind.after(tabs, over, list);
    const set = (sub) => {
      lineSub = sub;
      tabs.querySelectorAll('[data-sub]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sub === sub)));
      over.hidden = sub !== 'overview';
      list.hidden = sub !== 'stations';
      if (sub === 'stations') sim?.postMessage({ type: 'lineStops', line: id });
    };
    tabs.onclick = (e) => { const b = e.target.closest('[data-sub]'); if (b) set(b.dataset.sub); };
    set(lineSub);
  };
  const lineStopSort = { key: null, dir: -1 };
  let lineStops = null; // the open line's StopTable
  // A stop picked in a table: the map flies there, and its panel opens.
  const openStation = ({ id, lon, lat }, line) => {
    map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 15), duration: 800 });
    if (stationsById[id]) selectStation(id);
    else if (stationNameOf(id) !== null) selectNewStation(id, line);
    else selectStop(id);
  };
  const selectLine = (id, fly = false) => {
    if (building()) return;
    selected = id;
    const line = linesById[id];
    highlightLine(map, id);
    lineTable.select(id);
    const now = track.lines[id] ? serviceOf(id) : null; // (its trains and timetable as they are, not as it came)
    const trips = now && (now.go ? goTph : tphOf)(now.native, now.custom, now.cap, now.scale).weekday.map((t, h) => t + (now.express?.tph.weekday[h] ?? 0));
    const car = line.mode === 'streetcar' ? serviceOf(id) : null; // (a streetcar line's cars and timetable as they are)
    const carTrips = car && (car.managed || car.vehicle !== line.vehicle) 
      ? (car.managed ? tphOf(car.native, car.custom, car.cap, car.scale).weekday : line.weekdayTripsPerHour) : null;
    showLine(panel, carTrips ? { ...line, vehicle: car.vehicle, weekdayTripsPerHour: carTrips, weekdayCapacityPerHour: carTrips.map((t) => t * car.vehicle.capacity) } : trips ? { ...line, vehicle: now.run.vehicle, weekdayTripsPerHour: trips, weekdayCapacityPerHour: trips.map((t) => t * now.run.vehicle.capacity) } : line,
      trips ? now.run.stops.filter(([sid]) => !String(sid).includes(':out')).length : stationCount[id], clear);
    addWhereLeft(id);
    // A subway or LRT line: the track it runs on, and Extend (Build → Extend, this line picked).
    const stretches = track.lines[id] && stretchesFor(id);
    if (stretches) {
      const km = Object.fromEntries(GRADES.map((g) => [g, 0]));
      let quad = 0;
      for (const st of stretches) {
        for (const [a, b, g] of st.grades) km[g] += (b - a) / 1000;
        if (st.tracks >= 4) quad += (st.m1 - st.m0) / 1000;
      }
      const dl = panel.querySelector('dl');
      dl.insertAdjacentHTML('beforeend', `<dt>Track</dt><dd>${GRADES.filter((g) => km[g] >= 0.05)
        .map((g) => `${GRADE_LABEL[g]} ${km[g].toFixed(1)} km`).join(' · ')}; double${quad >= 0.1 ? `, ${quad.toFixed(1)} km of four tracks` : ''}</dd>`);
      if (lineEnds(line, endStations).length) {
        panel.insertAdjacentHTML('beforeend', '<div class="actions"><button data-act="extend">Extend this line</button></div>');
        panel.querySelector('[data-act="extend"]').onclick = () => openExtend(id);
      }
      showTimetable(id, () => selectLine(id));
    }
    if (line.mode === 'streetcar') showTimetable(id, () => selectLine(id)); // its own street, no track (feedback after M6)
    addLineTabs(id);
    if (lastStats) updateLineLive(panel, lastStats.lines[id]);
    if (fly) {
      const b = new maplibregl.LngLatBounds();
      line.paths.forEach((p) => p.forEach((c) => b.extend(c)));
      map.fitBounds(b, { padding: { top: 90, bottom: 60, left: fitLeft(), right: 60 }, maxZoom: 14, duration: 900 });
    }
  };
  const selectStation = (id) => {
    if (building()) return;
    const st = stationsById[id];
    selected = null;
    highlightLine(map, st.lines.length === 1 ? st.lines[0] : null);
    lineTable.select(null);
    showStation(panel, st, linesById, (lineId) => selectLine(lineId, true), clear, (n) => renameStation(id, n), nameField);
    // Closed by a change (on some or all of its lines): said, with how to reopen it.
    const shutOn = st.lines.filter((l) => railService.lines[l]?.closed.includes(id));
    if (shutOn.length) {
      const all = shutOn.length === st.lines.length;
      panel.querySelector('.kind').insertAdjacentText('beforeend', all ? ' · closed' : ` · closed on ${shutOn.map((l) => linesById[l].name.replace(/^(Line \d+).*/, '$1')).join(', ')}`);
      panel.querySelector('.lines').insertAdjacentHTML('afterend', '<div class="note">Closed by a change. Trains pass through without stopping; a Stations change (Build → Change) can reopen it.</div>');
    }
    openStop = id;
  };

  // A vehicle clicked on the map: outlined, its panel drawn once the simulation says what it is doing.
  const selectVehicle = (id) => {
    if (building()) return;
    clear();
    openVehicle = id;
    movers.pick(id);
    sim.postMessage({ type: 'vehicle', id });
  };
  // A station the player added, once open (a new line's or extension's: plan id:k, k its place among the plan's
  // stations; an infill station: plan id s i, the change's i-th): its panel, where it can be renamed.
  const selectNewStation = (id, lineId) => {
    if (building()) return;
    const name = stationNameOf(id);
    if (name === null) return;
    clear();
    const group = groupOf(id);
    const lineIds = [...new Set([lineId, ...group.flatMap((x) => stationInfo(x)?.lines ?? [])])].filter((l) => plans.get(l) || linesById[l]);
    highlightLine(map, linesById[lineId] ? lineId : null);
    const again = () => selectNewStation(id, lineId);
    const joins = [
      ...(group.length > 1 ? [{ label: 'Separate this station', on: () => { separate(id); again(); } }] : []),
      ...joinable(id).map((b) => ({ label: `Join as interchange with ${b.name}`, on: () => { join(id, b.id); again(); } })),
    ];
    showNewStation(panel, name, lineIds.map(lineObj), { onRename: (n) => renameStation(id, n), onClose: clear,
      onPickLine: (l) => (linesById[l] ? selectLine(l) : selectPlan(l)), joined: group.length > 1, joins }, nameField);
    openStop = canonOf(id); // (the simulation knows a joined station by its interchange's id)
  };
  const lineObj = (lid) => {
    const p = plans.get(lid);
    return p ? { id: p.id, ref: p.ref, mode: p.mode, colour: p.colour, name: planName(p) } : linesById[lid];
  };
  const stationRef = (id) => {
    const m = /^(.+?)(:|s)(\d+)$/.exec(id);
    const p = m && plans.get(m[1]);
    if (!p) return null;
    const k = Number(m[3]);
    const adds = p.kind === 'change' ? partOf(p, 'stations')?.add : null;
    if (m[2] === 's') return adds?.[k] ? { p, add: adds[k] } : null;
    const s = p.kind === 'change' ? null : evalOf(p).stations[k];
    return s && !s.terminal ? { p, s: p.stations[s.j] } : null;
  };
  const ownName = (id) => { const r = stationRef(id); return r ? (r.s ?? r.add).name : null; };
  // A station you built, by its name: its interchange's, once joined.
  const stationNameOf = (id) => (ownName(id) === null ? null : stationInfo(canonOf(id))?.name ?? ownName(id));

  // ---------------- interchanges you join (user's ask, after M6): a station you built and another line's station
  // within JOIN_M become one station: one stop in the simulation (no walk between them), one name, every line.
  // railService.joined: {station id: the station it joined}. The older station is kept, with its name: a city
  // station, else the one whose project started first.
  const JOIN_M = 150;
  const canonOf = (id) => {
    let x = id;
    for (let i = 0; i < 8 && railService.joined[x]; i++) x = railService.joined[x];
    return x;
  };
  const groupOf = (id) => {
    const c = canonOf(id);
    return [c, ...Object.keys(railService.joined).filter((k) => k !== c && canonOf(k) === c)];
  };
  // A city station, or one of a plan's: {id, name, lon, lat, lines, p}, or null.
  const stationInfo = (id) => {
    const c = stationsById[id];
    if (c) return { id, name: c.name, lon: c.lon, lat: c.lat, lines: c.lines, p: null };
    const r = stationRef(id);
    if (!r) return null;
    const at = r.add ?? evalOf(r.p).stations[Number(/\d+$/.exec(id)[0])];
    const line = r.p.kind === 'change' ? r.p.line : r.p.extend ? r.p.extend.line : r.p.id;
    return { id, name: (r.s ?? r.add).name, lon: at.lon, lat: at.lat, lines: [line], p: r.p };
  };
  // A station you built, closed by a finished change: off the map (a city one stays, crossed out), until one reopens it.
  const removed = (id) => !stationsById[id] && Object.values(railService.lines).some((st) => st.closed.includes(id));
  // The stations a plan adds (built or not).
  const stationIdsOf = (p) => (p.kind === 'street' ? [] : p.kind === 'change' ? (partOf(p, 'stations')?.add ?? []).map((_, i) => `${p.id}s${i}`)
    : evalOf(p).stations.map((s, k) => (s.terminal ? null : `${p.id}:${k}`)).filter(Boolean));
  const age = (id) => (stationsById[id] ? -1 : stationInfo(id)?.p?.project?.order ?? Infinity);
  // Other lines' stations within JOIN_M of a station you built, not in its interchange already.
  const joinable = (id) => {
    const a = stationInfo(id);
    if (!a) return [];
    const group = groupOf(id);
    const lines = new Set(group.flatMap((x) => stationInfo(x)?.lines ?? []));
    const cityKept = !!stationsById[canonOf(id)];
    const near = (b) => Math.hypot((b.lon - a.lon) * 80470, (b.lat - a.lat) * 111130) <= JOIN_M;
    const all = [...rail.stations.map((s) => s.id), ...plans.plans.flatMap(stationIdsOf)];
    return all.map(stationInfo).filter((b) => b && !removed(b.id) && !group.includes(b.id) && !b.lines.some((l) => lines.has(l))
      && !(cityKept && stationsById[canonOf(b.id)]) && near(b))
      .filter((b, i, xs) => xs.findIndex((x) => canonOf(x.id) === canonOf(b.id)) === i);
  };
  // Where a joined station's connector meets the station it joined: its marker nearest, for a city station.
  const joinPoint = (c, d) => {
    const ms = stationsById[c]?.markers;
    if (ms?.length) {
      const m = ms.reduce((a, b) => (Math.hypot(b.lon - d.lon, b.lat - d.lat) < Math.hypot(a.lon - d.lon, a.lat - d.lat) ? b : a));
      return [m.lon, m.lat];
    }
    const info = stationInfo(c);
    return [info.lon, info.lat];
  };
  const joinsChanged = () => {
    railService.save();
    drawPlans(selected ? { selected } : {});
    syncWorks();
    applyNetwork();
    listPlans();
  };
  const join = (a, b) => {
    const [ca, cb] = [canonOf(a), canonOf(b)];
    if (age(cb) <= age(ca)) railService.joined[ca] = cb; else railService.joined[cb] = ca;
    joinsChanged();
  };
  // A station leaves its interchange; the others stay joined (the oldest of them kept, if it was the kept one).
  const separate = (id) => {
    const J = railService.joined;
    const direct = Object.keys(J).filter((k) => J[k] === id);
    delete J[id];
    if (direct.length) {
      const keep = direct.sort((x, y) => age(x) - age(y))[0];
      delete J[keep];
      for (const k of direct) if (k !== keep) J[k] = keep;
    }
    joinsChanged();
  };
  // A station's new name where a copy of it is kept: extensions that leave from it, bus routes that stop there.
  const nameCopies = (id, name) => {
    const ids = groupOf(id);
    for (const p of railPlans()) if (ids.includes(p.extend?.station)) { p.extend.name = name; planEvals.delete(p.id); }
    for (const r of network.routes) for (const d of r.dirs ?? []) for (const s of d.stops) if (ids.includes(s.id)) s.name = name;
    network.save();
    ownCache.clear();
    wholeCache.clear();
  };
  // A station renamed: a city one in railService.names; a new one in its plan (and, for an infill station already
  // open, in the line's finished changes). Then on the map and in the simulation.
  const renameStation = (id, name) => {
    id = canonOf(id); // (a joined station is named by its interchange)
    const c = stationsById[id];
    if (c) {
      c.was ??= c.name;
      c.name = railService.names[id] = name;
      railService.save();
      cityGeo = cityLabelKey = null; // (its label drawn again)
      nameCopies(id, name);
      renameDone();
      return;
    }
    const r = stationRef(id);
    if (!r) return;
    (r.s ?? r.add).name = name;
    if (r.add) {
      const a = Object.values(railService.lines).flatMap((st) => st.added).find((x) => x.id === id); // (on the line, or an extension of it)
      if (a) { a.name = name; railService.save(); }
    }
    planEvals.delete(r.p.id);
    nameCopies(id, name);
    renameDone(r.p);
  };
  // After a station of plan p is renamed: saved, its plan's panel (if open) and the map redrawn, the simulation told.
  const renameDone = (p = null) => {
    plans.save();
    drawPlans(p && selected === p.id ? { selected: p.id } : {});
    syncWorks();
    applyNetwork();
    listPlans();
  };
  const vehicleLine = (id) => {
    const r = linesById[id] ? null : network.get(id);
    return r ? { id: r.id, ref: r.ref, name: routeName(r), mode: 'bus', colour: r.colour } : linesById[id] ?? (plans.get(id) ? lineObj(id) : null);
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
    if (building()) return;
    clear();
    selectZone(map, i);
    zones.stranded = contracts.stranded;
    zones.workModes = contracts.latest?.workModes ?? null;
    showZone(panel, zones, i, zoneName(i), cityTotals, clear);
    devSection(i);
    landSection(i);
    parkingSection(i);
  };
  // The zone panel's Developments section: each one's state and how full it is.
  const devSection = (i) => {
    const here = developments.list.filter((d) => d.zone === i);
    if (!here.length) return;
    const el = document.createElement('div');
    const what = (d) => [d.spaces && `${d.spaces.toLocaleString('en-CA')} spaces`, d.seats && `${d.seats.toLocaleString('en-CA')} pupils`, d.homes && `${d.homes.toLocaleString('en-CA')} homes`, d.jobs && `${d.jobs.toLocaleString('en-CA')} jobs`].filter(Boolean).join(', ');
    const state = (d) => stageText(d).replace(/^\w/, (c) => c.toLowerCase());
    el.innerHTML = `<div class="section">Developments</div><dl>${here.map((d) => `<dt><a href="#" data-dev="${d.id}">${esc(d.name)}</a></dt>
      <dd>${USES[d.use].label}: ${what(d)} · ${state(d)}</dd>`).join('')}</dl>
      <p class="note">Developments fill faster with good transit: full in about a year at the best access, four
      years with none.${here.some((d) => d.infill) ? ' Infill comes on its own, without a contract, where land value rises near frequent service.' : ''}</p>`;
    el.querySelectorAll('[data-dev]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); selectDev(a.dataset.dev); }; });
    panel.insertBefore(el, panel.querySelector(':scope > .actions'));
    // Who has moved into their homes (the worker counts them: player's ask 2026-12-21).
    const homes = here.filter((d) => d.homes > 0 && d.occupancy > 0);
    if (!homes.length || !sim) return;
    const box = document.createElement('div');
    el.after(box);
    devPeopleOpen = { req: ++devPeopleReq, box, ids: homes.map((d) => d.id) };
    sim.postMessage({ type: 'devPeople', req: devPeopleReq, ids: devPeopleOpen.ids });
  };
  let devPeopleReq = 0;
  let devPeopleOpen = null;
  const devPeopleSection = (m) => {
    const o = devPeopleOpen;
    if (o?.req !== m.req || !o.box.isConnected) return;
    devPeopleOpen = null;
    if (!m.n) return;
    const share = (a, b) => `${b ? Math.round((100 * a) / b) : 0}%`;
    const movers = m.from.reduce((a, [, n]) => a + n, 0);
    const slots = movers + m.returned + m.newcomers;
    const byHood = new Map();
    for (const [z, n] of m.from) { const h = zones.neighbourhoods[zones.neighbourhood[z]]; byHood.set(h, (byHood.get(h) ?? 0) + n); }
    const hoods = [...byHood].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h]) => esc(h));
    const trips = o.ids.reduce((t, id) => { const v = contracts.latest?.devs?.get(id); return v ? [t[0] + v.all, t[1] + v.transit] : t; }, [0, 0]);
    o.box.innerHTML = `<div class="section">Who moved into the new homes <span class="soft">(${(m.n * PER_AGENT).toLocaleString('en-CA')} people)</span></div>
      <dl>
        <dt>From elsewhere in Toronto</dt><dd>${share(movers, slots)}</dd>
        ${m.returned ? `<dt>Back after the site was cleared</dt><dd>${share(m.returned, slots)}</dd>` : ''}
        <dt>New to the city</dt><dd>${share(m.newcomers, slots)}</dd>
        <dt>Under 15</dt><dd>${share(m.kids, m.n)}</dd>
        <dt>65 and over</dt><dd>${share(m.seniors, m.n)}</dd>
        <dt>Low income</dt><dd>${share(m.low, m.n)}</dd>
        <dt>Employed (15+)</dt><dd>${share(m.work, m.n - m.kids)}</dd>
        <dt>Adults with a car</dt><dd>${share(m.car, m.adults)}</dd>
        <dt>With a bike</dt><dd>${share(m.bike, m.n)}</dd>
        ${trips[0] ? `<dt>Trips by transit <span class="soft">(last weekday)</span></dt><dd>${share(trips[1], trips[0])}</dd>` : ''}
      </dl>
      ${hoods.length ? `<p class="note">Those from elsewhere in Toronto came mostly from ${hoods.join(', ')}. Fewer have cars where transit is good.${trips[0] ? ' Trips by transit count those who work there too.' : ''}</p>` : ''}`;
  };
  // A development's panel, and the camera flying to its site (3D, a low angle across its street).
  const selectDev = (id) => {
    const d = developments.get(id);
    if (building() || !d) return;
    clear();
    selected = id;
    pickDev(map, id);
    if (d.use === 'parking') { openLot(d); return; }
    showDevelopment(panel, d, {
      useLabel: USES[d.use].label, formLabel: FORMS[d.brief.form]?.label ?? 'Your own design', stage: stageText(d),
      contract: d.infill ? 'Infill: no contract' : d.partner?.public ? 'None: your own' : d.source ?? 'None (placed for testing)', money,
      partner: d.partner ? `${d.partner.public ? (d.use === 'offices' ? 'Offices' : 'Public housing') : `${Math.round(d.partner.share * 100)}%`} · ${money(d.partner.rent)} rent so far` : null,
      onContract: d.contract && findContract(d.contract) ? () => { setTab('contracts'); openContractDetail(d.contract); } : null,
    }, () => goToDev(d), clear, demoDev(d).blocked ? null : () => openDemolish({ dev: d.id }));
  };
  // ---------------- a city building's panel (clicked from zoom 14, where the tiles carry what it is and the
  // simulation's buildings inside it: pipeline/massing.py)
  let openBuilding = null; // its id, highlighted
  let buildingReq = 0;
  let buildingOpen = null; // the panel's values while the simulation's answer is awaited
  function pickBuilding(id) {
    if (openBuilding !== null) map.setFeatureState({ source: 'city', sourceLayer: 'buildings', id: openBuilding }, { pick: false });
    openBuilding = id;
    if (id !== null) map.setFeatureState({ source: 'city', sourceLayer: 'buildings', id }, { pick: true });
  }
  const KIND_WORDS = { yes: 'Building', house: 'House', detached: 'House', semidetached_house: 'Semi-detached house',
    terrace: 'Row houses', apartments: 'Apartments', residential: 'Homes', commercial: 'Commercial', retail: 'Shops',
    garage: 'Garage', garages: 'Garages', shed: 'Shed', industrial: 'Industrial', warehouse: 'Warehouse' };
  const kindWords = (k) => {
    const v = k.split('=')[1];
    return KIND_WORDS[v] ?? v.replace(/_/g, ' ').replace(/;.*/, '').replace(/^\w/, (c) => c.toUpperCase());
  };
  const selectBuilding = (f) => {
    if (building()) return;
    clear();
    pickBuilding(f.id);
    const p = f.properties;
    const parts = map.querySourceFeatures('city', { sourceLayer: 'buildings', filter: ['==', ['id'], f.id] });
    const height = Math.max(p.h ?? 0, ...parts.map((x) => x.properties.h ?? 0));
    const v = { name: p.n ?? '', kind: p.k ? kindWords(p.k) : '', cats: [], height, residents: null, jobs: null, students: null };
    const ids = p.s ? String(p.s).split(',').map(Number) : [];
    const show = () => {
      v.kind ||= v.residents ? (v.jobs ? 'Homes and work' : 'Homes') : v.jobs ? 'Workplace' : 'Building';
      v.cats = v.cats.map((c) => c.replace(/^\w/, (x) => x.toUpperCase()));
      showBuilding(panel, v, clear, demolitions.taken().bld.has(f.id) ? null : () => openDemolish({ bld: f }));
    };
    if (!ids.length || !sim) return show();
    buildingOpen = { req: ++buildingReq, v, show, id: f.id };
    sim.postMessage({ type: 'building', req: buildingReq, ids });
  };

  // ---------------- a partnership's site and design (M6 stage 4; your own design, development look stage 2b):
  // click inside the contract's area, then shape the building in the side panel and with handles on the map, the
  // massing previewed live; "Build it" pays your share and starts work (after approval if it goes over the site's
  // limits).
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const SETTING = { station: 'By a rapid-transit station', arterial: 'On a main street', local: 'On a local street' };
  const ADDS = [['block', 'Block'], ['wing', 'Wing'], ['tower', 'Tower'], ['row', 'Townhouse row']];
  const endDevPick = () => {
    devPick = null;
    showParking(map, null);
    endDrag();
    map.getCanvas().style.cursor = '';
    drawDevelopments(map, developments.list);
    setDesignHandles(map, null);
    setGhostLot(map, null);
    setDrawing(map, null);
    map.doubleClickZoom.enable();
    showContractAreas(map);
  };
  const cancelDevPick = () => {
    const id = devPick?.c.own ? null : devPick?.c.id; // (your own building has no contract to go back to)
    endDevPick();
    if (id) openContractDetail(id, false);
  };
  const pickHint = () => {
    const c = devPick.c;
    devPick.site = null;
    devPick.custom = null;
    devPick.form = null;
    setGhostLot(map, null);
    drawDevelopments(map, developments.list);
    setDesignHandles(map, null);
    panel.innerHTML = `<button class="close back">Back</button><h2>${esc(c.title)}</h2><div class="kind">Pick the site</div>
      <p class="note">Click inside the purple area, within ${c.own ? `${DEVS.public.radiusM} m of a subway, LRT or frequent GO station (every 15 min, 7am to 7pm)`
        : `${DEVS.partner.radiusM} m of ${esc(c.stations.join(', '))}`}. Parking lots are grey, P. The better the transit,
      the faster it fills.</p>`;
    panel.hidden = false;
    panel.querySelector('.close').onclick = cancelDevPick;
  };
  const startDevPick = (c) => {
    clear();
    devPick = { c, seed: `${c.key}:${c.id}`, custom: null, sel: null };
    showContractAreas(map, [[c.zones, 'area']]);
    parkingReady.then((pk) => { if (devPick?.c === c) showParking(map, pk.geojson()); });
    map.getCanvas().style.cursor = 'crosshair';
    if (!c.own) { // (your own: anywhere near rapid transit, so the view stays)
      const b = new maplibregl.LngLatBounds();
      for (const z of c.zones) b.extend([zones.lon[z], zones.lat[z]]);
      map.fitBounds(b, { padding: { top: 110, bottom: 80, left: fitLeft(), right: 80 }, maxZoom: 15.5, duration: 900 });
    }
    pickHint();
  };
  // Public housing or offices of your own (T: DEVS.public, DEVS.offices): a site pick with no contract, within radiusM of a subway or LRT station (the city's,
  // or one on a line you built), or a GO or UP Express station whose trains run often enough (goFrequent). The purple
  // area is the zones round them; the distance is what counts.
  const goFrequent = (ids) => {
    const P = DEVS.public;
    const byLine = ids.map((id) => { const s = serviceOf(id); return s?.go ? goTph(s.native, s.custom, s.cap, s.scale).weekday : linesById[id]?.tripsPerHour?.weekday ?? []; });
    for (let h = P.goHours[0]; h < P.goHours[1]; h++) if (byLine.reduce((t, w) => t + (w[h] ?? 0), 0) < P.goTph) return false;
    return true;
  };
  const startOwn = (T) => {
    const rapid = new Set(rail.lines.filter((l) => l.mode === 'subway' || l.mode === 'lrt').map((l) => l.id));
    const go = new Set(rail.lines.filter((l) => l.mode === 'regional').map((l) => l.id));
    const sts = rail.stations.filter((s) => s.inCity && (s.lines.some((id) => rapid.has(id)) || goFrequent(s.lines.filter((id) => go.has(id)))))
      .map((s) => [s.name, s.lon, s.lat]);
    for (const d of builtRapid) sts.push([d.name, d.lon, d.lat]);
    for (const d of builtGo) if (goFrequent(d.lines)) sts.push([d.name, d.lon, d.lat]);
    const R = DEVS.public.radiusM;
    const mOf = (lon, lat) => Math.min(...sts.map(([, x, y]) => Math.hypot((x - lon) * zones.hex.kx, (y - lat) * zones.hex.ky)));
    const near = zones.lon.map((_, z) => z).filter((z) => mOf(zones.lon[z], zones.lat[z]) <= R + 150);
    startDevPick({ own: T, id: developments.next, key: T.use === 'homes' ? 'public' : T.use, title: T.title, zones: near, budget: T.budget,
      stations: sts.map((s) => s[0]), points: sts.map((s) => [s[1], s[2]]), within: (lon, lat) => mOf(lon, lat) <= R });
  };
  // The design to start from: a form suiting the use and the site, sized to the contract's budget.
  const useOf = (p) => p.c.own?.use ?? 'homes';
  const startFrom = (form) => {
    const p = devPick;
    const use = useOf(p);
    p.custom = (form === 'fill' && fillLot({ lot: blockLot(), use, budget: p.c.budget, setting: p.site.setting, seed: p.seed })) || starter({ form: form === 'fill' ? formsFor(use, p.site.setting)[0] : form, use, budget: p.c.budget, room: p.site.frame.room, setting: p.site.setting, seed: p.seed });
    p.sel = null;
    p.form = form;
    p.edited = false;
  };
  // A name no other development has.
  const nameOf = (name) => { let s = name; for (let k = 2; developments.list.some((d) => d.name === s); k++) s = `${name} ${k}`; return s; };
  // The buildings around a spot that say how big another may be (limitsNear): the city's still standing, and each tower of the
  // developments built or going up, {h, fsi}.
  const nearSite = async (lon, lat) => {
    const { kx, ky } = zones.hex;
    const R = EDIT.near.m;
    const ring = Array.from({ length: 16 }, (_, k) => [lon + (R * Math.cos((k * Math.PI) / 8)) / kx, lat + (R * Math.sin((k * Math.PI) / 8)) / ky]);
    const city = await Promise.race([buildingsAt({ ring }), new Promise((ok) => { setTimeout(ok, 3000, []); })]); // (never waited for long)
    const gone = [demolitions.taken().bld, hiddenBuildings()];
    const out = city.filter((b) => !gone.some((s) => s.has(b.id))).map((b) => ({ h: b.h }));
    for (const d of developments.list) {
      if (d.state === 'announced' || d.use === 'parking' || Math.hypot((d.lon - lon) * kx, (d.lat - lat) * ky) > R + LOT_M[0]) continue;
      const f = frameOf(d);
      const mid = (q) => q.poly.reduce((a, [x, y]) => [a[0] + x / q.poly.length, a[1] + y / q.poly.length], [0, 0]);
      const parts = d.massing.parts.filter((q) => q.floors > 0).map((q) => ({ at: mid(q), top: q.top, role: q.role }));
      const towers = parts.filter((q) => q.role === 'tower');
      const L = d.massing.lot;
      const fsi = d.massing.floorM2 / Math.max(1, lotM2(d));
      for (const { at } of towers.length ? towers : [{ at: [(L.x0 + L.x1) / 2, L.y1 / 2] }]) {
        const [x, y] = toMap(f, ...at);
        if (Math.hypot((x - lon) * kx, (y - lat) * ky) > R) continue;
        const h = towers.length ? Math.max(...parts.filter((q) => Math.hypot(q.at[0] - at[0], q.at[1] - at[1]) < 3).map((q) => q.top)) : d.massing.height;
        out.push({ h, fsi });
      }
    }
    return out;
  };
  // A site at a spot, with every street it could face (faces, the one chosen first), keeping the street of the frame it
  // had (was) while it can, and off the other developments' lots.
  const siteAt = async (lon, lat, was = null) => {
    const lots = developments.list.filter((d) => Math.hypot((d.frame.lon - lon) * zones.hex.kx, (d.frame.lat - lat) * zones.hex.ky) < 500)
      .map(lotRing).filter((ring) => !inRing([lon, lat], ring));
    const [faces, near] = await Promise.all([facesAt(lon, lat, was, undefined, lots), nearSite(lon, lat)]);
    const frame = faces[0] && !faces[0].blocked ? faces[0] : await fitStreet(lon, lat);
    return { ...developments.siteOn(frame, lon, lat), near, wet: onWater(lon, lat), faces: faces.filter((f) => f === frame || !noRoom({ frame: f })).slice(0, 4) };
  };
  const inArea = (p, lon, lat) => (p.c.within ? p.c.within(lon, lat) : p.c.zones.includes(developments.zoneOf(lon, lat)));
  // (a sliver between streets, up against track, or in water)
  const noRoom = ({ frame: f, wet }) => wet || f.blocked || (f.room && (f.room.left + f.room.right < 30 || f.room.back < 20));
  // The design on a new site: sized to it again if it is still as it started, else kept, moved onto the block.
  const setSite = (p, lon, lat, site) => {
    const old = p.lon === lon && p.lat === lat ? p.site : null; // (turned to another street where it is)
    const was = old?.frame;
    Object.assign(p, { lon, lat, site, under: null, underKey: null });
    if (!p.edited) { const { sel } = p; startFrom(p.form); p.sel = p.custom.parts[sel] ? sel : null; return; }
    const c = p.custom;
    if (c.lot.poly || c.parts.some(free)) {
      const B = site.frame;
      if (was && was !== B) { // everything stays where it stands, only the street it faces changes
        const to = (q) => fromMap(B, ...toMap(was, ...q));
        for (const k of ['block', 'inner']) if (old[k]) site[k] = old[k].map(to);
        const deg = ((Math.atan2(was.uy, was.ux) - Math.atan2(B.uy, B.ux)) * 180) / Math.PI;
        for (const q of c.parts) { const [x, y] = to([q.x, q.y + q.d / 2]); turnTo(Object.assign(q, { x, y: y - q.d / 2 }), (q.turn ?? 0) + deg); }
        if (c.lot.poly) c.lot = lotOf(ccw(c.lot.poly.map(to)));
      } else if (c.lot.poly) c.lot = blockLot();
      if (!c.lot.poly) { const b = boundsOf(c.parts.map(outline)); c.lot = { x0: Math.floor(b.x0 - 3), x1: Math.ceil(b.x1 + 3), y1: Math.ceil(b.y1 + 3) }; }
      for (const q of c.parts) if (!q.fill || !fillPart(q, c.lot)) settle(q);
      fitLot();
      return;
    }
    const L = c.lot;
    const R = site.frame.room ?? { left: 125, right: 125, back: 120 };
    const w = Math.min(L.x1 - L.x0, R.left + R.right);
    const dx = clamp(L.x0, -R.left, R.right - w) - L.x0;
    Object.assign(L, { x0: L.x0 + dx, x1: L.x0 + dx + w, y1: Math.min(L.y1, Math.max(20, R.back)) });
    for (const q of p.custom.parts) { q.x += dx; keepIn(q); }
  };
  // The parking lot it is built on, if any: the one under its middle, or where you clicked.
  const parkingUnder = (p) => {
    const f = p.frame ?? p.site.frame;
    const L = p.custom.lot;
    const mid = lotRing({ frame: f, massing: { lot: L } }).slice(0, -1).reduce((a, q, i, l) => [a[0] + q[0] / l.length, a[1] + q[1] / l.length], [0, 0]);
    const [x, y] = fromMap(f, p.lon, p.lat);
    return parking?.at(...mid) ?? (x >= L.x0 && x <= L.x1 && y >= 0 && y <= L.y1 ? parking?.at(p.lon, p.lat) : null) ?? null;
  };
  // The site's whole block as a polygon in its frame, and what may be built on: 3 m in from its edges.
  const blockOf = () => {
    const { site, lon, lat, custom } = devPick;
    const L = custom?.lot;
    return site.block ??= blockAround(site.frame, fromMap(site.frame, lon, lat)) ?? (L && blockAround(site.frame, [(L.x0 + L.x1) / 2, L.y1 / 2]))
      ?? blockAround(site.frame, [0, 12]) ?? lotPoly({ x0: -site.frame.room.left, x1: site.frame.room.right, y1: site.frame.room.back });
  };
  const innerOf = () => (devPick.site.inner ??= inset(blockOf(), 3) ?? blockOf());
  const blockLot = () => lotOf(blockOf());
  const free = (q) => !!q.turn || q.shape === 'poly';
  const turnTo = (q, deg) => { const a = ((((deg + 180) % 360) + 360) % 360) - 180; if (Math.abs(a) < 0.5) delete q.turn; else q.turn = Math.round(a * 10) / 10; };
  const reset = (q, to) => { for (const k of Object.keys(q)) delete q[k]; return Object.assign(q, to); };
  // A part kept on the block, whatever its shape: it slides along the edge it meets, else goes as far as it can from where
  // it last was (old); with no such place it shrinks toward the block's middle.
  const settle = (q, old) => {
    if (!devPick.custom.lot.poly && !free(q)) { keepIn(q); return; }
    const R = innerOf();
    const ok = () => within(R, outline(q));
    if (ok()) return;
    if (old) {
      const to = { ...q };
      for (const t of [{ x: old.x }, { y: old.y }]) { reset(q, { ...to, ...t }); if (ok()) return; }
      for (let t = 0.9; t > 0.05; t -= 0.1) {
        reset(q, to);
        for (const k of ['x', 'y', 'w', 'd']) q[k] = old[k] + (to[k] - old[k]) * t;
        if (ok()) return;
      }
      if (ok(reset(q, old))) return;
    }
    const { p: [mx, my] } = innermost(R);
    for (let k = 0; k < 30 && !ok(); k++) {
      const m = k < 3 ? 0.01 : 0.12;
      const [x, y] = [q.x + (mx - q.x) * m, q.y + q.d / 2 + (my - q.y - q.d / 2) * m];
      const s = k < 3 ? 0.99 : 0.93;
      Object.assign(q, { w: q.w * s, d: q.d * s, x });
      q.y = y - q.d / 2;
    }
  };
  // A size typed for a free shape: moved to the nearest spot it fits, its other side a little shorter if it must be.
  const roomFor = (q, key) => {
    if (!devPick.custom.lot.poly && !free(q)) return false;
    const R = innerOf();
    const b = boundsOf([R]);
    const was = { ...q };
    const at = [q.x, q.y + q.d / 2];
    const spots = [at];
    for (let i = 1; i < 16; i++) for (let j = 1; j < 16; j++) spots.push([b.x0 + ((b.x1 - b.x0) * i) / 16, b.y0 + ((b.y1 - b.y0) * j) / 16]);
    spots.sort((m, n) => Math.hypot(m[0] - at[0], m[1] - at[1]) - Math.hypot(n[0] - at[0], n[1] - at[1]));
    const other = key === 'w' ? 'd' : 'w';
    for (const s of [1, 0.96, 0.92, 0.86, 0.8]) {
      q[other] = was[other] * s;
      for (const [x, y] of spots) { q.x = x; q.y = y - q.d / 2; if (within(R, outline(q))) return true; }
    }
    reset(q, was);
    return false;
  };
  // A part kept on the block (3 m off its streets), the lot grown round it.
  const keepIn = (q) => {
    const f = devPick.site.frame;
    const L = devPick.custom.lot;
    const { left, right } = limitsOf(f, L);
    const lo = -left + 3, hi = right - 3;
    q.w = Math.min(q.w, Math.max(8, hi - lo));
    q.x = clamp(q.x, lo + q.w / 2, Math.max(lo + q.w / 2, hi - q.w / 2));
    L.x0 = Math.min(L.x0, Math.floor(q.x - q.w / 2 - 3));
    L.x1 = Math.max(L.x1, Math.ceil(q.x + q.w / 2 + 3));
    const back = limitsOf(f, L).back - 3;
    q.d = Math.min(q.d, Math.max(8, back));
    q.y = clamp(q.y, 0, Math.max(0, back - q.d));
    L.y1 = Math.max(L.y1, Math.ceil(q.y + q.d + 3));
  };
  // The towers standing on a block.
  const onTop = (c, q) => (q.kind !== 'block' ? [] : c.parts.filter((t) => t.kind === 'tower' && onBlock(q, t)));
  // The lot grown round its parts: a rectangle while the block has room for one, else the whole block.
  const fitLot = () => {
    const c = devPick.custom;
    const L = c.lot;
    if (L.poly) { if (!c.parts.every((q) => within(L.poly, outline(q), 0.5))) c.lot = blockLot(); return; }
    if (c.parts.some(free)) {
      const b = boundsOf(c.parts.map(outline));
      const N = { x0: Math.min(L.x0, Math.floor(b.x0 - 3)), x1: Math.max(L.x1, Math.ceil(b.x1 + 3)), y1: Math.max(L.y1, Math.ceil(b.y1 + 3)) };
      if (within(blockOf(), lotPoly(N), 4)) Object.assign(L, N); else c.lot = blockLot();
      return;
    }
    for (const q of c.parts) {
      L.x0 = Math.min(L.x0, Math.floor(q.x - q.w / 2 - 3));
      L.x1 = Math.max(L.x1, Math.ceil(q.x + q.w / 2 + 3));
      L.y1 = Math.max(L.y1, Math.ceil(q.y + q.d + 3));
    }
  };
  // Where a copy of a part fits, nearest first and in line with it if it can be: on the same podium, clear of the others
  // (further apart while there is room). Returns [dx, dy], or null.
  const cloneSpot = (c, q) => {
    const f = devPick.site.frame;
    const L = c.lot;
    const Q = outline(q);
    const at = (dx, dy) => Q.map(([x, y]) => [x + dx, y + dy]);
    const onSite = (A) => {
      if (L.poly || free(q)) return within(innerOf(), A);
      const b = boundsOf([A]);
      const N = { x0: Math.min(L.x0, b.x0 - 3), x1: Math.max(L.x1, b.x1 + 3), y1: Math.max(L.y1, b.y1 + 3) };
      const R = limitsOf(f, N);
      return b.x0 >= 3 - R.left && b.x1 <= R.right - 3 && b.y0 >= 0 && b.y1 <= R.back - 3;
    };
    const base = q.kind === 'tower' ? c.parts.find((b) => b.kind === 'block' && onBlock(b, q)) : null;
    const b = boundsOf([L.poly || free(q) ? innerOf() : Q]);
    const box = L.poly || free(q) ? b : { x0: L.x0 - LOT_M[0], x1: L.x1 + LOT_M[0], y0: 0, y1: LOT_M[1] };
    const [cx, cy] = [q.x, q.y + q.d / 2];
    const upon = (o, A) => A.every((p) => plates(o).some((B) => inside(p, B))); // (not over its courtyard)
    const whole = base && upon(base, Q);
    const grid = [];
    for (let x = box.x0; x <= box.x1; x += 4) for (let y = box.y0; y <= box.y1; y += 4) grid.push([Math.round(x - cx), Math.round(y - cy)]);
    for (const on of base ? [base, null] : [null]) {
      const others = c.parts.filter((o) => o !== on).flatMap((o) => plates(o));
      for (const gap of q.kind === 'tower' ? [20, 12, 3] : [12, 3]) {
        const beside = [1, 2, 3, 4].flatMap((k) => [[k * (q.w + gap), 0], [-k * (q.w + gap), 0], [0, k * (q.d + gap)], [0, -k * (q.d + gap)]]);
        const near = (l) => l.sort((m, n) => Math.hypot(...m) - Math.hypot(...n));
        for (const [dx, dy] of [...near(turned(beside, q.turn ?? 0, [0, 0])), ...near(grid)]) {
          const A = at(dx, dy);
          if (onSite(A) && (!on || (within(outline(on), A) && (whole ? upon(on, A) : onBlock(on, { ...q, x: q.x + dx, y: q.y + dy })))) && others.every((o) => between(A, o) >= gap - 0.5)) return [dx, dy];
        }
      }
    }
    return null;
  };
  const designView = () => {
    const p = devPick;
    const c = p.custom;
    const m = design({ custom: c, setting: p.site.setting, seed: p.seed, limits: limitsNear(p.site.setting, p.site.near) });
    const own = !!p.c.own;
    const offices = useOf(p) === 'offices';
    const share = m.cost * (p.c.own?.pay ?? DEVS.partner.share);
    const total = Object.values(c.mix).reduce((a, b) => a + b, 0) || 1;
    const part = p.sel != null ? c.parts[p.sel] : null;
    const counts = {};
    const parts = c.parts.map((q) => {
      const label = onTop(c, q).length ? 'Podium' : EDIT.kinds[q.kind].label;
      counts[label] = (counts[label] ?? 0) + 1;
      return { label: `${label} ${counts[label]}`, line: `${q.storeys} storey${q.storeys > 1 ? 's' : ''} · ${Math.round(q.w)} × ${Math.round(q.d)} m` };
    });
    // The streets it could face, clockwise so that they stay in place; one there twice says which side of it.
    const side = (f) => ['north', 'east', 'south', 'west'][Math.round(Math.atan2(-f.vx, -f.vy) / (Math.PI / 2) + 4) % 4];
    const at = (f) => (Math.atan2(-f.vx, -f.vy) + 2 * Math.PI) % (2 * Math.PI);
    p.faces = [...(p.site.faces ?? [])].sort((a, b) => at(a) - at(b));
    const named = (f) => f.name || 'New street';
    const faces = p.faces.map((f) => ({ on: f === p.site.frame, label: p.faces.some((g) => g !== f && named(g) === named(f)) ? `${named(f)}, ${side(f)}` : named(f) }));
    return { title: p.c.title, note: SETTING[p.site.setting], faces, most: LOT_M, offices, starts: [...formsFor(useOf(p), p.site.setting).map((f) => [f, FORMS[f].label]), ['fill', 'Fill the block']],
      drawing: !!p.draw, whole: !!c.lot.poly && areaOf(c.lot.poly) > 0.99 * areaOf(blockOf()), canCourt: part?.kind === 'block' && Math.min(part.w, part.d) >= EDIT.courtMin,
      parts, sel: p.sel, part, kinds: EDIT.kinds, shapeLabels: EDIT.shapeLabels, mats: EDIT.mats, adds: offices ? ADDS.filter(([a]) => a !== 'row') : ADDS,
      canShop: !!part && part.kind !== 'row' && baseOf(c, part) === 0,
      mix: c.mix, mixPct: Object.fromEntries(Object.entries(c.mix).map(([k, w]) => [k, Math.round((100 * w) / total)])),
      unitLabels: Object.fromEntries(Object.entries(EDIT.units).map(([k, u]) => [k, u.label])), car: c.car, bike: c.bike,
      stats: { height: Math.round(m.height), storeys: Math.max(1, Math.round(m.height / (offices ? 4 : 3.3))), limitH: m.limit.heightM, nearH: m.limit.nearH, nearFsi: m.limit.nearFsi, floorM2: m.floorM2,
        fsi: m.fsi, limitFsi: m.limit.fsi, homes: m.homes, byType: m.byType, units: m.units, people: m.people, jobs: m.jobs, shopJobs: m.shopJobs,
        cars: m.cars, bikes: m.bikes, levels: m.levels, cost: m.cost, share, budget: p.c.budget,
        approvalDays: m.approvalDays, standing: m.standing,
        buildDays: Math.min(DEV.buildDays[1], DEV.buildDays[0] + Math.round(m.height / 5)),
        rentYear: own ? m.cost * p.c.own.rentYield : share * DEVS.partner.rentYield },
      under: p.under && { lost: p.under.lost, res: p.under.res, jobs: p.under.jobs, standing: Math.min(DISPLACE.max, Math.round((p.under.res / DISPLACE.perPoint) * 2) / 2) },
      own, payPct: own ? Math.round(p.c.own.pay * 100) : 0, lot: p.lot && { spaces: spacesLost(p.lot.spaces, c.lot) }, money, canAfford: share <= finance.available,
      clash: developments.clash({ frame: p.site.frame, massing: m }, [], true)?.name ?? null, green: greenLost(greenAt({ frame: p.site.frame, massing: m })), m };
  };
  // Your green spaces under a lot, and the Community standing building on them costs.
  const greenAt = (d) => demolitions.greenUnder(lotRing(d).slice(0, -1));
  const buildOnGreen = (list, d) => {
    if (!list.length) return;
    contracts.adjust('community', -greenLost(list), `${d.name} takes green space.`, { dev: d.id });
    sim?.postMessage({ type: 'demolish', list: demolitions.buildOn(list) });
  };
  const preview = (m) => {
    // (open for days: drawn in its materials, not the gold of a building just finished)
    const d = { id: 'preview', name: '', frame: devPick.site.frame, massing: m, state: 'open', openDays: 2, occupancy: 0 };
    devPick.frame = frameOf(d);
    drawDevelopments(map, [...developments.list, d]);
    setGhostLot(map, lotRing(d));
    setDesignHandles(map, devPick.draw ? null : d, devPick.custom, devPick.sel);
  };
  // Who the lot would displace (the worker counts the people in the city's buildings under it), asked a moment after
  // the lot stops changing.
  let underReq = 0;
  let underTimer = 0;
  const askUnder = () => {
    clearTimeout(underTimer);
    underTimer = setTimeout(() => {
      const p = devPick;
      if (!p?.custom || !sim) return;
      const ring = lotRing({ frame: p.site.frame, massing: { lot: p.custom.lot } });
      const key = JSON.stringify(ring);
      if (key === p.underKey) return;
      p.underKey = key;
      p.underReq = ++underReq;
      sim.postMessage({ type: 'underLot', req: underReq, ring });
      // No answer (a simulation older than this page, cached by the browser): said, rather than counting for ever.
      const req = underReq;
      setTimeout(() => { if (devPick === p && p.underReq === req && !p.under) { p.under = { lost: true }; p.update?.(designView()); } }, 5000);
    }, 150);
  };
  const quick = () => { const w = designView(); preview(w.m); devPick.update(w); askUnder(); }; // the map and numbers only
  const renderDesign = () => {
    const p = devPick;
    p.lot = parkingUnder(p);
    const v = designView();
    preview(v.m);
    askUnder();
    const part = () => p.custom.parts[p.sel];
    p.update = showDesign(panel, v, {
      start: (f) => { startFrom(f); renderDesign(); },
      select: (k) => { p.sel = k; renderDesign(); },
      face: (k) => { setSite(p, p.lon, p.lat, { ...developments.siteOn(p.faces[k], p.lon, p.lat), near: p.site.near, faces: p.site.faces }); renderDesign(); },
      whole: () => { p.edited = true; p.custom.lot = blockLot(); renderDesign(); },
      draw: () => {
        if (p.draw) { endDraw(false); return; }
        p.draw = [];
        p.sel = null;
        map.doubleClickZoom.disable();
        map.getCanvas().style.cursor = 'crosshair';
        renderDesign();
      },
      add: (a) => {
        p.edited = true;
        const L = p.custom.lot;
        const q = { ...EDIT.adds[a], ...(a === 'tower' && useOf(p) === 'offices' ? EDIT.officeTower : {}), x: Math.round((L.x0 + L.x1) / 2), y: 0, retail: false, mat: (part() ?? p.custom.parts.at(-1))?.mat ?? 'brick' };
        q.y = Math.round(Math.max(3, L.y1 / 2 - q.d / 2));
        settle(q);
        p.custom.parts.push(q);
        p.sel = p.custom.parts.length - 1;
        fitLot();
        renderDesign();
      },
      set: (key, val) => {
        const q = part();
        if (!q) return;
        const K = EDIT.kinds[q.kind];
        p.edited = true;
        const old = { ...q };
        if (key === 'shape' && val === 'poly') { if (q.shape !== 'poly') setOutline(q, outline(q)); }
        else if (key === 'storeys') q.storeys = clamp(Math.round(val) || K.storeys[0], K.storeys[0], K.storeys[1]);
        else if (key === 'step') q.step = clamp(Math.round(val) || 0, 0, q.storeys - 1);
        else if (key === 'w' || key === 'd') q[key] = clamp(Math.round(val) || EDIT.minSize, EDIT.minSize, LOT_M[key === 'w' ? 0 : 1]);
        else q[key] = val;
        if (key === 'shape' && val !== 'poly') delete q.pts;
        if (['shape', 'w', 'd'].includes(key)) delete q.fill;
        q.step = Math.min(q.step, q.storeys - 1);
        if (key !== 'w' && key !== 'd') settle(q); else if (!roomFor(q, key)) settle(q, old);
        fitLot();
        renderDesign();
      },
      clone: () => { // (a podium with the towers on it)
        const c = p.custom;
        const q = part();
        const to = q && cloneSpot(c, q);
        if (!to) { toasts.show({ text: 'No room for another.', tone: 'warn' }); return; }
        p.edited = true;
        const copies = [q, ...onTop(c, q)].map((o) => { const n = { ...structuredClone(o), x: o.x + to[0], y: o.y + to[1] }; delete n.fill; return n; });
        p.sel = c.parts.length;
        c.parts.push(...copies);
        fitLot();
        renderDesign();
      },
      remove: () => { p.edited = true; p.custom.parts.splice(p.sel, 1); p.sel = null; renderDesign(); },
      mix: (k, dd) => {
        const mix = p.custom.mix;
        p.edited = true;
        mix[k] = clamp(mix[k] + dd, 0, 100);
        if (!Object.values(mix).some((w) => w > 0)) mix[k] = 10; // some homes of some size
        renderDesign();
      },
      parking: (k, val) => { p.edited = true; p.custom[k] = val; quick(); },
      place: placeDev, move: pickHint, cancel: cancelDevPick,
    });
  };
  // Dragging a handle (setDesignHandles): a part's middle or back corner, or one of the lot's edges.
  let drag = null;
  const endDrag = () => { if (drag) { drag = null; map.dragPan.enable(); } };
  let dragged = null; // as it started: {from: the lngLat, lon, lat, custom, n: the last site asked for, last: the part or
  // lot as it last fitted}
  map.on('mousedown', 'dz-handle', (e) => {
    if (!devPick?.custom) return;
    e.preventDefault();
    drag = e.features[0].properties.h;
    dragged = { from: e.lngLat, lon: devPick.lon, lat: devPick.lat, custom: structuredClone(devPick.custom), n: 0 };
    // (a middle becomes a corner, then drags as one)
    const [, lot, mid, i] = drag.match(/^(l?)(m)(\d+)$/) ?? [];
    if (mid) {
      const c = dragged.custom;
      const q = c.parts[devPick.sel];
      const Q = lot ? [...c.lot.poly] : outline(q);
      const [a, b] = [Q[+i], Q[(+i + 1) % Q.length]];
      Q.splice(+i + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      if (lot) c.lot.poly = Q; else setOutline(q, Q);
      drag = `${lot}c${+i + 1}`;
    }
    map.dragPan.disable();
  });
  // The whole site moves fitted to its block as it goes, keeping its street while it can, and stops at the area's edge.
  const dragSite = async (to) => {
    const p = devPick;
    const s = dragged;
    const lon = s.lon + to.lng - s.from.lng;
    const lat = s.lat + to.lat - s.from.lat;
    if (!inArea(p, lon, lat)) return;
    const n = ++s.n;
    const site = await siteAt(lon, lat, p.site.frame);
    if (devPick !== p || dragged !== s || s.n !== n || noRoom(site)) return;
    p.custom = structuredClone(s.custom); // (as it was: a tight spot on the way must not shrink it)
    setSite(p, lon, lat, site);
    quick();
  };
  const dragTo = (e) => {
    if (drag === 'site') { dragSite(e.lngLat); return; }
    const p = devPick;
    p.edited = true;
    p.custom = structuredClone(dragged.custom);
    const c = p.custom;
    const L = c.lot;
    const R = limitsOf(p.site.frame, L);
    const box = boundsOf(c.parts.map(outline));
    const [x, y] = fromMap(p.frame, e.lngLat.lng, e.lngLat.lat);
    const q = p.sel != null ? c.parts[p.sel] : null;
    const corner = drag.match(/^(l?)c(\d+)$/);
    const old = dragged.last ?? (q && { ...q });
    if (corner && !corner[1] && q) { // a corner of a part
      const Q = outline(q);
      Q[+corner[2]] = snapInto(innerOf(), [x, y]);
      if (simple(Q) && areaOf(Q) >= EDIT.minSize ** 2 && within(innerOf(), Q)) { setOutline(q, Q); delete q.fill; } else reset(q, old);
      dragged.last = { ...q };
    } else if (corner && L.poly) { // a corner of the lot; what fills it follows
      const Q = [...L.poly];
      Q[+corner[2]] = snapInto(blockOf(), [x, y]);
      if (simple(Q) && within(blockOf(), Q, 0.5) && c.parts.every((r) => (r.fill ? fillPart(r, { poly: Q }) : within(Q, outline(r), 0.5)))) dragged.last = lotOf(Q);
      if (dragged.last) { c.lot = structuredClone(dragged.last); for (const r of c.parts) if (r.fill) fillPart(r, c.lot); }
      quick();
      return;
    } else if (drag === 'turn' && q) {
      // Square to the block's edges, within 4° of it.
      const deg = (Math.atan2(y - q.y - q.d / 2, x - q.x) * 180) / Math.PI - 90;
      const B = blockOf();
      const off = [0, ...B.map(([ax, ay], i) => { const [bx, by] = B[(i + 1) % B.length]; return (Math.atan2(by - ay, bx - ax) * 180) / Math.PI; })]
        .map((e) => ((((deg - e + 45) % 90) + 90) % 90) - 45).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
      turnTo(q, Math.round(deg - (Math.abs(off) < 4 ? off : 0)));
      if (Math.abs(off) < 4) turnTo(q, deg - off);
      delete q.fill;
      settle(q, old);
      dragged.last = { ...q };
    } else if (drag === 'move' && q) {
      const carried = onTop(c, q).map((t) => [t, t.x - q.x, t.y - q.y]);
      q.x = Math.round(x);
      q.y = Math.round(y - q.d / 2);
      delete q.fill;
      settle(q, old);
      dragged.last = { ...q };
      for (const [t, dx, dy] of carried) { t.x = q.x + dx; t.y = q.y + dy; settle(t); }
    } else if (drag === 'size' && q && (L.poly || free(q))) { // its opposite corner stays where it is
      const mid = [q.x, q.y + q.d / 2];
      const [[fx, fy]] = [turned([[q.x - q.w / 2, q.y]], q.turn, mid)];
      const [[lx, ly]] = [turned([[x, y]], -(q.turn ?? 0), [fx, fy])];
      q.w = clamp(Math.round(lx - fx), EDIT.minSize, LOT_M[0]);
      q.d = clamp(Math.round(ly - fy), EDIT.minSize, LOT_M[1]);
      const [[cx, cy]] = [turned([[fx + q.w / 2, fy + q.d / 2]], q.turn, [fx, fy])];
      q.x = cx;
      q.y = cy - q.d / 2;
      settle(q, old);
      dragged.last = { ...q };
    } else if (drag === 'size' && q) {
      const x0 = q.x - q.w / 2;
      q.w = clamp(Math.round(x - x0), EDIT.minSize, Math.max(EDIT.minSize, R.right - 3 - x0));
      q.d = clamp(Math.round(y - q.y), EDIT.minSize, Math.max(EDIT.minSize, R.back - 3 - q.y));
      q.x = x0 + q.w / 2;
      keepIn(q);
    } else if (drag === 'lot-x0') {
      const inner = Math.min(box.x0 - 3, L.x1 - 20);
      L.x0 = clamp(Math.round(x), Math.min(-R.left, inner), inner);
    } else if (drag === 'lot-x1') {
      const inner = Math.max(box.x1 + 3, L.x0 + 20);
      L.x1 = clamp(Math.round(x), inner, Math.max(R.right, inner));
    } else if (drag === 'lot-y1') {
      const inner = Math.max(box.y1 + 3, 20);
      L.y1 = clamp(Math.round(y), inner, Math.max(inner, R.back));
    }
    fitLot();
    quick();
  };
  map.on('mouseup', () => {
    if (!drag) return;
    const corner = drag.match(/^(l?)c\d+$/); // (a corner dropped on its neighbour, or on the line between two, is gone)
    if (corner && devPick?.custom) {
      const c = devPick.custom;
      const q = c.parts[devPick.sel];
      const Q = tidy(corner[1] ? c.lot.poly : outline(q));
      if (simple(Q)) { if (corner[1]) c.lot = lotOf(Q); else setOutline(q, Q); fitLot(); }
    }
    endDrag();
    dragged = null;
    if (devPick?.custom) renderDesign();
  });
  // Drawing a building: a click a corner, kept on the block; the first again, a double click or Enter closes it. While the
  // design is as it started, the drawn one takes its place, as tall as the budget pays for.
  const drawAt = (e) => snapInto(innerOf(), fromMap(devPick.frame, e.lngLat.lng, e.lngLat.lat));
  const drawLine = (more = []) => setDrawing(map, [...devPick.draw, ...more].map(([x, y]) => toMap(devPick.frame, x, y)));
  const endDraw = (done) => {
    const p = devPick;
    let Q = tidy(ccw(p.draw));
    p.draw = null;
    setDrawing(map, null);
    map.doubleClickZoom.enable();
    map.getCanvas().style.cursor = '';
    if (done) {
      if (simple(Q) && !within(innerOf(), Q)) Q = clipTo(innerOf(), Q) ?? [];
      if (!simple(Q) || areaOf(Q) < EDIT.minSize ** 2) toasts.show({ text: Q.length > 2 && areaOf(Q) >= EDIT.minSize ** 2 ? 'The outline crosses itself: draw it again.' : 'Too small: draw it bigger.', tone: 'warn' });
      else {
        const c = p.custom;
        const q = { kind: 'block', storeys: 6, step: 0, retail: false, mat: c.parts.at(-1)?.mat ?? 'brick' };
        setOutline(q, Q);
        q.court = Math.min(q.w, q.d) >= EDIT.courtMin;
        if (!p.edited) { sizeTo(q, p.c.budget); c.parts = []; c.lot = { x0: Infinity, x1: -Infinity, y1: 0 }; }
        p.edited = true;
        c.parts.push(q);
        p.sel = c.parts.length - 1;
        fitLot();
      }
    }
    renderDesign();
  };
  const drawClick = (e) => {
    const p = devPick;
    const first = p.draw[0] && map.project(toMap(p.frame, ...p.draw[0]));
    if (p.draw.length > 2 && (e.originalEvent.detail > 1 || Math.hypot(first.x - e.point.x, first.y - e.point.y) < 14)) { endDraw(true); return; }
    if (e.originalEvent.detail > 1) return;
    p.draw.push(drawAt(e));
    drawLine();
  };
  // The lot a click would give, as the cursor moves over the area.
  let ghostReq = 0;
  const hoverSite = async (e) => {
    const p = devPick;
    const { lng, lat } = e.lngLat;
    const n = ++ghostReq;
    const ok = inArea(p, lng, lat);
    map.getCanvas().style.cursor = ok ? 'crosshair' : 'not-allowed';
    if (!ok) { setGhostLot(map, null); return; }
    await new Promise(requestAnimationFrame);
    if (n !== ghostReq || devPick !== p || p.custom) return;
    const site = await siteAt(lng, lat);
    if (n !== ghostReq || devPick !== p || p.custom) return;
    if (noRoom(site)) { map.getCanvas().style.cursor = 'not-allowed'; setGhostLot(map, null); return; }
    const c = starter({ form: formsFor(useOf(p), site.setting)[0], use: useOf(p), budget: p.c.budget, room: site.frame.room, setting: site.setting, seed: p.seed });
    setGhostLot(map, lotRing({ frame: site.frame, massing: { lot: c.lot } }));
  };
  // A click on the map while designing picks the part clicked; elsewhere, it moves the site there while the design is
  // still as it started.
  const designClick = (e) => {
    const f = map.queryRenderedFeatures(e.point, { layers: [is3D ? 'dev-3d' : 'dev-flat'] }).find((x) => x.properties.dev === 'preview');
    const k = f ? f.properties.part : -1;
    if (k >= 0) { devPick.sel = k; renderDesign(); return true; }
    return devPick.edited || !!f;
  };
  const pickClick = async (e) => {
    const p = devPick;
    if (p.draw) { drawClick(e); return; }
    const { lng, lat } = e.lngLat;
    if (p.custom && (designClick(e) || !inArea(p, lng, lat))) return;
    if (!inArea(p, lng, lat)) {
      toasts.show({ text: p.c.own ? `Pick a spot within ${DEVS.public.radiusM} m of a subway, LRT or frequent GO station.` : 'Pick a spot inside the purple area, near the stations.', tone: 'warn' });
      return;
    }
    const site = await siteAt(lng, lat);
    if (devPick !== p) return;
    if (noRoom(site)) { toasts.show({ text: 'No room for a lot there.', tone: 'warn' }); return; }
    setGhostLot(map, null);
    map.getCanvas().style.cursor = '';
    const forms = formsFor(useOf(p), site.setting);
    if (p.form !== 'fill' && !forms.includes(p.form)) p.form = forms[0];
    p.edited = false;
    p.sel = null;
    setSite(p, lng, lat, site);
    renderDesign();
  };
  const placeDev = async () => {
    const p = devPick;
    const v = designView();
    if (v.clash) { toasts.show({ text: `Its lot overlaps ${v.clash}: move or shrink it.`, tone: 'warn' }); return; }
    if (!finance.invest(v.stats.share)) { toasts.show({ text: `Not enough money for ${v.own ? 'it' : 'your share'}.`, tone: 'warn' }); return; }
    const c = p.c;
    const lot = p.lot && { id: p.lot.id, spaces: p.lot.spaces };
    // Its place: where you clicked, or the nearest point of its lot to it.
    const f = p.site.frame;
    const [x, y] = fromMap(f, p.lon, p.lat);
    const L = p.custom.lot;
    const [mx, my] = f.centre ? [0, 0] : [clamp(x, L.x0, L.x1) - x, clamp(y, 0, L.y1) - y];
    const [lon, lat] = [p.lon + (mx * f.ux + my * f.vx) / zones.hex.kx, p.lat + (mx * f.uy + my * f.vy) / zones.hex.ky];
    const site = { frame: f, zone: p.site.zone, setting: p.site.setting };
    const near = c.stations[c.points.reduce((best, [x, y], i) => {
      const dd = Math.hypot((x - p.lon) * zones.hex.kx, (y - p.lat) * zones.hex.ky);
      return dd < best[1] ? [i, dd] : best;
    }, [0, Infinity])[0]]; // named for the station nearest it
    const m = v.m;
    const green = greenAt({ frame: f, massing: m });
    if (c.own) {
      const T = c.own;
      const housing = T.use === 'homes';
      const d = await developments.add({ name: nameOf(`${near} ${housing ? 'Commons' : 'Offices'}`), lon, lat, site, use: m.use, custom: structuredClone(p.custom),
        seed: p.seed, announceDays: m.approvalDays, approval: m.approvalDays > 0, source: T.title, lot,
        partner: { share: 1, yield: T.rentYield, public: true } });
      const paid = `${money(v.stats.share)}, ${v.payPct}% of the cost`;
      contracts.note(m.approvalDays ? `${d.name}${housing ? ' (public housing)' : ''} is in approval for ${m.approvalDays} days before work starts: ${paid}.`
        : `Work started on ${d.name}${housing ? ', public housing' : ''}: ${paid}.`, housing ? 'community' : 'employers', 0, { dev: d.id });
      if (m.standing) contracts.adjust('community', -m.standing, `Neighbours object to ${d.name}, over what the site allows.`, { dev: d.id });
      buildOnGreen(green, d);
      showMoney();
      endDevPick();
      selectDev(d.id);
      goToDev(d);
      return;
    }
    const d = await developments.add({ name: `${near} ${m.use === 'mixed' ? 'Square' : 'Place'}`, lon, lat, site,
      use: m.use, custom: structuredClone(p.custom), seed: p.seed, announceDays: m.approvalDays, approval: m.approvalDays > 0,
      source: c.title, contract: c.id, partner: { share: DEVS.partner.share }, lot });
    contracts.devStarted(c, d);
    const paid = `your ${Math.round(DEVS.partner.share * 100)}% share, ${money(v.stats.share)}`;
    contracts.note(m.approvalDays ? `${d.name} is in approval for ${m.approvalDays} days before work starts: ${paid}.`
      : `Work started on ${d.name}: ${paid}.`, 'developers', 0, { dev: d.id });
    if (m.standing) contracts.adjust('community', -m.standing, `Neighbours object to ${d.name}, over what the site allows.`, { dev: d.id });
    buildOnGreen(green, d);
    showMoney();
    endDevPick();
    selectDev(d.id);
    goToDev(d);
  };
  const goToDev = (d) => {
    if (!is3D) setView(true);
    const f = d.frame;
    const along = (Math.atan2(f.ux, f.uy) * 180) / Math.PI; // the street's bearing
    const facing = (Math.atan2(f.vx, f.vy) * 180) / Math.PI; // from the street to the site
    const zoom = d.massing.height > 60 ? 16.5 : 17.2;
    map.flyTo({ center: [d.lon, d.lat], zoom, pitch: 60, bearing: facing + (along - facing > 0 ? 30 : -30), duration: 2400 });
  };
  window.citydev.goToDev = (id) => goToDev(developments.get(id));
  // The zone panel's Land value section.
  const landSection = (i) => {
    if (!landValue.v || !landValue.access) return;
    const s = landValue.scores(i);
    const a = landValue.access;
    const m = (x) => (x === Infinity || x > 1999 ? 'over 2 km' : `${Math.round(x / 10) * 10} m`);
    const ch = landValue.change(i);
    const el = document.createElement('div');
    el.innerHTML = `<div class="section">Land value</div><dl>
      <dt>Worth</dt><dd>${money(landValue.v[i])} <small class="${ch > 0.005 ? 'pos' : ch < -0.005 ? 'neg' : ''}">${ch >= 0 ? '+' : '−'}${Math.abs(Math.round(ch * 1000) / 10)}% since you took over</small></dd>
      <dt>Transit access</dt><dd>${Math.round(s.total * 100)} of 100</dd>
      <dt>Frequent stop</dt><dd>${m(a.frequentM[i])}</dd>
      <dt>Subway, LRT or GO</dt><dd>${m(a.rapidM[i])}</dd>
      <dt>Jobs within ~45 min</dt><dd>${Math.round(a.reach[i]).toLocaleString('en-CA')} (${Math.round((a.reach[i] / landValue.totalJobs) * 100)}% of the city's)</dd>
    </dl><p class="note">Land value follows transit access and settles over about a year. Near stations you built,
      ${Math.round(LAND.captureRate * 100)}% of the gain comes back to you each year as value capture.</p>`;
    panel.insertBefore(el, panel.querySelector(':scope > .actions'));
  };


  // ---------------- car parking, pricing and park-and-ride (M7 stage 6)
  const n0 = (x) => Math.round(x).toLocaleString('en-CA');
  const HEX_M2 = (Math.sqrt(3) / 2) * zones.hex.acrossM ** 2;
  const LAND_SHARE = 0.35; // of what a zone is worth, its land's part
  const landPrice = (z, m2) => Math.round((((landValue.v?.[z] ?? landValue.worth?.[z] ?? 2e8) * LAND_SHARE * m2) / HEX_M2) / 1e5) * 1e5;
  const lotM2 = (d) => lotArea(d.massing.lot);
  // The levy a zone's drivers pay, dollars a day.
  const levyIn = (z) => Math.max(0, ...pricing.list.filter((a) => a.type === 'levy' && inRing([zones.lon[z], zones.lat[z]], a.ring)).map((a) => a.price));
  // The spaces left in each zone, after a lot is built on, a street changed or jobs moved in: sent to the worker, and drawn.
  let parkTimer = 0;
  const syncParking = () => {
    clearTimeout(parkTimer);
    parkTimer = setTimeout(async () => {
      await parkingReady;
      const c = await curbs();
      const lost = developments.list.filter((d) => d.lot && d.state !== 'announced').map((d) => [d.lon, d.lat, d.lot.spaces]);
      sim?.postMessage({ type: 'parking', supply: supply.update(c, lost) });
      drawParkingPrice();
    }, 300);
  };
  const parkPrice = (z) => parkingPressure(zones.jobsTotal[z], supply?.share?.[z]) * TRIP_KNOBS.parkingWork + levyIn(z);
  const drawParkingPrice = () => { if (density === 'parkPrice') setParkingPrice(map, zones.lon.map((_, z) => parkPrice(z))); };
  let zoneParkEl = null;
  const parkingSection = (i) => {
    if (!supply?.share) return;
    const levy = levyIn(i);
    const p = parkingPressure(zones.jobsTotal[i], supply.share[i]);
    const ch = Math.round((supply.share[i] - 1) * 100);
    const usd = (x) => (x < 0.5 ? 'free' : `$${Math.round(x)}`);
    const el = document.createElement('div');
    el.innerHTML = `<div class="section">Car parking</div><dl>
      <dt>In surface lots</dt><dd>${n0(supply.lots[i])}</dd>
      <dt>On the street</dt><dd>${n0(supply.street[i])}</dd>
      <dt>Private, for its jobs</dt><dd>${n0(supply.priv[i])} <small>estimated</small></dd>
      <dt>Spaces here and next to it</dt><dd>${n0(supply.now[i])}${ch ? ` <small class="${ch > 0 ? 'pos' : 'neg'}">${ch > 0 ? '+' : '−'}${Math.abs(ch)}% since you took over</small>` : ''}</dd>
      <dt>Parking for a work day</dt><dd>${usd(p * TRIP_KNOBS.parkingWork)}${levy ? ` + $${levy} levy` : ''}</dd>
      <dt>Looking for a space</dt><dd>${Math.round(p * TRIP_KNOBS.parkingSearchMin)} min</dd>
      <dt>Cars parked here in a weekday</dt><dd data-parked>…</dd>
    </dl><p class="note">Parking costs more, and takes longer to find, with more jobs and fewer spaces.</p>`;
    panel.insertBefore(el, panel.querySelector(':scope > .actions'));
    zoneParkEl = { zone: i, el: el.querySelector('[data-parked]') };
    sim?.postMessage({ type: 'zoneParking', zone: i });
  };

  // Congestion charges and parking levies.
  const pricing = new Pricing();
  finance.pricingYear = () => pricing.yearCost;
  let areaReq = 0;
  const areaReplies = new Map();
  const countArea = (ring) => new Promise((resolve) => { areaReplies.set(++areaReq, resolve); sim?.postMessage({ type: 'areaCount', req: areaReq, ring }); });
  const areaTitle = (a) => `${PRICING[a.type].label}, ${a.name}`;
  const pricingChanged = (standing, why) => {
    sim?.postMessage({ type: 'pricing', areas: pricing.forSim() });
    for (const [who, d] of Object.entries(standing)) if (d) contracts.adjust(who, d, why);
    drawParkingPrice();
    showMoney();
  };
  const areaTool = new AreaTool(map, document.getElementById('palette'), {
    pricing,
    available: () => finance.available,
    count: countArea,
    fit: (b) => map.fitBounds(b, { padding: { top: 90, bottom: 230, left: fitLeft(), right: 80 }, maxZoom: 15, duration: 700 }),
    name: (ring) => {
      const c = ring.reduce((a, p) => [a[0] + p[0] / ring.length, a[1] + p[1] / ring.length], [0, 0]);
      return zones.neighbourhoods[zones.neighbourhood[developments.zoneOf(...c)]];
    },
    onSave: (a, cost, was) => {
      if (cost.now > 0 && !finance.build(cost.now)) return false;
      const { area, standing } = pricing.set(a);
      const what = area.type === 'charge' ? `$${area.price} to drive in, ${CHARGE_HOURS[area.hours].label.toLowerCase()} (${CHARGE_HOURS[area.hours].note})` : `$${area.price} a day to park`;
      pricingChanged(standing, `${areaTitle(area)}: ${what}`);
      contracts.note(`${areaTitle(area)} ${was ? 'has changed' : 'is on'}: ${what}${cost.now ? ` (${money(cost.now)} to set up)` : ''}.`, null, 0, { tone: 'good' });
      setTimeout(() => selectArea(area.id));
      return true;
    },
    onClose: () => clear(),
  });
  areaTool.draw();
  window.citydev.areaTool = areaTool;
  window.citydev.pricing = pricing;
  // ---------------- buildings demolished (M7 stage 7): the tool, and what a new street runs through
  const drawDemolitions = (but = new Set()) => { // (but: left out, before/after)
    const list = demolitions.list.filter((x) => !but.has(x));
    drawDemolished(map, list);
    setDemolished(map, list.filter((x) => x.done).flatMap((x) => x.bld));
  };
  drawDemolitions();
  setGoneHomes(() => demolitions.goneSim());
  let demoReq = 0;
  const countPeople = (what) => new Promise((resolve) => {
    const ask = () => {
      const req = `demo${++demoReq}`;
      underReplies.set(req, (m) => (m.pending ? setTimeout(ask, 1000) : resolve({ res: m.res, jobs: m.jobs })));
      if (sim) sim.postMessage({ type: 'underLot', req, ...what }); else setTimeout(ask, 1000);
    };
    ask();
  });
  // A development as the tool takes it; blocked: why it can't go.
  const demoDev = (d, taken = demolitions.taken()) => ({ id: d.id, name: d.name, rings: [lotRing(d).slice(0, -1)], m2: Math.round(lotM2(d)), cost: Math.round((d.cost || buildingPrice(0)) / 1e5) * 1e5,
    blocked: taken.devs.has(d.id) ? `${d.name} is already going` : d.state !== 'open' ? `${d.name} isn't finished yet`
      : contracts?.held.some((c) => c.dev === d.id || c.id === d.contract) ? `A contract you hold needs ${d.name}` : null });
  const freeBuilding = (id) => !demolitions.taken().bld.has(id) && !hiddenBuildings().has(id);
  // The city's buildings that stood on a development's lot don't come back with it gone.
  const addDemolition = (x) => {
    const d = demolitions.add(x);
    for (const id of x.devs) {
      const dev = developments.get(id);
      if (dev) buildingsAt({ ring: lotRing(dev).slice(0, -1) }).then((list) => { d.bld.push(...list.map((b) => b.id)); demolitions.save(); drawDemolitions(); });
    }
    return d;
  };
  // One done: its buildings are gone, and its people move out tonight.
  const finishDemolition = (x) => {
    const lots = x.devs.some((id) => developments.get(id)?.use === 'parking');
    for (const id of x.devs) developments.demolish(id);
    if (lots) { sendLots(); syncParking(); }
    sim?.postMessage({ type: 'demolish', list: demolitions.forSim([x]) });
    const what = `${x.title}: ${{ green: 'the green space is open', clear: 'the land is cleared', street: 'buildings in its way' }[x.land]}`;
    const felt = Object.entries(demolishStanding(x)).filter(([, d]) => d);
    for (const [who, d] of felt) contracts.adjust(who, d, what);
    if (!felt.length && x.land !== 'street') contracts.note(`${what}.`, null, 0, { tone: 'good' });
    drawDemolitions();
  };
  const demolishTool = new DemolishTool(map, document.getElementById('palette'), {
    pick: (point) => {
      const dev = map.queryRenderedFeatures(point, { layers: DEV_LAYERS })[0]?.properties.dev;
      if (dev) return { dev };
      const b = map.getZoom() >= 14 ? map.queryRenderedFeatures(point, { layers: [is3D ? 'buildings-3d' : 'building'] })[0] : null;
      if (map.getZoom() < 14) demolishTool.say('Zoom in to click a building');
      return b?.id != null && !b.properties.far && freeBuilding(b.id) ? { bld: b } : null;
    },
    free: freeBuilding,
    dev: (id) => demoDev(developments.get(id)),
    devsIn: (ring) => { const t = demolitions.taken(); return developments.list.filter((d) => { const q = lotRing(d).slice(0, -1); return inRing(q.reduce((a, p) => [a[0] + p[0] / q.length, a[1] + p[1] / q.length], [0, 0]), ring); }).map((d) => demoDev(d, t)); },
    count: countPeople,
    available: () => finance.available,
    onSave: ({ n, name, ...x }) => {
      if (!finance.build(x.cost)) return false;
      const zone = developments.zoneOf(x.lon, x.lat);
      const title = name || `${n === 1 ? 'Building' : `${n} buildings`} in ${zones.neighbourhoods[zones.neighbourhood[zone]]}`;
      addDemolition({ ...x, zone, title, day: today });
      drawDemolitions();
      contracts.note(`Demolition started: ${title} (${money(x.cost)}).`);
      showMoney();
      return true;
    },
    onClose: () => { areaTool.draw(); clear(); },
  });
  window.citydev.demolishTool = demolishTool;
  const openDemolish = (first = null) => { if (!building()) { clear(); demolishTool.open(first); } };
  // What a new street would run through: looked up once for each line drawn, then the plans that waited are worked out again.
  const WAY_HALF = { local: 6, collector: 7.5, arterial: 11, path: 2, ramp: 4 }; // metres either side of its middle
  const inWays = new Map();
  setInWay((ll, type) => {
    const key = `${type}|${JSON.stringify(ll)}`;
    if (inWays.has(key)) return inWays.get(key);
    if (inWays.size > 300) inWays.clear();
    inWays.set(key, undefined);
    const half = WAY_HALF[type] ?? 6;
    const look = async () => {
      const taken = demolitions.taken();
      const list = (await buildingsAt({ line: ll, half })).filter((b) => freeBuilding(b.id));
      const devs = developments.list.filter((d) => nearLine(lotRing(d).slice(0, -1), ll, half - 3)).map((d) => demoDev(d, taken));
      const v = !list.length && !devs.length ? null : { n: list.length + devs.length, bld: list.map((b) => b.id), sim: list.flatMap((b) => b.sim), devs: devs.map((d) => d.id),
        rings: [], shapes: [...list, ...devs].flatMap((b) => b.rings), cost: [...list.map((b) => buildingPrice(b.floor)), ...devs.map((d) => d.cost)].reduce((a, c) => a + c, 0),
        ...(devs.some((d) => d.blocked) ? { blocked: devs.find((d) => d.blocked).blocked } : {}) };
      if (v) Object.assign(v, await countPeople({ sim: v.sim, devs: v.devs }));
      inWays.set(key, v);
      for (const p of streetPlans()) if (!p.project) planEvals.delete(p.id);
      if (streetEditor.active) { streetEditor.update(); return; }
      if (building()) return;
      if (plans.get(selected)?.kind === 'street' && !plans.get(selected).project) renderPlanPanel(plans.get(selected));
      listPlans();
    };
    look();
    return undefined;
  });
  // Does a lot (its four corners) come within half metres of a line?
  const nearLine = (q, ll, half) => {
    const kx = 111320 * Math.cos((ll[0][1] * Math.PI) / 180);
    const m = ([lon, lat]) => [(lon - ll[0][0]) * kx, (lat - ll[0][1]) * 111132];
    const Q = q.map(m);
    const L = ll.map(m);
    const off = (p, a, b) => { const [dx, dy] = [b[0] - a[0], b[1] - a[1]]; const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
    for (let i = 1; i < L.length; i++) {
      const n = Math.max(1, Math.ceil(Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]) / 4));
      for (let k = 0; k <= n; k++) {
        const p = [L[i - 1][0] + ((L[i][0] - L[i - 1][0]) * k) / n, L[i - 1][1] + ((L[i][1] - L[i - 1][1]) * k) / n];
        if (inRing(p, Q) || Q.some((a, j) => off(p, a, Q[(j + 1) % 4]) < half)) return true;
      }
    }
    return false;
  };
  const openPricing = (id = null) => { if (!building()) { clear(); areaTool.open(id); } };
  const selectArea = (id) => {
    const a = pricing.get(id);
    if (building() || !a) return;
    clear();
    const put = (c) => showArea(panel, a, { title: PRICING[a.type].label, price: priceText(a), hours: a.type === 'charge' ? CHARGE_HOURS[a.hours] : null,
      was: a.type === 'charge' ? entering(a.before, a.hours) : a.before.whole ? a.before.work : null,
      now: !c ? null : a.type === 'charge' ? entering(c, a.hours) : c.whole ? c.work : null, year: money(Pricing.cost(a).year), day: finance.days.at(-1)?.[a.type] ? money(finance.days.at(-1)[a.type]) : null,
      several: pricing.list.filter((x) => x.type === a.type).length > 1 },
    { onEdit: () => openPricing(id), onRemove: () => {
      const { standing } = pricing.remove(id);
      pricingChanged(standing, `${areaTitle(a)}: removed`);
      contracts.note(`${areaTitle(a)} is gone: drivers no longer pay it.`);
      areaTool.draw();
      clear();
    }, onClose: clear });
    put(null);
    const shown = panel.firstElementChild;
    countArea(a.ring).then((c) => { if (panel.firstElementChild === shown && !panel.hidden) put(c); });
  };

  // Park-and-ride lots and garages: developments of use 'parking'.
  finance.lotsYear = () => developments.list.filter((d) => d.use === 'parking' && d.state === 'open').reduce((t, d) => t + d.spaces * ECONOMY.lotYear[d.brief.form], 0);
  const sendLots = () => sim?.postMessage({ type: 'lots', list: developments.lotsForSim() });
  const railSites = () => [...rail.stations.filter((s) => s.inCity !== false && s.lines.some((id) => ['subway', 'lrt', 'regional'].includes(linesById[id]?.mode))), ...builtRapid, ...builtGo];
  const nearestStation = (lon, lat) => railSites().reduce((best, s) => {
    const m = Math.hypot((s.lon - lon) * zones.hex.kx, (s.lat - lat) * zones.hex.ky);
    return !best || m < best.m ? { name: s.name, m } : best;
  }, null);
  const underReplies = new Map();
  const parkTool = new ParkTool(map, document.getElementById('palette'), {
    available: () => finance.available,
    near: nearestStation,
    show: (on) => {
      if (!on) { showParking(map, null); showContractAreas(map); return; }
      const near = zones.lon.map((_, z) => z).filter((z) => nearestStation(zones.lon[z], zones.lat[z])?.m <= PARKTOOL.withinM + 150);
      showContractAreas(map, [[near, 'area']]);
      parkingReady.then((pk) => { if (parkTool.active) showParking(map, pk.geojson()); });
    },
    preview: (p) => drawDevelopments(map, p ? [...developments.list, { id: 'preview', name: '', frame: p.frame, massing: p.massing, state: 'open', openDays: 2, occupancy: 0, use: 'parking' }] : developments.list),
    plan: async (d) => {
      const lot = parking?.at(...d.at) ?? null;
      const [lon, lat] = lot ? lot.centre : d.at;
      const paved = lot && d.form === 'parklot'; // (a lot that is there already: bought and fitted out)
      const p = await developments.plan({ lon, lat, use: 'parking', form: d.form, spaces: paved ? Math.min(d.spaces, Math.max(20, lot.spaces)) : d.spaces, seed: 'parking' });
      if (p.massing.spaces < 50) return { error: 'No room there for even 50 cars: pick a bigger block' };
      if (p.frame.blocked) return { error: 'Track, water or a highway is in the way there: pick another place' };
      const clash = developments.clash(p, [], true);
      const under = await new Promise((resolve) => {
        const req = `P${++areaReq}`;
        underReplies.set(req, resolve);
        sim?.postMessage({ type: 'underLot', req, ring: lotRing(p) });
      });
      return { ...p, lon, lat, lot, spaces: p.massing.spaces, station: d.station, clash: clash?.name ?? null, green: greenLost(greenAt(p)), land: landPrice(p.zone, lotM2(p)),
        build: paved ? p.massing.spaces * PARKTOOL.convert : p.massing.cost, days: paved ? 2 : PARKTOOL.buildDays[d.form], year: p.massing.spaces * ECONOMY.lotYear[d.form],
        moves: under.pending ? null : [under.res && `${n0(under.res)} residents`, under.jobs && `${n0(under.jobs)} jobs`].filter(Boolean).join(' and ') };
    },
    onBuild: async (d, p) => {
      if (!finance.build(p.land + p.build)) return false;
      const green = greenAt(p);
      const dev = await developments.add({ name: `${p.station} ${d.form === 'garage' ? 'parking garage' : 'park-and-ride'}`, lon: p.lon, lat: p.lat, use: 'parking', form: d.form, spaces: p.spaces, fee: d.fee,
        seed: 'parking', announceDays: 0, buildDays: p.days, cost: p.land + p.build, source: 'Yours', lot: p.lot && { id: p.lot.id, spaces: p.lot.spaces } });
      contracts.note(`Work started on ${dev.name}: ${n0(dev.spaces)} spaces, ${money(dev.cost)}.`, null, 0, { dev: dev.id });
      buildOnGreen(green, dev);
      parkTool.close();
      showMoney();
      syncParking();
      selectDev(dev.id);
      return true;
    },
    onClose: () => clear(),
  });
  window.citydev.parkTool = parkTool;
  let lotUse = new Map(); // id -> [now, most a day, spaces]
  const openLot = (d) => {
    const m2 = lotM2(d);
    const worth = landPrice(d.zone, m2);
    showParkRide(panel, d, { form: FORMS[d.brief.form].label, stage: stageText(d), money, use: lotUse.get(d.id), worth, maxFee: PARKTOOL.fee[1],
      year: money(d.spaces * ECONOMY.lotYear[d.brief.form]) }, { onGo: () => goToDev(d), onClose: clear,
      onFee: (fee) => { d.fee = fee; developments.save(); sendLots(); openLot(d); },
      onSell: () => {
        developments.drop(d.id);
        finance.sold(worth);
        sendLots();
        syncParking();
        clear();
        showMoney();
        const homes = Math.round(Math.max(40, Math.min(500, (m2 * 1.8) / 85)) / 10) * 10;
        contracts.note(`${d.name} is sold for ${money(worth)}: a developer will build homes on the land.`);
        developments.add({ name: `${d.name.replace(/ (parking garage|park-and-ride)$/, '')} Yards`, lon: d.lon, lat: d.lat, use: 'homes', homes, announceDays: 7, source: 'Infill', infill: true });
      } });
    if (d.state === 'open') sim?.postMessage({ type: 'lotUse' });
  };

  // ---------------- the player's bus routes (M3): listed in the dock, drawn under the rail, edited in place
  let sim = null;
  let saveDay = null; // (the day so far, saved: see saveClock)
  let saveKept = null; // (and what the city has learned)
  let saveClock = null;
  let contracts = null; // set up below
  // The Arcs tab's elements and subtab (drawArcs, below).
  const arcsList = document.getElementById('arcs-list');
  const arcsTabs = document.getElementById('arcs-tabs');
  const arcsBadge = document.getElementById('arcs-badge');
  let arcsSub = 'stories';
  let arcsFresh = 0; // messages new when the inbox was opened (highlighted while it stays open)
  let projectionSaved = false; // the route last drawn was saved (its commute projections stay)
  let openContract = null; // the contract whose details are open
  let closedLines = () => ({ lines: [], suspend: [] }); // rail lines the player runs (set with the projects)
  let extraRows = () => []; // opened new lines, for the Lines table
  let railInfo = () => null; // a rapid-transit contract's grant and attachable plans (set with the projects)
  const applyNetwork = () => {
    const closed = closedLines();
    sim?.postMessage({ type: 'lines', lines: [...network.lineDefs(finance.fleet), ...closed.lines], suspend: closed.suspend, stations: closed.stations ?? [], names: railService.names });
    // Stations bike parking can serve (bike and ride): rail, LRT, GO, streetcar stops, and your lines'.
    setBikeParkStations([...rail.stations.filter((s) => s.inCity !== false), ...rail.stops.filter((s) => s.id.startsWith('SC')), ...(closed.stations ?? [])]
      .map((s) => ({ id: s.id, name: s.name, lon: s.lon, lat: s.lat })));
    sim?.postMessage({ type: 'tph', lines: closed.tph ?? {}, cars: closed.cars });
    contracts?.networkChanged(); // coverage is measured from the network
    if (contracts) drawContracts();
  };
  const readyRoutes = () => network.routes.filter((r) => !needsRouting(r));
  // Buy buses: the routes short of them run fuller timetables at once.
  // (24 m buses only with a route that has the lanes for them)
  const canBuy = (v) => !VEHICLES[v].lanes || [...network.routes, ...(editor.active ? [editor.draft] : [])].some((r) => lanesFor(r, v));
  const buyBuses = (vehicle, n) => {
    if (!canBuy(vehicle) || !finance.buy(vehicle, n)) return false;
    applyNetwork();
    showMoney();
    return true;
  };
  // A route short of buses: how much of its timetable it runs at the busiest time.
  const fleetNote = (r) => {
    if (r.broken) return `Not running: ${r.broken[0].toLowerCase()}${r.broken.slice(1)}. Edit it to run again.`;
    const f = shortage(readyRoutes(), finance.fleet)[r.vehicle].weekday;
    const worst = Math.min(...f.map((x, p) => (r.headways.weekday[p] ? x : 1)));
    if (worst >= 1) return '';
    const short = fleetNeeds(readyRoutes())[r.vehicle] - finance.fleet[r.vehicle];
    return `Short of buses: at the busiest time it runs ${Math.round(worst * 100)}% of its timetable. Buy ${short} more in Finance.`;
  };
  const selectBus = (id, fly = false) => {
    const r = network.get(id);
    if (building() || !r) return;
    clear();
    selected = id;
    lineTable.select(id);
    setBusRoutes(map, network.routes, { selected: id });
    showBusRoute(panel, r, { onEdit: () => editRoute(id), onClose: clear, onNumber: (v) => renumber(r, v), fleetNote: fleetNote(r) });
    addWhereLeft(id);
    if (lastStats) updateLineLive(panel, lastStats.lines[id]);
    if (fly) {
      const b = new maplibregl.LngLatBounds();
      r.dirs.forEach((d) => d.path.forEach((c) => b.extend(c)));
      map.fitBounds(b, { padding: { top: 90, bottom: 60, left: fitLeft(), right: 60 }, maxZoom: 15, duration: 900 });
    }
  };
  // A line of yours (a route or a plan) renumbered in its panel: why not, or null once done. Its number must be free
  // among the city's lines and yours of its kind. A line's extensions take its number, and the name if they had it.
  const renumber = (x, v) => {
    const bus = network.get(x.id) === x;
    const other = rail.lines.find((l) => l.ref === v) ?? (bus ? network.routes : railPlans().filter((p) => !p.extend)).find((y) => y !== x && y.ref === v);
    if (other) return `${v} is ${linesById[other.id] ? other.name : bus ? routeName(other) : planName(other)}`;
    if (bus) {
      x.ref = v;
      network.save();
      applyNetwork();
    } else {
      const was = `${planName(x)} extension`;
      x.ref = v;
      for (const p of railPlans()) if (p.extend?.line === x.id) { p.ref = v; if (p.name === was) p.name = `${planName(x)} extension`; }
      ownCache.clear();
      wholeCache.clear();
      renameDone(x);
      drawChangeList();
    }
    listRoutes();
    drawFinance();
    panel.querySelector('[data-name]').textContent = bus ? routeName(x) : planName(x);
    return null;
  };
  // A bus stop: the routes calling there (and rail lines, if it is a streetcar stop).
  const selectStop = (id) => {
    if (building()) return;
    const routes = network.routes.filter((r) => r.dirs?.some((d) => d.stops.some((s) => s.id === id)));
    const stop = routes[0]?.dirs.flatMap((d) => d.stops).find((s) => s.id === id) ?? rail.stops.find((s) => s.id === id);
    if (!stop) return;
    clear();
    const cars = rail.lines.filter((l) => l.services.some((sv) => sv.stops.some(([sid]) => sid === id)));
    const served = [...cars.map((l) => ({ id: l.id, name: l.name, chip: chip(l) })),
      ...routes.map((r) => ({ id: r.id, name: routeName(r), chip: chip({ ref: r.ref, mode: 'bus', colour: r.colour }) }))];
    showStop(panel, stop.name, routes.length ? 'Bus stop' : 'Streetcar stop', served, (lid) => (linesById[lid] ? selectLine(lid, true) : selectBus(lid, true)), clear);
    openStop = id;
  };
  // The Lines tab: rail lines in the network's order, then the player's bus routes.
  // Without what the chip already says: "Line 1 Yonge-University" → "Yonge-University", "501 Queen" → "Queen".
  const shortName = (l) => l.name.replace(/^GO /, '').replace(/^Line \d+ /, '').replace(new RegExp(`^${l.ref} `), '');
  const RAIL_GROUP = { subway: 'rapid', lrt: 'rapid', streetcar: 'streetcar', regional: 'regional' };
  const lineTable = new LineTable(document.getElementById('line-table'), {
    onPick: (id) => (selected === id ? clear() : linesById[id] ? selectLine(id, true) : plans.get(id) ? selectPlan(id) : selectBus(id, true)),
    onNew: () => newRoute(),
  });
  const listRoutes = () => lineTable.setRows([
    ...rail.lines.map((l) => ({ id: l.id, chip: chip(l), name: shortName(l), group: RAIL_GROUP[l.mode], cap: l.vehicle.capacity })),
    ...extraRows(),
    ...network.routes.map((r) => ({ id: r.id, chip: busChip(r), name: routeName(r), broken: r.broken, group: 'bus', cap: VEHICLES[r.vehicle].capacity })),
  ]);
  let replacementFor = null; // {plan, isNew}: the change plan a replacement bus is being drawn for
  const editor = new RouteEditor(map, { postMessage: (m) => sim?.postMessage(m) }, document.getElementById('palette'), {
    onSave: (route) => {
      if (replacementFor) { // kept in the change plan, not run: it runs while the stretch is closed (stage 2)
        const { plan, isNew } = replacementFor;
        replacementFor = null;
        plan.replacement = route;
        return reopenChange(plan, isNew);
      }
      delete route.broken;
      network.upsert(route);
      contracts?.routeSaved(route);
      projectionSaved = true;
      listRoutes();
      applyNetwork();
      selectBus(route.id);
    },
    onDelete: (id) => {
      network.remove(id);
      listRoutes();
      applyNetwork();
      clear();
    },
    onClose: () => {
      if (!replacementFor) return clear();
      const { plan, isNew } = replacementFor;
      replacementFor = null;
      reopenChange(plan, isNew);
    },
    fleet: (d) => ({ own: finance.fleet[d.vehicle],
      need: fleetNeeds([...readyRoutes().filter((r) => r.id !== d.id), d])[d.vehicle] }),
    buy: buyBuses,
    price: (v) => ECONOMY.busPrice[v],
  });
  const editRoute = (id) => {
    clear();
    setBusRoutes(map, network.routes, { editing: id });
    editor.open(network.get(id), false);
  };
  const newRoute = () => {
    if (!sim || building()) return;
    clear();
    editor.open(network.fresh(), true);
  };
  setBusRoutes(map, network.routes);
  window.citydev.network = network;
  window.citydev.editor = editor;

  // ---------------- rail plans (M5 stage 1): drawn with the rail tool, listed in Build, not built yet
  const planCtx = planContext(rail, zones, boundary, track);
  const plans = new RailPlans();
  window.citydev.railService = railService;
  planCtx.offStreet = (id) => railService.offStreet(id);
  // The in-house team (SPEC §6.9): its cuts apply to every project's work, its salaries to the books.
  const team = new Team();
  window.citydev.team = team;
  finance.teamYear = () => team.salaryYear;
  const cutsOf = (ph) => team.cuts(ph.tunnel ?? 0);
  let teamWork = { any: false, tunnel: false }; // what the team worked on yesterday, for the Agency tab
  const planEvals = new Map(); // plan id → evaluation, redone when the plan is saved
  const evalOf = (p) => {
    if (p.frozen) return p.frozen.ev; // a finished change, as it was when it took effect
    if (!planEvals.has(p.id)) {
      // (a street before the city's streets have loaded can't join anything yet: worked out again, not kept)
      if (p.kind === 'street' && !baseReady()) return streetEval(p);
      planEvals.set(p.id, p.kind === 'change' ? evaluateChange(p, lineFor(p.line), stretchesFor(p.line), planCtx)
        : p.kind === 'street' ? streetEval(p) : evaluatePlan(p, planCtx));
    }
    return planEvals.get(p.id);
  };
  const railPlans = () => plans.plans.filter((p) => p.kind !== 'change' && p.kind !== 'street');
  // ---------------- streets you build (SPEC §6.7, M7 stage 1): plans of kind 'street', built as projects
  const streetPlans = () => plans.plans.filter((p) => p.kind === 'street');
  const openedPlans = () => streetPlans().filter((p) => p.opened); // streets and widenings
  const openStreets = () => openedPlans().filter((p) => !NOT_STREETS.has(p.type));
  // An open street keeps the joins it opened with (a widening, its stretch); a plan joins the streets open now.
  const streetEval = (p) => {
    const ev = evaluateStreetPlan(p, openedPlans().filter((q) => !p.opened || q.opened.seq < p.opened.seq));
    if (p.opened && p.type === 'oneway') Object.assign(ev, { ways: p.opened.ways, contraKm: p.opened.contraKm, lines: p.opened.lines }); // (the lines that ran there then)
    return p.opened && p.type !== 'remove' ? { ...ev, joins: p.opened.joins ?? ev.joins, edges: p.opened.edges ?? ev.edges, problems: [] } : ev;
  };
  // (editing: the plan being edited, drawn by the editor instead)
  const drawStreets = (selectedId = null, editing = null) => {
    // (an open widening is drawn as the road's lanes, not as a street of its own)
    // (a street of yours partly removed: the pieces left)
    setRemoved(openedPlans());
    const list = streetPlans().filter((p) => p.id !== editing && !(p.project && !p.project.built) && !(p.opened && NOT_STREETS.has(p.type))).flatMap((p) =>
      (p.opened ? piecesLeft(p, evalOf(p).ll) : [evalOf(p).ll]).map((ll) => ({
        id: p.id, type: NOT_STREETS.has(p.type) ? 'arterial' : p.type, state: p.opened ? 'open' : 'plan', ll, selected: p.id === selectedId })));
    setRemovedStreets(map, removedLines(openedPlans()));
    setStreets(map, list);
    setStreetChanges(map, streetsForSim(openedPlans().filter((p) => NOT_STREETS.has(p.type) && !['grade', 'priority', 'bikepark'].includes(p.type))));
    setOwnLanes(map, list.filter((s) => s.state === 'open'));
  };
  // The worker's street graph, the lots' streets, and the traffic overlay's geometry follow your open streets.
  const sendStreets = () => {
    const open = openStreets();
    setRemoved(openedPlans());
    sim?.postMessage({ type: 'streets', list: streetsForSim(openedPlans()) });
    askRefit();
    sim?.postMessage({ type: 'bikeParks', list: bikeParksForSim(openedPlans()) });
    finance.clearKm = clearableKm(openedPlans());
    setPlayerStreets(streetSegments(open));
    if (sim) syncParking(); // (bus and bike lanes in the parking)
  };
  // Bus routes are found again on the streets as they are now (worker.js refitRoutes); 'refit' brings those that changed.
  const askRefit = () => sim?.postMessage({ type: 'refit', routes: network.routes.filter((r) => r.dirs?.[0]?.edges).map(({ id, dirs, removed, added, broken }) => ({ id, dirs, removed, added, broken })) });
  const onRefit = (rows) => {
    const moved = [];
    const broken = [];
    let longer = 0; // metres each way, the most
    for (const { id, error, ok, ...found } of rows) {
      const r = network.get(id);
      if (!r) continue;
      if (error) { if (!r.broken) broken.push(r); r.broken = error; continue; }
      delete r.broken;
      if (ok) continue;
      // (only its streets' numbers changed: nothing to tell)
      if (found.dirs.some((d, i) => Math.abs(d.lengthM - r.dirs[i].lengthM) > 1 || d.path.length !== r.dirs[i].path.length)) {
        moved.push(r);
        longer = Math.max(longer, ...found.dirs.map((d, i) => d.lengthM - r.dirs[i].lengthM));
      }
      network.upsert({ ...r, ...found });
    }
    network.save();
    listRoutes();
    applyNetwork();
    if (!editor.active) setBusRoutes(map, network.routes, { selected: network.get(selected) ? selected : null });
    const refs = (list) => `${list.length > 1 ? 'Routes' : 'Route'} ${list.slice(0, 8).map((r) => r.ref).join(', ')}${list.length > 8 ? ` and ${list.length - 8} more` : ''}`;
    if (moved.length) contracts?.note(`${refs(moved)} now ${moved.length > 1 ? 'go' : 'goes'} around the closed street${longer >= 500 ? `: ${moved.length > 1 ? 'up to ' : ''}${(longer / 1000).toFixed(1)} km longer each way` : ''}.`);
    if (broken.length) contracts?.note(`${refs(broken)} stopped running: no way around the closed street. Edit ${broken.length > 1 ? 'them' : 'it'} to run again.`, null, 0, { tone: 'warn' });
  };
  // A removal is checked against what is there today: tracks, homes and work, contracts.
  const recheckRemovals = () => {
    const list = streetPlans().filter((p) => p.type === 'remove' && !p.opened);
    for (const p of list) planEvals.delete(p.id);
    if (streetEditor.active) streetEditor.update();
    else if (list.some((p) => p.id === selected)) renderPlanPanel(plans.get(selected));
    if (list.length) listPlans();
  };
  whenPlaces(recheckRemovals);
  setLotPlaces(() => developments.list.filter((d) => d.state === 'open').map((d) => [d.lon, d.lat, d.occupancy * d.homes * d.perHome || 0, d.occupancy * d.jobs || 0]));
  setWatchedStreets(() => (contracts?.held ?? []).flatMap((c) => (c.ways ?? []).map((w) => w >> 1)));
  setGoneStreets(isCleared);
  const drawPlans = (opts = {}) => {
    setPlans(map, railPlans().map((plan) => {
      const ev = evalOf(plan);
      return { plan, ev: railService.lines[plan.id]?.closed.length ? { ...ev, stations: ev.stations.filter((_, k) => !removed(`${plan.id}:${k}`)) } : ev };
    }), opts);
    drawStreets(opts.selected ?? null);
  };
  const placeReplies = new Map();
  let placeReq = 0;
  // A cost in the rail tools, as the in-house team would build it.
  const teamText = (cost, days, tunnel, land = 0) => {
    const c = team.cuts(tunnel);
    return c.cost >= 0.005 ? `<br><span class="soft">With your team: <b>${money(cost - (cost - land) * c.cost)}</b> · about ${years(days * (1 - c.time))}</span>` : '';
  };
  const railEditor = new RailEditor(map, document.getElementById('palette'), {
    ctx: planCtx,
    team: teamText,
    name: (lon, lat, bearing) => new Promise((resolve) => {
      const req = ++placeReq;
      placeReplies.set(req, resolve);
      sim?.postMessage({ type: 'place', req, lon, lat, bearing });
    }),
    onSave: (plan) => {
      plans.upsert(plan);
      planEvals.delete(plan.id);
      listPlans();
      selectPlan(plan.id);
    },
    onDelete: (id) => {
      plans.remove(id);
      planEvals.delete(id);
      listPlans();
      clear();
    },
    onClose: () => clear(),
  });
  const streetEditor = new StreetEditor(map, document.getElementById('palette'), {
    opened: () => openedPlans(),
    team: (cost, days, land) => teamText(cost, days, 0, land),
    onInterchange: (ramps) => {
      const ids = ramps.map((r) => {
        const id = plans.nextId('S');
        plans.upsert({ id, kind: 'street', ref: id.slice(1), name: r.name, type: 'ramp', points: r.points });
        return id;
      });
      listPlans();
      selectPlan(ids[0]);
      contracts.note(`${ramps.length} ramps laid out as plans: open each to adjust it, then build it.`);
    },
    onSave: (plan) => {
      plans.upsert(plan);
      planEvals.delete(plan.id);
      listPlans();
      selectPlan(plan.id);
    },
    onDelete: (id) => {
      plans.remove(id);
      planEvals.delete(id);
      listPlans();
      clear();
    },
    onClose: () => clear(),
  });
  window.citydev.streetEditor = streetEditor;
  const newStreet = () => {
    if (building()) return;
    clear();
    const id = plans.nextId('S');
    loadBaseStreets().then(() => streetEditor.open({ id, kind: 'street', ref: id.slice(1), name: '', type: 'local', points: [] }, true));
  };
  // Bike share (M7 stage 5): its stations, the tool that changes them, and how much each is used (asked every few
  // seconds while they are shown).
  const bikeShare = new BikeShare();
  finance.shareDocks = () => bikeShare.docks;
  let coverReq = 0;
  const coverReplies = new Map();
  const bikeTool = new BikeTool(map, document.getElementById('palette'), {
    share: bikeShare,
    available: () => finance.available,
    cover: (list) => new Promise((resolve) => {
      coverReplies.set(++coverReq, resolve);
      sim?.postMessage({ type: 'shareCover', req: coverReq, list });
    }),
    onSave: (changes, price) => {
      if (price.cost > 0 && !finance.build(price.cost)) return false;
      bikeShare.apply(changes);
      sim?.postMessage({ type: 'bikeShare', list: bikeShare.forSim() });
      const what = [price.opened && `${price.opened} opened`, price.resized && `${price.resized} resized`, price.removed && `${price.removed} removed`].filter(Boolean).join(', ');
      const P = STANDING.bikeshare;
      const d = Math.max(-STANDING.lanes.max, Math.min(STANDING.lanes.max, Math.trunc(+((price.opened * P.opened + price.removed * P.removed) * 10).toFixed(6)) / 10)); // (cut, not rounded: one at a time gains no more than all at once)
      if (d) contracts.adjust('community', d, `Bike share stations: ${what}`);
      contracts.note(`Bike share stations: ${what}${price.cost ? ` (${money(price.cost)})` : ''}. Riders can use them now.`);
      showMoney();
      return true;
    },
    onClose: () => clear(),
  });
  window.citydev.bikeTool = bikeTool;
  const askShare = () => { if (bikeTool.active || bikeTool.shown) sim?.postMessage({ type: 'shareUse' }); };
  setInterval(askShare, 5000);
  const openBikeShare = (id = null) => {
    if (building()) return;
    clear();
    Promise.all([bikeShare.ready, loadBaseStreets()]).then(() => { if (!building()) { bikeTool.open(id); askShare(); } });
  };
  const building = () => editor.active || railEditor.active || changeEditor.active || streetEditor.active || bikeTool.active || areaTool.active || parkTool.active || demolishTool.active;
  const selectPlan = (id) => {
    const p = plans.get(id);
    if (building() || !p) return;
    clear();
    selected = id;
    if (p.kind === 'change') {
      const line = lineFor(p.line);
      const ev = evalOf(p);
      highlightLine(map, p.line);
      // A plan shows what it would change; a project's sites show on their own (hatched).
      if (!p.project) setChangeView(map, { stretches: stretchesFor(p.line), colour: line.colour, sel: ev.sel, closed: ev.closed, ...platformView(p, planCtx.platforms(p.line, p)) });
    } else drawPlans({ selected: id });
    if (p.kind === 'street') {
      const bb = new maplibregl.LngLatBounds();
      evalOf(p).ll.forEach((c) => bb.extend(c));
      if (!bb.isEmpty()) map.fitBounds(bb, { padding: { top: 90, bottom: 200, left: fitLeft(), right: 80 }, maxZoom: 16, duration: 500 });
    }
    renderPlanPanel(p);
  };
  // A plan's panel: what it is, and its construction (phases and start, or the project's progress).
  const renderPlanPanel = (p) => {
    const ev = evalOf(p);
    if (p.kind === 'change') {
      showChange(panel, p, lineFor(p.line), ev, changeName(p), { onEdit: () => editPlan(p.id), onClose: clear, busInfo });
    } else if (p.kind === 'street') {
      showStreet(panel, p, ev, { onEdit: () => editPlan(p.id), onClose: clear,
        onRename: (name) => { p.name = name; planEvals.delete(p.id); afterProjects(); if (p.opened) sendStreets(); } });
      if (p.type === 'bikepark' && p.opened) sim?.postMessage({ type: 'bikeParkUse', id: p.id });
    } else {
      const redraw = () => renderPlanPanel(p);
      showPlan(panel, p, ev, { onEdit: () => editPlan(p.id), onClose: clear, onNumber: (v) => renumber(p, v),
        join: (k) => {
          const id = `${p.id}:${k}`;
          if (groupOf(id).length > 1) return { joined: stationNameOf(id), label: 'Separate', on: () => { separate(id); redraw(); } };
          const b = joinable(id)[0];
          return b ? { joined: null, label: `Join with ${b.name}`, on: () => { join(id, b.id); redraw(); } } : null;
        },
        onRename: (j, name) => {
          p.stations[j].name = name;
          planEvals.delete(p.id);
          const id = `${p.id}:${evalOf(p).stations.findIndex((s) => s.j === j)}`;
          if (canonOf(id) === id) nameCopies(id, name);
          renameDone(p);
          // Drawn again with the new name (its work, interchanges), the field moved to kept.
          setTimeout(() => {
            const at = document.activeElement?.dataset?.j;
            if (selected !== p.id || building()) return;
            renderPlanPanel(p);
            if (at !== undefined) panel.querySelector(`.station-list [data-j="${at}"]`)?.focus();
          });
        } });
    }
    const phases = phasesOf(p);
    const cuttable = p.kind === 'change' || p.kind === 'street' || p.project ? [] : ev.stations.filter((s) => !s.terminal).slice(0, -1)
      .filter((s) => s.m > 1).map((s) => ({ m: Math.round(s.m), name: s.name }));
    constructionSection(panel, p, {
      phases, schedule: p.project ? schedule(p.project, phases, today, cutsOf) : phases.map(() => ({ done: false })), cutsOf,
      stations: cuttable, problems: ev.problems,
      closes: p.kind === 'change' ? ev.closedRuns?.map((r) => r.text).join(', ') : null,
      bus: p.kind === 'change' && p.replacement ? busInfo(p.replacement) : null,
    }, {
      cut: (m) => {
        const cuts = new Set(p.cuts ?? []);
        if (cuts.has(m)) cuts.delete(m); else cuts.add(m);
        p.cuts = [...cuts].sort((a, b) => a - b);
        plans.save();
        renderPlanPanel(p);
      },
      start: () => startProject(p),
      pause: () => { p.project.paused = !p.project.paused; afterProjects(); },
      cancel: () => cancelProject(p),
    });
    const funded = [...contracts.held, ...contracts.done].filter((c) => c.grant && (c.attached?.includes(p.id) || c.grantFor?.includes(p.id)));
    const con = panel.querySelector('.construction');
    for (const c of funded) {
      const n = document.createElement('div');
      n.className = 'note';
      n.textContent = c.attached?.includes(p.id) ? `Capital grant: "${c.title}" pays ${money(c.grant)} as ${c.attached.length > 1 ? `this and ${c.attached.length - 1} more are` : 'this is'} built (${money(c.grantPaid)} paid so far).`
        : `Capital grant from "${c.title}": ${money(c.grantPaid)} paid toward this.`;
      con?.appendChild(n);
    }
    if (p.kind !== 'change' && !p.extend && openedTo(p)) showTimetable(p.id, () => renderPlanPanel(p));
    if (p.kind !== 'change' && p.kind !== 'street' && !p.extend && p.project) addStages(p);
    if (ownRunning(p.id)) addLineTabs(p.id); // (the Stations subtab, as on the city's lines)
  };
  const ownRunning = (id) => { const p = plans.get(id); return !!p && p.kind !== 'change' && p.kind !== 'street' && !p.extend && !!openedTo(p); };
  // A line of yours: its extensions as stages after its phases (player's ask 2026-12-21), in the order they opened,
  // then any being built. A stage opens its own panel.
  const addStages = (p) => {
    const tbody = panel.querySelector('.construction table.phases tbody');
    const exts = railPlans().filter((x) => x.extend?.line === p.id && x.project)
      .sort((a, b) => (b.project.built - a.project.built) || ((a.project.builtDay ?? a.project.order) - (b.project.builtDay ?? b.project.order)));
    if (!tbody || !exts.length) return;
    const n0 = phasesOf(p).length;
    if (n0 === 1) { const td = tbody.querySelector('td'); if (td) td.textContent = `1. ${td.textContent}`; }
    panel.querySelector('.construction table.phases th').textContent = 'Stage';
    tbody.insertAdjacentHTML('beforeend', exts.map((x, i) => {
      const sts = evalOf(x).stations;
      const pct = Math.round(progressOf(x, phasesOf(x)) * 100);
      return `<tr class="${x.project.built ? 'built' : 'building'} stage" data-plan="${x.id}" tabindex="0" title="Open this extension">
        <td>${n0 + i + 1}. Extension: ${esc(sts[0]?.name ?? '')}–${esc(sts.at(-1)?.name ?? '')}</td><td>${money(x.project.spent)}</td>
        <td>${x.project.built ? 'open' : `${pct}% built`}</td></tr>`;
    }).join(''));
    tbody.querySelectorAll('[data-plan]').forEach((tr) => { tr.onclick = tr.onkeydown = (e) => { if (e.type === 'click' || e.key === 'Enter') selectPlan(tr.dataset.plan); }; });
  };
  const editPlan = (id) => {
    const p = plans.get(id);
    if (p.project) return;
    clear();
    if (p.kind === 'change') return changeEditor.open(p, false, lineFor(p.line), stretchesFor(p.line));
    if (p.kind === 'street') { drawPlans(); drawStreets(null, p.id); return streetEditor.open(p, false); }
    drawPlans({ editing: id });
    railEditor.open(p, false);
  };

  // ---------------- Build → Change (SPEC §12.3 stage 1c): select stretches of a line and plan a change to them
  // A built line of yours, shaped as a city line for Build → Change (player's ask, 2026-12-17: infill stations on
  // it): its run as planned, and its track in stretches between its stations, with the plan's grades. A built
  // extension too (player's ask, same day), from the station it leaves (fixed: that station is its line's, not
  // the extension's to close) outward.
  const ownCache = new Map();
  const ownLine = (id) => {
    const p = plans.get(id);
    if (!p?.project?.built || p.kind === 'change') return null;
    if (ownCache.has(id)) return ownCache.get(id);
    const ev = evalOf(p);
    let run = newLine(p, ev, ev.m.at(-1));
    const base = p.extend && (linesById[p.extend.line] ? cityNow(p.extend.line) : ownLine(p.extend.line)?.line); // (the line itself, not whole)
    if (p.extend) {
      if (!base) return null;
      const e = extOf(p, true);
      const k = cumOf(e.path).at(-1) / (e.lengthM || 1);
      run = { ...run, path: e.path, stops: e.stations.map((s) => [s.id, Math.round(s.m * k)]) };
    }
    const sts = ev.stations;
    const scale = (run.stops.at(-1)[1] - run.stops[0][1]) / ((sts.at(-1).m - sts[0].m) || 1); // the plan's metres onto the run's
    const runs = [];
    for (let i = 0; i < ev.m.length - 1; i++) runs.push([ev.m[i] * scale, ev.m[i + 1] * scale, ev.grade[i]]);
    const arr = run.stops.slice(1).map(([to, m1], k) => {
      const m0 = run.stops[k][1];
      const grades = runs.filter(([a, b]) => b > m0 && a < m1).map(([a, b, g]) => [Math.max(a, m0), Math.min(b, m1), g])
        .reduce((out, [a, b, g]) => { if (out.length && out.at(-1)[2] === g) out.at(-1)[1] = b; else out.push([a, b, g]); return out; }, []);
      return { from: run.stops[k][0], to, m0, m1, grades, tracks: 2 };
    });
    const line = { id, ref: p.ref ?? base?.ref, name: planName(p), mode: p.mode ?? base.mode, colour: p.colour ?? base?.colour, vehicle: run.vehicle,
      own: true, fixed: p.extend ? [p.extend.station] : [], services: [{ path: run.path, stops: run.stops }], paths: [run.path] };
    ownCache.set(id, { line, arr });
    return ownCache.get(id);
  };
  // A city line as it runs now (an LRT converted to subway is a subway), without its extensions.
  const cityNow = (id) => ({ ...linesById[id], mode: railService.lines[id]?.mode ?? linesById[id].mode });
  const stretchCache = new Map();
  // A line with built extensions, as one line for Build → Change (player's ask 2026-12-21, the city's lines 12-29): its stretches and
  // its extensions' in order along it as it runs (serviceOf's run, so in its metres), each keeping the piece (plan) it
  // is on and that piece's own metres (pm), so a finished change goes back onto the pieces (applyChange): railService
  // keeps each piece's changes as before. null for a line with none.
  const wholeCache = new Map();
  const extPieces = (id) => (plans.get(id)?.extend ? [] : railPlans().filter((x) => x.extend?.line === id && x.project?.built));
  const wholeOf = (id) => {
    if (wholeCache.has(id)) return wholeCache.get(id);
    let W = null;
    wholeCache.set(id, null); // (while it is worked out: its pieces ask for the line)
    const exts = extPieces(id);
    const city = !!track.lines[id];
    const s = exts.length && (city || ownLine(id)) ? serviceOf(id) : null;
    if (s) {
      const at = new Map(s.run.stops.map(([sid, m]) => [sid, m]));
      const pieces = [id, ...exts.map((x) => x.id)];
      const recs = [];
      for (const pid of pieces) {
        for (const r of asBuiltTrack(track.lines[pid] ?? ownLine(pid)?.arr, railService.lines[pid]) ?? []) {
          const a = at.get(r.from);
          const b = at.get(r.to);
          if (a === undefined || b === undefined) continue; // (not on the run)
          const f = (m) => a + ((m - r.m0) / ((r.m1 - r.m0) || 1)) * (b - a); // the piece's metres → the run's
          const flip = b < a;
          const grades = r.grades.map(([x, y, g]) => (flip ? [f(y), f(x), g] : [f(x), f(y), g]));
          if (flip) grades.reverse();
          recs.push({ ...r, from: flip ? r.to : r.from, to: flip ? r.from : r.to, m0: Math.min(a, b), m1: Math.max(a, b), grades,
            piece: pid, pm: [r.m0, r.m1], flip });
        }
      }
      recs.sort((x, y) => x.m0 - y.m0);
      const line = { ...(city ? cityNow(id) : ownLine(id).line), services: [{ path: s.run.path, stops: s.run.stops }], paths: [s.run.path], fixed: [] };
      W = { line, pieces, stretches: stretchesOf(line, { lines: { [id]: recs.map((r, k) => ({ ...r, k })) } }) };
    }
    wholeCache.set(id, W);
    return W;
  };
  // A finished change takes effect, on a whole line split onto its pieces: an added station on the piece it falls
  // on (in that piece's metres), a station closed or reopened on the piece it belongs to, track work on
  // each stretch's piece. preview(piece) → a copy of its changes to put them in instead, nothing saved.
  const applyChange = (p, ev, preview = null) => {
    const W = wholeOf(p.line);
    if (!W) return railService.apply(p, ev, stretchesFor(p.line), preview?.(p.line));
    const stOf = preview ?? ((q) => railService.st(q));
    const S = W.stretches;
    const local = (s, m) => { const [a, b] = s.pm; const f = (m - s.m0) / ((s.m1 - s.m0) || 1); return s.flip ? b - f * (b - a) : a + f * (b - a); };
    const onAt = (m) => S.find((s) => m >= s.m0 - 0.5 && m <= s.m1 + 0.5) ?? S.at(-1);
    const ownerOf = (sid) => {
      const pre = String(sid).split(':')[0];
      if (W.pieces.includes(pre)) return pre;
      return W.pieces.find((q) => railService.lines[q]?.added.some((a) => a.id === sid)) ?? p.line;
    };
    p.parts.forEach((c, j) => {
      const pe = ev.parts[j];
      if (!pe || pe.nothing) return;
      if (c.type === 'regrade' || c.type === 'tracks' || c.type === 'convert') {
        for (const w of c.type === 'convert' ? S.units.map((u) => ({ u: u.u })) : pe.work) {
          const u = S.units[w.u];
          const s = S[u.k];
          if (c.type === 'convert' && u.grade !== 'surface') continue;
          const [x, y] = [local(s, u.m0), local(s, u.m1)].sort((q, r) => q - r);
          const st_ = stOf(s.piece);
          if (c.type === 'tracks') st_.quad.push([x, y]); else st_.regrades.push([x, y, c.grade]);
        }
        if (c.type === 'convert') for (const q of W.pieces) stOf(q).mode = 'subway';
      }
      if (c.type === 'stations') {
        c.add.forEach((a, i) => { const s = onAt(a.m); stOf(s.piece).added.push({ id: `${p.id}s${i}`, name: a.name, lon: a.lon, lat: a.lat, m: local(s, a.m) }); });
        for (const sid of c.close) stOf(ownerOf(sid)).closed.push(sid);
        for (const sid of c.open ?? []) { const st_ = stOf(ownerOf(sid)); st_.closed = st_.closed.filter((x) => x !== sid); }
      }
    });
    if (!preview) railService.save();
  };
  const pieceStretches = (id) => {
    if (!stretchCache.has(id)) {
      const own = !linesById[id] && ownLine(id);
      stretchCache.set(id, stretchesOf(own ? own.line : linesById[id],
        { lines: { [id]: asBuiltTrack(own ? own.arr : track.lines[id], railService.lines[id]) } }));
    }
    return stretchCache.get(id);
  };
  const stretchesFor = (id) => wholeOf(id)?.stretches ?? pieceStretches(id);
  const stationName = (id) => (String(id).includes(':out') ? 'city limits' : null) ?? stationsById[id]?.name ?? planCtx.stations.find((s) => s.id === id)?.name
    ?? Object.values(railService.lines).flatMap((st) => st.added).find((a) => a.id === id)?.name ?? stationNameOf(id) ?? id; // (an infill station on a GO line)
  // A line as it runs now, with its extensions.
  const lineFor = (id) => {
    const L = wholeOf(id)?.line ?? (linesById[id] ? cityNow(id) : ownLine(id)?.line);
    return L && { ...L, offStreet: railService.offStreet(plans.get(id)?.extend?.line ?? id) };
  };
  // Platforms for longer or light metro trains (Build → Change → Platforms), over the whole line as it runs, its extensions
  // too, whichever of them is being changed: {kinds: what it could need, more: the track of its other pieces, list(kind) →
  // [{id, name, lon, lat, grade, state: 'ready', 'busy' (another project is on it) or 'todo'}]}.
  planCtx.platforms = (id, plan = null) => {
    const base = plans.get(id)?.extend?.line ?? id;
    const s = serviceOf(base);
    if (!s || s.go || s.surface) return { kinds: [], more: [], list: () => [] };
    const pieces = [base, ...railPlans().filter((x) => x.extend?.line === base && x.project?.built).map((x) => x.id)];
    const tracks = (wholeOf(base) ? [base] : pieces).map((q) => [q, stretchesFor(q)]);
    const short = track.lines[base] ? shortPlatforms(linesById[base], track.lines[base], railService.lines[base]) : [];
    const gradeOf = (sid) => {
      const on = tracks.find(([, S]) => S.some((x) => x.from === sid || x.to === sid));
      if (on) return stationGrade(on[1], sid);
      const [q, k] = String(sid).split(':'); // (on an extension open only in part)
      return plans.get(q) ? evalOf(plans.get(q)).stations[+k].grade : 'surface';
    };
    const others = plan?.project ? [] : plans.plans.filter((q) => q !== plan && q.id !== plan?.id && q.kind === 'change' && building_(q)).map((q) => partOf(q, 'platforms')).filter(Boolean);
    return {
      kinds: [...(s.mode === 'lrt' ? ['high'] : []), ...(short.length ? ['longer'] : [])],
      more: tracks.filter(([q]) => q !== id).flatMap(([, S]) => S.units),
      list: (kind) => s.run.stops.map(([sid]) => {
        const at = planCtx.stations.find((x) => x.id === sid) ?? s.run.stopDefs.find((x) => x.id === sid);
        return { id: sid, name: stationName(sid), lon: at?.lon, lat: at?.lat, grade: gradeOf(sid),
          // (a line that runs light metro trains: its new stations are built for them)
          state: (kind === 'high' ? railService.high[sid] || railService.offStreet(base) : !short.includes(sid)) ? 'ready' : others.some((c) => c.kind === kind && c.at.includes(sid)) ? 'busy' : 'todo' };
      }).filter((x) => x.lon !== undefined),
    };
  };
  const changeName = (p) => p.frozen?.title ?? changeTitle(p, stretchesFor(p.line), stationName);
  const busInfo = (r) => {
    const st = routeStats(r);
    return `${st.km.toFixed(1)} km · ${st.stops} stops · ${st.peak} buses at the busiest time`;
  };
  const changeEditor = new ChangeEditor(map, document.getElementById('palette'), {
    ctx: planCtx,
    fit: (coords) => {
      const bb = new maplibregl.LngLatBounds();
      coords.forEach((c) => bb.extend(c));
      map.fitBounds(bb, { padding: { top: 90, bottom: 260, left: fitLeft(), right: 80 }, maxZoom: 14, duration: 700 });
    },
    closed: (id) => (wholeOf(id)?.pieces ?? [id]).flatMap((q) => railService.lines[q]?.closed ?? []),
    team: teamText,
    stationName,
    busInfo,
    name: (lon, lat, bearing) => new Promise((resolve) => {
      const req = ++placeReq;
      placeReplies.set(req, resolve);
      sim?.postMessage({ type: 'place', req, lon, lat, bearing });
    }),
    onSave: (plan) => {
      moveSelection(plan, changeEditor.stretches, stretchesFor(plan.line)); // (the line may have changed meanwhile)
      plans.upsert(plan);
      planEvals.delete(plan.id);
      listPlans();
      highlightLine(map, null);
      selectPlan(plan.id);
    },
    onDelete: (id) => {
      plans.remove(id);
      planEvals.delete(id);
      listPlans();
      highlightLine(map, null);
      clear();
    },
    onClose: () => { highlightLine(map, null); clear(); },
    // Draw a replacement bus along the closed stations with the route tool; it comes back to the change.
    replacement: (plan, ev, isNew) => {
      changeEditor.close();
      replacementFor = { plan, isNew };
      if (plan.replacement) return editor.open(plan.replacement, true);
      const run = ev.closedRuns[0];
      const pts = run.stations.map((id) => planCtx.stations.find((s) => s.id === id)).filter(Boolean).map((s) => [s.lon, s.lat]);
      const step = Math.max(1, Math.ceil(pts.length / 10));
      const waypoints = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
      const line = linesById[plan.line];
      editor.open({ ...network.fresh(), name: `${line.ref} replacement: ${run.text}`, colour: '#868e96', waypoints }, true);
    },
  });
  const reopenChange = (plan, isNew) => {
    moveSelection(plan, changeEditor.stretches, stretchesFor(plan.line)); // (as onSave)
    changeEditor.open(plan, isNew, lineFor(plan.line), stretchesFor(plan.line));
  };
  const changeList = document.getElementById('change-lines');
  // The city's subway, LRT and GO lines, and lines of yours once built (stations only), each once: an extension is
  // changed as part of its line (a streetcar line's, which has no track to change, on its own).
  const drawChangeList = () => {
    changeList.innerHTML = [...rail.lines.filter((l) => track.lines[l.id]).map((l) => [l.id, chip(l), l.name]),
      ...railPlans().filter((p) => ownLine(p.id) && !(p.extend && (track.lines[p.extend.line] || ownLine(p.extend.line)))).map((p) => [p.id, planChip(p), planName(p)])]
      .map(([id, c, name]) => `<button class="extend-line" data-key="${id}">${c}<span>${name}</span></button>`).join('');
  };
  changeList.onclick = (e) => {
    const b = e.target.closest('[data-key]');
    if (!b || building()) return;
    const line = lineFor(b.dataset.key);
    clear();
    highlightLine(map, line.id);
    const bb = new maplibregl.LngLatBounds();
    line.paths.forEach((p) => p.forEach((c) => bb.extend(c)));
    map.fitBounds(bb, { padding: { top: 90, bottom: 200, left: fitLeft(), right: 80 }, maxZoom: 14, duration: 700 });
    changeEditor.open(freshChange(plans.nextId('C'), line), true, line, stretchesFor(line.id));
  };
  const newPlan = (mode) => {
    if (building()) return;
    clear();
    railEditor.open(plans.fresh(mode, rail), true);
  };
  // Build → Extend (SPEC §12.3 stage 1b): pick a subway or LRT line (inherited, or a plan for a new one), then a
  // + at one of its ends on the map. An end that already has a planned extension carries on from that plan. A new
  // line of yours being built or open is extended as a city line is (user's ask, 2026-12-17: queue an extension while
  // the line is built); one still a plan is drawn on.
  // An end that already has an extension being built or open carries on from that extension's last station (player's
  // ask, 2026-12-18: extend an extension); the new one is still an extension of the line (extend.line).
  const endHandle = (end, label, base = null) => {
    const p = railPlans().find((x) => x.extend?.line === end.line && x.extend.station === end.station); // (lines 2 and 5 both end at Kennedy)
    if (p?.project) {
      const sts = evalOf(p).stations;
      const pe = planEnds(p).find((e) => e.at === 'end');
      if (sts.length < 2 || !pe) return null;
      const k = sts.length - 1;
      return endHandle({ line: end.line, station: `${p.id}:${k}`, name: sts[k].name, lon: sts[k].lon, lat: sts[k].lat, dir: pe.dir,
        grade: p.grades.at(-1) }, `Extend ${planName(p)} from ${sts[k].name}`, base);
    }
    const pe = p && planEnds(p).find((e) => e.at === 'end');
    return pe ? { ...pe, plan: p.id, label: `Carry on ${planName(p)}` } : { ...end, end, base, label };
  };
  // A line of yours being built or open: its ends, as lineEnds gives a city line's (its end stations, where an
  // extension joins it: withExts).
  const planLineEnds = (p) => {
    const sts = evalOf(p).stations;
    if (sts.length < 2) return [];
    return planEnds(p).map((e) => {
      const k = e.at === 'start' ? 0 : sts.length - 1;
      return { line: p.id, station: `${p.id}:${k}`, name: sts[k].name, lon: sts[k].lon, lat: sts[k].lat, dir: e.dir,
        grade: e.at === 'start' ? p.grades[0] : p.grades.at(-1) };
    });
  };
  const extendables = () => [
    ...rail.lines.filter((l) => lineEnds(l, endStations).length).map((l) => ({ key: l.id, chip: chip(l), name: l.name, colour: l.colour,
      // (a streetcar's end stop is named for a cross street, or "End of the line": its direction says more)
      handles: lineEnds(l, endStations, track).map((end) => endHandle(end, l.mode === 'streetcar'
        ? `Extend ${l.name} at its ${compass(end.dir)} end` : `Extend ${l.name} from ${end.name}`)).filter(Boolean) })),
    ...railPlans().filter((p) => !p.extend && p.kind !== 'change' && p.project).map((p) => ({ key: p.id, chip: planChip(p),
      name: `${planName(p)}${p.project.built ? '' : ' (being built)'}`, colour: p.colour,
      handles: planLineEnds(p).map((end) => endHandle(end, `Extend ${planName(p)} from ${end.name}`,
        { ref: p.ref, name: planName(p), mode: p.mode, colour: p.colour })).filter(Boolean) })),
    ...railPlans().filter((p) => !p.extend && !p.project && p.waypoints.length >= 2).map((p) => ({ key: p.id, chip: planChip(p), name: `${planName(p)} (plan)`,
      colour: p.colour, handles: planEnds(p).map((e) => ({ ...e, plan: p.id, label: `Extend ${planName(p)} at its ${compass(e.dir)} end` })) })),
  ];
  // "north-east" for a heading [east, north].
  const compass = ([x, y]) => ['east', 'north-east', 'north', 'north-west', 'west', 'south-west', 'south', 'south-east'][
    ((Math.round(Math.atan2(y, x) / (Math.PI / 4)) % 8) + 8) % 8];
  let extendKey = null;
  let handles = [];
  const extendList = document.getElementById('extend-lines');
  const drawExtendList = () => {
    extendList.innerHTML = extendables().map((x) => `<button class="extend-line" data-key="${x.key}" aria-pressed="${x.key === extendKey}">${x.chip}
      <span>${x.name}</span></button>`).join('');
  };
  const setExtendLine = (key) => {
    for (const h of handles) h.remove();
    handles = [];
    extendKey = key;
    drawExtendList();
    const x = key && extendables().find((e) => e.key === key);
    if (!x) { if (!building()) { highlightLine(map, null); drawPlans(); } return; }
    if (linesById[key]) highlightLine(map, key); else { highlightLine(map, '-'); drawPlans({ selected: key }); }
    const b = new maplibregl.LngLatBounds();
    if (linesById[key]) linesById[key].paths.forEach((p) => p.forEach((c) => b.extend(c)));
    for (const p of railPlans()) if (p.id === key || p.extend?.line === key) p.waypoints.forEach((c) => b.extend(c));
    map.fitBounds(b, { padding: { top: 90, bottom: 80, left: fitLeft(), right: 80 }, maxZoom: 14, duration: 700 });
    handles = x.handles.map((h) => {
      const el = document.createElement('button');
      el.className = 'extend-handle';
      el.style.borderColor = x.colour;
      el.textContent = '+';
      el.title = h.label;
      el.setAttribute('aria-label', h.label);
      el.onclick = (e) => { e.stopPropagation(); startExtend(h); };
      return new maplibregl.Marker({ element: el, offset: [h.dir[0] * 26, -h.dir[1] * 26] }).setLngLat([h.lon, h.lat]).addTo(map);
    });
  };
  extendList.onclick = (ev) => { const b = ev.target.closest('[data-key]'); if (b) setExtendLine(b.dataset.key === extendKey ? null : b.dataset.key); };
  // A + clicked: a new extension from a line's end, or carry on drawing a plan from its end (or its start, turned).
  const startExtend = (h) => {
    if (building()) return;
    for (const m of handles) m.remove();
    handles = [];
    clear();
    if (h.plan) {
      const p = plans.get(h.plan);
      drawPlans({ editing: p.id });
      railEditor.open(h.at === 'start' ? reversePlan(p) : p, false);
    } else railEditor.open(plans.fresh(null, rail, { ...h.end }, h.base), true);
    map.easeTo({ center: [h.lon, h.lat], zoom: Math.max(map.getZoom(), 13), duration: 700 });
  };
  const openExtend = (key) => {
    clear();
    setTab('build');
    setBuildSub('extend');
    setExtendLine(key);
  };
  // The Build tab's subtabs: Build (new lines and routes) and Extend.
  const buildTabs = document.getElementById('build-tabs');
  let buildSub = 'build';
  const setBuildSub = (sub) => {
    buildSub = sub;
    buildTabs.querySelectorAll('[data-sub]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sub === sub)));
    buildTabs.parentElement.querySelectorAll('[data-buildpane]').forEach((p) => { p.hidden = p.dataset.buildpane !== sub; });
    if (sub !== 'extend') setExtendLine(null);
    else drawExtendList();
  };
  buildTabs.onclick = (e) => { const b = e.target.closest('[data-sub]'); if (b) setBuildSub(b.dataset.sub); };
  const planList = document.getElementById('plan-list');
  // Projects: those being built, or the finished ones (player's ask 2026-12-19), one list at a time.
  let projSub = 'building';
  const listPlans = () => {
    if (buildSub === 'extend') drawExtendList();
    const started = plans.plans.filter((p) => p.project).sort((a, b) => a.project.order - b.project.order);
    const waiting = plans.plans.filter((p) => !p.project);
    const by = { building: started.filter((p) => !p.project.built), finished: started.filter((p) => p.project.built) };
    const shown = by[projSub];
    planList.innerHTML = (started.length ? `<div class="section">Projects</div>
      <div class="lt-mode proj-sub">${[['building', 'Building'], ['finished', 'Finished']].map(([k, label]) =>
        `<button data-proj="${k}" aria-pressed="${k === projSub}">${label} · ${by[k].length}</button>`).join('')}</div>
      ${shown.length ? shown.map((p) => projectItem(p, p.kind === 'change' ? chip(lineFor(p.line)) : p.kind === 'street' ? streetChip() : planChip(p), titleOf(p), phasesOf(p))).join('')
        : `<div class="pane-note">${projSub === 'building' ? 'Nothing being built.' : 'Nothing finished yet.'}</div>`}` : '')
      + (waiting.length ? `<div class="section">Plans</div>${waiting.map((p) => {
      const ev = evalOf(p);
      if (p.kind === 'street') {
        return `<button class="plan-item" data-plan="${p.id}">${streetChip()} <b>${streetName(p)}</b>
          <span class="meta">${ev.lengthKm.toFixed(2)} km · ${money(ev.cost)}${ev.problems.length ? ' · <em>needs fixing</em>' : ''}</span></button>`;
      }
      if (p.kind === 'change') {
        return `<button class="plan-item" data-plan="${p.id}">${chip(lineFor(p.line))} <b>${changeTitle(p, stretchesFor(p.line), stationName)}</b>
          <span class="meta">${money(ev.cost)} · ${ev.closedRuns?.length ? `closes ${ev.closedRuns.length > 1 ? `${ev.closedRuns.length} stretches` : ev.closedRuns[0].text}${p.replacement ? ', bus replaces' : ''}` : 'no closures'}${ev.problems.length ? ' · <em>needs fixing</em>' : ''}</span></button>`;
      }
      return `<button class="plan-item" data-plan="${p.id}">${planChip(p)} <b>${planName(p)}</b>
        <span class="meta">${ev.lengthKm.toFixed(1)} km · ${money(ev.cost?.total ?? 0)}${ev.problems.length ? ' · <em>needs fixing</em>' : ''}</span></button>`;
    }).join('')}` : '');
    drawPlans();
  };
  planList.onclick = (ev) => {
    const t = ev.target.closest('[data-proj]');
    if (t) { projSub = t.dataset.proj; listPlans(); return; }
    const b = ev.target.closest('[data-plan]');
    if (b) selectPlan(b.dataset.plan);
  };
  document.getElementById('tool-subway').onclick = () => newPlan('subway');
  document.getElementById('tool-lrt').onclick = () => newPlan('lrt');
  document.getElementById('tool-housing').onclick = () => startOwn(DEVS.public);
  document.getElementById('tool-offices').onclick = () => startOwn(DEVS.offices);
  document.getElementById('tool-street').onclick = () => newStreet();
  document.getElementById('tool-bikeshare').onclick = () => openBikeShare();
  document.getElementById('tool-demolish').onclick = () => openDemolish();
  document.getElementById('tool-pricing').onclick = () => openPricing();
  document.getElementById('tool-parkride').onclick = () => { if (!building()) { clear(); parkTool.open(); } };
  window.citydev.plans = plans;
  window.citydev.railEditor = railEditor;

  // ---------------- construction (SPEC §12.3 stage 2): a plan started as a project, built phase by phase
  let today = 0; // the game day now (from the frames)
  const titleOf = (p) => (p.kind === 'street' ? streetName(p) : p.kind === 'change' ? `${lineFor(p.line).own ? lineFor(p.line).name : lineFor(p.line).name.replace(/^(Line \d+).*/, '$1')} ${changeName(p)}` : planName(p));
  const phasesOf = (p) => (p.kind === 'street' ? streetPhases(p, evalOf(p), streetName(p)) : p.kind === 'change' ? changePhases(evalOf(p), changeName(p), tunnels(p) ? 1 : 0)
    : linePhases(p, evalOf(p), p.project?.cuts ?? p.cuts ?? []));
  const building_ = (p) => p.project && !p.project.built;
  const sitesOf = (p) => (!building_(p) ? null : p.kind === 'street' ? streetSites(evalOf(p)) : p.kind === 'change' ? changeSites(evalOf(p), stretchesFor(p.line))
    : lineSites(evalOf(p), phasesOf(p)[p.project.phase]));
  // City lines closed for works: the stretches each project closes, and the pieces left running.
  const closures = () => {
    const by = new Map();
    for (const p of plans.plans) {
      if (p.kind !== 'change' || !building_(p)) continue;
      const ks = evalOf(p).closed;
      if (!ks.length) continue;
      by.set(p.line, [...new Set([...(by.get(p.line) ?? []), ...ks])]);
    }
    return by;
  };
  // ---------------- running the rail lines (SPEC §12.3 stage 3)
  // How far a line plan has opened: the end of its last finished phase (metres along it), or 0.
  const openedTo = (p) => {
    if (!p.project || p.kind === 'change' || p.kind === 'street') return 0;
    const phases = phasesOf(p);
    const n = p.project.built ? phases.length : p.project.phase;
    return n ? phases[n - 1].b : 0;
  };
  // Your subway and LRT lines and extensions as far as they are open, out of their tunnels: [[lon, lat]] runs, for
  // development lots to keep off (player's ask 2026-12-19). A line you drew is wherever you drew it, so its surface
  // track counts too, an LRT's as well.
  const ownRail = () => railPlans().flatMap((p) => {
    const to = p.mode === 'streetcar' ? 0 : openedTo(p);
    if (!to) return [];
    const ev = evalOf(p);
    const runs = [];
    let cur = null;
    for (let i = 0; i < ev.ll.length; i++) {
      if (ev.m[i] <= to + 0.5 && ev.grade[i] !== 'tunnel') (cur ??= []).push(ev.ll[i]);
      else if (cur) { runs.push(cur); cur = null; }
    }
    if (cur) runs.push(cur);
    return runs.filter((r) => r.length > 1);
  });
  // The subway and LRT lines as they run now, with their grades by piece (a line, its extensions), for their decks.
  // (a GO line or UP Express once you gave it four tracks)
  const deckLines = () => [...rail.lines.filter((l) => l.mode === 'subway' || l.mode === 'lrt' || (l.mode === 'regional' && railService.lines[l.id]?.quad.length)), ...railPlans().filter((p) => p.mode !== 'streetcar' && !p.extend)].flatMap((l) => {
    const s = serviceOf(l.id);
    if (!s) return [];
    const pieces = railPlans().filter((p) => (p.id === l.id || p.extend?.line === l.id) && openedTo(p)).map((p) => {
      const own = ownLine(p.id);
      if (own) { const { path } = own.line.services[0]; return { path, cum: cumOf(path), grades: asBuiltTrack(own.arr, railService.lines[p.id]).flatMap((x) => x.grades) }; }
      const ev = evalOf(p);
      const cum = cumOf(ev.ll);
      return { path: ev.ll, cum, grades: ev.grade.slice(0, cum.length - 1).map((g, i) => [cum[i], cum[i + 1], g]) };
    });
    if (track.lines[l.id]) {
      const { path } = l.services[0];
      pieces.unshift({ path, cum: cumOf(path), grades: asBuiltTrack(track.lines[l.id], railService.lines[l.id]).flatMap((x) => x.grades), bridges: track.bridges?.[l.id] ?? [], onRoad: track.onRoad?.[l.id] ?? [], street: l.mode === 'lrt' });
    }
    return [{ id: l.id, colour: s.colour, changed: !!railService.lines[l.id]?.regrades.length, trainM: MODELS[s.code].lengthM, path: s.run.path, cum: cumOf(s.run.path), stops: s.run.stops, pieces, ...(s.quad?.length ? { quad: s.quad, turns: s.express?.span ?? [] } : {}) }];
  });
  // An opened extension, for railservice.cityLine.
  // A line's opened extensions for withExts: each once the end it leaves from is open (ends: the line's own ends
  // that are; null, both), and one leaving another extension's last station once that one is built, after it, at
  // the same end.
  const extsOf = (id, ends = null) => {
    const all = railPlans().filter((x) => x.extend?.line === id && openedTo(x));
    const parentOf = (x) => { const q = plans.get(x.extend.station.split(':')[0]); return q?.extend ? q : null; };
    const out = [];
    let from = all.filter((x) => !parentOf(x) && (!ends || ends.includes(x.extend.station))).map((x) => [x, extOf(x)]);
    while (from.length) {
      out.push(...from.map(([, e]) => e));
      from = from.flatMap(([q, e]) => (q.project?.built ? all.filter((x) => parentOf(x) === q).map((x) => [x, { ...extOf(x), atStart: e.atStart }]) : []));
    }
    return out;
  };
  // An opened extension (withExts), with the stations its finished Change plans added and closed (not when raw).
  const extOf = (p, raw = false) => {
    const ev = evalOf(p);
    const to = openedTo(p);
    const { path, m: lengthM } = pathTo(ev.ll, ev.m, to);
    const first = linesById[p.extend.line] ? linesById[p.extend.line].services[0].stops[0][0] : `${p.extend.line}:0`; // (a line of yours)
    let stations = ev.stations.map((s, k) => ({ id: s.terminal ? p.extend.station : `${p.id}:${k}`, name: s.name, lon: s.lon, lat: s.lat, m: s.m, t: s.t }))
      .filter((s) => s.m <= to + 0.5);
    const st = !raw && railService.lines[p.id];
    if (st && (st.added.length || st.closed.length)) {
      const k = cumOf(path).at(-1) / (lengthM || 1); // a station's m in Change is on the run's measure
      const tAt = (m) => {
        let i = 0;
        while (i < stations.length - 2 && stations[i + 1].m < m) i++;
        const [a, b] = [stations[i], stations[i + 1]];
        return a.t + (b.t - a.t) * Math.max(0, Math.min(1, (m - a.m) / (b.m - a.m || 1)));
      };
      const added = openAdded(st).map((a) => ({ id: a.id, name: a.name, lon: a.lon, lat: a.lat, m: a.m / k }))
        .filter((a) => a.m > stations[0].m && a.m < stations.at(-1).m).map((a) => ({ ...a, t: tAt(a.m) }));
      stations = [...stations.filter((s) => s.id === p.extend.station || !st.closed.includes(s.id)), ...added].sort((a, b) => a.m - b.m);
    }
    return { plan: p.id, atStart: first === p.extend.station, path, lengthM, stations };
  };
  const baseNeed = new Map(); // city line → the trains it came with (today's service)
  // A city streetcar line (feedback after M6): its timetable and vehicles, run on its street (no track); the worker
  // keeps its own copy and only takes new trips an hour (closedLines' tph).
  const cameWith = (line) => (line.vehicle?.code === 'TTC_BUS' ? 'surfaceBus' : 'streetcar');
  const vmOf = (line) => railService.model[line.id] ?? cameWith(line);
  const surfaceRuns = new Map(); // line → its run as it came (fixed: the street doesn't change)
  // A streetcar line's opened extensions lengthen its run (so it needs more cars) and add stops: then the worker runs
  // the line as yours (closedLines), extended, instead of its own copy.
  const surfaceRun = (line) => {
    const id = line.id;
    const exts = extsOf(id);
    if (!surfaceRuns.has(id)) {
      const km = (path) => path.reduce((a, p, i) => (i ? a + Math.hypot((p[0] - path[i - 1][0]) * 80470, (p[1] - path[i - 1][1]) * 111130) / 1000 : 0), 0); // m per degree at 43.7°N
      const lenKm = Math.max(...line.services.map((s) => km(s.path)));
      const stops = Math.max(...line.services.map((s) => s.stops?.length ?? 2));
      const run = { mode: 'streetcar', legMin: [(lenKm / 16) * 60], stops: new Array(stops) }; // transit.js MODE: 16 km/h
      surfaceRuns.set(id, run);
      baseNeed.set(id, trainsNeeded(run, tphOf(line.tripsPerHour, null, Infinity)).max);
    }
    const base = surfaceRuns.get(id);
    const run = exts.length ? { ...base, exts, legMin: [base.legMin[0] + exts.reduce((t, e) => t + (e.lengthM / 1000 / 16) * 60, 0)],
      stops: new Array(base.stops.length + exts.reduce((t, e) => t + e.stations.length - 1, 0)) } : base;
    const custom = railService.timetables[id] ?? null;
    return { run, custom, need: trainsNeeded(run, tphOf(line.tripsPerHour, custom, SURFACE_LIMIT)) };
  };
  // The vehicles of the surface lines are one pool per kind (streetcars; 12 m buses on the bus-run 503): those the
  // lines came with plus every one bought. Their needs add up by kind of day and period; short, every line runs the
  // same share of its timetable (as buses do, network.js shortage()).
  const surfacePool = (vm) => {
    const lines = rail.lines.filter((l) => l.mode === 'streetcar' && vmOf(l) === vm);
    const came = rail.lines.filter((l) => l.mode === 'streetcar' && cameWith(l) === vm); // (the cars stay in the fleet when a line changes)
    const needs = lines.map((l) => surfaceRun(l).need);
    came.forEach(surfaceRun);
    const by = Object.fromEntries(KINDS.map((k) => [k, SERVICE_PERIODS.map((_, p) => needs.reduce((t, n) => t + n.by[k][p], 0))]));
    return { lines, need: { by, max: Math.max(0, ...KINDS.flatMap((k) => by[k])) },
      owned: came.reduce((t, l) => t + baseNeed.get(l.id), 0) + railService.pooled(vm), onOrder: railService.pooledOnOrder(vm) };
  };
  const surfaceOf = (line) => {
    const vm = vmOf(line);
    const { run, custom, need } = surfaceRun(line);
    const pool = surfacePool(vm);
    const scale = trainScale(pool.need, pool.owned);
    const V = TRAINS[vm];
    return { id: line.id, run, vehicle: vm === cameWith(line) ? line.vehicle : { code: vm, label: V.label, capacity: V.capacity, lengthM: V.lengthM }, switching: railService.switching[line.id],
      cap: SURFACE_LIMIT, custom, headways: custom ?? headwaysOf(line.tripsPerHour), native: line.tripsPerHour,
      need, pool, scale, mode: vm, name: line.name, colour: line.colour, chip: chip(line), managed: !!custom || !!scale || !!run.exts, surface: true };
  };
  // Where a line's run has four tracks, once you have built some on it or on its opened extensions (exts): {quad: [[m0, m1]],
  // whole: they go the whole way}.
  const quadOf = (id, run, exts = []) => {
    const at = new Map(run.stops);
    const ranges = [];
    let yours = false;
    let whole = true;
    for (const pid of [id, ...exts.map((e) => e.plan)]) {
      const st = railService.lines[pid];
      const arr = asBuiltTrack(linesById[pid] ? track.lines[pid] : ownLine(pid)?.arr, st);
      yours ||= !!st?.quad.length;
      whole &&= !!arr;
      for (const s of arr ?? []) {
        const [a, b] = linesById[pid] ? [s.m0 + run.offset, s.m1 + run.offset] : [at.get(s.from), at.get(s.to)];
        if (s.tracks >= 4 && a !== undefined && b !== undefined) ranges.push([Math.min(a, b), Math.max(a, b)]);
        else whole = false;
      }
    }
    return { quad: yours ? joinRanges(ranges) : [], whole };
  };
  // A line's express trains, if they run and there is still a station for them to skip: {skip, headways, ends, quad, span, own, run}. need: the
  // trains they take on model c, added to the locals' (local: their trips an hour).
  const expressFor = (id, run, quad, whole) => {
    const x = railService.express[id];
    if (!quad.length || !KINDS.some((k) => x?.headways[k].some(Boolean))) return null;
    const span = expressSpan(run, quad, x.ends);
    const r = expressRun(run, quad, x.skip, span);
    return r && { ...x, quad, span, own: ownTracks(quad, span, whole), run: r };
  };
  const withExpress = (need, x, c, local, cap) => (x ? addNeed(need, trainsNeeded(withModel(x.run, c), expressTph(local, x.headways, cap, null, x.own))) : need);
  // A GO line or UP Express (feedback after M6): Metrolinx's timetable, with yours where it runs more often (your
  // trains are paid by the train-hour inside the city, like the line's others), and infill stations built through Change.
  const goServiceOf = (line) => {
    const id = line.id;
    const st = railService.lines[id];
    const built = asBuiltTrack(track.lines[id], st);
    const stops = line.services[0].stops.filter(([s]) => !st?.closed.includes(s)).map(([s, m]) => [s, m]);
    const stopDefs = openAdded(st).map((a) => ({ id: a.id, name: a.name, lon: a.lon, lat: a.lat }));
    for (const a of openAdded(st)) stops.push([a.id, Math.round(a.m)]);
    stops.sort((x, y) => x[1] - y[1]);
    const run = { mode: 'regional', path: line.services[0].path, stops, stopDefs, offset: 0, built,
      legMin: stops.slice(1).map(([, m], k) => ((m - stops[k][1]) / 1000 / MODE.regional.cruiseKmh) * 60) };
    const cap = trackLimit('regional', built);
    const custom = railService.timetables[id] ?? null;
    // On trains of yours it needs enough of them for the whole timetable, like any line; Metrolinx's come with it.
    const code = railService.codeOf(id, line.vehicle, 'regional');
    const own = code !== line.vehicle.code;
    const { quad, whole } = quadOf(id, run);
    const x = expressFor(id, run, quad, whole);
    const local = goTph(line.tripsPerHour, custom, cap);
    const needFor = (c) => withExpress(trainsNeeded(withModel(run, c), local), x, c, local, cap);
    const owned = railService.owned(id, 'regional');
    const need = own ? needFor(code) : { max: 0 };
    const scale = own ? trainScale(need, owned) : null;
    const zero = Object.fromEntries(KINDS.map((k) => [k, SERVICE_PERIODS.map(() => 0)]));
    const t = goTph(line.tripsPerHour, custom, cap, scale);
    const express = x && { ...x, tph: expressTph(local, x.headways, cap, scale, x.own) };
    const extraTrips = (custom || x) && !scale ? t.weekday.reduce((a, n, h) => a + n + (express?.tph.weekday[h] ?? 0) - (line.tripsPerHour.weekday[h] ?? 0), 0) * 2 : 0;
    const xTrips = extraTrips && x ? express.tph.weekday.reduce((a, n) => a + n, 0) * 2 : 0; // (expresses may run part of it)
    const cityMin = cityMinOf(line);
    return { id, run: withModel(run, code), code, own, train: MODELS[railService.switching[id]?.code ?? code], switching: railService.switching[id], needFor,
      cap, custom, headways: custom ?? zero, native: line.tripsPerHour, need, owned, onOrder: railService.onOrder(id, 'regional'),
      scale, mode: 'regional', name: line.name, colour: line.colour, chip: chip(line), go: line.id === 'UP' ? 'UP' : 'GO', cityMin, extraTrips,
      weekdayCost: (extraTrips * cityMin - xTrips * Math.max(0, cityMin - (x ? trainsNeeded(x.run, local).runMin : 0))) / 60 * MODELS[code].hourly * ECONOMY.bookScale,
      quad, whole, local, express, managed: own || !!custom || !!x || stopDefs.length > 0 || !!st?.closed.length };
  };
  // Everything about how a subway or LRT line runs now (a city line's id, or a new line's plan id), or null.
  // Where a line runs at street level, which holds it to fewer trains an hour: {km, at: the stretch, if it is only one}.
  const streetPart = (built) => {
    const on = built.map((s) => [s, s.grades.reduce((t, [a, b, g]) => t + (g === 'surface' ? b - a : 0), 0)]).filter(([, m]) => m > 0);
    return on.length ? { km: on.reduce((t, [, m]) => t + m, 0) / 1000, at: on.length === 1 ? `${stationName(on[0][0].from)}–${stationName(on[0][0].to)}` : null } : null;
  };
  const serviceOf = (id) => {
    if (linesById[id]?.mode === 'streetcar') return surfaceOf(linesById[id]);
    if (linesById[id]?.mode === 'regional' && track.lines[id]) return goServiceOf(linesById[id]);
    const plan = linesById[id] ? null : plans.get(id);
    if (plan) {
      const to = openedTo(plan);
      if (!to || plan.extend) return null;
      // Its opened extensions join it once it is all open (an extension can be built while the line is).
      // Its opened extensions, each once the end it leaves from is open (the start with the first phase; the far end
      // when the line is all built: player's report, 2026-12-17, an extension at Victoria Park waiting on phase 2).
      const base = withInfill(newLine(plan, evalOf(plan), to), railService.lines[id]);
      const ends = [base.stops[0][0], plan.project.built ? base.stops.at(-1)[0] : null];
      const exts = extsOf(id, ends);
      const run = withExts(base, exts);
      const { quad, whole } = quadOf(id, run, exts);
      const capOf = (c) => trackLimit(plan.mode, [{ grades: plan.grades.map((g) => [0, 1, g]), tracks: whole ? 4 : 2 }], MODELS[c].driverless);
      const code = railService.codeOf(id, null, plan.mode);
      const cap = capOf(code);
      const custom = railService.timetables[id] ?? null;
      const headways = custom ?? NEW_LINE_HEADWAYS[plan.mode];
      const x = expressFor(id, run, quad, whole);
      const needFor = (c) => {
        const local = tphOf(null, headways, capOf(c));
        return withExpress(trainsNeeded(withModel(run, c), local), x, c, local, capOf(c));
      };
      const need = needFor(code);
      const owned = railService.owned(id, plan.mode);
      const scale = trainScale(need, owned);
      const local = tphOf(null, headways, cap);
      return { quad, whole, local, express: x && { ...x, tph: expressTph(local, x.headways, cap, scale, x.own) }, id, run: withModel(run, code), code, train: MODELS[railService.switching[id]?.code ?? code], switching: railService.switching[id], needFor, capOf,
        cap, custom, headways, native: null, need, owned, onOrder: railService.onOrder(id, plan.mode),
        scale, mode: plan.mode, name: planName(plan), colour: plan.colour, chip: planChip(plan), managed: true };
    }
    const line = linesById[id];
    if (!track.lines[id]) return null;
    const st = railService.lines[id];
    const exts = extsOf(id);
    const run = cityLine(line, track.lines[id], st, exts);
    const { quad, whole } = quadOf(id, run, exts);
    const capOf = (c) => trackLimit(run.mode, whole ? run.built : run.built.map((s) => ({ ...s, tracks: 2 })), MODELS[c].driverless);
    const code = railService.codeOf(id, line.vehicle, run.mode);
    const cap = capOf(code);
    const custom = railService.timetables[id] ?? null;
    const x = expressFor(id, run, quad, whole);
    const needFor = (c) => {
      const local = tphOf(line.tripsPerHour, custom, capOf(c));
      return withExpress(trainsNeeded(withModel(run, c), local), x, c, local, capOf(c));
    };
    const need = needFor(code);
    if (!baseNeed.has(id)) baseNeed.set(id, trainsNeeded(cityLine(line, track.lines[id], null), tphOf(line.tripsPerHour, null, Infinity)).max);
    const owned = (run.mode === line.mode ? baseNeed.get(id) : 0) + railService.owned(id, run.mode);
    const scale = trainScale(need, owned);
    const changed = !!(st && (st.regrades.length || st.added.length || st.closed.length || st.mode));
    return { id, run: withModel(run, code), code, train: MODELS[railService.switching[id]?.code ?? code], switching: railService.switching[id], needFor, capOf,
      cap, custom, headways: custom ?? headwaysOf(line.tripsPerHour), native: line.tripsPerHour, need, owned,
      onOrder: railService.onOrder(id, run.mode), street: run.mode === 'lrt' ? streetPart(run.built) : null, scale, mode: run.mode, name: line.name, colour: line.colour, chip: chip(line),
      quad, whole, local: tphOf(line.tripsPerHour, custom, cap), express: x && { ...x, tph: expressTph(tphOf(line.tripsPerHour, custom, cap), x.headways, cap, scale, x.own) },
      managed: changed || exts.length > 0 || !!x || !!custom || !!scale || code !== line.vehicle.code };
  };
  // The other streetcar a line could run: its fleet's cars first, then new ones.
  const surfaceChoices = (s) => {
    if (s.mode === 'surfaceBus' || s.switching) return [];
    const code = s.mode === 'streetcar' ? 'streetcar45' : 'streetcar';
    const m = TRAINS[code];
    const pool = surfacePool(code);
    const coming = Object.entries(railService.switching).filter(([, w]) => w.code === code);
    const needs = [pool.need, s.need, ...coming.map(([id]) => surfaceRun(linesById[id]).need)];
    const need = Math.max(...KINDS.flatMap((k) => SERVICE_PERIODS.map((_, p) => needs.reduce((t, n) => t + n.by[k][p], 0))));
    const n = code === 'streetcar' ? 0 : Math.max(0, need - pool.owned - pool.onOrder - coming.reduce((t, [, w]) => t + w.n, 0));
    return [{ code, m, n, cost: n * m.price, days: n ? TRAINS.leadDays : TRAINS.moveDays, cap: s.cap, wait: '',
      title: `${n ? `${n} streetcars` : 'From the fleet you have'}; the other lines can use its ${TRAINS[s.mode].name}` }];
  };
  // The trains a GO line or UP Express could change to: new ones, yours in storage, or back to Metrolinx's (free; yours go into
  // storage). UP Express's platforms fit 3 cars: the first longer trains pay for longer ones (platforms: the stations).
  const goChoices = (s) => {
    if (s.switching) return [];
    const line = linesById[s.id];
    const came = line.vehicle.code;
    return Object.entries(MODELS).filter(([code, m]) => m.fits === s.go && code !== s.code
      && (code === came || railService.stored[code] || (m.sold && (m.quick || m.capacity > MODELS[s.code].capacity)))).map(([code, m]) => {
      const back = code === came;
      const n = back ? 0 : Math.max(1, s.needFor(code).max);
      const q = railService.quote(code, n);
      const st = railService.lines[s.id];
      const platforms = s.go === 'UP' && m.lengthM > MODELS[came].lengthM
        ? line.services[0].stops.map(([sid]) => sid).filter((sid) => !st?.platforms.includes(sid) && !st?.closed.includes(sid)) : [];
      return { code, m, back, n, platforms, cost: q.cost + platforms.length * UP_PLATFORM, days: q.days, cap: s.cap, wait: '',
        title: back ? 'Metrolinx’s own trains; yours go into storage'
          : `${n} trains${q.stored ? `, ${q.stored} from storage` : ''}${platforms.length ? `, and longer platforms at ${platforms.length} stations` : ''}; ${s.own ? 'the old ones go into storage' : 'Metrolinx takes its own back'}` };
    });
  };
  const choicesOf = (s) => (s.go ? goChoices : s.surface ? surfaceChoices : modelChoices)(s);
  // The models a line could change to: [{code, m, up (its own trains with more cars), n, stored, cost, days, wait: what it needs first}].
  const modelChoices = (s) => {
    if (s.switching) return [];
    const cur = MODELS[s.code];
    const line = linesById[s.id];
    // Its own track on the street, and its extensions' (being built too).
    const parts = railPlans().filter((p) => (p.id === s.id || p.extend?.line === s.id) && p.project && evalOf(p).km.surface > 0.005);
    const km = (s.street?.km ?? 0) + parts.reduce((t, p) => t + evalOf(p).km.surface, 0);
    const works = plans.plans.some((p) => p.kind === 'change' && p.line === s.id && building_(p) && (partOf(p, 'convert') || partOf(p, 'regrade')?.grade === 'surface'));
    return Object.entries(MODELS).filter(([code, m]) => m.mode === s.mode && code !== s.code
      && (cur.longer === code || railService.stored[code] || (m.sold && (m.driverless || m.capacity > cur.capacity)))).map(([code, m]) => {
      const up = cur.longer === code;
      const n = up ? s.owned + s.onOrder : Math.max(1, s.needFor(code).max);
      const q = up ? { cost: n * cur.extra, days: TRAINS.leadDays, stored: 0 } : railService.quote(code, n);
      const short = line && !m.high ? shortPlatforms(line, track.lines[s.id], railService.lines[s.id], m.lengthM) : [];
      const low = m.high ? s.run.stops.map(([sid]) => sid).filter((sid) => !railService.high[sid]) : [];
      const wait = works ? 'After the work on the line' : m.high && km > 0.005 ? `${km.toFixed(1)} km still at street level${!parts.length && s.street?.at ? ` (${s.street.at})` : ''}`
        : low.length || short.length ? `${low.length ? 'Light metro' : 'Longer'} platforms first: ${low.length + short.length} station${low.length + short.length > 1 ? 's' : ''} (Build → Change → Platforms)` : '';
      return { code, m, up, n, stored: q.stored, cost: q.cost, days: q.days, cap: s.capOf(code), wait };
    });
  };
  // Subway and LRT lines that run: the city's (with track) and opened new lines.
  const railIds = () => [...rail.lines.filter((l) => track.lines[l.id] || l.mode === 'streetcar').map((l) => l.id), ...railPlans().filter((p) => !p.extend && openedTo(p)).map((p) => p.id)];
  extraRows = () => railPlans().filter((p) => !p.extend && openedTo(p)).map((p) => ({ id: p.id, chip: planChip(p), name: planName(p),
    group: 'rapid', cap: MODELS[railService.codeOf(p.id, null, p.mode)].capacity }));
  // The lines the worker runs instead of its own copies, and the books' modes and station upkeep.
  closedLines = () => {
    const lines = [];
    const suspend = [];
    const shut = closures();
    let upkeep = 0;
    const extra = [];
    const tph = {}; // streetcar lines on a timetable of yours, or short of cars: trips an hour for the worker's copy
    const cars = {}; // [riders, metres] a car, on streetcar lines that changed theirs
    const stops = []; // new streetcar stops (no value capture)
    const skipped = []; // stations expresses pass, for the map
    for (const id of railIds()) {
      const s = serviceOf(id);
      if (!s) continue;
      if (s.surface && s.run.exts) {
        // Extended: run as yours, on the streets (the worker matches them through the stops), the city's copy suspended.
        const run = { ...cityLine(linesById[id], null, null, s.run.exts), vehicle: s.vehicle };
        finance.runOf[id] = (TRAINS[s.mode].hourly ?? ECONOMY.hourly.streetcar) / ECONOMY.hourly.streetcar;
        suspend.push(id);
        lines.push(...railDefs(id, s.name, s.colour, run, tphOf(s.native, s.custom, s.cap, s.scale)));
        for (const d of run.stopDefs) { upkeep += ECONOMY.stationYear.streetcar; stops.push({ ...d, lines: [id] }); }
        continue;
      }
      if (s.surface) {
        finance.runOf[id] = (TRAINS[s.mode].hourly ?? ECONOMY.hourly.streetcar) / ECONOMY.hourly.streetcar;
        if (s.vehicle !== linesById[id].vehicle) cars[id] = [s.vehicle.capacity, s.vehicle.lengthM];
        if (s.managed) tph[id] = tphOf(s.native, s.custom, s.cap, s.scale);
        continue;
      }
      finance.modeOf[id] = s.mode;
      finance.runOf[id] = MODELS[s.code].hourly / ECONOMY.hourly[s.go === 'UP' ? 'UP' : s.mode];
      const ks = shut.get(id) ?? [];
      for (const d of s.run.stopDefs) { upkeep += ECONOMY.stationYear[s.mode]; extra.push({ ...d, lines: [id], mode: s.mode }); }
      if (s.express) {
        const mine = new Map(s.run.stopDefs.map((d) => [d.id, d]));
        const served = new Set(s.express.run.stops.map(([sid]) => sid));
        for (const [sid, m] of s.run.stops) {
          const at = mine.get(sid) ?? stationsById[sid]?.markers.find((x) => x.mode === s.mode) ?? stationsById[sid]; // (where its marker is)
          if (at && !served.has(sid) && m > s.express.span[0] && m < s.express.span[1]) skipped.push({ lon: at.lon, lat: at.lat, mode: s.mode });
        }
      }
      if (!s.managed && !ks.length) continue;
      if (linesById[id]) suspend.push(id);
      const st = linesById[id] && ks.length ? stretchesFor(id) : null;
      const off = wholeOf(id) ? 0 : s.run.offset; // (a whole line's stretches are in the run's metres already)
      const ranges = st ? ks.map((k) => [st[k].m0 + off, st[k].m1 + off]) : [];
      const tph_ = s.go ? goTph(s.native, s.custom, s.cap, s.scale) : tphOf(s.native, s.custom ?? (s.native ? null : s.headways), s.cap, s.scale);
      lines.push(...railDefs(id, s.name, s.colour, s.run, tph_, ranges, s.express));
    }
    // Joined stations: one stop, the interchange's (its id, name and place).
    if (Object.keys(railService.joined).length) {
      for (const def of lines) {
        def.stops = (def.stops ?? []).map((d) => {
          const c = canonOf(d.id);
          const info = c !== d.id && stationInfo(c);
          return info ? { id: c, name: info.name, lon: info.lon, lat: info.lat } : d;
        });
        for (const sv of def.services) sv.stops = sv.stops.map(([s, m]) => [canonOf(s), m]);
      }
    }
    finance.newStationsYear = upkeep;
    builtStations = extra.map((d) => [d.lon, d.lat]);
    builtRapid = extra.filter((d) => d.mode === 'subway' || d.mode === 'lrt'); // (your own buildings can go by them)
    builtGo = extra.filter((d) => d.mode === 'regional'); // (and by these, if their trains are frequent)
    setRailTrack([...cityRail(railService.lines), ...ownRail()]); // development lots keep off your opened track too
    setDecks(map, deckLines());
    setSkips(map, skipped);
    document.getElementById('key-express').hidden = !skipped.length;
    planCtx.stations = [...ctxStations, ...[...extra, ...stops].filter((d) => !ctxStations.some((c) => c.id === d.id))];
    // Stations of yours a change closed: still there for Change to reopen (they run no more, so the lines above lack them).
    const infill = Object.values(railService.lines).flatMap((st) => st.added);
    for (const sid of Object.values(railService.lines).flatMap((st) => st.closed)) {
      if (planCtx.stations.some((c) => c.id === sid)) continue;
      const [pid, k] = String(sid).split(':');
      const q = plans.get(pid);
      const s = q && q.kind !== 'change' && k !== undefined ? evalOf(q).stations[Number(k)] : infill.find((a) => a.id === sid);
      if (s) planCtx.stations.push({ id: sid, name: s.name, lon: s.lon, lat: s.lat });
    }
    // Stations you built and opened, not joined to another: a bus route drawn past one stops there (worker railStops).
    const stations = extra.filter((d) => canonOf(d.id) === d.id).map(({ id, name, lon, lat }) => ({ id, name, lon, lat }));
    return { lines, suspend, tph, cars, stations };
  };
  const ctxStations = planCtx.stations.slice();
  // A line's Timetable section in its panel.
  const expressTab = { id: null, on: false, timer: 0 }; // the line whose Express timetable is open; its stops, being picked
  const lineRiders = new Map(); // line id → Map station → riders getting on there in the last 24 hours (worker 'lineStops')
  const expressInfo = (id, s, redraw) => {
    if (!s.quad?.length || !s.run.stops.some(([, m]) => canSkip(s.quad, m))) return null;
    if (expressTab.id !== id) Object.assign(expressTab, { id, on: false });
    const riders = lineRiders.get(id);
    const saved = railService.express[id];
    const long = [...s.quad].sort((a, b) => b[1] - b[0] - (a[1] - a[0]))[0]; // (at first, where they have tracks of their own)
    const within = turnStops(s.run, [long]).filter(([, m]) => m > long[0] - 5 && m < long[1] + 5);
    const x = saved ?? { ends: s.whole || within.length < 2 ? null : [within[0][0], within.at(-1)[0]], skip: riders ? quietStops(s.run, s.quad, new Map(s.run.stops.map(([sid]) => [sid, riders.get(canonOf(sid)) ?? 0]))) : [],
      headways: Object.fromEntries(KINDS.map((k) => [k, SERVICE_PERIODS.map(() => 0)])) };
    const put = (next) => { railService.express[id] = next; railService.save(); applyNetwork(); if (selected === id) redraw(); };
    const span = expressSpan(s.run, s.quad, x.ends);
    const own = ownTracks(s.quad, span, s.whole);
    const run = expressRun(s.run, s.quad, x.skip, span);
    const on = s.run.stops.filter(([, m]) => m >= span[0] && m <= span[1]);
    return { on: expressTab.on, headways: x.headways, own,
      turns: turnStops(s.run, s.quad).map(([sid, m]) => ({ id: sid, name: stationName(sid), from: m === span[0], to: m === span[1], m })),
      stops: on.map(([sid, m]) => ({ id: sid, name: stationName(sid), can: canSkip(s.quad, m), skip: canSkip(s.quad, m) && x.skip.includes(sid), riders: riders?.get(canonOf(sid)) })),
      runMin: run && trainsNeeded(run, s.local).runMin, localMin: trainsNeeded(expressRun(s.run, s.quad, [], span) ?? s.run, s.local).runMin,
      room: Object.fromEntries(KINDS.map((k) => [k, SERVICE_PERIODS.map((P) => s.cap - (own ? 0 : Math.max(...s.local[k].slice(P.from, P.to))))])),
      show: (on) => { expressTab.on = on; redraw(); },
      set: (headways) => { clearTimeout(expressTab.timer); put({ ...x, headways }); },
      turn: (ends) => { clearTimeout(expressTab.timer); put({ ...x, ends }); },
      // (a moment after the last click: every change restarts the line's expresses)
      pick: (skip) => {
        x.skip = [...x.skip.filter((sid) => !on.some(([o]) => o === sid)), ...skip];
        clearTimeout(expressTab.timer);
        expressTab.timer = setTimeout(() => put(x), 900);
      } };
  };
  const showTimetable = (id, redraw) => {
    const s = serviceOf(id);
    if (!s) return;
    timetableSection(panel, { ...s, x: expressInfo(id, s, redraw) }, {
      set: (h) => { railService.timetables[id] = h; railService.save(); applyNetwork(); redraw(); },
      reset: linesById[id] ? () => { delete railService.timetables[id]; railService.save(); applyNetwork(); redraw(); } : null,
      finance: () => { setTab('finance'); setFinanceSub('fleet'); },
      choices: choicesOf(s),
      switchTo: (code) => {
        const L = choicesOf(serviceOf(id)).find((x) => x.code === code);
        if (!L || L.wait || (L.cost > 0 && !finance.buyTrains(L.cost))) return;
        if (L.platforms?.length) railService.st(id).platforms.push(...L.platforms);
        if (s.surface) railService.switchSurface(id, code, L.n);
        else railService.switchTo(id, code, L.n, L.up);
        contracts.note(`${L.m.name} ${L.cost ? 'ordered for' : 'are moving to'} ${s.name}: they arrive in ${L.days} days.`);
        if (L.m.high) for (const p of plans.plans) if (!p.project) planEvals.delete(p.id); // (none of them on the street now)
        showMoney();
        redraw();
      },
      available: () => finance.available,
    });
  };
  // A row per line; the surface lines' pools a row each (ordered as 'streetcar', or as the line if it is the pool's only one).
  const trainRows = () => {
    const rows = [];
    const pools = new Set();
    for (const s of railIds().map(serviceOf)) {
      if (!s || (s.go && (!s.own || MODELS[s.switching?.code ?? s.code].price === 0))) continue; // (Metrolinx's trains)
      if (!s.surface) { rows.push({ id: s.id, chip: s.chip, name: s.name, mode: s.mode, train: s.train, cost: (n) => railService.quote(s.switching?.code ?? s.code, n).cost, owned: s.owned, onOrder: s.onOrder, need: s.need.max }); continue; }
      if (pools.has(s.mode)) continue;
      pools.add(s.mode);
      const one = s.pool.lines.length === 1;
      rows.push({ id: one ? s.id : s.mode, chip: one ? s.chip : '', name: one ? s.name : `${s.pool.lines.length} streetcar lines`,
        mode: s.mode, owned: s.pool.owned, onOrder: s.pool.onOrder, need: s.pool.need.max });
    }
    return [...rows, ...buildingRows()];
  };
  // Lines being built, so their trains can be on order before they open: a new line not yet open (what the whole
  // line needs on its first timetable), and an LRT line being converted (the subway trains it will need).
  const buildingRows = () => plans.plans.filter((p) => building_(p) && p.kind !== 'street').flatMap((p) => {
    if (p.kind === 'change') {
      if (!partOf(p, 'convert') || !track.lines[p.line]) return [];
      const line = linesById[p.line];
      const copies = {};
      const copyOf = (q) => (copies[q] ??= structuredClone(railService.lines[q] ?? { regrades: [], quad: [], added: [], closed: [], mode: null, platforms: [] }));
      applyChange(p, evalOf(p), copyOf);
      const st = copyOf(p.line);
      const exts = extsOf(line.id);
      const run = cityLine(line, track.lines[line.id], st, exts);
      const need = trainsNeeded(run, tphOf(line.tripsPerHour, railService.timetables[line.id] ?? null, trackLimit('subway', run.built)));
      return [{ id: line.id, chip: chip(line), name: `${line.name} as subway`, mode: 'subway', train: MODELS[DEFAULT_MODEL.subway], cost: (n) => railService.quote(DEFAULT_MODEL.subway, n).cost, owned: railService.owned(line.id, 'subway'),
        onOrder: railService.onOrder(line.id, 'subway'), need: need.max, later: true }];
    }
    if (p.extend || openedTo(p)) return [];
    const ev = evalOf(p);
    const code = railService.codeOf(p.id, null, p.mode);
    const cap = trackLimit(p.mode, [{ grades: p.grades.map((g) => [0, 1, g]), tracks: 2 }], MODELS[code].driverless);
    const need = trainsNeeded(withModel(newLine(p, ev, ev.m.at(-1)), code), tphOf(null, railService.timetables[p.id] ?? NEW_LINE_HEADWAYS[p.mode], cap));
    const [owned, onOrder] = [railService.owned(p.id, p.mode), railService.onOrder(p.id, p.mode)];
    // Its model, until it has trains: the stations are built for it.
    const models = owned + onOrder ? null : Object.entries(MODELS).filter(([k, m]) => m.mode === p.mode && (k === DEFAULT_MODEL[p.mode] || k === code || m.sold || railService.stored[k])
      && (!m.high || ev.km.surface <= 0.005)).map(([k, m]) => [k, m.name, k === code]);
    return [{ id: p.id, chip: planChip(p), name: planName(p), mode: p.mode, train: MODELS[code], cost: (n) => railService.quote(code, n).cost, models, owned, onOrder, need: need.max, later: true }];
  });
  const fleetFor = (id) => serviceOf(id)?.name ?? (id === 'streetcar' || id === 'streetcar45' ? 'the streetcar lines' : plans.get(id) ? planName(plans.get(id)) : id);
  const trainsWord = (t, n) => (n > 1 ? t.label.replace(' (older fleet)', '').replace(/(train|vehicle|streetcar|bus)$/, (w) => (w === 'bus' ? 'buses' : `${w}s`)) : t.label.replace(' (older fleet)', ''));
  const orderTrains = (id, mode, n) => {
    let code = null;
    if (mode === 'subway' || mode === 'lrt' || mode === 'regional') {
      const s = serviceOf(id);
      code = s?.mode === mode ? s.switching?.code ?? s.code : railService.codeOf(id, null, mode); // (not open, or being converted)
    }
    const q = code ? railService.quote(code, n) : { cost: n * TRAINS[mode].price, days: TRAINS.leadDays };
    if (q.cost > 0 && !finance.buyTrains(q.cost)) return;
    railService.order(id, mode, n, code);
    contracts.note(`${n} × ${trainsWord(code ? MODELS[code] : TRAINS[mode], n)} ${q.cost ? 'ordered for' : 'moving to'} ${fleetFor(id)}: arriving in ${q.days} days.`);
    showMoney();
    drawFinance();
  };
  let worksKey = '';
  // The city's station labels and markers, and which ones your joins made interchanges or your changes closed.
  let cityGeo = null, cityLabelKey = '';
  // The sites on the map (hatched), the roads they narrow (worker), the closed stretches.
  const syncWorks = () => {
    const sites = [];
    const items = [];
    for (const p of plans.plans) {
      if (!p.project) continue;
      const colour = p.kind === 'change' ? lineFor(p.line).colour : p.kind === 'street' ? '#8a7a62' : p.colour;
      if (p.kind !== 'change' && p.kind !== 'street') { // built phases drawn solid
        const ev = evalOf(p);
        const phases = phasesOf(p);
        const upTo = p.project.built ? phases.length : p.project.phase;
        for (const ph of phases.slice(0, upTo)) {
          items.push({ state: 'built', line: p.extend?.line ?? p.id, colour, coords: ev.ll.filter((_, i) => ev.m[i] >= ph.a - 0.5 && ev.m[i] <= ph.b + 0.5) });
        }
      }
      const s = sitesOf(p);
      if (!s) continue;
      if (p.kind === 'change') {
        const st = stretchesFor(p.line);
        for (const k of evalOf(p).closed) items.push({ state: 'closed', colour, coords: st[k].coords });
      }
      for (const c of s.hatch) items.push({ state: 'active', colour, coords: c });
      for (const [lon, lat] of s.open) sites.push([+lon.toFixed(5), +lat.toFixed(5), WORKS.laneM, WORKS.laneFactor]);
      for (const [lon, lat] of s.boxes) sites.push([+lon.toFixed(5), +lat.toFixed(5), WORKS.boxM, WORKS.laneFactor]);
    }
    // Stations of opened lines and extensions, and infill stations.
    for (const id of railIds()) {
      const s = serviceOf(id);
      if (s && !s.surface) {
        for (const d of s.run.stopDefs) {
          const c = canonOf(d.id);
          items.push({ state: 'station', point: [d.lon, d.lat], id: d.id, name: c === d.id ? d.name : stationInfo(c)?.name, line: id, joined: c !== d.id,
            interchange: groupOf(d.id).length > 1 });
          if (c !== d.id) items.push({ state: 'connector', coords: [joinPoint(c, d), [d.lon, d.lat]] });
        }
      }
    }
    setWorks(map, items);
    // A city station one of yours joined is an interchange: labelled from as far out as the city's own.
    const joinedCity = [...new Set(Object.keys(railService.joined).map(canonOf))].filter((c) => stationsById[c]).sort();
    // A city station closed on every line it serves (Change → Stations, player's ask 2026-12-19): an X over its faded
    // marker and a faded name, until a change reopens it.
    const closedCity = rail.stations.filter((s) => s.lines.every((l) => railService.lines[l]?.closed.includes(s.id))).map((s) => s.id).sort();
    const labelKey = `${joinedCity.join()}|${closedCity.join()}`;
    if (labelKey !== cityLabelKey) {
      cityLabelKey = labelKey;
      cityGeo ??= railGeoJSON(rail);
      const set = new Set(joinedCity);
      const shut = new Set(closedCity);
      const mark = (f, extra) => ({ ...f, properties: { ...f.properties, ...extra, closed: shut.has(f.properties.id) } });
      map.getSource('station-labels')?.setData({ ...cityGeo.labels, features: cityGeo.labels.features.map((f) =>
        mark(f, set.has(f.properties.id) ? { interchange: true } : {})) });
      map.getSource('station-markers')?.setData({ ...cityGeo.markers, features: cityGeo.markers.features.map((f) => mark(f, {})) });
    }
    const key = JSON.stringify(sites);
    if (key !== worksKey && sim) { worksKey = key; sim.postMessage({ type: 'works', sites }); }
  };
  // After any change to the projects: save, list, redraw, and tell the simulation.
  const afterProjects = (network_ = false) => {
    plans.save();
    drawChangeList(); // a line of yours just built can be changed
    listPlans();
    syncWorks();
    if (network_) { listRoutes(); applyNetwork(); }
    const p = selected && plans.get(selected);
    if (p && !building() && !panel.hidden) renderPlanPanel(p);
  };
  const startProject = (p) => {
    const order = Math.max(0, ...plans.plans.map((x) => x.project?.order ?? 0)) + 1;
    if (p.kind === 'street') { // (the buildings in its way, as they are now)
      const { shapes, ...t } = evalOf(p).takes ?? {};
      p.takes = t.n ? t : null;
    }
    const platforms = p.kind === 'change' && partOf(p, 'platforms');
    if (platforms) { // (its own from now on: other plans leave these stations out)
      platforms.at = evalOf(p).parts[p.parts.indexOf(platforms)].at ?? [];
      for (const q of plans.plans) if (q.kind === 'change' && !q.project) planEvals.delete(q.id);
    }
    p.project = { order, cuts: p.kind === 'change' ? [] : [...(p.cuts ?? [])], phase: 0, worked: 0, spent: 0,
      paused: false, stalled: false, age: 0, due: 0, built: false, busId: null };
    // A change that closes track: its replacement bus joins the network (your buses) while the work is done.
    if (p.kind === 'change' && evalOf(p).closedRuns?.length && p.replacement) {
      const f = network.fresh();
      network.upsert({ ...p.replacement, id: f.id, ref: f.ref, replaces: p.id });
      askRefit(); // (drawn a while ago, maybe)
      p.project.busId = f.id;
    }
    contracts.note(`Construction started: ${titleOf(p)}.`);
    afterProjects(true);
  };
  const retireBus = (p) => {
    if (p.project?.busId && network.get(p.project.busId)) network.remove(p.project.busId);
  };
  const cancelProject = (p) => {
    retireBus(p);
    for (const c of contracts.granting.filter((x) => x.attached.includes(p.id))) {
      contracts.detach(c.id, p.id, grantBasis);
      contracts.note(c.attached ? `"${c.title}": ${titleOf(p)} was cancelled, so the grant goes to the rest`
        : `"${c.title}": its project was cancelled, so the grant stopped (${money(c.grantPaid)} kept)`, c.issuer, 0, { id: c.id, tone: 'warn' });
    }
    contracts.note(`Construction cancelled: ${titleOf(p)} (${money(p.project.spent)} spent).`);
    delete p.project;
    afterProjects(true);
  };
  // Each midnight, after the day is booked: a day's work on every project.
  // A plan's share built (0–1), or null if it is gone.
  const planProgress = (id) => {
    const p = plans.get(id);
    if (!p) return null;
    return !p.project ? 0 : p.project.built ? 1 : progressOf(p, phasesOf(p));
  };
  // What a grant's projects are weighed by (contracts.builtShare): each one's share built, and its cost.
  const grantBasis = {
    progressOf: (id) => planProgress(id),
    costOf: (id) => { const p = plans.get(id); const c = p && evalOf(p).cost; return typeof c === 'number' ? c : c?.total ?? 0; },
  };
  const zonePts = (nbs) => nbs.flatMap((n) => contracts.nb[n].zones.map((z) => [zones.lon[z], zones.lat[z]]));
  const nearAny = (sts, pts) => { // is any of the stations within RAIL.servesM of any of the points?
    const kx = 111320 * Math.cos((43.7 * Math.PI) / 180);
    const r2 = RAIL.servesM ** 2;
    return sts.some((s) => pts.some(([x, y]) => ((s.lon - x) * kx) ** 2 + ((s.lat - y) * 110540) ** 2 <= r2));
  };
  // Does a rail plan serve a rapid-transit contract: a station within RAIL.servesM of its origin areas, or of the
  // crowded line's stations? An extension also serves a commute when the line it extends is there already and its
  // own stations reach the destination (your Ontario Line, built from the north, then on to downtown).
  const servesContract = (c, p) => {
    const sts = evalOf(p).stations;
    const pts = c.family === 'relief'
      ? linesById[c.line].services[0].stops.map(([sid]) => stationsById[sid]).filter(Boolean).map((s) => [s.lon, s.lat])
      : zonePts(c.fromSet);
    if (nearAny(sts, pts)) return true;
    if (c.family !== 'commute' || !p.extend) return false;
    const base = wholeOf(p.extend.line)?.line ?? lineFor(p.extend.line);
    const on = (base?.services[0].stops ?? []).map(([sid]) => planCtx.stations.find((s) => s.id === sid)).filter(Boolean);
    return nearAny(on, pts) && nearAny(sts, zonePts(c.toSet));
  };
  // A rapid-transit contract's grant in its panel: the attached project, or the plans that could be. A relief grant
  // also takes changes to the crowded line itself (player's call, 2026-12-17: re-grading Line 5 relieves it).
  railInfo = (c) => {
    if (!c.grant) return null;
    const taken = new Set(contracts.granting.flatMap((x) => x.attached));
    const changes = c.family === 'relief'
      ? plans.plans.filter((p) => p.kind === 'change' && p.line === c.line && !p.project?.built && !taken.has(p.id))
        .map((p) => ({ id: p.id, name: titleOf(p), ok: true, why: '' }))
      : [];
    return {
      attached: (c.attached ?? []).map((id) => plans.get(id)).filter(Boolean)
        .map((p) => ({ id: p.id, name: titleOf(p), pct: Math.round(planProgress(p.id) * 100) })),
      options: railPlans().filter((p) => !p.project?.built && !taken.has(p.id)).map((p) => {
        const ok = servesContract(c, p);
        return { id: p.id, name: titleOf(p), ok, why: ok ? '' : `no station within ${RAIL.servesM / 1000} km` };
      }).concat(changes),
    };
  };
  // A line that just opened without the trains it needs.
  const trainsNote = (p) => {
    const s = serviceOf(p.extend ? p.extend.line : p.id);
    return s && s.owned < s.need.max ? ` It has ${s.owned} of the ${s.need.max} trains it needs, so it runs less often: order more in Finance → Fleet.` : '';
  };
  let opened = false;
  const projectDay = () => {
    // Trains due today arrive.
    const came = railService.day(serviceOf);
    for (const o of came) {
      if (o.kept !== undefined) {
        contracts.note(`${fleetFor(o.line)} runs ${(MODELS[o.code] ?? TRAINS[o.code]).name.replace(/^[A-Z]/, (c) => c.toLowerCase())} from today.${o.kept ? ` Its ${o.kept} old trains are in storage.` : ''}`, null, 0, { tone: 'good' });
        continue;
      }
      contracts.note(`${o.n} × ${trainsWord(MODELS[o.code] ?? TRAINS[o.mode] ?? MODELS[DEFAULT_MODEL[o.mode]], o.n)} ${o.stored ? 'went into storage' : `arrived for ${o.mode.startsWith('streetcar') ? 'the streetcar lines' : fleetFor(o.line)}`}.`);
    }
    if (came.length) {
      applyNetwork();
      drawFinance();
      if (!panel.hidden && plans.get(selected)) renderPlanPanel(plans.get(selected)); // (the open line's trains may be new)
      else if (!panel.hidden && linesById[selected]) selectLine(selected);
    }
    const teamDay = (work) => {
      teamWork = work;
      for (const n of team.day(work)) contracts.note(n);
      drawAgency();
    };
    if (!plans.plans.some(building_)) return teamDay({ any: false, tunnel: false });
    opened = false;
    // The unfinished changes' lines as they are, for their selections to follow what is built today.
    const openChanges = () => plans.plans.filter((q) => q.kind === 'change' && !q.project?.built);
    const trackWas = new Map(openChanges().map((q) => [q.line, stretchesFor(q.line)]));
    const trackChanged = () => {
      stretchCache.clear();
      wholeCache.clear();
      for (const q of openChanges()) {
        planEvals.delete(q.id);
        moveSelection(q, trackWas.get(q.line), stretchesFor(q.line));
      }
      for (const id of trackWas.keys()) trackWas.set(id, stretchesFor(id));
      plans.save();
    };
    const closedBefore = JSON.stringify([...closures()]);
    const work = workDay(plans.plans, {
      cutsOf,
      saved: (x) => { team.saved += x; },
      finance, money,
      nameOf: titleOf,
      phasesOf,
      note: (text) => contracts.note(text),
      adjust: (d, why) => contracts.adjust('community', d, why),
      standingOf: (p) => {
        const s = sitesOf(p);
        if (!s) return 0;
        const bare = p.kind === 'change' && !p.project.busId ? evalOf(p).closedRuns?.length ?? 0 : 0;
        return weeklyStanding(s, planCtx.density, bare);
      },
      onPhase: (p, ph, n) => { opened = true; contracts.note(`${titleOf(p)}: phase ${ph.p + 1} of ${n} (${ph.from}–${ph.to}) is open. Riders can use it from today.${trainsNote(p)}`); },
      onBuilt: (p) => {
        opened = true;
        retireBus(p);
        p.project.builtDay = today; // (its place among a line's stages)
        if (p.kind !== 'street' && p.kind !== 'change') trackChanged(); // (an extension: its line's pieces and metres)
        if (p.kind === 'change') {
          // The change takes effect: the line runs on the new track, with its stations; the plan keeps how it was.
          const ev = evalOf(p);
          p.frozen = { title: changeName(p), ev: JSON.parse(JSON.stringify(ev)) };
          const was = partOf(p, 'convert') ? serviceOf(p.line) : null;
          applyChange(p, ev);
          if (was) railService.retire(p.line, was.code, was.owned); // (an LRT's trains, once it is a subway)
          p.parts.forEach((c, j) => { // new platforms (kept by station: they may be on an extension)
            if (c.type !== 'platforms') return;
            if (c.kind === 'high') for (const sid of ev.parts[j].at ?? []) railService.high[sid] = true;
            else railService.st(plans.get(p.line)?.extend?.line ?? p.line).platforms.push(...ev.parts[j].at ?? []);
          });
          railService.save();
          trackChanged();
          for (const sid of partOf(p, 'stations')?.close ?? []) if (removed(sid) && groupOf(sid).length > 1) separate(sid); // (its interchange goes on without it)
          if (!building()) drawPlans(selected ? { selected } : {});
          contracts.note(`${titleOf(p)} is finished and in service${ev.closedRuns?.length ? ': the line runs through again' : ''}.${was?.owned ? ` Its ${was.owned} old trains are in storage.` : ''}`);
        } else if (p.kind === 'street') {
          // The street joins the graph with the joins it has today (worked out afresh, with the city's streets
          // loaded), after every street opened before it.
          const open = () => {
            planEvals.delete(p.id);
            const ev = evalOf(p);
            p.opened = { seq: Math.max(0, ...openedPlans().map((q) => q.opened.seq)) + 1, ...(p.type === 'remove' ? { edges: ev.edges, own: ev.own, twoway: ev.twoway, ramps: ev.ramps } : p.type === 'widen' || p.type === 'transit' || p.type === 'priority' || p.type === 'carfree' || p.type === 'speed' || p.type === 'calm' ? { edges: ev.edges }
              : p.type === 'oneway' ? { ways: ev.ways, contraKm: ev.contraKm, lines: ev.lines }
              : p.type === 'buslane' || p.type === 'bikelane' ? { ways: ev.ways } : p.type === 'grade' ? { through: ev.through }
              : p.type === 'bikepark' ? { at: ev.at, station: ev.station } : { joins: ev.joins }) };
            plans.save();
            if (p.takes?.n) { // the buildings in its way
              const { n, blocked, ...t } = p.takes;
              const [lon, lat] = ev.ll[Math.floor(ev.ll.length / 2)];
              finishDemolition(addDemolition({ ...t, land: 'street', lon, lat, zone: developments.zoneOf(lon, lat), m2: 0, title: titleOf(p), days: 0, done: true, day: today }));
            }
            for (const q of streetPlans()) planEvals.delete(q.id);
            sendStreets();
            drawPlans();
            // Street space taken for transit: Drivers & freight lose standing, the community gains (STANDING.lanes).
            const L = STANDING.lanes;
            const per = p.type === 'buslane' ? L[p.lane === 'parking' ? 'parking' : 'buslane']
              : p.type === 'bikelane' ? L[p.bike !== 'protected' ? 'painted' : p.take === 'parking' ? 'bikeParking' : 'diet']
                : p.type === 'oneway' && p.dir === 'two' ? L.twoway
                : p.type === 'remove' ? { drivers: (REMOVE[ev.cls] ?? REMOVE.local).drivers, community: REMOVED_LAND[p.land === 'clear' ? 'clear' : 'green'].community } : L[p.type];
            const km = p.type === 'buslane' || p.type === 'bikelane' ? ev.laneKm : p.type === 'speed' ? ev.slowed : ev.lengthKm;
            if (per) for (const [who, d] of Object.entries(per)) contracts.adjust(who, Math.max(-L.max, Math.min(L.max, Math.round(d * km * 10) / 10)), `${titleOf(p)} on ${ev.name}`);
            if (p.type === 'remove') contracts.streetsGone(new Set(ev.edges));
            contracts.note(p.type === 'remove' ? `${ev.name} is gone there: ${p.land === 'clear' ? 'the land is clear to build on' : 'people walk and cycle along the green strip'}.`
              : p.type === 'buslane' ? `${titleOf(p)} is open: ${p.lane === 'middle' ? 'streetcars' : 'buses'} on ${ev.name} have their own lane there${p.hours === 'rush' ? ' in the weekday rush hours' : ''}.`
              : p.type === 'transit' ? `${titleOf(p)} is open: ${ev.name} is transit-only there, and through traffic goes elsewhere.`
              : p.type === 'priority' ? `${titleOf(p)} is on: buses and streetcars get priority at ${ev.signals} signals on ${ev.name}.`
              : p.type === 'bikelane' ? `${titleOf(p)} is open: ${ev.name} has a ${p.bike === 'protected' ? 'protected' : 'painted'} bike lane there${p.bike === 'protected' && p.take !== 'parking' ? ', in what was a traffic lane' : ''}.`
              : p.type === 'carfree' ? `${titleOf(p)} is open: ${ev.name} is ${p.who === 'bike' ? 'a cycling street' : 'a pedestrian street'} there, and cars go around.`
              : p.type === 'bikepark' ? `${titleOf(p)} is open: ${ev.station ? `riders can cycle to ${ev.name} and leave their bikes there` : 'cyclists have somewhere to lock up there'}.`
              : p.type === 'oneway' ? `${titleOf(p)} is done: ${ev.name} runs ${p.dir === 'two' ? 'both ways' : 'one way'} there${ev.contraKm ? `, with a contraflow lane for ${ev.lines.join(', ')}` : ''}.`
              : p.type === 'speed' ? `${titleOf(p)} is in force: ${p.kmh ?? 30} km/h on ${ev.name}.`
              : p.type === 'calm' ? `${titleOf(p)} is done: traffic on ${ev.name} goes slower there, and through traffic finds other roads.`
              : p.type === 'widen' ? `${titleOf(p)} is finished: ${ev.name} has a lane more each way there.`
              : p.type === 'grade' ? `${titleOf(p)} is finished: ${ev.through} runs under ${ev.cross.join(' and ')} without stopping.`
              : p.type === 'path' ? `${titleOf(p)} is open: people walk and cycle along it.`
              : `${titleOf(p)} is open: buses can run on it (draw a route along it in Build → Bus route).`, null, 0, { tone: 'good' });
            contracts.onChange?.();
          };
          if (baseReady()) open(); else loadBaseStreets().then(open);
        } else contracts.note(`${titleOf(p)} is open. Riders can use it from today.${trainsNote(p)}`);
      },
    });
    contracts.grantDay(grantBasis, (id) => titleOf(plans.get(id)));
    teamDay(work);
    afterProjects(opened || JSON.stringify([...closures()]) !== closedBefore);
    showMoney();
  };
  window.citydev.projectDay = projectDay;
  // Stations under construction (they lift land values a little ahead of opening).
  const plannedStations = () => railPlans().filter((p) => p.project && !p.project.built).flatMap((p) => {
    const to = openedTo(p);
    return evalOf(p).stations.filter((s) => !s.terminal && s.m > to + 0.5).map((s) => [s.lon, s.lat]);
  });
  // Each midnight: land values move toward their targets, value capture is paid; a fresh measurement weekly.
  const landDay = () => {
    // Developments: construction moves on, open ones fill by their transit access, and people move in tonight.
    const dv = developments.day((z) => (landValue.access ? landValue.scores(z).total : 0));
    for (const x of demolitions.day()) {
      finishDemolition(x);
      contracts.onChange?.();
    }
    // News of the big ones; infill rises quietly.
    for (const d of dv.started) if (!d.infill) contracts.note(`Work started on ${d.name}.`, null, 0, { dev: d.id });
    for (const d of dv.opened) if (!d.infill) contracts.note(d.use === 'parking' ? `${d.name} is open: drivers can leave their cars there and ride.` : `${d.name} is finished: people start moving in.`, null, 0, { dev: d.id, tone: 'good' });
    if (dv.opened.some((d) => d.use === 'parking')) sendLots();
    if (dv.started.some((d) => d.lot) || today % 7 === 1) syncParking();
    for (const d of dv.full) if (!d.infill) contracts.note(`${d.name} is full.`, null, 0, { dev: d.id });
    drawDevelopments(map, developments.list);
    if (selected && developments.get(selected)) selectDev(selected);
    if (dv.changed.length || dv.started.length) sim.postMessage({ type: 'develop', devs: [...dv.started, ...dv.changed].map((d) => developments.target(d)) });
    if (dv.opened.length) { landValue.refreshWorth(); refreshZones(map, zones); }
    landValue.day();
    finance.capture(landValue.capture(builtStations).yearly / 28);
    finance.rent(developments.rentDay(DEVS.partner.rentYield));
    if (density === 'value' || density === 'valueChange') setLandValue(map, landValue);
    if (today % 7 === 1) {
      sim.postMessage({ type: 'access', centres: contracts.centresForAccess() });
      const nameOf = (z) => zones.neighbourhoods[zones.neighbourhood[z]];
      const infill = offerLots().then((lots) => infillWeek(developments, landValue, nameOf, Math.random, lots)); // drawn as they're added
      // Cleared land: a developer builds on one piece of it a week.
      const free = demolitions.sites();
      if (free.length) {
        const x = free[Math.floor(Math.random() * free.length)];
        infill.then(offerLots).then((lots) => buildOnCleared(developments, x, nameOf, Math.random, lots)).then((d) => {
          if (d) contracts.note(`Developers will build ${d.homes} homes on the land you cleared: ${x.title}.`, null, 0, { dev: d.id });
          else { x.full = true; demolitions.save(); }
        });
      }
    }
  };
  window.citydev.landDay = landDay;
  listPlans();
  drawChangeList();
  syncWorks();
  // Street plans drawn before the city's streets loaded, drawn again with their junctions.
  loadBaseStreets().then(() => { drawPlans(); listPlans(); syncWorks(); finance.clearKm = clearableKm(openedPlans()); });
  // ---------------- dock (SPEC §9.1): a tab opens its page beside the tabs; the open tab closes it (L, O, F).
  // Details of something selected (#info) take the dock's place over the tab's page, with Back to the tab (or
  // Close when no tab is open); they show whenever the details panel isn't hidden.
  const dock = document.getElementById('dock');
  const tabs = [...document.querySelectorAll('#dock-tabs [data-tab]')];
  const TAB_LABEL = { stats: 'Statistics', stations: 'Stations', agency: 'Agency', contracts: 'Contracts', arcs: 'Arcs', lines: 'Lines', build: 'Build', overlays: 'Overlays', finance: 'Finance', settings: 'Settings' };
  let tab = null;
  const syncDock = () => {
    const detail = !panel.hidden;
    dock.hidden = !tab && !detail;
    dock.classList.toggle('showing-detail', detail);
    for (const t of tabs) t.setAttribute('aria-expanded', String(t.dataset.tab === tab));
    for (const p of dock.querySelectorAll('[data-pane]')) p.hidden = detail || p.dataset.pane !== tab;
    const back = panel.querySelector('.back');
    if (back) back.textContent = tab ? TAB_LABEL[tab] : 'Close';
  };
  new MutationObserver(syncDock).observe(panel, { attributes: true, attributeFilter: ['hidden'], childList: true });
  // ---------------- the Stations tab (player's ask 2026-12-23): the busiest stops, by riders or by new developments' riders, on
  // every line or one kind of it (the worker's 'stations', each second while it is open).
  const STATIONS_MOST = 100;
  const stationSort = { key: 'on', dir: -1 };
  let stationFilter = 'rapid';
  const stationTabs = document.getElementById('stations-tabs');
  const askStations = () => {
    if (tab !== 'stations' || !panel.hidden) return;
    const lines = stationFilter === 'all' ? null : lineTable.rows.filter((r) => r.group === stationFilter).map((r) => r.id);
    sim?.postMessage({ type: 'stations', filter: stationFilter, lines, ...stationSort, most: STATIONS_MOST });
  };
  const stationTable = new StopTable(document.getElementById('stations-table'), { columns: ['on', 'from', 'to'], sort: stationSort, ranked: true,
    onSort: askStations, onPick: (s) => openStation(s, s.lines[0]) });
  const drawStations = (m) => {
    if (m.filter !== stationFilter) return;
    const chips = new Map(lineTable.rows.filter((r) => r.group !== 'bus').map((r) => [r.id, r.chip]));
    stationTable.set(m.rows.map((r) => ({ ...r, chips: r.lines.map((l) => chips.get(l)).filter(Boolean).slice(0, 3).join('') })));
  };
  const drawStationTabs = () => {
    stationTabs.innerHTML = LINE_FILTERS.map(([f, label]) => `<button data-f="${f}" aria-pressed="${f === stationFilter}">${label}</button>`).join('');
  };
  stationTabs.onclick = (e) => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    stationFilter = b.dataset.f;
    drawStationTabs();
    askStations();
  };
  drawStationTabs();
  // ---------------- the Statistics tab (player's ask 2026-12-19): a record a day (game/stats.js), against Day 1
  const statsLog = new StatsLog();
  let statsBase = null; // Day 1's record (monday.json)
  let statsLedger = null; // the latest ledger's part of a day's record, waiting for that day's trips
  let statsSub = 'ridership';
  const statsBody = document.getElementById('stats-body');
  const statsTabs = document.getElementById('stats-tabs');
  wireCharts(statsBody);
  // A line's mode for boardings (an LRT converted to subway counts as subway; bus routes are buses).
  const statsModeOf = (id) => (id === 'UP' ? 'regional' : ['subway', 'lrt', 'streetcar', 'regional'].includes(finance.modeOf[id]) ? finance.modeOf[id] : 'bus');
  const statsName = (id) => lineFor(id)?.name ?? (network.get(id) ? `${id} ${routeName(network.get(id))}` : `Route ${id}`);
  const drawStats = () => { if (tab === 'stats') renderStats(statsBody, { log: statsLog, base: statsBase, sub: statsSub, name: statsName }); };
  statsTabs.querySelectorAll('[data-sub]').forEach((b) => {
    b.onclick = () => {
      statsSub = b.dataset.sub;
      statsTabs.querySelectorAll('[data-sub]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      drawStats();
    };
  });
  // A day measured: its trips, its ledger's part and the developments as they stand. A day the game opened partway
  // through is left out (its trips count only from then).
  const recordStats = (m) => {
    if (m.day === contracts.cutShort) return;
    const open = developments.list.filter((d) => d.state === 'open' && d.use !== 'parking');
    const schools = new Set(developments.list.filter((d) => d.use === 'school').map((d) => d.id));
    statsLog.add({ ...tripStats(m, schools), ...(statsLedger?.day === m.day ? statsLedger : {}), day: m.day, kind: m.kind,
      residents: Math.round(zones.residents.reduce((a, b) => a + b, 0)),
      devRes: Math.round(open.reduce((a, d) => a + d.occupancy * d.homes * d.perHome, 0)),
      devJobs: Math.round(open.reduce((a, d) => a + d.occupancy * d.jobs, 0)),
      homes: open.reduce((a, d) => a + d.homes, 0),
      displaced: developments.list.reduce((a, d) => a + (d.displaced?.res ?? 0), 0),
      displacedJobs: developments.list.reduce((a, d) => a + (d.displaced?.jobs ?? 0), 0), roads: m.roads ?? null });
    drawStats();
  };
  const setTab = (name) => {
    tab = name;
    if (name === 'stats') drawStats();
    if (name !== 'build' && extendKey) setExtendLine(null);
    if (name === 'finance') drawFinance();
    if (name === 'agency') drawAgency();
    if (name === 'lines') lineTable.update(lastStats?.lines);
    if (name === 'stations') setTimeout(askStations); // (once a panel over it has closed)
    if (name === 'contracts') { contractsSeen = true; drawContracts(); }
    if (name === 'arcs') drawArcs();
    syncDock();
    if (!dock.hidden) dock.scrollTop = 0;
  };
  // A tab while details are open goes back to that tab's page.
  const toggleTab = (name) => {
    if (!panel.hidden) { clear(); setTab(name); } else setTab(tab === name ? null : name);
  };
  tabs.forEach((t) => { t.onclick = () => toggleTab(t.dataset.tab); });
  listRoutes();
  document.getElementById('tool-bus').onclick = newRoute;

  // ---------------- the Settings tab: choices about the game itself, kept in this browser
  const SETTINGS_KEY = 'citydev.settings.v1';
  const settings = { dest: 'time', freight: 'load', frames: 20, look: 'simple', theme: 'system', ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') };
  // How often the simulation sends where everyone is to the map (it draws every screen refresh between them): more
  // often keeps stops, red lights and boarding exact at high speed; less often is lighter on the computer.
  const FRAME_RATES = [
    [20, '20 a second', 'Smoothest: every stop and red light shown at any speed.'],
    [10, '10 a second', 'Every stop shown up to about 250×; faster, a few vehicles glide past some.'],
    [5, '5 a second', 'Lightest. Every stop shown up to about 100×; faster, more vehicles glide past some.'],
  ];
  const framesEl = document.getElementById('settings-frames');
  const sendSettings = () => sim?.postMessage({ type: 'settings', dest: settings.dest, freight: settings.freight, frames: settings.frames });
  const FREIGHTS = [
    ['load', 'As a share of every road', 'Trucks take up part of every road, the same everywhere.'],
    ['trips', 'With trips of their own', 'Trucks drive from factories, warehouses and the city’s edges to shops and job sites, so they crowd the roads there, go round jams, and pay your congestion charges.'],
  ];
  const freightEl = document.getElementById('settings-freight');
  const drawFreight = () => {
    freightEl.innerHTML = FREIGHTS.map(([id, label, note]) => `<button class="tool-card" data-freight="${id}" aria-pressed="${settings.freight === id}">
      <b>${label}</b><span>${note}</span></button>`).join('') + '<div class="set-label">Traffic settles into it over a few days.</div>';
  };
  freightEl.onclick = (e) => {
    const b = e.target.closest('[data-freight]');
    if (!b || b.dataset.freight === settings.freight) return;
    settings.freight = b.dataset.freight;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    sendSettings();
    drawFreight();
  };
  drawFreight();
  const DEST_METHODS = [
    ['time', 'By their quickest way there', 'Each place is weighed by the fastest way that person can get there: walking, transit, or driving if they have a car. Lighter on the computer.'],
    ['logsum', 'By every way there', 'Each place is weighed by all the ways to get there, as people weigh them when choosing how to travel: fares, parking, comfort and habits. More exact; more work while each day is planned.'],
  ];
  const destEl = document.getElementById('settings-dest');
  const drawSettings = () => {
    destEl.innerHTML = DEST_METHODS.map(([id, label, note]) => `<button class="tool-card" data-dest="${id}" aria-pressed="${settings.dest === id}">
      <b>${label}</b><span>${note}</span></button>`).join('') + '<div class="set-label">Takes effect from the next day planned (each evening at 6 pm).</div>';
  };
  const drawFrames = () => {
    framesEl.innerHTML = FRAME_RATES.map(([n, label, note]) => `<button class="tool-card" data-frames="${n}" aria-pressed="${settings.frames === n}">
      <b>${label}</b><span>${note}</span></button>`).join('');
  };
  destEl.onclick = (e) => {
    const b = e.target.closest('[data-dest]');
    if (!b || b.dataset.dest === settings.dest) return;
    settings.dest = b.dataset.dest;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    sendSettings();
    drawSettings();
  };
  framesEl.onclick = (e) => {
    const b = e.target.closest('[data-frames]');
    if (!b || +b.dataset.frames === settings.frames) return;
    settings.frames = +b.dataset.frames;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    sendSettings();
    drawFrames();
  };
  // How new developments are drawn (development look stage 3): plain shapes, or our own detailed layer in 3D.
  const LOOKS = [
    ['simple', 'Simple', 'Plain shapes in their materials. Lightest on the computer.'],
    ['detailed', 'Detailed', 'In 3D: floors and windows by material, pitched roofs on townhouses, a lattice crane. A little more work for the computer.'],
  ];
  const lookEl = document.getElementById('settings-look');
  const drawLook = () => {
    lookEl.innerHTML = LOOKS.map(([id, label, note]) => `<button class="tool-card" data-look="${id}" aria-pressed="${settings.look === id}">
      <b>${label}</b><span>${note}</span></button>`).join('');
  };
  lookEl.onclick = (e) => {
    const b = e.target.closest('[data-look]');
    if (!b || b.dataset.look === settings.look) return;
    settings.look = b.dataset.look;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    setDevLook(map, settings.look === 'detailed');
    drawLook();
  };
  setDevLook(map, settings.look === 'detailed');
  // Light or dark (index.html sets it before the page draws); "As your computer" follows it when it changes.
  const THEMES = [
    ['system', 'As your computer', 'Light or dark as your computer is set, changing with it.'],
    ['light', 'Light', 'Warm paper.'],
    ['dark', 'Dark', 'A dark map and panels; lines, stations and vehicles keep their colours.'],
  ];
  const themeEl = document.getElementById('settings-theme');
  const drawTheme = () => {
    themeEl.innerHTML = THEMES.map(([id, label, note]) => `<button class="tool-card" data-theme="${id}" aria-pressed="${settings.theme === id}">
      <b>${label}</b><span>${note}</span></button>`).join('');
  };
  themeEl.onclick = (e) => {
    const b = e.target.closest('[data-theme]');
    if (!b || b.dataset.theme === settings.theme) return;
    settings.theme = b.dataset.theme;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    setTheme(settings.theme, map);
    drawTheme();
  };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (settings.theme === 'system') setTheme('system', map); });
  drawTheme();
  drawFrames();
  drawSettings();
  drawLook();
  // The version (player's ask, 2026-12-17): the newest of the game's code files, the page's and the simulation's, as
  // this page loaded them (their Last-Modified, from the browser's copy) against the site's now. A browser can keep
  // old copies, the simulation's above all, after the site has new ones.
  const versionEl = document.getElementById('settings-version');
  let codeFiles = null;
  let loadedAt = null;
  const codeUrls = async () => {
    if (codeFiles) return codeFiles;
    const inSim = await new Promise((done) => {
      if (!sim) { done([]); return; }
      const h = (e) => { if (e.data.type === 'files') { clearTimeout(t); sim.removeEventListener('message', h); done(e.data.urls); } };
      const t = setTimeout(() => { sim.removeEventListener('message', h); done([]); }, 3000);
      sim.addEventListener('message', h);
      sim.postMessage({ type: 'files' });
    });
    const urls = [location.href.split('#')[0], ...performance.getEntriesByType('resource').map((e) => e.name), ...inSim];
    codeFiles = [...new Set(urls)].filter((u) => { const x = new URL(u); return x.origin === location.origin && /(\.(js|css|html)|\/)$/.test(x.pathname); });
    return codeFiles;
  };
  const newest = async (urls, init) => {
    let t = 0;
    await Promise.all(urls.map(async (u) => {
      const r = await fetch(u, init).catch(() => null);
      const d = Date.parse(r?.headers.get('last-modified') ?? '');
      if (d > t) t = d;
    }));
    return t;
  };
  const when = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const drawVersion = async () => {
    versionEl.innerHTML = '<p class="note">Checking…</p>';
    const urls = await codeUrls();
    loadedAt ??= await newest(urls, { cache: 'force-cache' });
    const site = await newest(urls, { method: 'HEAD', cache: 'no-store' });
    versionEl.innerHTML = !loadedAt ? '<p class="note">The site doesn\'t say when its files changed.</p>'
      : `<p class="note">Game files from <b>${when(loadedAt)}</b>. ${site > loadedAt
        ? `<span class="warn">The site has newer ones, from ${when(site)}: reload the page.</span>` : 'Up to date with the site.'}
        <button class="link-btn" data-version="check">Check again</button></p>`;
  };
  versionEl.onclick = (e) => { if (e.target.closest('[data-version]')) drawVersion(); };
  const settingsTabs = document.getElementById('settings-tabs');
  settingsTabs.onclick = (e) => {
    const sub = e.target.closest('[data-sub]')?.dataset.sub;
    if (!sub) return;
    if (sub === 'game') { drawVersion(); backupAsk = null; drawBackups(); }
    settingsTabs.querySelectorAll('[data-sub]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sub === sub)));
    settingsTabs.parentElement.querySelectorAll('[data-subpane]').forEach((p) => { p.hidden = p.dataset.subpane !== sub; });
    drawReset(false); // a reset half-asked is forgotten on leaving
  };
  // Hard reset: the saved game goes (at the top of this file, as the page loads again) and the game starts from the
  // first day. A second click confirms.
  const resetEl = document.getElementById('settings-reset');
  const drawReset = (asking) => {
    resetEl.innerHTML = asking
      ? `<button class="tool-card danger" data-reset="yes"><b>Erase the saved game and start again</b>
          <span>Your lines and routes, money, fleet, contracts, developments and team are gone for good.</span></button>
        <button class="tool-card" data-reset="no"><b>Keep playing</b></button>`
      : `<button class="tool-card" data-reset="ask"><b>Hard reset</b>
          <span>Start over from the first day with the city as you found it. Settings are kept.</span></button>`;
  };
  resetEl.onclick = (e) => {
    const act = e.target.closest('[data-reset]')?.dataset.reset;
    if (act === 'ask') drawReset(true);
    else if (act === 'no') drawReset(false);
    else if (act === 'yes') {
      putBackup('reset').then(() => { // (the game as it is now, to be restored from Settings)
        sessionStorage.setItem('citydev.reset', '1');
        sim?.terminate();
        location.reload();
      });
    }
  };
  drawReset(false);
  // Saved copies (above, putBackup): restore one in place of the game being played, asked twice like a reset.
  const backupEl = document.getElementById('settings-backup');
  let backupAsk = null;
  const drawBackups = async () => {
    const copies = [['start', 'The game as it last started'], ['reset', 'The game before the hard reset']];
    const got = await Promise.all(copies.map(([slot]) => getBackup(slot)));
    const when = (b) => `${formatClock(b.minute)} · copied ${new Date(b.at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })}`;
    backupEl.innerHTML = copies.map(([slot, title], i) => {
      const b = got[i];
      if (!b) return '';
      return backupAsk === slot
        ? `<button class="tool-card danger" data-restore="yes" data-slot="${slot}"><b>Replace the game you are playing with this copy</b>
            <span>${when(b)} · what you did after it is gone</span></button>
          <button class="tool-card" data-restore="no"><b>Keep playing</b></button>`
        : `<button class="tool-card" data-restore="ask" data-slot="${slot}"><b>${title}</b><span>${when(b)}</span></button>`;
    }).join('') || '<div class="note">None yet. A copy is kept each time a game at least a day old starts, and when a hard reset erases one.</div>';
  };
  backupEl.onclick = (e) => {
    const b = e.target.closest('[data-restore]');
    if (!b) return;
    if (b.dataset.restore === 'yes') {
      sessionStorage.setItem('citydev.restore', b.dataset.slot);
      sim?.terminate();
      location.reload();
      return;
    }
    backupAsk = b.dataset.restore === 'ask' ? b.dataset.slot : null;
    drawBackups();
  };

  // ---------------- the Agency tab (A): the in-house team
  const agencyEl = document.getElementById('agency-team');
  function drawAgency() {
    if (tab !== 'agency') return;
    agencyEl.innerHTML = agencyHtml(team, teamWork);
  }
  agencyEl.onclick = (e) => {
    const b = e.target.closest('[data-hire]');
    if (!b || !team.hire(b.dataset.hire, +b.dataset.d)) return;
    drawAgency();
    if (selected && plans.get(selected)) renderPlanPanel(plans.get(selected));
  };

  // ---------------- money: cash in the top bar, the Finance tab (F)
  const cashBtn = document.getElementById('cash');
  const financeOverview = document.getElementById('finance-overview');
  const financeFleet = document.getElementById('finance-fleet');
  const financeTrains = document.getElementById('finance-trains');
  financeTrains.onclick = (e) => {
    const b = e.target.closest('[data-train]');
    if (b) orderTrains(b.dataset.train, b.dataset.mode, +b.dataset.n);
  };
  financeTrains.onchange = (e) => {
    if (!e.target.dataset.model) return;
    railService.model[e.target.dataset.model] = e.target.value;
    railService.save();
    planEvals.clear(); // (its extensions may be on the street)
    drawFinance();
  };
  let liveMoney = null; // the last 24 hours, from the worker's stats
  let financeSub = 'overview'; // Overview, Fares or Fleet
  const drawFinance = () => {
    if (financeSub === 'overview') renderOverview(financeOverview, finance, liveMoney);
    if (financeSub === 'fleet') {
      renderFleet(financeFleet, finance, fleetNeeds(readyRoutes()), Object.fromEntries(Object.keys(ELECTRIC).map((v) => [v, electricSwap(v)]).filter(([, x]) => x)), canBuy);
      const html = trainsHtml(trainRows(), finance.available, railService.stored);
      if (financeTrains.drawnHtml !== html) { financeTrains.innerHTML = html; financeTrains.drawnHtml = html; }
    }
  };
  const financeTabs = document.getElementById('finance-tabs');
  const setFinanceSub = (sub) => {
    financeSub = sub;
    financeTabs.querySelectorAll('[data-sub]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sub === sub)));
    financeTabs.parentElement.querySelectorAll('[data-subpane]').forEach((p) => { p.hidden = p.dataset.subpane !== sub; });
    drawFinance();
  };
  financeTabs.onclick = (e) => { const b = e.target.closest('[data-sub]'); if (b) setFinanceSub(b.dataset.sub); };
  const showMoney = () => {
    cashBtn.hidden = false;
    cashBtn.textContent = money(finance.cash);
    cashBtn.classList.toggle('neg', finance.cash < 0);
    cashBtn.title = `Cash; ${money(Math.min(ECONOMY.credit, finance.available))} of credit left. Finance (F)`;
    if (tab === 'finance') drawFinance();
  };
  cashBtn.onclick = () => toggleTab('finance');
  financeFleet.onclick = (e) => {
    const b = e.target.closest('[data-buy]');
    if (b) return buyBuses(b.dataset.buy, +b.dataset.n);
    const v = e.target.closest('[data-swap]')?.dataset.swap;
    const x = v && electricSwap(v);
    if (!x || !confirm(`Put ${x.routes} routes on electric buses${x.n ? ` and buy ${x.n} for ${money(x.cost)}` : ''}? You keep the old buses, at ${money(ECONOMY.busYear)} a year each.`)) return;
    if (x.n && !finance.buy(ELECTRIC[v], x.n)) return;
    for (const r of network.routes) if (r.vehicle === v) r.vehicle = ELECTRIC[v];
    network.save();
    listRoutes();
    applyNetwork();
    showMoney();
    drawFinance();
  };
  // Every route on this kind of bus made electric: {routes, n (buses to buy), cost}, or null with none.
  const electricSwap = (v) => {
    const routes = network.routes.filter((r) => r.vehicle === v).length;
    if (!routes) return null;
    const to = ELECTRIC[v];
    const n = Math.max(0, fleetNeeds(readyRoutes().map((r) => (r.vehicle === v ? { ...r, vehicle: to } : r)))[to] - finance.fleet[to]);
    return { routes, n, cost: n * ECONOMY.busPrice[to] };
  };
  // Winter clearing of protected bike lanes and trails (M7 stage 3): a yearly cost per km; the worker's bike times.
  financeOverview.addEventListener('click', (e) => {
    if (!e.target.closest('[data-clear]')) return;
    finance.winterClearing = !finance.winterClearing;
    finance.save();
    sim?.postMessage({ type: 'winterClearing', on: finance.winterClearing });
    drawFinance();
  });
  showMoney();
  // Fares (SPEC §8.1): a new policy waits for midnight; null takes back a waiting one.
  const faresPanel = new FaresPanel(document.getElementById('fares-panel'), finance, (p) => {
    finance.pendingFares = p;
    finance.save();
    sim?.postMessage({ type: 'fares', policy: p ?? finance.fares });
  }, () => finance.days.at(-1)?.capped ?? null);

  // ---------------- contracts (SPEC §7, M4 stage 4): the Contracts tab (C), details in the dock, areas on the map
  const [gatewaysJson, destinations, arcDefs, arcTemplates, outside] = await Promise.all([loadJSON('data/toronto/gateways.json'),
    loadJSON('data/toronto/destinations.json'), loadArcs(loadJSON), loadTemplates(loadJSON), loadJSON('data/toronto/outside.json')]);
  const hubs = outside.hubs; // bus hubs past the boundary (the worker routes buses to them on outside.json's roads)
  // The stretches traffic relief offers and contracts are measured on, for the worker (when they change).
  let watchKey = null;
  const watchTraffic = (force = false) => {
    if (!contracts) return;
    const list = contracts.trafficWatch();
    const key = JSON.stringify(list);
    if (key === watchKey && !force) return;
    watchKey = key;
    sim?.postMessage({ type: 'trafficWatch', list });
  };
  contracts = new Contracts({ zones, rail, network, finance, landValue, developments, gateways: gatewaysJson.gateways, destinations, onChange: () => { drawContracts(); showMoney(); watchTraffic(); } });
  contracts.streetLink = (c) => linkReached(c.places, openStreets()); // street-link contracts (M7)
  // A road project's widening: one of yours open on its stretch (the same road).
  contracts.widened = (c) => { const ks = new Set(c.ways.map((w) => w >> 1)); return openedPlans().some((p) => p.type === 'widen' && p.opened.edges.some((k) => ks.has(k))); };
  watchTraffic(true);
  parkingReady.then((pk) => { contracts.parking = pk; }); // developers build on big parking lots
  contracts.nearRail = railNear; // …never beside rail track
  // Arcs (stage 7): neighbourhood stories, moved on at each weekly check.
  contracts.arcs = new Arcs(contracts, arcDefs, arcTemplates);
  window.citydev.arcs = contracts.arcs;
  watchTraffic(); // (with the arcs' runs)
  drawDistricts(map, contracts.arcs.districts);
  // An arc's finale: its district's skyline, towers over homes and shops (bigger for a strong finish), announced
  // and built like any development, and its name on the map.
  contracts.arcs.onFinale = (district, def, F) => {
    drawDistricts(map, contracts.arcs.districts);
    const S = ARCS.skyline[district.grade];
    const brief = { lon: district.lon, lat: district.lat, use: district.use, form: 'towers', towers: S.towers, budget: S.budget };
    developments.clearSite(brief).then(({ lon, lat }) => developments.add({ ...brief, lon, lat, name: F.skyline ?? `${district.landmark} Centre`,
      source: `${def.title} (finale)` })).then((d) => {
      d.landmark = true;
      district.dev = d.id;
      developments.save();
      contracts.arcs.save();
      developments.onChange?.();
      const what = d.homes ? `${d.homes.toLocaleString('en-CA')} homes${d.jobs ? ' over shops' : ''}` : `${d.jobs.toLocaleString('en-CA')} jobs`;
      contracts.note(`${district.landmark}: ${d.massing.towers} towers announced, ${what}. Click to see before and after.`, def.lead, 0, { dev: d.id, before: district.arc });
    });
  };
  // A gateway contract's crossings on the map: the zones within 1.5 km of each.
  const gatewayZones = (gates) => {
    const out = [];
    for (const g of gates) {
      const { lon, lat } = gatewaysJson.gateways[g];
      for (let i = 0; i < zones.lon.length; i++) {
        if (Math.hypot((zones.lon[i] - lon) * zones.hex.kx, (zones.lat[i] - lat) * zones.hex.ky) <= 1500) out.push(i);
      }
    }
    return out;
  };
  // The hubs past the boundary a gateway contract's people can be bussed to: within HUB_KM of any of its crossings
  // (travel.js's hubKm).
  const HUB_KM = 12;
  const gatewayHubs = (gates) => hubs.filter((h) => gates.some((g) => {
    const { lon, lat } = gatewaysJson.gateways[g];
    return Math.hypot((h.lon - lon) * zones.hex.kx, (h.lat - lat) * zones.hex.ky) <= HUB_KM * 1000;
  }));
  // A developer's project taken: it is announced and built (a partnership waits for you to pick its site).
  // Big events booked or over: the worker plans their fans' trips.
  contracts.onEvents = () => sim.postMessage({ type: 'events', events: contracts.eventsForSim() });
  contracts.onDevTaken = (c) => {
    if (c.family !== 'connect' && c.family !== 'civic') return;
    const s = c.site;
    offerSite(c).then(({ lon, lat, moved }) => developments.add({ name: s.name, lon, lat, use: s.use, homes: s.homes, jobs: s.jobs, seats: s.seats,
      source: c.title, contract: c.id, seed: offerSeed(c), lot: moved ? null : s.lot }))
      .then((d) => {
        contracts.devStarted(c, d);
        if (offerShown === c.id) hideOffer(); // the real one is on the map now
        contracts.note(`${s.firm ?? 'The city and the school board'} announced ${d.name}: work starts in ${d.announceDays} days.`, c.issuer, 0, { dev: d.id });
      });
  };
  window.citydev.contracts = contracts;
  // A developer's project before it is built (an offer, or taken and not yet started): its building shown on the
  // map as the developer will build it (the same seed as onDevTaken).
  const offerSeed = (c) => `${c.key}:${c.id}`;
  let offerShown = null; // the contract whose building is shown
  // Where it stands: the site picked, or as near it as is clear of the buildings there by now.
  const offerBrief = (c) => ({ lon: c.site.lon, lat: c.site.lat, use: c.site.use, homes: c.site.homes, jobs: c.site.jobs, seats: c.site.seats, seed: offerSeed(c) });
  const offerSite = (c) => developments.clearSite(offerBrief(c));
  // The lots of every project on offer, or taken and not yet announced (infill keeps off them).
  const offerLots = () => Promise.all([...contracts.board, ...contracts.held].filter((c) => (c.family === 'connect' || c.family === 'civic') && c.site && !c.dev)
    .map(async (c) => lotRing(await offerDev(c))));
  const offerDev = async (c) => {
    const s = c.site;
    const { lon, lat } = await offerSite(c);
    const p = await developments.plan({ ...offerBrief(c), lon, lat });
    return { id: 'preview', name: s.name, lon, lat, frame: p.frame, massing: p.massing, state: 'open', openDays: 0, occupancy: 0 };
  };
  const showOffer = async (c) => {
    offerShown = c.id;
    const d = await offerDev(c);
    if (offerShown === c.id) setOfferPreview(map, d);
  };
  const hideOffer = () => {
    if (offerShown === null) return;
    offerShown = null;
    setOfferPreview(map, null);
  };
  // Contract news as toasts (stage 6); a click opens the contract, or the board.
  const toasts = new Toasts(document.getElementById('toasts'));
  let saveFailed = false;
  store.onFail = () => { if (!saveFailed) toasts.show({ text: 'The game could not be saved: this browser is out of space.', tone: 'warn' }); saveFailed = true; };
  contracts.onNews = (e) => {
    const extra = e.issuer && e.delta ? `${ISSUERS[e.issuer].short} ${e.delta > 0 ? '+' : '−'}${Math.abs(Math.round(e.delta * 10) / 10)}` : '';
    if (e.speaker) { // a character's message (an arc): who said it; a click opens the story
      toasts.show({ text: `“${e.text}”`, tone: 'info', extra: e.speaker, onClick: () => { if (!panel.hidden) clear(); arcsSub = 'stories'; if (tab !== 'arcs') setTab('arcs'); else drawArcs(); } });
      drawArcs();
      return;
    }
    const onClick = e.before ? () => startBeforeAfter(e.before)
      : e.dev ? () => { selectDev(e.dev); goToDev(developments.get(e.dev)); }
      : e.id ? () => { setTab('contracts'); openContractDetail(e.id); }
      : e.board ? () => { if (!panel.hidden) clear(); contractsSub = 'board'; if (tab !== 'contracts') setTab('contracts'); else drawContracts(); } : null;
    toasts.show({ text: e.text, tone: e.tone, extra, onClick });
  };
  // The first Monday, measured in advance (pipeline/seed_monday.mjs): offers from the start.
  loadJSON('data/toronto/monday.json').then((j) => {
    contracts.setBaseline(j);
    statsBase = j.stats ?? null; // Day 1 (the city as inherited), for the Statistics tab
    // A new game opens on the guide.
    if (contracts.tutorial.active && contracts.tutorial.step === 0 && !contracts.held.length && !tab) setTab('contracts');
  }).catch((err) => console.warn('No Monday baseline', err));
  const contractsList = document.getElementById('contracts-list');
  const contractsTabs = document.getElementById('contracts-tabs');
  const contractsBadge = document.getElementById('contracts-badge');
  let contractsSub = 'board';
  let contractsSeen = false; // the board was looked at since its offers last changed
  let boardKey = contracts.board.map((c) => c.id).join();
  // Contracts → Standing's news list: a click opens its contract. The guide card's buttons.
  contractsList.addEventListener('click', (e) => {
    const li = e.target.closest('[data-news]');
    if (li) openContractDetail(+li.dataset.news);
    const g = e.target.closest('[data-guide]');
    if (g?.dataset.guide === 'skip' && confirm('Skip the guided contracts? The full board opens now.')) contracts.skipTutorial();
  });

  // ---------------- projections (SPEC §7.13, stage 6): while a route is drawn, contracts show where it would land.
  // Coverage is worked out here, exactly; commute contracts near the route by the worker on a draft network.
  let projectionKey = '';
  let projectionTimer = 0;
  let projectReq = 0;
  let projecting = false;
  function runProjection() {
    const d = editor.draft;
    if (!d?.dirs?.length || needsRouting(d)) return;
    const routes = [...network.routes.filter((r) => r.id !== d.id), d];
    contracts.projectCoverage(routes);
    const pairs = contracts.commuteInputs(d);
    if (pairs.length && sim) {
      const ready = routes.filter((r) => !needsRouting(r));
      const short = shortage(ready, finance.fleet);
      sim.postMessage({ type: 'project', req: ++projectReq, lines: ready.map((r) => lineDef(r, short?.[r.vehicle])), pairs });
    }
    drawContracts();
  }
  setInterval(() => {
    if (!editor.active) {
      if (projecting) {
        projecting = false;
        projectionKey = '';
        contracts.endProjection(projectionSaved);
        drawContracts();
      }
      return;
    }
    if (!projecting) { projecting = true; projectionSaved = false; }
    const d = editor.draft;
    const key = JSON.stringify([d.dirs?.map((x) => x.stops.length + ':' + x.lengthM), d.headways, d.vehicle, d.padding, finance.fleet]);
    if (key === projectionKey) return;
    projectionKey = key;
    clearTimeout(projectionTimer);
    projectionTimer = setTimeout(runProjection, 500);
  }, 300);

  // ---------------- the guide (stage 6): its card's steps watch the game; the control to press pulses
  let guideAreas = false; // the guided contract's areas shown while drawing
  const guided = () => [...contracts.held, ...contracts.board].find((c) => c.guided);
  const guideProbes = () => {
    const c = guided();
    if (c && c.status !== 'offered') {
      if (selected === c.line && !c.sawLine) { c.sawLine = true; contracts.save(); }
      if (tab === 'finance' && !c.sawFinance) { c.sawFinance = true; contracts.save(); }
    }
    const short = editor.active && !document.querySelector('#palette [data-fleet]')?.hidden;
    return { editorOpen: editor.active, drafted: !!editor.draft?.dirs?.length, short, tab, detail: panel.hidden ? null : openContract,
      lineSeen: !!c?.sawLine, financeSeen: !!c?.sawFinance };
  };
  let pulsed = null;
  // The tab's list with the guide card on top (both only redrawn when changed), and the pulse.
  function drawGuide() {
    const guide = renderGuide(contracts, guideProbes());
    if (tab === 'contracts') renderContracts(contractsList, contracts, contractsSub, contractsSub === 'board' || contractsSub === 'held' ? guide.html : '');
    setPulse(guide.pulse);
  }
  function setPulse(sel) {
    const el = sel ? document.querySelector(sel) : null;
    if (el === pulsed) return;
    pulsed?.classList.remove('pulse');
    pulsed = el;
    el?.classList.add('pulse');
  }
  setInterval(() => {
    if (!contracts.tutorial.active) { setPulse(null); return; }
    const c = guided();
    // While drawing for a guided contract, its areas stay on the map.
    if (editor.active && c && c.status !== 'offered' && !guideAreas && c.family !== 'relief') {
      const nb = contracts.nb;
      showContractAreas(map, c.family === 'commute' ? [[nb[c.from].zones, 'from'], [nb[c.to].zones, 'to']] : [[nb[c.area].zones, 'area']],
        c.family === 'commute' ? [[nb[c.from].x, nb[c.from].y], [nb[c.to].x, nb[c.to].y]] : null);
      guideAreas = true;
    } else if (!editor.active && guideAreas) { guideAreas = false; if (openContract === null) showContractAreas(map); }
    drawGuide();
  }, 400);
  // The last contract opened keeps its areas on the map while you build for it (feedback after M6), until it is
  // closed, Esc is pressed outside a tool, or another contract is opened.
  let pinned = null;
  let pinShown = false;
  setInterval(() => {
    if (building() && pinned && !pinShown && !guideAreas) { showContractAreas(map, pinned.areas, pinned.link, pinned.hubs); pinShown = true; }
    else if (!building()) pinShown = false;
  }, 300);
  const findContract = (id) => [...contracts.board, ...contracts.held, ...contracts.done].find((c) => c.id === id);
  function drawContracts() {
    const key = contracts.board.map((c) => c.id).join();
    if (key !== boardKey) { boardKey = key; contractsSeen = tab === 'contracts'; }
    contractsBadge.hidden = contractsSeen || !contracts.board.length;
    contractsBadge.textContent = contracts.board.length;
    document.getElementById('contracts-slots').textContent = `${contracts.held.filter((c) => !c.mandate && !c.guided).length} of ${contracts.slots} held`;
    const label = { board: `Board · ${contracts.board.length}`, held: `Yours · ${contracts.held.length}`, done: 'Finished', standing: 'Standing' };
    drawStanding();
    contractsTabs.querySelectorAll('[data-sub]').forEach((b) => {
      b.textContent = label[b.dataset.sub];
      b.setAttribute('aria-pressed', String(b.dataset.sub === contractsSub));
    });
    drawGuide();
    drawArcs();
    if (openContract !== null && !panel.hidden) openContractDetail(openContract, false);
  }
  // ---------------- the Arcs tab (S): the stories, and the characters' inbox
  function drawArcs() {
    const A = contracts?.arcs;
    if (!A) return;
    if (tab === 'arcs' && arcsSub === 'inbox') { arcsFresh = Math.max(arcsFresh, A.unread); A.markRead(); } else arcsFresh = 0;
    arcsBadge.hidden = !A.unread;
    arcsBadge.textContent = A.unread;
    const running = A.active.length;
    document.getElementById('arcs-meta').textContent = running ? `${running} running` : '';
    arcsTabs.querySelectorAll('[data-sub]').forEach((b) => {
      b.textContent = b.dataset.sub === 'inbox' ? `Inbox${A.unread ? ` · ${A.unread} new` : ''}` : 'Stories';
      b.setAttribute('aria-pressed', String(b.dataset.sub === arcsSub));
    });
    if (tab !== 'arcs') return;
    const html = (() => { const d = document.createElement('div'); renderArcs(d, A, arcsSub, arcsFresh); return d.innerHTML; })();
    if (arcsList.drawnHtml !== html) { arcsList.innerHTML = html; arcsList.drawnHtml = html; }
  }
  arcsTabs.onclick = (e) => {
    const b = e.target.closest('[data-sub]');
    if (!b) return;
    arcsSub = b.dataset.sub;
    drawArcs();
  };
  // A story's contract opens over the tab (Back returns here); "Show on the map" outlines its home area; a message
  // opens its story.
  arcsList.onclick = (e) => {
    const a = e.target.closest('[data-contract]');
    if (a) { e.preventDefault(); openContractDetail(+a.dataset.contract); return; }
    const dv = e.target.closest('[data-dev]');
    if (dv) { e.preventDefault(); selectDev(dv.dataset.dev); goToDev(developments.get(dv.dataset.dev)); return; }
    const bf = e.target.closest('[data-before]');
    if (bf) { startBeforeAfter(bf.dataset.before); return; }
    const m = e.target.closest('[data-map]');
    if (m) { showArcArea(m.dataset.map); return; }
    const msg = e.target.closest('.arc-inbox [data-arc]');
    if (msg) { arcsSub = 'stories'; drawArcs(); arcsList.querySelector(`.arc-card[data-arc="${msg.dataset.arc}"]`)?.scrollIntoView({ block: 'nearest' }); }
  };
  // ---------------- before / after (stage 9): a district's neighbourhood the day its arc began, left of a line
  // you drag across the map, and today to its right. Developments begun since that day are left out on the
  // before side (and the old buildings on their lots come back); each one switches as the line passes it.
  const ba = { on: null, x: 0, sig: '', el: null, was3D: false };
  const baUpdate = () => {
    if (!ba.on) return;
    if (building()) { endBeforeAfter(); return; }
    const ids = developments.list.filter((d) => (d.day ?? 0) >= ba.on.since && map.project([d.lon, d.lat]).x < ba.x).map((d) => d.id);
    const back = new Set(demolitions.list.filter((x) => (x.day ?? 0) >= ba.on.since && map.project([x.lon, x.lat]).x < ba.x));
    const sig = [...ids, ...[...back].map((x) => x.id)].join(',');
    if (sig === ba.sig) return;
    ba.sig = sig;
    setHiddenDevs(ids);
    drawDemolitions(back);
    drawDevelopments(map, developments.list);
  };
  const endBeforeAfter = () => {
    if (!ba.on) return;
    map.off('move', baUpdate);
    ba.el.remove();
    ba.on = null;
    ba.sig = '';
    setHiddenDevs([]);
    drawDemolitions();
    drawDevelopments(map, developments.list);
    const pal = document.getElementById('palette');
    if (pal.querySelector('[data-ba-done]')) { pal.innerHTML = ''; pal.hidden = true; }
    if (!ba.was3D && is3D) setView(false);
  };
  const startBeforeAfter = (arc) => {
    const d = contracts.arcs.districts.find((x) => x.arc === arc);
    if (!d || building()) return;
    endBeforeAfter();
    if (!panel.hidden) clear();
    if (tab) toggleTab(tab); // the whole map, so the line can cross it
    ba.was3D = is3D;
    if (!is3D) setView(true);
    const box = map.getContainer();
    ba.x = box.clientWidth / 2;
    ba.el = document.createElement('div');
    ba.el.className = 'ba-divider';
    ba.el.innerHTML = `<span class="ba-tag before">Before · ${formatClock(d.since * 1440).replace(/ ·.*$/, '')}</span>
      <span class="ba-tag after">Today</span><i class="ba-handle"></i>`;
    box.appendChild(ba.el);
    const place = () => { ba.el.style.left = `${ba.x}px`; };
    place();
    ba.el.onpointerdown = (e) => {
      e.preventDefault();
      ba.el.setPointerCapture(e.pointerId);
      ba.el.onpointermove = (m) => {
        const r = box.getBoundingClientRect();
        ba.x = Math.max(0, Math.min(r.width, m.clientX - r.left));
        place();
        baUpdate();
      };
    };
    ba.el.onpointerup = () => { ba.el.onpointermove = null; };
    ba.on = d;
    const pal = document.getElementById('palette');
    pal.innerHTML = `<div class="ba-bar"><div><b>${esc(d.landmark)}: before and after</b>
      <div class="soft">Drag the line across the map. Left of it, the neighbourhood when the story began; right of it, today.</div></div>
      <button class="primary" data-ba-done>Done</button></div>`;
    pal.hidden = false;
    pal.querySelector('[data-ba-done]').onclick = endBeforeAfter;
    map.on('move', baUpdate);
    map.flyTo({ center: [d.lon, d.lat], zoom: 15.2, pitch: 55, bearing: 0, duration: 1500 });
    baUpdate();
  };
  window.citydev.beforeAfter = startBeforeAfter;
  function showArcArea(id) {
    const A = contracts.arcs;
    const zs = A.zonesOf(A.home(id));
    showContractAreas(map, [[zs, 'area']], null);
    const b = new maplibregl.LngLatBounds();
    for (const z of zs) b.extend([zones.lon[z], zones.lat[z]]);
    if (!b.isEmpty()) map.fitBounds(b, { padding: { top: 110, bottom: 80, left: fitLeft(), right: 80 }, maxZoom: 14.5, duration: 900 });
  }
  contractsTabs.onclick = (e) => {
    const b = e.target.closest('[data-sub]');
    if (b) { contractsSub = b.dataset.sub; drawContracts(); }
  };
  // A contract's details, with its areas (or line) on the map.
  function openContractDetail(id, fly = true) {
    const c = findContract(id);
    if (!c || building()) return;
    if (openContract !== id || fly) clear();
    openContract = id;
    showContract(panel, contracts, c, {
      rail: railInfo(c),
      onAttach: (pid) => {
        if (contracts.attach(id, pid, grantBasis) && c.arc) { // an arc's characters react to the line's grade
          const km = evalOf(plans.get(pid))?.km;
          const all = km ? km.surface + km.elevated + km.tunnel : 0;
          if (all) contracts.arcs.lineGrade(c, km.tunnel / all);
        }
        openContractDetail(id, false);
      },
      onDetach: (pid) => { contracts.detach(id, pid, grantBasis); openContractDetail(id, false); },
      onTake: () => { if (contracts.take(id)) { contractsSub = 'held'; drawContracts(); openContractDetail(id, false); } },
      onAbandon: () => { contracts.abandon(id); contractsSub = 'done'; drawContracts(); openContractDetail(id, false); },
      onNegotiate: (lever) => { contracts.negotiate(id, lever); openContractDetail(id, false); },
      onClose: () => { pinned = null; clear(); },
      onPlace: (lon, lat) => map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 15), duration: 800 }),
      onArc: c.arc ? () => { clear(); arcsSub = 'stories'; setTab('arcs'); showArcArea(c.arc); } : null,
      // Its development: open it, or (a partnership held without one) pick the site.
      dev: c.dev && developments.get(c.dev) ? { label: 'Show the development', onClick: () => { selectDev(c.dev); goToDev(developments.get(c.dev)); } }
        : c.family === 'partner' && c.status === 'active' ? { label: 'Pick the site', primary: true, onClick: () => startDevPick(c) }
        : c.site ? { label: 'See the building', onClick: async () => goToDev(await offerDev(c)) } : null,
    });
    if (c.site && !(c.dev && developments.get(c.dev))) showOffer(c);
    if (!fly) return;
    const nb = contracts.nb;
    const b = new maplibregl.LngLatBounds();
    if (c.family === 'link') { // its places: the zones they are in, and the map fitted to them
      const areas = [[[...new Set(c.places.map((p) => developments.zoneOf(p.lon, p.lat)).filter((z) => z >= 0))], 'area']];
      showContractAreas(map, areas, null, []);
      pinned = { areas, link: null, hubs: [] };
      for (const p of c.places) b.extend([p.lon, p.lat]);
    } else if (c.family === 'traffic' || c.family === 'transitway') { // its stretch, from end to end, and the zones along it
      const line = c.run ? runLine(c.run) : waysLine(c.ways);
      const areas = [[[...new Set(line.filter((_, i) => i % 4 === 0).map(([lon, lat]) => developments.zoneOf(lon, lat)).filter((z) => z >= 0))], 'area']];
      const link = line.length >= 2 ? line : null; // (drawn along the road)
      showContractAreas(map, areas, link, []);
      pinned = { areas, link, hubs: [] };
      for (const p of line.length ? line : [c.at]) b.extend(p);
    } else if (c.family === 'relief') {
      if (linesById[c.line]) { highlightLine(map, c.line); linesById[c.line].paths.forEach((p) => p.forEach((x) => b.extend(x))); }
      else if (network.get(c.line)) { setBusRoutes(map, network.routes, { selected: c.line }); network.get(c.line).dirs.forEach((d) => d.path.forEach((x) => b.extend(x))); }
    } else {
      const zonesOf = (set) => set.flatMap((n) => nb[n].zones);
      const areas = c.family === 'commute' ? [[zonesOf(c.fromSet ?? [c.from]), 'from'], [zonesOf(c.toSet ?? [c.to]), 'to']]
        : c.family === 'partner' || c.family === 'weekend' ? [[c.zones, 'area']] : c.family === 'connect' || c.family === 'civic' ? [[[c.site.zone], 'area']]
        : c.family === 'gateway' ? [[gatewayZones(c.gates), 'area']] : c.family === 'jobs' || c.family === 'event' ? [[c.family === 'jobs' ? c.core : c.zones, 'to']] : [[nb[c.area].zones, 'area']];
      const link = c.family === 'commute' ? [[nb[c.from].x, nb[c.from].y], [nb[c.to].x, nb[c.to].y]] : null;
      const near = c.family === 'gateway' ? gatewayHubs(c.gates) : [];
      showContractAreas(map, areas, link, near);
      pinned = { areas, link, hubs: near };
      for (const [zs] of areas) for (const z of zs) b.extend([zones.lon[z], zones.lat[z]]);
    }
    if (!b.isEmpty()) map.fitBounds(b, { padding: { top: 110, bottom: 80, left: fitLeft(), right: 80 }, maxZoom: 14, duration: 900 });
  }
  // Standing badges in the top bar (SPEC §7.2): every issuer; a click opens Contracts → Standing.
  const standingEl = document.getElementById('standing');
  const SHORT = Object.fromEntries(Object.entries(ISSUERS).map(([k, I]) => [k, I.short]));
  function drawStanding() {
    const html = Object.keys(SHORT).map((k) => {
      const v = Math.round(contracts.standing[k]);
      const cls = v >= 70 ? 'good' : v < 25 ? 'bad' : v < 40 ? 'low' : '';
      return `<span class="st-badge ${cls}" title="${SHORT[k]} standing ${v} of 100">${SHORT[k]} <b>${v}</b></span>`;
    }).join('');
    if (standingEl.drawnHtml !== html) { standingEl.innerHTML = html; standingEl.drawnHtml = html; }
    standingEl.hidden = false;
  }
  standingEl.onclick = () => {
    contractsSub = 'standing';
    if (!panel.hidden) clear();
    if (tab !== 'contracts') setTab('contracts'); else drawContracts();
  };
  contractsList.onclick = (e) => {
    const card = e.target.closest('[data-contract]');
    if (card) openContractDetail(+card.dataset.contract);
  };
  drawContracts();

  // ---------------- overlays: zone density (one at a time, D cycles) and traffic (T). Each one that is on adds
  // its part to the legend, above the map key.
  const densityRows = document.getElementById('density-options');
  densityRows.innerHTML = DENSITY_MODES.filter(Boolean).map((m) => `<button class="overlay-row" data-density="${m}"
    aria-pressed="false"><i class="ov-swatch" style="background:${gradient(densityInfo(m).colours)}"></i><span>${densityInfo(m).label}</span>${m === 'growth' ? '<kbd>G</kbd>' : ''}</button>`).join('');
  let density = null;
  const setDensityMode = (mode) => {
    density = mode;
    setDensity(map, mode);
    setDevGrowth(map, mode === 'growth');
    if (!mode) clear();
    densityRows.querySelectorAll('[data-density]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.density === mode)));
    document.getElementById('density-legend').hidden = !mode;
    if (!mode) return;
    const d = densityInfo(mode);
    document.getElementById('density-title').textContent = d.title;
    document.getElementById('density-scale').style.background = gradient(d.colours);
    document.getElementById('density-min').textContent = d.ends[0];
    document.getElementById('density-max').textContent = d.ends[1];
    if (mode === 'value' || mode === 'valueChange') setLandValue(map, landValue);
    if (mode === 'stranded') setStranded(map, contracts.stranded);
    drawParkingPrice();
  };
  densityRows.onclick = (e) => {
    const b = e.target.closest('[data-density]');
    if (b) setDensityMode(density === b.dataset.density ? null : b.dataset.density);
  };
  const cycleDensity = () => setDensityMode(DENSITY_MODES[(DENSITY_MODES.indexOf(density) + 1) % DENSITY_MODES.length]);

  const btnTraffic = document.getElementById('overlay-traffic');
  const trafficLegend = document.getElementById('traffic-legend');
  document.getElementById('traffic-scale').style.background = gradient(TRAFFIC_BANDS.map(([, c]) => c));
  document.getElementById('traffic-swatch').style.background = gradient(TRAFFIC_BANDS.map(([, c]) => c));
  let traffic = null;
  let trafficOn = false;
  const toggleTraffic = () => {
    if (!traffic) return;
    trafficOn = !trafficOn;
    btnTraffic.setAttribute('aria-pressed', String(trafficOn));
    trafficLegend.hidden = !trafficOn;
    traffic.show(trafficOn);
  };
  btnTraffic.onclick = toggleTraffic;

  // Cars on the streets, up close (map/cars.js).
  const btnCars = document.getElementById('overlay-cars');
  let carsOn = true;
  btnCars.onclick = () => {
    carsOn = !carsOn;
    btnCars.setAttribute('aria-pressed', String(carsOn));
    movers?.cars.show(carsOn);
    movers?.draw();
  };

  // People on and off at stops, as vehicles call (zoomed in; N).
  const btnCalls = document.getElementById('overlay-calls');
  const callLabels = new CallLabels(map);
  let callsOn = true;
  const toggleCalls = () => {
    callsOn = !callsOn;
    btnCalls.setAttribute('aria-pressed', String(callsOn));
    if (!callsOn) callLabels.clear();
    sendView();
  };
  btnCalls.onclick = toggleCalls;

  // Bike share stations, by how busy they are; a click on one opens the tool on it.
  const btnDocks = document.getElementById('overlay-docks');
  btnDocks.onclick = () => {
    bikeTool.shown = !bikeTool.shown;
    btnDocks.setAttribute('aria-pressed', String(bikeTool.shown));
    document.getElementById('docks-legend').hidden = !bikeTool.shown;
    bikeShare.ready.then(() => { bikeTool.draw(); askShare(); });
  };
  const dockLegend = () => {
    const colours = DOCK_BANDS.map(([, c]) => themed(c));
    btnDocks.querySelector('.ov-swatch').style.background = gradient([...colours, DOCK_FULL]);
    document.getElementById('docks-scale').style.background = gradient(colours);
  };
  dockLegend();
  new MutationObserver(dockLegend).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  document.getElementById('docks-full').style.background = DOCK_FULL;

  // Lines are thin: hit-test a small box around the pointer.
  const hit = (point) => {
    const box = [[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]];
    const vehicle = movers && map.getZoom() >= 11 ? movers.vehicleAt(point) : 0; // (drawn over everything)
    if (vehicle) return { vehicle };
    const st = map.queryRenderedFeatures(box, { layers: STATION_LAYERS });
    if (st.length) return { station: st[0].properties.id };
    const ns = map.queryRenderedFeatures(box, { layers: [WORKS_STATIONS] });
    if (ns.length) return { newStation: ns[0].properties.id, line: ns[0].properties.line };
    const dev = map.queryRenderedFeatures(box, { layers: DEV_LAYERS });
    if (dev.length) return { dev: dev[0].properties.dev };
    const ln = map.queryRenderedFeatures(box, { layers: [...LINE_LAYERS].reverse() });
    if (ln.length) return { line: ln[0].properties.line };
    const stop = map.queryRenderedFeatures(box, { layers: [BUS_STOP_LAYER] });
    if (stop.length) return { busStop: stop[0].properties.id };
    const plan = map.queryRenderedFeatures(box, { layers: [PLAN_STATIONS, PLAN_LAYER] });
    if (plan.length) return { plan: plan[0].properties.plan };
    const street = map.queryRenderedFeatures(box, { layers: [STREET_LAYER, 'player-streets-plans'] });
    if (street.length) return { plan: street[0].properties.id };
    const dock = bikeTool.shown && map.queryRenderedFeatures(box, { layers: [DOCK_LAYER] });
    if (dock.length) return { dock: dock[0].properties.id };
    const bus = map.queryRenderedFeatures(box, { layers: BUS_LAYERS });
    if (bus.length) return { bus: bus[0].properties.line };
    const area = map.queryRenderedFeatures(box, { layers: [AREA_LAYER] });
    if (area.length) return { area: area[0].properties.id };
    if (!density && map.getZoom() >= 14) {
      const b = map.queryRenderedFeatures(point, { layers: [is3D ? 'buildings-3d' : 'building'] });
      if (b.length && b[0].id != null && !b[0].properties.far) return { bld: b[0] };
    }
    return null;
  };
  map.on('click', (e) => {
    if (devPick) return pickClick(e);
    if (editor.active) return editor.click(e);
    if (railEditor.active) return railEditor.click(e);
    if (changeEditor.active) return changeEditor.click(e);
    if (streetEditor.active) return streetEditor.click(e);
    if (bikeTool.active) return bikeTool.click(e);
    if (areaTool.active) return areaTool.click(e);
    if (parkTool.active) return parkTool.click(e);
    if (demolishTool.active) return demolishTool.click(e);
    const h = hit(e.point);
    if (!h) {
      const zone = density ? zoneAt(map, e.point) : null;
      return zone === null ? clear() : selectZoneAt(zone);
    }
    if (h.station) selectStation(h.station);
    else if (h.vehicle) selectVehicle(h.vehicle);
    else if (h.newStation) selectNewStation(h.newStation, h.line);
    else if (h.dev) selectDev(h.dev);
    else if (h.busStop) selectStop(h.busStop);
    else if (h.dock) openBikeShare(h.dock);
    else if (h.area) selectArea(h.area);
    else if (h.bus) selectBus(h.bus);
    else if (h.plan) selectPlan(h.plan);
    else if (h.bld) selectBuilding(h.bld);
    else selectLine(h.line);
  });
  map.on('mousemove', (e) => {
    if (devPick) {
      if (drag) return dragTo(e);
      if (!devPick.custom) return e.originalEvent.buttons || map.isMoving() ? undefined : hoverSite(e);
      if (devPick.draw) { drawLine([drawAt(e)]); return undefined; }
      const onHandle = devPick.custom && map.queryRenderedFeatures(e.point, { layers: ['dz-handle'] }).length;
      map.getCanvas().style.cursor = onHandle ? 'grab' : '';
      return;
    }
    if (editor.active) return editor.hover(e);
    if (railEditor.active) return railEditor.hover(e);
    if (changeEditor.active) return changeEditor.hover(e);
    if (streetEditor.active) return streetEditor.hover(e);
    if (bikeTool.active) return bikeTool.hover(e);
    if (areaTool.active) return areaTool.hover(e);
    if (parkTool.active) return parkTool.hover(e);
    if (demolishTool.active) return demolishTool.hover(e);
    if (e.originalEvent.buttons || map.isMoving()) return; // (dragging: looking up what is under it each time costs frames)
    map.getCanvas().style.cursor = hit(e.point) || (density && zoneAt(map, e.point) !== null) ? 'pointer' : '';
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, select, textarea')) return;
    if (devPick?.draw) {
      if (e.key === 'Escape') endDraw(false); else if (e.key === 'Enter' && devPick.draw.length > 2) endDraw(true);
      return;
    }
    if (building()) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); (editor.active ? editor : railEditor.active ? railEditor : streetEditor.active ? streetEditor : bikeTool.active ? bikeTool : areaTool.active ? areaTool : parkTool.active ? parkTool : demolishTool.active ? demolishTool : changeEditor).undo(); }
      return;
    }
    if (e.key === 'Escape' && ba.on) { endBeforeAfter(); return; }
    if (e.key === 'Escape') { pinned = null; clear(); }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'b' || e.key === 'B') newRoute();
    if (e.key === 'v' || e.key === 'V') setView(!is3D);
    if (e.key === 'l' || e.key === 'L') toggleTab('lines');
    if (e.key === 'p' || e.key === 'P') toggleTab('stations');
    if (e.key === 'c' || e.key === 'C') toggleTab('contracts');
    if (e.key === 's' || e.key === 'S') toggleTab('arcs');
    if (e.key === 'o' || e.key === 'O') toggleTab('overlays');
    if (e.key === 'f' || e.key === 'F') toggleTab('finance');
    if (e.key === 'a' || e.key === 'A') toggleTab('agency');
    if (e.key === 'i' || e.key === 'I') toggleTab('stats');
    if (e.key === 'n' || e.key === 'N') toggleCalls();
    if (e.key === 'd' || e.key === 'D') cycleDensity();
    if (e.key === 't' || e.key === 'T') toggleTraffic();
    if (e.key === 'g' || e.key === 'G') setDensityMode(density === 'growth' ? null : 'growth');
  });

  // ---------------- 2D / 3D
  let is3D = false;
  function setView(three) {
    is3D = three;
    viewBtn.textContent = three ? '2D' : '3D';
    viewBtn.title = three ? 'Flat view (V). Right-drag to tilt and turn' : '3D view with buildings (V)';
    map.setLayoutProperty('buildings-3d', 'visibility', three ? 'visible' : 'none');
    map.setLayoutProperty('building', 'visibility', three ? 'none' : 'visible');
    setDevView(map, three);
    setDecks3D(map, three);
    if (movers) { movers.three = three; movers.findHeights(); }
    if (three) {
      // A sky past the horizon once the camera tilts low, hazing the far ground into it.
      map.setSky({ 'sky-color': '#cfe0ea', 'horizon-color': '#f4efe6', 'fog-color': '#f4efe6', 'sky-horizon-blend': 0.6,
        'horizon-fog-blend': 0.4, 'fog-ground-blend': 0.6, 'atmosphere-blend': 0 });
      map.dragRotate.enable();
      map.touchZoomRotate.enableRotation();
      map.easeTo({ pitch: 55, bearing: GRID_BEARING, zoom: Math.max(map.getZoom(), 14.2), duration: 1100 });
    } else {
      map.dragRotate.disable();
      map.touchZoomRotate.disableRotation();
      map.easeTo({ pitch: 0, bearing: 0, duration: 800 });
    }
  }
  viewBtn.textContent = '3D';
  viewBtn.title = '3D view with buildings (V)';
  viewBtn.onclick = () => setView(!is3D);

  // ---------------- simulation: the worker runs the clock and the people; this draws them
  const clock = document.getElementById('clock');
  const speedInput = document.getElementById('speed');
  const speedLabel = document.getElementById('speed-label');
  const btnPause = document.getElementById('btn-pause');
  status.textContent = 'Settling 2.8 million people into their homes…';
  sim = new Worker(new URL('./sim/worker.js', import.meta.url), { type: 'module' });
  // A second worker for the heaviest of its road jobs, joined to it by a port (without it, the simulation does them).
  const skimmer = new Worker(new URL('./sim/skimworker.js', import.meta.url), { type: 'module' });
  const wire = new MessageChannel();
  skimmer.onerror = (e) => { console.warn('Road times run with the simulation', e.message); sim.postMessage({ type: 'skimmer', port: null }); };
  skimmer.postMessage(wire.port1, [wire.port1]);
  sim.postMessage({ type: 'skimmer', port: wire.port2 }, [wire.port2]);
  // The game clock, saved in this browser: the game opens at the minute it was left (everyone at home), or at
  // 05:00 on day one in a new game. Saved with the day so far (never ahead of it, or the trips between are lost) and
  // at midnight, with the night's saves; a hard reset clears it.
  const CLOCK_KEY = 'citydev.clock.v1';
  let clockMinute = null;
  const savedMinute = Number(store.getItem(CLOCK_KEY)) || null;
  sim.postMessage({ type: 'clock', minute: savedMinute });
  sendStreets(); // (the worker waits for your streets before it builds the street graph)
  watchTraffic(true); // (the stretches traffic relief is measured on)
  contracts.arcs.catchUp(); // (a step's contract that ended without the arc hearing; here, as it may bring new offers to draw and send)
  // Opened partway through a day, its trips count only from now: contracts don't judge it.
  if (savedMinute && savedMinute % DAY_MIN > START_MINUTE) contracts.cutShort = Math.floor(savedMinute / DAY_MIN);
  let clockSaved = -1;
  saveClock = (minute) => { if (minute > clockSaved) { clockSaved = minute; store.setItem(CLOCK_KEY, String(Math.floor(minute))); } };
  // The day so far (the worker's trips and ledger: worker.js daySnapshot), saved with the clock in IndexedDB (a few MB,
  // apart from the save: store.js): reopened the same day, the worker takes it back and contracts judge the day whole
  // (player's report, 2026-12-17). Saving starts once it is back, so an empty day never overwrites it. The trips and
  // the hours counted are saved as they come, each piece once ('trips:' + first row, 'hour:' + hour).
  const dayDB = new Promise((res) => {
    try {
      const r = indexedDB.open('citydev', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
  const dayStore = (mode) => dayDB.then((db) => db?.transaction('kv', mode).objectStore('kv'));
  const nth = (n) => String(n).padStart(9, '0');
  let saveAll = false; // the last save failed: all of it next time
  saveDay = ({ trips, hours, ...m }) => dayStore('readwrite').then((s) => s && new Promise((res, rej) => {
    if (!trips.start) s.delete(IDBKeyRange.bound('trips:', 'trips;'));
    if (trips.n) s.put(trips, `trips:${nth(trips.start)}`);
    s.delete(IDBKeyRange.bound('hour:', `hour:${nth(Math.floor(m.minute / 60) - 24)}`));
    for (const h of hours) s.put(h, `hour:${nth(h.hour)}`);
    s.put(m, 'day');
    s.transaction.oncomplete = res;
    s.transaction.onabort = () => rej(s.transaction.error);
  })).catch((e) => { saveAll = true; console.warn('Could not save the day', e); }).then(() => saveClock(m.minute));
  // What the city has learned (worker.js keep), beside it: a piece as each period ends, all sent back at once.
  saveKept = (m) => dayStore('readwrite').then((s) => s?.put(m.value, `keep:${m.key}`)).catch((e) => console.warn('Could not save what the city learned', e));
  const asked = (q) => new Promise((res, rej) => { q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  dayStore('readonly').then((s) => s && Promise.all(['getAllKeys', 'getAll'].map((f) => asked(s[f](IDBKeyRange.bound('keep:', 'keep;')))))).then((got) => { if (got?.[0].length) sim.postMessage({ type: 'kept', rows: got[0].map((k, i) => [k.slice(5), got[1][i]]) }); })
    .catch((e) => console.warn('Could not read what the city learned', e));
  dayStore('readonly').then((s) => (s ? Promise.all([s.get('day'), ...['trips', 'hour'].map((k) => s.getAll(IDBKeyRange.bound(`${k}:`, `${k};`)))].map(asked)) : [])).catch(() => []).then(([day, trips, hours]) => {
    if (hours?.length) sim.postMessage({ type: 'restoreHours', hours }); // (the last 24 hours, across midnight too)
    if (day?.minute && savedMinute && day.day === Math.floor(savedMinute / DAY_MIN)) {
      sim.postMessage({ type: 'restoreDay', day: { ...day, trips } });
      if (day.whole) contracts.cutShort = null; // (a day itself opened partway through stays cut short)
    }
    setInterval(() => { sim.postMessage({ type: 'daySnapshot', all: saveAll }); saveAll = false; }, 5000);
  });
  // People already in developments move back in before the first day is planned.
  // (and those being built have their sites cleared again: their old residents and jobs moved out)
  sim.postMessage({ type: 'develop', devs: [...developments.list, ...developments.gone].filter((d) => d.state === 'open' || d.state === 'building').map((d) => developments.target(d)) });
  sim.postMessage({ type: 'demolish', list: demolitions.forSim() }); // (and those you demolished move out again)
  developments.onStarted = (ds) => sim.postMessage({ type: 'develop', devs: ds.map((d) => developments.target(d)) });
  // The fare policy from the start. A change left waiting for midnight is in effect at once after a reload (the
  // worker takes one policy before it starts).
  if (finance.pendingFares) {
    contracts.fareChanged(finance.fares, finance.pendingFares); // fare rises cost standing (stage 5)
    finance.fares = finance.pendingFares; finance.pendingFares = null; finance.save(); faresPanel.refresh();
  }
  sim.postMessage({ type: 'fares', policy: finance.fares, now: true });
  sim.postMessage({ type: 'winterClearing', on: finance.winterClearing });
  bikeShare.ready.then(() => sim.postMessage({ type: 'bikeShare', list: bikeShare.forSim() }));
  sim.postMessage({ type: 'pricing', areas: pricing.forSim() });
  sendLots();
  sendSettings();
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
    setCraneMotion(!p);
  };
  speedInput.oninput = setSpeed;
  btnPause.onclick = () => setPaused(!paused);
  document.addEventListener('keydown', (e) => {
    if (e.key === ' ' && e.target === document.body) { e.preventDefault(); setPaused(!paused); }
  });
  // What the map shows, so walkers and cyclists in view can follow the streets.
  function sendView() {
    if (!sim) return;
    const b = map.getBounds();
    sim.postMessage({ type: 'view', w: b.getWest(), s: b.getSouth(), e: b.getEast(), n: b.getNorth(), zoom: map.getZoom(), calls: callsOn });
  }
  map.on('moveend', sendView);
  sim.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') {
      simInfo = m;
      putBackup('start'); // the save loaded and the game started: a copy worth keeping
      movers = new Movers(map, m, 'station-connectors-outline');
      setUpLegend(document.getElementById('map-legend'), m.k);
      movers.three = is3D;
      movers.askCars = () => sim.postMessage({ type: 'cars' });
      movers.cars.show(carsOn);
      window.citydev.movers = movers;
      traffic = new Traffic(map, m.trafficEdges, 'bus-routes-casing', m.playerFrom, m.playerGeom);
      window.citydev.traffic = traffic;
      setSpeed();
      applyNetwork(); // the saved routes start running, lines closed for works run in pieces
      syncWorks();
      sim.postMessage({ type: 'access', centres: contracts.centresForAccess() }); // land value, job centres
      sim.postMessage({ type: 'events', events: contracts.eventsForSim() });
      sendView();
    } else if (m.type === 'frame' && simInfo) {
      clock.textContent = formatClock(m.minute);
      today = Math.floor(m.minute / 1440);
      clockMinute = m.minute;
      movers.update(m);
      if (m.calls?.length) callLabels.show(m.calls);
      const n = (x) => Math.round(x).toLocaleString('en-CA');
      const ev = contracts?.nextEvent(today);
      status.textContent = `${ev ? `Event: ${ev} · ` : ''}${n(m.travelling)} people on the move · ${n(m.onTransit)} on transit · ${m.trains.running} trains running`;
    } else if (m.type === 'stats') {
      lastStats = m;
      liveMoney = m.money;
      if (tab === 'lines' && panel.hidden) lineTable.update(m.lines);
      if (tab === 'finance') drawFinance();
      askStations();
      if (selected && !building()) updateLineLive(panel, m.lines[selected]);
      if (selected && !building() && (lineSub === 'stations' || (expressTab.on && expressTab.id === selected && !lineRiders.has(selected))) && (linesById[selected] || ownRunning(selected))) sim.postMessage({ type: 'lineStops', line: selected });
      if (openStop && !building()) sim.postMessage({ type: 'stop', id: openStop });
      if (openVehicle && !building()) sim.postMessage({ type: 'vehicle', id: openVehicle });
    } else if (m.type === 'lineStops') {
      const first = !lineRiders.has(m.line) && m.rows.some((r) => r.on);
      if (m.rows.some((r) => r.on)) lineRiders.set(m.line, new Map(m.rows.map((r) => [r.id, r.on])));
      if (m.line === selected && !building()) {
        if (first && expressTab.on && expressTab.id === m.line) (linesById[m.line] ? selectLine : selectPlan)(m.line); // (its stops, by their riders)
        const x = serviceOf(m.line)?.express;
        const served = x && new Set(x.run.stops.map(([sid]) => canonOf(sid)));
        lineStops?.set(served ? m.rows.map((r) => (served.has(r.id) ? { ...r, chips: '<span class="exp" title="Expresses stop here">Exp</span>' } : r)) : m.rows);
      }
    } else if (m.type === 'stations') {
      drawStations(m);
    } else if (m.type === 'stop') {
      if (m.id === openStop && !building()) updateStopLive(panel, m);
    } else if (m.type === 'vehicle') {
      if (m.id === openVehicle && !building()) {
        if (vehicleShown !== m.id && !m.gone) {
          showVehicle(panel, m.id, vehicleLine(m.line), (id) => (linesById[id] ? selectLine(id) : plans.get(id) ? selectPlan(id) : selectBus(id)), clear);
          vehicleShown = m.id;
        }
        if (vehicleShown === m.id) updateVehicle(panel, m, clockMinute, selectVehicle);
        else clear(); // (gone before its panel opened)
      }
    } else if (m.type === 'building') {
      const o = buildingOpen;
      if (o?.req !== m.req || openBuilding !== o.id || building()) return;
      buildingOpen = null;
      Object.assign(o.v, { residents: m.residents, jobs: m.jobs, students: m.students, cats: m.cats });
      o.show();
    } else if (m.type === 'bikeParkUse') {
      const el = panel.querySelector(`[data-park-use="${m.id}"]`);
      if (el) el.textContent = `${m.used} now, ${m.peak} at most today${m.peak >= m.spaces ? ': it filled up' : ''}`;
    } else if (m.type === 'devPeople') {
      devPeopleSection(m);
    } else if (m.type === 'shareUse') {
      bikeShare.setUse(m.rows);
      bikeTool.draw();
      bikeTool.refresh();
    } else if (m.type === 'areaCount') {
      areaReplies.get(m.req)?.(m);
      areaReplies.delete(m.req);
    } else if (m.type === 'zoneParking') {
      if (zoneParkEl?.zone === m.zone) zoneParkEl.el.innerHTML = `${n0(m.work + m.other)} <small>${n0(m.work)} for work${m.whole ? '' : ', so far today'}</small>`;
    } else if (m.type === 'lotUse') {
      lotUse = new Map(m.rows.map(([id, ...r]) => [id, r]));
      const el = document.getElementById('lot-use');
      const u = el && lotUse.get(selected);
      if (u) el.innerHTML = lotUseText(u);
    } else if (m.type === 'shareCover') {
      coverReplies.get(m.req)?.(m);
      coverReplies.delete(m.req);
    } else if (m.type === 'place') {
      placeReplies.get(m.req)?.(m.name);
      placeReplies.delete(m.req);
    } else if (m.type === 'route') {
      editor.onRoute(m);
    } else if (m.type === 'laneShares') {
      for (const [id, share] of m.rows) { const q = network.get(id); if (q) q.laneShare = share; }
      network.save();
    } else if (m.type === 'refit') {
      onRefit(m.rows);
    } else if (m.type === 'ledger') {
      saveClock?.((m.day + 1) * DAY_MIN);
      contracts.onLedger(m);
      const booked = finance.book(m);
      statsLedger = { day: m.day, ...ledgerStats(m, statsModeOf, (id) => !linesById[id] && !!ownLine(id)), ...dayMoney(booked) };
      today = m.day + 1;
      projectDay();
      landDay();
      showMoney();
      faresPanel.refresh();
    } else if (m.type === 'project') {
      if (m.req === projectReq && editor.active) { contracts.applyProjection(m.out, m.theta); drawContracts(); }
    } else if (m.type === 'underLot' && underReplies.has(m.req)) {
      underReplies.get(m.req)(m);
      underReplies.delete(m.req);
    } else if (m.type === 'underLot') {
      if (devPick?.custom && m.req === devPick.underReq) {
        if (m.pending) { devPick.underKey = null; setTimeout(askUnder, 1000); } // (the city not loaded yet: ask again)
        else { devPick.under = m; devPick.update?.(designView()); }
      }
    } else if (m.type === 'developed') {
      // Sites cleared: the people who lost homes and jobs, kept on the development (the first time only: a reload
      // clears them again). Your choices (a contract or your own) cost Community standing for the homes.
      for (const [id, res, jobs, buildings] of m.cleared ?? []) {
        const d = developments.get(id);
        if (!d || d.displaced) continue;
        d.displaced = { res, jobs, buildings };
        developments.save();
        // (one already well under way or open when this came in, 2026-12-19: recorded, not charged or announced)
        if ((!res && !jobs) || d.state !== 'building' || d.built > 2) continue;
        const what = [res && `${res.toLocaleString()} residents`, jobs && `${jobs.toLocaleString()} jobs`].filter(Boolean).join(' and ');
        const cost = d.contract || d.partner || d.use === 'parking' ? Math.min(DISPLACE.max, Math.round((res / DISPLACE.perPoint) * 2) / 2) : 0;
        if (cost) contracts.adjust('community', -cost, `${d.name} displaced ${what}; they moved nearby.`, { dev: d.id });
        else if (!d.infill) contracts.note(`Clearing the site of ${d.name} moved ${what} nearby.`, null, 0, { dev: d.id });
      }
      // People moved into developments: zones' residents and jobs (real people) changed.
      for (const [z, r, j] of m.zones) {
        zones.residents[z] += r;
        zones.jobsTotal[z] += j;
      }
      landValue.refreshWorth();
      refreshZones(map, zones);
      drawParkingPrice();
    } else if (m.type === 'access') {
      landValue.setAccess(m, plannedStations());
      contracts.setReach(m.centres);
      if (density === 'value' || density === 'valueChange') setLandValue(map, landValue);
    } else if (m.type === 'day') {
      saveDay?.({ ...m, whole: contracts.cutShort !== m.day });
    } else if (m.type === 'keep') {
      saveKept?.(m);
    } else if (m.type === 'trips') {
      recordStats(m); // (before onTrips, which may end a day cut short)
      contracts.onTrips(m);
      if (density === 'stranded') setStranded(map, contracts.stranded);
    } else if (m.type === 'fares') {
      contracts.fareChanged(finance.fares, m.applied);
      finance.fares = m.applied;
      finance.pendingFares = null;
      finance.save();
      faresPanel.draft = structuredClone(m.applied);
      faresPanel.draw();
    } else if (m.type === 'lengths') {
      movers?.setLines(m.lines);
    } else if (m.type === 'network') {
      movers?.setNetwork(m);
    } else if (m.type === 'transitWays') {
      const names = new Map();
      const nameOf = (id) => { if (!names.has(id)) names.set(id, vehicleLine(id)?.name ?? id); return names.get(id); };
      setTransitWays(m.ways.map(([w, ids, rail]) => [w, ids.map(nameOf), rail]));
      setTracks(m.tracks.map(([k, ids]) => [k, ids.map(nameOf)]));
      recheckRemovals();
      for (const p of plans.plans) if (p.type === 'oneway' && !p.opened) planEvals.delete(p.id);
    } else if (m.type === 'cars') {
      movers?.cars.set(m);
    } else if (m.type === 'trafficEdges') {
      traffic?.reset(m.edges, m.playerFrom, m.playerGeom);
    } else if (m.type === 'signals') {
      movers?.setSignals(m.signals);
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
