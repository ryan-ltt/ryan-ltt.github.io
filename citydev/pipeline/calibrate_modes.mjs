// Mode constants (travel.js KNOBS.asc), fitted with the buses Toronto really has (SPEC §11.3, M6 stage 5): each
// round runs the game's own simulation worker headless with the real TTC bus routes loaded (benchmark.json, from
// benchmark_buses.mjs) from the opening Sunday to Tuesday midnight, takes Monday's and Tuesday's trips to work by
// city residents, and compares their modes with their home zones' 2016 census commute shares ('other' left out).
// Walk, bike, lift and transit are moved (car stays 0) until every mode is within 0.3 points city-wide; then the
// fit is shown by neighbourhood. The game itself starts with no buses: what the people the buses carried do then
// is the player's problem to solve.
// Prints the constants to paste into KNOBS.asc. Re-run after changing the trip weights or other mode knobs, then
// warm_traffic.mjs and seed_monday.mjs.
//
//   node citydev/pipeline/calibrate_modes.mjs [--measure] [--no-buses]   (a minute or two a round; --measure: one
//   round with the constants as they are, by neighbourhood; --no-buses: without the benchmark, as the game starts)

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const DATA = path.join(ROOT, 'data', 'toronto');
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f)));
const MODES = ['walk', 'bike', 'car', 'lift', 'transit'];
const CENSUS = { car: 'drive', lift: 'passenger', transit: 'transit', walk: 'walk', bike: 'bike' };
const LIFT_MAX = 150; // minutes

// ---------------------------------------------------------------- one round (a child process: the worker keeps
// module state): `--round <asc JSON> <buses 0|1>` prints {zone: [walk, bike, car, lift, transit]} trip counts.
const at = process.argv.indexOf('--round');
if (at >= 0) {
  const asc = JSON.parse(process.argv[at + 1]);
  const buses = process.argv[at + 2] === '1';
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  // The worker's background jobs (path costs, car times) pace themselves by the clock on the wall; here it stands
  // still, so they are ready when due however fast the game runs and however slow the computer is.
  Object.defineProperty(globalThis, 'performance', { value: { now: () => 0 }, configurable: true });
  globalThis.fetch = async (u) => ({ ok: true, json: async () => read(String(u).split('/').pop()) });
  const timers = [];
  globalThis.setInterval = (f) => timers.push(f);
  globalThis.onmessage = null;
  const { KNOBS } = await import(pathToFileURL(path.join(ROOT, 'js', 'sim', 'travel.js')).href);
  Object.assign(KNOBS.asc, asc);
  let done = -1;
  let modes = null;
  const byZone = {};
  globalThis.postMessage = (m) => {
    if (m.type === 'ready') modes = m.modes.map((x) => MODES.indexOf(x));
    if (m.type !== 'trips') return;
    done = m.day;
    if (m.day < 1) return;
    for (let i = 0; i < m.n; i++) {
      if (m.purpose[i] !== 1 || m.from[i] < 0) continue; // to work, from a home in the city
      (byZone[m.from[i]] ??= [0, 0, 0, 0, 0])[modes[m.mode[i]]]++;
    }
  };
  await import(pathToFileURL(path.join(ROOT, 'js', 'sim', 'worker.js')).href);
  globalThis.onmessage({ data: { type: 'clock', minute: null } }); // (the worker waits for the game's saved clock: none, a new game)
  globalThis.onmessage({ data: { type: 'streets', list: [] } }); // (…and for your streets: none)
  while (timers.length < 3) await new Promise((r) => setTimeout(r, 20));
  const [tick, frame] = timers;
  if (buses) globalThis.onmessage({ data: { type: 'lines', lines: read('benchmark.json').lines, suspend: [] } });
  globalThis.onmessage({ data: { type: 'speed', value: 2000 } });
  while (done < 2) { tick(); frame(); }
  process.stdout.write(JSON.stringify(byZone));
  process.exit(0);
}

// ---------------------------------------------------------------- the fit
const { KNOBS } = await import(pathToFileURL(path.join(ROOT, 'js', 'sim', 'travel.js')).href);
const zones = read('zones.json');
const P = zones.people;
const buses = !process.argv.includes('--no-buses');
const census = (z) => Object.fromEntries(MODES.map((m) => [m, P[CENSUS[m]][z] / (1000 - P.other[z])]));
const round = (asc) => {
  const t0 = Date.now();
  const out = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--round', JSON.stringify(asc), buses ? '1' : '0'],
    { maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'inherit'] });
  return { byZone: JSON.parse(out), s: (Date.now() - t0) / 1000 };
};
// Shares (%) over a set of home zones: the sim's, and the census's weighted by the sim's trips from each zone.
const shares = (byZone, keep = () => true) => {
  const sim = Object.fromEntries(MODES.map((m) => [m, 0]));
  const cen = Object.fromEntries(MODES.map((m) => [m, 0]));
  let n = 0;
  for (const [z, c] of Object.entries(byZone)) {
    if (!keep(Number(z))) continue;
    const t = c.reduce((a, b) => a + b, 0);
    const cz = census(Number(z));
    MODES.forEach((m, k) => { sim[m] += c[k]; cen[m] += t * cz[m]; });
    n += t;
  }
  for (const m of MODES) { sim[m] *= 100 / n; cen[m] *= 100 / n; }
  return { sim, cen, n };
};
const fmt = (o) => MODES.map((m) => `${m} ${o[m].toFixed(1)}`).join(', ');
const byNeighbourhood = (byZone) => {
  const rows = zones.neighbourhoods.map((name, k) => ({ name, ...shares(byZone, (z) => zones.neighbourhood[z] === k) }))
    .filter((r) => r.n >= 200);
  const d = rows.map((r) => r.sim.transit - r.cen.transit);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const xs = rows.map((r) => r.cen.transit);
  const ys = rows.map((r) => r.sim.transit);
  const mx = mean(xs);
  const my = mean(ys);
  const r = mean(xs.map((x, k) => (x - mx) * (ys[k] - my))) / Math.sqrt(mean(xs.map((x) => (x - mx) ** 2)) * mean(ys.map((y) => (y - my) ** 2)));
  console.log(`By neighbourhood (${rows.length} with 200+ trips), transit share sim vs census: correlation ${r.toFixed(2)},`,
    `typical miss ${Math.sqrt(mean(d.map((x) => x * x))).toFixed(1)} points`);
  rows.sort((a, b) => (b.sim.transit - b.cen.transit) - (a.sim.transit - a.cen.transit));
  const line = (x) => `  ${x.name}: ${x.sim.transit.toFixed(0)}% (census ${x.cen.transit.toFixed(0)}%)`;
  console.log('Most over:\n' + rows.slice(0, 5).map(line).join('\n'));
  console.log('Most under:\n' + rows.slice(-5).reverse().map(line).join('\n'));
};

console.log(buses ? `With the real TTC buses (${read('benchmark.json').lines.length} routes)` : 'Without buses');
if (process.argv.includes('--measure')) {
  const { byZone, s } = round(KNOBS.asc);
  const { sim, cen, n } = shares(byZone);
  console.log(`${n} trips to work (${s.toFixed(0)} s)\n  sim:    ${fmt(sim)}\n  census: ${fmt(cen)}`);
  byNeighbourhood(byZone);
  process.exit(0);
}
for (let it = 0; it < 12; it++) {
  const { byZone, s } = round(KNOBS.asc);
  const { sim, cen } = shares(byZone);
  console.log(`${it} (${s.toFixed(0)} s): ${MODES.map((m) => `${m} ${sim[m].toFixed(1)}/${cen[m].toFixed(1)}`).join(', ')}  asc ${JSON.stringify(KNOBS.asc)}`);
  let off = 0;
  for (const m of MODES) off = Math.max(off, Math.abs(sim[m] - cen[m]));
  if (off < 0.3) { byNeighbourhood(byZone); break; }
  for (const m of ['walk', 'bike', 'lift', 'transit']) {
    // Relative to car (fixed at 0): a share too high gets a larger constant (minutes of penalty). Stepped twice
    // the plain logit step, as trips' choice sets differ (some have no other way).
    const step = (2 * (Math.log(sim[m] / cen[m]) - Math.log(sim.car / cen.car))) / KNOBS.theta;
    KNOBS.asc[m] = Math.round((KNOBS.asc[m] + step) * 10) / 10;
    // Lifts left over the census are trips with no other way (no car, no transit, too far to walk): past this
    // no trip that has another way takes one, and a larger constant changes nothing.
    if (m === 'lift') KNOBS.asc.lift = Math.min(LIFT_MAX, KNOBS.asc.lift);
  }
}
console.log('asc:', JSON.stringify(KNOBS.asc));
