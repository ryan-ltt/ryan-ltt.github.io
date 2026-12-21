// The first Monday, measured in advance (M4 stage 6): runs the game's own simulation worker (js/sim/worker.js)
// headless from the opening (Sunday 05:00, inherited network, default fares) to Tuesday midnight, and writes
// what contracts need from that Monday to data/toronto/monday.json: commute pairs, trips into each
// neighbourhood and people left on platforms by line, and Day 1's statistics (game/stats.js, for the Statistics tab).
// The game uses it as the measured baseline until its own
// first Monday is measured, so the first offers (and the guided contracts) are there from the start.
// Re-run after changing the population, the network, the mode choice knobs or the contract summary.
//
//   node citydev/pipeline/seed_monday.mjs   (a few minutes)

import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const DATA = path.join(ROOT, 'data', 'toronto');
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f)));

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.fetch = async (u) => ({ ok: true, json: async () => read(String(u).split('/').pop()) });
const timers = [];
globalThis.setInterval = (f, ms) => timers.push([f, ms]);

const { Contracts, packDay } = await import(pathToFileURL(path.join(ROOT, 'js', 'game', 'contracts.js')).href);
const zones = read('zones.json');
const C = new Contracts({ zones, rail: read('rail.json'), network: { routes: [] }, finance: { fleet: {} } });
const { tripStats, ledgerStats, dayMoney } = await import(pathToFileURL(path.join(ROOT, 'js', 'game', 'stats.js')).href);
const { Finance } = await import(pathToFileURL(path.join(ROOT, 'js', 'game', 'finance.js')).href);
const F = new Finance(read('rail.json'), () => null);
let stats = null;
let ledger = null;

let minute = 0;
let monday = null;
globalThis.postMessage = (m) => {
  if (m.type === 'frame') minute = m.minute;
  if (m.type === 'ledger' && m.day === 1) { C.onLedger(m); ledger = m; }
  if (m.type === 'trips' && m.day === 1) {
    stats = { ...tripStats(m), ...ledgerStats(ledger, (id) => (id === 'UP' ? 'regional' : F.modeOf[id] ?? 'bus')), ...dayMoney(F.bookOf(ledger, 1)),
      lines: Object.fromEntries(Object.entries(ledger.lines).map(([id, v]) => [id, Math.round(v.boardings)])), residents: zones.residents.reduce((a, b) => a + b, 0) };
    monday = C.summarise(m);
  }
};
globalThis.onmessage = null;
await import(pathToFileURL(path.join(ROOT, 'js', 'sim', 'worker.js')).href);
globalThis.onmessage({ data: { type: 'clock', minute: null } }); // (the worker waits for the game's saved clock: none, a new game)
globalThis.onmessage({ data: { type: 'streets', list: [] } }); // (…and for your streets: none)
while (timers.length < 3) await new Promise((r) => setTimeout(r, 20));
const [tick, frame] = timers.map((t) => t[0]);
globalThis.onmessage({ data: { type: 'speed', value: 2000 } });
const t0 = Date.now();
while (!monday) { tick(); frame(); }
const out = { built: new Date().toISOString().slice(0, 10), ...packDay(monday), stats };
fs.writeFileSync(path.join(DATA, 'monday.json'), JSON.stringify(out));
console.log(`monday.json: ${out.pairs.length} commute pairs, ${Object.keys(out.lines).length} lines,`,
  `${(fs.statSync(path.join(DATA, 'monday.json')).size / 1024).toFixed(0)} KB, in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exit(0);
