// The real TTC bus network as a benchmark (SPEC §4.3): the regular and express bus routes of the TTC GTFS digest
// (../../ttc-capacity-map/data.js, a weekday, Saturday and Sunday of September 2026) traced onto the game's
// streets with the game's own route tool (js/sim/busroutes.js), stops placed as for a player's route, and the
// real trips per hour by kind of day. Writes data/toronto/benchmark.json: {built, lines} in the format the
// worker's 'lines' message takes (network.js lineDef). Used to calibrate mode choice with the buses Toronto
// really has (calibrate_modes.mjs --buses) and by the game's benchmark (SPEC §11.3).
//
// Each route runs its longest pattern (the GTFS shape with the most length), both ways through its points;
// branches and short turns are left out. A point the route tool can't use is dropped.
//
//   node citydev/pipeline/benchmark_buses.mjs   (about a minute)

import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data', 'toronto');
const SIM = pathToFileURL(path.join(here, '..', 'js', 'sim')).href + '/';
const { buildBusGraph, roadAlong, routeStops, routeThrough } = await import(SIM + 'busroutes.js');
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f)));

const MODES = new Set(['bus', 'express']);
const CAPACITY = { TTC_BUS: 51, TTC_ABUS: 77 };
const POINT_SPACING_M = 600; // waypoints at least this far apart (the route tool finds the streets between)
const KINDS = ['weekday', 'saturday', 'sunday'];
const DETOUR_OK = 1.6; // a leg up to this × the straight line between its points (plus DETOUR_SLACK_M) is fine
const DETOUR_SLACK_M = 400;

const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(here, '..', '..', 'ttc-capacity-map', 'data.js'), 'utf8'), ctx);
const digest = ctx.window.TTC;
const zones = read('zones.json');
const { kx, ky } = zones.hex;
const streets = read('streets.json');
const rail = read('rail.json');
const G = buildBusGraph(streets, kx, ky);
const railStops = [...rail.stations.filter((s) => s.inCity !== false),
  ...rail.stops.filter((s) => s.id.startsWith('SC')).map((s) => ({ ...s, streetcar: true }))];

const metres = (a, b) => Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * ky);
const lengthOf = (pts) => pts.reduce((t, p, k) => (k ? t + metres(pts[k - 1], p) : 0), 0);

const lines = [];
const failed = [];
const stretched = []; // detours, or much of the way lost: worth a look
let dropped = 0;
const t0 = Date.now();
for (const r of digest.routes) {
  if (r.agency !== 'ttc' || !MODES.has(r.mode)) continue;
  // The longest shape, as [lon, lat]; waypoints thinned to POINT_SPACING_M (ends kept).
  const shape = r.geom.map((g) => g.map(([la, lo]) => [lo, la])).sort((a, b) => lengthOf(b) - lengthOf(a))[0];
  if (!shape || shape.length < 2) { failed.push(`${r.short} (no shape)`); continue; }
  let pts = [shape[0]];
  for (const p of shape.slice(1, -1)) if (metres(pts[pts.length - 1], p) >= POINT_SPACING_M) pts.push(p);
  if (metres(pts[pts.length - 1], shape[shape.length - 1]) < POINT_SPACING_M / 2 && pts.length > 1) pts.pop();
  pts.push(shape[shape.length - 1]);
  // Route it; a point it can't use (off the streets, or where a bus can get in but not out, such as a station
  // bay) is dropped and it tries again: of a failing pair, whichever point lets it route further.
  const errAt = (e) => { const m = /Point (\d+)|points (\d+) and (\d+)/.exec(e); return m ? Number(m[1] ?? Math.min(m[2], m[3])) : 0; };
  const without = (k) => pts.filter((_, i) => i !== k);
  const planned = lengthOf(pts);
  let route = routeThrough(G, pts);
  for (let guard = 0; route.error && guard < 30 && pts.length > 2; guard++) {
    const m = /Point (\d+)|points (\d+) and (\d+)/.exec(route.error);
    const tries = !m ? [pts.length - 2] : m[1] ? [Number(m[1]) - 1] : [Number(m[2]) - 1, Number(m[3]) - 1];
    let best = null;
    for (const k of tries) {
      const p = without(k);
      const r2 = routeThrough(G, p);
      const score = r2.error ? errAt(r2.error) : Infinity;
      if (!best || score > best.score) best = { p, r2, score };
    }
    pts = best.p;
    route = best.r2;
    dropped++;
  }
  if (route.error) { failed.push(`${r.short} (${route.error})`); continue; }
  // Detours: a leg between two points much longer than the line between them (a point on a ramp or a one-way
  // piece, so the bus goes round to reach it) drops whichever of its two points makes the route shortest.
  const total = (rt) => rt.out.lengthM + rt.back.lengthM;
  for (let guard = 0; guard < 30 && pts.length > 2; guard++) {
    let bad = -1;
    let worst = 0;
    for (const d of [route.out, route.back]) {
      const along = (k) => { let m = 0; for (let i = 1; i <= d.wpAt[k]; i++) m += metres(d.path[i - 1], d.path[i]); return m; };
      for (let k = 1; k < d.wpAt.length; k++) {
        const ex = along(k) - along(k - 1) - DETOUR_OK * metres(d.path[d.wpAt[k - 1]], d.path[d.wpAt[k]]) - DETOUR_SLACK_M;
        const k1 = d === route.out ? k : pts.length - k; // back runs the points in reverse
        if (ex > worst) { worst = ex; bad = k1; }
      }
    }
    if (bad < 0) break;
    let best = null;
    for (const k of [bad - 1, bad]) {
      if (k < 0 || k >= pts.length) continue;
      const p = without(k);
      const r2 = routeThrough(G, p);
      if (!r2.error && (!best || total(r2) < total(best.r2))) best = { p, r2 };
    }
    if (!best || total(best.r2) >= total(route)) break;
    pts = best.p;
    route = best.r2;
    dropped++;
  }
  const st = routeStops(G, route, railStops);
  const dirs = [[route.out, st.out], [route.back, st.back]].map(([d, stops]) => ({ path: d.path, stops, ...roadAlong(G, d) }));
  if (dirs.some((d) => d.stops.length < 2)) { failed.push(`${r.short} (too short)`); continue; }
  // Worth a look: a route much longer than the line through its points (a detour), or that lost much of its way.
  const stretch = route.out.lengthM / lengthOf(pts);
  const kept = lengthOf(pts) / planned;
  if (stretch > 1.3 || kept < 0.8) stretched.push(`${r.short} ×${stretch.toFixed(2)}, ${(100 * kept).toFixed(0)}% kept`);
  const tripsPerHour = Object.fromEntries(KINDS.map((k) => [k, (r.hourly[k]?.n ?? new Array(24).fill(0)).slice(0, 24)]));
  lines.push({
    id: `TTC${r.short}`, ref: r.short, name: r.name, mode: 'bus', colour: r.mode === 'express' ? '#2b8a3e' : '#c0392b',
    padding: 'normal', buses: null, benchmark: true,
    vehicle: { capacity: CAPACITY[r.vehicle] ?? CAPACITY.TTC_BUS }, tripsPerHour,
    services: dirs.map((d, i) => ({
      path: d.path.map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)]), oneWay: i ? 'back' : 'out',
      stops: d.stops.map((s) => [s.id, s.m]), road: { edges: d.edges, ends: d.ends, stopAt: d.stops.map((s) => s.m) },
    })),
    stops: dirs.flatMap((d) => d.stops.map(({ id, name, lon, lat }) => ({ id, name, lon, lat }))),
  });
}

const out = { built: new Date().toISOString().slice(0, 10), source: `TTC GTFS digest ${digest.generated}`, lines };
const file = path.join(DATA, 'benchmark.json');
fs.writeFileSync(file, JSON.stringify(out));
const stops = new Set(lines.flatMap((l) => l.stops.map((s) => s.id)));
console.log(`benchmark.json: ${lines.length} routes, ${stops.size} stops, ${dropped} points dropped,`,
  `${(fs.statSync(file).size / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (failed.length) console.log(`not traced (${failed.length}): ${failed.join('; ')}`);
if (stretched.length) console.log(`worth a look (${stretched.length}): ${stretched.join('; ')}`);
