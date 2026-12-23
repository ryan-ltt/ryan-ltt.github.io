// Warm start for road congestion: runs the simulation's own trip planning, mode choice and road learning
// (js/sim) offline for a few days of each kind (weekday, Saturday, Sunday), so the game opens with rush hours
// already learned instead of free-flowing roads. Writes data/toronto/traffic.json. Re-run after changing the
// street graph, the population or the mode choice knobs (the game ignores a file built for another graph).
//
//   node citydev/pipeline/warm_traffic.mjs [days]   (default 6 days per kind; about 3–4 minutes)

import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data', 'toronto');
const SIM = pathToFileURL(path.join(here, '..', 'js', 'sim')).href + '/';
const { buildPopulation, K } = await import(SIM + 'population.js');
const { planDay } = await import(SIM + 'trips.js');
const { buildNetwork, computePaths, SERVICE_PERIODS, servicePeriodOf, walkWeights } = await import(SIM + 'transit.js');
const { setBikeShare, setUpTravel, chooseTrip, KNOBS } = await import(SIM + 'travel.js');
const { buildRoads, skimJob, bikeJob, Flows, PERIODS, periodOf, encodeSlowdown, roadsKey } = await import(SIM + 'roads.js');
const { mulberry32 } = await import(SIM + 'rng.js');

const SEED = 1;
const DAYS = Number(process.argv[2]) || 6;
const KINDS = { weekday: 1, saturday: 6, sunday: 0 }; // a representative day of the first week for each
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f)));
const run = (g) => { let r; do r = g.next(); while (!r.done); return r.value; };

const gw = read('gateways.json');
const streets = read('streets.json');
const city = buildPopulation(read('zones.json'), read('buildings.json'), gw, SEED);
const net = buildNetwork(read('rail.json'), city.kx, city.ky, walkWeights(city).at);
const T = setUpTravel(city, net);
setBikeShare(T, read('bikeshare.json').stations.map((s, k) => ({ id: `B${k}`, lon: s[1], lat: s[2], docks: s[3] })));
const roads = buildRoads(streets, city, gw.gateways);
T.Z = roads.Z;
T.bikeSkim = run(bikeJob(streets, city));
city.season = 0; // the game opens in spring

const out = { roads: roadsKey(roads), days: DAYS, built: new Date().toISOString().slice(0, 10), slowdown: {} };
for (const [kind, day] of Object.entries(KINDS)) {
  const paths = SERVICE_PERIODS.map((_, p) => computePaths(net, kind, p));
  T.kind = kind;
  const times = PERIODS.map(() => roads.t0.slice());
  let flows = PERIODS.map(() => null);
  for (let it = 0; it < DAYS; it++) {
    const t0 = performance.now();
    const skims = PERIODS.map((_, p) => {
      const r = run(skimJob(roads, times[p], flows[p], p));
      times[p] = r.learned;
      return r.skim;
    });
    const trips = planDay(city, day, SEED + it);
    const rng = mulberry32(SEED * 7919 + it);
    flows = PERIODS.map(() => new Flows(roads.Z));
    T.out.fill(0);
    T.with.fill(0);
    let cars = 0;
    for (let j = 0; j < trips.n; j++) {
      const h = Math.floor(trips.depart[j] / 60) % 24;
      const p = periodOf(h);
      T.carSkim = skims[p];
      T.hour = h;
      const c = chooseTrip(T, paths[servicePeriodOf(h)], trips, j, rng);
      if (c.mode === 2) { flows[p].add(c.o, c.d, K); cars++; }
      else if (c.mode === 3) flows[p].add(c.o, c.d, K * KNOBS.liftVehicles);
    }
    console.log(`${kind} day ${it + 1}: ${(cars * K).toLocaleString()} car trips, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  }
  // Learn from the last day's trips too.
  PERIODS.forEach((P, p) => {
    out.slowdown[`${kind}:${p}`] = encodeSlowdown(roads, run(skimJob(roads, times[p], flows[p], p)).learned);
  });
}
fs.writeFileSync(path.join(DATA, 'traffic.json'), JSON.stringify(out));
console.log('wrote traffic.json', (fs.statSync(path.join(DATA, 'traffic.json')).size / 1024).toFixed(0), 'KB');
