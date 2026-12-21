// How each trip is made (SPEC §5.3): the mode, then the legs the agent will follow.
//
// Each available mode gets a generalized cost in minutes, and a logit picks one:
// - Transit: the network's generalized cost (see transit.js WEIGHT: waits 2×, walks 1.5× or 1× in dense areas,
//   trains 0.75×, 5 min per transfer) plus the walk to one of the nearest stops at each end, plus the fare in
//   minutes of the traveller's time.
// - Car (agents with a car): the congested zone-to-zone time for this period (roads.js), getting to and from the
//   car, parking search, and running cost and parking charges in minutes.
// - Lift (anyone): the same drive, plus waiting to be picked up; a lift or a taxi.
// - Bike (own bike, or bike share with docks near both ends): perceived minutes on the street network by comfort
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
import { NO_ROUTE } from './roads.js';
import { DEFAULT_FARES, localFare } from './fares.js';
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
  bikeShareM: 300, // a dock this close to both ends makes bike share an option
  bikeShareFee: 1 + 0.12 * 20, // dollars: unlock plus about 20 minutes
  carAccessMin: 3,
  liftWaitMin: 6,
  carDollarsPerKm: 0.2,
  parkingFullJobs: 25000, // jobs in a zone at which parking costs and search are highest
  parkingWork: 18, // dollars a day at the densest zones
  parkingOther: 6,
  parkingSearchMin: 8,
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

export function setUpTravel(city, net, bikeshare, hubs = []) {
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
  const density = Float32Array.from(city.zones.jobsTotal, (j) => Math.min(1, j / K.parkingFullJobs));
  // Bike share docks on a grid, for "is there one near here".
  const docks = new Map();
  for (const s of bikeshare?.stations ?? []) {
    const key = `${Math.floor((s.lon * net.kx) / 500)},${Math.floor((s.lat * net.ky) / 500)}`;
    if (!docks.has(key)) docks.set(key, []);
    docks.get(key).push([s.lon * net.kx, s.lat * net.ky]);
  }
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
    city, net, gateStop, gateVia, density, docks, carSkim: null, bikeSkim: null, Z: 0, hubs,
    hubStop: new Int32Array(hubs.length).fill(-1), // the player's bus stop at each hub (setHubStops), or -1
    via: new Int16Array(n).fill(-1), // the gateway an agent crossed at, out of the city or into it, to come back by
    out: new Uint8Array(n), // 1 while the agent is away from home
    with: new Uint8Array(n), // vehicle the agent has with them while out
    parkAt: new Int32Array(n).fill(-1), // WITH_PARKED: the stop whose bike parking has their bike
    bikeParks: [], // yours: [{key, ids, x, y, stop (net stop index, a station's) or -1, room, used, peak}] (setBikeParks; in agents)
    bikeAt: new Int32Array(n).fill(-1), // the bike parking (index in bikeParks) the agent's bike takes a space of, or -1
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
      + (K.carDollarsPerKm * (DETOUR * metres) / 1000 + dens * K.parkingOther) / vot + K.asc.car);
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

function dockNear(T, x, y) {
  const gx = Math.floor(x / 500);
  const gy = Math.floor(y / 500);
  for (let i = gx - 1; i <= gx + 1; i++) {
    for (let j = gy - 1; j <= gy + 1; j++) {
      for (const [dx, dy] of T.docks.get(`${i},${j}`) || []) if (Math.hypot(dx - x, dy - y) < K.bikeShareM) return true;
    }
  }
  return false;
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
      const ends = [dir.stops[l.from], dir.stops[l.to]].map((s) => T.net.stops[s].name);
      if (ends.includes('Pearson Airport')) pearson = true;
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
  const { options } = e;
  let best = Infinity;
  for (const op of options) best = Math.min(best, op[1]);
  let total = 0;
  const w = options.map(([, cost]) => {
    const x = Math.exp(-K.theta * (cost - best));
    total += x;
    return x;
  });
  let r = rng() * total;
  let k = 0;
  while (k < options.length - 1 && (r -= w[k]) > 0) k++;
  const [mode, , min, tr, make] = options[k];
  return e.done(make ? make() : mode === 'transit' ? transitTrip(T, paths, tr, trips, j) : e.move(mode, min));
}

// Each mode's chance for trip j, without choosing (for calibration): {walk: p, …}, or null if the mode is forced.
export function modeChances(T, paths, trips, j) {
  const e = evaluate(T, paths, trips, j);
  if (e.forced) return null;
  let best = Infinity;
  for (const op of e.options) best = Math.min(best, op[1]);
  const out = {};
  let total = 0;
  for (const [mode, cost] of e.options) {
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
  const move = (mode, min) => ({ mode: M[mode], o, d, legs: [{ move: true, mode: M[mode], fx, fy, tx, ty, min }] });
  const done = (choice) => {
    // Keep track of where the agent's vehicle is, and of the bike parking it takes a space of.
    if (T.bikeAt[i] >= 0 && (goingHome || T.with[i] === WITH_BIKE)) { T.bikeParks[T.bikeAt[i]].used--; T.bikeAt[i] = -1; }
    if (goingHome) { T.out[i] = 0; T.with[i] = WITH_NONE; } else {
      if (atHome) T.with[i] = choice.mode === M.car ? WITH_CAR : choice.mode === M.bike && A.bike[i] ? WITH_BIKE : choice.parkAt >= 0 ? WITH_PARKED : WITH_NONE;
      if (atHome && choice.parkAt >= 0) T.parkAt[i] = choice.parkAt;
      T.out[i] = 1;
      const b = atHome && choice.parkAt >= 0 ? choice.park
        : choice.mode === M.bike && T.with[i] === WITH_BIKE ? parkNear(T, tx * net.kx, ty * net.ky) : -1;
      if (b >= 0) { const p = T.bikeParks[b]; T.bikeAt[i] = b; p.used++; p.peak = Math.max(p.peak, p.used); }
    }
    return choice;
  };
  const driveMin = carMin === NO_ROUTE ? 6 + ((1.3 * metres) / 1000 / 25) * 60 : carMin;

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
  const share = !ownBike && dockNear(T, fx * net.kx, fy * net.ky) && dockNear(T, tx * net.kx, ty * net.ky);
  if ((ownBike || share) && metres < K.bikeMaxM) {
    const sk = T.bikeSkim && o >= 0 && d >= 0 && o < city.nz && d < city.nz ? T.bikeSkim[o * city.nz + d] : 0;
    if (sk !== NO_ROUTE) {
      const feel = sk || ((DETOUR * metres) / K.bikeMPerMin) * 1.5;
      const bikeMin = (DETOUR * metres) / K.bikeMPerMin + 2;
      const extra = share ? 3 + K.bikeShareFee / vot : 0;
      const parked = !goingHome && ownBike && parkNear(T, tx * net.kx, ty * net.ky) >= 0 ? K.bikeParkMin : 0; // (bike share has its docks)
      options.push(['bike', feel + 2 + extra - parked + bikeSeasonMin(T, o, d) + K.asc.bike, bikeMin]);
    }
  }
  if (carMin !== NO_ROUTE || metres > 0) {
    const dens = d >= 0 && d < city.nz ? T.density[d] : 0;
    const park = goingHome ? 0 : dens * (trips.purpose[j] === 1 ? K.parkingWork : K.parkingOther);
    const search = goingHome ? 0 : dens * K.parkingSearchMin;
    const km = (DETOUR * metres) / 1000;
    if (A.car[i] && atHome) {
      options.push(['car', driveMin + K.carAccessMin + search + (K.carDollarsPerKm * km + park) / vot + K.asc.car,
        driveMin + K.carAccessMin]);
    }
    options.push(['lift', driveMin + K.liftWaitMin + K.asc.lift, driveMin + K.liftWaitMin]);
  }
  const t = bestTransit(T, paths, fx, fy, tx, ty, -1, -1);
  if (t) {
    t.legs = legsBetween(net, paths, t.a, t.b);
    if (t.legs && runningNow(T, t.legs)) options.push(['transit', t.cost + fareOf(T, t.legs, i, metres) / vot + K.asc.transit, 0, t]);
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
        cost += dens * K.parkingSearchMin + (K.carDollarsPerKm * (DETOUR * metres) / 1000 + park) / vot;
      }
      options.push([mode, cost, min, null, () => note({ mode: M[mode], o, d, legs: [{ move: true, mode: M[mode], fx, fy, tx, ty, min }] })]);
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
