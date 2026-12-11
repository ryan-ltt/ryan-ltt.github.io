// How each trip is made (SPEC §5.3): the mode, then the legs the agent will follow.
//
// Each available mode gets a generalized cost in minutes, and a logit picks one:
// - Transit: the network's generalized cost (walk and wait count double, 5 min per transfer, see transit.js) plus
//   the walk to one of the nearest stops at each end, plus the fare in minutes of the traveller's time.
// - Car (agents with a car): the congested zone-to-zone time for this period (roads.js), getting to and from the
//   car, parking search, and running cost and parking charges in minutes.
// - Lift (anyone): the same drive, plus waiting to be picked up; a lift or a taxi.
// - Bike (own bike, or bike share with docks near both ends): perceived minutes on the street network by comfort
//   (roads.js), more in fall and much more in winter.
// - Walk: straight-line distance with a detour factor.
// Mode constants (ASC) for walk, bike and lift are calibrated so residents' work trips match the 2016 census
// shares; transit has none, so its share comes from the network alone (no buses yet, so it starts low).
//
// A tour keeps its vehicle: whoever drives or cycles out drives or cycles home, and whoever leaves the car at
// home cannot drive later in the tour. Rail in-commuters arrive on their line; road ones drive.
//
// Legs: {move: true, mode, fx, fy, tx, ty, min} (lon/lat) or the transit legs from transit.legsBetween.

import { DETOUR, WALK_M_PER_MIN, WEIGHT, headway, inCityShare, legsBetween, pathCost, stopsNear } from './transit.js';
import { NO_ROUTE } from './roads.js';
import { DEFAULT_FARES, localFare } from './fares.js';

export const MODES = ['walk', 'bike', 'car', 'lift', 'transit'];
const M = Object.fromEntries(MODES.map((m, i) => [m, i]));

export const KNOBS = {
  theta: 0.1, // logit scale, per generalized minute
  // Minutes, calibrated to the 2016 census commute shares on work trips where transit is an option (SPEC §11.3).
  asc: { walk: 18.2, bike: 44.5, car: 0, lift: 89.6, transit: 0 },
  walkMaxM: 4000,
  bikeMaxM: 8000,
  bikeMPerMin: 250,
  bikeSeason: [4, 0, 6, 30], // extra perceived minutes on a bike: spring, summer, fall, winter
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
};
const K = KNOBS;
const WITH_NONE = 0;
const WITH_CAR = 1;
const WITH_BIKE = 2;

export function setUpTravel(city, net, bikeshare) {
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
  const n = city.agents.n;
  return {
    city, net, gateStop, density, docks, carSkim: null, bikeSkim: null, Z: 0,
    out: new Uint8Array(n), // 1 while the agent is away from home
    with: new Uint8Array(n), // vehicle the agent has with them while out
  };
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
  let best = null;
  for (const [a, ma] of A) {
    const ca = (WEIGHT.walk * DETOUR * ma) / WALK_M_PER_MIN;
    for (const [b, mb] of B) {
      if (a === b) continue;
      const c = ca + pathCost(paths, a, b) + (WEIGHT.walk * DETOUR * mb) / WALK_M_PER_MIN - WEIGHT.transfer;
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
  const [mode, , min, tr] = options[k];
  return e.done(mode === 'transit' ? transitTrip(T, paths, tr, trips, j) : e.move(mode, min));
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
    // Keep track of where the agent's vehicle is.
    if (goingHome) { T.out[i] = 0; T.with[i] = WITH_NONE; } else {
      if (atHome) T.with[i] = choice.mode === M.car ? WITH_CAR : choice.mode === M.bike && A.bike[i] ? WITH_BIKE : WITH_NONE;
      T.out[i] = 1;
    }
    return choice;
  };
  const driveMin = carMin === NO_ROUTE ? 6 + ((1.3 * metres) / 1000 / 25) * 60 : carMin;

  const gate = fromGate >= 0 ? fromGate : toGate;
  const forced = (choice) => ({ forced: choice, done, move });
  if (gate >= 0) { // entering or leaving the city: by their gateway's mode
    const stop = T.gateStop[gate];
    if (stop < 0) return forced(move(A.car[i] ? 'car' : 'lift', driveMin + K.carAccessMin));
    const t = bestTransit(T, paths, fx, fy, tx, ty, fromGate >= 0 ? stop : -1, toGate >= 0 ? stop : -1);
    return forced(t ? transitTrip(T, paths, t, trips, j) : move('lift', driveMin + K.carAccessMin));
  }
  // A vehicle taken out comes home.
  if (!atHome && T.with[i] === WITH_CAR) return forced(move('car', driveMin + K.carAccessMin));
  if (!atHome && T.with[i] === WITH_BIKE) return forced(move('bike', (DETOUR * metres) / K.bikeMPerMin + 2));

  const options = [];
  const walkMin = (DETOUR * metres) / WALK_M_PER_MIN;
  if (metres < K.walkMaxM) options.push(['walk', walkMin + K.asc.walk, walkMin]);
  const ownBike = A.bike[i] && atHome;
  const share = !ownBike && dockNear(T, fx * net.kx, fy * net.ky) && dockNear(T, tx * net.kx, ty * net.ky);
  if ((ownBike || share) && metres < K.bikeMaxM) {
    const sk = T.bikeSkim && o >= 0 && d >= 0 && o < city.nz && d < city.nz ? T.bikeSkim[o * city.nz + d] : 0;
    if (sk !== NO_ROUTE) {
      const feel = sk || ((DETOUR * metres) / K.bikeMPerMin) * 1.5;
      const bikeMin = (DETOUR * metres) / K.bikeMPerMin + 2;
      const extra = share ? 3 + K.bikeShareFee / vot : 0;
      options.push(['bike', feel + 2 + extra + K.bikeSeason[city.season ?? 0] + K.asc.bike, bikeMin]);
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
  return { options, done, move };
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
  const walk = (x0, y0, x1, y1, m) => ({ move: true, mode: M.walk, fx: x0, fy: y0, tx: x1, ty: y1, min: (DETOUR * m) / WALK_M_PER_MIN });
  const legs = [];
  if (t.ma > 0) legs.push(walk(fx, fy, sa.lon, sa.lat, t.ma));
  for (const l of inner) {
    if (l.walk) {
      const a = net.stops[l.a];
      const b = net.stops[l.b];
      legs.push(walk(a.lon, a.lat, b.lon, b.lat, Math.hypot(a.x - b.x, a.y - b.y)));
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
