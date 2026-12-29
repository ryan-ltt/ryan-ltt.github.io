// Changes to a line in service (SPEC §12.3 stage 1c): select stretches of a subway or LRT line and plan one
// change to them, costed and timed like new track, with the closures it would cause. A GO line (feedback after
// M6) takes infill stations and two more tracks, inside the city (main.js gives it surface stretches, to the city limits); Metrolinx
// then stops every train there.
//
// A change plan: {id, kind: 'change', line, parts, replacement}. Its parts (player's ask, 2026-12-19: re-grade a
// stretch and close stations in one project) are at most one of each kind, each with its own selection
// (sel: part indices u):
//   {type: 'regrade', sel, grade}                 bury, elevate or bring down the selected stretches
//   {type: 'tracks', sel}                         double → four tracks (more trains an hour, and room for expresses to pass)
//   {type: 'stations', sel, add: [{m, lon, lat, name}], close: [station id], open: [station id]}
//                                                 infill, close, reopen (stations a change closed)
//   {type: 'platforms', kind, at: [station id]}   new platforms at these stations, on the line or its extensions, for
//                                                 light metro trains (kind 'high') or longer ones ('longer')
//   {type: 'convert', sel, grade}                 LRT → subway, the whole line; its street-running track goes to
//                                                 `grade` (tunnel or elevated)
// The parts are worked on together: the plan costs their sum and takes as long as the longest.
// `replacement` is a bus route (as the route tool saves it, not in the network) to run while stretches are closed.
//
// Closures: re-grading and converting close the track while the work is done. Adding tracks beside a line,
// infill stations and platforms are built with trains running (overnight and weekend possessions, as in real
// life), and closing a station leaves the line running.

import { GRADE_LABEL, GRADES, RAIL_MODES } from './railplan.js';

const SETUP_DAYS = 8;
const QUAD = { track: 0.7, station: 0.5, days: 0.8 }; // two more tracks beside the line: a share of new track
const FIT_OUT = { track: 0.3, station: 0.4 }; // LRT tunnel or viaduct made fit for subway trains
const PLATFORMS = 0.3; // new platforms: a share of a new station
export const PLATFORM_LABEL = { high: 'Light metro platforms', longer: 'Longer platforms' };
const CLOSE_DAYS = 3; // closing or reopening stations and nothing else: notice to riders, then the doors shut (or open)
const DENSE = { from: 1000, span: 2500 };
export const CHANGE_LABEL = { regrade: 'Re-grade', tracks: 'Add tracks', stations: 'Stations', platforms: 'Platforms', convert: 'Convert' };
// A GO or UP Express infill station: about $100M with the density factor (×1–2), open in 14 days, 1 km from the next station.
// Two more tracks on its corridor: $100M a km (perKm × QUAD.track), inside the city.
const GO_CHANGE = { perKm: { surface: 100e6 / 0.7 }, daysPerKm: { surface: 2 }, perStation: { surface: 60e6 }, daysPerStation: { surface: 3 }, spacing: 2000 };

const LAT0 = 43.7;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KY = 110540; // as the pipeline measured the line paths

// A line's stretches with their geometry: [{k, from, to, m0, m1, grades, tracks, coords, parts}] in path order.
// Each stretch's parts are its single-grade pieces, split where the grade changes: these are what the Change tool
// selects ({u, k, j, m0, m1, grade, coords, first, last}; `stretches.units` lists them all, u in order).
export function stretchesOf(line, track) {
  const st = track.lines[line.id];
  if (!st) return Object.assign([], { units: [] });
  const path = line.services[0].path;
  const cum = [0];
  for (let i = 1; i < path.length; i++) {
    cum.push(cum[i - 1] + Math.hypot((path[i][0] - path[i - 1][0]) * KX, (path[i][1] - path[i - 1][1]) * KY));
  }
  const at = (m) => {
    let i = 0;
    while (i < path.length - 2 && cum[i + 1] < m) i++;
    const f = Math.max(0, Math.min(1, (m - cum[i]) / (cum[i + 1] - cum[i] || 1)));
    return [+(path[i][0] + (path[i + 1][0] - path[i][0]) * f).toFixed(6), +(path[i][1] + (path[i + 1][1] - path[i][1]) * f).toFixed(6)];
  };
  const slice = (m0, m1) => {
    const out = [at(m0)];
    for (let i = 0; i < path.length; i++) if (cum[i] > m0 && cum[i] < m1) out.push(path[i]);
    out.push(at(m1));
    return out;
  };
  let u = 0;
  const stretches = st.map((s, k) => ({ ...s, k, coords: slice(s.m0, s.m1), at,
    parts: s.grades.map(([a, b, g], j) => ({ u: u++, k, j, m0: a, m1: b, grade: g, coords: slice(a, b),
      first: j === 0, last: j === s.grades.length - 1 })) }));
  stretches.units = stretches.flatMap((s) => s.parts);
  return stretches;
}

// Metres along the line of the point of a part (one of `stretches.units`) nearest [lon, lat].
export function nearestM(unit, [lon, lat]) {
  let m = unit.m0;
  let best = unit.m0;
  let bd = Infinity;
  for (let i = 1; i < unit.coords.length; i++) {
    const [a, b] = [unit.coords[i - 1], unit.coords[i]];
    const [dx, dy] = [(b[0] - a[0]) * KX, (b[1] - a[1]) * KY];
    const [px, py] = [(lon - a[0]) * KX, (lat - a[1]) * KY];
    const len = Math.hypot(dx, dy);
    const f = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / (len * len))) : 0;
    const d = Math.hypot(px - dx * f, py - dy * f);
    if (d < bd) { bd = d; best = m + len * f; }
    m += len;
  }
  return Math.max(unit.m0, Math.min(unit.m1, best));
}

// Runs of consecutive indices: [[a, b]] inclusive.
export function runsOf(sel) {
  const ks = [...new Set(sel)].sort((a, b) => a - b);
  const runs = [];
  for (const k of ks) {
    if (runs.length && runs.at(-1)[1] === k - 1) runs.at(-1)[1] = k;
    else runs.push([k, k]);
  }
  return runs;
}

const uniq = (xs) => [...new Set(xs)];
const outside = (id) => String(id).includes(':out'); // a GO line's stop past the city limits: its stretch ends at the limits

// A change plan's selections and added stations, moved from the line's stretches as they were to those it has now
// (another change finished, or an extension opened: pieces merge, split and renumber, and metres shift). Stations on
// both are the fixed points. Each piece selected becomes the piece most of it is on, and every piece at least half
// covered by the selection is in it.
export function moveSelection(plan, was, now) {
  if (was === now) return;
  const metres = (st) => new Map(st.flatMap((s) => [[s.from, s.m0], [s.to, s.m1]]));
  const to = metres(now);
  const pins = [...metres(was)].filter(([id]) => to.has(id)).map(([id, m]) => [m, to.get(id)]).sort((a, b) => a[0] - b[0]);
  if (pins.length < 2) return;
  const move = (m) => {
    let i = 0;
    while (i < pins.length - 2 && pins[i + 1][0] < m) i++;
    const [[a, x], [b, y]] = [pins[i], pins[i + 1]];
    return x + ((m - a) / ((b - a) || 1)) * (y - x);
  };
  const units = now.units;
  for (const c of plan.parts) {
    const spans = c.sel.filter((u) => was.units[u]).map((u) => [move(was.units[u].m0), move(was.units[u].m1)].sort((a, b) => a - b));
    const over = (x, [a, b]) => Math.max(0, Math.min(b, x.m1) - Math.max(a, x.m0));
    const sel = units.filter((x) => spans.reduce((t, s) => t + over(x, s), 0) >= (x.m1 - x.m0) / 2).map((x) => x.u);
    for (const s of spans) {
      const most = units.reduce((best, x) => (over(x, s) > over(best, s) ? x : best), units[0]);
      if (over(most, s) > 0) sel.push(most.u);
    }
    c.sel = uniq(sel).sort((a, b) => a - b);
    for (const a of c.add ?? []) a.m = Math.round(move(a.m));
  }
}

// A plan's part of a kind, or undefined.
export const partOf = (plan, type) => plan.parts.find((x) => x.type === type);
// A new, empty part.
export function blankPart(type, line) {
  if (type === 'regrade') return { type, sel: [], grade: line.mode === 'lrt' ? 'elevated' : 'tunnel' };
  if (type === 'stations') return { type, sel: [], add: [], close: [], open: [] };
  if (type === 'platforms') return { type, sel: [], kind: 'high', at: [] };
  if (type === 'convert') return { type, sel: [], grade: 'tunnel' };
  return { type, sel: [] };
}
// Whether the plan has tunnelling in it (the team's tunnel crews, team.js).
export const tunnels = (plan) => plan.parts.some((x) => (x.type === 'regrade' || x.type === 'convert') && x.grade === 'tunnel');

// Whether a part of a line (u) can be re-graded: an extension joined to a city line (stretches' piece) keeps the grade it was built at.
export const canRegrade = (line, stretches, u) => (stretches[stretches.units[u].k].piece ?? line.id) === line.id;

// Everything the tool shows about a change: what it costs, how long, what it closes and for how long; `parts`
// has each part's own evaluation, in plan order. Parts with nothing to do are left out of the sums.
export function evaluateChange(plan, line, stretches, ctx) {
  const parts = plan.parts.map((p) => evaluatePart(p, plan, line, stretches, ctx));
  const live = parts.filter((r) => !r.nothing);
  const units = stretches.units;
  const byId = Object.fromEntries(ctx.stations.map((s) => [s.id, s]));
  const name = (id) => byId[id]?.name ?? id;
  const sel = uniq(live.flatMap((r) => r.sel)).sort((a, b) => a - b);
  const res = { cost: 0, items: [], days: 0, closed: [], problems: [], km: 0, sel, runs: runsOf(sel), stationsIn: [], work: [], boxes: [], parts };
  if (!live.length) {
    res.nothing = true;
    res.problems.push(parts.find((r) => r.problems.length)?.problems[0] ?? 'Click the line to select the stretches to change');
    return res;
  }
  for (const r of live) {
    res.cost += r.cost;
    res.items.push(...r.items);
    res.days = Math.max(res.days, r.days);
    res.closed.push(...r.closed);
    res.problems.push(...r.problems);
    res.stationsIn.push(...r.stationsIn);
    res.work.push(...r.work);
    res.boxes.push(...r.boxes);
  }
  res.closed = uniq(res.closed).sort((a, b) => a - b);
  res.stationsIn = uniq(res.stationsIn);
  for (const u of sel) res.km += (units[u].m1 - units[u].m0) / 1000;
  res.note = uniq(live.map((r) => r.note).filter(Boolean)).join(' ') || undefined;
  // While closed: the pieces of the line still running, and a name for the closed part.
  if (res.closed.length) {
    const open = stretches.filter((s) => !res.closed.includes(s.k)).map((s) => s.k);
    res.pieces = runsOf(open).map(([a, b]) => `${name(stretches[a].from)}–${name(stretches[b].to)}`);
    res.closedRuns = runsOf(res.closed).map(([a, b]) => ({ from: stretches[a].from, to: stretches[b].to,
      text: `${name(stretches[a].from)}–${name(stretches[b].to)}`,
      km: stretches.slice(a, b + 1).reduce((t, s) => t + (s.m1 - s.m0) / 1000, 0),
      stations: [stretches[a].from, ...stretches.slice(a, b + 1).map((s) => s.to)] }));
  }
  return res;
}

// One part's evaluation. sel lists parts (u); res.closed lists stretches (k): trains can only turn back at
// stations, so a stretch with any part being worked on is out of service.
function evaluatePart(c, plan, line, stretches, ctx) {
  const M = line.mode === 'regional' ? GO_CHANGE : RAIL_MODES[line.mode];
  const S = RAIL_MODES.subway;
  const units = stretches.units;
  const byId = Object.fromEntries(ctx.stations.map((s) => [s.id, s]));
  const name = (id) => byId[id]?.name ?? id;
  const sel = c.type === 'convert' ? units.map((x) => x.u) : c.sel.filter((u) => units[u] && (c.type !== 'regrade' || canRegrade(line, stretches, u)));
  const runs = runsOf(sel);
  // work: the parts worked on ({u, open: in the open air rather than a tunnel}); boxes: [lon, lat] of stations
  // dug or rebuilt (construction sites, projects.js).
  const res = { cost: 0, items: [], days: 0, closed: [], problems: [], km: 0, sel, runs, stationsIn: [], work: [], boxes: [] };
  // (closing stations needs no selection: click the stations themselves)
  const open = c.type === 'stations' ? c.open ?? [] : [];
  const closing = c.type === 'stations' && (c.close.length > 0 || open.length > 0);
  if (c.type === 'platforms') { // (picked by station, the line's or its extensions': no track selected)
    const st = ctx.platforms(line.id, plan).list(c.kind).filter((x) => c.at.includes(x.id) && x.state === 'todo');
    if (!st.length) {
      res.problems.push('Click the stations to rebuild');
      res.nothing = true;
      return res;
    }
    res.at = st.map((x) => x.id);
    res.boxes = st.map((x) => [x.lon, x.lat]);
    res.cost = st.reduce((t, x) => t + M.perStation[x.grade] * PLATFORMS, 0);
    res.items.push([platformsTitle(c.kind, st.map((x) => x.name)), res.cost]);
    res.days = SETUP_DAYS + st.length * 1.5;
    return res;
  }
  if (!sel.length && !closing) {
    res.problems.push('Click the line to select the stretches to change');
    res.nothing = true;
    return res;
  }
  const dense = (lon, lat) => 1 + Math.min(1, Math.max(0, (ctx.density(lon, lat) - DENSE.from) / DENSE.span));
  const mid = (x) => x.coords[Math.floor(x.coords.length / 2)];
  const len = (x) => (x.m1 - x.m0) / 1000;
  // Stations in the selection: inner ones (selected track on both sides) and those at the ends of each run.
  const inner = [];
  const all = [];
  for (const [u0, u1] of runs) {
    for (let u = u0; u <= u1; u++) {
      const x = units[u];
      const s = stretches[x.k];
      if (x.first) all.push(s.from);
      if (x.last) all.push(s.to);
      if (u > u0 && x.first) inner.push({ id: s.from, grade: x.grade });
    }
  }
  res.stationsIn = uniq(all).filter((id) => !outside(id));
  for (const u of sel) res.km += len(units[u]);
  const add = (label, cost) => { if (cost > 0) { res.items.push([label, cost]); res.cost += cost; } };
  const box = (id) => { const p = byId[id]; if (p) res.boxes.push([p.lon, p.lat]); };
  let days = SETUP_DAYS;

  if (c.type === 'regrade') {
    const g = c.grade;
    const changed = sel.filter((u) => units[u].grade !== g);
    let km = 0;
    let track = 0;
    for (const u of changed) {
      const x = units[u];
      const [lon, lat] = mid(x);
      km += len(x);
      track += len(x) * M.perKm[g] * (g === 'tunnel' ? 1 : dense(lon, lat));
    }
    add(`${GRADE_LABEL[g]} track, ${km.toFixed(1)} km`, track);
    days += km * M.daysPerKm[g];
    const rebuilt = inner.filter((x) => x.grade !== g);
    add(`${rebuilt.length} station${rebuilt.length === 1 ? '' : 's'} rebuilt`, rebuilt.reduce((t, x) => {
      const p = byId[x.id];
      return t + M.perStation[g] * (g === 'tunnel' || !p ? 1 : dense(p.lon, p.lat));
    }, 0));
    days += rebuilt.length * M.daysPerStation[g];
    res.work = changed.map((u) => ({ u, open: units[u].grade !== 'tunnel' || g !== 'tunnel' }));
    rebuilt.forEach((x) => box(x.id));
    // A new portal where a run's end changes between tunnel and open air and meets the other kind next door.
    const tun = (h) => h === 'tunnel';
    let portals = 0;
    for (const [u0, u1] of runs) {
      if (u0 > 0 && tun(units[u0].grade) !== tun(g) && tun(units[u0 - 1].grade) !== tun(g)) portals++;
      if (u1 < units.length - 1 && tun(units[u1].grade) !== tun(g) && tun(units[u1 + 1].grade) !== tun(g)) portals++;
    }
    add(`${portals} tunnel portal${portals === 1 ? '' : 's'}`, portals * M.portal);
    res.closed = uniq(changed.map((u) => units[u].k));
    if (!changed.length) {
      res.problems.push(`The selection is already ${GRADE_LABEL[g].toLowerCase()}: nothing to re-grade`);
      res.nothing = true;
    }
    if (line.offStreet && g === 'surface') res.problems.push('Light metro trains can’t run on the street');
    else if (line.mode === 'lrt' && g === 'surface') res.note = 'On the surface the LRT runs in its own lanes in the street.';
  } else if (c.type === 'tracks') {
    const todo = sel.filter((u) => stretches[units[u].k].tracks < 4);
    let track = 0;
    let km = 0;
    for (const u of todo) {
      const x = units[u];
      const [lon, lat] = mid(x);
      km += len(x);
      track += len(x) * M.perKm[x.grade] * QUAD.track * (x.grade === 'tunnel' || line.mode === 'regional' ? 1 : dense(lon, lat));
      days += len(x) * M.daysPerKm[x.grade] * QUAD.days;
    }
    add(`Two more tracks, ${km.toFixed(1)} km`, track);
    res.work = todo.map((u) => ({ u, open: units[u].grade !== 'tunnel' }));
    const st = res.stationsIn.filter((id) => byId[id]);
    st.forEach(box);
    add(`${st.length} stations widened for four tracks`, st.reduce((t, id) => t + M.perStation[stationGrade(stretches, id)] * QUAD.station, 0));
    days += st.length * M.daysPerStation.surface;
    if (!todo.length) {
      res.problems.push('The selection already has four tracks');
      res.nothing = true;
    }
    res.note = 'The line keeps running beside the work. Expresses can then skip the stations between these stretches: set them in the line’s Timetable.';
  } else if (c.type === 'stations') {
    for (const s of c.add) {
      const k = stretches.findIndex((x) => x.m0 <= s.m && s.m <= x.m1);
      const g = gradeOfM(stretches[k], s.m);
      add(`New station ${s.name}`, M.perStation[g] * (g === 'tunnel' ? 1 : dense(s.lon, s.lat)));
      res.boxes.push([s.lon, s.lat]);
      days = Math.max(days, SETUP_DAYS + M.daysPerStation[g] * 2);
      const near = stretches[k];
      if (Math.min(outside(near.from) ? Infinity : s.m - near.m0, outside(near.to) ? Infinity : near.m1 - s.m) < M.spacing / 2) res.problems.push(`${s.name} is too close to the next station`);
    }
    if (c.close.length) res.items.push([`Close ${c.close.map(name).join(', ')}`, 0]);
    if (open.length) res.items.push([`Reopen ${open.map(name).join(', ')}`, 0]);
    if ((c.close.length || open.length) && !c.add.length) days = CLOSE_DAYS; // nothing to build: notice to riders
    if (!c.add.length && !c.close.length && !open.length) res.nothing = true;
    if (res.nothing) res.problems.push('Click the selected track to add a station, or a station to close or reopen it');
    if (c.close.length) res.note = 'A closed station’s riders walk to the next one or find another way.';
  } else if (c.type === 'convert') {
    if (line.mode !== 'lrt') {
      res.problems.push(`${line.name} is already a subway`);
      return res;
    }
    const g = c.grade;
    let track = 0;
    let street = 0;
    let fit = 0;
    for (const x of units) {
      const [lon, lat] = mid(x);
      const d = len(x);
      if (x.grade === 'surface') {
        street += d;
        track += d * S.perKm[g] * (g === 'tunnel' ? 1 : dense(lon, lat));
        days += d * S.daysPerKm[g];
      } else {
        fit += d * S.perKm[x.grade] * FIT_OUT.track;
        days += d * S.daysPerKm[x.grade] * FIT_OUT.track;
      }
    }
    add(`Street running → ${GRADE_LABEL[g].toLowerCase()}, ${street.toFixed(1)} km`, track);
    add('Tunnels and viaducts fitted for subway trains', fit);
    const st = uniq(stretches.flatMap((s) => [s.from, s.to]));
    const rebuilt = st.reduce((t, id) => {
      const h = stationGrade(stretches, id);
      return t + (h === 'surface' ? S.perStation[g] : S.perStation[h] * FIT_OUT.station);
    }, 0);
    add(`${st.length} stations rebuilt for subway trains`, rebuilt);
    res.work = units.map((x) => ({ u: x.u, open: x.grade === 'surface' }));
    st.forEach(box);
    days += st.length * 1;
    res.closed = stretches.map((s) => s.k);
    res.note = 'The whole line closes while it is converted. Subway trains are ordered separately (stage 3).';
  }
  res.days = res.nothing ? 0 : days;
  return res;
}

function gradeOfM(s, m) {
  for (const [a, b, g] of s.grades) if (m >= a && m <= b) return g;
  return s.grades[0]?.[2] ?? 'surface';
}

// "Light metro platforms at 8 stations", or at the one.
const platformsTitle = (kind, names) => `${PLATFORM_LABEL[kind]} at ${names.length === 1 ? names[0] : `${names.length} stations`}`;

// A station's grade: where it is on the stretch that starts there (or ends there, at the far end).
export function stationGrade(stretches, id) {
  const s = stretches.find((x) => x.from === id);
  if (s) return s.grades[0]?.[2] ?? 'surface';
  return stretches.find((x) => x.to === id)?.grades.at(-1)?.[2] ?? 'surface';
}

// "Elevated: Laird–Kennedy · Close Dupont" for the plan list and panel: each part with something to do.
export const changeTitle = (plan, stretches, stationName) => {
  const units = stretches.units;
  // Station to station; "(part)" when a run starts or ends where the grade changes rather than at a station.
  const whereOf = (sel) => uniq(runsOf(sel.filter((u) => units[u])).map(([a, b]) => `${stationName(stretches[units[a].k].from)}–${
    stationName(stretches[units[b].k].to)}${units[a].first && units[b].last ? '' : ' (part)'}`)).join(', ');
  const titles = plan.parts.map((c) => {
    if (c.type === 'convert') return 'Convert to subway';
    if (c.type === 'platforms') return c.at.length ? platformsTitle(c.kind, c.at.map(stationName)) : '';
    const where = whereOf(c.sel);
    if (c.type === 'stations') {
      if (!c.add.length) {
        return [c.close.length ? `Close ${c.close.map(stationName).join(', ')}` : '',
          c.open?.length ? `Reopen ${c.open.map(stationName).join(', ')}` : ''].filter(Boolean).join(' · ');
      }
      return where ? `Stations: ${where}` : '';
    }
    if (!where) return '';
    return c.type === 'regrade' ? `${GRADE_LABEL[c.grade]}: ${where}` : `Four tracks: ${where}`;
  }).filter(Boolean);
  return titles.join(' · ') || 'nothing selected';
};

export const freshChange = (id, line) => ({ id, kind: 'change', line: line.id,
  parts: [blankPart(line.mode === 'regional' || line.own ? 'stations' : 'regrade', line)], replacement: null });

export { GRADES };

// The line as it runs while stretches are closed: a rail.json-style line definition for each piece left open
// (station to station), all under the line's own id so its numbers stay together (worker 'lines', `key` tells
// them apart). closed: stretch indices.
export function openPieces(line, stretches, closed) {
  const sv = line.services[0];
  const path = sv.path;
  const cum = [0];
  for (let i = 1; i < path.length; i++) {
    cum.push(cum[i - 1] + Math.hypot((path[i][0] - path[i - 1][0]) * KX, (path[i][1] - path[i - 1][1]) * KY));
  }
  const at = stretches[0]?.at;
  const open = stretches.filter((s) => !closed.includes(s.k)).map((s) => s.k);
  return runsOf(open).map(([a, b], i) => {
    const m0 = stretches[a].m0;
    const m1 = stretches[b].m1;
    const pts = [at(m0)];
    for (let j = 0; j < path.length; j++) if (cum[j] > m0 + 1 && cum[j] < m1 - 1) pts.push(path[j]);
    pts.push(at(m1));
    const stops = sv.stops.filter(([, m]) => m >= m0 - 30 && m <= m1 + 30).map(([id, m]) => [id, Math.max(0, Math.round(m - m0))]);
    return { id: line.id, key: `${line.id}~${i}`, name: line.name, mode: line.mode, colour: line.colour, vehicle: line.vehicle,
      tripsPerHour: line.tripsPerHour, services: [{ path: pts, stops, loop: false }] };
  }).filter((d) => d.services[0].stops.length >= 2);
}
