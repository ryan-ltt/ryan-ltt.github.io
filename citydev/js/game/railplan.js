// Rail plans (SPEC §6.1, §12.3 stage 1): subway and LRT lines the player draws, or extensions of a line from one
// of its ends (a streetcar line's too, on the street), with grades and stations. A plan is costed and timed here; nothing is built yet (stage 2).
//
// A plan: {id, ref, name, mode ('subway' | 'lrt' | 'streetcar', an extension only), colour, extend, waypoints: [[lon, lat]], grades: [grade of
// each stretch between waypoints], stations: [{lon, lat, name}]}. `extend` is null for a new line, or the line
// end it continues from: {line, station, name, lon, lat, dir: [east, north] unit heading out of the line, grade
// (the line's track there)}; the plan's first waypoint is that station.
//
// Lines run over track (stage 1b): the inherited lines' stretches between stations, with their real grades and
// track counts from OpenStreetMap, are in track.json ({lines: {id: [{from, to, m0, m1, grades: [[m0, m1,
// grade]], tracks}]}}).
//
// Track: straight stretches between the waypoints joined by circular curves, each as wide as fits (up to half of
// each stretch, all of an end stretch) up to the mode's design radius. A curve tighter than the mode's minimum is
// a problem, shown red.

import { store } from './store.js';

export const GRADES = ['surface', 'elevated', 'tunnel'];
export const GRADE_LABEL = { surface: 'Surface', elevated: 'Elevated', tunnel: 'Tunnel' };

// Placeholder numbers, Toronto-calibrated (SPEC §12.3), before the in-house team's cut (§6.9).
const each = (v) => ({ surface: v, elevated: v, tunnel: v });
export const RAIL_MODES = {
  subway: {
    label: 'Subway', grade: 'tunnel',
    minR: { surface: 200, elevated: 200, tunnel: 200 }, // metres; tighter is a problem
    designR: { surface: 600, elevated: 600, tunnel: 600 }, // the widest curve drawn
    platformM: 150, platformR: 600, spacing: 500, // a station needs ≥platformR along its platform
    kmh: { surface: 80, elevated: 80, tunnel: 80 }, accel: 1.0, dwellSec: 30, signalSecPerKm: { surface: 0, elevated: 0, tunnel: 0 },
    perKm: { surface: 200e6, elevated: 300e6, tunnel: 700e6 },
    perStation: { surface: 80e6, elevated: 120e6, tunnel: 350e6 },
    portal: 60e6, // each change between tunnel and open air
    daysPerKm: { surface: 2, elevated: 3, tunnel: 6 }, daysPerStation: { surface: 1, elevated: 2, tunnel: 5 },
  },
  lrt: {
    label: 'LRT', grade: 'surface',
    minR: { surface: 25, elevated: 100, tunnel: 100 },
    designR: { surface: 40, elevated: 400, tunnel: 400 }, // on the street a curve keeps to the corner
    platformM: 90, platformR: 150, spacing: 250,
    kmh: { surface: 50, elevated: 80, tunnel: 80 }, accel: 1.2, dwellSec: 25, signalSecPerKm: { surface: 35, elevated: 0, tunnel: 0 },
    perKm: { surface: 120e6, elevated: 220e6, tunnel: 500e6 },
    perStation: { surface: 20e6, elevated: 80e6, tunnel: 250e6 },
    portal: 40e6,
    daysPerKm: { surface: 1.2, elevated: 2.5, tunnel: 5 }, daysPerStation: { surface: 0.4, elevated: 1.5, tunnel: 4 },
  },
  // Streetcar track in the street (user's ask, after M6): only to extend a streetcar line from its end. Turns at
  // corners, a stop at a cross street every 200 m or more, track and overhead wire cheap beside an LRT's.
  // (Only ever on the surface: every grade has the surface's numbers.)
  streetcar: {
    label: 'Streetcar', grade: 'surface', grades: ['surface'], extendOnly: true,
    minR: each(11), designR: each(25),
    platformM: 30, platformR: 0, spacing: 200,
    kmh: each(40), accel: 1.0, dwellSec: 20, signalSecPerKm: each(45),
    perKm: each(45e6),
    perStation: each(2e6),
    portal: 0,
    daysPerKm: each(0.8), daysPerStation: each(0.1),
  },
};
export const SETUP_DAYS = 8; // design, utilities, mobilizing: before the first metre
const LATERAL = 1.0; // m/s², the curve speed limit: v = √(LATERAL · r)
const STEP_M = 10; // track points every 10 m
const LINK_M = 150; // a station this close to another line's is an interchange (SPEC §6.1)
const STRAIGHT_DEG = 15; // an extension leaves its terminal within this of straight ahead
// Surface and elevated work costs more where the city is dense (land, utilities, disruption): ×1 up to ×2.
const DENSE = { from: 1000, span: 2500 }; // residents + jobs in the 500 m hexagon

const LON0 = -79.38;
const LAT0 = 43.7;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KY = 111132;
const toXY = ([lon, lat]) => [(lon - LON0) * KX, (lat - LAT0) * KY];
const toLL = ([x, y]) => [+(LON0 + x / KX).toFixed(6), +(LAT0 + y / KY).toFixed(6)];
export const metresBetween = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);

// The track through the waypoints: points every ≈10 m with, for each, the stretch it belongs to (curve points
// go to the nearer stretch) and its curve radius (Infinity on the straight). Curves: [{at, r, min, seg}].
export function trackOf(waypoints, grades, mode) {
  const M = RAIL_MODES[mode];
  const P = waypoints.map(toXY);
  const n = P.length;
  const out = { xy: [], seg: [], r: [], curves: [] };
  if (n < 2) return out;
  const L = [];
  const U = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = P[i + 1][0] - P[i][0];
    const dy = P[i + 1][1] - P[i][1];
    const l = Math.hypot(dx, dy) || 1e-6;
    L.push(l);
    U.push([dx / l, dy / l]);
  }
  // The curve at each inner waypoint: tangent length t and radius r.
  const T = new Array(n).fill(0);
  const fil = new Array(n).fill(null);
  for (let i = 1; i < n - 1; i++) {
    const u = U[i - 1];
    const w = U[i];
    const theta = Math.atan2(u[0] * w[1] - u[1] * w[0], u[0] * w[0] + u[1] * w[1]);
    const a = Math.abs(theta);
    if (a < 0.002) continue;
    const g = grades[i - 1] === 'surface' || grades[i] === 'surface' ? 'surface' : grades[i] === 'elevated' || grades[i - 1] === 'elevated' ? 'elevated' : 'tunnel';
    const avail = Math.min(L[i - 1] * (i - 1 === 0 ? 1 : 0.5), L[i] * (i + 1 === n - 1 ? 1 : 0.5));
    const tan = Math.tan(a / 2);
    const r = a > 3.1 ? 0 : Math.min(avail / tan, M.designR[g]);
    T[i] = r * tan;
    fil[i] = { theta, r, g };
    out.curves.push({ at: i, r, min: M.minR[g], lon: waypoints[i][0], lat: waypoints[i][1] });
  }
  const push = (p, seg, r) => { out.xy.push(p); out.seg.push(seg); out.r.push(r); };
  push(P[0], 0, Infinity);
  for (let i = 0; i < n - 1; i++) {
    // The straight part of stretch i.
    const a = T[i];
    const b = L[i] - T[i + 1];
    const steps = Math.max(1, Math.ceil((b - a) / STEP_M));
    for (let k = 1; k <= steps; k++) {
      const s = a + ((b - a) * k) / steps;
      push([P[i][0] + U[i][0] * s, P[i][1] + U[i][1] * s], i, Infinity);
    }
    // The curve at waypoint i + 1.
    const f = fil[i + 1];
    if (!f || f.r <= 0) continue;
    const u = U[i];
    const side = Math.sign(f.theta);
    const A = [P[i + 1][0] - u[0] * T[i + 1], P[i + 1][1] - u[1] * T[i + 1]];
    const C = [A[0] - side * u[1] * f.r, A[1] + side * u[0] * f.r];
    const phi0 = Math.atan2(A[1] - C[1], A[0] - C[0]);
    const k1 = Math.max(2, Math.ceil((f.r * Math.abs(f.theta)) / STEP_M));
    for (let k = 1; k <= k1; k++) {
      const phi = phi0 + (f.theta * k) / k1;
      push([C[0] + f.r * Math.cos(phi), C[1] + f.r * Math.sin(phi)], k <= k1 / 2 ? i : i + 1, f.r);
    }
  }
  return out;
}

const inRing = (x, y, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

// What the plan needs from the city: rail stations (interchanges), density (cost) and the city limits.
export function planContext(rail, zones, boundary, track = null) {
  const { acrossM, kx, ky } = zones.hex;
  const R = acrossM / Math.sqrt(3);
  const hex = new Map();
  zones.q.forEach((q, i) => hex.set(`${q},${zones.r[i]}`, i));
  const density = (lon, lat) => {
    const x = (lon * kx) / R;
    const y = (lat * ky) / R;
    let q = (Math.sqrt(3) / 3) * x - y / 3;
    let r = (2 / 3) * y;
    let s = -q - r;
    let [rq, rr, rs] = [Math.round(q), Math.round(r), Math.round(s)];
    const [dq, dr, ds] = [Math.abs(rq - q), Math.abs(rr - r), Math.abs(rs - s)];
    if (dq > dr && dq > ds) rq = -rr - rs;
    else if (dr > ds) rr = -rq - rs;
    const i = hex.get(`${rq},${rr}`);
    return i === undefined ? 0 : zones.residents[i] + zones.jobsTotal[i];
  };
  const geom = boundary.geometry ?? boundary.features[0].geometry;
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  const inside = (lon, lat) => polys.some((rings) => inRing(lon, lat, rings[0]) && !rings.slice(1).some((h) => inRing(lon, lat, h)));
  return { stations: rail.stations, lines: rail.lines, track, density, inside };
}

// The ends of a subway, LRT or streetcar line that can be extended: in the city, with the heading out of the line.
// stations: rail.json's stations and, for streetcars, its stops. A streetcar line with branches or a loop has none.
export function lineEnds(line, stations, track = null) {
  if (line.mode === 'streetcar' ? line.services.length > 1 || line.services[0].loop : line.mode !== 'subway' && line.mode !== 'lrt') return [];
  const byId = Object.fromEntries(stations.map((s) => [s.id, s]));
  const sv = line.services[0];
  const path = sv.path;
  const nearest = (s) => {
    let best = 0;
    let bd = Infinity;
    path.forEach((p, i) => { const d = metresBetween(p, [s.lon, s.lat]); if (d < bd) { bd = d; best = i; } });
    return best;
  };
  // The point on the line's own track nearest a station: an interchange's position can be the middle of the
  // complex (Kennedy), away from this line's platform.
  const onTrack = (s) => {
    const P = toXY([s.lon, s.lat]);
    let best = P;
    let bd = Infinity;
    for (let i = 1; i < path.length; i++) {
      const A = toXY(path[i - 1]);
      const B = toXY(path[i]);
      const dx = B[0] - A[0];
      const dy = B[1] - A[1];
      const t = Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / (dx * dx + dy * dy || 1)));
      const Q = [A[0] + dx * t, A[1] + dy * t];
      const d = Math.hypot(Q[0] - P[0], Q[1] - P[1]);
      if (d < bd) { bd = d; best = Q; }
    }
    return best;
  };
  const ends = [];
  for (const [end, next] of [[sv.stops[0][0], sv.stops[1][0]], [sv.stops.at(-1)[0], sv.stops.at(-2)[0]]]) {
    const s = byId[end];
    if (!s || !(s.inCity ?? !s.outside) || ends.some((e) => e.station === end)) continue;
    const k = nearest(s);
    const toward = Math.sign(nearest(byId[next]) - k) || 1; // along the path toward the next station
    let j = k;
    while (j + toward >= 0 && j + toward < path.length && metresBetween(path[j], path[k]) < 200) j += toward;
    // (a streetcar's track turns back round a loop at its end: heading on from the stop before instead)
    const [x0, y0] = toXY(line.mode === 'streetcar' && byId[next] ? [byId[next].lon, byId[next].lat] : path[j]);
    const [x1, y1] = onTrack(s);
    const [lon, lat] = toLL([x1, y1]);
    const l = Math.hypot(x1 - x0, y1 - y0) || 1;
    // The grade of the line's track at this end (the end of its first or last stretch).
    const st = track?.lines[line.id];
    const first = end === sv.stops[0][0];
    const g = st?.length ? (first ? st[0].grades[0]?.[2] : st.at(-1).grades.at(-1)?.[2]) : null;
    ends.push({ line: line.id, station: s.id, name: s.name, lon, lat, dir: [(x1 - x0) / l, (y1 - y0) / l],
      grade: g ?? RAIL_MODES[line.mode].grade });
  }
  return ends;
}

// The ends a plan can be extended from: the far end of an extension, both ends of a new line. {at: 'start' |
// 'end', lon, lat, dir}.
export function planEnds(plan) {
  const w = plan.waypoints;
  if (w.length < 2) return [];
  const head = (a, b) => {
    const [x0, y0] = toXY(a);
    const [x1, y1] = toXY(b);
    const l = Math.hypot(x1 - x0, y1 - y0) || 1;
    return [(x1 - x0) / l, (y1 - y0) / l];
  };
  const ends = [{ at: 'end', lon: w.at(-1)[0], lat: w.at(-1)[1], dir: head(w.at(-2), w.at(-1)) }];
  if (!plan.extend) ends.unshift({ at: 'start', lon: w[0][0], lat: w[0][1], dir: head(w[1], w[0]) });
  return ends;
}

// A plan turned round, so that its start is its end (to extend a new line from its start: track is added at the
// end).
export function reversePlan(plan) {
  return { ...plan, waypoints: plan.waypoints.slice().reverse(), grades: plan.grades.slice().reverse() };
}

// A point `m` metres from lonlat along a heading.
export const ahead = ([lon, lat], dir, m) => [lon + (dir[0] * m) / KX, lat + (dir[1] * m) / KY];

// Where a point falls on the track: index of the nearest track point, and its distance in metres.
export function nearestOnTrack(track, lonlat) {
  const [x, y] = toXY(lonlat);
  let best = -1;
  let bd = Infinity;
  track.xy.forEach(([px, py], i) => { const d = Math.hypot(px - x, py - y); if (d < bd) { bd = d; best = i; } });
  return { i: best, d: bd };
}

const gradeOf = (plan, seg) => plan.grades[Math.min(seg, plan.grades.length - 1)] ?? RAIL_MODES[plan.mode].grade;

// Everything the tool shows about a plan: the track to draw, its stations, length, cost, build time, end-to-end
// time and problems.
export function evaluatePlan(plan, ctx) {
  const M = RAIL_MODES[plan.mode];
  const track = trackOf(plan.waypoints, plan.grades, plan.mode);
  const N = track.xy.length;
  const ll = track.xy.map(toLL);
  const m = new Float64Array(N);
  for (let i = 1; i < N; i++) m[i] = m[i - 1] + Math.hypot(track.xy[i][0] - track.xy[i - 1][0], track.xy[i][1] - track.xy[i - 1][1]);
  const grade = track.seg.map((s) => gradeOf(plan, s));
  const bad = new Array(N).fill('');
  const problems = [];
  const res = { ll, m, grade, bad, curves: track.curves, stations: [], km: { surface: 0, elevated: 0, tunnel: 0 },
    lengthKm: N ? m[N - 1] / 1000 : 0, cost: null, days: 0, minutes: null, problems, links: [] };
  if (N < 2) {
    problems.push(plan.extend ? 'Click the map to lay track from the end of the line.' : 'Click the map to lay track.');
    return res;
  }

  // Curves too tight, track outside the city, an extension that doesn't leave its terminal straight.
  const tight = track.curves.filter((c) => c.r < c.min);
  for (let i = 0; i < N; i++) if (track.r[i] < M.minR[grade[i]]) bad[i] = 'tight';
  if (tight.length) problems.push(`${tight.length} curve${tight.length > 1 ? 's' : ''} tighter than ${Math.min(...tight.map((c) => c.min))} m: spread the points out`);
  let outside = false;
  for (let i = 0; i < N; i += 3) if (!ctx.inside(ll[i][0], ll[i][1])) { bad[i] = 'outside'; if (bad[i + 1] === '') bad[i + 1] = 'outside'; if (i > 0 && bad[i - 1] === '') bad[i - 1] = 'outside'; outside = true; }
  if (outside) problems.push('Track leaves the city');
  if (plan.extend && plan.mode !== 'streetcar') { // (a streetcar turns at the corner)
    const [x0, y0] = toXY(plan.waypoints[0]);
    const [x1, y1] = toXY(plan.waypoints[1]);
    const l = Math.hypot(x1 - x0, y1 - y0) || 1;
    const dot = ((x1 - x0) * plan.extend.dir[0] + (y1 - y0) * plan.extend.dir[1]) / l;
    if (dot < Math.cos((STRAIGHT_DEG * Math.PI) / 180)) {
      for (let i = 0; i < N && m[i] < 150; i++) bad[i] = 'straight';
      problems.push(`Leave ${plan.extend.name} straight ahead, then curve`);
    }
  }

  // Stations, on the track in order (j: its place in plan.stations, to rename it). An extension starts at the line's
  // terminal (already built).
  const own = plan.extend?.station;
  const sts = plan.stations.map((s, j) => {
    const { i } = nearestOnTrack(track, [s.lon, s.lat]);
    return { ...s, j, i, m: m[i], lon: ll[i][0], lat: ll[i][1], grade: grade[i] };
  });
  if (plan.extend) sts.push({ name: plan.extend.name, lon: plan.waypoints[0][0], lat: plan.waypoints[0][1], i: 0, m: 0, grade: grade[0], terminal: true });
  sts.sort((a, b) => a.m - b.m);
  let curved = 0;
  let close = 0;
  sts.forEach((s, k) => {
    s.bad = '';
    if (!s.terminal) {
      let rMin = Infinity;
      for (let j = s.i; j >= 0 && m[s.i] - m[j] <= M.platformM / 2; j--) rMin = Math.min(rMin, track.r[j]);
      for (let j = s.i; j < N && m[j] - m[s.i] <= M.platformM / 2; j++) rMin = Math.min(rMin, track.r[j]);
      if (rMin < M.platformR) { s.bad = 'curve'; curved++; }
      if (k > 0 && s.m - sts[k - 1].m < M.spacing) { s.bad = 'close'; close++; }
    }
    // Another line's station within 150 m: an interchange.
    let link = null;
    let ld = LINK_M;
    for (const o of ctx.stations) {
      if (o.id === own || String(o.id).startsWith(`${plan.id}:`)) continue; // (its own, once open)
      const d = metresBetween([o.lon, o.lat], [s.lon, s.lat]);
      if (d < ld) { ld = d; link = o; }
    }
    s.link = s.terminal ? null : link;
    if (s.link) res.links.push({ from: [s.lon, s.lat], to: [link.lon, link.lat], station: link });
  });
  res.stations = sts;
  if (curved) problems.push(`${curved} station${curved > 1 ? 's' : ''} on a curve (platforms need ${M.platformR} m or wider)`);
  if (close) problems.push(`${close} station${close > 1 ? 's' : ''} closer than ${M.spacing} m to the last`);
  const newStations = sts.filter((s) => !s.terminal);
  if (sts.length < 2) problems.push(plan.extend ? 'Add a station: click Stations, then the track' : 'Add at least two stations: click Stations, then the track');

  // Cost: track by grade (dense areas cost more on the surface and up in the air), stations, portals.
  const dense = (i) => 1 + Math.min(1, Math.max(0, (ctx.density(ll[i][0], ll[i][1]) - DENSE.from) / DENSE.span));
  const cost = { track: { surface: 0, elevated: 0, tunnel: 0 }, stations: 0, portals: 0, premium: 0, total: 0 };
  // Where the money goes along the track, for phases (projects.js): each step's track, each station's, and
  // the metres of each portal.
  res.segCost = new Float64Array(N);
  res.portalsAt = [];
  // An extension leaving its line in a tunnel and coming up (or the other way) needs a portal at the join.
  if (plan.extend && (plan.extend.grade === 'tunnel') !== (grade[0] === 'tunnel')) res.portalsAt.push(0);
  for (let i = 0; i < N - 1; i++) {
    const g = grade[i];
    const ds = m[i + 1] - m[i];
    res.km[g] += ds / 1000;
    const base = (ds / 1000) * M.perKm[g];
    const f = g === 'tunnel' ? 1 : dense(i);
    cost.track[g] += base * f;
    cost.premium += base * (f - 1);
    res.segCost[i] = base * f;
    if ((grade[i + 1] === 'tunnel') !== (g === 'tunnel')) res.portalsAt.push(m[i + 1]);
  }
  for (const s of newStations) {
    const base = M.perStation[s.grade];
    const f = s.grade === 'tunnel' ? 1 : dense(s.i);
    s.cost = base * f;
    cost.stations += base * f;
    cost.premium += base * (f - 1);
  }
  if (plan.extend && res.km.surface > 0 && ctx.offStreet?.(plan.extend.line)) problems.push('Light metro trains can’t run on the street');
  const portals = res.portalsAt.length;
  cost.portals = portals * M.portal;
  cost.total = cost.track.surface + cost.track.elevated + cost.track.tunnel + cost.stations + cost.portals;
  cost.portalCount = portals;
  res.cost = cost;
  res.days = SETUP_DAYS + GRADES.reduce((a, g) => a + res.km[g] * M.daysPerKm[g], 0)
    + newStations.reduce((a, s) => a + M.daysPerStation[s.grade], 0);

  // End to end, first station to last: top speed by grade, slower on curves, accelerating and braking for
  // each station, a dwell at each one between, and signals on the street.
  if (sts.length >= 2) {
    const a0 = sts[0].i;
    const a1 = sts.at(-1).i;
    const stopAt = new Set(sts.map((s) => s.i));
    const cap = [];
    for (let i = a0; i <= a1; i++) cap.push(stopAt.has(i) ? 0 : Math.min(M.kmh[grade[i]] / 3.6, Math.sqrt(LATERAL * track.r[i])));
    const v = cap.slice();
    for (let k = 1; k < v.length; k++) v[k] = Math.min(v[k], Math.sqrt(v[k - 1] ** 2 + 2 * M.accel * (m[a0 + k] - m[a0 + k - 1])));
    for (let k = v.length - 2; k >= 0; k--) v[k] = Math.min(v[k], Math.sqrt(v[k + 1] ** 2 + 2 * M.accel * (m[a0 + k + 1] - m[a0 + k])));
    let sec = 0;
    const tAt = new Float64Array(v.length); // seconds moving from the first station, at each step
    for (let k = 0; k < v.length - 1; k++) {
      const ds = m[a0 + k + 1] - m[a0 + k];
      sec += ds / Math.max(0.5, (v[k] + v[k + 1]) / 2);
      sec += (ds / 1000) * M.signalSecPerKm[grade[a0 + k]];
      tAt[k + 1] = sec;
    }
    for (const s of sts) s.t = tAt[s.i - a0] ?? 0; // for each leg's run time when the line opens (railservice.js)
    sec += M.dwellSec * (sts.length - 2);
    res.minutes = sec / 60;
  }
  return res;
}

// ---------------------------------------------------------------- saved plans

const KEY = 'citydev.rail.v1';
const RAIL_PALETTE = ['#1c7ed6', '#d6336c', '#0c8599', '#7048e8', '#8d6e63', '#2b8a3e'];

export class RailPlans {
  constructor() {
    this.plans = [];
    try { this.plans = JSON.parse(store.getItem(KEY))?.plans ?? []; } catch { this.plans = []; }
  }

  save() {
    store.setItem(KEY, JSON.stringify({ plans: this.plans }));
  }

  get(id) {
    return this.plans.find((p) => p.id === id);
  }

  upsert(plan) {
    const i = this.plans.findIndex((p) => p.id === plan.id);
    if (i >= 0) this.plans[i] = plan;
    else this.plans.push(plan);
    this.save();
  }

  remove(id) {
    this.plans = this.plans.filter((p) => p.id !== id);
    this.save();
  }

  // A free plan id with this prefix (R for rail plans, C for changes).
  nextId(prefix) {
    let n = 1;
    while (this.plans.some((p) => p.id === `${prefix}${n}`)) n++;
    return `${prefix}${n}`;
  }

  // A new line (the next free number after the city's lines) or an extension of a line from one of its ends (a
  // city line, or `base`: {ref, name, mode, colour} of a line of yours being built or open).
  fresh(mode, rail, end = null, base = null) {
    let n = 1;
    while (this.plans.some((p) => p.id === `R${n}`)) n++;
    if (end) {
      const line = base ?? rail.lines.find((l) => l.id === end.line);
      const ahead = [end.lon + (end.dir[0] * 300) / KX, end.lat + (end.dir[1] * 300) / KY];
      return { id: `R${n}`, ref: line.ref, name: `${line.name} extension`, mode: line.mode, colour: line.colour,
        extend: end, waypoints: [[end.lon, end.lat], ahead.map((x) => +x.toFixed(6))], grades: [end.grade ?? RAIL_MODES[line.mode].grade], stations: [] };
    }
    const taken = new Set([...rail.lines.map((l) => l.ref), ...this.plans.filter((p) => !p.extend).map((p) => p.ref)]);
    let ref = 7;
    while (taken.has(String(ref))) ref++;
    const used = this.plans.filter((p) => !p.extend).length;
    return { id: `R${n}`, ref: String(ref), name: '', mode, colour: RAIL_PALETTE[used % RAIL_PALETTE.length],
      extend: null, waypoints: [], grades: [], stations: [] };
  }
}

export const planName = (p) => p.name || `Line ${p.ref}`;
export const RAIL_COLOURS = RAIL_PALETTE;
