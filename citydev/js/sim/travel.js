// How each trip is made (SPEC §5.3): the mode, then the legs the agent will follow.
//
// Each available mode gets a generalized cost in minutes, and a logit picks one:
// - Transit: the network's generalized cost (see transit.js WEIGHT: waits 2×, walks 1.5× or 1× in dense areas,
//   trains 0.75×, 5 min per transfer) plus the walk to one of the nearest stops at each end, plus the fare in
//   minutes of the traveller's time.
// - Car (agents with a car): the congested zone-to-zone time for this period (roads.js), getting to and from the
//   car, parking search, and running cost and parking charges in minutes.
//   Parking costs what the zone's jobs and its spaces left make it (setParking), and your levy; your congestion charge is
//   paid on driving in, once a day (the toll table roads.js makes with the car times).
// - Park and ride (agents with a car, from home or driving in from outside): the drive to one of your lots, then transit.
// - Lift (anyone): the same drive, plus waiting to be picked up; a lift or a taxi.
// - Bike (own bike, or bike share with docks near both ends: setBikeShare): perceived minutes on the street network by comfort
//   (roads.js), more in fall and much more in winter.
// - Walk: straight-line distance with a detour factor.
// Mode constants (ASC) for walk, bike, lift and transit (car is the reference, 0) are fitted so work trips from
// homes near rail or a streetcar, with a transit option, match those zones' 2016 census shares; the rest fall where
// the network leaves them (no buses at the start: pipeline/calibrate_modes.mjs).
//
// A tour keeps its vehicle: whoever drives or cycles out drives or cycles home, and whoever leaves the car at
// home cannot drive later in the tour. Rail in-commuters arrive on their line; road ones drive.
//
// Legs: {move: true, mode, fx, fy, tx, ty, min} (lon/lat) or the transit legs from transit.legsBetween.

import { DETOUR, NO_ZONE_PATH, WALK_M_PER_MIN, WEIGHT, headway, inCityShare, legsBetween, pathCost, stopsNear, walkFactor } from './transit.js';
import { CHARGE_WEIGHT, LEVY_WEIGHT, NO_ROUTE } from './roads.js';
import { AGE_SCHOOL, DEFAULT_FARES, localFare, SHARE_RIDE } from './fares.js';
import { K as PER_AGENT } from './population.js';

export const MODES = ['walk', 'bike', 'car', 'lift', 'transit'];
const M = Object.fromEntries(MODES.map((m, i) => [m, i]));

export const KNOBS = {
  theta: 0.1, // logit scale, per generalized minute
  // Minutes, fitted by pipeline/calibrate_modes.mjs to the 2016 census commute shares of homes near rail or a
  // streetcar, on their work trips with a transit option (SPEC §11.3).
  asc: { walk: -4.2, bike: 23.5, car: 0, lift: 150, transit: -6.3 },
  walkMaxM: 4000,
  bikeMaxM: 8000,
  bikeMPerMin: 250,
  bikeSeason: [4, 0, 6, 30], // extra perceived minutes on a bike: spring, summer, fall, winter
  bikeRideM: 3000, // bike and ride: a station with bike parking of yours this close to home (straight)
  bikeRideAsc: 5, // perceived minutes: locking up, a second mode
  bikeParkM: 200, // bike parking of yours this close to where a cyclist goes
  bikeParkMin: 3, // makes the ride feel this much shorter (no hunting for a post, no worry for the bike)
  bikeWinterCold: 10, // of winter's, the cold alone: the rest is snow, and goes with the share of the ride on streets not cleared
  // Bike share (M7 stage 5): stations this close to both ends make it an option; dollars a ride; minutes it feels longer than one's own bike besides the walks.
  bikeShareM: 300,
  bikeShareFee: SHARE_RIDE,
  bikeShareMin: 5,
  sharePerDock: 0.5, // rides out of or into a station, per dock, that empty or fill it…
  shareRefillMin: 60, // …wearing off over this long, as others ride the other way and vans move bikes
  shareLinkM: [500, 3000], // a ride to or from a subway, LRT or GO station with transit (straight)
  shareLinkMin: 14, // perceived minutes a ride with transit costs besides (a second mode)
  carAccessMin: 3,
  liftWaitMin: 6,
  carDollarsPerKm: 0.2,
  parkingFullJobs: 25000, // jobs in a zone at which parking costs and search are highest
  parkingWork: 18, // dollars a day at the densest zones
  parkingOther: 6,
  parkingSearchMin: 8,
  parkingMost: 1.5, // where spaces are lost, parking costs and search rise to at most this × the densest zones'…
  parkingLost: 0.3, // …and by this × the spaces lost per space left, where few people parked for work before
  levyShort: 0.33, // the share of a day's parking levy a shorter stop pays
  // Park and ride at your lots: perceived minutes for the second mode; the longest drive to one; how many of the nearest are weighed.
  parkRide: { asc: 6, driveMin: 45, tries: 3 },
  valueOfTime: { normal: 22, low: 10 }, // dollars an hour
  fare: { goBase: 3.7, goPerKm: 0.085, upPearson: 12.35 }, // Metrolinx's; the local fare is the player's (fares.js)
  liftVehicles: 0.6, // vehicles on the road per lift trip
  // Crossing the city boundary (gatewayOptions): road and rail gateways within nearKm of the one an agent was
  // given (where outside they live or work) are open to them; getting there outside the city at outsideKmh on a
  // 1.3 detour, plus stationMin to park or catch a bus to a station; asc: added to transit across the boundary,
  // fitted so the first weekdays match the split before this choice existed (SPEC §11.3).
  gate: { nearKm: 10, outsideKmh: 40, stationMin: 8, asc: 30 },
  // Hubs past the boundary (outside.json): open to people crossing at a gateway within hubKm, once one of the
  // player's bus routes stops within hubStopM of it (feedback after M6).
  hub: { hubKm: 12, hubStopM: 400 },
  // Choosing where to go by cost (destCost): minutes standing for each km of the planner's distance decay, by
  // method, set so non-work trips are as long as with straight-line distance (SPEC §11.1).
  destMinPerKm: { time: 1.5, logsum: 2.5 },
};
const K = KNOBS;
const WITH_NONE = 0;
const WITH_CAR = 1;
const WITH_BIKE = 2;
const WITH_PARKED = 3; // their bike left at a station's bike parking (bike and ride: T.parkAt)
const WITH_LOT = 4; // their car left at a park-and-ride lot of yours (T.lotAt)

// How hard parking is in a zone with this many jobs, 0–parkingMost (× parkingWork: dollars a day; × parkingSearchMin: the
// search): supply is the spaces in and round it now, as a share of those at the start.
export function parkingPressure(jobs, supply = 1) {
  const s = Math.max(0.2, supply);
  return Math.min(K.parkingMost, Math.min(1, jobs / K.parkingFullJobs) / s + Math.max(0, 1 / s - 1) * K.parkingLost);
}
// T.density brought up to the zones' jobs and the parking there now (supply: by zone, or null as at the start).
export function setParking(T, supply) {
  T.supply = supply;
  T.density = Float32Array.from(T.city.zones.jobsTotal, (j, z) => parkingPressure(j, supply?.[z]));
}

export function setUpTravel(city, net, hubs = []) {
  // The stop where each rail gateway's riders get on: the line's terminal outside the city nearest the gateway.
  const gateStop = city.gateways.map((g) => {
    if (g.mode !== 'rail') return -1;
    const li = net.lines.findIndex((l) => l.id === g.line);
    if (li < 0) return -1;
    let best = -1;
    let bestM = Infinity;
    for (const v of net.lines[li].services) {
      for (const d of net.services[v].dirs) {
        for (const s of [d.stops[0], d.stops[d.stops.length - 1]]) {
          const st = net.stops[s];
          const m = Math.hypot((st.lon - g.lon) * net.kx, (st.lat - g.lat) * net.ky);
          if (st.outside && m < bestM) { best = s; bestM = m; }
        }
      }
    }
    return best;
  });
  const density = Float32Array.from(city.zones.jobsTotal, (j) => parkingPressure(j));
  // Per gateway, the gateways its people may cross at: [gateway, minutes outside the city to get there]; the
  // nearest road gateway, and every rail gateway with a stop, within nearKm.
  const G = city.gateways;
  const gateVia = G.map((g) => {
    const near = [];
    let road = -1;
    let roadKm = Infinity;
    G.forEach((v, k) => {
      const km = Math.hypot((v.lon - g.lon) * net.kx, (v.lat - g.lat) * net.ky) / 1000;
      if (v.mode === 'road' && v.capIn + v.capOut > 0 && km < roadKm) { road = k; roadKm = km; }
      if (v.mode === 'rail' && gateStop[k] >= 0 && km <= K.gate.nearKm) near.push([k, km]);
    });
    if (road >= 0 && roadKm <= K.gate.nearKm) near.push([road, roadKm]);
    hubs.forEach((h, k) => {
      const km = Math.hypot((h.lon - g.lon) * net.kx, (h.lat - g.lat) * net.ky) / 1000;
      if (km <= K.hub.hubKm) near.push([G.length + k, km]); // a hub: past the gateways' indices
    });
    return near.map(([k, km]) => [k, ((DETOUR * km) / K.gate.outsideKmh) * 60]);
  });
  const n = city.agents.home.length; // room for people moving into developments
  return {
    city, net, gateStop, gateVia, density, carSkim: null, bikeSkim: null, Z: 0, hubs,
    hubStop: new Int32Array(hubs.length).fill(-1), // the player's bus stop at each hub (setHubStops), or -1
    via: new Int16Array(n).fill(-1), // the gateway an agent crossed at, out of the city or into it, to come back by
    out: new Uint8Array(n), // 1 while the agent is away from home
    with: new Uint8Array(n), // vehicle the agent has with them while out
    parkAt: new Int32Array(n).fill(-1), // WITH_PARKED: the stop whose bike parking has their bike
    bikeParks: [], // yours: [{key, ids, x, y, stop (net stop index, a station's) or -1, room, used, peak}] (setBikeParks; in agents)
    share: { list: [], grid: new Map(), links: [] }, // bike share (setBikeShare)
    now: 0, // the minute, for how full its stations are (set by the worker)
    bikeAt: new Int32Array(n).fill(-1), // the bike parking (index in bikeParks) the agent's bike takes a space of, or -1
    supply: null, // parking spaces now as a share of the start's, by zone (setParking)
    levy: null, // your parking levy, dollars a day by zone, or null
    day: 0, // the day (set by the worker), and the last each agent paid the congestion charge on
    tolled: new Int32Array(n).fill(-1),
    lots: [], // your park-and-ride lots: [{id, lon, lat, x, y, zone, fee, room, used, peak}] (setLots; in agents)
    lotAt: new Int32Array(n).fill(-1), // the lot (index in lots) the agent's car is in, or -1
  };
}

// How costly a trip from zone o to zone d looks to agent i when choosing where to go (SPEC §5.1), in minutes,
// from zone tables (midday car times, T.carMidday; midday transit, T.transitZone): by `method`
// - 'time': the quickest way they have: walking (up to walkMaxM), transit, or driving if they own a car (a lift
//   counts with its mode constant, as a last resort);
// - 'logsum': every mode's generalized cost as in mode choice (constants, money, parking, seasons), combined
//   as the logit's expected best (−ln Σ e^(−θc) / θ).
// null when the tables aren't built yet (the planner then goes by distance).
export function destCost(T, method, i, o, d, metres) {
  const { city } = T;
  const nz = city.nz;
  if (!T.transitZone || o < 0 || d < 0 || o >= nz || d >= nz) return null;
  const A = city.agents;
  const car = T.carMidday ?? T.carSkim;
  const drive = car ? car[o * T.Z + d] : NO_ROUTE;
  const driveMin = drive === NO_ROUTE ? 6 + ((1.3 * metres) / 1000 / 25) * 60 : drive;
  const tz = T.transitZone[o * nz + d];
  const transitMin = tz === NO_ZONE_PATH ? Infinity : tz;
  const walkMin = metres < K.walkMaxM ? (walkFactor(city.zx[o], city.zy[o], city.zx[d], city.zy[d], o, d) * metres) / WALK_M_PER_MIN : Infinity;
  if (method === 'time') {
    let t = Math.min(walkMin, transitMin, driveMin + K.liftWaitMin + K.asc.lift); // a lift: the last resort
    if (A.car[i]) t = Math.min(t, driveMin + K.carAccessMin);
    return t;
  }
  const vot = (A.lowIncome[i] ? K.valueOfTime.low : K.valueOfTime.normal) / 60;
  const costs = [driveMin + K.liftWaitMin + K.asc.lift];
  if (walkMin < Infinity) costs.push(walkMin + K.asc.walk);
  if (transitMin < Infinity) {
    const fare = localFare(T.fares ?? DEFAULT_FARES, A, i, metres, 'weekday', 12);
    costs.push(transitMin + fare / vot + K.asc.transit);
  }
  const dens = T.density[d];
  if (A.car[i]) {
    costs.push(driveMin + K.carAccessMin + dens * K.parkingSearchMin
      + (K.carDollarsPerKm * (DETOUR * metres) / 1000 + dens * K.parkingOther + LEVY_WEIGHT * (T.levy ? T.levy[d] * K.levyShort : 0)
        + CHARGE_WEIGHT * (car?.toll && T.tolled[i] !== T.day ? car.toll[o * T.Z + d] : 0)) / vot + K.asc.car);
  }
  if (A.bike[i] && metres < K.bikeMaxM) {
    const sk = T.bikeSkim ? T.bikeSkim[o * nz + d] : 0;
    if (sk !== NO_ROUTE) costs.push((sk || ((DETOUR * metres) / K.bikeMPerMin) * 1.5) + 4 + bikeSeasonMin(T, o, d) + K.asc.bike);
  }
  let best = Infinity;
  for (const c of costs) best = Math.min(best, c);
  let sum = 0;
  for (const c of costs) sum += Math.exp(-K.theta * (c - best));
  return best - Math.log(sum) / K.theta;
}

// Extra perceived minutes on a bike in this season, from zone o to d: in winter, with protected lanes and trails
// cleared of snow (finance setting: the bike skim's `uncleared`), only the cold where the ride keeps to them.
function bikeSeasonMin(T, o, d) {
  const { city } = T;
  const s = city.season ?? 0;
  const un = T.bikeSkim?.uncleared;
  if (s !== 3 || !un || o < 0 || d < 0 || o >= city.nz || d >= city.nz) return K.bikeSeason[s];
  return K.bikeWinterCold + ((K.bikeSeason[s] - K.bikeWinterCold) * un[o * city.nz + d]) / 255;
}

// Bike share: your stations, the city's and those you added ([{id, lon, lat, docks}]). Their counts are kept by id.
export function setBikeShare(T, list) {
  const { net } = T;
  const old = new Map(T.share.list.map((s) => [s.id, s]));
  const grid = new Map();
  const all = list.map((s, k) => {
    const was = old.get(s.id);
    const x = s.lon * net.kx;
    const y = s.lat * net.ky;
    const key = shareCell(x, y);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(k);
    // load: rides out and in lately, wearing off since `at`; today's and yesterday's rides (out and in) and people turned away
    return { id: s.id, lon: s.lon, lat: s.lat, x, y, docks: s.docks, load: was?.load ?? 0, at: was?.at ?? 0,
      rides: was?.rides ?? 0, missed: was?.missed ?? 0, before: was?.before ?? 0, missedBefore: was?.missedBefore ?? 0 };
  });
  T.share = { list: all, grid, links: [] };
  linkShare(T);
}

// The subway, LRT and GO stations a shared bike can be ridden to or from, for each zone: those with a dock near them, the
// nearest three (after your lines or stations change).
export function linkShare(T) {
  const { net, city } = T;
  const stops = [];
  net.stops.forEach((s, i) => {
    if (s.outside || !s.lines.some((li) => { const l = net.lines[li]; return !l.retired && (l.mode === 'subway' || l.mode === 'lrt' || l.mode === 'regional'); })) return;
    if (dockNear(T, s.x, s.y)[1] >= 0) stops.push({ stop: i, x: s.x, y: s.y, lon: s.lon, lat: s.lat });
  });
  const [lo, hi] = K.shareLinkM;
  T.share.links = Array.from({ length: city.nz }, (_, z) => stops
    .map((s) => [Math.hypot(s.x - city.zx[z], s.y - city.zy[z]), s])
    .filter(([m]) => m > lo - 250 && m < hi + 250).sort((a, b) => a[0] - b[0]).slice(0, 3).map(([, s]) => s));
}

const shareCell = (x, y) => Math.floor(x / 300) * 100003 + Math.floor(y / 300);
const shareLoad = (T, s) => s.load * Math.exp(-Math.max(0, T.now - s.at) / K.shareRefillMin);

// The bike share station nearest (x, y) with a bike and a dock free, and the nearest of all: [index or -1, index or -1].
function dockNear(T, x, y) {
  const { list, grid } = T.share;
  let best = -1;
  let any = -1;
  let bestM = K.bikeShareM;
  let anyM = K.bikeShareM;
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      for (const k of grid.get(shareCell(x + 300 * i, y + 300 * j)) ?? []) {
        const s = list[k];
        const m = Math.hypot(s.x - x, s.y - y);
        if (m < anyM) { any = k; anyM = m; }
        if (m < bestM && shareLoad(T, s) < s.docks * K.sharePerDock) { best = k; bestM = m; }
      }
    }
  }
  return [best, any];
}

// Someone's ride from station a to station b.
function takeShare(T, [a, b]) {
  for (const k of [a, b]) {
    const s = T.share.list[k];
    s.load = shareLoad(T, s) + PER_AGENT;
    s.at = T.now;
    s.rides += PER_AGENT;
  }
}

// A shared bike from (fx, fy) to (tx, ty), degrees, by stations a and b: its legs (to the bike, the ride, from it), and how
// long the walks feel.
function shareLegs(T, a, b, fx, fy, tx, ty) {
  const { net } = T;
  const [p, q] = [T.share.list[a], T.share.list[b]];
  const wm = (s, lon, lat) => (DETOUR * Math.hypot(s.x - lon * net.kx, s.y - lat * net.ky)) / WALK_M_PER_MIN;
  const w1 = wm(p, fx, fy);
  const w2 = wm(q, tx, ty);
  const ride = (DETOUR * Math.hypot(p.x - q.x, p.y - q.y)) / K.bikeMPerMin;
  return { ride, min: w1 + ride + 2 + w2, walk: net.walkAt(p.x, p.y) * w1 + net.walkAt(q.x, q.y) * w2,
    legs: () => [{ move: true, mode: M.walk, fx, fy, tx: p.lon, ty: p.lat, min: w1 },
      { move: true, mode: M.bike, fx: p.lon, fy: p.lat, tx: q.lon, ty: q.lat, min: ride + 2 },
      { move: true, mode: M.walk, fx: q.lon, fy: q.lat, tx, ty, min: w2 }] };
}

// The best way by transit with a shared bike to its first station or from its last ({cost, legs, share}), if it beats
// `limit` (generalized minutes, fares aside); own: they have their own bike at hand (so only from the last).
function shareTransit(T, paths, limit, fx, fy, tx, ty, o, d, own, vot) {
  const { net, city } = T;
  const [lo, hi] = K.shareLinkM;
  const extra = K.shareLinkMin + K.bikeShareFee / vot + K.bikeSeason[city.season ?? 0] * 0.5;
  let best = null;
  for (const end of own ? [1] : [0, 1]) {
    const z = end ? d : o;
    const links = z >= 0 && z < city.nz ? T.share.links[z] : null;
    if (!links?.length) continue;
    const [lon, lat] = end ? [tx, ty] : [fx, fy];
    let a = -2;
    for (const s of links) {
      const m = Math.hypot(s.x - lon * net.kx, s.y - lat * net.ky);
      if (m < lo || m > hi || bikeLegMin(m) * 1.4 + extra >= limit) continue;
      if (a === -2) [a] = dockNear(T, lon * net.kx, lat * net.ky);
      if (a < 0) break;
      const [b] = dockNear(T, s.x, s.y);
      if (b < 0 || b === a) continue;
      const r = end ? shareLegs(T, b, a, s.lon, s.lat, tx, ty) : shareLegs(T, a, b, fx, fy, s.lon, s.lat);
      const cost = r.ride * 1.4 + 2 + r.walk + extra;
      if (cost >= limit) continue;
      const t = end ? bestTransit(T, paths, fx, fy, s.lon, s.lat, -1, s.stop) : bestTransit(T, paths, s.lon, s.lat, tx, ty, s.stop, -1);
      if (!t || cost + t.cost >= limit) continue;
      limit = cost + t.cost;
      best = { cost: limit, end, s, t, r, share: end ? [b, a] : [a, b] };
    }
  }
  if (!best) return null;
  const { end, s, t, r } = best;
  const legs = end ? transitLegs(T, paths, t, fx, fy, s.lon, s.lat) : transitLegs(T, paths, t, s.lon, s.lat, tx, ty);
  return legs && { cost: best.cost, legs: end ? [...legs, ...r.legs()] : [...r.legs(), ...legs], share: best.share };
}

// The cheapest stop pair for a trip: {cost, a, b, ma, mb} (generalized minutes), or null.
function bestTransit(T, paths, fx, fy, tx, ty, fromStop, toStop) {
  const { net } = T;
  const near = (x, y, fixed) => (fixed >= 0 ? [[fixed, 0]] : stopsNear(net, x, y));
  const A = near(fx * net.kx, fy * net.ky, fromStop);
  if (!A.length) return null;
  const B = near(tx * net.kx, ty * net.ky, toStop);
  if (!B.length) return null;
  const wa = net.walkAt(fx * net.kx, fy * net.ky) / WALK_M_PER_MIN; // (a metre walked: stopsNear gives metres walked)
  const wb = net.walkAt(tx * net.kx, ty * net.ky) / WALK_M_PER_MIN;
  let best = null;
  for (const [a, ma] of A) {
    const ca = wa * ma;
    for (const [b, mb] of B) {
      if (a === b) continue;
      const c = ca + pathCost(paths, a, b) + wb * mb - WEIGHT.transfer;
      if (c < Infinity && (!best || c < best.cost)) best = { cost: c, a, b, ma, mb };
    }
  }
  return best;
}

// Every vehicle on the path runs this hour (path costs are per service period; a line may stop for part of it).
function runningNow(T, legs) {
  for (const l of legs) if (l.ride && headway(T.net, l.v, T.kind, T.hour) === Infinity) return false;
  return true;
}

const PEARSON = 'S083'; // Pearson Airport in rail.json (by id: the player can rename it)

// The fare rider i pays for a transit path: one fare a trip (2-hour transfers), the local fare by the player's
// policy (fares.js) with any monthly cap; with GO or UP the higher of that and GO's distance fare (One Fare),
// unless the policy charges trips inside the city the local fare. UP to Pearson has its own fare.
function fareOf(T, legs, i, metres) {
  let regional = false;
  let pearson = false;
  for (const l of legs) {
    if (!l.ride) continue;
    const line = T.net.lines[T.net.services[l.v].line];
    if (line.mode === 'regional') regional = true;
    if (line.id === 'UP') {
      const dir = T.net.services[l.v].dirs[l.d];
      const at = T.net.stopIndex.get(PEARSON);
      if (dir.stops[l.from] === at || dir.stops[l.to] === at) pearson = true;
    }
  }
  const P = T.fares ?? DEFAULT_FARES;
  const local = localFare(P, T.city.agents, i, metres, T.kind, T.hour) * (T.counts ? T.counts.capShare(i, P.cap) : 1);
  if (pearson) return K.fare.upPearson;
  if (!regional || (P.goLocal && inCityShare(T.net, legs) > 0.999)) return local;
  return Math.max(local, K.fare.goBase + (K.fare.goPerKm * metres) / 1000);
}

// Choose how trip j of a day plan is made: {mode, legs, o, d}. o and d index the car skim (zones, then
// gateways), for recording car flows.
export function chooseTrip(T, paths, trips, j, rng) {
  const e = evaluate(T, paths, trips, j);
  if (e.forced) return e.done(e.forced);
  let { options } = e;
  let k;
  for (;;) {
    let best = Infinity;
    for (const op of options) best = Math.min(best, op[1]);
    let total = 0;
    const w = options.map(([, cost]) => {
      const x = Math.exp(-K.theta * (cost - best));
      total += x;
      return x;
    });
    let r = rng() * total;
    k = 0;
    while (k < options.length - 1 && (r -= w[k]) > 0) k++;
    const full = options[k][5];
    if (full === undefined) break;
    T.share.list[full].missed += PER_AGENT; // no bike or dock free there: turned away, they choose again
    options = options.filter((op) => op[5] === undefined);
  }
  const [mode, , min, tr, make] = options[k];
  return e.done(make ? make() : mode === 'transit' ? transitTrip(T, paths, tr, trips, j) : e.move(mode, min));
}

// Each mode's chance for trip j, without choosing (for calibration): {walk: p, …}, or null if the mode is forced.
export function modeChances(T, paths, trips, j) {
  const e = evaluate(T, paths, trips, j);
  if (e.forced) return null;
  const options = e.options.filter((op) => op[5] === undefined);
  let best = Infinity;
  for (const op of options) best = Math.min(best, op[1]);
  const out = {};
  let total = 0;
  for (const [mode, cost] of options) {
    const x = Math.exp(-K.theta * (cost - best));
    out[mode] = (out[mode] || 0) + x;
    total += x;
  }
  for (const m of Object.keys(out)) out[m] /= total;
  return out;
}

function evaluate(T, paths, trips, j) {
  const { city, net } = T;
  const A = city.agents;
  const i = trips.agent[j];
  const fx = trips.fx[j]; const fy = trips.fy[j]; const tx = trips.tx[j]; const ty = trips.ty[j];
  const metres = Math.hypot((tx - fx) * net.kx, (ty - fy) * net.ky);
  const fromGate = trips.fromGate[j];
  const toGate = trips.toGate[j];
  const o = fromGate >= 0 ? city.nz + fromGate : trips.fromZone[j];
  const d = toGate >= 0 ? city.nz + toGate : trips.toZone[j];
  const goingHome = trips.purpose[j] === 0;
  const atHome = T.out[i] === 0;
  const vot = (A.lowIncome[i] ? K.valueOfTime.low : K.valueOfTime.normal) / 60; // dollars a minute
  const carMin = T.carSkim && o >= 0 && d >= 0 ? T.carSkim[o * T.Z + d] : NO_ROUTE;
  const levy = levyOf(T, d, trips.purpose[j]);
  const move = (mode, min) => ({ mode: M[mode], o, d, legs: [{ move: true, mode: M[mode], fx, fy, tx, ty, min }],
    toll: mode === 'car' || mode === 'lift' ? tollOf(T, i, o, d) : 0, levy: mode === 'car' ? levy : 0 });
  const done = (choice) => {
    if (choice.share) takeShare(T, choice.share);
    if (choice.toll) T.tolled[i] = T.day;
    // Keep track of where the agent's vehicle is, and of the bike parking it takes a space of.
    if (T.bikeAt[i] >= 0 && (goingHome || T.with[i] === WITH_BIKE)) { T.bikeParks[T.bikeAt[i]].used--; T.bikeAt[i] = -1; }
    if (goingHome && T.lotAt[i] >= 0) { T.lots[T.lotAt[i]].used--; T.lotAt[i] = -1; }
    if (goingHome) { T.out[i] = 0; T.with[i] = WITH_NONE; } else {
      if (atHome) T.with[i] = choice.lot >= 0 ? WITH_LOT : choice.mode === M.car ? WITH_CAR : choice.mode === M.bike && A.bike[i] ? WITH_BIKE : choice.parkAt >= 0 ? WITH_PARKED : WITH_NONE;
      if (atHome && choice.parkAt >= 0) T.parkAt[i] = choice.parkAt;
      T.out[i] = 1;
      if (choice.lot >= 0) { const p = T.lots[choice.lot]; T.lotAt[i] = choice.lot; p.used++; p.peak = Math.max(p.peak, p.used); }
      const b = atHome && choice.parkAt >= 0 ? choice.park
        : choice.mode === M.bike && T.with[i] === WITH_BIKE ? parkNear(T, tx * net.kx, ty * net.ky) : -1;
      if (b >= 0) { const p = T.bikeParks[b]; T.bikeAt[i] = b; p.used++; p.peak = Math.max(p.peak, p.used); }
    }
    return choice;
  };
  const driveMin = carMin === NO_ROUTE ? 6 + ((1.3 * metres) / 1000 / 25) * 60 : carMin;

  // A car left at a park-and-ride lot: back to it, and home (into the city's edge zone, or out over the boundary).
  if (!atHome && goingHome && T.with[i] === WITH_LOT && T.lotAt[i] >= 0) {
    const c = lotHome(T, paths, T.lots[T.lotAt[i]], fx, fy, tx, ty, o, d);
    if (c.mode === M.transit) c.fare = fareOf(T, c.legs, i, metres) * inCityShare(net, c.legs);
    c.toll = c.mode === M.transit ? tollOf(T, i, ...c.drive) : tollOf(T, i, c.o, c.d);
    return { forced: c, done, move };
  }

  const gate = fromGate >= 0 ? fromGate : toGate;
  const forced = (choice) => ({ forced: choice, done, move });
  if (gate >= 0) { // entering or leaving the city: by road or rail at a gateway near theirs
    // The first crossing of the day is chosen; the way back is the way they came.
    const first = A.home[i] < 0 ? fromGate >= 0 : toGate >= 0;
    const back = !first && T.via[i] >= 0 ? T.via[i] : -1;
    const options = gatewayOptions(T, paths, trips, j, i, gate, back, vot);
    if (back >= 0 || options.length < 2) {
      if (options.length) return forced(options[0][4]());
      T.via[i] = back >= 0 ? back : gate;
      return forced(move('lift', driveMin + K.carAccessMin));
    }
    return { options, done, move };
  }
  // A vehicle taken out comes home.
  if (!atHome && T.with[i] === WITH_CAR) return forced(move('car', driveMin + K.carAccessMin));
  if (!atHome && T.with[i] === WITH_BIKE) return forced(move('bike', (DETOUR * metres) / K.bikeMPerMin + 2));
  // A bike left at a station: home by transit to it, then the bike (or a lift, if nothing runs there now).
  if (!atHome && goingHome && T.with[i] === WITH_PARKED) {
    const legs = rideHome(T, paths, T.parkAt[i], fx, fy, tx, ty);
    if (legs) return forced({ mode: M.transit, o, d, legs: legs.legs, fare: fareOf(T, legs.legs, i, metres) * inCityShare(net, legs.legs) });
    return forced(move('lift', driveMin + K.liftWaitMin));
  }

  const options = [];
  const zoneOr = (z) => (z >= 0 && z < city.nz ? z : -2);
  const walkMin = (walkFactor(fx * net.kx, fy * net.ky, tx * net.kx, ty * net.ky, zoneOr(o), zoneOr(d)) * metres) / WALK_M_PER_MIN;
  if (metres < K.walkMaxM) options.push(['walk', walkMin + K.asc.walk, walkMin]);
  const ownBike = A.bike[i] && atHome;
  // A shared bike, if there are stations near both ends: [from, to], the nearest with room, or one that is empty or full.
  let share = null;
  let full;
  if (!ownBike && metres < K.bikeMaxM && T.share.list.length && A.age[i] > AGE_SCHOOL) {
    const [a, a0] = dockNear(T, fx * net.kx, fy * net.ky);
    const [b, b0] = a0 >= 0 ? dockNear(T, tx * net.kx, ty * net.ky) : [-1, -1];
    if (a0 >= 0 && b0 >= 0 && a0 !== b0) {
      if (a < 0) full = a0; else if (b < 0) full = b0;
      const pair = [a < 0 ? a0 : a, b < 0 ? b0 : b];
      if (pair[0] !== pair[1]) share = pair;
    }
  }
  if ((ownBike || share) && metres < K.bikeMaxM) {
    const sk = T.bikeSkim && o >= 0 && d >= 0 && o < city.nz && d < city.nz ? T.bikeSkim[o * city.nz + d] : 0;
    if (sk !== NO_ROUTE) {
      const feel = sk || ((DETOUR * metres) / K.bikeMPerMin) * 1.5;
      const bikeMin = (DETOUR * metres) / K.bikeMPerMin + 2;
      const parked = !goingHome && ownBike && parkNear(T, tx * net.kx, ty * net.ky) >= 0 ? K.bikeParkMin : 0; // (bike share has its docks)
      const cost = feel + 2 + bikeSeasonMin(T, o, d) + K.asc.bike;
      if (share) {
        const r = shareLegs(T, share[0], share[1], fx, fy, tx, ty);
        options.push(['bike', cost + r.walk + K.bikeShareMin + K.bikeShareFee / vot, r.min, null, () => ({ mode: M.bike, o, d, legs: r.legs(), share }), full]);
      } else options.push(['bike', cost - parked, bikeMin]);
    }
  }
  if (carMin !== NO_ROUTE || metres > 0) {
    const dens = d >= 0 && d < city.nz ? T.density[d] : 0;
    const park = goingHome ? 0 : dens * (trips.purpose[j] === 1 ? K.parkingWork : K.parkingOther);
    const search = goingHome ? 0 : dens * K.parkingSearchMin;
    const km = (DETOUR * metres) / 1000;
    const toll = tollOf(T, i, o, d);
    if (A.car[i] && atHome) {
      const charge = goingHome ? toll : Math.max(toll, tollOf(T, i, d, o)); // (whoever lives inside pays coming home)
      options.push(['car', driveMin + K.carAccessMin + search + (K.carDollarsPerKm * km + park + LEVY_WEIGHT * levy + CHARGE_WEIGHT * charge) / vot + K.asc.car,
        driveMin + K.carAccessMin]);
    }
    options.push(['lift', driveMin + K.liftWaitMin + (CHARGE_WEIGHT * toll) / vot + K.asc.lift, driveMin + K.liftWaitMin]);
  }
  const t = bestTransit(T, paths, fx, fy, tx, ty, -1, -1);
  // With a shared bike to the first station or from the last, where that is the quicker way.
  const linked = T.share.list.length && A.age[i] > AGE_SCHOOL ? shareTransit(T, paths, t ? t.cost : 150, fx, fy, tx, ty, o, d, ownBike, vot) : null;
  if (linked) {
    const fare = fareOf(T, linked.legs, i, metres);
    options.push(['transit', linked.cost + fare / vot + K.asc.transit, 0, null,
      () => ({ mode: M.transit, o, d, legs: linked.legs, fare: fare * inCityShare(net, linked.legs), share: linked.share })]);
  } else if (t) {
    t.legs = legsBetween(net, paths, t.a, t.b);
    if (t.legs && runningNow(T, t.legs)) options.push(['transit', t.cost + fareOf(T, t.legs, i, metres) / vot + K.asc.transit, 0, t]);
  }
  // Park and ride (M7 stage 6): from home by car to a lot of yours, then transit.
  if (A.car[i] && atHome && !goingHome && T.lots.length) {
    const op = lotRide(T, paths, i, fx, fy, tx, ty, o, d, driveMin, 0, metres, vot);
    if (op) options.push(op);
  }
  // Bike and ride (M7 stage 3): from home by bike to a station with bike parking of yours, then transit.
  if (ownBike && !goingHome && T.bikeParks.length) {
    const r = bikeRide(T, paths, fx, fy, tx, ty);
    if (r) {
      const fare = fareOf(T, r.legs, i, metres);
      options.push(['transit', r.cost + fare / vot + K.asc.transit, 0, null,
        () => ({ mode: M.transit, o, d, legs: r.legs, fare: fare * inCityShare(net, r.legs), parkAt: r.stop, park: r.park })]);
    }
  }
  return { options, done, move };
}

// What driving from zone o to zone d costs agent i now in congestion charges, dollars: 0 if they have paid today.
const tollOf = (T, i, o, d) => (T.carSkim?.toll && o >= 0 && d >= 0 && T.tolled[i] !== T.day ? T.carSkim.toll[o * T.Z + d] : 0);
// The parking levy on a car parked in zone d on a trip for this purpose (0: home), dollars.
const levyOf = (T, d, purpose) => (T.levy && purpose !== 0 && d >= 0 && d < T.city.nz ? T.levy[d] * (purpose === 1 ? 1 : K.levyShort) : 0);

// Your open park-and-ride lots (developments of use 'parking'): [{id, lon, lat, zone, spaces, fee}]. Cars already in one stay.
export function setLots(T, list) {
  const { net } = T;
  const old = T.lots;
  T.lots = list.map((p) => ({ id: p.id, lon: p.lon, lat: p.lat, x: p.lon * net.kx, y: p.lat * net.ky, zone: p.zone, fee: p.fee,
    room: p.spaces / PER_AGENT, used: 0, peak: old.find((q) => q.id === p.id)?.peak ?? 0 }));
  if (!old.length) return;
  const now = old.map((q) => T.lots.findIndex((p) => p.id === q.id));
  for (let i = 0; i < T.lotAt.length; i++) {
    if (T.lotAt[i] < 0) continue;
    T.lotAt[i] = now[T.lotAt[i]];
    if (T.lotAt[i] >= 0) T.lots[T.lotAt[i]].used++;
    else T.with[i] = WITH_NONE; // (the lot sold: they had the car fetched, and go home as anyone)
  }
}

// The best way by one of your lots for agent i, from zone (or gateway) o: an option as in evaluate, or null. outside: minutes
// driven before the city's edge.
function lotRide(T, paths, i, fx, fy, tx, ty, o, d, driveMin, outside, metres, vot) {
  const { net, city } = T;
  if (!T.carSkim || o < 0) return null;
  const R = K.parkRide;
  const near = [];
  T.lots.forEach((p, k) => {
    if (p.used >= p.room) return; // (full: no space to leave it)
    const m = T.carSkim[o * T.Z + p.zone];
    if (m !== NO_ROUTE && m <= R.driveMin && m <= driveMin) near.push([m, k]);
  });
  near.sort((a, b) => a[0] - b[0]);
  let best = null;
  for (const [m, k] of near.slice(0, R.tries)) {
    const p = T.lots[k];
    const t = bestTransit(T, paths, p.lon, p.lat, tx, ty, -1, -1);
    if (!t) continue;
    const km = (DETOUR * Math.hypot(fx * net.kx - p.x, fy * net.ky - p.y)) / 1000;
    const toll = Math.max(tollOf(T, i, o, p.zone), tollOf(T, i, p.zone, o));
    const cost = outside + m + K.carAccessMin + R.asc + (K.carDollarsPerKm * km + p.fee + CHARGE_WEIGHT * toll) / vot + t.cost;
    if (!best || cost < best.cost) best = { cost, t, p, k, min: outside + m + 1 };
  }
  if (!best) return null;
  const { t, p, k, min } = best;
  const legs = transitLegs(T, paths, t, p.lon, p.lat, tx, ty);
  if (!legs?.some((l) => l.ride)) return null;
  const all = [{ move: true, mode: M.car, fx, fy, tx: p.lon, ty: p.lat, min }, ...legs];
  const fare = fareOf(T, legs, i, metres);
  return ['transit', best.cost + fare / vot + K.asc.transit, 0, null,
    () => ({ mode: M.transit, o, d, legs: all, fare: fare * inCityShare(net, legs), lot: k, fee: p.fee, drive: [o, p.zone], toll: tollOf(T, i, o, p.zone) })];
}

// Home from (fx, fy) by transit to the lot their car is in (a lift, if nothing runs there now), then the drive to (tx, ty).
function lotHome(T, paths, p, fx, fy, tx, ty, o, d) {
  const { net } = T;
  const minutes = (a, b, m) => {
    const sk = T.carSkim && a >= 0 && b >= 0 ? T.carSkim[a * T.Z + b] : NO_ROUTE;
    return sk === NO_ROUTE ? 6 + ((1.3 * m) / 1000 / 25) * 60 : sk;
  };
  const m = Math.hypot(tx * net.kx - p.x, ty * net.ky - p.y);
  const car = { move: true, mode: M.car, fx: p.lon, fy: p.lat, tx, ty, min: minutes(p.zone, d, m) + 1 };
  const back = Math.hypot(fx * net.kx - p.x, fy * net.ky - p.y);
  if (back < 400) {
    const min = (DETOUR * back) / WALK_M_PER_MIN;
    return { mode: M.car, o: p.zone, d, legs: [{ move: true, mode: M.walk, fx, fy, tx: p.lon, ty: p.lat, min }, car] };
  }
  const t = bestTransit(T, paths, fx, fy, p.lon, p.lat, -1, -1);
  const legs = t && transitLegs(T, paths, t, fx, fy, p.lon, p.lat);
  if (legs?.some((l) => l.ride)) return { mode: M.transit, o, d, legs: [...legs, car], drive: [p.zone, d] };
  return { mode: M.lift, o, d: p.zone, drive: [p.zone, d],
    legs: [{ move: true, mode: M.lift, fx, fy, tx: p.lon, ty: p.lat, min: minutes(o, p.zone, back) + K.liftWaitMin }, car] };
}

// Your bike parking (main.js: plans of type 'bikepark'): [{id, lon, lat, stop: a station's id or null, spaces}]. Those at
// one station or spot are one, with all their spaces; bikes already parked stay where they are.
export function setBikeParks(T, list) {
  const { net } = T;
  const old = T.bikeParks;
  const byKey = new Map();
  for (const p of list) {
    const key = p.stop ?? `${p.lon},${p.lat}`;
    if (!byKey.has(key)) {
      byKey.set(key, { key, ids: [], x: p.lon * net.kx, y: p.lat * net.ky, stop: p.stop != null && net.stopIndex.has(p.stop) ? net.stopIndex.get(p.stop) : -1,
        room: 0, used: 0, peak: old.find((q) => q.key === key)?.peak ?? 0 });
    }
    const v = byKey.get(key);
    v.ids.push(p.id);
    v.room += p.spaces / PER_AGENT;
  }
  T.bikeParks = [...byKey.values()];
  if (!old.length) return;
  const now = old.map((q) => T.bikeParks.findIndex((p) => p.key === q.key));
  for (let i = 0; i < T.bikeAt.length; i++) {
    if (T.bikeAt[i] < 0) continue;
    T.bikeAt[i] = now[T.bikeAt[i]];
    if (T.bikeAt[i] >= 0) T.bikeParks[T.bikeAt[i]].used++;
  }
}

// Your bike parking with a space free near (x, y): its index, or -1.
const parkNear = (T, x, y) => T.bikeParks.findIndex((p) => p.used < p.room && Math.hypot(p.x - x, p.y - y) < K.bikeParkM);

// A bike leg's real and perceived minutes over m metres straight (no zone table between a home and a station).
const bikeLegMin = (m) => (DETOUR * m) / K.bikeMPerMin;

// The best bike-and-ride from (fx, fy) to (tx, ty): {cost (generalized minutes, fare aside), legs, stop}, or null.
function bikeRide(T, paths, fx, fy, tx, ty) {
  const { net, city } = T;
  const x = fx * net.kx;
  const y = fy * net.ky;
  let best = null;
  for (const [k, p] of T.bikeParks.entries()) {
    if (p.stop < 0 || p.used >= p.room) continue; // (full: no space to leave it)
    const m = Math.hypot(p.x - x, p.y - y);
    if (m > K.bikeRideM || m < 400) continue; // (that close, they'd walk)
    const s = net.stops[p.stop];
    const t = bestTransit(T, paths, s.lon, s.lat, tx, ty, p.stop, -1);
    if (!t) continue;
    const ride = bikeLegMin(m) * 1.4 + 2 + K.bikeSeason[city.season ?? 0] * 0.5 + K.bikeRideAsc;
    if (best && ride + t.cost >= best.cost) continue;
    best = { cost: ride + t.cost, t, s, stop: p.stop, park: k, m };
  }
  if (!best) return null;
  const legs = transitLegs(T, paths, best.t, best.s.lon, best.s.lat, tx, ty);
  if (!legs) return null;
  const bike = { move: true, mode: M.bike, fx, fy, tx: best.s.lon, ty: best.s.lat, min: bikeLegMin(best.m) + 1 };
  return { cost: best.cost, legs: [bike, ...legs], stop: best.stop, park: best.park };
}

// Home from (fx, fy) by transit to the stop where the bike was left, then the bike to (tx, ty): {legs} or null.
function rideHome(T, paths, stop, fx, fy, tx, ty) {
  const { net } = T;
  const s = net.stops[stop];
  if (!s) return null;
  const bike = { move: true, mode: M.bike, fx: s.lon, fy: s.lat, tx, ty,
    min: bikeLegMin(Math.hypot((tx - s.lon) * net.kx, (ty - s.lat) * net.ky)) + 1 };
  if (Math.hypot((fx - s.lon) * net.kx, (fy - s.lat) * net.ky) < 300) {
    return { legs: [{ move: true, mode: M.walk, fx, fy, tx: s.lon, ty: s.lat, min: 3 }, bike] };
  }
  const t = bestTransit(T, paths, fx, fy, s.lon, s.lat, -1, stop);
  const legs = t && transitLegs(T, paths, t, fx, fy, s.lon, s.lat);
  return legs ? { legs: [...legs, bike] } : null;
}

// After the player's lines change: the stop of theirs nearest each hub, within hubStopM, served by a bus route.
export function setHubStops(T) {
  const { net } = T;
  T.hubs.forEach((h, k) => {
    let best = -1;
    let bestM = K.hub.hubStopM;
    net.stops.forEach((s, i) => {
      if (!s.lines.some((li) => net.lines[li].player && net.lines[li].mode === 'bus')) return;
      const m = Math.hypot(s.x - h.lon * net.kx, s.y - h.lat * net.ky);
      if (m < bestM) { best = i; bestM = m; }
    });
    T.hubStop[k] = best;
  });
}

// The ways across the city boundary for trip j, whose outside end is gateway g (only gateway `only` when given):
// options as in evaluate, each with a maker that also notes the gateway used.
function gatewayOptions(T, paths, trips, j, i, g, only, vot) {
  const { city } = T;
  const A = city.agents;
  const G = city.gateways;
  const nz = city.nz;
  const fromGate = trips.fromGate[j] >= 0;
  const fx = trips.fx[j]; const fy = trips.fy[j]; const tx = trips.tx[j]; const ty = trips.ty[j];
  const inner = fromGate ? trips.toZone[j] : trips.fromZone[j]; // the zone in the city (−1: crossing through)
  const metres = Math.hypot((tx - fx) * T.net.kx, (ty - fy) * T.net.ky);
  const options = [];
  for (const [v, outside] of T.gateVia[g]) {
    if (only >= 0 && v !== only) continue;
    const note = (choice) => { T.via[i] = v; return choice; };
    if (v < G.length && G[v].mode === 'road') {
      const o = fromGate ? nz + v : trips.fromZone[j];
      const d = fromGate ? trips.toZone[j] : nz + v;
      const sk = T.carSkim && o >= 0 && d >= 0 ? T.carSkim[o * T.Z + d] : NO_ROUTE;
      const drive = outside + (sk === NO_ROUTE ? 6 + ((1.3 * metres) / 1000 / 25) * 60 : sk);
      const mode = A.car[i] ? 'car' : 'lift';
      const min = drive + (A.car[i] ? K.carAccessMin : K.liftWaitMin);
      let cost = min + K.asc[mode];
      if (A.car[i]) {
        const dens = fromGate && inner >= 0 && inner < nz ? T.density[inner] : 0; // parking in the city
        const park = dens * (trips.purpose[j] === 1 ? K.parkingWork : trips.purpose[j] === 0 ? 0 : K.parkingOther);
        cost += dens * K.parkingSearchMin + (K.carDollarsPerKm * (DETOUR * metres) / 1000 + park + LEVY_WEIGHT * levyOf(T, d, trips.purpose[j])) / vot;
      }
      const toll = tollOf(T, i, o, d);
      cost += (CHARGE_WEIGHT * (fromGate ? toll : Math.max(toll, tollOf(T, i, d, o)))) / vot;
      options.push([mode, cost, min, null, () => note({ mode: M[mode], o, d, legs: [{ move: true, mode: M[mode], fx, fy, tx, ty, min }],
        toll, levy: A.car[i] ? levyOf(T, d, trips.purpose[j]) : 0 })]);
      // From outside to a park-and-ride lot of yours (their first crossing of the day: they come back by it).
      if (fromGate && A.car[i] && T.lots.length && T.out[i] === 0 && trips.purpose[j] !== 0) {
        const op = lotRide(T, paths, i, fx, fy, tx, ty, o, d, drive, outside, metres, vot);
        if (op) { const make = op[4]; op[4] = () => note(make()); options.push(op); }
      }
    } else {
      const stop = v < G.length ? T.gateStop[v] : T.hubStop[v - G.length];
      if (stop < 0) continue;
      const t = bestTransit(T, paths, fx, fy, tx, ty, fromGate ? stop : -1, fromGate ? -1 : stop);
      if (!t) continue;
      t.legs = legsBetween(T.net, paths, t.a, t.b);
      if (!t.legs || !runningNow(T, t.legs)) continue;
      const reach = outside + K.gate.stationMin; // outside the city, to or from the station
      const cost = reach + t.cost + fareOf(T, t.legs, i, metres) / vot + K.asc.transit + K.gate.asc;
      options.push(['transit', cost, 0, t, () => {
        const c = transitTrip(T, paths, t, trips, j);
        if (c.mode !== M.transit) return c;
        const st = T.net.stops[stop];
        const leg = fromGate ? { move: true, mode: M.car, fx, fy, tx: st.lon, ty: st.lat, min: reach }
          : { move: true, mode: M.car, fx: st.lon, fy: st.lat, tx, ty, min: reach };
        if (fromGate) c.legs.unshift(leg); else c.legs.push(leg);
        return note(c);
      }]);
    }
  }
  return options;
}

function transitTrip(T, paths, t, trips, j) {
  const { city } = T;
  const o = trips.fromGate[j] >= 0 ? city.nz + trips.fromGate[j] : trips.fromZone[j];
  const d = trips.toGate[j] >= 0 ? city.nz + trips.toGate[j] : trips.toZone[j];
  const fx = trips.fx[j]; const fy = trips.fy[j]; const tx = trips.tx[j]; const ty = trips.ty[j];
  const legs = transitLegs(T, paths, t, fx, fy, tx, ty);
  if (!legs) return { mode: M.lift, o, d, legs: [{ move: true, mode: M.lift, fx, fy, tx, ty, min: 15 }] };
  // The fare paid, and the part of it the player collects: the in-city share of the riding (SPEC §8).
  const metres = Math.hypot((tx - fx) * T.net.kx, (ty - fy) * T.net.ky);
  const fare = fareOf(T, legs, trips.agent[j], metres) * inCityShare(T.net, legs);
  return { mode: M.transit, o, d, legs, fare };
}

// The legs of a transit trip from (fx, fy) to (tx, ty) via stops t.a and t.b, or null if none runs now.
function transitLegs(T, paths, t, fx, fy, tx, ty) {
  const { net } = T;
  const inner = t.legs ?? legsBetween(net, paths, t.a, t.b);
  if (!inner || !runningNow(T, inner)) return null;
  const sa = net.stops[t.a];
  const sb = net.stops[t.b];
  const walk = (x0, y0, x1, y1, m) => ({ move: true, mode: M.walk, fx: x0, fy: y0, tx: x1, ty: y1, min: m / WALK_M_PER_MIN }); // m: walked
  const legs = [];
  if (t.ma > 0) legs.push(walk(fx, fy, sa.lon, sa.lat, t.ma));
  for (const l of inner) {
    if (l.walk) {
      const a = net.stops[l.a];
      const b = net.stops[l.b];
      legs.push(walk(a.lon, a.lat, b.lon, b.lat, DETOUR * Math.hypot(a.x - b.x, a.y - b.y)));
    } else legs.push(l);
  }
  if (t.mb > 0) legs.push(walk(sb.lon, sb.lat, tx, ty, t.mb));
  return legs;
}

// A rider at a stop whose next vehicle no longer runs (a line changed or removed): the rest of the trip by
// transit from there, or null.
export function transitFrom(T, paths, stop, tx, ty) {
  const s = T.net.stops[stop];
  const t = bestTransit(T, paths, s.lon, s.lat, tx, ty, stop, -1);
  return t ? transitLegs(T, paths, t, s.lon, s.lat, tx, ty) : null;
}
