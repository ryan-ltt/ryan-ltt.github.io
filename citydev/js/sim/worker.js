// The simulation worker (SPEC §11): owns the clock, the people and the trains. The main thread only draws.
//
// Messages in:  {type: 'speed', value}  ·  {type: 'pause', value}
//               {type: 'route', req, waypoints, removed, added}  (a bus route through these [lon, lat] points
//                for the route tool, with the stop keys the player removed and junction ids added)
//               {type: 'place', req, lon, lat, bearing}  (a name for a new station there: the cross street)
//               {type: 'stop', id}  (live numbers for a stop's panel)
//               {type: 'view', w, s, e, n, zoom, calls}  (what the map shows: walkers and cyclists there follow
//                streets; with `calls`, the frames carry people getting on and off at stops there)
//               {type: 'fares', policy, now}  (the fare policy, fares.js: from the next midnight, or at once with
//                `now`, as at load)
//               {type: 'lines', lines, suspend}  (the player's lines, all of them, in rail.json's line format plus
//                `stops`: definitions of stops not in rail.json, and the city lines closed for works (their
//                open pieces are among `lines`); takes effect at once, see setPlayerLines)
//               {type: 'works', sites: [[lon, lat, metres, factor]…]}  (construction sites: simulated roads within
//                that distance keep that share of their capacity, from the next car assignment; roads.js)
//               {type: 'events', events}  (big events: [{day, lon, lat, zone, start, end, fans}], trips.js; a day's
//                fans are planned the evening before)
//               {type: 'settings', dest}  (how people weigh where to go, 'time' or 'logsum', or 'distance' as
//                before them (tests): from the next day planned; travel.js destCost)
// Messages out: {type: 'ready', anchor, ...}
//               {type: 'frame', minute, span, people: {n, pos, modes}, trains: {n, pos, lines, loads},
//                travelling, onTransit}  (2×/s while running; one last one on pause). For people `pos` holds
//                where each was a frame ago and is now (x0, y0, x1, y1), in Web Mercator units relative to
//                `anchor`; for trains (path row, metres a frame ago and now, 0, and the stops made in the frame:
//                from and to as fractions of the frame and metres, up to 6, ended by a from past 1),
//                along the service paths sent once in `ready` (`paths`: rows of points every `pathStep`
//                metres), so the GPU moves trains along their track between frames at any speed.
//               {type: 'presence', minute, counts}  (people in each zone right now, real people, hourly)
//               {type: 'stats', lines: {boardings, onBoard, leftBehind, vehicles}, modes, money}  (people today, 1×/s)
//               {type: 'ledger', day, fares, trips, vehicleHours: {lineId: hours}, capped}  (at each midnight, for
//                the day that ended: fares collected in dollars, transit trips, and vehicle-hours run by each line,
//                all real people and in-city shares only; game/finance.js books them, SPEC §8; capped: riders
//                past the monthly fare cap; lines: {lineId: {boardings, leftBehind}}, real people)
//               {type: 'fares', applied}  (a waiting fare policy took effect at midnight)
//               {type: 'trips', day, kind, k, n, from, to, mode, purpose, hour, min}  (at each midnight, after the
//                ledger: every trip finished that day, k real people each; triplog.js; devs: [id, trips,
//                by transit] of developments' people (a park and school: [id, visits, not by car or lift]); gates: [gateway, people entering by car or lift, by transit];
//                events: [event day, fans' trips, by transit] for event days today and yesterday, agents)
//               {type: 'stop', id, waiting, boardings, lines}  (people waiting now, boarded today, line ids)
//               {type: 'route', req, dirs: [{path, lengthM, stops, edges, ends}] (outbound, inbound), wpAt, choices,
//                count, removed, added, runMin} or {type: 'route', req, error}  (runMin: weekday minutes end to
//                end, [out, back] per service period)  (wpAt: each waypoint's index into the outbound path;
//                choices: junctions where a stop may go; count: stops, a pair across a divided road counting once)
//               {type: 'network', lines, rows, paths, pathRows}  (after an edit: every line, retired ones
//                flagged, and the path rows of new services to add to the GPU texture)
//               {type: 'traffic', period, kind, ratios}  (each period: how much slower than free flow each
//                simulated street is expected to be, 0..255 = 1×..6×, in the order of `trafficEdges` in `ready`)

import { buildPopulation, K, ROLES } from './population.js';
import { planDay, planDaySteps } from './trips.js';
import { accessJob, accessJobSteps } from './access.js';
import { develop, makeGrowth } from './growth.js';
import { attachRoads, buildNetwork, computePaths, DETOUR, LATE_MIN, signalPlan, kindOf, pathJob, pathJobSteps, pathSearch, zoneTransitJob, pointAt, roadRunMinutes, SERVICE_PERIODS,
  servicePeriodOf, setPlayerLines, stopsNear, Trains, walkWeights, WALK_M_PER_MIN, WEIGHT } from './transit.js';
import { chooseTrip, destCost, KNOBS, MODES, setHubStops, setUpTravel, transitFrom } from './travel.js';
import { applyWorks, bikeJob, buildRoads, decodeSlowdown, edgeRatios, Flows, PERIODS, periodOf, roadsKey, skimJob } from './roads.js';
import { mulberry32 } from './rng.js';
import { buildBusGraph, withOutside, placeName, roadAlong, routeStops, routeThrough, streetPath, waypointMetres } from './busroutes.js';
import { along, buildStreetPaths, streetPath as walkPath } from './streetpaths.js';
import { normalizeFares, TripCounts } from './fares.js';
import { TripLog } from './triplog.js';
import { dateOf, DAY_MIN, GAME_SECONDS_PER_SECOND, START_MINUTE } from './calendar.js';

const TICK_MS = 50;
const FRAME_MS = 500; // how often moving people and trains are sent to the map (the GPU moves them between)
const STATS_MS = 1000;
const SEED = 1;
const PLAN_AHEAD_MIN = 360; // start planning tomorrow this long before midnight, a slice each tick
const MAX_SLICE_MS = 12; // background jobs take what they need each tick to finish in time, up to this
const GIVE_UP_MIN = 45; // riders waiting longer than this for a train find another way
const BIKE_DEADLINE_MIN = 120; // bike times, built once after loading, are ready this long into the game

const CAR = MODES.indexOf('car');
const WALK = MODES.indexOf('walk');
const BIKE = MODES.indexOf('bike');
const PATH_ZOOM = 13; // walkers and cyclists follow streets from this zoom in…
const PATH_BUDGET_MS = 4; // …with this much time a frame to find their paths
const TRANSFER_MIN = 1; // changing lines inside a station: stairs and corridors, plus the walk between platforms
const TRANSFER_DETOUR = 1.5; // corridors are longer than the straight line between platforms
const CALL_ZOOM = 13; // people on and off at stops are sent from this zoom in…
const MAX_CALLS = 80; // …for at most this many stops a frame (the busiest)
const LIFT = MODES.indexOf('lift');
const data = (f) => fetch(new URL(`../../data/toronto/${f}`, import.meta.url)).then((r) => r.json());

let city;
let events = []; // big events (the game's event mandates): planning puts fans' trips in their day
let net;
let draft = null;
const nativeTph = new Map(); // city line id -> its own trips an hour, while the player's timetable runs it // a copy of the network with the route being drawn, for projections (built on first use)
let railData = null;
const MAX_DRAWN_STOPS = 6; // stops drawn per vehicle per frame (map/movers.js reads this layout)
const VEHICLE_FLOATS = 24; // per vehicle: path row, metres at the frame's start and end, 0; then the stops
let week = []; // the last 7 days' reliability by line id (reliability()), newest first
let drawnTo = null; // game minute the map's drawing reaches at the end of the last frame
let streetsData = null;
let travel;
let trains;
let paths = null; // transit path costs for the current service period
let zoneJob = null; // midday transit costs between zones, for choosing where to go (travel.js destCost)
let destMethod = 'time'; // how people weigh where to go: 'time' or 'logsum' (Settings)
let transitOcc = null; // the current service period: {start, end, kind, period}
let transitJob = null; // path costs being built: a job with {occ, version, urgent}
let rng;
let minute = START_MINUTE;
let speed = 1;
let paused = false;
const batches = []; // planned days: {day, trips, next}
let planning = null; // tomorrow's plan in progress: a job with {day}
let frozen = false; // the last frame before a pause has been sent
let moving = []; // trips on a walk, bike or car leg
let money = null; // today so far: {fares, trips, vh (vehicle-minutes by line index)}
const newMoney = () => ({ fares: 0, trips: 0, vh: new Float64Array(net?.lines.length ?? 0) });
let where; // zone each agent is in now (-1 outside the city, -2 travelling)
let travelling; // 1 while an agent is on a trip
const deferred = new Map(); // agent -> trips due while still travelling
let lastHour = -1;
let today = -1;
const tripLog = new TripLog(); // the day's finished trips, for contracts
// Developments' people today (contracts: transit share): building -> dev id, and dev id -> [trips, by transit].
// A resident's trips count for their home; a trip to work for the workplace.
const devOfB = new Map();
// Parks and schools (growth.js 'school'): judged on their visitors, not their people. Their doors (a trip's end
// point, as Float32 lon,lat) -> development id.
const visitOf = new Map();
const doorKey = (lon, lat) => `${Math.fround(lon)},${Math.fround(lat)}`;
const devTrips = new Map();
const eventTrips = new Map(); // event day -> [fans' trips, by transit] (agents; trips home can end after midnight)
let gateIn = null; // people entering the city today by gateway crossed: [car or lift, transit] each (contracts)
const TRANSIT_MODE = MODES.indexOf('transit');
const WORK_PURPOSE = 1; // trips.js PURPOSES
let pendingFares = null; // a fare policy waiting for midnight (SPEC §8.1)
let lastMinute = START_MINUTE; // for vehicle-hours
let modesToday = new Float64Array(MODES.length);
// Roads: learned car times per kind of day and period, last occurrence's car flows, this occurrence's.
let roads;
let works = []; // construction sites closing road lanes (the 'works' message)
const learned = new Map(); // 'weekday:0' -> arc minutes
const learnedEpoch = new Map(); // 'weekday:0' -> times learned so far (transit timetables follow it)
const ratioCache = new Map(); // 'weekday:0' -> {epoch, ratio per street edge}
function setLearned(key, times) {
  learned.set(key, times);
  learnedEpoch.set(key, (learnedEpoch.get(key) ?? 0) + 1);
}
const lastFlows = new Map();
let flows = null;
let occurrence = null; // {start, end, key, period, kind}
let roadJob = null; // a job with {occ}
let bikeJobState = null;
let walking = null; // how much walking counts, by zone (transit.js walkWeights)
let growth = null; // developments' buildings and who has moved in (growth.js)
const pendingDevs = new Map(); // development id → its latest totals, applied before the next day is planned
let accessState = null; // transit access by zone, for land value (access.js), when asked: {job, deadline}
let bootMinute = START_MINUTE;
let busGraph = null; // streets buses may use, for the route tool
let railStops = []; // rail stations and streetcar stops, where bus routes get a shared stop
let walkGraph = null; // streets for drawing walkers and cyclists
let view = null; // {w, s, e, n, zoom}, from the map

// A background job: a generator run a few steps a tick, paced to end by its deadline (game minute) with time to
// spare: each tick earns the steps it needs, and runs them while it is under MAX_SLICE_MS. `now` finishes it;
// an `urgent` job takes a full slice every tick whatever the speed.
const job = (steps, total, extra) => ({ steps, total, done: 0, credit: 0, result: undefined, ...extra });
function runJob(j, deadline, now = false) {
  if (j.result !== undefined) return true;
  if (j.urgent) j.credit = Infinity;
  else if (!now) {
    const perTick = Math.max(1e-6, (speed * GAME_SECONDS_PER_SECOND * TICK_MS) / 1000 / 60);
    const ticksLeft = Math.max(1, (deadline - minute) / perTick);
    j.credit += Math.max(0, (2 * (j.total - j.done)) / ticksLeft);
    if (j.credit < 1) return false;
  }
  const t0 = performance.now();
  while (now || j.credit >= 1) {
    const r = j.steps.next();
    j.done++;
    j.credit--;
    if (r.done) { j.result = r.value; break; }
    if (!now && performance.now() - t0 > MAX_SLICE_MS) { j.credit = Math.min(j.credit, 1); break; }
  }
  return j.result !== undefined;
}

async function boot() {
  const [zones, buildings, gateways, rail, streets, bikeshare, signals, outside] = await Promise.all(
    ['zones.json', 'buildings.json', 'gateways.json', 'rail.json', 'streets.json', 'bikeshare.json', 'signals.json', 'outside.json'].map(data));
  const busStreets = withOutside(streets, outside); // buses may run past the boundary to a hub
  city = buildPopulation(zones, buildings, gateways, SEED);
  city.events = events;
  walking = walkWeights(city);
  net = buildNetwork(rail, city.kx, city.ky, walking.at);
  railData = rail;
  streetsData = streets;
  roads = buildRoads(streets, city, gateways.gateways);
  applyWorks(roads, works, city.kx, city.ky);
  busGraph = buildBusGraph(busStreets, city.kx, city.ky);
  walkGraph = buildStreetPaths(streets, city.kx, city.ky);
  railStops = [...rail.stations.filter((s) => s.inCity !== false),
    ...rail.stops.filter((s) => s.id.startsWith('SC')).map((s) => ({ ...s, streetcar: true }))];
  // Congestion learned offline (pipeline/warm_traffic.mjs), if it was built for this street graph.
  const warm = await data('traffic.json').catch(() => null);
  if (warm?.roads === roadsKey(roads)) {
    for (const [key, b64] of Object.entries(warm.slowdown)) setLearned(key, decodeSlowdown(roads, b64));
  } else console.warn('traffic.json missing or built for another street graph: roads start at free flow');
  // Streetcars and buses run at the congested road speed of the streets they use.
  net.streets = { len: busStreets.edges.len, kmh: busStreets.edges.kmh };
  net.signals = signalPlan(busStreets, signals, city.kx, city.ky);
  net.roadRatio = roadRatio;
  attachRoads(net, streetcarRoads(streets));
  transitOcc = transitAt(minute);
  startTransitJob(transitOcc);
  runJob(transitJob, 0, true);
  paths = transitJob.result;
  transitJob = null;
  travel = setUpTravel(city, net, bikeshare, busStreets.hubs ?? []);
  setHubStops(travel);
  travel.Z = roads.Z;
  // Where to go, from the first day: midday transit between zones, rebuilt each midday after (usePaths).
  const steps = zoneTransitJob(net, computePaths(net, kindOf(minute), 2), city.zx, city.zy);
  let r = steps.next();
  while (!r.done) r = steps.next();
  travel.transitZone = r.value;
  setDestMethod(destMethod);
  bootMinute = minute;
  bikeJobState = job(bikeJob(streets, city), city.nz + 16);
  // Car times for the period the game opens in, at once; later periods are built in the background.
  occurrence = occurrenceAt(minute);
  flows = new Flows(roads.Z);
  startRoadJob(occurrence);
  finishRoadJob(true);
  useRoadJob();
  trains = new Trains(net, K);
  rng = mulberry32(SEED * 9973);
  const A = city.agents;
  growth = makeGrowth(city);
  applyDevs(); // developments already under way (sent before the city was ready)
  where = new Int16Array(A.home.length).fill(-1); // agent arrays have room for people moving in later
  travelling = new Uint8Array(A.home.length);
  for (let i = 0; i < A.n; i++) where[i] = A.zone[i];
  today = Math.floor(minute / DAY_MIN);
  money = newMoney();
  lastMinute = minute;
  travel.counts = new TripCounts(A.home.length);
  if (pendingFares) { travel.fares = pendingFares; pendingFares = null; }
  plan(today);
  // Trips that would already have started today are skipped: everyone begins the game at home.
  const b = batches[0];
  while (b.next < b.trips.n && b.trips.depart[b.next] < minute) b.next++;
  trains.start(minute);
  setHour();
  postMessage({
    type: 'ready',
    k: K,
    agents: A.n,
    residents: city.residents,
    roles: Object.fromEntries(ROLES.map((r, i) => [r, city.roleCount[i]])),
    modes: MODES,
    anchor: [AX, AY],
    ...servicePaths(net.services.map((_, v) => v)),
    lines: lineInfo(),
    trafficEdges: roads.simEdges,
    signals: signalsForMap(net.signals),
    minute,
  });
  postTraffic();
  setInterval(tick, TICK_MS);
  setInterval(frame, FRAME_MS);
  setInterval(stats, STATS_MS);
}

// Move people into developments (growth.js): between days' plans, so no plan holds stale building arrays. Tells
// the game how each zone's residents and jobs changed.
function applyDevs() {
  if (!pendingDevs.size) return;
  const A = city.agents;
  const zones = new Map();
  for (const d of pendingDevs.values()) {
    const r = develop(growth, city, d);
    for (const [z, [res, jobs]] of r.zones) {
      const v = zones.get(z) ?? [0, 0];
      v[0] += res;
      v[1] += jobs;
      zones.set(z, v);
    }
    if (where) {
      for (const i of r.moved) if (!travelling[i] && where[i] >= 0) where[i] = A.zone[i];
      for (const i of r.added) where[i] = A.zone[i];
    }
  }
  pendingDevs.clear();
  for (const [id, s] of growth.devs) {
    if (s.use === 'school') visitOf.set(doorKey(city.blon[s.b], city.blat[s.b]), id);
    else devOfB.set(s.b, id);
  }
  if (zones.size) postMessage({ type: 'developed', zones: [...zones].map(([z, [r, j]]) => [z, r, j]), agents: A.n });
}

function plan(day) {
  if (batches.some((b) => b.day === day)) return;
  batches.push({ day, trips: planDay(city, day, SEED), next: 0 });
}

// Tomorrow's plan, a slice a tick, due by midnight; finished at once if midnight comes first.
function planSlice(day, now) {
  if (batches.some((b) => b.day === day)) return;
  if (!planning || planning.day !== day) {
    applyDevs();
    planning = job(planDaySteps(city, day, SEED), Math.ceil(city.agents.n / 2048) + 16, { day });
  }
  if (runJob(planning, day * DAY_MIN - 30, now)) {
    batches.push({ day, trips: planning.result, next: 0 });
    planning = null;
  }
}

// ---------------------------------------------------------------- roads
// How much slower than free flow each street edge is in a kind of day and road period (the mean of its arcs'
// learned slowdowns; 1 off the simulated roads): {epoch, ratio}, or null before anything is known.
function roadRatio(kind, period) {
  const key = `${kind}:${period}`;
  const times = learned.get(key);
  if (!times) return null;
  const epoch = learnedEpoch.get(key);
  const hit = ratioCache.get(key);
  if (hit && hit.epoch === epoch) return hit;
  const ratio = hit?.ratio ?? new Float32Array(busGraph.streets.edges.a.length);
  ratio.fill(1);
  for (const k of roads.simEdges) {
    const arcs = roads.edgeArcs.get(k);
    let sum = 0;
    for (const a of arcs) sum += times[a] / roads.t0[a];
    ratio[k] = sum / arcs.length;
  }
  const r = { epoch, ratio };
  ratioCache.set(key, r);
  return r;
}

// The streets each streetcar service runs along, matched through its stops (a service whose street route strays
// far from its track keeps its fixed timetable): Map service -> road.
function streetcarRoads(streets) {
  const trackGraph = buildBusGraph(streets, city.kx, city.ky, false); // track ignores one-way rules
  const out = new Map();
  let strayed = 0;
  net.services.forEach((sv, v) => {
    if (net.lines[sv.line].mode !== 'streetcar') return;
    const dir = sv.dirs[0];
    const pts = dir.stops.map((s) => [net.stops[s].lon, net.stops[s].lat]);
    const r = streetPath(trackGraph, pts);
    if (r.error) { strayed++; return; }
    const stopAt = waypointMetres(r);
    for (let k = 1; k < stopAt.length; k++) {
      const track = Math.abs(dir.pos[k] - dir.pos[k - 1]);
      if (stopAt[k] - stopAt[k - 1] > 1.5 * track + 150) { strayed++; return; }
    }
    out.set(v, { ...roadAlong(trackGraph, r), stopAt });
  });
  if (strayed) console.warn(`${strayed} streetcar services keep fixed timetables (no matching street route)`);
  return out;
}

// A period occurrence: the night period runs 19:00 to 06:00 and belongs to the day it starts on.
function occurrenceAt(m) {
  const day = Math.floor(m / DAY_MIN);
  const h = Math.floor(m / 60) % 24;
  const period = periodOf(h);
  const P = PERIODS[period];
  const start = (period === 3 && h < 6 ? day - 1 : day) * DAY_MIN + P.from * 60;
  const week = 7 * DAY_MIN;
  const kind = kindOf(((start % week) + week) % week); // the night before the game opens is a Saturday's
  return { start, end: start + (P.to - P.from) * 60, period, kind, key: `${kind}:${period}` };
}

function startRoadJob(occ) {
  if (!learned.has(occ.key)) setLearned(occ.key, roads.t0.slice());
  roadJob = job(skimJob(roads, learned.get(occ.key), lastFlows.get(occ.key) ?? null, occ.period), roads.Z + 1, { occ });
}

// Runs the next period's job, due by the end of this one (or at once); keeps what it learned.
function finishRoadJob(now) {
  if (!roadJob || roadJob.learnedKept) return;
  if (runJob(roadJob, occurrence.end - 5, now)) {
    setLearned(roadJob.occ.key, roadJob.result.learned);
    roadJob.learnedKept = true;
  }
}

function useRoadJob() {
  travel.carSkim = roadJob.result.skim;
  if (roadJob.occ.period === 1) travel.carMidday = roadJob.result.skim; // for choosing where to go
  travel.ratio = roadJob.result.ratio;
  roadJob = null;
}

function postTraffic() {
  postMessage({ type: 'traffic', period: PERIODS[occurrence.period].label, kind: occurrence.kind,
    ratios: edgeRatios(roads, travel.ratio) });
}

function roadTick() {
  if (minute >= occurrence.end) {
    // A new period: keep what was driven in this one for next time, switch to the prepared car times.
    lastFlows.set(occurrence.key, flows);
    flows = new Flows(roads.Z);
    occurrence = occurrenceAt(minute);
    if (!roadJob || roadJob.occ.start !== occurrence.start) startRoadJob(occurrence);
    finishRoadJob(true);
    useRoadJob();
    postTraffic();
  }
  if (!roadJob) startRoadJob(occurrenceAt(occurrence.end));
  finishRoadJob(false);
  if (bikeJobState && runJob(bikeJobState, bootMinute + BIKE_DEADLINE_MIN)) {
    travel.bikeSkim = bikeJobState.result;
    bikeJobState = null;
  }
  if (accessState && runJob(accessState.job, accessState.deadline)) {
    const r = accessState.job.result;
    accessState = null;
    postMessage({ type: 'access', ...r }, [r.frequentM.buffer, r.rapidM.buffer, r.reach.buffer, r.centres.buffer]);
  }
}

// ---------------------------------------------------------------- transit
const lineInfo = () => net.lines.map((l) => ({ id: l.id, colour: l.colour, mode: l.mode, cap: l.cap, retired: l.retired }));

function transitAt(m) {
  const day = Math.floor(m / DAY_MIN);
  const period = servicePeriodOf(Math.floor(m / 60) % 24);
  const P = SERVICE_PERIODS[period];
  return { start: day * DAY_MIN + P.from * 60, end: day * DAY_MIN + P.to * 60, kind: kindOf(day * DAY_MIN), period };
}

function startTransitJob(occ, urgent = false) {
  transitJob = job(pathJob(net, occ.kind, occ.period), pathJobSteps(net), { occ, version: net.version, urgent });
}

// The next period's costs are built during this one; after an edit, this period's first.
function transitTick() {
  if (minute >= transitOcc.end) {
    trains.endPeriod(transitOcc.kind, transitOcc.period);
    transitOcc = transitAt(minute);
    const j = transitJob;
    if (!j || j.occ.start !== transitOcc.start || j.version !== net.version) startTransitJob(transitOcc);
    runJob(transitJob, 0, true);
    usePaths(transitJob.result);
    transitJob = null;
  }
  if (!transitJob) startTransitJob(transitAt(transitOcc.end));
  const j = transitJob;
  if (runJob(j, transitOcc.end - 5) && j.occ.start === transitOcc.start) {
    usePaths(j.result);
    transitJob = null;
  }
  if (zoneJob && runJob(zoneJob, transitOcc.end)) {
    travel.transitZone = zoneJob.result;
    zoneJob = null;
  }
}

// This period's path costs; at midday, the zone costs for choosing where to go are rebuilt from them.
function usePaths(p) {
  paths = p;
  if (p.period === 2) zoneJob = job(zoneTransitJob(net, p, city.zx, city.zy), Math.ceil(city.nz / 64) + 2);
}

// How people weigh where to go (SPEC §5.1; Settings → Simulation): from the next day planned.
function setDestMethod(method) {
  destMethod = method === 'logsum' || method === 'distance' ? method : 'time';
  if (!city || !travel) return;
  city.destCost = destMethod === 'distance' ? null : (i, o, d, m) => destCost(travel, destMethod, i, o, d, m);
  city.destMinPerKm = KNOBS.destMinPerKm[destMethod];
}

// The player's lines changed: new services start running (with vehicles already along them), retired ones
// stop sending vehicles and their waiting riders find another way; path costs follow within seconds.
function setLines(defs, suspend) {
  const { added, retired } = setPlayerLines(net, defs, suspend);
  if (travel) setHubStops(travel);
  trains.start(minute, added);
  for (const r of trains.retire(retired)) reroute(r, minute);
  startTransitJob(transitOcc, true);
  const rows = servicePaths(added);
  postMessage({ type: 'network', lines: lineInfo(), rows: added, ...rows }, [rows.paths.buffer]);
}

// ---------------- projections (SPEC §7.13, M4 stage 6): the ghost bar while a route is drawn
const PROJECT_CAP = 240; // generalized minutes past which there's no transit path worth the name

// Generalized transit minutes for a commute pair on a network, for each pair of its sample points ([[lon, lat,
// weight], …] at each end), in order (from × to): a cost or -1 for none.
function pairCosts(n, search, p) {
  const out = [];
  const walkCost = (x, y) => (n.walkAt(x, y) * DETOUR) / WALK_M_PER_MIN; // a metre's walk there
  for (const [fx, fy] of p.from) {
    const A = stopsNear(n, fx * n.kx, fy * n.ky);
    const wa = walkCost(fx * n.kx, fy * n.ky);
    const cur = A.length ? search.run(A.map(([s, m]) => [s, wa * m])) : null;
    for (const [tx, ty] of p.to) {
      let best = Infinity;
      const wb = walkCost(tx * n.kx, ty * n.ky);
      if (cur) for (const [b, mb] of stopsNear(n, tx * n.kx, ty * n.ky)) best = Math.min(best, cur[b] + wb * mb - WEIGHT.transfer);
      out.push(best < PROJECT_CAP ? Math.round(best * 10) / 10 : -1);
    }
  }
  return out;
}

// {lines (every player line, as drawn), pairs: [{id, from, to}]}: each pair's cost now and with the draft, on a
// weekday morning.
function project(m) {
  const t0 = performance.now();
  if (!draft) {
    draft = buildNetwork(railData, city.kx, city.ky, walking.at);
    draft.streets = net.streets;
    draft.signals = net.signals;
    draft.roadRatio = roadRatio;
    attachRoads(draft, streetcarRoads(streetsData));
  }
  setPlayerLines(draft, m.lines);
  const now = pathSearch(net, 'weekday', 1, null); // the draft knows no crowding: compare like with like
  const then = pathSearch(draft, 'weekday', 1);
  const out = m.pairs.map((p) => ({ id: p.id, before: pairCosts(net, now, p), after: pairCosts(draft, then, p) }));
  postMessage({ type: 'project', req: m.req, out, theta: KNOBS.theta, ms: Math.round(performance.now() - t0) });
}

function setHour() {
  travel.kind = kindOf(minute);
  travel.hour = Math.floor(minute / 60) % 24;
  city.season = dateOf(minute).season;
}

function tick() {
  if (paused || !city) return;
  minute += (speed * GAME_SECONDS_PER_SECOND * TICK_MS) / 1000 / 60;
  const day = Math.floor(minute / DAY_MIN);
  if (minute > (day + 1) * DAY_MIN - PLAN_AHEAD_MIN) planSlice(day + 1, false);
  if (planning && planning.day === day) planSlice(day, true);
  if (day !== today) {
    if (money && today >= 0) postLedger(today);
    if (today >= 0) postTrips(today);
    if (today >= 0) travel.counts.endDay(kindOf(today * DAY_MIN));
    if (pendingFares) { travel.fares = pendingFares; pendingFares = null; postMessage({ type: 'fares', applied: travel.fares }); }
    money = newMoney();
    today = day;
    modesToday = new Float64Array(MODES.length);
    week.unshift(reliability());
    week.length = Math.min(week.length, 7);
    trains.newDay();
  }
  roadTick();
  transitTick();
  // Vehicle-hours by line, in-city share only (SPEC §8: operating costs). In service only: the hourly rates are per
  // revenue hour and already cover layovers, so vehicles waiting at the end of the line don't count.
  if (money.vh.length < net.lines.length) { const vh = new Float64Array(net.lines.length); vh.set(money.vh); money.vh = vh; }
  const dt = minute - lastMinute;
  lastMinute = minute;
  for (const tr of trains.list) {
    if (tr.t0 === Infinity) continue;
    const sv = net.services[tr.v];
    money.vh[sv.line] += dt * sv.inCity;
  }
  const hour = Math.floor(minute / 60);
  if (hour !== lastHour) {
    lastHour = hour;
    setHour();
    presence();
  }

  // Departures.
  for (const b of batches) {
    const t = b.trips;
    while (b.next < t.n && t.depart[b.next] <= minute) {
      startTrip(b, b.next, t.depart[b.next]);
      b.next++;
    }
  }
  for (let k = batches.length - 1; k >= 0; k--) if (batches[k].next >= batches[k].trips.n) batches.splice(k, 1);

  // Walk, bike and car legs that have finished.
  const cur = moving;
  moving = [];
  for (const tr of cur) {
    if (tr.t1 <= minute) nextLeg(tr, tr.t1);
    else moving.push(tr);
  }
  // Trains: arrivals let riders off, who carry on with their next leg.
  trains.step(minute, nextLeg);
  // Riders who have waited too long (a missed last train, a full line) find another way.
  for (const [node, q] of trains.queues) {
    if (!q.length || q[0].readyAt + GIVE_UP_MIN > minute) continue;
    const stay = [];
    for (const r of q) {
      if (r.readyAt + GIVE_UP_MIN > minute) stay.push(r);
      else giveUp(r, minute);
    }
    trains.queues.set(node, stay);
  }
}

function startTrip(b, j, time) {
  const t = b.trips;
  const agent = t.agent[j];
  if (travelling[agent]) {
    if (!deferred.has(agent)) deferred.set(agent, []);
    deferred.get(agent).push([b, j]);
    return;
  }
  travelling[agent] = 1;
  where[agent] = -2;
  const choice = chooseTrip(travel, paths, t, j, rng);
  modesToday[choice.mode] += K;
  if (choice.fare !== undefined) { money.fares += choice.fare * K; money.trips += K; travel.counts.add(agent); }
  if (choice.mode === CAR) flows.add(choice.o, choice.d, K);
  else if (choice.mode === LIFT) flows.add(choice.o, choice.d, K * KNOBS.liftVehicles);
  if (t.fromGate[j] >= 0) {
    gateIn ??= new Float64Array(2 * city.gateways.length);
    let v = travel.via[agent] >= 0 ? travel.via[agent] : t.fromGate[j];
    if (v >= city.gateways.length) v = t.fromGate[j]; // came by a hub: counted at their own gateway
    if (choice.mode === CAR || choice.mode === LIFT) gateIn[2 * v] += K;
    else if (choice.mode === TRANSIT_MODE) gateIn[2 * v + 1] += K;
  }
  nextLeg({ agent, purpose: t.purpose[j], mode: choice.mode, toZone: t.toZone[j], legs: choice.legs, leg: -1,
    tx: t.tx[j], ty: t.ty[j], t0: time, t1: time, readyAt: time, start: time, eventDay: t.event?.[j] ? b.day : -1,
    from: t.fromGate[j] >= 0 ? -1 : t.fromZone[j], to: t.toGate[j] >= 0 ? -1 : t.toZone[j] }, time);
}

function nextLeg(trip, time) {
  trip.leg++;
  if (trip.leg >= trip.legs.length) {
    finish(trip, time);
    return;
  }
  const l = trip.legs[trip.leg];
  if (l.move) {
    trip.t0 = time;
    trip.t1 = time + l.min;
    moving.push(trip);
  } else {
    const sv = net.services[l.v];
    const dir = sv.dirs[l.d];
    trip.stop = dir.stops[l.from];
    // The platform: where this line's vehicles stop, on its own track (each line of a station has its own).
    [trip.px, trip.py] = pointAt(sv, dir.pos[l.from]);
    trip.readyAt = time;
    trip.wt0 = -1;
    const prev = trip.legs[trip.leg - 1];
    if (prev?.ride) { // changing lines in the station: walk from the platform just left, then wait
      const ps = net.services[prev.v];
      const [ax, ay] = pointAt(ps, ps.dirs[prev.d].pos[prev.to]);
      const m = Math.hypot((trip.px - ax) * net.kx, (trip.py - ay) * net.ky);
      Object.assign(trip, { wfx: ax, wfy: ay, wt0: time, readyAt: time + TRANSFER_MIN + (TRANSFER_DETOUR * m) / WALK_M_PER_MIN });
    }
    if (sv.retired) reroute(trip, time);
    else trains.wait(dir.node0 + l.from, trip);
  }
}

// At a stop whose line no longer runs: the rest of the way by transit if there is one, else a lift.
function reroute(trip, time) {
  const legs = transitFrom(travel, paths, trip.stop, trip.tx, trip.ty);
  if (!legs) { giveUp(trip, time); return; }
  trip.legs = legs;
  trip.leg = -1;
  nextLeg(trip, time);
}

// Off the platform and on with the rest of the trip by other means: a lift from here to the destination.
function giveUp(trip, time) {
  const s = net.stops[trip.stop];
  const min = 6 + ((1.3 * Math.hypot((trip.tx - s.lon) * net.kx, (trip.ty - s.lat) * net.ky)) / 1000 / 22) * 60;
  trip.legs = [{ move: true, mode: MODES.indexOf('lift'), fx: s.lon, fy: s.lat, tx: trip.tx, ty: trip.ty, min }];
  trip.mode = MODES.indexOf('lift'); // the trip ends up made by lift, not transit
  trip.leg = -1;
  nextLeg(trip, time);
}

function finish(trip, time) {
  const agent = trip.agent;
  tripLog.add(trip.from, trip.to, trip.mode, trip.purpose, trip.start, time - trip.start);
  if (devOfB.size) {
    const A = city.agents;
    const id = devOfB.get(A.home[agent]) ?? (trip.purpose === WORK_PURPOSE ? devOfB.get(A.anchor[agent]) : undefined);
    if (id !== undefined) {
      const v = devTrips.get(id) ?? [0, 0];
      v[0]++;
      if (trip.mode === TRANSIT_MODE) v[1]++;
      devTrips.set(id, v);
    }
  }
  if (trip.eventDay >= 0) {
    const v = eventTrips.get(trip.eventDay) ?? [0, 0];
    v[0]++;
    if (trip.mode === TRANSIT_MODE) v[1]++;
    eventTrips.set(trip.eventDay, v);
  }
  if (visitOf.size && trip.purpose !== 0) { // a visit to a park and school: [visits, on foot, by bike or transit]
    const id = visitOf.get(doorKey(trip.tx, trip.ty));
    if (id !== undefined) {
      const v = devTrips.get(id) ?? [0, 0];
      v[0]++;
      if (trip.mode === WALK || trip.mode === BIKE || trip.mode === TRANSIT_MODE) v[1]++;
      devTrips.set(id, v);
    }
  }
  travelling[agent] = 0;
  where[agent] = trip.toZone;
  const next = deferred.get(agent);
  if (next) {
    const [b, j] = next.shift();
    if (!next.length) deferred.delete(agent);
    startTrip(b, j, time);
  }
}

// Services' paths resampled every PATH_STEP metres, one row each (row = service index), for the map's GPU to
// look up. `rows`: the services to send, in order.
const PATH_STEP = 20;
const PATH_WIDTH = 4096; // 82 km a row; the longest service is under 50 km
function servicePaths(rows) {
  const data = new Float32Array(PATH_WIDTH * rows.length * 2);
  rows.forEach((vi, r) => {
    const v = net.services[vi];
    const length = v.cum[v.cum.length - 1];
    for (let i = 0; i < PATH_WIDTH; i++) {
      const [lon, lat] = pointAt(v, Math.min(length, i * PATH_STEP));
      data[2 * (r * PATH_WIDTH + i)] = mercX(lon) - AX;
      data[2 * (r * PATH_WIDTH + i) + 1] = mercY(lat) - AY;
    }
  });
  return { paths: data, pathWidth: PATH_WIDTH, pathRows: net.services.length, pathStep: PATH_STEP };
}

// Web Mercator (0..1), relative to an anchor near the city so float32 keeps sub-metre precision.
const mercX = (lon) => (lon + 180) / 360;
const mercY = (lat) => {
  const sn = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI);
};
const AX = mercX(-79.38);
const AY = mercY(43.7);

function frame() {
  if (!city) return;
  if (paused) {
    if (frozen) return;
    frozen = true;
  } else frozen = false;
  const span = paused ? 0 : (speed * GAME_SECONDS_PER_SECOND * FRAME_MS) / 1000 / 60; // game minutes per frame
  // The map draws a frame behind the simulation, from where the last frame's drawing ended (drawnTo) to the clock
  // now: everything drawn has happened, so a vehicle is shown stopping only at stops it really stopped at (a
  // street vehicle's dwell is known only when it gets there). Starting where the drawing ended, not a frame
  // before the clock, keeps it smooth: ticks and frames run on separate timers.
  const later = minute;
  const from = !paused && drawnTo !== null && drawnTo > minute - 2.5 * span && drawnTo < later ? drawnTo : minute - span;
  drawnTo = paused ? null : later;
  let waiting = 0;
  for (const q of trains.queues.values()) waiting += q.length;
  // Drivers and their passengers are not drawn (SPEC §5.7: traffic shows as the road overlay).
  let drawn = 0;
  for (const tr of moving) if (tr.legs[tr.leg].mode !== CAR && tr.legs[tr.leg].mode !== LIFT) drawn++;
  const n = drawn + waiting;
  const pos = new Float32Array(4 * n);
  const modes = new Uint8Array(n);
  let k = 0;
  const put = (lon0, lat0, lon1, lat1) => {
    pos[4 * k] = mercX(lon0) - AX;
    pos[4 * k + 1] = mercY(lat0) - AY;
    pos[4 * k + 2] = mercX(lon1) - AX;
    pos[4 * k + 3] = mercY(lat1) - AY;
  };
  // Walkers and cyclists in view (zoomed in) follow streets: each leg's path is found once, a few ms a frame.
  const v = view && view.zoom >= PATH_ZOOM ? view : null;
  const deadline = performance.now() + PATH_BUDGET_MS;
  for (const tr of moving) {
    const l = tr.legs[tr.leg];
    if (l.mode === CAR || l.mode === LIFT) continue;
    const d = tr.t1 - tr.t0 || 1;
    const f0 = Math.min(1, Math.max(0, (from - tr.t0) / d));
    const f1 = Math.min(1, Math.max(0, (later - tr.t0) / d));
    if (l.street === undefined && v && (l.mode === WALK || l.mode === BIKE) && performance.now() < deadline
      && Math.max(l.fx, l.tx) > v.w && Math.min(l.fx, l.tx) < v.e && Math.max(l.fy, l.ty) > v.s && Math.min(l.fy, l.ty) < v.n) {
      l.street = walkPath(walkGraph, l.mode === BIKE, l.fx, l.fy, l.tx, l.ty);
    }
    if (l.street) {
      const [x0, y0] = along(l.street, f0);
      const [x1, y1] = along(l.street, f1);
      put(x0, y0, x1, y1);
    } else put(l.fx + (l.tx - l.fx) * f0, l.fy + (l.ty - l.fy) * f0, l.fx + (l.tx - l.fx) * f1, l.fy + (l.ty - l.fy) * f1);
    modes[k++] = l.mode;
  }
  const transitMode = MODES.indexOf('transit');
  // Riders at their platform; those changing lines walk to it from the one they left.
  for (const q of trains.queues.values()) {
    for (const tr of q) {
      if (tr.px === undefined) { const s = net.stops[tr.stop]; tr.px = s.lon; tr.py = s.lat; }
      if (tr.wt0 >= 0 && tr.readyAt > minute) {
        const d = tr.readyAt - tr.wt0;
        const f0 = Math.min(1, Math.max(0, (from - tr.wt0) / d));
        const f1 = Math.min(1, Math.max(0, (later - tr.wt0) / d));
        put(tr.wfx + (tr.px - tr.wfx) * f0, tr.wfy + (tr.py - tr.wfy) * f0, tr.wfx + (tr.px - tr.wfx) * f1, tr.wfy + (tr.py - tr.wfy) * f1);
      } else put(tr.px, tr.py, tr.px, tr.py);
      modes[k++] = transitMode;
    }
  }
  const T = trains.list.length;
  const tpos = new Float32Array(VEHICLE_FLOATS * T);
  const tline = new Uint16Array(T);
  const tload = new Uint8Array(T);
  const tlate = new Uint8Array(T);
  let riding = 0;
  trains.list.forEach((tr, i) => {
    const run = trains.drawnRun(tr, from, later); // waiting at a terminal: the run it ended or is about to start
    const o = VEHICLE_FLOATS * i;
    const a = Math.max(from, run.t0); // a run that began since: from its start
    // A street vehicle's later stops are a forecast that moves as it runs: start each frame where its drawing
    // ended, so a changed forecast never makes it jump.
    const key = `${run.v}:${run.d}:${run.t0}`;
    const m0 = tr.drawnKey === key && from === tr.drawnTo ? tr.drawnM : trains.metresAt(run, a);
    const m1 = trains.metresAt(run, later);
    tpos[o] = run.v;
    tpos[o + 1] = m0;
    tpos[o + 2] = m1;
    // The stops within this frame, so the map holds the vehicle at each for its dwell rather than gliding through
    // (only those between where it is drawn and where it ends).
    let n = trains.stopsBetween(run, a, later, tpos, o + 4, MAX_DRAWN_STOPS);
    let kept = 0;
    for (let s = 0; s < n; s++) {
      const m = tpos[o + 4 + 3 * s + 2];
      if ((m - m0) * (m1 - m) < 0 || (m0 === m1 && m !== m0)) continue;
      if (kept !== s) for (let q = 0; q < 3; q++) tpos[o + 4 + 3 * kept + q] = tpos[o + 4 + 3 * s + q];
      kept++;
    }
    n = kept;
    if (n < MAX_DRAWN_STOPS) tpos[o + 4 + 3 * n] = 2; // the end of the list: a stop past the frame
    Object.assign(tr, { drawnKey: key, drawnTo: later, drawnM: m1 });
    tlate[i] = tr.live && tr.t0 !== Infinity && tr.late > LATE_MIN ? 1 : 0;
    const line = net.services[tr.v].line;
    tline[i] = line;
    tload[i] = Math.min(255, Math.round((255 * tr.riders.length * K) / net.lines[line].cap));
    riding += tr.riders.length;
  });
  const calls = stopCalls();
  postMessage({
    type: 'frame', minute, span, frameMs: FRAME_MS, travelling: (moving.length + waiting + riding) * K, onTransit: (waiting + riding) * K,
    people: { n, pos, modes }, trains: { n: T, pos: tpos, lines: tline, loads: tload, late: tlate }, calls,
    from, later,
  }, [pos.buffer, modes.buffer, tpos.buffer, tline.buffer, tload.buffer, tlate.buffer, calls.buffer]);
}

// People on and off at stops in view since the last frame, summed by platform (a line at a stop): per platform
// [lon, lat, on, off, colour (0xRRGGBB), stop] (real people), the busiest MAX_CALLS. The platform is where the
// line's vehicles stop, so each line of a transfer station has its own numbers. Recording starts when the map is
// zoomed in with the numbers on.
function stopCalls() {
  const want = view && view.calls && view.zoom >= CALL_ZOOM;
  const c = trains.calls;
  trains.calls = want ? [] : null;
  if (!c?.length || !want) return new Float32Array(0);
  const sum = new Map();
  for (let i = 0; i < c.length; i += 5) {
    const sv = net.services[c[i]];
    const dir = sv.dirs[c[i + 1]];
    const s = dir.stops[c[i + 2]];
    const st = net.stops[s];
    if (st.lon < view.w || st.lon > view.e || st.lat < view.s || st.lat > view.n) continue;
    // A rail line's two directions share a platform point; a bus route's are across the street from each other.
    const key = `${sv.line}:${s}:${sv.oneWay ?? ''}`;
    let a = sum.get(key);
    if (!a) {
      const [lon, lat] = pointAt(sv, dir.pos[c[i + 2]]);
      a = [lon, lat, 0, 0, parseInt(net.lines[sv.line].colour.slice(1), 16) || 0, s];
      sum.set(key, a);
    }
    a[2] += c[i + 3];
    a[3] += c[i + 4];
  }
  const top = [...sum.values()].sort((x, y) => y[2] + y[3] - x[2] - x[3]).slice(0, MAX_CALLS);
  const out = new Float32Array(6 * top.length);
  top.forEach((a, i) => out.set([a[0], a[1], a[2] * K, a[3] * K, a[4], a[5]], 6 * i));
  return out;
}

function stats() {
  if (!city) return;
  const onBoard = new Float64Array(net.lines.length);
  for (const tr of trains.list) onBoard[net.services[tr.v].line] += tr.riders.length * K;
  // By line id: an edited line is a new line under the same id, so today's numbers include its old versions.
  const lines = {};
  net.lines.forEach((l, i) => { if (!l.retired) lines[l.id] = { boardings: 0, onBoard: 0, leftBehind: 0, vehicles: 0 }; });
  for (const tr of trains.list) {
    const s = lines[net.lines[net.services[tr.v].line].id];
    if (s) s.vehicles++;
  }
  net.lines.forEach((l, i) => {
    const s = lines[l.id];
    if (!s) return;
    s.boardings += trains.boardings[i];
    s.onBoard += onBoard[i];
    s.leftBehind += trains.leftBehind[i];
  });
  // On-time and bunched: today, and the last 7 days with today.
  const sofar = reliability();
  for (const [id, s] of Object.entries(lines)) {
    const t = sofar[id];
    if (!t) continue;
    const w = { ...t };
    for (const d of week) for (const key of Object.keys(w)) w[key] += d[id]?.[key] ?? 0;
    s.reliability = { today: t, week: w };
  }
  postMessage({
    type: 'stats',
    lines,
    modes: Object.fromEntries(MODES.map((m, i) => [m, modesToday[i]])),
    money: money && { fares: money.fares, trips: money.trips, vehicleHours: hoursByLine() },
  });
}

// Street lines' reliability today by line id: {timed, onTime (timepoint departures), departed, bunched}.
function reliability() {
  const out = {};
  net.lines.forEach((l, i) => {
    if (!trains.timed[i] && !trains.departed[i]) return;
    const o = (out[l.id] ??= { timed: 0, onTime: 0, departed: 0, bunched: 0 });
    o.timed += trains.timed[i];
    o.onTime += trains.onTime[i];
    o.departed += trains.departed[i];
    o.bunched += trains.bunched[i];
  });
  return out;
}

// The traffic signals for the map (in 'ready'): per intersection, a light on the major road and one on the minor
// (none for a pedestrian crossing): pos [x, y (Web Mercator from the anchor), dx, dy (the road's direction, unit,
// east and south)] and
// timing [cycle, green start, green length, 0] (seconds into the cycle from the plan's offset).
function signalsForMap(P) {
  const n = P.C.length;
  const pos = [];
  const timing = [];
  const LOST = 4;
  for (let c = 0; c < n; c++) {
    const x = mercX(P.x[c] / P.kx) - AX;
    const y = mercY(P.y[c] / P.ky) - AY;
    pos.push(x, y, Math.cos(P.majB[c]), -Math.sin(P.majB[c])); // Mercator y runs south
    timing.push(P.C[c], P.off[c], P.gMaj[c], 0);
    if (P.ped[c]) continue;
    pos.push(x, y, Math.cos(P.minB[c]), -Math.sin(P.minB[c]));
    timing.push(P.C[c], P.off[c] + P.gMaj[c] + LOST, P.gMin[c], 0);
  }
  return { n: timing.length / 4, pos: Float32Array.from(pos), timing: Float32Array.from(timing) };
}

// Vehicle-hours by line id (an edited line's old versions count under its id).
function hoursByLine() {
  const out = {};
  net.lines.forEach((l, i) => { if (money.vh[i]) out[l.id] = (out[l.id] ?? 0) + money.vh[i] / 60; });
  return out;
}

function postLedger(day) {
  // Riders and people left on the platform by line id (an edited line's old versions count under its id).
  const lines = {};
  net.lines.forEach((l, i) => {
    const o = (lines[l.id] ??= { boardings: 0, leftBehind: 0 });
    o.boardings += trains.boardings[i] ?? 0;
    o.leftBehind += trains.leftBehind[i] ?? 0;
  });
  // Where along each line people were left behind (feedback after M6): by direction (named for its last stop),
  // the stops in order with how many were first left there; a line's versions and branches merge by name.
  net.services.forEach((s, v) => {
    const o = lines[net.lines[s.line].id];
    if (!o?.leftBehind) return;
    s.dirs.forEach((dir) => {
      const to = net.stops[dir.stops.at(-1)].name;
      o.where ??= [];
      let w = o.where.find((x) => x.to === to);
      if (!w) { w = { to, stops: [] }; o.where.push(w); }
      dir.stops.forEach((st, k) => {
        const n = trains.leftAt[dir.node0 + k] ?? 0;
        if (n <= 0) return;
        const name = net.stops[st].name;
        const e = w.stops.find((x) => x[0] === name);
        if (e) e[1] += n;
        else w.stops.push([name, n, net.stops[st].lon, net.stops[st].lat]);
      });
    });
  });
  postMessage({ type: 'ledger', day, kind: kindOf(day * DAY_MIN), fares: money.fares, trips: money.trips, vehicleHours: hoursByLine(),
    capped: travel.counts.capped((travel.fares ?? normalizeFares()).cap) * K, lines });
}

// The day's finished trips (triplog.js), K people each.
function postTrips(day) {
  const t = tripLog.take();
  const devs = [...devTrips].map(([id, [all, transit]]) => [id, all, transit]);
  devTrips.clear();
  const gates = [];
  if (gateIn) for (let g = 0; 2 * g < gateIn.length; g++) if (gateIn[2 * g] || gateIn[2 * g + 1]) gates.push([g, gateIn[2 * g], gateIn[2 * g + 1]]);
  gateIn = null;
  const events = [...eventTrips].map(([d, [all, transit]]) => [d, all, transit]);
  for (const d of eventTrips.keys()) if (d < day - 1) eventTrips.delete(d);
  postMessage({ type: 'trips', day, kind: kindOf(day * DAY_MIN), k: K, ...t, devs, gates, events },
    [t.from.buffer, t.to.buffer, t.mode.buffer, t.purpose.buffer, t.hour.buffer, t.min.buffer]);
}

function presence() {
  const counts = new Int32Array(city.nz);
  for (let i = 0; i < where.length; i++) if (where[i] >= 0) counts[where[i]] += K;
  postMessage({ type: 'presence', minute, counts }, [counts.buffer]);
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'speed') speed = m.value;
  if (m.type === 'pause') paused = m.value;
  if (m.type === 'settings') setDestMethod(m.dest);
  // Developments' totals (game/developments.js); people move in before the next day is planned.
  if (m.type === 'events') { events = m.events; if (city) city.events = events; }
  if (m.type === 'develop') for (const d of m.devs) pendingDevs.set(d.id, d);
  if (m.type === 'lines' && city) setLines(m.lines, m.suspend ?? []);
  // The city's streetcar lines on the player's timetable (feedback after M6): {lineId: {weekday: [24], …}}; a line
  // left out goes back to its own service. Dispatch reads trips an hour as it goes, so it takes effect at once.
  if (m.type === 'tph' && city) {
    for (const l of net.lines) {
      if (l.player || l.retired) continue;
      if (m.lines[l.id]) { if (!nativeTph.has(l.id)) nativeTph.set(l.id, l.tph); l.tph = m.lines[l.id]; }
      else if (nativeTph.has(l.id)) { l.tph = nativeTph.get(l.id); nativeTph.delete(l.id); }
    }
  }
  if (m.type === 'works') {
    works = m.sites;
    if (roads) applyWorks(roads, works, city.kx, city.ky);
  }
  if (m.type === 'view') view = m;
  // A fare policy: from the next midnight, or at once before the game starts (`now`).
  if (m.type === 'fares') {
    const p = normalizeFares(m.policy);
    if (m.now && !travel?.counts) pendingFares = p;
    else if (m.now) travel.fares = p;
    else pendingFares = p;
  }
  if (m.type === 'stop' && city) {
    const s = net.stopIndex.get(m.id);
    if (s === undefined) postMessage({ type: 'stop', id: m.id, waiting: 0, boardings: 0, lines: [] });
    else {
      postMessage({ type: 'stop', id: m.id, waiting: trains.waitingAt(s), boardings: trains.stopBoardings[s],
        lines: [...new Set(net.stops[s].lines.map((li) => net.lines[li].id))] });
    }
  }
  if (m.type === 'project' && city) project(m);
  // Transit access by zone (land value): light (well under a second in all), so it runs at once in short slices
  // a tick, whatever the game speed.
  if (m.type === 'access' && city && !accessState) {
    accessState = { job: job(accessJob(net, city, city.zones.jobsTotal, walking.zone, m.centres ?? []), accessJobSteps(city), { urgent: true }), deadline: minute };
  }
  if (m.type === 'place' && busGraph) postMessage({ type: 'place', req: m.req, name: placeName(busGraph, m.lon, m.lat, m.bearing) });
  if (m.type === 'route' && busGraph) {
    const r = routeThrough(busGraph, m.waypoints);
    if (r.error) { postMessage({ type: 'route', req: m.req, error: r.error }); return; }
    const removed = m.removed ?? [];
    const added = m.added ?? [];
    const st = routeStops(busGraph, r, railStops, removed, added);
    const dirs = [[r.out, st.out], [r.back, st.back]].map(([d, stops]) => ({ path: d.path, lengthM: d.lengthM, stops, ...roadAlong(busGraph, d) }));
    // End-to-end minutes each way on a weekday, per service period, in the traffic learned so far.
    const runMin = SERVICE_PERIODS.map((_, p) => dirs.map((d) => (d.stops.length < 2 ? 0
      : roadRunMinutes(net, 'bus', { edges: d.edges, ends: d.ends, stopAt: d.stops.map((x) => x.m) }, 'weekday', p))));
    postMessage({ type: 'route', req: m.req, wpAt: r.out.wpAt, choices: st.choices, count: st.count, removed, added, dirs, runMin });
  }

};

boot().catch((err) => postMessage({ type: 'error', message: err.message }));
