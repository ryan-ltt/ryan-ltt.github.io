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
// - A park and school (use 'school', M6 stage 6): its pupils are school pupils from nearby zones who switch to it
//   (no new children); its staff fill its jobs as above; its park draws leisure trips (PARK_PULL), some of which
//   end at its door.

import { cumulative, mulberry32, pick } from './rng.js';
import { DECAY_KM, drawResident, K, pickWork, zoneTraits } from './population.js';

const MOVER_SLOTS = new Set([2, 5, 8]); // of every 10: 30% movers or job switchers
const SHOP_PULL = { shopping: 1.5, leisure: 0.5 }; // trips drawn per retail job, in the zones' attraction weights
const CAT = { homes: -1, offices: 3, shops: 1, campus: 4, mixed: 1, school: 4 };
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

// A design of your own (development look stage 2b) changes who lives there: bikeF scales the bike odds by its bike
// parking, kids the share of children (under 5, school age, teens) by its family-sized homes. (Its car parking is
// in carP already.)
function livedIn(t, d) {
  if ((d.bikeF ?? 1) === 1 && !d.kids) return t;
  const shares = Array.from(t.ageCum, (c, k) => c - (k ? t.ageCum[k - 1] : 0));
  for (let k = 0; k < 3; k++) shares[k] *= 1 + (d.kids ?? 0);
  return { ...t, ageCum: cumulative(shares), bikeP: Math.min(0.9, t.bikeP * (d.bikeF ?? 1)) };
}

// Bring development d ({id, lon, lat, zone, use, res, jobs: agents it should hold, carP, bikeF?, kids?}) up to its
// totals.
// Returns what changed: {zones: Map(zone → [residents, jobs] in real people), moved: [agents who moved home],
// added: [new agents]}.
export function develop(G, city, d) {
  const A = city.agents;
  const out = { zones: new Map(), moved: [], added: [] };
  const bump = (z, r, j) => {
    const v = out.zones.get(z) ?? [0, 0];
    v[0] += r;
    v[1] += j;
    out.zones.set(z, v);
  };
  const cat = CAT[d.use] ?? 3;
  let s = G.devs.get(d.id);
  if (!s) {
    s = { b: addBuilding(city, d.lon, d.lat, d.zone, cat), res: 0, jobs: 0, pupils: 0, use: d.use };
    G.devs.set(d.id, s);
  }
  const z = d.zone;
  const x = city.zx[z];
  const y = city.zy[z];
  const t = livedIn(zoneTraits(city.zones.people, z), d);
  const seed = hash(d.id);
  const slotRng = (kind, k) => mulberry32((seed + Math.imul(k + 1, 2654435761) + kind * 97) >>> 0);
  const room = () => A.n < A.home.length;

  for (; s.res < d.res && room(); s.res++) {
    const rng = slotRng(1, s.res);
    let i = MOVER_SLOTS.has(s.res % 10) ? agentNear(G, city, x, y, (q) => A.role[q] !== 5, rng) : -1;
    const isNew = i < 0;
    if (!isNew) {
      bump(A.zone[i], -K, 0);
      A.car[i] = A.age[i] >= 3 && rng() < d.carP ? 1 : 0;
      out.moved.push(i);
    } else {
      i = A.n++;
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
  // The worker's own zone counts (visiting trips, job reach) follow; destination tables are rebuilt.
  for (const [q, [r, j]] of out.zones) {
    city.zones.residents[q] += r;
    city.zones.jobsTotal[q] += j;
  }
  if (out.zones.size) city.destCum = null;
  return out;
}
