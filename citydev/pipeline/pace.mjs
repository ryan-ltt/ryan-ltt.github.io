// The pace of each street's buses and streetcars (SPEC §5.7), so the TTC's routes run in the game about as fast as they are
// scheduled: runs the opening city's weekday with the real bus network (benchmark.json) in four parts, 6:00–22:00, compares
// each route's km/h with ttc_speeds.py's, and moves the streets it runs on towards the difference (each street the average
// of its routes, by how much they run). Writes data/toronto/pace.json: {bus, rail: {percent of the usual pace: [street
// edges]}}. Prints game and TTC km/h by kind of route. Each run goes about halfway or more from the file it finds;
// run it again (twice from an empty {}) after changing the streets, the traffic or transit.js's speeds.
//
//   node citydev/pipeline/pace.mjs [--check: only compare]   (about a minute)

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data', 'toronto');
const TMP = path.join(here, '.cache', 'pace');
const PARTS = [[6, 10], [10, 14], [15, 19], [19, 22]];
const LEAD_MIN = 50; // run before each part's first hour, so vehicles are spread along their routes
const LIMITS = { bus: [0.55, 1.25], rail: [0.55, 1.45] };
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

if (process.argv[2] === 'part') await part(+process.argv[3], +process.argv[4]);
else await main();

// One part of the day: {routes: {id: {mode, edges, hours: {hour: [km, vehicle minutes, of them standing, of them moving off the
// street (an LRT's tunnels)]}}}}.
async function part(h0, h1) {
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.self = { location: { href: 'x' } };
  globalThis.fetch = async (u) => ({ ok: true, json: async () => json(path.join(DATA, path.basename(String(u).split('?')[0]))) });
  const timers = [];
  globalThis.setInterval = (f) => timers.push(f);
  let ready = false;
  globalThis.postMessage = (m) => { if (m.type === 'ready') ready = true; if (m.type === 'error') console.error(m); };
  globalThis.onmessage = null;
  await import(pathToFileURL(path.join(TMP, 'js', 'sim', 'worker.js')).href);
  const send = (m) => globalThis.onmessage({ data: m });
  const from = 1440 + h0 * 60; // (the first Monday)
  send({ type: 'clock', minute: from - LEAD_MIN });
  send({ type: 'streets', list: [] });
  while (!ready) await new Promise((r) => setTimeout(r, 20));
  send({ type: 'lines', lines: json(path.join(DATA, 'benchmark.json')).lines, suspend: [] });
  send({ type: 'speed', value: 500 });
  const W = globalThis.__w;
  const routes = {};
  for (let next = from; W.minute() < 1440 + h1 * 60;) {
    timers[0]();
    const now = W.minute();
    if (now < next) continue;
    next = now + 2;
    const [net, trains] = [W.net(), W.trains()];
    for (const tr of trains.list) {
      const sv = net.services[tr.v];
      const line = net.lines[sv.line];
      if (!sv.road || !tr.live || !(tr.t0 < now - 0.05) || tr.k >= tr.arrive.length) continue;
      const r = routes[line.id] ??= { mode: line.mode, edges: new Set(), hours: {} };
      for (const k of sv.road.edges) r.edges.add(k);
      const h = r.hours[Math.floor(now / 60) % 24] ??= [0, 0, 0, 0];
      const at = trains.metresAt(tr, now);
      const m = Math.abs(at - trains.metresAt(tr, now - 0.05));
      h[0] += m * 20 * 0.06; // (km/h, a sample a vehicle)
      h[1]++;
      const { fixed, pos } = sv.dirs[tr.d];
      if (m < 0.02) h[2]++;
      else if (fixed && pos.some((p, k) => k > 0 && (p - at) * (pos[k - 1] - at) <= 0 && fixed[k - 1] >= 0)) h[3]++;
    }
  }
  for (const r of Object.values(routes)) r.edges = [...r.edges];
  fs.writeFileSync(path.join(TMP, `${h0}.json`), JSON.stringify(routes));
  process.exit();
}

async function main() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.cpSync(path.join(here, '..', 'js'), path.join(TMP, 'js'), { recursive: true });
  fs.appendFileSync(path.join(TMP, 'js', 'sim', 'worker.js'), '\nglobalThis.__w = { net: () => net, trains: () => trains, minute: () => minute };\n');
  await Promise.all(PARTS.map(([a, b]) => new Promise((done, fail) => spawn(process.execPath, [fileURLToPath(import.meta.url), 'part', a, b], { stdio: 'inherit' })
    .on('exit', (code) => (code ? fail(Error(`part ${a} failed`)) : done())))));
  const ttc = json(path.join(here, '.cache', 'ttc-speeds.json'));
  // Each route's vehicle time (samples), standing and the time the TTC's timetable takes for the same way.
  const all = {};
  for (const [h0] of PARTS) {
    for (const [id, r] of Object.entries(json(path.join(TMP, `${h0}.json`)))) {
      const a = all[id] ??= { mode: r.mode, edges: new Set(), way: 0, time: 0, still: 0, off: 0, due: 0 };
      for (const k of r.edges) a.edges.add(k);
      for (const [h, [way, time, still, off]] of Object.entries(r.hours)) {
        const q = ttc[id.replace(/^TTC|^L/, '')]?.[h];
        if (!q) continue;
        a.way += way; a.time += time; a.still += still; a.off += off;
        a.due += (way * q[1]) / 60 / q[0];
      }
    }
  }
  const kinds = { 'streetcars in traffic': (id, r) => r.mode === 'streetcar' && !['509', '510', '512'].includes(id),
    'streetcars on their own tracks': (id) => ['509', '510', '512'].includes(id), 'Line 5': (id) => id === 'L5', 'Line 6': (id) => id === 'L6', buses: (_, r) => r.mode === 'bus' };
  for (const [name, is] of Object.entries(kinds)) {
    const rs = Object.entries(all).filter(([id, r]) => is(id, r)).map(([, r]) => r);
    const sum = (f) => rs.reduce((t, r) => t + r[f], 0);
    console.log(name.padEnd(32), (sum('way') / sum('time')).toFixed(1), 'km/h; TTC', (sum('way') / sum('due')).toFixed(1));
  }
  if (process.argv.includes('--check')) return;

  const file = path.join(DATA, 'pace.json');
  const pace = { bus: new Map(), rail: new Map() };
  for (const [m, list] of Object.entries(fs.existsSync(file) ? json(file) : {})) for (const [pct, ks] of Object.entries(list)) for (const k of ks) pace[m].set(k, pct / 100);
  const sums = { bus: new Map(), rail: new Map() };
  for (const [id, r] of Object.entries(all)) {
    if (r.time < 40) continue;
    const m = r.mode === 'bus' ? 'bus' : 'rail';
    const moving = r.time - r.still - r.off;
    const change = Math.min(1.6, Math.max(0.6, moving / Math.max(0.4 * moving, r.due - r.still - r.off)));
    for (const k of r.edges) {
      const s = sums[m].get(k) ?? [0, 0];
      sums[m].set(k, [s[0] + r.way * Math.log((pace[m].get(k) ?? 1) * change), s[1] + r.way]);
    }
  }
  const out = {};
  for (const m of ['bus', 'rail']) {
    out[m] = {};
    for (const [k, [a, w]] of [...sums[m]].sort((x, y) => x[0] - y[0])) {
      const p = Math.round(20 * Math.min(LIMITS[m][1], Math.max(LIMITS[m][0], Math.exp(a / w)))) * 5;
      if (p !== 100) (out[m][p] ??= []).push(k);
    }
  }
  fs.writeFileSync(file, JSON.stringify(out));
  console.log('pace.json', fs.statSync(file).size, 'bytes');
}
