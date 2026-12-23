// People moving into developments (SPEC §6.4, M6 stage 2), in the worker.
//
// The game (game/developments.js) says how many agents each development should hold by now: residents in its
// homes and workers in its jobs, as running totals. Each development is one building added to the city's
// building arrays. Filling a slot:
// - Homes: 7 slots in 10 are new residents, drawn from the zone's census blend like everyone else but with car
//   odds that follow the site's transit access (`carP`), and given a place of work, school or campus by the same
//   gravity as at the start. 3 in 10 are existing residents who move there (likelier from nearby zones), keeping
//   their job or school; their old zone loses them.
// - Jobs: 7 slots in 10 are new in-commuters arriving through a gateway (the region grows); 3 in 10 are city
//   residents working nearby who switch to a job there.
// A slot's draws come from its own seed (development id and slot), so replaying the developments after a reload
// rebuilds an equivalent city: the same people in each development, though who moved or where a new resident works
// can differ (jobs added in between change the odds). New shops also draw shopping and leisure trips.
// - The site (player's ask 2026-12-19): when work starts (d.clear: the lot's ring), the city's buildings under the lot
//   empty. Their residents move to homes nearby (an existing resident's building, MOVE_KM), their jobs and school
//   places to buildings of the same kind nearby, and the buildings stop drawing trips. Displaced residents have first
//   claim on the development's homes: its first homes go to them, in the order they left.
// - A park and school (use 'school', M6 stage 6): its pupils are school pupils from nearby zones who switch to it
//   (no new children); its staff fill its jobs as above; its park draws leisure trips (PARK_PULL), some of which
//   end at its door.

import { cumulative, mulberry32, pick } from './rng.js';
import { DECAY_KM, drawResident, K, pickWork, zoneTraits } from './population.js';

const MOVER_SLOTS = new Set([2, 5, 8]); // of every 10: 30% movers or job switchers
const SHOP_PULL = { shopping: 1.5, leisure: 0.5 }; // trips drawn per retail job, in the zones' attraction weights
const CAT = { homes: -1, offices: 3, shops: 1, campus: 4, mixed: 1, school: 4 };
const MOVE_KM = 0.5; // displaced homes and jobs: how fast the pull of a place fades with distance (most stay within 1–2 km)
const PARK_PULL = 100; // leisure weight of a park and school's park (zone attraction weights: median 38, top tenth 240)

const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

export function makeGrowth(city) {
  return { devs: new Map(), nb0: city.blon.length, byZone: null };
}

// Add a building (a development) to the city's arrays; returns its index.
function addBuilding(city, lon, lat, z, cat) {
  const grow = (a) => { const b = new a.constructor(a.length + 1); b.set(a); return b; };
  city.blon = grow(city.blon);
  city.blat = grow(city.blat);
  city.bzone = grow(city.bzone);
  city.bcat = grow(city.bcat);
  const b = city.blon.length - 1;
  city.blon[b] = lon;
  city.blat[b] = lat;
  city.bzone[b] = z;
  city.bcat[b] = cat;
  return b;
}

// Make building b a workplace of category cat with `jobs` jobs in zone z (for picking doors on trips).
function addWork(city, b, z, cat, jobs) {
  const e = city.work[z];
  const k = e.all.indexOf(b);
  if (k < 0) { e.all.push(b); e.allJobs.push(jobs); } else e.allJobs[k] = jobs;
  const c = e.byCat[cat];
  const j = c.idx.indexOf(b);
  if (j < 0) { c.idx.push(b); c.jobs.push(jobs); } else c.jobs[j] = jobs;
  e.allCum = cumulative(e.allJobs);
  c.cum = cumulative(c.jobs);
}

// A zone drawn by weight(z) × e^(−km / decayKm) from (x, y) metres.
function zoneNear(city, x, y, decayKm, weight, rng) {
  const w = new Float64Array(city.nz);
  for (let z = 0; z < city.nz; z++) {
    const s = weight(z);
    if (s > 0) w[z] = s * Math.exp(-Math.hypot(city.zx[z] - x, city.zy[z] - y) / 1000 / decayKm);
  }
  return pick(rng, cumulative(w));
}

// A place of work, school or campus for new resident i (as buildPopulation does, without job balancing).
function placeAnchor(city, i, rng) {
  const A = city.agents;
  const { zones, gateways } = city;
  const x = city.zx[A.zone[i]];
  const y = city.zy[A.zone[i]];
  const role = A.role[i];
  if (role === 1) {
    const z = zoneNear(city, x, y, DECAY_KM.work, (q) => zones.jobsTotal[q], rng);
    const b = z >= 0 ? pickWork(rng, city.work[z], null) : -1;
    A.anchor[i] = b;
    A.anchorZone[i] = z;
    A.jobCat[i] = b >= 0 ? city.bcat[b] : 3;
  } else if (role === 4) {
    const cum = cumulative(gateways.map((g) => g.capOut * Math.exp(-Math.hypot(g.lon * city.kx - x, g.lat * city.ky - y) / 1000 / DECAY_KM.outWork)));
    A.anchor[i] = -1 - pick(rng, cum);
    A.anchorZone[i] = -1;
    A.jobCat[i] = 3;
  } else if (role === 2 || role === 3) {
    const seats = role === 2 ? zones.attract.school : zones.attract.campus;
    const z = zoneNear(city, x, y, role === 2 ? DECAY_KM.school : DECAY_KM.campus, (q) => seats[q], rng);
    A.anchor[i] = z >= 0 ? pickWork(rng, city.work[z], [4]) : -1;
    A.anchorZone[i] = z;
  }
}

// An existing agent near (x, y), living in an original building, matching `ok`; -1 if none found.
function agentNear(G, city, x, y, ok, rng, decayKm = DECAY_KM.work) {
  const A = city.agents;
  if (!G.byZone) {
    G.byZone = Array.from({ length: city.nz }, () => []);
    for (let i = 0; i < A.n; i++) if (A.home[i] >= 0) G.byZone[A.zone[i]].push(i);
  }
  for (let tries = 0; tries < 8; tries++) {
    const z = zoneNear(city, x, y, decayKm, (q) => G.byZone[q].length, rng);
    if (z < 0) return -1;
    const list = G.byZone[z];
    for (let k = 0; k < 12; k++) {
      const i = list[Math.floor(rng() * list.length)];
      if (A.zone[i] === z && A.home[i] >= 0 && A.home[i] < G.nb0 && ok(i)) return i;
    }
  }
  return -1;
}

function inRing(lon, lat, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

// Take building b out of its zone's workplaces (no jobs, visits or school places at its door).
function dropWork(city, b) {
  const e = city.work[city.bzone[b]];
  const k = e.all.indexOf(b);
  if (k < 0) return;
  e.all.splice(k, 1);
  e.allJobs.splice(k, 1);
  e.allCum = cumulative(e.allJobs);
  for (const c of Object.values(e.byCat)) {
    const j = c.idx.indexOf(b);
    if (j >= 0) { c.idx.splice(j, 1); c.jobs.splice(j, 1); c.cum = cumulative(c.jobs); }
  }
}

// The city's buildings (not developments, not cleared already) under a lot's ring.
function buildingsIn(G, city, ring) {
  const lons = ring.map((p) => p[0]);
  const lats = ring.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  const out = new Set();
  for (let b = 0; b < G.nb0; b++) {
    const lon = city.blon[b];
    const lat = city.blat[b];
    if (lon >= x0 && lon <= x1 && lat >= y0 && lat <= y1 && !G.gone?.has(b) && inRing(lon, lat, ring)) out.add(b);
  }
  return out;
}

// The buildings a demolition takes: those in its ring, the city's by number (sim), and developments' (devs, ids).
function takenBy(G, city, { ring, sim = [], devs = [] }) {
  const out = ring ? buildingsIn(G, city, ring) : new Set();
  for (const b of sim) if (b >= 0 && b < G.nb0 && !G.gone?.has(b)) out.add(b);
  for (const id of devs) if (G.devs.has(id) && !G.gone?.has(G.devs.get(id).b)) out.add(G.devs.get(id).b);
  return out;
}

// Who a lot (or a demolition: {ring, sim, devs}) would displace: {res, jobs (real people), buildings}.
export function underLot(G, city, what) {
  const A = city.agents;
  const under = takenBy(G, city, what);
  let res = 0;
  let jobs = 0;
  if (under.size) {
    for (let i = 0; i < A.n; i++) {
      if (A.home[i] >= 0 && under.has(A.home[i])) res++;
      if (A.anchor[i] >= 0 && (A.role[i] === 1 || A.role[i] === 5) && under.has(A.anchor[i])) jobs++;
    }
  }
  return { res: res * K, jobs: jobs * K, buildings: under.size };
}

// Empty the city's buildings under development d's lot (d.clear) into others nearby. s.back: the residents who left,
// first in line for its homes; s.cleared: how many people (real) lost their homes and jobs.
function clearSite(G, city, d, s, out, bump) {
  s.cleared = { res: 0, jobs: 0, buildings: 0 };
  s.back = [];
  const centre = [city.zx[d.zone], city.zy[d.zone]];
  vacate(G, city, buildingsIn(G, city, d.clear), d.id, () => centre, s, out, bump);
}

// Move everyone out of these buildings (a Set), near where near(zone they were in) says; the buildings are gone for good.
function vacate(G, city, gone, id, near, s, out, bump) {
  const A = city.agents;
  if (!gone.size) return;
  s.cleared.buildings = gone.size;
  G.gone ??= new Set();
  for (const b of gone) { G.gone.add(b); dropWork(city, b); }
  const rng = mulberry32((hash(id) ^ 0x5eed) >>> 0);
  for (let i = 0; i < A.n; i++) {
    if (A.home[i] >= 0 && gone.has(A.home[i])) {
      const [x, y] = near(A.zone[i]);
      const h = agentNear(G, city, x, y, (q) => !G.gone.has(A.home[q]), rng, MOVE_KM);
      if (h >= 0) {
        bump(A.zone[i], -K, 0);
        A.home[i] = A.home[h];
        A.zone[i] = A.zone[h];
        bump(A.zone[i], K, 0);
        out.moved.push(i);
        s.back.push(i);
        s.cleared.res += K;
      }
    }
    if (A.anchor[i] >= 0 && gone.has(A.anchor[i])) {
      const worker = A.role[i] === 1 || A.role[i] === 5;
      const cats = A.role[i] === 2 || A.role[i] === 3 ? [4] : [city.bcat[A.anchor[i]]];
      const weight = cats[0] === 4 && !worker ? (q) => city.zones.attract[A.role[i] === 2 ? 'school' : 'campus'][q] : (q) => city.zones.jobsTotal[q];
      const [x, y] = near(A.anchorZone[i]);
      const z = zoneNear(city, x, y, MOVE_KM, weight, rng);
      let nb = z >= 0 ? pickWork(rng, city.work[z], cats) : -1;
      if (nb < 0 || G.gone.has(nb)) nb = z >= 0 ? pickWork(rng, city.work[z], null) : -1;
      if (nb >= 0 && !G.gone.has(nb)) {
        if (worker) { bump(A.anchorZone[i], 0, -K); bump(z, 0, K); s.cleared.jobs += K; }
        A.anchor[i] = nb;
        A.anchorZone[i] = z;
      }
    }
  }
  city.destCum = null;
}

// Buildings you demolished (game/demolish.js): {id, sim, devs, ring?, zone, park: hectares of green space, which draw
// leisure trips}. Returns what develop does.
export function demolish(G, city, x) {
  const out = { zones: new Map(), moved: [], added: [] };
  const s = { cleared: { res: 0, jobs: 0, buildings: 0 }, back: [] };
  vacate(G, city, takenBy(G, city, x), x.id, (z) => [city.zx[z], city.zy[z]], s, out, bumper(out));
  out.cleared = s.cleared;
  if (x.park) { city.zones.attract.leisure[x.zone] += PARK_PULL * x.park; city.destCum = null; }
  settle(city, out);
  return out;
}
const bumper = (out) => (z, r, j) => {
  const v = out.zones.get(z) ?? [0, 0];
  v[0] += r;
  v[1] += j;
  out.zones.set(z, v);
};
// The worker's own zone counts (visiting trips, job reach) follow; destination tables are rebuilt.
function settle(city, out) {
  for (const [q, [r, j]] of out.zones) {
    city.zones.residents[q] += r;
    city.zones.jobsTotal[q] += j;
  }
}

// A design of your own (development look stage 2b) changes who lives there: bikeF scales the bike odds by its bike
// parking, kids the share of children (under 5, school age, teens) by its family-sized homes. (Its car parking is
// in carP already.)
function livedIn(t, d) {
  if ((d.bikeF ?? 1) === 1 && !d.kids) return t;
  const shares = Array.from(t.ageCum, (c, k) => c - (k ? t.ageCum[k - 1] : 0));
  for (let k = 0; k < 3; k++) shares[k] *= 1 + (d.kids ?? 0);
  return { ...t, ageCum: cumulative(shares), bikeP: Math.min(0.9, t.bikeP * (d.bikeF ?? 1)) };
}

// Bring development d ({id, lon, lat, zone, use, res, jobs: agents it should hold, carP, bikeF?, kids?, clear?: its lot's
// ring once work has started}) up to its totals.
// Returns what changed: {zones: Map(zone → [residents, jobs] in real people), moved: [agents who moved home],
// added: [new agents], cleared?: {res, jobs, buildings} (real people) when its site was cleared just now}.
export function develop(G, city, d) {
  const A = city.agents;
  const out = { zones: new Map(), moved: [], added: [] };
  const bump = bumper(out);
  const cat = CAT[d.use] ?? 3;
  let s = G.devs.get(d.id);
  if (!s) {
    // (who filled its homes, for the zone panel: movers by the zone they left, displaced residents back, newcomers)
    s = { b: addBuilding(city, d.lon, d.lat, d.zone, cat), res: 0, jobs: 0, pupils: 0, use: d.use, from: new Map(), returned: 0, newcomers: 0 };
    G.devs.set(d.id, s);
  }
  const z = d.zone;
  const x = city.zx[z];
  const y = city.zy[z];
  const t = livedIn(zoneTraits(city.zones.people, z), d);
  const seed = hash(d.id);
  const slotRng = (kind, k) => mulberry32((seed + Math.imul(k + 1, 2654435761) + kind * 97) >>> 0);
  const room = () => A.n < A.home.length;
  if (d.clear && !s.cleared) {
    clearSite(G, city, d, s, out, bump);
    out.cleared = s.cleared;
  }

  for (; s.res < d.res && room(); s.res++) {
    const rng = slotRng(1, s.res);
    const returning = s.back?.length > 0;
    let i = returning ? s.back.shift() // a displaced resident coming back
      : MOVER_SLOTS.has(s.res % 10) ? agentNear(G, city, x, y, (q) => A.role[q] !== 5 && !G.gone?.has(A.home[q]), rng) : -1;
    const isNew = i < 0;
    if (!isNew) {
      if (returning) s.returned++;
      else s.from.set(A.zone[i], (s.from.get(A.zone[i]) ?? 0) + 1);
      bump(A.zone[i], -K, 0);
      A.car[i] = A.age[i] >= 3 && rng() < d.carP ? 1 : 0;
      out.moved.push(i);
    } else {
      i = A.n++;
      s.newcomers++;
      drawResident(A, i, t, rng, d.carP);
      out.added.push(i);
    }
    A.home[i] = s.b;
    A.zone[i] = z;
    if (isNew) placeAnchor(city, i, rng);
    bump(z, K, 0);
  }
  for (; s.jobs < d.jobs && room() && cat >= 0; s.jobs++) {
    const rng = slotRng(2, s.jobs);
    let i = MOVER_SLOTS.has(s.jobs % 10)
      ? agentNear(G, city, x, y, (q) => A.role[q] === 1 && A.anchor[q] >= 0 && A.anchor[q] < G.nb0, rng) : -1;
    if (i < 0) {
      i = A.n++;
      const g = pick(rng, cumulative(city.gateways.map((gw) => gw.capIn
        * Math.exp(-Math.hypot(gw.lon * city.kx - x, gw.lat * city.ky - y) / 1000 / DECAY_KM.gateway[gw.mode]))));
      A.home[i] = -1 - g;
      A.zone[i] = -1;
      A.age[i] = 4;
      A.role[i] = 5;
      A.car[i] = city.gateways[g].mode === 'road' ? 1 : 0;
      A.bike[i] = 0;
      A.lowIncome[i] = 0;
      out.added.push(i);
    }
    A.anchor[i] = s.b;
    A.anchorZone[i] = z;
    A.jobCat[i] = cat;
    bump(z, 0, K);
    if (cat === 1) for (const [p, w] of Object.entries(SHOP_PULL)) city.zones.attract[p][z] += w * K;
  }
  if (cat >= 0 && s.jobs > 0) addWork(city, s.b, z, cat, s.jobs * K);
  if (d.use === 'school') {
    for (; s.pupils < (d.pupils ?? 0); s.pupils++) {
      const rng = slotRng(3, s.pupils);
      const i = agentNear(G, city, x, y, (q) => A.role[q] === 2 && A.anchor[q] !== s.b, rng, DECAY_KM.school);
      if (i < 0) continue;
      A.anchor[i] = s.b;
      A.anchorZone[i] = z;
      city.zones.attract.school[z] += K;
    }
    if (s.jobs > 0 && !s.park) { // open: the park draws leisure trips, some to its door (a community place)
      s.park = true;
      city.zones.attract.leisure[z] += PARK_PULL;
      addWork(city, s.b, z, 5, PARK_PULL);
      city.destCum = null;
    }
  }
  settle(city, out);
  if (out.zones.size) city.destCum = null;
  return out;
}
