// Running the rail network (SPEC §12.3 stage 3): opened lines and extensions, finished changes, timetables and
// trains for every subway and LRT line.
//
// A city line runs as rail.json has it (the worker's own copy) until something about it changes: a timetable
// set, a finished change, an opened extension, a closure, or fewer trains than it needs. Then the main thread
// sends it as a line definition (worker 'lines', its own copy suspended), built here from rail.json, the track
// as built and the player's choices. A new line is always sent this way, as far as it has opened.
//
// Times: a city line's legs run at the simulation's speed for its mode (transit.js MODE), scaled where the
// track's grade changed by how long a kilometre takes at each grade (railplan.js speeds, signals on the street).
// A new line or extension's legs come from its plan's speed profile.

import { store } from './store.js';
import { RAIL_MODES } from './railplan.js';
import { LAYOVER_MIN, MODE, PADDING, SERVICE_PERIODS } from '../sim/transit.js';

const KEY = 'citydev.railservice.v1';
export const KINDS = ['weekday', 'saturday', 'sunday'];
// Vehicles by the line's kind: how long an order takes, and the surface lines' (subway and LRT trains: MODELS).
export const TRAINS = {
  leadDays: 14, // about two seasons
  moveDays: 2, // trains moved from storage
  // The city's surface lines (feedback after M6): more cars for a streetcar line, or buses where buses run it.
  // (streetcar and streetcar45: a line's choice, one fleet each)
  streetcar: { price: 10e6, capacity: 130, lengthM: 30, label: '30 m streetcar', name: '30 m streetcars', hourly: 300 },
  streetcar45: { price: 14e6, capacity: 195, lengthM: 45, label: '45 m streetcar', name: '45 m streetcars', hourly: 350 },
  surfaceBus: { price: 1.0e6, capacity: 51, lengthM: 12, label: '12 m bus' },
};
// Subway and LRT trains (M8): a line runs one model. hourly: running cost of a train-hour; lengthM: against the platforms (PLATFORM);
// longer: the same train with more cars, for `extra` dollars each; sold: offered to any line of its kind (the others only move
// from storage); driverless: TRACK_LIMIT.driverless trains an hour; high: needs its own platforms and no track on the street.
export const MODELS = {
  TR6: { mode: 'subway', name: '6-car trains', label: '6-car subway train', capacity: 1100, price: 30e6, hourly: 1800, lengthM: 138, sold: true },
  T1_6: { mode: 'subway', name: '6-car trains (older)', label: '6-car subway train (older fleet)', capacity: 1000, price: 30e6, hourly: 1800, lengthM: 138 },
  TR4: { mode: 'subway', name: '4-car trains', label: '4-car subway train', capacity: 740, price: 20e6, hourly: 1450, lengthM: 92, longer: 'TR6', extra: 10e6 },
  DLS: { mode: 'subway', name: 'Driverless trains', label: 'driverless subway train', capacity: 1100, price: 40e6, hourly: 1300, lengthM: 138, sold: true, driverless: true },
  LFLRV: { mode: 'lrt', name: '2-car trains', label: '2-car LRT train', capacity: 260, price: 10e6, hourly: 700, lengthM: 60, longer: 'LFLRV3', extra: 5e6 },
  LFLRV3: { mode: 'lrt', name: '3-car trains', label: '3-car LRT train', capacity: 390, price: 15e6, hourly: 875, lengthM: 90, sold: true },
  LRV48: { mode: 'lrt', name: '48 m trains', label: '48 m LRT vehicle', capacity: 174, price: 10e6, hourly: 700, lengthM: 48, longer: 'LRV96', extra: 10e6 },
  LRV96: { mode: 'lrt', name: 'Coupled pairs', label: '96 m LRT train', capacity: 348, price: 20e6, hourly: 1050, lengthM: 96 },
  LMT: { mode: 'lrt', name: 'Driverless light metro trains', label: 'light metro train', capacity: 672, price: 20e6, hourly: 800, lengthM: 85, sold: true, driverless: true, high: true },
  // GO lines' and UP Express's trains (fits). The first of each are Metrolinx's own, which cost nothing; quick: × the time between stations.
  GO_T8: { mode: 'regional', fits: 'GO', name: '8-car trains', label: '8-car bilevel train', capacity: 1296, price: 0, hourly: 3000, lengthM: 226 },
  GO_T10: { mode: 'regional', fits: 'GO', name: '10-car trains', label: '10-car bilevel train', capacity: 1620, price: 0, hourly: 3000, lengthM: 278 },
  GO_T12: { mode: 'regional', fits: 'GO', name: '12-car trains', label: '12-car bilevel train', capacity: 1944, price: 55e6, hourly: 3000, lengthM: 330, sold: true },
  GO_BE: { mode: 'regional', fits: 'GO', name: 'Battery-electric trains', label: '12-car battery-electric train', capacity: 1700, price: 85e6, hourly: 2200, lengthM: 300, sold: true, quick: 0.9 },
  UP_TRAIN: { mode: 'regional', fits: 'UP', name: '3-car trains', label: '3-car airport train', capacity: 173, price: 0, hourly: 1500, lengthM: 78 },
  UP6: { mode: 'regional', fits: 'UP', name: '6-car trains', label: '6-car airport train', capacity: 346, price: 36e6, hourly: 2000, lengthM: 156, sold: true },
  UP_BE: { mode: 'regional', fits: 'UP', name: 'Battery-electric trains', label: '6-car battery-electric train', capacity: 600, price: 60e6, hourly: 1600, lengthM: 156, sold: true, quick: 0.9 },
};
export const UP_PLATFORM = 18e6; // a UP Express station's platforms made long enough for 6 cars, with the first such trains
export const DEFAULT_MODEL = { subway: 'TR6', lrt: 'LFLRV' }; // a new line's, and a converted one's
const DRIVERLESS_TIME = 0.95; // × the time between stations
const PLATFORM = { TR4: 100, LRV48: 50 }; // metres, by the train a city line came with; every other takes the longest
const vehicleOf = (code) => ({ code, label: MODELS[code].label, capacity: MODELS[code].capacity, lengthM: MODELS[code].lengthM });
// A line's run with the trains it has.
export function withModel(run, code) {
  const m = MODELS[code];
  const quick = m.driverless ? DRIVERLESS_TIME : m.quick;
  return { ...run, vehicle: vehicleOf(code), ...(quick ? { legMin: run.legMin.map((x) => x * quick) } : {}), ...(m.high ? { street: null } : {}) };
}
// The stations of a city line whose platforms are too short for a train of lengthM: not lengthened, and not rebuilt since at another
// grade (new and rebuilt stations are made long enough).
export function shortPlatforms(line, arr, st, lengthM = Infinity) {
  if (lengthM <= (PLATFORM[line.vehicle?.code] ?? Infinity) || (st?.mode && st.mode !== line.mode)) return [];
  const at = (track, m) => new Set(track.flatMap((s) => s.grades).filter(([a, b]) => m + 5 > a && m - 5 < b).map((g) => g[2]));
  const now = asBuiltTrack(arr, st);
  return line.services[0].stops.filter(([id, m]) => {
    if (st?.closed.includes(id) || st?.platforms.includes(id)) return false;
    const was = at(arr, m);
    return [...at(now, m)].some((g) => was.has(g));
  }).map(([id]) => id);
}

export const SURFACE_LIMIT = 20; // vehicles an hour a surface line can run on its street (every 3 min)
// Trains an hour double track allows; four tracks the whole way allow twice as many.
export const TRACK_LIMIT = { subway: 30, lrtStreet: 20, lrt: 30, driverless: 40, regional: 12 }; // GO: shared with freight and other GO lines
export const RAIL_HEADWAYS = [0, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30];
// A new line's first timetable (night, morning rush, midday, evening rush, evening).
export const NEW_LINE_HEADWAYS = {
  subway: { weekday: [10, 4, 5, 4, 6], saturday: [10, 6, 6, 6, 6], sunday: [10, 6, 6, 6, 8] },
  lrt: { weekday: [12, 5, 8, 5, 10], saturday: [12, 8, 8, 8, 10], sunday: [12, 10, 8, 8, 10] },
};

const LAT0 = 43.7;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KY = 110540; // as the pipeline measured the line paths and stops

export const cumOf = (path) => {
  const cum = [0];
  for (let i = 1; i < path.length; i++) {
    cum.push(cum[i - 1] + Math.hypot((path[i][0] - path[i - 1][0]) * KX, (path[i][1] - path[i - 1][1]) * KY));
  }
  return cum;
};
export const atM = (path, cum, m) => {
  let i = 0;
  while (i < path.length - 2 && cum[i + 1] < m) i++;
  const f = Math.max(0, Math.min(1, (m - cum[i]) / (cum[i + 1] - cum[i] || 1)));
  return [+(path[i][0] + (path[i + 1][0] - path[i][0]) * f).toFixed(6), +(path[i][1] + (path[i + 1][1] - path[i][1]) * f).toFixed(6)];
};
export const sliceM = (path, cum, m0, m1) => {
  const out = [atM(path, cum, m0)];
  for (let i = 0; i < path.length; i++) if (cum[i] > m0 + 1 && cum[i] < m1 - 1) out.push(path[i]);
  out.push(atM(path, cum, m1));
  return out;
};

// Seconds a kilometre takes at a grade (top speed, signals on the street).
export const spk = (mode, g) => 3600 / RAIL_MODES[mode].kmh[g] + RAIL_MODES[mode].signalSecPerKm[g];

// ---------------------------------------------------------------- track as built

// Grades [[m0, m1, grade]] with ranges laid over them (later ones win), merged.
function overlay(grades, ranges) {
  if (!ranges.length || !grades.length) return grades;
  const lo = grades[0][0];
  const hi = grades.at(-1)[1];
  const xs = new Set(grades.flatMap(([a, b]) => [a, b]));
  for (const [a, b] of ranges) { if (a > lo && a < hi) xs.add(a); if (b > lo && b < hi) xs.add(b); }
  const pts = [...xs].sort((x, y) => x - y);
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const mid = (a + b) / 2;
    let g = grades.find(([x, y]) => mid >= x && mid <= y)?.[2];
    for (const [x, y, h] of ranges) if (mid >= x && mid <= y) g = h;
    if (out.length && out.at(-1)[2] === g) out.at(-1)[1] = b;
    else out.push([a, b, g]);
  }
  return out;
}

const merge = (grades) => grades.reduce((out, [a, b, g]) => {
  if (out.length && out.at(-1)[2] === g) out.at(-1)[1] = b;
  else out.push([a, b, g]);
  return out;
}, []);

// A city line's stretches (track.json) with its finished changes: grades laid over, four tracks, stations added
// (a stretch split) and closed (two merged).
export function asBuiltTrack(arr, st) {
  if (!st || !arr) return arr;
  const quad = (s) => st.quad.reduce((t, [a, b]) => t + Math.max(0, Math.min(b, s.m1) - Math.max(a, s.m0)), 0) >= (s.m1 - s.m0) / 2;
  let out = arr.map((s) => ({ ...s, grades: overlay(s.grades, st.regrades), tracks: quad(s) ? 4 : s.tracks }));
  const cut = (s, lo, hi) => s.grades.filter(([x, y]) => y > lo && x < hi).map(([x, y, g]) => [Math.max(x, lo), Math.min(y, hi), g]);
  for (const a of st.added) {
    const i = out.findIndex((s) => s.m0 < a.m && a.m < s.m1);
    if (i < 0) continue;
    const s = out[i];
    out.splice(i, 1, { ...s, to: a.id, m1: a.m, grades: cut(s, s.m0, a.m) }, { ...s, from: a.id, m0: a.m, grades: cut(s, a.m, s.m1) });
  }
  for (const id of st.closed) {
    const i = out.findIndex((s) => s.to === id);
    if (i < 0 || i === out.length - 1) continue;
    const [a, b] = [out[i], out[i + 1]];
    out.splice(i, 2, { ...a, to: b.to, m1: b.m1, grades: merge([...a.grades, ...b.grades]), tracks: Math.min(a.tracks, b.tracks) });
  }
  out = out.map((s, k) => ({ ...s, k }));
  return out;
}

// The stations finished changes added to a line that are open (a later change can close one).
export const openAdded = (st) => (st?.added ?? []).filter((a) => !st.closed.includes(a.id));

// Trains an hour the track allows: the tightest stretch.
export function trackLimit(mode, stretches, driverless = false) {
  let cap = Infinity;
  for (const s of stretches) {
    const street = mode === 'lrt' && s.grades.some(([, , g]) => g === 'surface');
    const c = (driverless ? TRACK_LIMIT.driverless : mode === 'subway' || mode === 'regional' ? TRACK_LIMIT[mode] : street ? TRACK_LIMIT.lrtStreet : TRACK_LIMIT.lrt) * (s.tracks >= 4 ? 2 : 1);
    cap = Math.min(cap, c);
  }
  return Number.isFinite(cap) ? cap : TRACK_LIMIT[mode] ?? 30;
}

// ---------------------------------------------------------------- lines

const weighted = (grades, a, b, mode) => grades.reduce((t, [x, y, g]) => t + Math.max(0, Math.min(y, b) - Math.max(x, a)) * spk(mode, g), 0);

// A city line as it runs now: {mode, vehicle, path, stops [[id, m]], legMin, stopDefs, offset (metres an extension
// added before its old start), built (its stretches as built)}. st: its finished changes; exts: opened
// extensions ({atStart, path from the terminal outward, lengthM (the plan's measure of it), stations [{id, name,
// lon, lat, m, t}] from the terminal (m 0, t 0)}), at most one at each end.
export function cityLine(line, arr, st, exts = []) {
  const sv = line.services[0];
  const mode = st?.mode ?? line.mode;
  const built = asBuiltTrack(arr, st) ?? [];
  const og = (arr ?? []).flatMap((s) => s.grades);
  const ng = built.flatMap((s) => s.grades);
  const cruise = MODE[line.mode].cruiseKmh;
  let stops = sv.stops.filter(([id]) => !st?.closed.includes(id)).map(([id, m]) => [id, m]);
  const stopDefs = [];
  for (const a of openAdded(st)) {
    stops.push([a.id, Math.round(a.m)]);
    stopDefs.push({ id: a.id, name: a.name, lon: a.lon, lat: a.lat });
  }
  stops.sort((x, y) => x[1] - y[1]);
  const legMin = [];
  for (let k = 1; k < stops.length; k++) {
    const [a, b] = [stops[k - 1][1], stops[k][1]];
    const base = ((b - a) / 1000 / cruise) * 60;
    const den = weighted(og, a, b, line.mode);
    legMin.push(den > 0 ? (base * weighted(ng, a, b, mode)) / den : base);
  }
  // An LRT's legs at street level (all their track 'surface'): the worker runs them on the street and its
  // signals (sim/transit.js addLine). Extensions keep their planned times.
  const surface = ([, b], k) => {
    const a = stops[k][1];
    const over = ng.filter(([g0, g1]) => g1 > a && g0 < b);
    return over.length > 0 && over.every((g) => g[2] === 'surface');
  };
  const street = mode === 'lrt' ? stops.slice(1).map(surface) : null;
  const vehicle = mode === line.mode ? line.vehicle : vehicleOf(DEFAULT_MODEL[mode]);
  return withExts({ mode, vehicle, path: sv.path, stops, legMin, street, stopDefs, offset: 0, built }, exts);
}

// A line's run with its opened extensions added at their ends (cityLine's exts; a new line of yours too, user's ask
// 2026-12-17): its path, stops, legs and stop definitions lengthened, offset by what was added before its start.
export function withExts(run, exts) {
  let { path, stops, offset } = run;
  const legMin = [...run.legMin];
  const street = run.street ? [...run.street] : null;
  const stopDefs = [...run.stopDefs];
  for (const ext of [...exts].sort((a, b) => a.atStart - b.atStart)) { // the far end first, then the start; at each, in
    // the order given (an extension of an extension after it)
    const extPath = ext.path;
    const len = cumOf(extPath).at(-1);
    const scale = ext.lengthM ? len / ext.lengthM : 1; // the plan's metres onto this measure
    const sts = ext.stations;
    const legs = sts.slice(1).map((s, k) => (s.t - sts[k].t) / 60);
    const own = sts.slice(1).map((s) => ({ id: s.id, m: s.m * scale }));
    for (const s of sts.slice(1)) stopDefs.push({ id: s.id, name: s.name, lon: s.lon, lat: s.lat });
    // The line's track is cut at the station the extension leaves from (track may run on past it, a tail the
    // extension takes the place of: player's report, 2026-12-17, trains on Lawrence East stopping short of its
    // stations once its extension west of Victoria Park joined).
    const cum = cumOf(path);
    if (ext.atStart) {
      const m0 = stops[0][1];
      offset += len - m0;
      path = [...[...extPath].reverse(), ...sliceM(path, cum, m0, cum.at(-1)).slice(1)];
      stops = [...own.reverse().map((s) => [s.id, Math.round(len - s.m)]), ...stops.map(([id, m]) => [id, Math.round(m - m0 + len)])];
      legMin.unshift(...legs.reverse());
      street?.unshift(...legs.map(() => false));
    } else {
      const baseLen = stops.at(-1)[1];
      path = [...sliceM(path, cum, 0, baseLen), ...extPath.slice(1)];
      stops = [...stops, ...own.map((s) => [s.id, Math.round(baseLen + s.m)])];
      legMin.push(...legs);
      street?.push(...legs.map(() => false));
    }
  }
  return { ...run, path, stops, legMin, street, stopDefs, offset };
}

// A plan's track (ll, with m: metres along it) up to `to` metres, ending exactly there: an open phase ends at a
// station, often between two of the track's points (player's report, 2026-12-17: trains stopped short of Lawrence
// East). Returns {path, m: the plan's metres at its end}.
export function pathTo(ll, m, to) {
  const n = m.findIndex((x) => x > to + 0.5);
  if (n < 0) return { path: ll, m: m[m.length - 1] };
  const path = ll.slice(0, n);
  if (n > 0 && to - m[n - 1] > 0.5) {
    const f = (to - m[n - 1]) / (m[n] - m[n - 1]);
    path.push([ll[n - 1][0] + (ll[n][0] - ll[n - 1][0]) * f, ll[n - 1][1] + (ll[n][1] - ll[n - 1][1]) * f]);
    return { path, m: to };
  }
  return { path, m: m[n - 1] };
}

// A new line of yours with its finished Change plans (player's ask, 2026-12-17: infill stations on it): stations
// added and closed (st, as RailService.lines keeps them), each leg's minutes from the planned times along the line.
export function withInfill(run, st) {
  if (!st || (!st.added.length && !st.closed.length)) return run;
  const M = run.stops.map(([, m]) => m);
  const T = [0];
  run.legMin.forEach((x, k) => T.push(T[k] + x));
  const tAt = (m) => {
    let k = 0;
    while (k < M.length - 2 && M[k + 1] < m) k++;
    return T[k] + (T[k + 1] - T[k]) * Math.max(0, Math.min(1, (m - M[k]) / (M[k + 1] - M[k] || 1)));
  };
  const added = openAdded(st).filter((a) => a.m > M[0] && a.m < M.at(-1)); // within the part open
  const stops = [...run.stops.filter(([id]) => !st.closed.includes(id)), ...added.map((a) => [a.id, Math.round(a.m)])]
    .sort((a, b) => a[1] - b[1]);
  return { ...run, stops, legMin: stops.slice(1).map(([, m], k) => tAt(m) - tAt(stops[k][1])),
    stopDefs: [...run.stopDefs.filter((d) => !st.closed.includes(d.id)), ...added.map(({ id, name, lon, lat }) => ({ id, name, lon, lat }))] };
}

// A new line as far as it has opened: stations up to `to` metres along its plan.
export function newLine(plan, ev, to) {
  const sts = ev.stations.filter((s) => s.m <= to + 0.5);
  const cut = pathTo(ev.ll, ev.m, to);
  const path = cut.path;
  const len = cumOf(path).at(-1) || 1;
  const scale = len / (cut.m || 1);
  return {
    mode: plan.mode, vehicle: plan.mode === 'streetcar' ? { code: 'streetcar', label: TRAINS.streetcar.label, capacity: TRAINS.streetcar.capacity } : vehicleOf(DEFAULT_MODEL[plan.mode]),
    path, stops: sts.map((s, k) => [`${plan.id}:${k}`, Math.round(s.m * scale)]),
    legMin: sts.slice(1).map((s, k) => (s.t - sts[k].t) / 60),
    stopDefs: sts.map((s, k) => ({ id: `${plan.id}:${k}`, name: s.name, lon: s.lon, lat: s.lat })), offset: 0,
  };
}

// Trips an hour by kind of day: the timetable's headways (or the line's own hourly service), no more than the
// track allows, times the share of trains it has (scale: {kind: [per period]}).
export function tphOf(native, headways, cap, scale = null) {
  const out = {};
  for (const kind of KINDS) {
    out[kind] = new Array(24).fill(0).map((_, hour) => {
      const p = SERVICE_PERIODS.findIndex((P) => hour >= P.from && hour < P.to);
      const h = headways?.[kind]?.[p];
      const t = headways ? (h ? 60 / h : 0) : native?.[kind]?.[hour] ?? 0;
      return Math.min(t, cap) * (scale?.[kind]?.[p] ?? 1);
    });
  }
  return out;
}

// A GO line's trips an hour (feedback after M6): Metrolinx's own, or yours where your timetable runs more often
// (headways: the fewest minutes between trains you pay for, per period; 0: Metrolinx's only), up to `cap`; times
// the share of trains it has, on trains of yours (scale, as tphOf's).
export function goTph(native, headways, cap, scale = null) {
  const own = tphOf(null, headways, cap);
  const out = {};
  for (const kind of KINDS) {
    out[kind] = own[kind].map((t, h) => Math.max(native?.[kind]?.[h] ?? 0, t)
      * (scale?.[kind]?.[SERVICE_PERIODS.findIndex((P) => h >= P.from && h < P.to)] ?? 1));
  }
  return out;
}

// Headways per period for a line's own hourly service (the timetable a city line starts with in the editor):
// the period's busiest hour, rounded to the next headway offered (never more trains than it has).
export function headwaysOf(native) {
  const out = {};
  for (const kind of KINDS) {
    out[kind] = SERVICE_PERIODS.map((P) => {
      let t = 0;
      for (let hour = P.from; hour < P.to; hour++) t = Math.max(t, native?.[kind]?.[hour] ?? 0);
      if (!t) return 0;
      const h = 60 / t;
      return RAIL_HEADWAYS.find((x) => x && x >= h - 0.01) ?? 30;
    });
  }
  return out;
}

// Trains a line needs by kind of day and period, and at most: a round trip on the timetable with a rest at
// each end, at the period's busiest hour.
export function trainsNeeded(def, tph) {
  const run = def.legMin.reduce((a, b) => a + b, 0) + MODE[def.mode].dwellMin * Math.max(0, def.stops.length - 2);
  const cycle = 2 * (run * PADDING.normal + LAYOVER_MIN);
  const by = {};
  let max = 0;
  for (const kind of KINDS) {
    by[kind] = SERVICE_PERIODS.map((P) => {
      let t = 0;
      for (let hour = P.from; hour < P.to; hour++) t = Math.max(t, tph[kind][hour]);
      const n = t ? Math.ceil((cycle * t) / 60 - 1e-9) : 0;
      max = Math.max(max, n);
      return n;
    });
  }
  return { by, max, runMin: run };
}

// Two of those together: a line's locals and expresses, on one fleet.
export function addNeed(a, b) {
  const by = Object.fromEntries(KINDS.map((k) => [k, a.by[k].map((n, p) => n + b.by[k][p])]));
  return { by, max: Math.max(...KINDS.flatMap((k) => by[k])), runMin: a.runMin };
}

// ---------------------------------------------------------------- express trains
// They skip stations inside a stretch of four tracks, stop like locals everywhere else, and share the line's trains and
// its trains an hour. They run the whole line, or turn back at stations with four tracks (ends: their two stations).

// Metre ranges in order, those that meet joined.
export function joinRanges(ranges) {
  const out = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (out.length && a - out.at(-1)[1] < 5) out.at(-1)[1] = Math.max(b, out.at(-1)[1]);
    else out.push([a, b]);
  }
  return out;
}
// The stations a first express skips: of those it can (ids), the ones with fewer riders than the line's average
// (riders: Map station -> riders a day).
export function quietStops(run, quad, riders) {
  const n = (id) => riders.get(id) ?? 0;
  const mean = run.stops.reduce((t, [id]) => t + n(id), 0) / run.stops.length;
  return run.stops.filter(([id, m]) => canSkip(quad, m) && n(id) < mean).map(([id]) => id);
}
export const canSkip = (quad, m) => quad.some(([a, b]) => m > a + 5 && m < b - 5);
// The stops of a run where expresses can turn back: its ends, and those with four tracks.
export const turnStops = (run, quad) => run.stops.filter(([, m], k) => k === 0 || k === run.stops.length - 1 || quad.some(([a, b]) => m > a - 5 && m < b + 5));
// The metres they run between, for ends (two station ids; the line's own end for one they can't turn back at).
export function expressSpan(run, quad, ends) {
  const can = turnStops(run, quad);
  const [a, b] = [0, 1].map((i) => (can.find(([id]) => id === ends?.[i]) ?? can.at(-i))[1]);
  return a < b ? [a, b] : [can[0][1], can.at(-1)[1]];
}
// Whether that keeps them on two tracks of their own, clear of the locals. (Four the whole way: the locals use all.)
export const ownTracks = (quad, span, whole) => !whole && quad.some(([a, b]) => span[0] > a - 5 && span[1] < b + 5);

// A run ({mode, stops, legMin, street}) without the stations skipped (ids; those it can't skip, and its ends, stay), each
// saving its dwell and the braking and speeding up, and only between the metres of span; null where that leaves every
// stop, or none to run between.
export function expressRun(run, quad, skip, span = [-Infinity, Infinity]) {
  const M = MODE[run.mode];
  const on = run.stops.map((_, k) => k).filter((k) => run.stops[k][1] > span[0] - 1 && run.stops[k][1] < span[1] + 1);
  const keep = on.filter((k) => k === on[0] || k === on.at(-1) || !skip.includes(run.stops[k][0]) || !canSkip(quad, run.stops[k][1]));
  if (keep.length < 2 || keep.length === run.stops.length) return null;
  const legMin = keep.slice(1).map((k, i) => {
    const all = run.legMin.slice(keep[i], k).reduce((t, x) => t + x, 0);
    const top = ((run.stops[k][1] - run.stops[keep[i]][1]) / 1000 / M.topKmh) * 60 + M.rampMin; // (no faster than its top speed)
    return Math.min(all, Math.max(top, all - M.rampMin * (k - keep[i] - 1)));
  });
  return { ...run, stops: keep.map((k) => run.stops[k]), legMin,
    street: run.street ? keep.slice(1).map((k, i) => run.street.slice(keep[i], k).every(Boolean)) : null };
}

// Their trips an hour: their timetable's, in the room the locals (tph, before any shortage) leave on the track (own: they
// have two to themselves).
export function expressTph(local, headways, cap, scale = null, own = false) {
  const tph = tphOf(null, headways, Infinity);
  return Object.fromEntries(KINDS.map((kind) => [kind, tph[kind].map((t, h) => Math.min(t, own ? cap : Math.max(0, cap - local[kind][h]))
    * (scale?.[kind]?.[SERVICE_PERIODS.findIndex((P) => h >= P.from && h < P.to)] ?? 1))]));
}

// The share of its timetable a line can run with the trains it owns, by kind of day and period.
export function trainScale(need, owned) {
  const out = {};
  let short = false;
  for (const kind of KINDS) {
    out[kind] = need.by[kind].map((n) => {
      if (!n || owned >= n) return 1;
      short = true;
      return owned / n;
    });
  }
  return short ? out : null;
}

// The line definition the worker runs (transit.js setPlayerLines), whole or in the pieces left open around
// closed metre ranges (`key` tells pieces apart; they share the id so the line's numbers stay together). express: {skip,
// quad, span, tph}: its express trains, on each piece where there is a station to skip (their `express`: the locals' key).
export function railDefs(id, name, colour, run, tph, closed = [], express = null) {
  const base = { id, name, mode: run.mode, colour, vehicle: run.vehicle, tripsPerHour: tph, stops: run.stopDefs };
  const both = (def, m0) => {
    const [sv] = def.services;
    const quad = express?.quad.map(([a, b]) => [a - m0, b - m0]);
    const x = express && expressRun({ mode: run.mode, stops: sv.stops, legMin: sv.legMin, street: sv.street }, quad, express.skip, express.span?.map((m) => m - m0));
    return x ? [def, { ...def, key: `${def.key}~x`, express: def.key, tripsPerHour: express.tph, services: [{ ...sv, stops: x.stops, legMin: x.legMin, street: x.street, quad }] }] : [def];
  };
  if (!closed.length) return both({ ...base, key: id, services: [{ path: run.path, stops: run.stops, loop: false, legMin: run.legMin, street: run.street ?? null }] }, 0);
  const cum = cumOf(run.path);
  const len = cum.at(-1);
  const ranges = [...closed].sort((a, b) => a[0] - b[0]);
  const open = [];
  let from = 0;
  for (const [a, b] of ranges) {
    if (a > from) open.push([from, a]);
    from = Math.max(from, b);
  }
  if (from < len) open.push([from, len]);
  const out = [];
  let n = 0;
  for (const [a, b] of open) {
    const idx = run.stops.map(([, m], k) => (m >= a - 30 && m <= b + 30 ? k : -1)).filter((k) => k >= 0);
    if (idx.length < 2) continue;
    const i0 = idx[0];
    const i1 = idx.at(-1);
    const m0 = run.stops[i0][1];
    const m1 = run.stops[i1][1];
    out.push(...both({ ...base, key: `${id}~${n++}`, services: [{ path: sliceM(run.path, cum, m0, m1), loop: false,
      stops: run.stops.slice(i0, i1 + 1).map(([s, m]) => [s, Math.max(0, m - m0)]), legMin: run.legMin.slice(i0, i1),
      street: run.street?.slice(i0, i1) ?? null }] }, m0));
  }
  return out;
}

// ---------------------------------------------------------------- the player's choices, saved

export class RailService {
  constructor() {
    this.lines = {}; // city line id → its finished changes {regrades, quad, added, closed, mode, platforms}
    this.timetables = {}; // line id (or a new line's plan id) → headways {kind: [per period]}
    this.bought = {}; // `${id}:${mode}` → trains bought for that line, beyond what a city line had (surface vehicles: pooled)
    this.orders = []; // [{line, mode, n, days, code}] trains on order, days to delivery (code: subway and LRT trains' model)
    this.model = {}; // line id → the model it runs, once it isn't the one it came with
    this.switching = {}; // line id → {code, n, days, up}: the trains it changes to (up: its own, with more cars)
    this.stored = {}; // model → trains in storage
    this.high = {}; // station id → true: it has light metro platforms
    this.joined = {}; // station id → the station it was joined to as one interchange (main.js join)
    this.names = {}; // city station id → the name you gave it
    this.express = {}; // line id → its express trains: {skip: [station ids], headways: {kind: [per period]}, ends: [the two station ids they turn back at] or null (the line's)}
    try {
      const s = JSON.parse(store.getItem(KEY) || 'null');
      if (s) Object.assign(this, { lines: s.lines ?? {}, timetables: s.timetables ?? {}, bought: s.bought ?? {}, orders: s.orders ?? [], joined: s.joined ?? {}, model: s.model ?? {},
        switching: s.switching ?? {}, stored: s.stored ?? {}, high: s.high ?? {}, names: s.names ?? {}, express: s.express ?? {} });
    } catch (e) {
      console.warn('Could not read the saved rail service', e);
    }
  }

  save() {
    store.setItem(KEY, JSON.stringify({ version: 1, lines: this.lines, timetables: this.timetables, bought: this.bought, orders: this.orders, joined: this.joined, model: this.model,
      switching: this.switching, stored: this.stored, high: this.high, names: this.names, express: this.express }));
  }

  st(id) {
    return (this.lines[id] ??= { regrades: [], quad: [], added: [], closed: [], mode: null, platforms: [] });
  }

  // A finished change takes effect. ev: its evaluation; stretches: the line's (as built when it was planned).
  // Given st (a copy), it takes effect there instead and nothing is saved: how the line would run once done.
  apply(plan, ev, stretches, st = null) {
    const keep = !st;
    st ??= this.st(plan.line);
    const units = stretches.units;
    plan.parts.forEach((c, j) => {
      const pe = ev.parts[j]; // (each part's own evaluation)
      if (!pe || pe.nothing) return;
      if (c.type === 'regrade') for (const w of pe.work) st.regrades.push([units[w.u].m0, units[w.u].m1, c.grade]);
      if (c.type === 'tracks') for (const w of pe.work) st.quad.push([units[w.u].m0, units[w.u].m1]);
      if (c.type === 'stations') {
        c.add.forEach((s, i) => st.added.push({ id: `${plan.id}s${i}`, name: s.name, lon: s.lon, lat: s.lat, m: s.m }));
        st.closed.push(...c.close);
        if (c.open?.length) st.closed = st.closed.filter((id) => !c.open.includes(id));
        if (c.lengthen) st.platforms.push(...pe.stationsIn);
      }
      if (c.type === 'convert') {
        st.mode = 'subway';
        for (const x of units) if (x.grade === 'surface') st.regrades.push([x.m0, x.m1, c.grade]);
      }
    });
    if (keep) this.save();
  }

  owned(id, mode) { return this.bought[`${id}:${mode}`] ?? 0; }

  onOrder(id, mode) { return this.orders.filter((o) => o.line === id && o.mode === mode).reduce((t, o) => t + o.n, 0); }

  // Streetcars (and the surface lines' buses) are one pool: every one bought or on order, whichever line ordered it.
  pooled(mode) { return Object.entries(this.bought).reduce((t, [k, n]) => t + (k.endsWith(`:${mode}`) ? n : 0), 0); }

  pooledOnOrder(mode) { return this.orders.filter((o) => o.mode === mode).reduce((t, o) => t + o.n, 0); }

  // The model a line runs. vehicle: the one it came with; mode: as it runs now.
  codeOf(id, vehicle, mode) {
    const m = this.model[id];
    return m && MODELS[m].mode === mode ? m : MODELS[vehicle?.code]?.mode === mode ? vehicle.code : DEFAULT_MODEL[mode];
  }

  // Whether a line's trains (or those on their way) keep it off the street.
  offStreet(id) { return !!MODELS[this.switching[id]?.code ?? this.model[id]]?.high; }

  // What n trains of a model take: from storage first, then stored ones with fewer cars, then new.
  quote(code, n) {
    const stored = Math.min(n, this.stored[code] ?? 0);
    const small = Object.keys(MODELS).find((k) => MODELS[k].longer === code);
    const grown = small ? Math.min(n - stored, this.stored[small] ?? 0) : 0;
    const buy = n - stored - grown;
    return { code, n, stored, small, grown, buy, cost: grown * (MODELS[small]?.extra ?? 0) + buy * MODELS[code].price, days: grown + buy ? TRAINS.leadDays : TRAINS.moveDays };
  }

  store(code, n) {
    this.stored[code] = (this.stored[code] ?? 0) + n;
    if (this.stored[code] <= 0) delete this.stored[code];
  }

  // The trains of a quote, taken out of storage.
  take(q) {
    if (q.stored) this.store(q.code, -q.stored);
    if (q.grown) this.store(q.small, -q.grown);
  }

  // Trains for a line: n of a model (subway and LRT), or n surface vehicles.
  order(id, mode, n, code = null) {
    if (!code) this.orders.push({ line: id, mode, n, days: TRAINS.leadDays });
    else {
      const q = this.quote(code, n);
      this.take(q);
      if (q.stored) this.orders.push({ line: id, mode, n: q.stored, days: TRAINS.moveDays, code });
      if (n > q.stored) this.orders.push({ line: id, mode, n: n - q.stored, days: TRAINS.leadDays, code });
    }
    this.save();
  }

  // A streetcar line (surface): n more of that kind for its fleet.
  switchSurface(id, code, n) {
    this.switching[id] = { code, n, surface: true, days: n ? TRAINS.leadDays : TRAINS.moveDays };
    this.save();
  }

  // A line changes model, all its trains on one day: n of the new one, or its own with more cars.
  switchTo(id, code, n, up = false) {
    if (up) for (const o of this.orders) if (o.line === id && MODELS[o.code ?? '']?.longer === code) o.code = code;
    const q = this.quote(code, n);
    if (!up) this.take(q);
    this.switching[id] = { code, n, up, days: up ? TRAINS.leadDays : q.days };
    this.save();
  }

  // A line that changed kind (LRT to subway): its trains go into storage, and it starts on the new kind's own.
  retire(id, code, n) {
    if (n > 0) this.store(code, n);
    delete this.model[id];
    this.save();
  }

  // A day passes: trains due arrive. info(id): a line's {mode, code, owned} now, or null. Returns the deliveries (a line that
  // changed model: {line, code, kept: old trains stored}).
  day(info) {
    const came = [];
    for (const [id, s] of Object.entries(this.switching)) {
      if (--s.days > 0) continue;
      delete this.switching[id];
      if (s.surface) {
        if (s.n) this.bought[`${id}:${s.code}`] = this.owned(id, s.code) + s.n;
        this.model[id] = s.code;
        came.push({ line: id, code: s.code, kept: 0 });
        continue;
      }
      const i = info(id);
      const mode = MODELS[s.code].mode;
      if (i?.mode !== mode) { // it changed kind meanwhile
        if (!s.up) this.store(s.code, s.n);
        continue;
      }
      if (!s.up) {
        if (i.owned > 0) this.store(i.code, i.owned);
        this.bought[`${id}:${mode}`] = this.owned(id, mode) + s.n - i.owned; // (below 0 when it had more than it needs now)
      }
      this.model[id] = s.code;
      came.push({ line: id, code: s.code, kept: s.up ? 0 : i.owned });
    }
    for (const o of this.orders) {
      o.days--;
      if (o.days > 0) continue;
      const i = o.code ? info(o.line) : null;
      // (an LRT line being converted keeps its subway trains; once converted, late LRT trains go into storage)
      const now = i && (i.mode === o.mode || o.mode === 'lrt') ? i.code : null;
      const sw = this.switching[o.line];
      if (now && now !== o.code && sw?.code === o.code && !sw.up) sw.n += o.n; // with the rest of its new trains
      else if (now && now !== o.code && !sw?.up) { this.store(o.code, o.n); o.stored = true; }
      else this.bought[`${o.line}:${o.mode}`] = (this.bought[`${o.line}:${o.mode}`] ?? 0) + o.n;
      came.push(o);
    }
    this.orders = this.orders.filter((o) => o.days > 0);
    this.save();
    return came;
  }
}
