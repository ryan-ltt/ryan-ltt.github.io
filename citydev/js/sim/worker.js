// The simulation worker (SPEC §11): owns the clock, the people and the trains. The main thread only draws.
//
// Messages in:  {type: 'speed', value}  ·  {type: 'pause', value}
//               {type: 'lines', lines}  (the player's lines, all of them, in rail.json's line format plus
//                `stops`: definitions of stops not in rail.json; takes effect at once, see setPlayerLines)
// Messages out: {type: 'ready', anchor, ...}
//               {type: 'frame', minute, span, people: {n, pos, modes}, trains: {n, pos, lines, loads},
//                travelling, onTransit}  (2×/s while running; one last one on pause). For people `pos` holds
//                where each is now and where it will be one frame later (x0, y0, x1, y1), in Web Mercator
//                units relative to `anchor`; for trains (path row, metres now, metres one frame later, 0),
//                along the service paths sent once in `ready` (`paths`: rows of points every `pathStep`
//                metres), so the GPU moves trains along their track between frames at any speed.
//               {type: 'presence', minute, counts}  (people in each zone right now, real people, hourly)
//               {type: 'stats', lines: {boardings, onBoard, leftBehind}, modes}  (people today, 1×/s)
//               {type: 'network', lines, rows, paths, pathRows}  (after an edit: every line, retired ones
//                flagged, and the path rows of new services to add to the GPU texture)
//               {type: 'traffic', period, kind, ratios}  (each period: how much slower than free flow each
//                simulated street is expected to be, 0..255 = 1×..6×, in the order of `trafficEdges` in `ready`)

import { buildPopulation, K, ROLES } from './population.js';
import { planDay, planDaySteps } from './trips.js';
import { buildNetwork, kindOf, pathJob, pathJobSteps, pointAt, SERVICE_PERIODS, servicePeriodOf, setPlayerLines, Trains } from './transit.js';
import { chooseTrip, KNOBS, MODES, setUpTravel, transitFrom } from './travel.js';
import { bikeJob, buildRoads, decodeSlowdown, edgeRatios, Flows, PERIODS, periodOf, roadsKey, skimJob } from './roads.js';
import { mulberry32 } from './rng.js';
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
const LIFT = MODES.indexOf('lift');
const data = (f) => fetch(new URL(`../../data/toronto/${f}`, import.meta.url)).then((r) => r.json());

let city;
let net;
let travel;
let trains;
let paths = null; // transit path costs for the current service period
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
let where; // zone each agent is in now (-1 outside the city, -2 travelling)
let travelling; // 1 while an agent is on a trip
const deferred = new Map(); // agent -> trips due while still travelling
let lastHour = -1;
let today = -1;
let modesToday = new Float64Array(MODES.length);
// Roads: learned car times per kind of day and period, last occurrence's car flows, this occurrence's.
let roads;
const learned = new Map(); // 'weekday:0' -> arc minutes
const lastFlows = new Map();
let flows = null;
let occurrence = null; // {start, end, key, period, kind}
let roadJob = null; // a job with {occ}
let bikeJobState = null;
let bootMinute = START_MINUTE;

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
  const [zones, buildings, gateways, rail, streets, bikeshare] = await Promise.all(
    ['zones.json', 'buildings.json', 'gateways.json', 'rail.json', 'streets.json', 'bikeshare.json'].map(data));
  city = buildPopulation(zones, buildings, gateways, SEED);
  net = buildNetwork(rail, city.kx, city.ky);
  transitOcc = transitAt(minute);
  startTransitJob(transitOcc);
  runJob(transitJob, 0, true);
  paths = transitJob.result;
  transitJob = null;
  travel = setUpTravel(city, net, bikeshare);
  roads = buildRoads(streets, city, gateways.gateways);
  travel.Z = roads.Z;
  // Congestion learned offline (pipeline/warm_traffic.mjs), if it was built for this street graph.
  const warm = await data('traffic.json').catch(() => null);
  if (warm?.roads === roadsKey(roads)) {
    for (const [key, b64] of Object.entries(warm.slowdown)) learned.set(key, decodeSlowdown(roads, b64));
  } else console.warn('traffic.json missing or built for another street graph: roads start at free flow');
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
  where = new Int16Array(A.n);
  travelling = new Uint8Array(A.n);
  for (let i = 0; i < A.n; i++) where[i] = A.zone[i];
  today = Math.floor(minute / DAY_MIN);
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
    minute,
  });
  postTraffic();
  setInterval(tick, TICK_MS);
  setInterval(frame, FRAME_MS);
  setInterval(stats, STATS_MS);
}

function plan(day) {
  if (batches.some((b) => b.day === day)) return;
  batches.push({ day, trips: planDay(city, day, SEED), next: 0 });
}

// Tomorrow's plan, a slice a tick, due by midnight; finished at once if midnight comes first.
function planSlice(day, now) {
  if (batches.some((b) => b.day === day)) return;
  if (!planning || planning.day !== day) planning = job(planDaySteps(city, day, SEED), Math.ceil(city.agents.n / 2048) + 16, { day });
  if (runJob(planning, day * DAY_MIN - 30, now)) {
    batches.push({ day, trips: planning.result, next: 0 });
    planning = null;
  }
}

// ---------------------------------------------------------------- roads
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
  if (!learned.has(occ.key)) learned.set(occ.key, roads.t0.slice());
  roadJob = job(skimJob(roads, learned.get(occ.key), lastFlows.get(occ.key) ?? null, occ.period), roads.Z + 1, { occ });
}

// Runs the next period's job, due by the end of this one (or at once); keeps what it learned.
function finishRoadJob(now) {
  if (!roadJob || roadJob.learnedKept) return;
  if (runJob(roadJob, occurrence.end - 5, now)) {
    learned.set(roadJob.occ.key, roadJob.result.learned);
    roadJob.learnedKept = true;
  }
}

function useRoadJob() {
  travel.carSkim = roadJob.result.skim;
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
    transitOcc = transitAt(minute);
    const j = transitJob;
    if (!j || j.occ.start !== transitOcc.start || j.version !== net.version) startTransitJob(transitOcc);
    runJob(transitJob, 0, true);
    paths = transitJob.result;
    transitJob = null;
  }
  if (!transitJob) startTransitJob(transitAt(transitOcc.end));
  const j = transitJob;
  if (runJob(j, transitOcc.end - 5) && j.occ.start === transitOcc.start) {
    paths = j.result;
    transitJob = null;
  }
}

// The player's lines changed: new services start running (with vehicles already along them), retired ones
// stop sending vehicles and their waiting riders find another way; path costs follow within seconds.
function setLines(defs) {
  const { added, retired } = setPlayerLines(net, defs);
  trains.start(minute, added);
  for (const r of trains.retire(retired)) reroute(r, minute);
  startTransitJob(transitOcc, true);
  const rows = servicePaths(added);
  postMessage({ type: 'network', lines: lineInfo(), rows: added, ...rows }, [rows.paths.buffer]);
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
    today = day;
    modesToday = new Float64Array(MODES.length);
    trains.boardings.fill(0);
    trains.leftBehind.fill(0);
  }
  roadTick();
  transitTick();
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
  if (choice.mode === CAR) flows.add(choice.o, choice.d, K);
  else if (choice.mode === LIFT) flows.add(choice.o, choice.d, K * KNOBS.liftVehicles);
  nextLeg({ agent, purpose: t.purpose[j], mode: choice.mode, toZone: t.toZone[j], legs: choice.legs, leg: -1,
    tx: t.tx[j], ty: t.ty[j], t0: time, t1: time, readyAt: time }, time);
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
    const dir = net.services[l.v].dirs[l.d];
    trip.readyAt = time;
    trip.stop = dir.stops[l.from];
    if (net.services[l.v].retired) reroute(trip, time);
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
  trip.leg = -1;
  nextLeg(trip, time);
}

function finish(trip, time) {
  const agent = trip.agent;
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
  const later = minute + span;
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
  for (const tr of moving) {
    const l = tr.legs[tr.leg];
    if (l.mode === CAR || l.mode === LIFT) continue;
    const d = tr.t1 - tr.t0 || 1;
    const f0 = Math.min(1, Math.max(0, (minute - tr.t0) / d));
    const f1 = Math.min(1, Math.max(0, (later - tr.t0) / d));
    put(l.fx + (l.tx - l.fx) * f0, l.fy + (l.ty - l.fy) * f0, l.fx + (l.tx - l.fx) * f1, l.fy + (l.ty - l.fy) * f1);
    modes[k++] = l.mode;
  }
  const transitMode = MODES.indexOf('transit');
  for (const q of trains.queues.values()) {
    for (const tr of q) {
      const s = net.stops[tr.stop];
      put(s.lon, s.lat, s.lon, s.lat);
      modes[k++] = transitMode;
    }
  }
  const T = trains.list.length;
  const tpos = new Float32Array(4 * T);
  const tline = new Uint16Array(T);
  const tload = new Uint8Array(T);
  let riding = 0;
  trains.list.forEach((tr, i) => {
    tpos[4 * i] = tr.v;
    tpos[4 * i + 1] = trains.metresAt(tr, minute);
    tpos[4 * i + 2] = trains.metresAt(tr, later);
    const line = net.services[tr.v].line;
    tline[i] = line;
    tload[i] = Math.min(255, Math.round((255 * tr.riders.length * K) / net.lines[line].cap));
    riding += tr.riders.length;
  });
  postMessage({
    type: 'frame', minute, span, frameMs: FRAME_MS, travelling: (moving.length + waiting + riding) * K, onTransit: (waiting + riding) * K,
    people: { n, pos, modes }, trains: { n: T, pos: tpos, lines: tline, loads: tload },
  }, [pos.buffer, modes.buffer, tpos.buffer, tline.buffer, tload.buffer]);
}

function stats() {
  if (!city) return;
  const onBoard = new Float64Array(net.lines.length);
  for (const tr of trains.list) onBoard[net.services[tr.v].line] += tr.riders.length * K;
  postMessage({
    type: 'stats',
    lines: Object.fromEntries(net.lines.flatMap((l, i) => (l.retired ? [] : [[l.id, {
      boardings: trains.boardings[i], onBoard: onBoard[i], leftBehind: trains.leftBehind[i],
    }]]))),
    modes: Object.fromEntries(MODES.map((m, i) => [m, modesToday[i]])),
  });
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
  if (m.type === 'lines' && city) setLines(m.lines);
};

boot().catch((err) => postMessage({ type: 'error', message: err.message }));
