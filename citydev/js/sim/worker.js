// The simulation worker (SPEC §11): owns the clock, the people and the trains. The main thread only draws.
//
// Messages in:  {type: 'speed', value}  ·  {type: 'pause', value}
//               {type: 'route', req, waypoints, removed, added}  (a bus route through these [lon, lat] points
//                for the route tool, with the stop keys the player removed and junction ids added)
//               {type: 'refit', routes: [{id, dirs, removed, added, broken}]}  (your bus routes, found again on the
//                streets as they are now: busroutes.js refit)
//               {type: 'place', req, lon, lat, bearing}  (a name for a new station there: the cross street)
//               {type: 'stop', id}  (live numbers for a stop's panel)
//               {type: 'vehicle', id}  (what a vehicle is doing, for its panel: vehicleInfo)
//               {type: 'view', w, s, e, n, zoom, calls}  (what the map shows: walkers and cyclists there follow
//                streets; with `calls`, the frames carry people getting on and off at stops there)
//               {type: 'fares', policy, now}  (the fare policy, fares.js: from the next midnight, or at once with
//                `now`, as at load)
//               {type: 'lines', lines, suspend}  (the player's lines, all of them, in rail.json's line format plus
//                `stops`: definitions of stops not in rail.json, and the city lines closed for works (their
//                open pieces are among `lines`); `names`: city stations renamed, {id: name}; takes effect at once, see
//                setPlayerLines)
//               {type: 'works', sites: [[lon, lat, metres, factor]…]}  (construction sites: simulated roads within
//                that distance keep that share of their capacity, from the next car assignment; roads.js)
//               {type: 'events', events}  (big events: [{day, lon, lat, zone, start, end, fans}], trips.js; a day's
//                fans are planned the evening before)
//               {type: 'bikeShare', list}  (your bike share stations; 'shareUse': their rides; 'shareCover', req, list:
//                who lives and works near these)
//               {type: 'settings', dest, frames}  (frames: motion updates a second, 20, 10 or 5; dest: how people weigh where to go, 'time' or 'logsum', or 'distance' as
//                before them (tests): from the next day planned; travel.js destCost)
//               {type: 'kept', rows: [[key, value]]}  (every 'keep' piece saved, back as the game loads)
//               {type: 'skimmer', port}  (to skimworker.js, for the road jobs; null: gone)
// Messages out: {type: 'ready', anchor, ...}
//               {type: 'keep', key, value}  (what the city has learned, a piece to save as each period ends)
//               {type: 'frame', minute, span, people: {n, pos, modes}, trains: {n, pos, lines, loads},
//                travelling, onTransit}  (5–20×/s while running, Settings; one last one on pause). For people `pos` holds
//                where each was a frame ago and is now (x0, y0, x1, y1), in Web Mercator units relative to
//                `anchor`; for trains (path row, metres a frame ago and now, 0, and up to VEHICLE_PIECES pieces of
//                motion: putPieces),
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
//               {type: 'vehicle', id, ...}  (vehicleInfo; {id, gone} once it is back at the depot)
//               {type: 'laneShares', rows: [[route id, share of it in bus lanes]]}  (with every refit)
//               {type: 'refit', rows}  (the routes that changed: {id, dirs, count, runMin}, {id, error} with no way
//                round, or {id, ok: true} for one sent as broken that runs again as it was)
//               {type: 'transitWays', ways, tracks: [[city edge, line ids]]}  (tracks: streets with rails in them)
//               {type: 'route', req, dirs: [{path, lengthM, stops, edges, ends}] (outbound, inbound), wpAt, choices,
//                count, removed, added, runMin} or {type: 'route', req, error}  (runMin: weekday minutes end to
//                end, [out, back] per service period)  (wpAt: each waypoint's index into the outbound path;
//                choices: junctions where a stop may go; count: stops, a pair across a divided road counting once)
//               {type: 'network', lines, rows, paths, pathRows}  (after an edit: every line, retired ones
//                flagged, and the path rows of new services to add to the GPU texture)
//               {type: 'traffic', period, kind, ratios}  (each period: how much slower than free flow each
//                simulated street is expected to be, 0..255 = 1×..6×, in the order of `trafficEdges` in `ready`)
//               {type: 'cars', ways (carflows.js carWays, when the streets are new), vph, slow}  (once asked for with
//                {type: 'cars'}, then each period: cars an hour and slowdown on each way, for the cars drawn, map/cars.js)

import { buildPopulation, CATEGORIES, K, ROLES } from './population.js';
import { planDay, planDaySteps } from './trips.js';
import { accessJob, accessJobSteps } from './access.js';
import { demolish, develop, makeGrowth, underLot } from './growth.js';
import { applyGrades, applyPriority, busStretchMinutes, calledNow, carPriority, lineRunMinutes, freeAt, phaseOf, roadSignals, signalDelays } from './transit.js';
import { inForce, laneFree, laneState } from './buslanes.js';
import { attachRoads, buildNetwork, cityLegMin, computePaths, headway, LATE_MIN, ownWay, roadFwd, signalPlan, kindOf, pathJob, pathJobSteps, pathSearch, zoneTransitJob, pointAt, roadRunMinutes, SERVICE_PERIODS,
  servicePeriodOf, nameStations, setPlayerLines, setWalkDetours, stopsNear, Trains, walkMetres, walkWeights, WALK_M_PER_MIN, WEIGHT } from './transit.js';
import { buildWalkGraph, decodeDetours, FAR_M, walkDetourJob } from './walk.js';
import { chooseTrip, destCost, KNOBS, linkShare, MODES, setBikeParks, setBikeShare, setHubStops, setLots, setParking, setUpTravel, transitFrom } from './travel.js';
import { applyWorks, arcFlows, bikeJob, buildRoads, decodeSlowdown, edgeRatios, enterArcs, Flows, freightFlows, inRing, laneArcs, packFlows, PERIODS, periodOf, remapTimes, roadFigures, roadsKey, skimJob, skimRoads, stretchMinutes,
  tollArcs, trucksPer, worstStretches, unpackFlows } from './roads.js';
import { CLEARED, edgeCoords, withPlayerStreets } from './playerstreets.js';
import { carWays } from './carflows.js';
import { outerAt, TrackSides } from '../map/tracksides.js';
import { mulberry32 } from './rng.js';
import { buildBusGraph, withOutside, placeName, refit, roadAlong, routeStops, routeThrough, streetPath, turnaround, waypointMetres } from './busroutes.js';
import { along, buildStreetPaths, sideAlong, streetPath as walkPath } from './streetpaths.js';
import { normalizeFares, TripCounts } from './fares.js';
import { TripLog } from './triplog.js';
import { dateOf, DAY_MIN, GAME_SECONDS_PER_SECOND, START_MINUTE } from './calendar.js';

const TICK_MS = 50;
// How often moving people and trains are sent to the map (the GPU moves them between): every tick, or every 2nd
// or 4th (Settings → Motion updates: 20, 10 or 5 a second). Sent from the tick, so each frame covers whole ticks.
let frameTicks = 1;
let ticksSinceFrame = 0;
const STATS_MS = 1000;
const SEED = 1;
const PLAN_AHEAD_MIN = 360; // start planning tomorrow this long before midnight, a slice each tick
const MAX_SLICE_MS = 12; // background jobs take what they need each tick to finish in time, up to this
const SENT_WAIT_MS = 20e3; // a job sent to the second worker and not back by then is run here
const JOB_LATE_MIN = 60; // an urgent job still not done after this many game minutes is finished at once
const GIVE_UP_MIN = 45; // riders waiting longer than this for a train find another way
const BIKE_DEADLINE_MIN = 120; // bike times, built after loading and when your streets or winter clearing change, are ready this long after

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
const VEHICLE_PIECES = 10; // pieces of motion drawn per vehicle per frame (map/movers.js reads this layout)
const VEHICLE_FLOATS = 44; // per vehicle: path row, metres at the frame's start and end, to the side; then the pieces, 4 each
const MAX_PIECES = 10; // straight pieces a walker's frame is drawn in, along its street path
let week = []; // the last 7 days' reliability by line id (reliability()), newest first
// The last 24 hours (the Lines table's, 2026-12-14; every live figure's since 2026-12-19, player's ask: not since
// midnight): a bucket a game hour, newest (still open) first. By line index: riders and people left behind (b, l),
// minutes of vehicles, riders on board and their room (veh, on, cap), in-city vehicle-minutes (vh, for money), and
// street lines' timepoint departures and those on time, stop departures and those bunched (timed, onTime, departed,
// bunched). By route stop: people boarding (sb), of them those starting out from a development (sf), and those getting off for
// one (st). And fares and paid trips.
// Saved with the day (packHours), so a reload keeps them. The day's own counts (trains, money) stay for the books.
let hours = [];
let counted = null; // the day's counters in trains as last put into a bucket, by bucket key
const LINE_KEYS = ['b', 'l', 'veh', 'on', 'cap', 'vh', 'timed', 'onTime', 'departed', 'bunched'];
const STOP_KEYS = ['sb', 'sf', 'st'];
// Bucket keys taken from the day's counters in trains (the rest are added in as they happen).
const COUNTED = { b: 'boardings', l: 'leftBehind', timed: 'timed', onTime: 'onTime', departed: 'departed', bunched: 'bunched',
  sb: 'stopOn', sf: 'devOn', st: 'devOff' };
const growTo = (a, n) => { if (a.length >= n) return a; const b = new Float64Array(n); b.set(a); return b; };
function sizeHour(H) {
  for (const k of LINE_KEYS) H[k] = growTo(H[k], net.lines.length);
  for (const k of STOP_KEYS) H[k] = growTo(H[k], net.routeStops);
}
function newHour(hour) {
  const H = { hour, mins: 0, fares: 0, trips: 0, ...Object.fromEntries(STREAMS.map((s) => [s, 0])), packed: null };
  for (const k of [...LINE_KEYS, ...STOP_KEYS]) H[k] = new Float64Array(0);
  sizeHour(H);
  return H;
}
// What the day's counters gained since they were last counted, into the open hour.
function countRiders() {
  const H = hours[0];
  if (!H) return;
  sizeHour(H);
  counted ??= {};
  for (const [k, src] of Object.entries(COUNTED)) {
    const a = trains[src];
    const c = (counted[k] = growTo(counted[k] ?? new Float64Array(0), a.length));
    const h = H[k];
    const n = Math.min(a.length, h.length);
    for (let i = 0; i < n; i++) {
      if (a[i] === c[i]) continue;
      if (a[i] > c[i]) h[i] += a[i] - c[i];
      c[i] = a[i];
    }
  }
}
// A bucket key's total over the last 24 hours at index i, and the hours the buckets cover (24, or fewer when the
// game opened with nothing saved).
function sum24(k, i) {
  let s = 0;
  for (const H of hours) s += H[k][i] ?? 0;
  return s;
}
// The last 24 hours at each stop, by stop index: [boarded, from developments, to developments]; lines: only on these (a Set of
// ids), or null for every line.
function stopTotals(lines = null) {
  const at = new Map();
  for (const sv of net.services) {
    if (lines && !lines.has(net.lines[sv.line].id)) continue;
    for (const dir of sv.dirs) {
      dir.stops.forEach((s, k) => {
        if (!at.has(s)) at.set(s, [0, 0, 0]);
        STOP_KEYS.forEach((key, j) => { at.get(s)[j] += sum24(key, dir.node0 + k); });
      });
    }
  }
  return at;
}
const span24 = () => hours.reduce((a, H) => a + H.mins, 0) / 60;
// The buckets by line and stop id, for saving (indices change with the network across a reload); a closed bucket
// is packed once.
function packHours() {
  return hours.map((H, k) => {
    if (k > 0 && H.packed) return H.packed;
    const lineAt = new Map();
    const lv = [];
    const lineRow = (id) => {
      let j = lineAt.get(id);
      if (j === undefined) { j = lineAt.size; lineAt.set(id, j); for (const _ of LINE_KEYS) lv.push(0); }
      return j;
    };
    net.lines.forEach((l, i) => {
      if (!LINE_KEYS.some((key) => H[key][i])) return;
      const j = lineRow(l.id);
      LINE_KEYS.forEach((key, q) => { lv[j * LINE_KEYS.length + q] += H[key][i] ?? 0; });
    });
    const stopAt = new Map();
    const sp = []; // the line and the stop of each row of sv
    const sv = [];
    for (const v of net.services) {
      for (const dir of v.dirs) {
        dir.stops.forEach((s, i) => {
          const x = STOP_KEYS.map((key) => H[key][dir.node0 + i] ?? 0);
          if (!x.some(Boolean)) return;
          const id = net.stops[s].id;
          if (!stopAt.has(id)) stopAt.set(id, stopAt.size);
          sp.push(lineRow(net.lines[v.line].id), stopAt.get(id));
          sv.push(...x);
        });
      }
    }
    const p = { hour: H.hour, mins: H.mins, fares: H.fares, trips: H.trips, ...Object.fromEntries(STREAMS.map((s) => [s, H[s]])), lines: [...lineAt.keys()], lv: Float32Array.from(lv),
      stops: [...stopAt.keys()], sp: Uint16Array.from(sp), sv: Float32Array.from(sv) };
    if (k > 0) H.packed = p;
    return p;
  });
}
// Saved buckets back in (those within 24 hours of now), added to any the game has counted since it opened.
let pendingHours = null; // sent before the city was ready
let savedHours = []; // as saved, for the lines that open after them (restoreLines)
function restoreHours(saved) {
  const now = Math.floor(minute / 60);
  savedHours = saved.filter((p) => p.hour <= now && p.hour > now - 24);
  for (const p of savedHours) {
    let H = hours.find((x) => x.hour === p.hour);
    if (!H) { H = newHour(p.hour); hours.push(H); }
    H.mins = Math.min(60, H.mins + p.mins);
    H.fares += p.fares;
    H.trips += p.trips;
    for (const s of STREAMS) H[s] += p[s] ?? 0;
    p.placed = new Set(); // lines put back, and rows of sp
    p.stopped = new Uint8Array((p.sp?.length ?? 0) / 2);
  }
  hours.sort((a, b) => b.hour - a.hour);
  hours.length = Math.min(hours.length, 24);
  restoreLines();
}
// The saved hours' riders by line and stop, each once: at once for the city's lines, and for the player's lines and added stations
// as they come.
function restoreLines() {
  if (!savedHours.length) return;
  const lineIdx = new Map();
  net.lines.forEach((l, i) => { if (!l.retired) lineIdx.set(l.id, i); });
  const nodeAt = new Map(); // line and stop -> a route stop of theirs
  for (const v of net.services) {
    if (v.retired) continue;
    for (const dir of v.dirs) dir.stops.forEach((s, k) => nodeAt.set(`${net.lines[v.line].id}|${net.stops[s].id}`, dir.node0 + k));
  }
  for (const p of savedHours) {
    const H = hours.find((x) => x.hour === p.hour);
    const fresh = new Set(p.lines.filter((id) => lineIdx.has(id) && !p.placed.has(id)));
    if (!H) continue;
    sizeHour(H);
    H.packed = null;
    p.lines.forEach((id, j) => {
      if (fresh.has(id)) LINE_KEYS.forEach((key, q) => { H[key][lineIdx.get(id)] += p.lv[j * LINE_KEYS.length + q]; });
    });
    p.stopped.forEach((done, j) => {
      const node = done ? undefined : nodeAt.get(`${p.lines[p.sp[2 * j]]}|${p.stops[p.sp[2 * j + 1]]}`);
      if (node === undefined) return;
      STOP_KEYS.forEach((key, q) => { H[key][node] += p.sv[j * STOP_KEYS.length + q]; });
      p.stopped[j] = 1;
    });
    for (const id of fresh) p.placed.add(id);
  }
}
let drawnTo = null; // game minute the map's drawing reaches at the end of the last frame
let drawnAt = null; // the same, kept while paused
// Vehicles coming out of the depot fade in at the terminal, and those going back fade out where they were last
// drawn, over FADE_MS of real time (the trip to and from the depot isn't simulated).
const FADE_MS = 600;
let shownVehicles = new Set(); // the vehicles in the last frame
let leaving = []; // vehicles gone back to the depot, fading out: {v, m, line, until (ms)}
let doneLegs = []; // walk and bike legs finished since the last frame: {l, t0, t1}
let streetsData = null;
let trackGraph = null; // every street both ways, for matching streetcar and LRT track
let travel;
let trains;
let paths = null; // transit path costs for the current service period
let zoneJob = null; // midday transit costs between zones, for choosing where to go (travel.js destCost)
let destMethod = 'time'; // how people weigh where to go: 'time' or 'logsum' (Settings)
let transitOcc = null; // the current service period: {start, end, kind, period}
let transitJob = null; // path costs being built: a job with {occ, version, urgent}
let rng;
let minute = START_MINUTE;
// The saved game clock (main.js 'clock'), which the city is built at: the game goes on where it was left.
let clockSet;
const clockKnown = new Promise((resolve) => { clockSet = resolve; });
// Streets you built and opened (playerstreets.js), sent by the game before the street graph is built and again as
// each one opens.
let playerStreets = [];
let streetsSet;
const streetsKnown = new Promise((resolve) => { streetsSet = resolve; });
let outsideData = null;
let signalsData = null;
let gatewaysData = null;
let booted = false;
let speed = 1;
let paused = false;
const batches = []; // planned days: {day, trips, next}
let planning = null; // tomorrow's plan in progress: a job with {day}
let frozen = false; // the last frame before a pause has been sent
let moving = []; // trips on a walk, bike or car leg
let money = null; // today so far: {fares, trips, share (bike share rides), vh (vehicle-minutes by line index)}
const STREAMS = ['share', 'charge', 'levy', 'park']; // bike share's rides; your congestion charge, parking levy and park-and-ride fees, dollars
const newMoney = () => ({ fares: 0, trips: 0, ...Object.fromEntries(STREAMS.map((s) => [s, 0])), vh: new Float64Array(net?.lines.length ?? 0) });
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
const devDoors = new Set(); // every development's door: a trip from or to one counts at its stations
const devTrips = new Map();
const eventTrips = new Map(); // event day -> [fans' trips, by transit] (agents; trips home can end after midnight)
let gateIn = null; // people entering the city today by gateway crossed: [car or lift, transit] each (contracts)
const TRANSIT_MODE = MODES.indexOf('transit');
const WORK_PURPOSE = 1; // trips.js PURPOSES
let pendingFares = null; // a fare policy waiting for midnight (SPEC §8.1)
let lastMinute = START_MINUTE; // for vehicle-hours
let modesToday = new Float64Array(MODES.length);
// The day so far, saved by the game (main.js, IndexedDB) so a reload mid-day carries on with it (player's report,
// 2026-12-17: contracts skipped the day): its trips for contracts, fares and the lines' riders, crowding and hours.
// The lines' part is kept by line id (the network is rebuilt on load) and added to the day's ledger.
let restored = null; // {day, lines: {id: {boardings, leftBehind, vh}}}
let pendingRestore = null; // sent before the city was ready
// Roads: learned car times per kind of day and period, last occurrence's car flows, this occurrence's.
let roads;
let works = []; // construction sites closing road lanes (the 'works' message)
const learned = new Map(); // 'weekday:0' -> arc minutes
const learnedEpoch = new Map(); // 'weekday:0' -> times learned so far (transit timetables follow it)
const ratioCache = new Map(); // 'weekday:0' -> {epoch, ratio per street edge}
const transitCache = new Map(); // 'weekday:0:bus' -> {epoch, F, B}: the same each way, 1 where a bus lane frees it
let lanes = null; // bus lanes and transit-only streets, the city's and yours (buslanes.js laneState)
let laneEpoch = 0; // changes when lanes or signal priority change (bus and streetcar timetables follow it)
const learnedFrom = new Map(); // 'weekday:0' -> {start, times}: the times this occurrence (or the next) learned from, for making its job again
let tolledStart = null; // the occurrence whose truck tolls are in the ledger
function setLearned(key, times) {
  learned.set(key, times);
  learnedEpoch.set(key, (learnedEpoch.get(key) ?? 0) + 1);
}
const lastFlows = new Map();
let flows = null;

// What the city has learned, saved with the game a piece at a time as each period ends ('keep' messages; a reload
// used to forget it, and the day after had twice the people left behind): the roads' times and the trips they come
// from, the days' road figures, and how full riders expect the vehicles to be.
let kept = null; // as saved, piece -> value ('kept' message), until the first transit period ends
const keep = (key, value) => postMessage({ type: 'keep', key, value });
const keepTimes = (key) => keep(`times:${key}`, { roads: roadsKey(roads), times: learned.get(key), from: learnedFrom.get(key) });
const keepFlows = (key) => keep(`flows:${key}`, packFlows(lastFlows.get(key)));
function restoreRoads() {
  for (const [k, v] of kept ?? []) {
    const [what, key] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
    if (what === 'times' && v.roads === roadsKey(roads)) {
      setLearned(key, v.times);
      if (v.from) learnedFrom.set(key, v.from);
    } else if (what === 'flows') {
      lastFlows.set(key, unpackFlows(roads.Z, v));
    } else if (what === 'loads' && v.roads === roadsKey(roads)) {
      if (!loads.has(key)) loads.set(key, { volume: v.volume, trucks: v.trucks });
    } else if (what === 'roadDays') for (const [d, x] of v) if (!roadDays.has(d)) roadDays.set(d, x);
  }
}
// Each route stop in service with a name that holds from one load to the next.
function eachRouteStop(f) {
  for (const l of net.lines) {
    if (l.retired) continue;
    l.services.forEach((v, i) => net.services[v].dirs.forEach((dir, d) => dir.stops.forEach((s, k) => f(`${l.key ?? l.id}|${i}|${d}|${k}|${net.stops[s].id}`, dir.node0 + k))));
  }
}
function keepCrowd(key) {
  const c = net.crowd.get(key);
  const at = [];
  const load = [];
  const left = [];
  eachRouteStop((name, n) => { if (c.load[n] || c.left[n]) { at.push(name); load.push(c.load[n]); left.push(c.left[n]); } });
  keep(`crowd:${key}`, { days: c.days, at, load: Float32Array.from(load), left: Float32Array.from(left) });
}
// (again as each of the player's lines comes)
function restoreCrowd() {
  const saved = [...(kept ?? [])].filter(([k]) => k.startsWith('crowd:'));
  if (!saved.length) return;
  const nodeAt = new Map();
  eachRouteStop((name, n) => nodeAt.set(name, n));
  net.crowd ??= new Map();
  for (const [k, v] of saved) {
    const c = { load: new Float32Array(net.routeStops), left: new Float32Array(net.routeStops), days: v.days };
    v.at.forEach((name, i) => {
      const n = nodeAt.get(name);
      if (n !== undefined) { c.load[n] = v.load[i]; c.left[n] = v.left[i]; }
    });
    net.crowd.set(k.slice(6), c);
  }
}
let occurrence = null; // {start, end, key, period, kind}
let roadJob = null; // a job with {occ}
let bikeJobState = null;
let bikeDeadline = 0;
let bikeStreets = null; // the streets bikes ride (with yours and those outside: the lanes' edges)
let winterClearing = false; // protected lanes and trails cleared of snow (finance setting)
let bikeShareList = null; // your bike share stations: [{id, lon, lat, docks}] (travel.js setBikeShare); until sent, the city's
let shareRestored = null; // the day's counts so far at each, saved with the game
let areas = []; // your congestion charge and parking levy areas ('pricing' message; roads.js tollArcs)
let parkSupply = null; // parking spaces now as a share of the start's, by zone (travel.js setParking)
let lotList = []; // your open park-and-ride lots (travel.js setLots)
let freight = null; // trucks' trips (roads.js freightFlows), when the setting has them make their own
let freightOn = false;
let parked = null; // cars parked today, by zone: [for work, for a shorter stop] (people × 1 a car)…
let parkedDay = null; // …and over the last whole weekday
const loads = new Map(); // 'weekday:0' -> {volume, trucks}: vehicles on each arc when its times were last made
let bikeParkList = []; // your bike parking: [{lon, lat, stop}] (travel.js setBikeParks)
let walking = null; // how much walking counts, by zone (transit.js walkWeights)
let growth = null; // developments' buildings and who has moved in (growth.js)
const pendingDevs = new Map(); // development id → its latest totals, applied before the next day is planned
let accessState = null; // transit access by zone, for land value (access.js), when asked: {job, deadline}
let bootMinute = START_MINUTE;
let busGraph = null; // streets buses may use, for the route tool
let railStops = []; // rail stations and streetcar stops, where bus routes get a shared stop
let cityRailStops = []; // of them, the city's own (the rest: stations the player built, sent with 'lines')
let walkGraph = null; // streets for drawing walkers and cyclists
let pathsData = null; // footpaths (paths.json), for walking on the street network (walk.js)
let walkBase = null; // walking detours by zone on the city's own streets and paths (walk.json)
let walkDetours = null; // and with yours
let view = null; // {w, s, e, n, zoom}, from the map

// A background job: a generator run a few steps a tick, paced to end by its deadline (game minute) with time to
// spare: each tick earns the steps it needs, and runs them while it is under MAX_SLICE_MS. `now` finishes it;
// an `urgent` job takes a full slice every tick whatever the speed, and is finished at once if it's still not done
// JOB_LATE_MIN (or its own `late`) later. (Big networks at high speeds: a period used to end first and its job was thrown away, every
// period, so riders never learned of the lines at all.)
const job = (steps, total, extra) => ({ steps, total, done: 0, credit: 0, result: undefined, ...extra });
function runJob(j, deadline, now = false) {
  if (j.result !== undefined) return true;
  if (j.sent && !now) { // (the second worker has it; run here if that one is gone)
    if (skimmer && performance.now() - j.sentAt < SENT_WAIT_MS) return false;
    j.sent = 0;
  }
  if (j.urgent) {
    j.credit = Infinity;
    j.urgentAt ??= minute;
    if (minute - j.urgentAt > (j.late ?? JOB_LATE_MIN)) now = true;
  } else if (!now) {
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
  const [zones, buildings, gateways, rail, streets, bikeshare, signals, outside, track, streetTrack, footpaths, walk, pace] = await Promise.all(
    ['zones.json', 'buildings.json', 'gateways.json', 'rail.json', 'streets.json', 'bikeshare.json', 'signals.json', 'outside.json',
      'track.json', 'streettrack.json', 'paths.json', 'walk.json', 'pace.json'].map(data));
  paceData = pace;
  pathsData = footpaths;
  sideTrack = streetTrack;
  markStreetLegs(rail, track);
  minute = (await clockKnown) ?? START_MINUTE;
  await streetsKnown;
  outsideData = outside;
  signalsData = signals;
  gatewaysData = gateways.gateways;
  // Buses may run past the boundary to a hub, and on your streets.
  const busStreets = withPlayerStreets(withOutside(streets, outside), playerStreets);
  city = buildPopulation(zones, buildings, gateways, SEED);
  city.events = events;
  walking = walkWeights(city);
  if (walk?.zones === city.nz && walk.streets === streets.nodes.length / 2 && footpaths?.streets === walk.streets) walkBase = decodeDetours(walk.detour);
  else console.warn('walk.json missing or built for other streets: walks are the straight line × 1.3');
  streetsData = streets;
  useWalkStreets();
  calmWalks(busStreets);
  net = buildNetwork(rail, city.kx, city.ky, walking.at);
  railData = rail;
  roads = buildRoads(playerStreets.length ? busStreets : streets, city, gateways.gateways);
  applyWorks(roads, works, city.kx, city.ky);
  busGraph = buildBusGraph(busStreets, city.kx, city.ky);
  trackGraph = buildBusGraph(streets, city.kx, city.ky, false); // track ignores one-way rules
  railStops = cityRailStops = [...rail.stations.filter((s) => s.inCity !== false),
    ...rail.stops.filter((s) => s.id.startsWith('SC')).map((s) => ({ ...s, streetcar: true }))];
  // Congestion learned offline (pipeline/warm_traffic.mjs), if it was built for this street graph.
  const warm = await data('traffic.json').catch(() => null);
  // (with streets of yours, learned for the city's own and carried over)
  const cityRoads = playerStreets.length ? buildRoads(streets, city, gateways.gateways) : roads;
  if (warm?.roads === roadsKey(cityRoads)) {
    for (const [key, b64] of Object.entries(warm.slowdown)) {
      const t = decodeSlowdown(cityRoads, b64);
      setLearned(key, cityRoads === roads ? t : remapTimes(cityRoads, t, roads));
    }
  } else console.warn('traffic.json missing or built for another street graph: roads start at free flow');
  restoreRoads();
  // Streetcars and buses run at the congested road speed of the streets they use.
  net.streets = streetsOf(busStreets);
  net.signals = signalPlan(busStreets, signals, city.kx, city.ky);
  applyGrades(net.signals, busStreets, playerStreets.filter((s) => s.type === 'grade'));
  applyPriority(net.signals, busStreets, playerStreets.filter((s) => s.type === 'priority'));
  lanes = laneState(busStreets.edges, playerStreets, busStreets.origin);
  net.roadRatio = roadRatio;
  net.transitRatio = transitRatio;
  attachRoads(net, streetRoads());
  refreshPriority();
  transitOcc = transitAt(minute);
  restoreCrowd();
  startTransitJob(transitOcc);
  runJob(transitJob, 0, true);
  paths = transitJob.result;
  transitJob = null;
  travel = setUpTravel(city, net, busStreets.hubs ?? []);
  bikeShareList ??= bikeshare.stations.map((s, k) => ({ id: `B${k}`, lon: s[1], lat: s[2], docks: s[3] }));
  setBikeShare(travel, bikeShareList);
  setHubStops(travel);
  setBikeParks(travel, bikeParkList);
  setLots(travel, lotList);
  setParking(travel, parkSupply);
  setLevy();
  parked = new Float64Array(2 * city.nz);
  if (freightOn) freight = freightFlows(roads, city.zones, city.gateways);
  travel.Z = roads.Z;
  // Where to go, from the first day: midday transit between zones, rebuilt each midday after (usePaths).
  const steps = zoneTransitJob(net, computePaths(net, kindOf(minute), 2), city.zx, city.zy);
  let r = steps.next();
  while (!r.done) r = steps.next();
  travel.transitZone = r.value;
  setDestMethod(destMethod);
  bootMinute = minute;
  bikeStreets = busStreets;
  startBikeJob();
  // Car times for the period the game opens in, at once; later periods are built in the background.
  occurrence = occurrenceAt(minute);
  flows = new Flows(roads.Z);
  startRoadJob(occurrence, true);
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
  travel.day = today;
  money = newMoney();
  if (pendingRestore) { restoreDay(pendingRestore); pendingRestore = null; }
  if (pendingHours) { restoreHours(pendingHours); pendingHours = null; }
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
    playerFrom: busStreets.playerFrom ?? busStreets.edges.a.length,
    playerGeom: playerGeom(busStreets),
    signals: signalsForMap(net.signals),
    minute,
  });
  postTraffic();
  postTransitWays();
  booted = true;
  if (refitWaiting) refitRoutes(refitWaiting);
  refitWaiting = null;
  setInterval(tick, TICK_MS);
  setInterval(() => { if (paused) frame(); }, 250); // one last frame on pause (frame() sends it once)
  setInterval(stats, STATS_MS);
}

const pendingDemos = new Map(); // buildings you demolished, emptied with the next (growth.js demolish)
// Move people into developments (growth.js): between days' plans, so no plan holds stale building arrays. Tells
// the game how each zone's residents and jobs changed.
function applyDevs() {
  if (!pendingDevs.size && !pendingDemos.size) return;
  const A = city.agents;
  const zones = new Map();
  const cleared = [];
  for (const d of [...pendingDevs.values(), ...pendingDemos.values()]) {
    const r = pendingDemos.has(d.id) ? demolish(growth, city, d) : develop(growth, city, d);
    if (r.cleared) cleared.push([d.id, r.cleared.res, r.cleared.jobs, r.cleared.buildings]);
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
  pendingDemos.clear();
  if (travel && zones.size) setParking(travel, parkSupply); // (more jobs want more parking)
  for (const [id, s] of growth.devs) {
    devDoors.add(doorKey(city.blon[s.b], city.blat[s.b]));
    if (s.use === 'school') visitOf.set(doorKey(city.blon[s.b], city.blat[s.b]), id);
    else devOfB.set(s.b, id);
  }
  if (zones.size || cleared.length) postMessage({ type: 'developed', zones: [...zones].map(([z, [r, j]]) => [z, r, j]), agents: A.n, cleared });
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
  const n = busGraph.streets.edges.a.length;
  const ratio = hit?.ratio ?? new Float32Array(n);
  const F = hit?.F ?? new Float32Array(n);
  const B = hit?.B ?? new Float32Array(n);
  ratio.fill(1);
  F.fill(1);
  B.fill(1);
  for (const k of roads.simEdges) {
    const arcs = roads.edgeArcs.get(k);
    let sum = 0;
    const s = [0, 0];
    const c = [0, 0];
    for (const a of arcs) {
      const r = times[a] / roads.t0[a];
      sum += r;
      const w = roads.arcFwd[a][roads.arcEdges[a].indexOf(k)] ? 0 : 1;
      s[w] += r;
      c[w]++;
    }
    ratio[k] = sum / arcs.length;
    F[k] = c[0] ? s[0] / c[0] : ratio[k]; // (each way: its own arcs, else the mean)
    B[k] = c[1] ? s[1] / c[1] : ratio[k];
  }
  // A street (the city's or yours) split by a junction of yours: the pieces are driven, routes that name the whole go
  // at their pace.
  const whole = busGraph.streets.whole;
  if (whole) {
    const sum = new Map();
    for (const k of roads.simEdges) {
      const o = whole[k];
      if (o < 0) continue;
      const [t, f, b, m] = sum.get(o) ?? [0, 0, 0, 0];
      sum.set(o, [t + ratio[k], f + F[k], b + B[k], m + 1]);
    }
    for (const [o, [t, f, b, m]] of sum) { ratio[o] = t / m; F[o] = f / m; B[o] = b / m; }
  }
  const r = { epoch, ratio, F, B };
  ratioCache.set(key, r);
  return r;
}

// The slowdown each way along each street edge for buses (mode 'bus') or streetcars and LRT in a kind of day and road
// period: the roads' (roadRatio), except where a bus lane in force frees them (1). {epoch, F, B, own (by way, 1 where rails have the lane)}, or null before
// anything is known and with no lanes.
function transitRatio(kind, period, mode) {
  const bus = mode === 'bus';
  const key = `${kind}:${period}:${bus ? 'bus' : 'rail'}`;
  const rr = roadRatio(kind, period);
  const epoch = `${rr?.epoch ?? 0}:${laneEpoch}`;
  const hit = transitCache.get(key);
  if (hit && hit.epoch === epoch) return hit;
  if (!rr && !lanes?.n) return null;
  const n = busGraph.streets.edges.a.length;
  const F = rr ? Float32Array.from(rr.F) : new Float32Array(n).fill(1);
  const B = rr ? Float32Array.from(rr.B) : new Float32Array(n).fill(1);
  const own = bus ? null : new Uint8Array(2 * n);
  if (lanes?.n) {
    for (let k = 0; k < Math.min(n, lanes.only.length); k++) {
      if (laneFree(lanes, k, true, bus, kind, period)) { F[k] = 1; if (own) own[2 * k] = 1; }
      if (laneFree(lanes, k, false, bus, kind, period)) { B[k] = 1; if (own) own[2 * k + 1] = 1; }
    }
  }
  const r = { epoch, F, B, own, period };
  transitCache.set(key, r);
  return r;
}

// Signal priority's cost to other traffic depends on how many buses and streetcars call for it: worked out again when
// lines, lanes or streets change, with the signal waits of cars and of the lines along the streets.
function refreshPriority() {
  carPriority(net);
  for (const sv of net.services) if (sv.road) delete sv.road.sig;
  roads.sig = signalDelays(roads, net.signals);
  laneEpoch++;
}

// The streets each streetcar service runs along, matched through its stops (a service whose street route strays
// far from its track keeps its fixed timetable): Map service -> road.
function streetRoads() {
  const out = new Map();
  let strayed = 0;
  net.services.forEach((sv, v) => {
    const mode = net.lines[sv.line].mode;
    if (mode !== 'streetcar' && !(mode === 'lrt' && sv.street)) return;
    const dir = sv.dirs[0];
    const r = matchStreets(dir.stops.map((s) => [net.stops[s].lon, net.stops[s].lat]), dir.pos, sv.street);
    if (r) out.set(v, r); else strayed++;
  });
  if (strayed) console.warn(`${strayed} streetcar or LRT services keep fixed timetables (no matching street route)`);
  return out;
}

// The streets under stops at pts (track metres `at`): {edges, ends, stopAt}, or null if a leg strays (its street
// route much longer than its track). `street`: for LRT, the legs at street level, the only ones checked.
function matchStreets(pts, at, street = null) {
  const r = streetPath(trackGraph, pts);
  if (r.error) return null;
  const stopAt = waypointMetres(r);
  for (let k = 1; k < stopAt.length; k++) {
    if (street && !street[k - 1]) continue;
    if (stopAt[k] - stopAt[k - 1] > 1.5 * Math.abs(at[k] - at[k - 1]) + 150) return null;
  }
  return { ...roadAlong(trackGraph, r), stopAt };
}

// Lines 5 and 6 (and any city LRT with track): which legs are at street level, from the track's grades: a leg all
// of whose track is 'surface' (outbound order, as sv.street; sim/transit.js addLine), and the other legs' minutes.
function markStreetLegs(rail, track) {
  for (const l of rail.lines) {
    if (l.mode !== 'lrt' || !track.lines[l.id]) continue;
    const grades = track.lines[l.id].flatMap((s) => s.grades);
    for (const sv of l.services.slice(0, 1)) { // the track is measured along the first service
      sv.street = sv.stops.slice(1).map(([, b], k) => {
        const a = sv.stops[k][1];
        const over = grades.filter(([g0, g1]) => g1 > a && g0 < b);
        return over.length > 0 && over.every((g) => g[2] === 'surface');
      });
      sv.legMin = sv.stops.slice(1).map(([, b], k) => cityLegMin(l.mode, grades, sv.stops[k][1], b));
    }
  }
}

// The player's LRT lines with legs at street level (railservice.js cityLine: Lines 5 and 6 as changed) and
// streetcar lines (extended): their services given streets, as a bus route's are (kept by stop list, since lines
// are sent again on every change).
const streetCache = new Map();
const turnCache = new Map();
const START_M = 40; // a bus route starts this far along its first street: its buses wait there, clear of the junction it starts at
function withStreets(defs) {
  for (const def of defs) {
    // A bus route's turnarounds: from the end of each direction round to the first stop of the other.
    if (def.mode === 'bus' && def.services.length === 2 && busGraph) {
      for (const { stops, road } of def.services) {
        const m = Math.min(START_M, stops[1][1] / 2);
        if (stops[0][1] < m) { stops[0] = [stops[0][0], m]; if (road) road.stopAt[0] = m; }
      }
      def.services.forEach((sv, i) => {
        const other = def.services[1 - i];
        const key = JSON.stringify([sv.path.at(-1), sv.road?.edges?.at(-1), other.path.slice(0, 2), other.road?.edges?.[0], other.stops[0]]);
        if (!turnCache.has(key)) turnCache.set(key, turnaround(busGraph, sv, other));
        const turn = turnCache.get(key);
        if (turn) sv.turn = turn;
      });
    }
    if (def.mode !== 'lrt' && def.mode !== 'streetcar') continue;
    // Express trains run on their locals' streets.
    const local = def.express && defs.find((o) => o.key === def.express)?.services[0];
    if (local) {
      const [sv] = def.services;
      if (local.road && sv.street) sv.road = { ...local.road, stopAt: sv.stops.map(([, m]) => local.road.stopAt[local.stops.findIndex(([, x]) => Math.abs(x - m) < 1)]) };
      continue;
    }
    const own = new Map((def.stops ?? []).map((s) => [s.id, s]));
    for (const sv of def.services) {
      if ((def.mode === 'lrt' && !sv.street?.some(Boolean)) || sv.road) continue;
      const key = JSON.stringify([sv.stops, sv.street]);
      if (!streetCache.has(key)) {
        const pts = sv.stops.map(([id]) => own.get(id) ?? net.info.get(id)).map((s) => (s ? [s.lon, s.lat] : null));
        streetCache.set(key, pts.includes(null) ? null : matchStreets(pts, sv.stops.map(([, m]) => m), sv.street));
      }
      const road = streetCache.get(key);
      if (road) sv.road = road;
    }
  }
  return defs;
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

// The port to a second worker the road jobs run in (skimworker.js, started by the page: not every browser lets a
// worker start one); without it they run here, a slice a tick.
let skimmer = null;
let skimIds = 0;
function setSkimmer(port) {
  skimmer = port;
  if (port) port.onmessage = ({ data: { id, r, toll } }) => {
    if (toll) r.skim.toll = toll;
    if (roadJob?.sent === id) roadJob.result ??= r;
  };
}

// The share of an hour cars wait behind streetcars' open doors beside a middle lane of yours, with no lane to go round
// in: Map way -> share. For a kind of day and road period, by the streetcars that stop on each block.
const DOORS_SEC = 24; // a stop, and pulling away
function doorHolds(kind, period) {
  if (!lanes?.mid.some((x) => x > 1)) return null;
  const { from, to } = PERIODS[period];
  const out = new Map();
  net.services.forEach((sv, v) => {
    if (!sv.road || sv.retired || net.lines[sv.line].mode !== 'streetcar') return;
    let tph = 0;
    for (let h = from; h < to; h++) { const hw = headway(net, v, kind, h % 24); if (hw !== Infinity) tph += 60 / hw / (to - from); }
    if (!tph) return;
    const { edges, ends, stopAt } = sv.road;
    const fwd = roadFwd(net, sv.road);
    sv.dirs.forEach((_, d) => {
      for (const m of stopAt) { // (the block it stands on, short of its stop)
        const at = d ? m + 5 : m - 5;
        const i = ends.findIndex((x) => x > at);
        if (i < 0) continue;
        const w = 2 * edges[i] + ((fwd[i] === 1) === (d === 0) ? 0 : 1);
        if (lanes.mid[w] > 1 && inForce(lanes.hrs[w], kind, period)) out.set(w, Math.min(0.5, (out.get(w) ?? 0) + (tph * DOORS_SEC) / 3600));
      }
    });
  });
  return out;
}

// here: run in this worker (it is wanted at once).
function startRoadJob(occ, here = false) {
  if (!learned.has(occ.key)) setLearned(occ.key, roads.t0.slice());
  // (made again after a street or charge changed: from the same times as before, so it learns once a period)
  const was = learnedFrom.get(occ.key);
  const from = was?.start === occ.start ? was.times : learned.get(occ.key);
  const last = lastFlows.get(occ.key) ?? null;
  const lane = laneArcs(roads, lanes, occ.kind, occ.period, doorHolds(occ.kind, occ.period));
  const tolls = tollArcs(roads, areas, occ.kind, occ.period);
  const per = trucksPer(occ.kind, occ.period);
  roadJob = job(skimJob(roads, from, last, occ.period, lane, tolls, freight && { flows: freight, per }), roads.Z + 1, { occ, from });
  if (here || !skimmer) return;
  roadJob.sent = ++skimIds;
  roadJob.sentAt = performance.now();
  skimmer.postMessage({ id: roadJob.sent, R: skimRoads(roads), times: from, flows: last && packFlows(last), period: occ.period, lanes: lane, tolls,
    freight: freight && { flows: packFlows(freight), per } });
}

// Runs the next period's job, due by the end of this one (or at once); keeps what it learned.
function finishRoadJob(now) {
  if (!roadJob || roadJob.learnedKept) return;
  if (runJob(roadJob, occurrence.end - 5, now)) {
    for (const [k, x] of learnedFrom) if (x.start < occurrence.start) learnedFrom.delete(k);
    learnedFrom.set(roadJob.occ.key, { start: roadJob.occ.start, times: roadJob.from });
    setLearned(roadJob.occ.key, roadJob.result.learned);
    roadJob.learnedKept = true;
    keepTimes(roadJob.occ.key);
    const { volume, trucks } = roadJob.result;
    if (lastFlows.has(roadJob.occ.key)) {
      loads.set(roadJob.occ.key, { volume, trucks });
      if (roadJob.occ.kind === 'weekday') keep(`loads:${roadJob.occ.key}`, { roads: roadsKey(roads), volume: Float32Array.from(volume), trucks: trucks && Float32Array.from(trucks) });
    }
    noteRoads(roadJob.occ, roadJob.result);
  }
}

// The day's driving for Statistics, a period at a time (each period's figures as its job finds them, before it runs:
// the night's are in by 19:00), sent with the day's trips.
const roadDays = new Map(); // day -> {vkm, vh, vh0, lost: Map name -> [vehicle-hours, worst slowdown], pm}
let watched = []; // stretches traffic relief and transit priority contracts are judged on ('trafficWatch'): [{id, ways, bus}], or a line between two stops: {id, line, from, to}
function noteRoads(occ, result) {
  const day = Math.floor(occ.start / DAY_MIN);
  const f = roadFigures(roads, result.ratio, result.volume);
  if (!f.vkm) return; // (no trips driven in this period yet: just loaded)
  const d = roadDays.get(day) ?? { vkm: 0, vh: 0, vh0: 0, lost: new Map(), periods: new Set() };
  if (d.periods.has(occ.period)) return; // (made again after a street opened: keep the first)
  d.periods.add(occ.period);
  // The evening peak on a weekday: the worst stretches (for offers; with a bus's minutes along them) and the watched
  // ones' drive (or bus run), minutes.
  if (occ.period === 2 && occ.kind === 'weekday') {
    const rr = transitRatio('weekday', 2, 'bus');
    const r1 = (x) => Math.round(x * 10) / 10;
    const stretches = worstStretches(roads, result.ratio, result.volume).map((s) => ({ ...s, bus: busStretchMinutes(net, rr, s.ways).map(r1) }));
    d.pm = { stretches,
      watch: Object.fromEntries(watched.map((w) => [w.id, r1(w.line ? lineRunMinutes(net, w.line, w.from, w.to, 'weekday', 3) ?? 0 : w.bus ? busStretchMinutes(net, rr, w.ways)[0] : stretchMinutes(roads, result.ratio, w.ways)[0])])) };
  }
  d.vkm += f.vkm;
  d.vh += f.vh;
  d.vh0 += f.vh0;
  for (const [n, [h, r]] of f.lost) {
    const x = d.lost.get(n) ?? [0, 1];
    x[0] += h;
    x[1] = Math.max(x[1], r);
    d.lost.set(n, x);
  }
  roadDays.set(day, d);
  for (const k of roadDays.keys()) if (k < day - 2) roadDays.delete(k);
  keep('roadDays', roadDays);
}

// A day's road figures: vehicle-km and hours, hours at free flow, and the 6 streets losing the most to delay
// [name, vehicle-hours lost, worst slowdown ×]; null if not all four periods were seen.
function roadDay(day) {
  const d = roadDays.get(day);
  if (!d || d.periods.size < 4) return null;
  const jam = [...d.lost].sort((a, b) => b[1][0] - a[1][0]).slice(0, 6)
    .map(([n, [h, r]]) => [roads.names[n], Math.round(h), Math.round(r * 10) / 10]);
  return { vkm: Math.round(d.vkm), vh: Math.round(d.vh), vh0: Math.round(d.vh0), jam, ...(d.pm ?? {}) };
}

function useRoadJob() {
  travel.carSkim = roadJob.result.skim;
  if (roadJob.occ.period === 1) travel.carMidday = roadJob.result.skim; // for choosing where to go
  travel.ratio = roadJob.result.ratio;
  // What the trucks pay over the period, once, at its start. (As the game loads there is no ledger yet: they are in
  // the day it takes back.)
  if (tolledStart !== roadJob.occ.start) {
    tolledStart = roadJob.occ.start;
    const tolls = roadJob.result.truckTolls;
    if (money && tolls) {
      money.charge += tolls;
      if (hours[0]) hours[0].charge += tolls;
    }
  }
  roadJob = null;
}

// This period's car times made again, a slice a tick, after a change to what driving costs.
function remakeRoads() {
  if (!booted) return;
  roadJob = null;
  startRoadJob(occurrence);
  roadJob.urgent = true;
}

// The parking levy by zone: the dearest of the areas its centre is in.
function setLevy() {
  const list = areas.filter((a) => a.type === 'levy' && a.price > 0);
  travel.levy = !list.length ? null : Float32Array.from({ length: city.nz }, (_, z) => {
    const p = [city.zx[z] / net.kx, city.zy[z] / net.ky];
    return Math.max(0, ...list.filter((a) => inRing(p, a.ring)).map((a) => a.price));
  });
}

// What an area holds ('areaCount', for the pricing tool and its panels): residents, jobs, cars parked in it on a weekday
// ([for work, shorter]), and vehicles driving in over a weekday by road period, with the trucks among them (null: none seen yet).
function areaCount(ring) {
  const { enter, zone } = enterArcs(roads, ring);
  const out = { zones: 0, residents: 0, jobs: 0, work: 0, other: 0, enter: [null, null, null, null], trucks: [0, 0, 0, 0], roads: 0 };
  const cars = parkedDay ?? parked;
  for (let z = 0; z < city.nz; z++) {
    if (!zone[z]) continue;
    out.zones++;
    out.residents += city.zones.residents[z];
    out.jobs += city.zones.jobsTotal[z];
    out.work += cars[2 * z];
    out.other += cars[2 * z + 1];
  }
  for (let a = 0; a < roads.A; a++) if (enter[a]) out.roads++;
  for (let p = 0; p < 4; p++) {
    const l = loads.get(`weekday:${p}`);
    if (!l) continue;
    out.enter[p] = 0;
    for (let a = 0; a < roads.A; a++) {
      if (!enter[a]) continue;
      out.enter[p] += l.volume[a];
      if (l.trucks) out.trucks[p] += l.trucks[a];
    }
  }
  out.whole = !!parkedDay;
  return out;
}

// A street of yours opened (or was renamed): the bus graph, the streets buses time their runs on, the signals and the
// roads take it in; what the roads learned is carried over, and this period's car times are made again on them.
// The lines of the streets past the city's own (yours, and the pieces of city streets yours join partway along),
// for the traffic overlay.
function playerGeom(g) {
  const out = [];
  for (let k = g.playerFrom ?? g.edges.a.length; k < g.edges.a.length; k++) out.push(edgeCoords(g, k));
  return out;
}

// Walking detours with your streets (walk.js): the city's own, with the zones near streets of yours searched again.
function useWalkStreets() {
  const mine = withPlayerStreets(streetsData, playerStreets);
  walkGraph = buildStreetPaths(mine, city.kx, city.ky, pathsData); // (for drawing them)
  if (!walkBase) return;
  walkDetours = walkBase.slice();
  const n0 = streetsData.nodes.length / 2;
  const n1 = mine.nodes.length / 2;
  const gone = mine.removed ? [...new Set([...mine.removed.mark.keys()].filter((k) => mine.removed.mark[k]).flatMap((k) => [mine.edges.a[k], mine.edges.b[k]]))] : [];
  if (n1 > n0 || gone.length) {
    const G = buildWalkGraph(mine, pathsData, city.kx, city.ky);
    const near = [];
    const close = (z, i) => Math.hypot(G.x[i] - city.zx[z], G.y[i] - city.zy[z]) < FAR_M;
    for (let z = 0; z < city.nz; z++) {
      let is = gone.some((i) => close(z, i));
      for (let i = n0; i < n1 && !is; i++) is = close(z, i);
      if (is) near.push(z);
    }
    const steps = walkDetourJob(G, city.zx, city.zy, walkDetours, near);
    while (!steps.next().done);
  }
  setWalkDetours(walkDetours, walking.zoneAt);
}

// Walking near streets you calmed (M7 stage 4): each zone within CALM_NEAR_M of one counts its walks for up to
// CALM_WALK less, by the share of its street length there that is calmer (a street 20 km/h slower, or with traffic
// calming, in full).
const CALM_NEAR_M = 450;
const CALM_WALK = 0.1;
let walkingBase = null; // each zone's own weight
function calmWalks(g) {
  const E = g.edges;
  walkingBase ??= walking.zone.slice();
  walking.zone.set(walkingBase);
  if (!E.kmh0) return;
  const mid = (k) => [((g.nodes[2 * E.a[k]] + g.nodes[2 * E.b[k]]) / 2e5) * city.kx, ((g.nodes[2 * E.a[k] + 1] + g.nodes[2 * E.b[k] + 1]) / 2e5) * city.ky];
  const gain = (k) => Math.min(1, (E.calm[k] ? 1 : 0) + Math.max(0, E.kmh0[k] - E.kmh[k]) / 20);
  const calm = [];
  for (let k = 0; k < E.a.length; k++) if (E.kmh0[k] && !g.skip?.[k] && gain(k) > 0) calm.push(mid(k));
  const near = [];
  for (let z = 0; z < city.nz; z++) if (calm.some(([x, y]) => Math.hypot(x - city.zx[z], y - city.zy[z]) < CALM_NEAR_M)) near.push([z, 0, 0]);
  if (!near.length) return;
  const slow = ['motorway', 'trail', CLEARED].map((c) => g.classes.indexOf(c));
  for (let k = 0; k < E.a.length; k++) {
    if (slow.includes(E.cls[k]) || g.skip?.[k]) continue;
    const [x, y] = mid(k);
    for (const n of near) {
      if (Math.hypot(x - city.zx[n[0]], y - city.zy[n[0]]) >= CALM_NEAR_M) continue;
      n[1] += E.len[k];
      if (E.kmh0[k]) n[2] += E.len[k] * gain(k);
    }
  }
  for (const [z, all, c] of near) if (all) walking.zone[z] *= 1 - CALM_WALK * (c / all);
}

// The ways along the city's streets (edge × 2, + 1 driven from its b end) the lines on them run, for the one-way tool:
// [[way, [line ids], 1 if streetcars run it]]. Not lines on tracks of their own beside the traffic. And every street with
// rails in it, those too: [[edge, [line ids]]] (it can't be removed).
function postTransitWays() {
  const out = new Map();
  const rails = new Set();
  const tracks = new Map();
  const { origin } = busGraph.streets;
  const n = streetsData.edges.a.length;
  for (const sv of net.services) {
    const line = net.lines[sv.line];
    if (line.retired || !sv.road?.edges) continue;
    if (line.mode !== 'bus') {
      for (const e of sv.road.edges) {
        const k = origin ? origin[e] : e;
        if (k < 0 || k >= n) continue;
        if (!tracks.has(k)) tracks.set(k, new Set());
        tracks.get(k).add(line.id);
      }
    }
    if ((line.mode !== 'bus' && line.mode !== 'streetcar') || ownWay(line)) continue;
    const fwd = roadFwd(net, sv.road);
    sv.road.edges.forEach((e, i) => {
      const k = origin ? origin[e] : e;
      if (k < 0 || k >= n) return;
      for (const f of sv.dirs.length > 1 ? [fwd[i], 1 - fwd[i]] : [fwd[i]]) {
        const w = 2 * k + (f ? 0 : 1);
        if (!out.has(w)) out.set(w, new Set());
        out.get(w).add(line.id);
        if (line.mode === 'streetcar') rails.add(w);
      }
    });
  }
  postMessage({ type: 'transitWays', ways: [...out].map(([w, ids]) => [w, [...ids], rails.has(w) ? 1 : 0]), tracks: [...tracks].map(([k, ids]) => [k, [...ids]]) });
}

// Your bus routes found again on the streets as they are now (busroutes.js refit; asked for whenever the streets are sent):
// 'refit' rows for those that changed, {id, dirs, count, runMin} or {id, error}, or {id, ok} for one flagged before that runs again.
function refitRoutes(routes) {
  const rows = [];
  for (const r of routes) {
    const f = refit(busGraph, r, railStops);
    if (f?.error) rows.push({ id: r.id, error: f.error });
    else if (f) rows.push({ id: r.id, ...f, runMin: runMinutes(f.dirs) });
    else if (r.broken) rows.push({ id: r.id, ok: true });
  }
  if (rows.length) postMessage({ type: 'refit', rows });
  const now = new Map(rows.map((x) => [x.id, x.dirs]));
  postMessage({ type: 'laneShares', rows: routes.map((r) => [r.id, laneShare(now.get(r.id) ?? r.dirs)]) });
}
// The share of a route (both ways) with a lane kept for buses in the weekday morning rush.
function laneShare(dirs) {
  let all = 0;
  let own = 0;
  for (const d of dirs) {
    const fwd = roadFwd(net, { edges: d.edges });
    d.edges.forEach((k, i) => {
      const m = d.ends[i] - (i ? d.ends[i - 1] : 0);
      all += m;
      if (lanes && 2 * k + 1 < lanes.hrs.length && laneFree(lanes, k, fwd[i] === 1, true, 'weekday', 0)) own += m;
    });
  }
  return all ? own / all : 0;
}
// A route's minutes end to end each way on a weekday, per service period, in the traffic learned so far.
const runMinutes = (dirs) => SERVICE_PERIODS.map((_, p) => dirs.map((d) => (d.stops.length < 2 ? 0
  : roadRunMinutes(net, 'bus', { edges: d.edges, ends: d.ends, stopAt: d.stops.map((x) => x.m) }, 'weekday', p))));
let refitWaiting = null; // asked for before the city is ready

// Bike times on your streets, lanes and car-free streets, in the background (the last ones are used until then).
function startBikeJob() {
  bikeJobState = job(bikeJob(bikeStreets, city, lanes, winterClearing), city.nz + 16);
  bikeDeadline = minute + BIKE_DEADLINE_MIN;
}

// What the vehicles on streets go by: each street edge's length, limit, ends and pace (data pace.json: {bus, rail: {percent:
// [edges]}}; pipeline/pace.mjs).
let paceData = null;
function streetsOf({ edges, origin }) {
  const pace = {};
  for (const [mode, list] of Object.entries(paceData ?? {})) {
    const of = new Map(Object.entries(list).flatMap(([pct, ks]) => ks.map((k) => [k, pct / 100])));
    pace[mode] = Float32Array.from(edges.len, (_, k) => of.get(origin?.[k] ?? k) ?? 1);
  }
  return { len: edges.len, kmh: edges.kmh, a: edges.a, b: edges.b, pace };
}

function rebuildStreets() {
  useWalkStreets();
  const full = withPlayerStreets(withOutside(streetsData, outsideData), playerStreets);
  busGraph = buildBusGraph(full, city.kx, city.ky);
  net.streets = streetsOf(full);
  net.signals = signalPlan(full, signalsData, city.kx, city.ky);
  applyGrades(net.signals, full, playerStreets.filter((s) => s.type === 'grade'));
  applyPriority(net.signals, full, playerStreets.filter((s) => s.type === 'priority'));
  lanes = laneState(full.edges, playerStreets, full.origin);
  bikeStreets = full;
  startBikeJob();
  calmWalks(full);
  transitCache.clear();
  postMessage({ type: 'signals', signals: signalsForMap(net.signals) });
  const old = roads;
  roads = buildRoads(playerStreets.length ? full : streetsData, city, gatewaysData);
  refreshPriority(); // (and the signals the lines wait at, found again)
  for (const sv of net.services) if (sv.road) { delete sv.road.fwd; roadSignals(net, sv.road); }
  applyWorks(roads, works, city.kx, city.ky);
  loads.clear(); // (by arc: made again a period at a time)
  for (const [key, t] of [...learned]) setLearned(key, remapTimes(old, t, roads));
  for (const x of learnedFrom.values()) x.times = remapTimes(old, x.times, roads);
  for (const key of learned.keys()) keepTimes(key);
  ratioCache.clear();
  roadJob = null;
  startRoadJob(occurrence, true);
  finishRoadJob(true);
  useRoadJob();
  postMessage({ type: 'trafficEdges', edges: roads.simEdges, playerFrom: full.playerFrom ?? full.edges.a.length, playerGeom: playerGeom(full) });
  postTraffic(true);
  postTransitWays();
}

// The cars on the map (map/cars.js), once it has asked for them: the streets they drive, and each period what is on them.
let carsWanted = false;
let carArcs = null; // of each way sent, its arc
let carLights = null; // and its light (cluster × 2 + green, −1 none), as mapLights for the lights drawn
let mapLights = null;
function postCars(streetsToo) {
  if (!carsWanted || !roads) return;
  let ways;
  if (streetsToo) {
    const { arc, greens, ...rest } = carWays(roads, bikeStreets, lanes, net.signals, (lon, lat) => [(mercX(lon) - AX) * M_MERC, (mercY(lat) - AY) * M_MERC]);
    carArcs = arc;
    carLights = greens;
    ways = rest;
  }
  const vph = arcFlows(roads, travel.ratio, occurrence.period, laneArcs(roads, lanes, occurrence.kind, occurrence.period, doorHolds(occurrence.kind, occurrence.period)));
  postMessage({ type: 'cars', ways, vph: Float32Array.from(carArcs, (a) => vph[a]), slow: Float32Array.from(carArcs, (a) => travel.ratio[a]) });
}

function postTraffic(streetsToo = false) {
  postCars(streetsToo);
  postMessage({ type: 'traffic', period: PERIODS[occurrence.period].label, kind: occurrence.kind,
    ratios: edgeRatios(roads, travel.ratio) });
}

function roadTick() {
  if (minute >= occurrence.end) {
    // A new period: keep what was driven in this one for next time, switch to the prepared car times. Not ready
    // yet (a fast game, or just loaded): the last period's until they are, finished a slice a tick (finished at
    // once, they froze the game for up to a second).
    // (one driven only in part, as the game was loaded during it, doesn't replace a whole one)
    if (occurrence.start >= bootMinute || !lastFlows.has(occurrence.key)) {
      lastFlows.set(occurrence.key, flows);
      keepFlows(occurrence.key);
    }
    flows = new Flows(roads.Z);
    occurrence = occurrenceAt(minute);
    if (!roadJob || roadJob.occ.start !== occurrence.start) startRoadJob(occurrence);
    roadJob.urgent = true;
  }
  if (roadJob?.occ.start === occurrence.start) {
    finishRoadJob(false);
    if (roadJob.learnedKept) { useRoadJob(); postTraffic(); }
  } else {
    if (!roadJob) startRoadJob(occurrenceAt(occurrence.end));
    finishRoadJob(false);
  }
  if (bikeJobState && runJob(bikeJobState, bikeDeadline)) {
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
const lineInfo = () => net.lines.map((l) => ({ id: l.id, colour: l.colour, mode: l.mode, cap: l.cap, lengthM: l.lengthM, retired: l.retired }));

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
    trains.endPeriod(transitOcc.kind, transitOcc.period, transitOcc.start >= bootMinute);
    kept = null;
    keepCrowd(`${transitOcc.kind}:${transitOcc.period}`);
    transitOcc = transitAt(minute);
    const j = transitJob;
    if (!j || j.occ.start !== transitOcc.start || j.version !== net.version) startTransitJob(transitOcc);
    transitJob.urgent = true; // (not ready: the last period's paths until it is, as for the roads)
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
  const { added, retired } = setPlayerLines(net, withStreets(defs), suspend);
  if (net.signals?.priority?.size) refreshPriority(); // (more or fewer buses calling for priority)
  if (travel) { setHubStops(travel); setBikeParks(travel, bikeParkList); linkShare(travel); }
  trains.start(minute, added);
  for (const r of trains.retire(retired)) reroute(r, minute);
  restoreCrowd();
  startTransitJob(transitOcc, true);
  const rows = servicePaths(added);
  postMessage({ type: 'network', lines: lineInfo(), rows: added, ...rows }, [rows.paths.buffer, rows.sides.buffer]);
  postTransitWays();
}

// ---------------- projections (SPEC §7.13, M4 stage 6): the ghost bar while a route is drawn
const PROJECT_CAP = 240; // generalized minutes past which there's no transit path worth the name

// Generalized transit minutes for a commute pair on a network, for each pair of its sample points ([[lon, lat,
// weight], …] at each end), in order (from × to): a cost or -1 for none.
function pairCosts(n, search, p) {
  const out = [];
  const walkCost = (x, y) => n.walkAt(x, y) / WALK_M_PER_MIN; // a metre walked there (stopsNear: metres walked)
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
    draft.transitRatio = transitRatio;
    // (the city's own services, the first in both: yours come with their streets, in withStreets)
    attachRoads(draft, [...streetRoads()].filter(([v]) => v < draft.services.length));
  }
  setPlayerLines(draft, withStreets(m.lines));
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
    if (kindOf(today * DAY_MIN) === 'weekday') parkedDay = parked;
    parked = new Float64Array(2 * city.nz);
    travel.day = day;
    today = day;
    modesToday = new Float64Array(MODES.length);
    week.unshift(reliability());
    week.length = Math.min(week.length, 7);
    countRiders(); // the day's counts start again from 0
    trains.newDay();
    for (const p of [...travel.bikeParks, ...travel.lots]) { p.last = p.peak; p.peak = p.used; }
    for (const s of travel.share.list) Object.assign(s, { before: s.rides, missedBefore: s.missed, rides: 0, missed: 0 });
    if (counted) for (const c of Object.values(counted)) c.fill(0);
  }
  roadTick();
  transitTick();
  // Vehicle-hours by line, in-city share only (SPEC §8: operating costs). In service only: the hourly rates are per
  // revenue hour and already cover layovers, so vehicles waiting at the end of the line don't count.
  if (money.vh.length < net.lines.length) { const vh = new Float64Array(net.lines.length); vh.set(money.vh); money.vh = vh; }
  const dt = minute - lastMinute;
  lastMinute = minute;
  const H = hours[0];
  if (H) {
    if (H.veh.length < net.lines.length) sizeHour(H);
    H.mins += dt;
  }
  for (const tr of trains.list) {
    const { line: li, inCity } = net.services[tr.v];
    if (tr.t0 !== Infinity) money.vh[li] += dt * inCity;
    if (!H) continue;
    H.veh[li] += dt;
    H.vh[li] += dt * inCity;
    H.on[li] += tr.riders.length * K * dt;
    H.cap[li] += net.lines[li].cap * dt;
  }
  const hour = Math.floor(minute / 60);
  if (hour !== lastHour) {
    lastHour = hour;
    countRiders();
    if (hours[0]?.hour !== hour) hours.unshift(newHour(hour)); // (unless restored)
    while (hours.length && hours.at(-1).hour <= hour - 24) hours.pop();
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
    if (tr.t1 <= minute) {
      const l = tr.legs[tr.leg];
      if (l.mode !== CAR && l.mode !== LIFT) doneLegs.push({ l, t0: tr.t0, t1: tr.t1 }); // drawn to its end
      nextLeg(tr, tr.t1);
    } else moving.push(tr);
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
  if (++ticksSinceFrame >= frameTicks) { ticksSinceFrame = 0; frame(); }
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
  travel.now = time;
  const choice = chooseTrip(travel, paths, t, j, rng);
  modesToday[choice.mode] += K;
  const take = (stream, x) => {
    money[stream] += x;
    if (hours[0]) hours[0][stream] += x;
  };
  if (choice.share) take('share', K);
  const vehicles = choice.mode === LIFT ? K * KNOBS.liftVehicles : K;
  if (choice.toll) take('charge', choice.toll * vehicles);
  if (choice.levy) take('levy', choice.levy * K);
  if (choice.fee) take('park', choice.fee * K);
  if (choice.mode === CAR && t.purpose[j] !== 0 && t.toZone[j] >= 0) parked[2 * t.toZone[j] + (t.purpose[j] === WORK_PURPOSE ? 0 : 1)] += K;
  if (choice.drive) flows.add(...choice.drive, K); // (to or from a park-and-ride lot)
  if (choice.fare !== undefined) {
    money.fares += choice.fare * K;
    money.trips += K;
    travel.counts.add(agent);
    if (hours[0]) { hours[0].fares += choice.fare * K; hours[0].trips += K; }
  }
  if (choice.mode === CAR) flows.add(choice.o, choice.d, K);
  else if (choice.mode === LIFT) flows.add(choice.o, choice.d, vehicles);
  if (t.fromGate[j] >= 0) {
    gateIn ??= new Float64Array(2 * city.gateways.length);
    let v = travel.via[agent] >= 0 ? travel.via[agent] : t.fromGate[j];
    if (v >= city.gateways.length) v = t.fromGate[j]; // came by a hub: counted at their own gateway
    if (choice.mode === CAR || choice.mode === LIFT) gateIn[2 * v] += K;
    else if (choice.mode === TRANSIT_MODE) gateIn[2 * v + 1] += K;
  }
  nextLeg({ agent, purpose: t.purpose[j], mode: choice.mode, toZone: t.toZone[j], legs: choice.legs, leg: -1,
    tx: t.tx[j], ty: t.ty[j], t0: time, t1: time, readyAt: time, start: time, eventDay: t.event?.[j] ? b.day : -1,
    from: t.fromGate[j] >= 0 ? -1 : t.fromZone[j], to: t.toGate[j] >= 0 ? -1 : t.toZone[j],
    fromDev: choice.mode === TRANSIT_MODE && devDoors.has(doorKey(t.fx[j], t.fy[j])),
    toDev: choice.mode === TRANSIT_MODE && devDoors.has(doorKey(t.tx[j], t.ty[j])) }, time);
}

function nextLeg(trip, time) {
  trip.leg++;
  if (trip.leg >= trip.legs.length) {
    finish(trip, time);
    return;
  }
  let l = trip.legs[trip.leg];
  if (l.move) {
    // To or from a ride, it starts where the vehicle let it off (the platform, or behind another vehicle there)
    // and ends at the next platform, where the vehicle stops (not the stop's own point, which can be across the
    // road or up to 200 m from a station's platform); a walk takes as long as that way is.
    const prev = trip.legs[trip.leg - 1];
    const next = trip.legs[trip.leg + 1];
    if (prev?.ride || next?.ride) {
      l = trip.legs[trip.leg] = { ...l };
      if (prev?.ride) [l.fx, l.fy] = trip.offAt ?? platform(prev, prev.to);
      if (next?.ride) [l.tx, l.ty] = platform(next, next.from);
      if (l.mode === WALK) l.min = walkMetres(l.fx * net.kx, l.fy * net.ky, l.tx * net.kx, l.ty * net.ky) / WALK_M_PER_MIN;
    }
    trip.offAt = null;
    trip.t0 = time;
    trip.t1 = time + l.min;
    trip.driving = l.mode === CAR || l.mode === LIFT; // (not drawn: frame)
    moving.push(trip);
  } else {
    const sv = net.services[l.v];
    const dir = sv.dirs[l.d];
    trip.stop = dir.stops[l.from];
    // The platform: where this line's vehicles stop, on its own track (each line of a station has its own).
    [trip.px, trip.py] = pointAt(sv, dir.pos[l.from]);
    trip.readyAt = time;
    trip.joinAt = time;
    trip.leftBehind = false; // (each wait counts on its own line)
    trip.wt0 = -1;
    const prev = trip.legs[trip.leg - 1];
    if (prev?.ride) { // changing lines in the station: walk from where the vehicle let it off, then wait
      const [ax, ay] = trip.offAt ?? platform(prev, prev.to);
      trip.offAt = null;
      const m = Math.hypot((trip.px - ax) * net.kx, (trip.py - ay) * net.ky);
      Object.assign(trip, { wfx: ax, wfy: ay, wt0: time, readyAt: time + TRANSFER_MIN + (TRANSFER_DETOUR * m) / WALK_M_PER_MIN });
    }
    if (sv.retired) reroute(trip, time);
    else trains.wait(dir.node0 + l.from, trip);
  }
}

// Where a ride leg's vehicles stop at its stop k: [lon, lat].
function platform(ride, k) {
  const sv = net.services[ride.v];
  return pointAt(sv, sv.dirs[ride.d].pos[k]);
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
  if (trip.joinAt !== undefined) trains.boarded?.push({ px: trip.px, py: trip.py, wt0: trip.wt0, wfx: trip.wfx, wfy: trip.wfy, readyAt: trip.readyAt, joinAt: trip.joinAt, until: time });
  const min = 6 + ((1.3 * Math.hypot((trip.tx - s.lon) * net.kx, (trip.ty - s.lat) * net.ky)) / 1000 / 22) * 60;
  trip.legs = [{ move: true, mode: MODES.indexOf('lift'), fx: trip.px ?? s.lon, fy: trip.py ?? s.lat, tx: trip.tx, ty: trip.ty, min }];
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
// look up. `rows`: the services to send, in order. With each point, `sides`: where a vehicle going each way is
// drawn up close, in metres to the right of the path (outbound, back): streetcars and LRT on the track on their right
// (a route's path follows one of a double track; streettrack.json has both; a subway or LRT line with none there has
// one each side of its path, as decks.js draws them; an express on four tracks, on the outer ones), buses on the right of the street.
const PATH_STEP = 20;
const PATH_WIDTH = 4096; // 82 km a row; the longest service is under 50 km
const BUS_SIDE_M = 1.8;
let sideTrack = null; // streettrack.json
let trackSides = null; // where its tracks lie (map/tracksides.js)
function servicePaths(rows) {
  const data = new Float32Array(PATH_WIDTH * rows.length * 2);
  const sides = new Float32Array(PATH_WIDTH * rows.length * 2);
  rows.forEach((vi, r) => {
    const v = net.services[vi];
    const length = v.cum[v.cum.length - 1];
    const mode = net.lines[v.line].mode;
    const pos = v.dirs[0].pos;
    const turn = { at: [pos[0], pos[pos.length - 1]], trainM: net.lines[v.line].lengthM };
    for (let i = 0; i < PATH_WIDTH; i++) {
      const m = Math.min(length, i * PATH_STEP);
      let [lon, lat] = pointAt(v, m);
      const o = 2 * (r * PATH_WIDTH + i);
      if (i * PATH_STEP > length && i) { // (on straight past the end, where half of one standing there is)
        const [b0, c0] = pointAt(v, Math.max(0, length - 5));
        const f = (i * PATH_STEP - length) / Math.min(5, length || 1);
        lon += (lon - b0) * f;
        lat += (lat - c0) * f;
      }
      data[o] = mercX(lon) - AX;
      data[o + 1] = mercY(lat) - AY;
      if (mode === 'bus') { sides[o] = BUS_SIDE_M; sides[o + 1] = -BUS_SIDE_M; } else if ((mode === 'streetcar' || mode === 'lrt' || mode === 'subway' || mode === 'regional') && i * PATH_STEP <= length + PATH_STEP) {
        const [l0, a0] = pointAt(v, Math.max(0, m - 5));
        const [l1, a1] = pointAt(v, Math.min(length, m + 5));
        const own = mode === 'streetcar' ? null : net.lines[v.line].id;
        trackSides ??= new TrackSides(sideTrack?.tracks, net.kx, net.ky);
        const [s0, s1] = trackSides.at(own, lon * net.kx, lat * net.ky, (l1 - l0) * net.kx, (a1 - a0) * net.ky);
        const out = net.lines[v.line].express ? outerAt(v.quad, m, length, turn) : 0;
        sides[o] = s0 + out;
        sides[o + 1] = s1 - out;
      } else if (i > 0) { sides[o] = sides[o - 2]; sides[o + 1] = sides[o - 1]; }
    }
  });
  return { paths: data, sides, pathWidth: PATH_WIDTH, pathRows: net.services.length, pathStep: PATH_STEP };
}

// Web Mercator (0..1), relative to an anchor near the city so float32 keeps sub-metre precision.
const mercX = (lon) => (lon + 180) / 360;
const mercY = (lat) => {
  const sn = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI);
};
const AX = mercX(-79.38);
const M_MERC = 28.99e6; // metres a Mercator unit here
const PERSON_FLOATS = 10; // a person's piece in a frame (frame(): put)
const NO_SIDE = [0, 0];
const AY = mercY(43.7);

function frame() {
  if (!city) return;
  if (paused) {
    if (frozen) return;
    frozen = true;
  } else frozen = false;
  const frameMs = frameTicks * TICK_MS;
  const span = paused ? 0 : (speed * GAME_SECONDS_PER_SECOND * frameMs) / 1000 / 60; // game minutes per frame
  // The map draws from where the last frame's drawing ended (drawnTo) to the clock now (all that shapes a vehicle's
  // motion is decided as it sets off on each leg, so the drawing need not lag). Starting where the drawing ended, not
  // a frame before, keeps it smooth: ticks and frames run on separate timers. Paused, it stays where it was.
  const later = paused ? drawnAt ?? minute : minute;
  const from = !paused && drawnTo !== null && drawnTo > later - 2.5 * span && drawnTo < later ? drawnTo : later - span;
  drawnTo = paused ? null : later;
  drawnAt = later;
  let waiting = 0;
  for (const q of trains.queues.values()) waiting += q.length;
  // People, each as one or more pieces [from lon, lat, to lon, lat, frame fraction from, to, then up close: Mercator
  // offsets at from and to (keeping to the sidewalk or bike lane)]: drawn moving
  // between the two over that part of the frame and not at all outside it, so whatever they did within the frame
  // shows when it happened (a walk finished at the door or the platform, someone getting on as the vehicle pulls
  // in, off as it stops, a trip begun). Drivers and their passengers are not among them (SPEC §5.7: traffic shows as
  // the road overlay).
  const W = later - from;
  const frac = (t) => (W > 0 ? Math.min(1, Math.max(0, (t - from) / W)) : 0);
  let pos = new Float32Array(PERSON_FLOATS * (moving.length + waiting + doneLegs.length + 64));
  let modes = new Uint8Array(pos.length / PERSON_FLOATS);
  let n = 0;
  const put = (lon0, lat0, lon1, lat1, fa, fb, mode, o0 = NO_SIDE, o1 = NO_SIDE) => {
    if (PERSON_FLOATS * n === pos.length) {
      const p2 = new Float32Array(2 * pos.length); p2.set(pos); pos = p2;
      const m2 = new Uint8Array(2 * modes.length); m2.set(modes); modes = m2;
    }
    const p = PERSON_FLOATS * n;
    const still = lon0 === lon1 && lat0 === lat1; // (waiting at a platform)
    pos[p] = mercX(lon0) - AX;
    pos[p + 1] = mercY(lat0) - AY;
    pos[p + 2] = still ? pos[p] : mercX(lon1) - AX;
    pos[p + 3] = still ? pos[p + 1] : mercY(lat1) - AY;
    pos[p + 4] = W > 0 ? fa : 0;
    pos[p + 5] = W > 0 ? fb : 1;
    pos[p + 6] = o0[0] / M_MERC;
    pos[p + 7] = -o0[1] / M_MERC; // (Mercator y runs south)
    pos[p + 8] = o1[0] / M_MERC;
    pos[p + 9] = -o1[1] / M_MERC;
    modes[n++] = mode;
  };
  // Whether game minutes ta..tb fall in the frame.
  const within = (ta, tb) => (W > 0 ? tb >= from && ta <= later && tb > ta - 1e-9 : ta <= later && tb >= later);
  // A walk or bike leg (t0..t1) over game minutes ta..tb: straight pieces between the corners of its street path.
  const leg = (l, t0, t1, ta, tb) => {
    ta = Math.max(ta, from);
    tb = Math.min(tb, later);
    if (!within(ta, tb)) return;
    const d = t1 - t0 || 1;
    const g = [Math.min(1, Math.max(0, (ta - t0) / d))];
    const gb = Math.min(1, Math.max(0, (tb - t0) / d));
    const st = l.street;
    if (st && W > 0) {
      const f0 = st.f0 ?? 0;
      const total = st.cum[st.cum.length - 1] || 1;
      const corners = [];
      for (let j = 1; j < st.cum.length - 1; j++) {
        const gj = f0 + (st.cum[j] / total) * (1 - f0);
        if (gj > g[0] && gj < gb) corners.push(gj);
      }
      const every = Math.ceil(corners.length / (MAX_PIECES - 1));
      for (let j = 0; j < corners.length; j += every) g.push(corners[j]);
    }
    g.push(gb);
    const on = (x) => (st?.f0 ? Math.max(0, (x - st.f0) / (1 - st.f0)) : x);
    const at = (x) => (st ? along(st, on(x)) : [l.fx + (l.tx - l.fx) * x, l.fy + (l.ty - l.fy) * x]);
    const side = (x) => (st ? sideAlong(st, on(x)) : NO_SIDE);
    let p = at(g[0]);
    let ps = side(g[0]);
    for (let j = 1; j < g.length; j++) {
      const q = at(g[j]);
      const qs = side(g[j]);
      put(p[0], p[1], q[0], q[1], frac(t0 + g[j - 1] * d), frac(t0 + g[j] * d), l.mode, ps, qs);
      p = q;
      ps = qs;
    }
  };
  const transitMode = MODES.indexOf('transit');
  // A rider at the platform until game minute `until` (Infinity: still there): those changing lines walk to it
  // from where they got off first.
  const platformWait = (r, until) => {
    if (r.wt0 >= 0) {
      const ta = Math.max(from, r.wt0);
      const tb = Math.min(later, r.readyAt, until);
      if (within(ta, tb)) {
        const d = r.readyAt - r.wt0 || 1;
        const a = Math.min(1, Math.max(0, (ta - r.wt0) / d));
        const b = Math.min(1, Math.max(0, (tb - r.wt0) / d));
        put(r.wfx + (r.px - r.wfx) * a, r.wfy + (r.py - r.wfy) * a, r.wfx + (r.px - r.wfx) * b, r.wfy + (r.py - r.wfy) * b, frac(ta), frac(tb), transitMode);
      }
    }
    const ta = Math.max(from, r.wt0 >= 0 ? r.readyAt : r.joinAt ?? -Infinity);
    const tb = Math.min(later, until);
    if (within(ta, tb)) put(r.px, r.py, r.px, r.py, frac(ta), frac(tb), transitMode);
  };
  // Walkers and cyclists in view (zoomed in) follow streets: each leg's path is found once, a few ms a frame.
  const v = view && view.zoom >= PATH_ZOOM ? view : null;
  const deadline = performance.now() + PATH_BUDGET_MS;
  for (const tr of moving) {
    if (tr.driving) continue;
    const l = tr.legs[tr.leg];
    if (l.street === undefined && v && (l.mode === WALK || l.mode === BIKE) && performance.now() < deadline
      && Math.max(l.fx, l.tx) > v.w && Math.min(l.fx, l.tx) < v.e && Math.max(l.fy, l.ty) > v.s && Math.min(l.fy, l.ty) < v.n) {
      l.street = walkPath(walkGraph, l.mode === BIKE, l.fx, l.fy, l.tx, l.ty);
      // Found partway (it came into view): from where it is drawn now, across to its street path and on.
      const f0 = Math.min(1, Math.max(0, (from - tr.t0) / (tr.t1 - tr.t0 || 1)));
      if (l.street && f0 > 0 && f0 < 1) l.street = joinPath(l.street, l.fx + (l.tx - l.fx) * f0, l.fy + (l.ty - l.fy) * f0, f0);
    }
    leg(l, tr.t0, tr.t1, tr.t0, tr.t1);
  }
  for (const { l, t0, t1 } of doneLegs) leg(l, t0, t1, t0, t1);
  doneLegs = doneLegs.filter((d) => d.t1 > later); // (the drawing is behind: the rest of it next frame)
  for (const q of trains.queues.values()) {
    for (const r of q) {
      if (r.px === undefined) { const s = net.stops[r.stop]; r.px = s.lon; r.py = s.lat; }
      platformWait(r, Infinity);
    }
  }
  for (const r of trains.boarded ?? []) platformWait(r, r.until); // got on (or gave up) since the last frame
  trains.boarded = (trains.boarded ?? []).filter((r) => r.until > later);
  // Vehicles gone back to the depot since the last frame fade out; new ones fade in (not while paused).
  const now = performance.now();
  const listed = new Set(trains.list);
  if (paused) leaving = [];
  else {
    for (const tr of shownVehicles) {
      if (!listed.has(tr) && tr.drawnV !== undefined) leaving.push({ id: tr.id, v: tr.drawnV, m: tr.drawnM, d: tr.drawnD ?? 0, line: net.services[tr.drawnV].line, until: now + FADE_MS });
    }
    leaving = leaving.filter((g) => g.until > now);
  }
  shownVehicles = listed;
  const L = trains.list.length;
  const T = L + leaving.length;
  const tpos = new Float32Array(VEHICLE_FLOATS * T);
  const tline = new Uint16Array(T);
  const tload = new Uint8Array(T);
  const tlate = new Uint8Array(T);
  const tfade = new Uint8Array(T).fill(255);
  const tid = new Uint32Array(T); // each one's number (Trains.ids)
  const tdir = new Uint8Array(T); // which way it runs along its path (0 out, 1 back)
  const trest = new Uint8Array(T); // waiting at the end of its line
  let riding = 0;
  leaving.forEach((g, j) => {
    const o = VEHICLE_FLOATS * (L + j);
    tpos[o] = g.v;
    tpos[o + 1] = g.m;
    tpos[o + 2] = g.m;
    tpos[o + 5] = -1 - g.m; // (standing)
    tpos[o + 8] = 2;
    tline[L + j] = g.line;
    tid[L + j] = g.id;
    tdir[L + j] = g.d;
    tfade[L + j] = Math.round((255 * (g.until - now)) / FADE_MS);
  });
  trains.list.forEach((tr, i) => {
    // (fresh from the depot: it fades in as it sets off)
    if (tr.shownAt === undefined && (tr.ended || tr.t0 <= later)) tr.shownAt = paused ? now - FADE_MS : now;
    tfade[i] = tr.shownAt === undefined ? 0 : Math.round(255 * Math.min(1, (now - tr.shownAt) / FADE_MS));
    const run = trains.drawnRun(tr, later); // waiting at the end of the line: the run it ended (and its place in line)
    const o = VEHICLE_FLOATS * i;
    // How it moves over the frame (Trains.drawPieces): a run that began within it stands, or pulls up, before then as
    // its last run had it (on the same path; else where the new run starts). A line wholly out of view just goes
    // straight from where it was to where it is (as NIMBY Rails syncs off-screen trains less often).
    const coarse = !seen(net.services[run.v]);
    const list = [];
    const mEnd = trains.metresAt(run, later);
    if (W > 0) {
      const a = Math.max(from, Math.min(later, run.t0));
      if (a > from) {
        const prev = trains.drawnRun(tr, from);
        if (prev !== run && prev.v === run.v) trains.drawPieces(prev, from, a, list, coarse);
        else list.push(from, trains.metresAt(run, a), 0, 0, 2);
      }
      trains.drawPieces(run, a, later, list, coarse);
    }
    if (!list.length) list.push(from, mEnd, 0, 0, 2);
    putPieces(tpos, o, fitPieces(list, later), from, W);
    tpos[o] = run.v;
    tpos[o + 1] = list[1];
    tpos[o + 2] = mEnd;
    // To the side, at the frame's start and end (a terminal's platforms side by side: Trains.sideAt), packed into one
    // float (0: on the line).
    const s0 = trains.sideAt(trains.drawnRun(tr, from), from);
    const s1 = trains.sideAt(run, later);
    if (s0 || s1) tpos[o + 3] = (Math.round(s0 * 1000) + 2048) * 4096 + Math.round(s1 * 1000) + 2048;
    Object.assign(tr, { drawnM: mEnd, drawnV: run.v, drawnD: run.d });
    tdir[i] = run.d;
    trest[i] = tr.t0 > later ? 1 : 0;
    tlate[i] = tr.live && tr.t0 !== Infinity && tr.late > LATE_MIN ? 1 : 0;
    const line = net.services[tr.v].line;
    tline[i] = line;
    tid[i] = tr.id;
    tload[i] = Math.min(255, Math.round((255 * tr.riders.length * K) / net.lines[line].cap));
    riding += tr.riders.length;
  });
  const calls = stopCalls(later);
  postMessage({
    type: 'frame', minute, span, frameMs, travelling: (moving.length + waiting + riding) * K, onTransit: (waiting + riding) * K,
    people: { n, pos, modes }, trains: { n: T, running: L, pos: tpos, lines: tline, loads: tload, late: tlate, fade: tfade, ids: tid, dirs: tdir, rest: trest }, calls,
    from, later, called: net.signals?.calls?.size ? { lights: calledNow(net.signals, mapLights ?? [], from), ways: calledNow(net.signals, carLights ?? [], from) } : null,
  }, [pos.buffer, modes.buffer, tpos.buffer, tline.buffer, tload.buffer, tlate.buffer, tfade.buffer, tid.buffer, tdir.buffer, trest.buffer, calls.buffer]);
}

// A vehicle's panel: its line and where it is headed, what it is doing now (moving to a stop, at one, leaving its
// first stop, or waiting at the end of the line and its place in the line there), how full and how late, the
// vehicles either side of it on its run, and its line's vehicles out against the fleet it needs.
function vehicleInfo(id) {
  const tr = trains.list.find((x) => x.id === id);
  if (!tr) return { type: 'vehicle', id, gone: true };
  const sv = net.services[tr.v];
  const line = net.lines[sv.line];
  const dir = sv.dirs[tr.d];
  const last = dir.stops.length - 1;
  const stop = (k) => net.stops[dir.stops[Math.min(k, last)]]?.name ?? '';
  const info = { type: 'vehicle', id, line: line.id, express: !!line.express, toward: stop(last), riders: tr.riders.length * K, cap: line.cap, runs: tr.runs,
    since: tr.since, late: tr.live && tr.late !== undefined ? tr.late : null };
  if (tr.t0 === Infinity) {
    const q = trains.idle.get(tr.v * 2 + tr.d) ?? [];
    Object.assign(info, { state: 'waiting', at: stop(0), place: q.indexOf(tr) + 1, queue: q.length, idleSince: tr.idleSince, readyAt: tr.readyAt });
  } else if (minute < tr.t0) Object.assign(info, { state: 'leaving', at: stop(0), leaves: tr.t0 });
  else if (tr.k > 0 && minute < tr.t0 + tr.depart[tr.k - 1]) Object.assign(info, { state: 'stopped', at: stop(tr.k - 1), leaves: tr.t0 + tr.depart[tr.k - 1] });
  else Object.assign(info, { state: 'moving', next: stop(tr.k), due: tr.t0 + tr.arrive[Math.min(tr.k, last)] });
  // The nearest on the same run either side (metres along it; two in one place: the one that left first is ahead).
  if (tr.t0 <= minute) {
    const m = trains.metresAt(tr, minute);
    for (const o of trains.onRoad.get(tr.v * 2 + tr.d) ?? []) {
      if (o === tr || o.t0 > minute) continue;
      const g = trains.metresAt(o, minute) - m;
      if (g > 0 || (g === 0 && o.seq < tr.seq)) { if (!info.ahead || g < info.ahead.m) info.ahead = { id: o.id, m: g }; }
      else if (!info.behind || -g < info.behind.m) info.behind = { id: o.id, m: -g };
    }
  }
  let running = 0;
  let waiting = 0;
  for (const o of trains.list) if (net.services[o.v].line === sv.line) { if (o.t0 === Infinity) waiting++; else running++; }
  const h = headway(net, tr.v, kindOf(minute), Math.floor(minute / 60) % 24);
  info.onLine = { running, waiting, every: h === Infinity ? null : h, fleet: sv.road && net.streets && h !== Infinity ? trains.fleetOf(sv.line, minute, h) : null };
  return info;
}

// A vehicle's pieces of motion for a frame (Trains.drawPieces: [minute, metres, speed, acceleration, kind] each),
// cut to VEHICLE_PIECES by joining neighbours into straight pieces (never faster than it goes: its average over them),
// the shortest first and stops last (so the map still shows it standing at them). b: the frame's end.
function fitPieces(list, b) {
  const n = list.length / 5;
  if (n <= VEHICLE_PIECES) return list;
  const P = [];
  for (let i = 0; i < n; i++) P.push(list.slice(5 * i, 5 * i + 5));
  const endOf = (i) => (i + 1 < P.length ? P[i + 1][0] : b);
  const mEnd = (i) => { const dt = endOf(i) - P[i][0]; return P[i][1] + P[i][2] * dt + 0.5 * P[i][3] * dt * dt; };
  while (P.length > VEHICLE_PIECES) {
    let best = -1;
    let bc = Infinity;
    for (let i = 0; i + 1 < P.length; i++) {
      // (never across a hop: a loop back to its start, the same place at other metres)
      if (Math.abs(mEnd(i) - P[i + 1][1]) > 0.5) continue;
      const c = endOf(i + 1) - P[i][0] + (P[i][4] === 1 || P[i + 1][4] === 1 ? 1e9 : 0);
      if (c < bc) { bc = c; best = i; }
    }
    if (best < 0) { P.length = VEHICLE_PIECES; break; }
    const t1 = endOf(best + 1);
    const m1 = mEnd(best + 1);
    const [t0, m0] = P[best];
    const still = Math.abs(m1 - m0) < 1e-3;
    P.splice(best, 2, [t0, m0, still || t1 <= t0 ? 0 : (m1 - m0) / (t1 - t0), 0, still ? 2 : 0]);
  }
  return P.flat();
}

// Pieces into a frame's vehicle record from float o + 4 (map/movers.js): [from (fraction of the frame), metres
// (−1 − metres standing other than at a stop), speed and half the acceleration (per frame and frame²)], ended by a
// from past 1.
function putPieces(tpos, o, list, from, W) {
  const n = list.length / 5;
  for (let j = 0; j < n; j++) {
    const i = 5 * j;
    const p = o + 4 + 4 * j;
    tpos[p] = j && W > 0 ? (list[i] - from) / W : 0;
    tpos[p + 1] = list[i + 4] === 2 ? -1 - list[i + 1] : list[i + 1];
    tpos[p + 2] = list[i + 2] * W;
    tpos[p + 3] = 0.5 * list[i + 3] * W * W;
  }
  if (n < VEHICLE_PIECES) tpos[o + 4 + 4 * n] = 2;
}

// A walker's street path found partway along its straight line, at fraction f0: from (x, y), where it is drawn
// now, straight to the point f0 along the street path and on along it. Fractions of the leg from f0 to 1 map onto
// the joined path (its f0).
function joinPath(p, x, y, f0) {
  const total = p.cum[p.cum.length - 1];
  const m = f0 * total;
  let i = 0;
  while (i < p.cum.length - 1 && p.cum[i] <= m) i++;
  const [ax, ay] = along(p, f0);
  const [sx, sy] = sideAlong(p, f0);
  const lon = [x, ax];
  const lat = [y, ay];
  const ox = [0, sx]; // (where it is drawn now: as it was, then across to its side of the street)
  const oy = [0, sy];
  for (let j = i; j < p.cum.length; j++) { lon.push(p.lon[j]); lat.push(p.lat[j]); ox.push(p.ox?.[j] ?? 0); oy.push(p.oy?.[j] ?? 0); }
  const out = { lon: Float64Array.from(lon), lat: Float64Array.from(lat), cum: new Float64Array(lon.length), f0,
    ox: Float64Array.from(ox), oy: Float64Array.from(oy) };
  for (let j = 1; j < lon.length; j++) out.cum[j] = out.cum[j - 1] + Math.hypot((lon[j] - lon[j - 1]) * net.kx, (lat[j] - lat[j - 1]) * net.ky);
  return out;
}

// Whether any of a service's path is in the map's view (with a margin of a quarter of the view each way).
function seen(sv) {
  if (!view) return true;
  if (!sv.bbox) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < sv.path.length; i += 2) {
      b[0] = Math.min(b[0], sv.path[i]); b[1] = Math.min(b[1], sv.path[i + 1]);
      b[2] = Math.max(b[2], sv.path[i]); b[3] = Math.max(b[3], sv.path[i + 1]);
    }
    sv.bbox = b;
  }
  const mx = (view.e - view.w) / 4;
  const my = (view.n - view.s) / 4;
  const [w, so, e, n] = sv.bbox;
  return e > view.w - mx && w < view.e + mx && n > view.s - my && so < view.n + my;
}

// People on and off at stops in view since the last frame, summed by platform (a line at a stop): per platform
// [lon, lat, on, off, colour (0xRRGGBB), stop] (real people), the busiest MAX_CALLS. The platform is where the
// line's vehicles stop, so each line of a transfer station has its own numbers. Recording starts when the map is
// zoomed in with the numbers on.
function stopCalls(later) {
  const want = view && view.calls && view.zoom >= CALL_ZOOM;
  const c = trains.calls;
  trains.calls = want ? [] : null;
  if (!c?.length || !want) return new Float32Array(0);
  const sum = new Map();
  for (let i = 0; i < c.length; i += 6) {
    // (the drawing is behind the sim: calls since then are shown when the vehicle is drawn there)
    if (c[i + 5] > later) { trains.calls.push(...c.slice(i, i + 6)); continue; }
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
  // The last 24 hours (or since the game opened): riders and people left behind; vehicles running and how full,
  // averaged over the whole time and in the busiest hour (an hour counts once it has run 10 minutes).
  countRiders();
  const day = {};
  let mins = 0;
  for (const H of hours) {
    mins += H.mins;
    const hr = {};
    net.lines.forEach((l, i) => {
      if (!lines[l.id] || i >= H.b.length) return;
      const d = (day[l.id] ??= { riders: 0, left: 0, veh: 0, on: 0, cap: 0, runPeak: 0, fullPeak: 0 });
      const h = (hr[l.id] ??= [0, 0, 0]);
      d.riders += H.b[i];
      d.left += H.l[i];
      d.veh += H.veh[i]; h[0] += H.veh[i];
      d.on += H.on[i]; h[1] += H.on[i];
      d.cap += H.cap[i]; h[2] += H.cap[i];
    });
    if (H.mins < 10) continue;
    for (const [id, [v, o, c]] of Object.entries(hr)) {
      day[id].runPeak = Math.max(day[id].runPeak, v / H.mins);
      if (c) day[id].fullPeak = Math.max(day[id].fullPeak, o / c);
    }
  }
  for (const [id, d] of Object.entries(day)) {
    lines[id].day = { riders: d.riders, left: d.left, hours: mins / 60, runPeak: d.runPeak, runAvg: mins ? d.veh / mins : 0,
      fullPeak: d.fullPeak, fullAvg: d.cap ? d.on / d.cap : 0 };
  }
  // On-time and bunched: the last 24 hours, and the last 7 days with today so far.
  const REL = ['timed', 'onTime', 'departed', 'bunched'];
  const r24 = {};
  for (const H of hours) {
    net.lines.forEach((l, i) => {
      if (!lines[l.id] || !(H.timed[i] || H.departed[i])) return;
      const o = (r24[l.id] ??= { timed: 0, onTime: 0, departed: 0, bunched: 0 });
      for (const key of REL) o[key] += H[key][i] ?? 0;
    });
  }
  const sofar = reliability();
  for (const [id, s] of Object.entries(lines)) {
    if (!sofar[id] && !r24[id]) continue;
    const w = { timed: 0, onTime: 0, departed: 0, bunched: 0, ...sofar[id] };
    for (const d of week) for (const key of REL) w[key] += d[id]?.[key] ?? 0;
    s.reliability = { day: r24[id] ?? null, week: w };
  }
  // Fares, paid trips and vehicle-hours by line id over the last 24 hours (the Finance tab's live column).
  const vehicleHours = {};
  let fares = 0;
  let trips = 0;
  const streams = Object.fromEntries(STREAMS.map((s) => [s, 0]));
  for (const H of hours) {
    fares += H.fares;
    trips += H.trips;
    for (const s of STREAMS) streams[s] += H[s];
    net.lines.forEach((l, i) => { if (H.vh[i]) vehicleHours[l.id] = (vehicleHours[l.id] ?? 0) + H.vh[i] / 60; });
  }
  postMessage({
    type: 'stats',
    lines,
    span: span24(),
    modes: Object.fromEntries(MODES.map((m, i) => [m, modesToday[i]])),
    money: money && { fares, trips, ...streams, vehicleHours },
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
// A light for each road into a signalled junction (a divided road's two crossings are one junction), facing the
// traffic coming in: up close at its stop line on its right-hand side (geo: metres out from the middle, metres to the
// left looking out). A crossing partway along a street: one each way.
function signalsForMap(P) {
  const n = P.C.length;
  const { E, N, kx, ky } = P;
  const pos = [];
  const timing = [];
  const lights = [];
  const geo = [];
  const LOST = 4;
  const adj = new Map();
  for (let k = 0; k < E.a.length; k++) {
    if (E.cls[k] >= 8 || E.a[k] === E.b[k]) continue; // (trails)
    for (const v of [E.a[k], E.b[k]]) { if (!adj.has(v)) adj.set(v, []); adj.get(v).push(k); }
  }
  const deg = (v) => adj.get(v)?.length ?? 0;
  const xy = (v) => [(N[2 * v] / 1e5) * kx, (N[2 * v + 1] / 1e5) * ky];
  const node = new Int32Array(n).fill(-1);
  for (const [v, c] of P.nodeSig) if (node[c] < 0 && deg(v) > 2) node[c] = v;
  for (const [k, list] of P.edgeSig) {
    for (const [at, c] of list) {
      if (node[c] >= 0) continue;
      if (at < 35 && deg(E.a[k]) > 2) node[c] = E.a[k];
      else if (E.len[k] - at < 35 && deg(E.b[k]) > 2) node[c] = E.b[k];
    }
  }
  // (every street at it removed: no light)
  const roadsAt = new Uint8Array(n);
  for (const [v, c] of P.nodeSig) if (deg(v)) roadsAt[c] = 1;
  for (const [k, list] of P.edgeSig) if (E.cls[k] < 8) for (const [, c] of list) roadsAt[c] = 1;
  const bare = (c) => !roadsAt[c];
  const half = (k) => E.lanes[k] * 1.65 + 1; // (the road surface each side of an edge, with a little curb space)
  const put = (cx, cy, ux, uy, along, side, ph, c) => {
    pos.push(mercX(cx / kx) - AX, mercY(cy / ky) - AY, ux, -uy); // (Mercator y runs south)
    timing.push(P.C[c], ph ? P.off[c] + P.gMaj[c] + LOST : P.off[c], ph ? P.gMin[c] : P.gMaj[c], 0);
    geo.push(along, side);
    lights.push(2 * c + ph);
  };
  // A junction's signals are often mapped on each road into it, each its own cluster: drawn once, each road's light
  // timed by the cluster on that road (the one its traffic waits for), else the first.
  const groupOf = (v) => {
    const group = [v];
    for (let i = 0; i < group.length && group.length < 6; i++) {
      for (const k of adj.get(group[i]) ?? []) {
        const o = E.a[k] === group[i] ? E.b[k] : E.a[k];
        if (E.len[k] < 30 && deg(o) > 2 && !group.includes(o)) group.push(o);
      }
    }
    return group;
  };
  // The cluster signalled on edge k at its end v (the other end may have its own).
  const onEdge = (k, v) => {
    let best = [60, undefined];
    for (const [at, c] of P.edgeSig.get(k) ?? []) { const m = E.a[k] === v ? at : E.len[k] - at; if (m < best[0]) best = [m, c]; }
    return best[1];
  };
  const drawn = new Set();
  for (let c = 0; c < n; c++) {
    if (bare(c)) continue;
    if (node[c] < 0) { // (partway along a street: the major road both ways)
      const ux = Math.cos(P.majB[c]);
      const uy = Math.sin(P.majB[c]);
      put(P.x[c], P.y[c], ux, uy, 3, 7, 0, c);
      put(P.x[c], P.y[c], -ux, -uy, 3, 7, 0, c);
      continue;
    }
    // The junction: its node, and any joined to it by short pieces inside it.
    const group = groupOf(node[c]);
    const key = Math.min(...group);
    if (drawn.has(key)) continue;
    drawn.add(key);
    const pts = group.map(xy);
    const cx = pts.reduce((t, p) => t + p[0], 0) / pts.length;
    const cy = pts.reduce((t, p) => t + p[1], 0) / pts.length;
    const pieces = [];
    let radius = 0;
    group.forEach((g, gi) => {
      for (const k of adj.get(g)) {
        const o = E.a[k] === g ? E.b[k] : E.a[k];
        if (group.includes(o)) continue;
        const [ox, oy] = xy(o);
        const d = Math.hypot(ox - pts[gi][0], oy - pts[gi][1]) || 1;
        pieces.push({ k, v: g, p: pts[gi], u: [(ox - pts[gi][0]) / d, (oy - pts[gi][1]) / d] });
        radius = Math.max(radius, Math.hypot(pts[gi][0] - cx, pts[gi][1] - cy) + half(k));
      }
    });
    const legs = [];
    for (const p of pieces) {
      const leg = legs.find((g) => {
        const dot = g[0].u[0] * p.u[0] + g[0].u[1] * p.u[1];
        return dot > 0.95 || (dot > 0.7 && E.name[g[0].k] && E.name[g[0].k] === E.name[p.k]);
      });
      if (leg) leg.push(p); else legs.push([p]);
    }
    for (const leg of legs) {
      let ux = 0;
      let uy = 0;
      for (const p of leg) { ux += p.u[0]; uy += p.u[1]; }
      const L = Math.hypot(ux, uy) || 1;
      ux /= L;
      uy /= L;
      let side = 0; // (to the left looking out: the right of the traffic coming in)
      for (const p of leg) side = Math.max(side, (p.p[0] - cx + 15 * p.u[0]) * -uy + (p.p[1] - cy + 15 * p.u[1]) * ux + half(p.k));
      const k = leg[0].k;
      const own = leg.map((p) => onEdge(p.k, p.v)).find((x) => x !== undefined);
      const cl = own ?? c;
      if (leg.every((p) => freeAt(P, cl, p.k))) continue; // (a road over or under the junction: no light)
      const ph = phaseOf(P, cl, k);
      put(cx, cy, ux, uy, Math.min(30, Math.max(6, radius + 2)), side + 0.5, ph, cl);
    }
  }
  mapLights = lights;
  return { n: timing.length / 4, pos: Float32Array.from(pos), timing: Float32Array.from(timing), geo: Float32Array.from(geo) };
}

// Vehicle-hours by line id (an edited line's old versions count under its id).
function hoursByLine() {
  const out = {};
  net.lines.forEach((l, i) => { if (money.vh[i]) out[l.id] = (out[l.id] ?? 0) + money.vh[i] / 60; });
  if (restored?.day === today) for (const [id, r] of Object.entries(restored.lines)) if (r.vh) out[id] = (out[id] ?? 0) + r.vh / 60;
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
  if (restored?.day === day) {
    for (const [id, r] of Object.entries(restored.lines)) {
      const o = (lines[id] ??= { boardings: 0, leftBehind: 0 });
      o.boardings += r.boardings;
      o.leftBehind += r.leftBehind;
    }
  }
  // Where along each line people were left behind (feedback after M6): by direction (named for its last stop),
  // the stops in order with how many were first left there, all day and by service period (SERVICE_PERIODS order);
  // a line's versions and branches merge by name.
  const P = SERVICE_PERIODS.length;
  net.services.forEach((s, v) => {
    const o = lines[net.lines[s.line].id];
    if (!o?.leftBehind) return;
    s.dirs.forEach((dir) => {
      const to = net.stops[dir.stops.at(-1)].name;
      o.where ??= [];
      let w = o.where.find((x) => x.to === to);
      if (!w) { w = { to, stops: [] }; o.where.push(w); }
      dir.stops.forEach((st, k) => {
        const by = Array.from({ length: P }, (_, p) => trains.leftAt[(dir.node0 + k) * P + p] ?? 0);
        const n = by.reduce((a, b) => a + b, 0);
        if (n <= 0) return;
        const name = net.stops[st].name;
        const e = w.stops.find((x) => x[0] === name);
        if (e) { e[1] += n; by.forEach((x, p) => { e[4][p] += x; }); } else w.stops.push([name, n, net.stops[st].lon, net.stops[st].lat, by]);
      });
    });
  });
  postMessage({ type: 'ledger', day, kind: kindOf(day * DAY_MIN), fares: money.fares, trips: money.trips, ...Object.fromEntries(STREAMS.map((s) => [s, money[s]])), vehicleHours: hoursByLine(),
    capped: travel.counts.capped((travel.fares ?? normalizeFares()).cap) * K, lines });
}

// The day so far, for the game to save: everything restoreDay takes back. Only what is new of what only grows: the
// trips since the last one (from trips.start) and the hours counted since.
let tripsSaved = 0; // rows
let hoursSaved = new WeakSet(); // closed hours, packed
let snapAt = null; // game minute of the last one
function daySnapshot() {
  const trips = tripLog.copy(tripsSaved);
  tripsSaved = tripLog.n;
  snapAt = minute;
  const packed = packHours().filter((p) => !hoursSaved.has(p));
  for (const H of hours) if (H.packed) hoursSaved.add(H.packed);
  const lines = {};
  const add = (id, b, l, vh) => {
    const o = (lines[id] ??= { boardings: 0, leftBehind: 0, vh: 0 });
    o.boardings += b;
    o.leftBehind += l;
    o.vh += vh;
  };
  net.lines.forEach((l, i) => add(l.id, trains.boardings[i] ?? 0, trains.leftBehind[i] ?? 0, money.vh[i] ?? 0));
  if (restored?.day === today) for (const [id, r] of Object.entries(restored.lines)) add(id, r.boardings, r.leftBehind, r.vh);
  return { day: today, minute, trips, devs: [...devTrips], events: [...eventTrips], gates: gateIn ? [...gateIn] : null,
    fares: money.fares, paid: money.trips, streams: STREAMS.map((s) => money[s]), parked: [parked, parkedDay].map((p) => (p ? Float32Array.from(p) : null)),
    docks: travel.share.list.filter((s) => s.rides || s.missed || s.before || s.missedBefore).map((s) => [s.id, s.rides, s.missed, s.before, s.missedBefore]), modes: [...modesToday], lines, hours: packed };
}

function restoreDay(s) {
  if (s.day !== today) return;
  for (const t of s.trips) tripLog.append(t);
  tripsSaved = 0; // (its rows are numbered afresh: saved whole once)
  const merge = (map, rows) => { for (const [k, [a, b]] of rows) { const v = map.get(k) ?? [0, 0]; v[0] += a; v[1] += b; map.set(k, v); } };
  merge(devTrips, s.devs);
  merge(eventTrips, s.events);
  if (s.gates) {
    gateIn ??= new Float64Array(2 * city.gateways.length);
    s.gates.forEach((v, i) => { if (i < gateIn.length) gateIn[i] += v; });
  }
  money.fares += s.fares;
  money.trips += s.paid;
  STREAMS.forEach((k, i) => { money[k] += s.streams?.[i] ?? 0; });
  if (s.parked) {
    s.parked[0].forEach((v, i) => { parked[i] += v; });
    parkedDay = s.parked[1];
  }
  const docks = new Map((s.docks ?? []).map((r) => [r[0], r]));
  for (const q of travel.share.list) {
    const r = docks.get(q.id);
    if (r) { q.rides += r[1]; q.missed += r[2]; q.before = r[3]; q.missedBefore = r[4]; }
  }
  s.modes.forEach((v, i) => { modesToday[i] += v; });
  restored = { day: s.day, lines: s.lines };
}

// The share of residents, and of the jobs they and commuters have, within a walk of these bike share stations
// ([[lon, lat], …]): {homes, jobs}, 0–1.
function shareCover(list) {
  const R = KNOBS.bikeShareM;
  const grid = new Map();
  const cell = (x, y) => Math.floor(x / R) * 100003 + Math.floor(y / R);
  for (const [lon, lat] of list) {
    const p = [lon * net.kx, lat * net.ky];
    const key = cell(...p);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(p);
  }
  const near = new Int8Array(city.blon.length).fill(-1); // by building
  const at = (b) => {
    if (near[b] >= 0) return near[b];
    const x = city.blon[b] * net.kx;
    const y = city.blat[b] * net.ky;
    near[b] = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const p of grid.get(cell(x + R * i, y + R * j)) ?? []) if (Math.hypot(p[0] - x, p[1] - y) < R) near[b] = 1;
    return near[b];
  };
  const A = city.agents;
  const n = [0, 0, 0, 0];
  for (let i = 0; i < A.n; i++) {
    if (A.home[i] >= 0) { n[0]++; n[1] += at(A.home[i]); }
    if (A.anchor[i] >= 0 && (A.role[i] === 1 || A.role[i] === 5)) { n[2]++; n[3] += at(A.anchor[i]); }
  }
  return { homes: n[1] / Math.max(1, n[0]), jobs: n[3] / Math.max(1, n[2]) };
}

// The day's finished trips (triplog.js), K people each.
function postTrips(day) {
  const t = tripLog.take();
  tripsSaved = 0;
  const devs = [...devTrips].map(([id, [all, transit]]) => [id, all, transit]);
  devTrips.clear();
  const gates = [];
  if (gateIn) for (let g = 0; 2 * g < gateIn.length; g++) if (gateIn[2 * g] || gateIn[2 * g + 1]) gates.push([g, gateIn[2 * g], gateIn[2 * g + 1]]);
  gateIn = null;
  const events = [...eventTrips].map(([d, [all, transit]]) => [d, all, transit]);
  for (const d of eventTrips.keys()) if (d < day - 1) eventTrips.delete(d);
  postMessage({ type: 'trips', day, kind: kindOf(day * DAY_MIN), k: K, ...t, devs, gates, events, roads: roadDay(day) },
    [t.from.buffer, t.to.buffer, t.mode.buffer, t.purpose.buffer, t.hour.buffer, t.min.buffer]);
}

function presence() {
  const counts = new Int32Array(city.nz);
  for (let i = 0; i < where.length; i++) if (where[i] >= 0) counts[where[i]] += K;
  postMessage({ type: 'presence', minute, counts }, [counts.buffer]);
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'clock') clockSet(m.minute);
  if (m.type === 'skimmer') setSkimmer(m.port);
  if (m.type === 'trafficWatch') watched = m.list;
  if (m.type === 'bikeParks') { bikeParkList = m.list; if (travel) setBikeParks(travel, bikeParkList); }
  if (m.type === 'pricing') {
    const charges = (l) => JSON.stringify(l.filter((a) => a.type === 'charge'));
    const changed = charges(areas) !== charges(m.areas);
    areas = m.areas;
    if (travel) setLevy();
    if (changed) remakeRoads();
  }
  if (m.type === 'parking') { parkSupply = m.supply; if (travel) setParking(travel, parkSupply); }
  if (m.type === 'lots') { lotList = m.list; if (travel) setLots(travel, lotList); }
  if (m.type === 'lotUse' && travel) {
    postMessage({ type: 'lotUse', rows: travel.lots.map((p) => [p.id, p.used * K, Math.max(p.last ?? 0, p.peak) * K, p.room * K]) });
  }
  if (m.type === 'areaCount' && booted) postMessage({ type: 'areaCount', req: m.req, ...areaCount(m.ring) });
  if (m.type === 'zoneParking' && booted) {
    const cars = parkedDay ?? parked;
    postMessage({ type: 'zoneParking', zone: m.zone, work: cars[2 * m.zone], other: cars[2 * m.zone + 1], whole: !!parkedDay });
  }
  if (m.type === 'bikeShare') { bikeShareList = m.list; if (travel) setBikeShare(travel, bikeShareList); }
  // Each bike share station's rides (out and in) and people turned away, today and yesterday.
  if (m.type === 'shareUse' && travel) {
    postMessage({ type: 'shareUse', rows: travel.share.list.map((s) => [s.id, s.rides, s.missed, s.before, s.missedBefore]) });
  }
  if (m.type === 'shareCover' && city) postMessage({ type: 'shareCover', req: m.req, ...shareCover(m.list) });
  if (m.type === 'bikeParkUse' && travel) {
    const p = travel.bikeParks.find((q) => q.ids.includes(m.id));
    if (p) postMessage({ type: 'bikeParkUse', id: m.id, used: p.used * K, peak: p.peak * K, spaces: p.room * K });
  }
  if (m.type === 'winterClearing' && winterClearing !== !!m.on) { winterClearing = !!m.on; if (booted) startBikeJob(); }
  if (m.type === 'streets') {
    const changed = JSON.stringify(m.list) !== JSON.stringify(playerStreets);
    playerStreets = m.list;
    streetsSet();
    if (booted && changed) rebuildStreets();
  }
  if (m.type === 'refit') { if (booted) refitRoutes(m.routes); else refitWaiting = m.routes; }
  if (m.type === 'files') postMessage({ type: 'files', urls: [self.location.href, ...performance.getEntriesByType('resource').map((e) => e.name)] });
  if (m.type === 'restoreDay') { if (money) restoreDay(m.day); else pendingRestore = m.day; }
  if (m.type === 'kept') {
    kept = new Map(m.rows);
    if (booted) { restoreRoads(); restoreCrowd(); remakeRoads(); startTransitJob(transitOcc, true); }
  }
  if (m.type === 'restoreHours') { if (money) restoreHours(m.hours); else pendingHours = m.hours; }
  if (m.type === 'daySnapshot' && money && trains && (m.all || snapAt !== minute)) {
    if (m.all) { tripsSaved = 0; hoursSaved = new WeakSet(); } // (the last one couldn't be saved)
    const s = daySnapshot();
    postMessage({ type: 'day', ...s }, [s.trips.from.buffer, s.trips.to.buffer, s.trips.mode.buffer, s.trips.purpose.buffer,
      s.trips.hour.buffer, s.trips.min.buffer]);
  }
  if (m.type === 'speed') speed = m.value;
  if (m.type === 'pause') paused = m.value;
  if (m.type === 'settings') {
    setDestMethod(m.dest);
    if (freightOn !== (m.freight === 'trips')) {
      freightOn = !freightOn;
      if (roads) { freight = freightOn ? freightFlows(roads, city.zones, city.gateways) : null; remakeRoads(); }
    }
    if (m.frames) frameTicks = Math.max(1, Math.round(1000 / m.frames / TICK_MS));
  }
  // Developments' totals (game/developments.js); people move in before the next day is planned.
  if (m.type === 'events') { events = m.events; if (city) city.events = events; }
  if (m.type === 'develop') for (const d of m.devs) pendingDevs.set(d.id, d);
  if (m.type === 'demolish') for (const x of m.list) pendingDemos.set(x.id, x);
  // A site being planned, or buildings to demolish (ring, sim, devs): who it would displace.
  if (m.type === 'underLot') postMessage({ type: 'underLot', req: m.req, ...(growth ? underLot(growth, city, m) : { pending: true }) });
  if (m.type === 'lines' && city) { nameStations(net, m.names ?? {}); railStops = [...cityRailStops, ...(m.stations ?? [])]; setLines(m.lines, m.suspend ?? []); restoreLines(); }
  // The city's streetcar lines on the player's timetable (feedback after M6): {lineId: {weekday: [24], …}}; a line
  // left out goes back to its own service. Dispatch reads trips an hour as it goes, so it takes effect at once.
  if (m.type === 'tph' && city) {
    for (const l of net.lines) {
      if (l.player || l.retired) continue;
      if (m.lines[l.id]) { if (!nativeTph.has(l.id)) nativeTph.set(l.id, l.tph); l.tph = m.lines[l.id]; }
      else if (nativeTph.has(l.id)) { l.tph = nativeTph.get(l.id); nativeTph.delete(l.id); }
      if (l.mode !== 'streetcar') continue;
      l.came ??= [l.cap, l.lengthM];
      [l.cap, l.lengthM] = m.cars?.[l.id] ?? l.came;
    }
    postMessage({ type: 'lengths', lines: lineInfo() });
  }
  if (m.type === 'works') {
    works = m.sites;
    if (roads) applyWorks(roads, works, city.kx, city.ky);
  }
  if (m.type === 'view') view = m;
  if (m.type === 'cars' && !carsWanted) { carsWanted = true; postCars(true); }
  // A fare policy: from the next midnight, or at once before the game starts (`now`).
  if (m.type === 'fares') {
    const p = normalizeFares(m.policy);
    if (m.now && !travel?.counts) pendingFares = p;
    else if (m.now) travel.fares = p;
    else pendingFares = p;
  }
  if (m.type === 'stop' && city) {
    const s = net.stopIndex.get(m.id);
    if (s === undefined) postMessage({ type: 'stop', id: m.id, waiting: 0, on: 0, from: 0, to: 0, lines: [] });
    else {
      countRiders();
      const [on, from, to] = stopTotals().get(s) ?? [0, 0, 0];
      postMessage({ type: 'stop', id: m.id, waiting: trains.waitingAt(s), on, from, to,
        lines: [...new Set(net.stops[s].lines.map((li) => net.lines[li].id))] });
    }
  }
  if (m.type === 'vehicle' && city) postMessage(vehicleInfo(m.id));
  // A line's stops in order (its services' way out, each stop once), with who is waiting for it now and its riders there in the
  // last 24 hours (stopTotals): the Stations subtab of a line's panel.
  if (m.type === 'lineStops' && city) {
    countRiders();
    const lis = new Set(net.lines.flatMap((l, i) => (l.id === m.line && !l.retired ? [i] : [])));
    const at = new Map(); // stop → its place in the list
    const waiting = new Map();
    for (const sv of net.services) {
      if (!lis.has(sv.line)) continue;
      sv.dirs.forEach((dir, d) => dir.stops.forEach((st, k) => {
        if (!at.has(st)) at.set(st, d === 0 ? at.size : at.size + 1e6); // (stops only on the way back go last)
        waiting.set(st, (waiting.get(st) ?? 0) + (trains.queues.get(dir.node0 + k)?.length ?? 0));
      }));
    }
    const riders = stopTotals(new Set([m.line]));
    const rows = [...at.keys()].sort((a, b) => at.get(a) - at.get(b)).map((st) => {
      const x = net.stops[st];
      const [on, from, to] = riders.get(st);
      return { id: x.id, name: x.name, lon: x.lon, lat: x.lat, waiting: (waiting.get(st) ?? 0) * K, on, from, to };
    });
    postMessage({ type: 'lineStops', line: m.line, rows });
  }
  // The Stations tab: the stops with the most (or least) of a column, on these lines (ids; null: all).
  if (m.type === 'stations' && city) {
    countRiders();
    const only = m.lines && new Set(m.lines);
    const lines = new Map(); // stop -> the ids of the lines running there
    for (const sv of net.services) {
      const id = net.lines[sv.line].id;
      if (sv.retired || (only && !only.has(id))) continue;
      for (const dir of sv.dirs) for (const s of dir.stops) { if (!lines.has(s)) lines.set(s, new Set()); lines.get(s).add(id); }
    }
    const riders = stopTotals(only);
    const rows = [...lines].map(([s, ids]) => {
      const x = net.stops[s];
      const [on, from, to] = riders.get(s);
      return { id: x.id, name: x.name, lon: x.lon, lat: x.lat, lines: [...ids], on, from, to };
    }).sort((a, b) => m.dir * (a[m.key] - b[m.key])).slice(0, m.most);
    postMessage({ type: 'stations', filter: m.filter, rows });
  }
  if (m.type === 'project' && city) project(m);
  // Transit access by zone (land value): light (well under a second in all), so it runs at once in short slices
  // a tick, whatever the game speed.
  if (m.type === 'access' && city && !accessState) {
    accessState = { job: job(accessJob(net, city, city.zones.jobsTotal, walking.zone, m.centres ?? []), accessJobSteps(city), { urgent: true, late: DAY_MIN / 2 }), deadline: minute };
  }
  // A building's panel: its people now. Real counts as the game began, less those who moved to developments (an
  // agent is K people); pupils and students from the agents who study there.
  if (m.type === 'building' && city) {
    const A = city.agents;
    const at = new Map(m.ids.filter((b) => b >= 0 && b < city.bres.length).map((b) => [b, 0]));
    let homes = 0;
    let workers = 0;
    let study = 0;
    for (let i = 0; i < A.n; i++) {
      if (at.has(A.home[i])) homes++;
      if (at.has(A.anchor[i])) {
        if (A.role[i] === 1 || A.role[i] === 5) workers++;
        else if (A.role[i] === 2 || A.role[i] === 3) study++;
      }
    }
    let res = 0;
    let jobs = 0;
    let homes0 = 0;
    let workers0 = 0;
    const cats = new Set();
    for (const b of at.keys()) {
      res += city.bres[b];
      jobs += city.bjobs[b];
      homes0 += city.bhomes[b];
      workers0 += city.bworkers[b];
      if (city.bcat[b] >= 0) cats.add(CATEGORIES[city.bcat[b]]);
    }
    postMessage({ type: 'building', req: m.req, residents: Math.max(0, Math.round(res - K * Math.max(0, homes0 - homes))),
      jobs: Math.max(0, Math.round(jobs - K * Math.max(0, workers0 - workers))), students: study * K, cats: [...cats] });
  }
  // The zone panel: who lives in developments' homes now (ids), with where they came from (growth.js counts).
  if (m.type === 'devPeople' && city && growth) {
    const A = city.agents;
    const at = new Set();
    const from = new Map();
    let returned = 0;
    let newcomers = 0;
    for (const id of m.ids) {
      const s = growth.devs.get(id);
      if (!s || s.use === 'school') continue;
      at.add(s.b);
      for (const [z, n] of s.from) from.set(z, (from.get(z) ?? 0) + n);
      returned += s.returned;
      newcomers += s.newcomers;
    }
    let n = 0, kids = 0, seniors = 0, low = 0, adults = 0, car = 0, bike = 0, work = 0;
    for (let i = 0; i < A.n; i++) {
      if (!at.has(A.home[i])) continue;
      n++;
      if (A.age[i] <= 1) kids++;
      if (A.age[i] === 5) seniors++;
      if (A.lowIncome[i]) low++;
      if (A.bike[i]) bike++;
      if (A.age[i] >= 3) { adults++; if (A.car[i]) car++; }
      if (A.role[i] === 1 || A.role[i] === 4) work++;
    }
    postMessage({ type: 'devPeople', req: m.req, n, kids, seniors, low, adults, car, bike, work, returned, newcomers,
      from: [...from].sort((a, b) => b[1] - a[1]) });
  }
  if (m.type === 'place' && busGraph)postMessage({ type: 'place', req: m.req, name: placeName(busGraph, m.lon, m.lat, m.bearing) });
  if (m.type === 'route' && busGraph) {
    const r = routeThrough(busGraph, m.waypoints, railStops);
    if (r.error) { postMessage({ type: 'route', req: m.req, error: r.error }); return; }
    const removed = m.removed ?? [];
    const added = m.added ?? [];
    const st = routeStops(busGraph, r, railStops, removed, added);
    const dirs = [[r.out, st.out], [r.back, st.back]].map(([d, stops]) => ({ path: d.path, lengthM: d.lengthM, stops, ...roadAlong(busGraph, d) }));
    postMessage({ type: 'route', req: m.req, wpAt: r.out.wpAt, choices: st.choices, count: st.count, removed, added, dirs, runMin: runMinutes(dirs), laneShare: laneShare(dirs) });
  }

};

boot().catch((err) => postMessage({ type: 'error', message: err.message }));
