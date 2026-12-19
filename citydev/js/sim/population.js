// The people of the city (SPEC §5.1): agents made from the city pack, each standing for K real residents.
//
// Every occupied building gets residents / K agents (rounded at random, so totals hold). Each agent draws an age
// group from its zone's census blend, then a role: school (5-14 and most of 15-19), campus (some 18-24), worker
// (enough to match the zone's employment rate) or none. Workers and students get a fixed place to go, chosen by
// a gravity model over zones (bigger and closer is likelier). Jobs the city's own workers leave empty are filled
// by in-commuters who enter through the gateways; some residents work outside the city and leave through them.
//
// Tuning knobs (estimates, not data) are the constants below; stage 4 calibrates against the 2016 mode split.

import { cumulative, mulberry32, pick } from './rng.js';

export const K = 10; // real residents per agent (20 until 2026-12-19: 10 keeps 500× with room to spare, player's ask)
export const AGES = ['under5', 'school', 'teen', 'young', 'adult', 'senior'];
export const ROLES = ['none', 'worker', 'school', 'campus', 'outWorker', 'inWorker'];
export const CATEGORIES = ['manufacturing', 'retail', 'service', 'office', 'institutional', 'community'];

const TEEN_HIGH_SCHOOL = 0.6; // of 15-19 year olds (the 15-17s)
const TEEN_CAMPUS = 0.25; // of 15-19 year olds (most 18-19s)
const YOUNG_CAMPUS = 0.45; // of 20-24 year olds
const AGE_WORK_WEIGHT = { teen: 0.35, young: 1, adult: 1, senior: 0.12 };
const OUT_COMMUTE = 0.12; // share of working residents whose job is outside the city
const WORK_DECAY_KM = 8; // residents: how fast a job's pull fades with distance
const GATEWAY_DECAY_KM = { road: 15, rail: 30 }; // in-commuters (GO riders mostly head downtown)
const SCHOOL_DECAY_KM = 1.2;
const CAMPUS_DECAY_KM = 8;
const BALANCE_ROUNDS = 4; // rounds pulling each zone's filled jobs towards its job count
const GROWTH_ROOM = 30000; // spare agent slots for people moving into developments (growth.js): 600k people

// A zone's census blend as drawing odds for its residents: age groups, the employment scale, car and bike odds.
export function zoneTraits(P, z) {
  const shares = [P.under5[z], P.school[z], P.age15_19[z], P.age20_24[z], 0, P.seniors[z]];
  shares[4] = Math.max(0, 1000 - shares.reduce((a, b) => a + b, 0));
  // Employment among people 15+ who are not students, so the zone's employment rate holds.
  const pop15 = (shares[2] + shares[3] + shares[4] + shares[5]) / 1000;
  const weighted = (shares[2] * (1 - TEEN_HIGH_SCHOOL - TEEN_CAMPUS) * AGE_WORK_WEIGHT.teen
    + shares[3] * (1 - YOUNG_CAMPUS) * AGE_WORK_WEIGHT.young + shares[4] * AGE_WORK_WEIGHT.adult
    + shares[5] * AGE_WORK_WEIGHT.senior) / 1000;
  return {
    ageCum: cumulative(shares),
    scale: weighted > 0 ? (P.employed[z] / 1000) * pop15 / weighted : 0,
    carP: Math.min(0.95, (P.drive[z] + P.passenger[z]) / 1000 + 0.1),
    bikeP: Math.min(0.8, 0.2 + (4 * P.bike[z]) / 1000),
    lowP: P.lowIncome[z] / 1000,
  };
}

// Agent i's age, role, car, bike and low-income flag, drawn from zone traits t (carP: the car odds to use).
export function drawResident(A, i, t, rng, carP = t.carP) {
  const age = pick(rng, t.ageCum);
  A.age[i] = age;
  let role = 0;
  const r = rng();
  if (age === 1) role = 2;
  else if (age === 2 && r < TEEN_HIGH_SCHOOL) role = 2;
  else if (age === 2 && r < TEEN_HIGH_SCHOOL + TEEN_CAMPUS) role = 3;
  else if (age === 3 && r < YOUNG_CAMPUS) role = 3;
  else if (age >= 2) {
    const wgt = AGE_WORK_WEIGHT[AGES[age]];
    if (rng() < Math.min(0.97, t.scale * wgt)) role = rng() < OUT_COMMUTE ? 4 : 1;
  }
  A.role[i] = role;
  A.car[i] = age >= 3 && rng() < carP ? 1 : 0;
  A.bike[i] = age >= 1 && rng() < t.bikeP ? 1 : 0;
  A.lowIncome[i] = rng() < t.lowP ? 1 : 0;
}
export const DECAY_KM = { work: WORK_DECAY_KM, school: SCHOOL_DECAY_KM, campus: CAMPUS_DECAY_KM,
  gateway: GATEWAY_DECAY_KM, outWork: 15 }; // for people placed later (growth.js)

export function buildPopulation(zones, bjson, gatewaysJson, seed = 1) {
  const rng = mulberry32(seed);
  const nz = zones.lon.length;
  const { kx, ky } = zones.hex;
  const zx = Float64Array.from(zones.lon, (v) => v * kx);
  const zy = Float64Array.from(zones.lat, (v) => v * ky);

  // ---------------------------------------------------------------- buildings
  const nb = bjson.lon.length;
  const blon = new Float64Array(nb);
  const blat = new Float64Array(nb);
  let lo = 0;
  let la = 0;
  for (let i = 0; i < nb; i++) {
    lo += bjson.lon[i];
    la += bjson.lat[i];
    blon[i] = lo / 1e5;
    blat[i] = la / 1e5;
  }
  const zoneStart = new Int32Array(nz + 1);
  for (let z = 0; z < nz; z++) zoneStart[z + 1] = zoneStart[z] + zones.buildings[z];
  const bzone = new Int16Array(nb);
  for (let z = 0; z < nz; z++) bzone.fill(z, zoneStart[z], zoneStart[z + 1]);

  // Workplace buildings per zone, by job category, for picking a door in a zone.
  const work = Array.from({ length: nz }, () => ({ all: [], allJobs: [], byCat: CATEGORIES.map(() => ({ idx: [], jobs: [] })) }));
  const bcat = new Int8Array(nb).fill(-1);
  const bjobs = new Float32Array(nb); // real jobs in each building, as the game began (a building's panel)
  let w = 0;
  bjson.work.forEach((d, k) => {
    w += d;
    bcat[w] = bjson.cat[k];
    bjobs[w] = bjson.jobs[k];
    const z = bzone[w];
    const entry = work[z];
    entry.all.push(w);
    entry.allJobs.push(bjson.jobs[k]);
    entry.byCat[bjson.cat[k]].idx.push(w);
    entry.byCat[bjson.cat[k]].jobs.push(bjson.jobs[k]);
  });
  for (const e of work) {
    e.allCum = cumulative(e.allJobs);
    for (const c of e.byCat) c.cum = cumulative(c.jobs);
  }
  const homeCum = [];
  for (let z = 0; z < nz; z++) {
    const s = zoneStart[z];
    homeCum.push(cumulative(bjson.residents.slice(s, zoneStart[z + 1])));
  }

  // ---------------------------------------------------------------- agents in homes
  let count = 0;
  const perBuilding = new Uint16Array(nb);
  for (let i = 0; i < nb; i++) {
    const exact = bjson.residents[i] / K;
    const n = Math.floor(exact) + (rng() < exact - Math.floor(exact) ? 1 : 0);
    perBuilding[i] = n;
    count += n;
  }
  const gateways = gatewaysJson.gateways;
  const jobsAgents = zones.jobsTotal.reduce((a, b) => a + b, 0) / K;

  // Allocate generously: in-commuters are added after the residents, and people moving into developments later.
  const cap = count + Math.ceil(jobsAgents) + 10 + GROWTH_ROOM;
  const A = {
    n: 0,
    home: new Int32Array(cap), // building index, or -1 - gateway for in-commuters
    zone: new Int16Array(cap), // home zone (-1 outside the city)
    age: new Uint8Array(cap),
    role: new Uint8Array(cap),
    anchor: new Int32Array(cap).fill(-1), // building of work, school or campus (-1 - gateway if outside)
    anchorZone: new Int16Array(cap).fill(-1),
    jobCat: new Uint8Array(cap),
    car: new Uint8Array(cap), // has a car available (rough, from the zone's car commute share)
    bike: new Uint8Array(cap),
    lowIncome: new Uint8Array(cap),
  };
  const P = zones.people;
  for (let z = 0; z < nz; z++) {
    const t = zoneTraits(P, z);
    for (let b = zoneStart[z]; b < zoneStart[z + 1]; b++) {
      for (let k = 0; k < perBuilding[b]; k++) {
        const i = A.n++;
        A.home[i] = b;
        A.zone[i] = z;
        drawResident(A, i, t, rng);
      }
    }
  }
  const residents = A.n;

  // ---------------------------------------------------------------- in-commuters
  let inWorkers = 0;
  for (let i = 0; i < residents; i++) if (A.role[i] === 1) inWorkers++;
  const inCount = Math.max(0, Math.round(jobsAgents - inWorkers));
  const gwIn = cumulative(gateways.map((g) => g.capIn));
  for (let k = 0; k < inCount; k++) {
    const i = A.n++;
    const g = pick(rng, gwIn);
    A.home[i] = -1 - g;
    A.zone[i] = -1;
    A.age[i] = 4;
    A.role[i] = 5;
    A.car[i] = k % 10 === 9 ? 0 : 1; // 9 in 10: most homes outside the city have a car (they choose how to cross)
  }

  // ---------------------------------------------------------------- places of work, school and campus
  const pointOf = (i) => {
    const h = A.home[i];
    if (h >= 0) return [blon[h] * kx, blat[h] * ky];
    const g = gateways[-1 - h];
    return [g.lon * kx, g.lat * ky];
  };
  // Group agents needing a destination by origin (home zone, or gateway for in-commuters).
  const groups = (role) => {
    const m = new Map();
    for (let i = 0; i < A.n; i++) {
      if (A.role[i] !== role) continue;
      const key = A.home[i] >= 0 ? A.zone[i] : A.home[i];
      if (!m.has(key)) m.set(key, []);
      m.get(key).push(i);
    }
    return m;
  };
  const originXY = (key, members) => (key >= 0 ? [zx[key], zy[key]] : pointOf(members[0]));

  const jobs = Float64Array.from(zones.jobsTotal, (v) => v / K);
  const workGroups = [...groups(1), ...groups(5)];
  const decayOf = (key) => (key >= 0 ? DECAY_KM.work : GATEWAY_DECAY_KM[gateways[-1 - key].mode]);
  const shadow = new Float64Array(nz).fill(1);
  const destZones = [];
  for (let z = 0; z < nz; z++) if (jobs[z] > 0) destZones.push(z);
  const weightsFor = (ox, oy, decayKm, size, out) => {
    for (let k = 0; k < destZones.length; k++) {
      const z = destZones[k];
      const d = Math.hypot(zx[z] - ox, zy[z] - oy) / 1000;
      out[k] = size[z] * shadow[z] * Math.exp(-d / decayKm);
    }
    return out;
  };
  const tmp = new Float64Array(destZones.length);
  for (let round = 0; round < BALANCE_ROUNDS; round++) {
    const filled = new Float64Array(nz);
    for (const [key, members] of workGroups) {
      const [ox, oy] = originXY(key, members);
      weightsFor(ox, oy, decayOf(key), jobs, tmp);
      let t = 0;
      for (let k = 0; k < tmp.length; k++) t += tmp[k];
      if (t <= 0) continue;
      for (let k = 0; k < tmp.length; k++) filled[destZones[k]] += (members.length * tmp[k]) / t;
    }
    for (const z of destZones) shadow[z] *= filled[z] > 0 ? Math.min(5, Math.max(0.2, jobs[z] / filled[z])) : 1;
  }
  for (const [key, members] of workGroups) {
    const [ox, oy] = originXY(key, members);
    const cum = cumulative(weightsFor(ox, oy, decayOf(key), jobs, tmp));
    for (const i of members) {
      const z = destZones[pick(rng, cum)];
      const b = pickWork(rng, work[z], null);
      A.anchor[i] = b;
      A.anchorZone[i] = z;
      A.jobCat[i] = b >= 0 ? bcat[b] : 3;
    }
  }
  // Residents working outside the city leave by a gateway: near ones and big ones are likelier.
  for (const [key, members] of groups(4)) {
    const [ox, oy] = originXY(key, members);
    const cum = cumulative(gateways.map((g) => g.capOut * Math.exp(-Math.hypot(g.lon * kx - ox, g.lat * ky - oy) / 1000 / 15)));
    for (const i of members) {
      const g = pick(rng, cum);
      A.anchor[i] = -1 - g;
      A.anchorZone[i] = -1;
      A.jobCat[i] = 3;
    }
  }
  // Students: school seats nearby, campus seats further afield.
  for (const [role, size, decay] of [[2, zones.attract.school, SCHOOL_DECAY_KM], [3, zones.attract.campus, CAMPUS_DECAY_KM]]) {
    const dz = [];
    for (let z = 0; z < nz; z++) if (size[z] > 0) dz.push(z);
    const wts = new Float64Array(dz.length);
    for (const [key, members] of groups(role)) {
      const [ox, oy] = originXY(key, members);
      for (let k = 0; k < dz.length; k++) {
        const z = dz[k];
        wts[k] = size[z] * Math.exp(-Math.hypot(zx[z] - ox, zy[z] - oy) / 1000 / decay);
      }
      const cum = cumulative(wts);
      for (const i of members) {
        const z = dz[pick(rng, cum)];
        A.anchor[i] = pickWork(rng, work[z], [4]);
        A.anchorZone[i] = z;
      }
    }
  }

  const roleCount = ROLES.map(() => 0);
  for (let i = 0; i < A.n; i++) roleCount[A.role[i]]++;
  // People who live and work in each building as the game began: those who move to a development later are taken
  // off its real counts (a building's panel).
  const bworkers = new Uint16Array(nb);
  for (let i = 0; i < A.n; i++) if ((A.role[i] === 1 || A.role[i] === 5) && A.anchor[i] >= 0) bworkers[A.anchor[i]]++;
  return {
    agents: A,
    residents,
    roleCount,
    zones,
    nz,
    zx,
    zy,
    kx,
    ky,
    blon,
    blat,
    bzone,
    bcat,
    bres: Float32Array.from(bjson.residents), // real residents, as the game began
    bjobs,
    bhomes: perBuilding, // agents living there, as the game began
    bworkers,
    zoneStart,
    homeCum,
    work,
    gateways,
  };
}

// A workplace building in zone `entry`, preferring the given categories, weighted by jobs; -1 if none.
export function pickWork(rng, entry, cats) {
  if (cats) {
    const options = cats.map((c) => entry.byCat[c]).filter((c) => c.idx.length);
    if (options.length) {
      const c = options[Math.floor(rng() * options.length)];
      return c.idx[pick(rng, c.cum)];
    }
  }
  if (!entry.all.length) return -1;
  return entry.all[pick(rng, entry.allCum)];
}
