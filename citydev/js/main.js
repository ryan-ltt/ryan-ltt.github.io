// CityDev: the Toronto map with the inherited rail network, the zones, and the people simulation (in a worker).

import { loadBasemapStyle } from './map/basemap.js';
import { addBoundary, addBuildings3D, addRail, highlightLine, LINE_LAYERS, STATION_LAYERS } from './map/layers.js';
import { addZones, DENSITY_MODES, densityInfo, selectZone, setDensity, setPresence, zoneAt } from './map/zones.js';
import { Movers } from './map/movers.js';
import { Traffic, TRAFFIC_BANDS } from './map/traffic.js';
import { formatClock, MAX_SPEED } from './sim/calendar.js';
import { chip, showLine, showStation, showStop, showZone, hidePanel, updateLineLive,
  updateStopLive } from './ui/panels.js';
import { addBusLayers, BUS_LAYERS, BUS_STOP_LAYER, setBusRoutes } from './map/busmap.js';
import { fleetNeeds, lineDef, needsRouting, Network, routeName, shortage, VEHICLES } from './game/network.js';
import { ECONOMY, Finance, money } from './game/finance.js';
import { renderFleet, renderOverview } from './ui/finance.js';
import { LineTable } from './ui/linetable.js';
import { FaresPanel } from './ui/fares.js';
import { busChip, RouteEditor, showBusRoute } from './ui/routetool.js';
import { setUpLegend } from './ui/legend.js';
import { CallLabels } from './map/calllabels.js';
import { Contracts } from './game/contracts.js';
import { renderContracts, showContract } from './ui/contracts.js';
import { renderGuide } from './ui/guide.js';
import { ISSUERS } from './game/contractdata.js';
import { Toasts } from './ui/toasts.js';
import { addContractLayers, showContractAreas } from './map/contractmap.js';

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
  addBoundary(map, boundary);
  addZones(map, zones);
  addBuildings3D(map);
  addRail(map, rail);
  addBusLayers(map, LINE_LAYERS[0]);
  addContractLayers(map);
  const network = new Network(); // the player's bus routes, autosaved
  const finance = new Finance(rail, (id) => network.get(id)); // cash and the bus fleet, autosaved

  const linesById = Object.fromEntries(rail.lines.map((l) => [l.id, l]));
  const stationsById = Object.fromEntries(rail.stations.map((s) => [s.id, s]));
  const stationCount = {};
  for (const s of rail.stations) for (const l of s.lines) stationCount[l] = (stationCount[l] || 0) + 1;

  // ---------------- selection
  let selected = null;
  let lastStats = null;
  let openStop = null; // the stop or station whose panel is open (live numbers asked for each second)
  const clear = () => {
    if (editor.active) return; // the route being edited keeps the panel
    selected = null;
    openStop = null;
    highlightLine(map, null);
    lineTable.select(null);
    setBusRoutes(map, network.routes);
    selectZone(map, null);
    showContractAreas(map);
    openContract = null;
    hidePanel(panel);
  };
  const selectLine = (id, fly = false) => {
    if (editor.active) return;
    selected = id;
    const line = linesById[id];
    highlightLine(map, id);
    lineTable.select(id);
    showLine(panel, line, stationCount[id], clear);
    if (lastStats) updateLineLive(panel, lastStats.lines[id]);
    if (fly) {
      const b = new maplibregl.LngLatBounds();
      line.paths.forEach((p) => p.forEach((c) => b.extend(c)));
      map.fitBounds(b, { padding: { top: 90, bottom: 60, left: fitLeft(), right: 60 }, maxZoom: 14, duration: 900 });
    }
  };
  const selectStation = (id) => {
    if (editor.active) return;
    const st = stationsById[id];
    selected = null;
    highlightLine(map, st.lines.length === 1 ? st.lines[0] : null);
    lineTable.select(null);
    showStation(panel, st, linesById, (lineId) => selectLine(lineId, true), clear);
    openStop = id;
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
    if (editor.active) return;
    clear();
    selectZone(map, i);
    showZone(panel, zones, i, zoneName(i), cityTotals, clear);
  };


  // ---------------- the player's bus routes (M3): listed in the dock, drawn under the rail, edited in place
  let sim = null;
  let contracts = null; // set up below
  let projectionSaved = false; // the route last drawn was saved (its commute projections stay)
  let openContract = null; // the contract whose details are open
  const applyNetwork = () => {
    sim?.postMessage({ type: 'lines', lines: network.lineDefs(finance.fleet) });
    contracts?.networkChanged(); // coverage is measured from the network
    if (contracts) drawContracts();
  };
  const readyRoutes = () => network.routes.filter((r) => !needsRouting(r));
  // Buy buses: the routes short of them run fuller timetables at once.
  const buyBuses = (vehicle, n) => {
    if (!finance.buy(vehicle, n)) return false;
    applyNetwork();
    showMoney();
    return true;
  };
  // A route short of buses: how much of its timetable it runs at the busiest time.
  const fleetNote = (r) => {
    const f = shortage(readyRoutes(), finance.fleet)[r.vehicle].weekday;
    const worst = Math.min(...f.map((x, p) => (r.headways.weekday[p] ? x : 1)));
    if (worst >= 1) return '';
    const short = fleetNeeds(readyRoutes())[r.vehicle] - finance.fleet[r.vehicle];
    return `Short of buses: at the busiest time it runs ${Math.round(worst * 100)}% of its timetable. Buy ${short} more in Finance.`;
  };
  const selectBus = (id, fly = false) => {
    const r = network.get(id);
    if (editor.active || !r) return;
    clear();
    selected = id;
    lineTable.select(id);
    setBusRoutes(map, network.routes, { selected: id });
    showBusRoute(panel, r, { onEdit: () => editRoute(id), onClose: clear, fleetNote: fleetNote(r) });
    if (lastStats) updateLineLive(panel, lastStats.lines[id]);
    if (fly) {
      const b = new maplibregl.LngLatBounds();
      r.dirs.forEach((d) => d.path.forEach((c) => b.extend(c)));
      map.fitBounds(b, { padding: { top: 90, bottom: 60, left: fitLeft(), right: 60 }, maxZoom: 15, duration: 900 });
    }
  };
  // A bus stop: the routes calling there (and rail lines, if it is a streetcar stop).
  const selectStop = (id) => {
    if (editor.active) return;
    const routes = network.routes.filter((r) => r.dirs?.some((d) => d.stops.some((s) => s.id === id)));
    if (!routes.length) return;
    const stop = routes[0].dirs.flatMap((d) => d.stops).find((s) => s.id === id);
    clear();
    const cars = rail.lines.filter((l) => l.services.some((sv) => sv.stops.some(([sid]) => sid === id)));
    const served = [...cars.map((l) => ({ id: l.id, name: l.name, chip: chip(l) })),
      ...routes.map((r) => ({ id: r.id, name: routeName(r), chip: chip({ ref: r.ref, mode: 'bus', colour: r.colour }) }))];
    showStop(panel, stop.name, served, (lid) => (linesById[lid] ? selectLine(lid, true) : selectBus(lid, true)), clear);
    openStop = id;
  };
  // The Lines tab: rail lines in the network's order, then the player's bus routes.
  // Without what the chip already says: "Line 1 Yonge-University" → "Yonge-University", "501 Queen" → "Queen".
  const shortName = (l) => l.name.replace(/^GO /, '').replace(/^Line \d+ /, '').replace(new RegExp(`^${l.ref} `), '');
  const RAIL_GROUP = { subway: 'rapid', lrt: 'rapid', streetcar: 'streetcar', regional: 'regional' };
  const lineTable = new LineTable(document.getElementById('line-table'), {
    onPick: (id) => (selected === id ? clear() : linesById[id] ? selectLine(id, true) : selectBus(id, true)),
    onNew: () => newRoute(),
  });
  const listRoutes = () => lineTable.setRows([
    ...rail.lines.map((l) => ({ id: l.id, chip: chip(l), name: shortName(l), group: RAIL_GROUP[l.mode], cap: l.vehicle.capacity })),
    ...network.routes.map((r) => ({ id: r.id, chip: busChip(r), name: routeName(r), group: 'bus', cap: VEHICLES[r.vehicle].capacity })),
  ]);
  const editor = new RouteEditor(map, { postMessage: (m) => sim?.postMessage(m) }, document.getElementById('palette'), {
    onSave: (route) => {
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
    onClose: () => clear(),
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
    if (!sim || editor.active) return;
    clear();
    editor.open(network.fresh(), true);
  };
  setBusRoutes(map, network.routes);
  window.citydev.network = network;
  window.citydev.editor = editor;
  // ---------------- dock (SPEC §9.1): a tab opens its page beside the tabs; the open tab closes it (L, O, F).
  // Details of something selected (#info) take the dock's place over the tab's page, with Back to the tab (or
  // Close when no tab is open); they show whenever the details panel isn't hidden.
  const dock = document.getElementById('dock');
  const tabs = [...document.querySelectorAll('#dock-tabs [data-tab]')];
  const TAB_LABEL = { contracts: 'Contracts', lines: 'Lines', build: 'Build', overlays: 'Overlays', finance: 'Finance' };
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
  const setTab = (name) => {
    tab = name;
    if (name === 'finance') drawFinance();
    if (name === 'lines') lineTable.update(lastStats?.lines);
    if (name === 'contracts') { contractsSeen = true; drawContracts(); }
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

  // ---------------- money: cash in the top bar, the Finance tab (F)
  const cashBtn = document.getElementById('cash');
  const financeOverview = document.getElementById('finance-overview');
  const financeFleet = document.getElementById('finance-fleet');
  let liveMoney = null; // today so far, from the worker's stats
  let financeSub = 'overview'; // Overview, Fares or Fleet
  const drawFinance = () => {
    if (financeSub === 'overview') renderOverview(financeOverview, finance, liveMoney);
    if (financeSub === 'fleet') renderFleet(financeFleet, finance, fleetNeeds(readyRoutes()));
  };
  const financeTabs = document.getElementById('finance-tabs');
  const setFinanceSub = (sub) => {
    financeSub = sub;
    financeTabs.querySelectorAll('[data-sub]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sub === sub)));
    document.querySelectorAll('[data-subpane]').forEach((p) => { p.hidden = p.dataset.subpane !== sub; });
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
    if (b) buyBuses(b.dataset.buy, +b.dataset.n);
  };
  showMoney();
  // Fares (SPEC §8.1): a new policy waits for midnight; null takes back a waiting one.
  const faresPanel = new FaresPanel(document.getElementById('fares-panel'), finance, (p) => {
    finance.pendingFares = p;
    finance.save();
    sim?.postMessage({ type: 'fares', policy: p ?? finance.fares });
  }, () => finance.days.at(-1)?.capped ?? null);

  // ---------------- contracts (SPEC §7, M4 stage 4): the Contracts tab (C), details in the dock, areas on the map
  contracts = new Contracts({ zones, rail, network, finance, onChange: () => { drawContracts(); showMoney(); } });
  window.citydev.contracts = contracts;
  // Contract news as toasts (stage 6); a click opens the contract, or the board.
  const toasts = new Toasts(document.getElementById('toasts'));
  contracts.onNews = (e) => {
    const extra = e.issuer && e.delta ? `${ISSUERS[e.issuer].short} ${e.delta > 0 ? '+' : '−'}${Math.abs(Math.round(e.delta * 10) / 10)}` : '';
    const onClick = e.id ? () => { setTab('contracts'); openContractDetail(e.id); }
      : e.board ? () => { if (!panel.hidden) clear(); contractsSub = 'board'; if (tab !== 'contracts') setTab('contracts'); else drawContracts(); } : null;
    toasts.show({ text: e.text, tone: e.tone, extra, onClick });
  };
  // The first Monday, measured in advance (pipeline/seed_monday.mjs): offers from the start.
  loadJSON('data/toronto/monday.json').then((j) => {
    contracts.setBaseline(j);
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
    if (openContract !== null && !panel.hidden) openContractDetail(openContract, false);
  }
  contractsTabs.onclick = (e) => {
    const b = e.target.closest('[data-sub]');
    if (b) { contractsSub = b.dataset.sub; drawContracts(); }
  };
  // A contract's details, with its areas (or line) on the map.
  function openContractDetail(id, fly = true) {
    const c = findContract(id);
    if (!c || editor.active) return;
    if (openContract !== id || fly) clear();
    openContract = id;
    showContract(panel, contracts, c, {
      onTake: () => { if (contracts.take(id)) { contractsSub = 'held'; drawContracts(); openContractDetail(id, false); } },
      onAbandon: () => { contracts.abandon(id); contractsSub = 'done'; drawContracts(); openContractDetail(id, false); },
      onNegotiate: (lever) => { contracts.negotiate(id, lever); openContractDetail(id, false); },
      onClose: clear,
    });
    if (!fly) return;
    const nb = contracts.nb;
    const b = new maplibregl.LngLatBounds();
    if (c.family === 'relief') {
      if (linesById[c.line]) { highlightLine(map, c.line); linesById[c.line].paths.forEach((p) => p.forEach((x) => b.extend(x))); }
      else if (network.get(c.line)) { setBusRoutes(map, network.routes, { selected: c.line }); network.get(c.line).dirs.forEach((d) => d.path.forEach((x) => b.extend(x))); }
    } else {
      const areas = c.family === 'commute' ? [[nb[c.from].zones, 'from'], [nb[c.to].zones, 'to']] : [[nb[c.area].zones, 'area']];
      showContractAreas(map, areas, c.family === 'commute' ? [[nb[c.from].x, nb[c.from].y], [nb[c.to].x, nb[c.to].y]] : null);
      for (const [zs] of areas) for (const z of zs) b.extend([zones.lon[z], zones.lat[z]]);
    }
    if (!b.isEmpty()) map.fitBounds(b, { padding: { top: 110, bottom: 80, left: fitLeft(), right: 80 }, maxZoom: 14, duration: 900 });
  }
  // Standing badges in the top bar (SPEC §7.2): the four issuers; a click opens Contracts → Standing.
  const standingEl = document.getElementById('standing');
  const SHORT = { city: 'City', metrolinx: 'Metrolinx', employers: 'Employers', community: 'Community' };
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
    aria-pressed="false"><i class="ov-swatch" style="background:${gradient(densityInfo(m).colours)}"></i><span>${densityInfo(m).label}</span></button>`).join('');
  let density = null;
  const setDensityMode = (mode) => {
    density = mode;
    setDensity(map, mode);
    if (!mode) clear();
    densityRows.querySelectorAll('[data-density]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.density === mode)));
    document.getElementById('density-legend').hidden = !mode;
    if (!mode) return;
    const d = densityInfo(mode);
    document.getElementById('density-title').textContent = d.title;
    document.getElementById('density-scale').style.background = gradient(d.colours);
    document.getElementById('density-max').textContent = `${d.max.toLocaleString('en-CA')}+`;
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

  // Lines are thin: hit-test a small box around the pointer.
  const hit = (point) => {
    const box = [[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]];
    const st = map.queryRenderedFeatures(box, { layers: STATION_LAYERS });
    if (st.length) return { station: st[0].properties.id };
    const ln = map.queryRenderedFeatures(box, { layers: [...LINE_LAYERS].reverse() });
    if (ln.length) return { line: ln[0].properties.line };
    const stop = map.queryRenderedFeatures(box, { layers: [BUS_STOP_LAYER] });
    if (stop.length) return { busStop: stop[0].properties.id };
    const bus = map.queryRenderedFeatures(box, { layers: BUS_LAYERS });
    if (bus.length) return { bus: bus[0].properties.line };
    return null;
  };
  map.on('click', (e) => {
    if (editor.active) return editor.click(e);
    const h = hit(e.point);
    if (!h) {
      const zone = density ? zoneAt(map, e.point) : null;
      return zone === null ? clear() : selectZoneAt(zone);
    }
    if (h.station) selectStation(h.station);
    else if (h.busStop) selectStop(h.busStop);
    else if (h.bus) selectBus(h.bus);
    else selectLine(h.line);
  });
  map.on('mousemove', (e) => {
    if (editor.active) return editor.hover(e);
    map.getCanvas().style.cursor = hit(e.point) || (density && zoneAt(map, e.point) !== null) ? 'pointer' : '';
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, select, textarea')) return;
    if (editor.active) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); editor.undo(); }
      return;
    }
    if (e.key === 'Escape') clear();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'b' || e.key === 'B') newRoute();
    if (e.key === 'v' || e.key === 'V') setView(!is3D);
    if (e.key === 'l' || e.key === 'L') toggleTab('lines');
    if (e.key === 'c' || e.key === 'C') toggleTab('contracts');
    if (e.key === 'o' || e.key === 'O') toggleTab('overlays');
    if (e.key === 'f' || e.key === 'F') toggleTab('finance');
    if (e.key === 'n' || e.key === 'N') toggleCalls();
    if (e.key === 'd' || e.key === 'D') cycleDensity();
    if (e.key === 't' || e.key === 'T') toggleTraffic();
  });

  // ---------------- 2D / 3D
  let is3D = false;
  function setView(three) {
    is3D = three;
    viewBtn.textContent = three ? '2D' : '3D';
    viewBtn.title = three ? 'Flat view (V)' : '3D view with buildings (V)';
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
  // The fare policy from the start. A change left waiting for midnight is in effect after a reload (the game
  // clock isn't saved, so the night has passed).
  if (finance.pendingFares) {
    contracts.fareChanged(finance.fares, finance.pendingFares); // fare rises cost standing (stage 5)
    finance.fares = finance.pendingFares; finance.pendingFares = null; finance.save(); faresPanel.refresh();
  }
  sim.postMessage({ type: 'fares', policy: finance.fares, now: true });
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
      movers = new Movers(map, m, 'station-connectors-outline');
      setUpLegend(document.getElementById('map-legend'), m.k);
      window.citydev.movers = movers;
      traffic = new Traffic(map, m.trafficEdges, 'bus-routes-casing');
      window.citydev.traffic = traffic;
      setSpeed();
      if (network.routes.length) applyNetwork(); // the saved routes start running
      sendView();
    } else if (m.type === 'frame' && simInfo) {
      clock.textContent = formatClock(m.minute);
      movers.update(m);
      if (m.calls?.length) callLabels.show(m.calls);
      const n = (x) => Math.round(x).toLocaleString('en-CA');
      status.textContent = `${n(m.travelling)} people on the move · ${n(m.onTransit)} on transit · ${m.trains.n} trains running`;
    } else if (m.type === 'stats') {
      lastStats = m;
      liveMoney = m.money;
      if (tab === 'lines' && panel.hidden) lineTable.update(m.lines);
      if (tab === 'finance') drawFinance();
      if (selected && !editor.active) updateLineLive(panel, m.lines[selected]);
      if (openStop && !editor.active) sim.postMessage({ type: 'stop', id: openStop });
    } else if (m.type === 'stop') {
      if (m.id === openStop && !editor.active) updateStopLive(panel, m);
    } else if (m.type === 'route') {
      editor.onRoute(m);
    } else if (m.type === 'ledger') {
      contracts.onLedger(m);
      finance.book(m);
      showMoney();
      faresPanel.refresh();
    } else if (m.type === 'project') {
      if (m.req === projectReq && editor.active) { contracts.applyProjection(m.out, m.theta); drawContracts(); }
    } else if (m.type === 'trips') {
      contracts.onTrips(m);
    } else if (m.type === 'fares') {
      contracts.fareChanged(finance.fares, m.applied);
      finance.fares = m.applied;
      finance.pendingFares = null;
      finance.save();
      faresPanel.draft = structuredClone(m.applied);
      faresPanel.draw();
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
