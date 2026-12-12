// Daily trip chains (SPEC §5.1, §5.5): each night every agent gets the next day's plan, by role, day of the week
// and season. Commutes are fixed in place and roughly in time; shopping, errands, healthcare, leisure, worship
// and visiting pick a destination by attractiveness and distance (destination choice over a sample of zones).
//
// Times here are planned with a placeholder duration (straight-line distance, a detour factor and a blended city
// speed); the worker routes each trip when it starts, so real arrivals can be later. All rates and times below
// are tuning knobs, not data.

import { cumulative, mulberry32, normal, pick } from './rng.js';
import { K, pickWork } from './population.js';
import { dateOf, DAY_MIN } from './calendar.js';

export const PURPOSES = ['home', 'work', 'school', 'campus', 'shopping', 'errands', 'healthcare', 'leisure',
  'worship', 'visiting'];
const P = Object.fromEntries(PURPOSES.map((p, i) => [p, i]));

// Where each non-work purpose goes: its zone weight, how fast distance puts people off, and which workplace
// buildings stand for it inside a zone (category indices: 1 retail, 2 service, 3 office, 4 institutional,
// 5 community; visiting goes to homes).
const DEST = {
  shopping: { decayKm: 3, cats: [1] },
  errands: { decayKm: 2, cats: [2, 3] },
  healthcare: { decayKm: 5, cats: [4] },
  leisure: { decayKm: 5, cats: [5, 2] },
  worship: { decayKm: 3, cats: [5] },
  visiting: { decayKm: 6, cats: null },
};
const CANDIDATES = 12; // zones sampled per destination choice
// With city.destCost (travel.js destCost, by the player's choice in Settings), how costly the trip looks puts
// people off instead of the distance: decayKm × city.destMinPerKm minutes.

// Going in to work, by job category (office has hybrid days), per day of week (Sun..Sat).
const WORK_DAYS = {
  office: [0.05, 0.6, 0.78, 0.8, 0.75, 0.5, 0.08],
  other: [0.25, 0.88, 0.9, 0.9, 0.9, 0.86, 0.35],
};
const SUMMER_WORK = 0.88; // holidays
const STOP_ON_WAY_HOME = 0.22;
const EVENING_OUT = [0.12, 0.08, 0.1, 0.1, 0.12, 0.28, 0.3]; // workers and students, per day of week
// Non-work tours for people at home that day: mean tours per person, per day of week.
const TOURS = [0.9, 0.85, 0.85, 0.85, 0.9, 1.0, 1.25];
const TOUR_MIX = { // purpose shares by kind of day
  weekday: { shopping: 0.33, errands: 0.22, healthcare: 0.1, leisure: 0.23, visiting: 0.12 },
  saturday: { shopping: 0.45, errands: 0.1, leisure: 0.3, visiting: 0.15 },
  sunday: { shopping: 0.22, leisure: 0.38, visiting: 0.28, worship: 0.12 },
};
const SEASON_MIX = [ // multipliers by season (spring, summer, fall, winter)
  {}, { leisure: 1.4, shopping: 0.9 }, {}, { shopping: 1.3, leisure: 0.8 },
];
// When tours start (hours, mean and spread) and how long people stay (hours).
const TOUR_TIME = {
  shopping: [13.5, 2.2, 1.0], errands: [11.5, 2, 0.5], healthcare: [10.5, 1.5, 1.5],
  leisure: [17.5, 3, 2.0], worship: [10, 1.2, 1.5], visiting: [15, 3, 2.5],
};
const SATURDAY_LEISURE = [14, 3.5];

// Big events (SPEC §5.5, M6 stage 6): city.events [{day, lon, lat, zone, start, end (minutes of the day), fans
// (real people)}]. Fans are drawn from residents and, for `outside` of them, from in-commuters not working that
// day (so they come through the gateways); a fan skips their usual outings, arrives before the start (within
// ARRIVE minutes, at least 15 early) and leaves after the end (within LEAVE). A commuter is a fan only if home in time.
const EVENT = { outside: 0.25, arrive: [15, 75], leave: [0, 30] };

// Placeholder travel time (minutes) until routing: 1.3 x straight line at 22 km/h, plus 6 minutes.
export const travelMinutes = (meters) => 6 + ((1.3 * meters) / 1000 / 22) * 60;

// The plan for one day, all at once (tests, the first day).
export function planDay(city, day, seed = 1) {
  const steps = planDaySteps(city, day, seed);
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

// The same, as a generator that yields every few thousand agents, so the worker can build tomorrow's plan in
// slices through the evening instead of stalling at once.
export function* planDaySteps(city, day, seed = 1) {
  const rng = mulberry32((seed * 7919 + day * 104729) >>> 0);
  const { agents: A, gateways, kx, ky, blon, blat, zx, zy } = city;
  const { dow, season } = dateOf(day * DAY_MIN);
  const kind = dow === 0 ? 'sunday' : dow === 6 ? 'saturday' : 'weekday';
  const summer = season === 1;
  const base = day * DAY_MIN;

  // Destination sampling tables: zone weights for each purpose (visiting: where people live).
  if (!city.destCum) {
    city.destCum = {};
    for (const p of Object.keys(DEST)) {
      const w = p === 'visiting' ? city.zones.residents : city.zones.attract[p];
      city.destCum[p] = cumulative(w);
    }
  }
  const mix = Object.entries(TOUR_MIX[kind]).map(([p, s]) => [p, s * (SEASON_MIX[season][p] || 1)]);
  const mixCum = cumulative(mix.map(([, s]) => s));

  const trips = { depart: [], arrive: [], agent: [], fx: [], fy: [], tx: [], ty: [], purpose: [], fromZone: [], toZone: [],
    fromGate: [], toGate: [], event: [] };
  const add = (i, t0, from, to, purpose, event = 0) => {
    const dur = travelMinutes(Math.hypot((to[0] - from[0]) * kx, (to[1] - from[1]) * ky));
    trips.depart.push(base + t0);
    trips.arrive.push(base + t0 + dur);
    trips.agent.push(i);
    trips.fx.push(from[0]); trips.fy.push(from[1]); trips.tx.push(to[0]); trips.ty.push(to[1]);
    trips.purpose.push(purpose);
    trips.fromZone.push(from[2]);
    trips.toZone.push(to[2]);
    trips.fromGate.push(from[3] ?? -1);
    trips.toGate.push(to[3] ?? -1);
    trips.event.push(event);
    return t0 + dur;
  };
  const homeOf = (i) => {
    const h = A.home[i];
    if (h >= 0) return [blon[h], blat[h], A.zone[i]];
    const g = gateways[-1 - h];
    return [g.lon, g.lat, -1, -1 - h];
  };
  const anchorOf = (i) => {
    const b = A.anchor[i];
    if (b >= 0) return [blon[b], blat[b], A.anchorZone[i]];
    if (b <= -1 && A.anchorZone[i] < 0) {
      const g = gateways[-1 - b];
      return [g.lon, g.lat, -1, -1 - b];
    }
    const z = A.anchorZone[i];
    return [zx[z] / kx, zy[z] / ky, z];
  };
  const clockMin = (meanH, sdH, lo = 4, hi = 23.5) => 60 * Math.min(hi, Math.max(lo, meanH + sdH * normal(rng)));
  const stay = (h, spread = 0.4) => 60 * h * Math.max(0.3, 1 + spread * normal(rng));

  // A destination for a non-work purpose, near `from`.
  const destination = (purpose, from, i) => {
    const cum = city.destCum[purpose];
    const fx = from[0] * kx;
    const fy = from[1] * ky;
    const tau = DEST[purpose].decayKm * city.destMinPerKm;
    let best = -1;
    let total = 0;
    for (let c = 0; c < CANDIDATES; c++) {
      const z = pick(rng, cum);
      if (z < 0) continue;
      const m = Math.hypot(zx[z] - fx, zy[z] - fy);
      const cost = city.destCost ? city.destCost(i, from[2], z, m) : null;
      const w = cost === null ? Math.exp(-m / 1000 / DEST[purpose].decayKm) : Math.exp(-cost / tau);
      total += w;
      if (rng() * total < w) best = z;
    }
    if (best < 0) return null;
    return pointIn(best, DEST[purpose].cats);
  };
  const pointIn = (z, cats) => {
    let b = -1;
    if (cats) b = pickWork(rng, city.work[z], cats);
    else {
      const r = pick(rng, city.homeCum[z]);
      if (r >= 0) b = city.zoneStart[z] + r;
    }
    if (b >= 0) return [blon[b], blat[b], z];
    return [zx[z] / kx, zy[z] / ky, z];
  };
  // One or more home-based tours starting after `free` (minutes), each to its own destination.
  const tours = (i, home, count, free, chooser) => {
    let t = free;
    for (let k = 0; k < count; k++) {
      const purpose = chooser();
      const [mean, sd, dwell] = purpose === 'leisure' && kind === 'saturday'
        ? [...SATURDAY_LEISURE, TOUR_TIME.leisure[2]] : TOUR_TIME[purpose];
      const start = Math.max(t + 20, clockMin(mean + (kind === 'sunday' ? 1 : 0), sd, 7, 22));
      const to = destination(purpose, home, i);
      if (!to) continue;
      const there = add(i, start, home, to, P[purpose]);
      t = add(i, there + stay(dwell), to, home, P.home);
      if (t > 23.5 * 60) break;
    }
  };
  const tourCount = (mean) => {
    let n = 0;
    let m = mean;
    while (m > 0) { if (rng() < Math.min(1, m)) n++; m -= 1; }
    return n;
  };
  const fromMix = () => mix[pick(rng, mixCum)][0];

  // Today's event, if any. Fans (K real people an agent) are drawn as the agents go by, residents and outside
  // apart: each agent's chance is what is still needed over the agents still to come, over the share of those
  // asked so far who were free to go, so the count lands near the event's.
  const ev = (city.events ?? []).find((e) => e.day === day);
  const fan = { left: [0, 0], need: [0, 0], asked: [0, 0], went: [0, 0] };
  if (ev) {
    for (let i = 0; i < A.n; i++) if (A.age[i] > 0) fan.left[A.role[i] === 5 ? 1 : 0]++;
    fan.need = [(ev.fans / K) * (1 - EVENT.outside), (ev.fans / K) * EVENT.outside];
  }
  const isFan = (k) => {
    const rate = fan.asked[k] ? Math.max(0.2, fan.went[k] / fan.asked[k]) : 1;
    const p = (fan.need[k] - fan.went[k]) / Math.max(1, fan.left[k]--) / rate;
    if (rng() >= p) return false;
    fan.asked[k]++;
    return true;
  };
  const venue = ev ? [ev.lon, ev.lat, ev.zone] : null;
  // A fan's trips there and back, if they are free from `free` (minutes).
  const toEvent = (i, home, free) => {
    const dur = travelMinutes(Math.hypot((venue[0] - home[0]) * kx, (venue[1] - home[1]) * ky));
    const leave = ev.start - EVENT.arrive[0] - (EVENT.arrive[1] - EVENT.arrive[0]) * rng() - dur;
    if (leave < free) return false;
    add(i, leave, home, venue, P.leisure, 1);
    add(i, ev.end + EVENT.leave[0] + (EVENT.leave[1] - EVENT.leave[0]) * rng(), venue, home, P.home, 1);
    return true;
  };

  for (let i = 0; i < A.n; i++) {
    if ((i & 2047) === 0) yield;
    const role = A.role[i];
    const age = A.age[i];
    if (age === 0) continue; // under 5: travels with a parent, not on their own
    const home = homeOf(i);
    let busyUntil = 0; // minutes; after this, free for an evening out
    let commuted = false;
    if (role === 1 || role === 4 || role === 5) {
      const table = A.jobCat[i] === 3 ? WORK_DAYS.office : WORK_DAYS.other;
      if (rng() < table[dow] * (summer ? SUMMER_WORK : 1)) {
        const late = A.jobCat[i] === 1 || A.jobCat[i] === 2 || A.jobCat[i] === 5; // retail, service, venues
        const leave = late ? clockMin(9.5, 2, 5, 16) : clockMin(7.75, 0.85, 5, 11);
        const work = anchorOf(i);
        const there = add(i, leave, home, work, P.work);
        const done = there + stay(late ? 7 : 8.75, 0.1);
        if (role !== 5 && rng() < STOP_ON_WAY_HOME) {
          const purpose = rng() < 0.55 ? 'shopping' : rng() < 0.6 ? 'errands' : 'leisure';
          const stop = destination(purpose, work, i);
          if (stop) {
            const at = add(i, done, work, stop, P[purpose]);
            busyUntil = add(i, at + stay(0.6), stop, home, P.home);
          } else busyUntil = add(i, done, work, home, P.home);
        } else busyUntil = add(i, done, work, home, P.home);
        commuted = true;
      }
    } else if ((role === 2 || role === 3) && dow >= 1 && dow <= 5 && (!summer || (role === 3 && rng() < 0.15))) {
      const place = anchorOf(i);
      const leave = role === 2 ? clockMin(8.05, 0.25, 7, 9) : clockMin(9.5, 1.3, 7, 15);
      const there = add(i, leave, home, place, role === 2 ? P.school : P.campus);
      const leaveAgain = role === 2 ? Math.max(there + 60, clockMin(15.3, 0.4, 14, 17)) : there + stay(5, 0.3);
      busyUntil = add(i, leaveAgain, place, home, P.home);
      commuted = true;
    }
    if (ev && isFan(role === 5 ? 1 : 0) && toEvent(i, home, commuted ? busyUntil + 30 : 0)) { fan.went[role === 5 ? 1 : 0]++; continue; }
    if (role === 5) continue; // in-commuters only come in to work
    if (commuted) {
      if (rng() < EVENING_OUT[dow] * (summer ? 1.3 : 1) && busyUntil < 20 * 60) {
        tours(i, home, 1, busyUntil, () => (rng() < 0.8 ? 'leisure' : 'visiting'));
      }
    } else {
      tours(i, home, tourCount(TOURS[dow] * (age === 5 ? 0.85 : 1)), 0, fromMix);
    }
  }

  // Sorted by departure minute (a bucket sort: order within a minute does not matter), as typed arrays.
  yield;
  const n = trips.depart.length;
  const first = base;
  const buckets = new Int32Array(2 * DAY_MIN + 2);
  const slot = (k) => Math.min(buckets.length - 2, Math.max(0, Math.floor(trips.depart[k] - first)));
  for (let k = 0; k < n; k++) buckets[slot(k) + 1]++;
  for (let b = 1; b < buckets.length; b++) buckets[b] += buckets[b - 1];
  const order = new Int32Array(n);
  for (let k = 0; k < n; k++) order[buckets[slot(k)]++] = k;
  yield;
  const out = {
    n,
    depart: new Float64Array(n), arrive: new Float64Array(n), agent: new Int32Array(n),
    fx: new Float32Array(n), fy: new Float32Array(n), tx: new Float32Array(n), ty: new Float32Array(n),
    purpose: new Uint8Array(n), fromZone: new Int16Array(n), toZone: new Int16Array(n),
    fromGate: new Int16Array(n), toGate: new Int16Array(n), event: new Uint8Array(n),
  };
  for (const f of Object.keys(trips)) {
    const src = trips[f];
    const dst = out[f];
    for (let j = 0; j < n; j++) dst[j] = src[order[j]];
    yield;
  }
  return out;
}
