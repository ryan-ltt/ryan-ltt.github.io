// Walking detours by zone (SPEC §12.5 M7 stage 3, js/sim/walk.js): how many metres are walked per straight-line
// metre from each zone, by heading and distance, on the city's streets and footpaths. Re-run after streets.json,
// paths.json or zones.json change.
//
//   node citydev/pipeline/walk_detours.mjs        (writes data/toronto/walk.json)

import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data', 'toronto');
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f)));
const W = await import(pathToFileURL(path.join(here, '..', 'js', 'sim', 'walk.js')).href);

const zones = read('zones.json');
const streets = read('streets.json');
const paths = read('paths.json');
if (paths.streets !== streets.nodes.length / 2) throw new Error('paths.json was built for another streets.json: rebuild it (build_toronto.py --only paths)');
const { kx, ky } = zones.hex;
const zx = Float64Array.from(zones.lon, (v) => v * kx);
const zy = Float64Array.from(zones.lat, (v) => v * ky);
const t0 = Date.now();
const G = W.buildWalkGraph(streets, paths, kx, ky);
const f = new Float32Array(zx.length * W.SECTORS * W.BANDS);
const job = W.walkDetourJob(G, zx, zy, f);
while (!job.next().done);
const t1 = Date.now();
// Without the footpaths, for comparison.
const g0 = W.buildWalkGraph(streets, null, kx, ky);
const f0 = new Float32Array(f.length);
const j0 = W.walkDetourJob(g0, zx, zy, f0);
while (!j0.next().done);
const mean = (a, b) => { let s = 0, c = 0; for (let i = 0; i < a.length; i++) if (Math.floor(i / W.SECTORS) % 2 === b) { s += a[i]; c++; } return s / c; };
console.log(`${zx.length} zones in ${((t1 - t0) / 1000).toFixed(1)} s; mean detour near ${mean(f, 0).toFixed(3)}, far ${mean(f, 1).toFixed(3)}`
  + ` (streets only: ${mean(f0, 0).toFixed(3)}, ${mean(f0, 1).toFixed(3)})`);
fs.writeFileSync(path.join(DATA, 'walk.json'), JSON.stringify({ streets: streets.nodes.length / 2, paths: paths.edges.a.length,
  zones: zx.length, sectors: W.SECTORS, bands: W.BANDS, detour: W.encodeDetours(f) }));
