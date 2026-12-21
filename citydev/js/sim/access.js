// Transit access by zone (SPEC §6.4, M6 stage 1), for land value: how far each zone is from a frequent stop and
// from a rapid-transit station, and how many jobs it reaches by transit on a weekday morning.
//
// Job reach is one path search per zone (seeded with the walk to its nearby stops), not the all-pairs costs the
// riders use, so it needs no big table. A destination zone's jobs count fully if the trip there costs at most
// ACCESS.reach[0] generalized minutes (weighted as riders weigh them: transit.js WEIGHT), fading to none at
// ACCESS.reach[1]; walking the whole way counts too. Run as a background job (worker 'access'), a few zones a step.

import { pathSearch, SERVICE_PERIODS, stopsNear, WALK_M_PER_MIN, walkMetres, WEIGHT } from './transit.js';

export const ACCESS = {
  reach: [30, 75], // generalized minutes: jobs count fully within the first, fading to none at the second
  frequentHeadway: 10, // a stop with service this often or better at 8 am on a weekday is frequent
  hour: 8,
  maxM: 2000, // distances are searched this far
  zonesPerStep: 24,
  // Job centres (contracts.js, M6 stage 6): residents by clock minutes to each, in bins of binMin up to bins × binMin.
  binMin: 5, bins: 24,
};
const RAPID = new Set(['subway', 'lrt', 'regional']);
const CELL = 500;

// Nearest-point search over a few flagged stops.
function grid(points) {
  const g = new Map();
  for (const [x, y] of points) {
    const k = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
    if (!g.has(k)) g.set(k, []);
    g.get(k).push([x, y]);
  }
  const R = Math.ceil(ACCESS.maxM / CELL);
  return (x, y) => {
    let best = Infinity;
    const gx = Math.floor(x / CELL);
    const gy = Math.floor(y / CELL);
    for (let i = gx - R; i <= gx + R; i++) {
      for (let j = gy - R; j <= gy + R; j++) {
        for (const [px, py] of g.get(`${i},${j}`) ?? []) best = Math.min(best, Math.hypot(px - x, py - y));
      }
    }
    return best;
  };
}

// steps: ceil(nz / zonesPerStep) + 2. Returns {frequentM, rapidM (metres, Infinity if none within maxM),
// reach (jobs), centres, version}.
// walkW: how much walking counts in each zone (transit.js walkWeights().zone).
// centres: job centres, each a list of its core zones; centres[k * bins + b] = residents whose quickest transit
// trip (or walk) to the nearest of them, in clock minutes on a weekday morning, falls in bin b (the last: beyond).
export function* accessJob(net, city, jobs, walkW, centres = []) {
  let ms = 0; // time spent working, for tuning
  let t0 = performance.now();
  const pause = () => { ms += performance.now() - t0; };
  const nz = city.nz;
  // Stops' weekday 8 am trips an hour, and those served by subway, LRT or GO.
  const tph = new Float64Array(net.stops.length);
  const rapid = new Uint8Array(net.stops.length);
  const P = SERVICE_PERIODS.findIndex((p) => ACCESS.hour >= p.from && ACCESS.hour < p.to);
  net.services.forEach((s) => {
    if (s.retired) return;
    const line = net.lines[s.line];
    const t = line.tph.weekday[ACCESS.hour] * s.share; // each way
    for (const st of new Set(s.dirs.flatMap((d) => d.stops))) {
      tph[st] += t;
      if (RAPID.has(line.mode) && t > 0) rapid[st] = 1;
    }
  });
  const pts = (keep) => net.stops.map((s, i) => (keep(i) ? [s.x, s.y] : null)).filter(Boolean);
  const nearFrequent = grid(pts((i) => tph[i] >= 60 / ACCESS.frequentHeadway));
  const nearRapid = grid(pts((i) => rapid[i]));
  const frequentM = new Float32Array(nz);
  const rapidM = new Float32Array(nz);
  // Walk costs to and from each zone's nearby stops.
  const walkCost = (z, m) => (walkW[z] * m) / WALK_M_PER_MIN; // m: metres walked
  // (a walk too long to count, for reach or the last job-centre bin, isn't worked out: walked is never under straight)
  const WALK_FAR_M = Math.max(ACCESS.reach[1] / Math.min(WEIGHT.walk, WEIGHT.walkDense), ACCESS.bins * ACCESS.binMin) * WALK_M_PER_MIN;
  const walkTo = (z, y) => {
    const m = Math.hypot(city.zx[y] - city.zx[z], city.zy[y] - city.zy[z]);
    return m > WALK_FAR_M ? Infinity : walkMetres(city.zx[z], city.zy[z], city.zx[y], city.zy[y], z, y);
  };
  const ends = new Array(nz);
  const endsM = new Array(nz); // in clock minutes
  for (let z = 0; z < nz; z++) {
    frequentM[z] = nearFrequent(city.zx[z], city.zy[z]);
    rapidM[z] = nearRapid(city.zx[z], city.zy[z]);
    const near = stopsNear(net, city.zx[z], city.zy[z], z);
    ends[z] = near.map(([s, m]) => [s, walkCost(z, m)]);
    endsM[z] = near.map(([s, m]) => [s, m / WALK_M_PER_MIN]);
  }
  const { bins, binMin } = ACCESS;
  const toCentres = new Float32Array(centres.length * bins);
  const plain = centres.length ? pathSearch(net, 'weekday', P, null, true) : null;
  const residents = city.zones.residents;
  pause();
  yield;
  t0 = performance.now();
  const search = pathSearch(net, 'weekday', P);
  const reach = new Float32Array(nz);
  const [lo, hi] = ACCESS.reach;
  for (let z = 0; z < nz; z++) {
    const cur = ends[z].length ? search.run(ends[z]) : null;
    let n = 0;
    for (let y = 0; y < nz; y++) {
      if (!jobs[y]) continue;
      let c = walkCost(z, walkTo(z, y));
      if (cur) for (const [b, w] of ends[y]) c = Math.min(c, cur[b] + w - WEIGHT.transfer);
      if (c < hi) n += c <= lo ? jobs[y] : (jobs[y] * (hi - c)) / (hi - lo);
    }
    reach[z] = n;
    if (plain && residents[z]) {
      const cm = endsM[z].length ? plain.run(endsM[z]) : null;
      centres.forEach((core, k) => {
        let best = Infinity;
        for (const y of core) {
          let c = walkTo(z, y) / WALK_M_PER_MIN;
          if (cm) for (const [b, w] of endsM[y]) c = Math.min(c, cm[b] + w);
          best = Math.min(best, c);
        }
        toCentres[k * bins + Math.min(bins - 1, Math.floor(best / binMin))] += residents[z];
      });
    }
    if (z % ACCESS.zonesPerStep === ACCESS.zonesPerStep - 1) { pause(); yield; t0 = performance.now(); }
  }
  pause();
  return { frequentM, rapidM, reach, centres: toCentres, version: net.version, ms: Math.round(ms) };
}
export const accessJobSteps = (city) => Math.ceil(city.nz / ACCESS.zonesPerStep) + 2;
