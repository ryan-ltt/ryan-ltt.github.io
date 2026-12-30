// Arcs (SPEC §7.15, M6 stage 7): a neighbourhood's story told through a chain of contracts.
//
// One JSON file per arc in data/arcs/ (listed in index.json): its areas (neighbourhoods by name), a trigger, steps
// of contract templates, and what each grade leads to. Every weekly check (after judging, before the board is
// topped up): idle arcs whose trigger holds start (at most ARCS.maxActive at once, one per home area, one a week);
// a step's contracts are made from their templates with live numbers (targets as formulas of the area); when all of
// a step's contracts are resolved it is graded and the arc moves on:
// - strong: completed, the result over the days it held closing at least ARCS.strong of the gap from start to target;
// - met: completed;
// - poor: failed, abandoned, or the offer left to expire. A step's grade is its worst contract's.
// An unanswered first offer makes the arc dormant (it can start again after ARCS.dormantChecks). A step whose
// contracts can't be made yet (no crowding to relieve, no site) waits, and after ARCS.waitChecks counts as met.
// A step whose commutes are already as good as it could ask (the player built the line first) is met at once.
// `next[grade]` null is the finale. Saved in the browser (`citydev.arcs.v1`).

import { store } from './store.js';
import { dateOf } from '../sim/calendar.js';
import { speaker } from './characters.js';
import { ARCS, DEVS, FAMILIES, holdOf, LINK, RAIL, TUNING } from './contractdata.js';
import { STREET_KINDS, WIDEN } from '../sim/playerstreets.js';
import { RAIL_MODES } from './railplan.js';

const KEY = 'citydev.arcs.v1';
const UNION = { lon: -79.3806, lat: 43.6453 };

// The templates' finders: {key (the place, never used twice), areas (names), vars (for the template)} or null.
// A: the Arcs; used: neighbourhoods some arc already calls home; places: keys already used.
const FIND = {
  // A job cluster near a station, its land value rising: its biggest workplace's zone is the site.
  employment(A, d, used) {
    const C = A.C, L = C.landValue, T = ARCS.template;
    if (!L?.access || !L.v) return null;
    let best = null;
    C.nb.forEach((a, n) => {
      if (used.has(n) || !a.zones.length) return;
      const jobs = a.zones.reduce((s, z) => s + C.zones.jobsTotal[z], 0);
      const core = a.zones.reduce((x, z) => (C.zones.jobsTotal[z] > C.zones.jobsTotal[x] ? z : x));
      const rise = a.zones.reduce((s, z) => s + L.change(z), 0) / a.zones.length;
      if (jobs < T.employJobs || rise < T.employRise || L.access.rapidM[core] > T.stationM || A.downtown(A.at(core))) return;
      const score = jobs * (1 + 10 * rise);
      if (!best || score > best.score) best = { n, core, score };
    });
    if (!best) return null;
    const r = A.rapidNear(A.at(best.core), d);
    const place = C.nb[best.n].name;
    return { key: `nb:${best.n}`, areas: { home: [place] }, vars: { place, nb: place, site: A.at(best.core), line: r.line, lineName: r.lineName, station: r.st.name } };
  },
  // A big mall outside downtown, in a neighbourhood not yet well served (a mall in its parking lot): near a rapid
  // station it redevelops with a partnership, else on its own lot.
  mall(A, d, used, places) {
    const C = A.C, T = ARCS.template;
    let best = null;
    for (const [name, kind, , weight, lon, lat] of C.destinations?.places ?? []) {
      const p = { lon, lat };
      if (kind !== 'mall' || places.has(`place:${name}`) || A.downtown(p) || !C.places.some((x) => x.name === name)) continue;
      const n = A.nbOf(C.developments.zoneOf(lon, lat));
      if (used.has(n) || (best && weight <= best.weight) || C.coveragePct(n) >= T.mallCoverage) continue;
      best = { name, n, p, weight };
    }
    if (!best) return null;
    const r = A.rapidNear(best.p, d);
    const near = r && r.dist <= T.mallStationM;
    const nb = C.nb[best.n].name;
    return { key: `place:${best.name}`, areas: { home: [nb] },
      vars: { place: best.name, nb, site: best.p, first: near ? 'station' : 'lot', line: near ? r.line : null, station: near ? r.st.name : null } };
  },
  // The most crowded surface line (a streetcar, or one of your bus routes): the neighbourhoods along it.
  corridor(A, d, used, places) { // (downtown's neighbourhoods are left out: the corridor is the street beyond)
    const C = A.C, T = ARCS.template;
    const lines = [
      ...C.rail.lines.filter((l) => l.mode === 'streetcar').map((l) => ({ id: l.id, name: l.name, pts: l.paths.flat() })),
      ...C.network.routes.map((r) => ({ id: r.id, name: `the ${r.ref ?? ''} ${r.name ?? ''}`.replace(/\s+/g, ' ').trim(), pts: (r.dirs?.[0]?.stops ?? []).map((s) => [s.lon, s.lat]) })),
    ].filter((l) => l.pts.length > 1 && !places.has(`line:${l.id}`) && (d.lines[l.id]?.leftBehind ?? 0) >= TUNING.relief.minLeft)
      .sort((a, b) => d.lines[b.id].leftBehind - d.lines[a.id].leftBehind);
    const busy = new Set(A.active.flatMap((id) => A.home(id)));
    for (const l of lines) {
      const count = new Map();
      const pts = l.pts.filter((_, i) => i % 4 === 0).map(([lon, lat]) => ({ lon, lat }));
      for (let z = 0; z < C.zones.lon.length; z++) {
        if (!A.downtown(A.at(z)) && pts.some((p) => A.m(p, A.at(z)) <= T.corridorM)) count.set(A.nbOf(z), (count.get(A.nbOf(z)) ?? 0) + 1);
      }
      const nbs = [...count].filter(([, k]) => k >= 2).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n]) => n);
      if (nbs.length < 2 || nbs.some((n) => busy.has(n))) continue;
      const dest = A.flowOf(nbs, d);
      if (dest === null) continue;
      let km = 0;
      for (let i = 1; i < l.pts.length; i++) km += A.m({ lon: l.pts[i - 1][0], lat: l.pts[i - 1][1] }, { lon: l.pts[i][0], lat: l.pts[i][1] }) / 1000;
      const lineName = /^the /.test(l.name) ? l.name : `the ${l.name}`;
      return { key: `line:${l.id}`, areas: { home: nbs.map((n) => C.nb[n].name), dest: [C.nb[dest].name] },
        vars: { place: l.name.replace(/^the /, '').replace(/^\d+\s+/, ''), lineName, line: l.id, dest: C.nb[dest].name, nb: C.nb[nbs[0]].name,
          km: Math.round(Math.min(T.corridorKm[1], Math.max(T.corridorKm[0], km / (C.rail.lines.some((x) => x.id === l.id) ? 2 : 1)))) } };
    }
    return null;
  },
  // A university, college or hospital, and where most of the people going there come from.
  campus(A, d, used, places) {
    const C = A.C;
    let best = null;
    for (const [name, kind, , weight, lon, lat] of C.destinations?.places ?? []) {
      if (!['university', 'college', 'hospital'].includes(kind) || places.has(`place:${name}`)) continue;
      const n = A.nbOf(C.developments.zoneOf(lon, lat));
      if (used.has(n) || (best && weight <= best.weight)) continue;
      const from = A.flowOf([n], d, true);
      if (from === null) continue;
      best = { name, n, from, weight, p: { lon, lat } };
    }
    if (!best) return null;
    const nb = C.nb[best.n].name;
    return { key: `place:${best.name}`, areas: { home: [nb], from: [C.nb[best.from].name] },
      vars: { place: best.name, nb, from: C.nb[best.from].name, site: best.p } };
  },
  // The rapid station whose land value has risen most since the start.
  towers(A, d, used, places) {
    const C = A.C, L = C.landValue, T = ARCS.template;
    if (!L?.v) return null;
    const rapid = new Set(C.rail.lines.filter((l) => l.mode === 'subway' || l.mode === 'lrt').map((l) => l.id));
    let best = null;
    for (const st of C.rail.stations) {
      if (!st.inCity || places.has(`station:${st.was ?? st.name}`)) continue;
      const line = st.lines.find((l) => rapid.has(l));
      if (!line) continue;
      const z = C.developments.zoneOf(st.lon, st.lat);
      const rise = L.change(z);
      if (rise < T.towerRise || used.has(A.nbOf(z)) || (best && rise <= best.rise)) continue;
      best = { st, line, z, rise };
    }
    if (!best) return null;
    const nb = C.nb[A.nbOf(best.z)].name;
    return { key: `station:${best.st.was ?? best.st.name}`, areas: { home: [nb] },
      vars: { place: best.st.name, nb, line: best.line, lineName: C.rail.lines.find((l) => l.id === best.line)?.name ?? best.line, site: { lon: best.st.lon, lat: best.st.lat } } };
  },
  // Industrial land: the neighbourhood with the most jobs in zones of workplaces and few residents (outside
  // downtown), more where land value is rising; homes go on its zone nearest frequent service.
  industrial(A, d, used) {
    const C = A.C, L = C.landValue, T = ARCS.template, z = C.zones;
    if (!L?.access || !L.v) return null;
    const per = (i) => L.v[i] / (z.jobsTotal[i] + z.residents[i]);
    const all = [];
    for (let i = 0; i < z.lon.length; i++) if (z.jobsTotal[i] + z.residents[i] > 200) all.push(per(i));
    const median = all.sort((a, b) => a - b)[all.length >> 1];
    const by = new Map(); // neighbourhood -> {jobs, rise, zones}
    for (let i = 0; i < z.lon.length; i++) {
      const n = A.nbOf(i);
      if (used.has(n) || z.jobsTotal[i] < T.industrialJobs || z.jobsTotal[i] < T.industrialRatio * z.residents[i]
        || per(i) > median || A.downtown(A.at(i))) continue;
      const e = by.get(n) ?? { jobs: 0, rise: 0, zones: [] };
      e.jobs += z.jobsTotal[i];
      e.rise += Math.max(0, L.change(i));
      e.zones.push(i);
      by.set(n, e);
    }
    let best = null;
    for (const [n, e] of by) {
      const score = e.jobs * (1 + (20 * e.rise) / e.zones.length);
      if (!best || score > best.score) best = { n, score, core: e.zones.reduce((a, b) => (L.access.frequentM[b] < L.access.frequentM[a] ? b : a)) };
    }
    if (!best) return null;
    const dest = A.flowOf([best.n], d);
    if (dest === null) return null;
    const place = C.nb[best.n].name;
    return { key: `nb:${best.n}`, areas: { home: [place], dest: [C.nb[dest].name] }, vars: { place, nb: place, dest: C.nb[dest].name, site: A.at(best.core) } };
  },
};
// A highway that stays jammed in the evening peak (M7 stage 1 part 2): its worst stretch, not one an arc has had;
// home is the neighbourhood its traffic comes from (at the stretch's start), dest where most of that one commutes.
FIND.highway = (A, d, used, places) => {
  const C = A.C;
  const s = (d.roads?.stretches ?? []).filter((x) => /Highway|Expressway|Parkway|Gardiner|Allen Road/.test(x.name)
    && !places.has(`road:${x.name}|${x.dir}`) && x.lost >= TUNING.traffic.minLost).sort((a, b) => b.lost - a.lost)[0];
  if (!s) return null;
  const z = C.developments.zoneOf(s.at[0], s.at[1]);
  if (z < 0) return null;
  const n = A.nbOf(z);
  if (used.has(n)) return null;
  const dest = A.flowOf([n], d);
  if (dest === null) return null;
  const place = C.nb[n].name;
  return { key: `road:${s.name}|${s.dir}`, areas: { home: [place], dest: [C.nb[dest].name] },
    vars: { place, road: s.name, dir: s.dir, from: s.from ?? 'its start', to: s.to ?? 'its end', dest: C.nb[dest].name, stretch: s } };
};
const RANK = { poor: 0, met: 1, strong: 2 };

const FN = {
  round: (x, to = 1) => Math.round(x / to) * to,
  ceil: (x, to = 1) => Math.ceil(x / to) * to,
  floor: (x, to = 1) => Math.floor(x / to) * to,
  max: Math.max, min: Math.min, abs: Math.abs,
};
// A template's formula (our own data files) over named numbers.
function formula(expr, vars) {
  if (typeof expr === 'number') return expr;
  const names = [...Object.keys(FN), ...Object.keys(vars)];
  return new Function(...names, `return (${expr});`)(...Object.values(FN), ...Object.values(vars));
}

export async function loadArcs(loadJSON) {
  const ids = await loadJSON('data/arcs/index.json');
  return Promise.all(ids.map((id) => loadJSON(`data/arcs/${id}.json`)));
}
// The templates (stage 9): arc files with placeholders, filled from a place the city flags (FIND).
export async function loadTemplates(loadJSON) {
  const ids = await loadJSON('data/arcs/templates/index.json');
  return Promise.all(ids.map((id) => loadJSON(`data/arcs/templates/${id}.json`)));
}

// A template filled in: "$name" (a whole string) becomes the value, "{name}" inside text its words.
function fill(x, vars) {
  if (typeof x === 'string') {
    if (/^\$\w+$/.test(x)) return vars[x.slice(1)] ?? null;
    return x.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
  }
  if (Array.isArray(x)) return x.map((y) => fill(y, vars));
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, fill(v, vars)]));
  return x;
}

// A transit-priority template's run, as the worker measures it (Contracts.trafficWatch).
const runOf = (t) => ({ id: `run:${t.line}:${t.from.at}:${t.to.at}`, line: t.line, from: t.from.at, to: t.to.at });

export class Arcs {
  constructor(contracts, defs, templates = []) {
    this.C = contracts;
    this.defs = new Map();
    this.areas = new Map();
    this.launch = defs.map((d) => d.id); // the hand-written ten; templates start once all are done, or in a quiet spell
    this.templates = templates;
    this.made = []; // the arcs made from templates, whole (saved: the place was the city's at the time)
    for (const d of defs) this.addDef(d);
    // id -> {status: idle | active | dormant | done, step, wait, dormantFor, history: [{step, title, grade,
    // contracts: [{id, title, outcome}]}], started, finished, grade}
    this.state = {};
    this.districts = []; // finished arcs: {arc, landmark, grade: strong | recovered, check}
    this.inbox = []; // the characters' messages, newest first: {arc, who, text, check, day}
    this.read = 0; // messages read (the Arcs tab's badge counts the rest)
    this.lastStart = null; // the weekly check the last arc started (pacing: ARCS.spacing)
    try {
      const s = JSON.parse(store.getItem(KEY) || 'null');
      if (s?.version === 1) Object.assign(this, { state: s.state, districts: s.districts, inbox: s.inbox, read: s.read, lastStart: s.lastStart, made: s.made ?? [] });
    } catch (e) {
      console.warn('Could not read the saved arcs', e);
    }
    for (const d of this.made) this.addDef(d);
    for (const id of this.defs.keys()) this.state[id] ??= { status: 'idle', history: [] };
    // Job centres an arc's contracts measure (sent with each access request): from the contracts that use them.
    this.centres = new Map();
    for (const c of [...contracts.board, ...contracts.held]) {
      if (c.family === 'jobs' && c.centre?.startsWith('arc:')) this.centres.set(c.centre, { key: c.centre, name: c.title.replace(/^Reach the jobs in /, ''), zone: c.zone, jobs: c.jobs, core: c.core });
    }
  }

  // The streetcar runs the arcs not yet finished ask to be faster (measured from the start, so the ask is ready).
  runs() {
    return [...this.defs.values()].filter((d) => this.state[d.id]?.status !== 'done')
      .flatMap((d) => Object.values(d.steps).flatMap((s) => (s.contracts ?? []).filter((t) => t.family === 'transitway').map(runOf)));
  }

  // An arc's file into the engine: its areas as neighbourhood indexes.
  addDef(d) {
    const byName = this.byName ??= new Map(this.C.zones.neighbourhoods.map((n, i) => [n, i]));
    this.defs.set(d.id, d);
    this.areas.set(d.id, Object.fromEntries(Object.entries(d.areas).map(([k, names]) => {
      const nbs = names.map((n) => byName.get(n));
      if (nbs.some((n) => n === undefined)) console.warn(`Arc ${d.id}: unknown neighbourhood in ${k}`, names);
      return [k, nbs.filter((n) => n !== undefined)];
    })));
  }

  save() {
    store.setItem(KEY, JSON.stringify({ version: 1, state: this.state, districts: this.districts,
      inbox: this.inbox.slice(0, ARCS.inbox), read: Math.min(this.read, ARCS.inbox), lastStart: this.lastStart, made: this.made }));
  }

  get active() { return [...this.defs.keys()].filter((id) => this.state[id].status === 'active'); }

  // ---------------- the weekly check

  check() {
    const C = this.C;
    this.catchUp();
    for (const [id, s] of Object.entries(this.state)) {
      if (s.status === 'dormant' && --s.dormantFor <= 0) s.status = 'idle';
      if (s.status === 'active' && s.wait !== undefined) this.issue(id); // a step still waiting for its contracts
    }
    // Staggered: none before ARCS.fromCheck (two weeks of plain contracts first), at most ARCS.maxActive, ARCS.spacing weeks between starts.
    if (!C.guideOnly && C.checks >= ARCS.fromCheck && this.active.length < ARCS.maxActive && (this.lastStart === null || C.checks - this.lastStart >= ARCS.spacing)) {
      const busy = new Set(this.active.flatMap((id) => this.home(id)));
      const ready = [...this.defs.keys()].filter((id) => this.state[id].status === 'idle'
        && !this.home(id).some((n) => busy.has(n)) && this.holds(this.defs.get(id).trigger, id));
      if (ready.length) this.start(ready[0]);
      else if (C.checks - (this.lastStart ?? 0) >= ARCS.quiet || this.launch.every((id) => this.state[id].status === 'done')) this.spawn();
    }
    this.save();
  }

  // ---------------- templated arcs (stage 9)

  // A new arc from a template, on a place the city flags now: never the template used last, never on a
  // neighbourhood any arc has made its home, never the same place (a line, a mall) twice.
  spawn() {
    const C = this.C;
    const d = C.latest;
    if (!d || !this.templates.length) return null;
    const used = new Set([...this.defs.keys()].flatMap((id) => this.home(id)));
    const places = new Set(this.made.map((m) => m.placeKey));
    const last = this.made.at(-1)?.template;
    const order = this.templates.filter((t) => t.template !== last).map((t) => [C.rng(), t]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    for (const t of order) {
      const found = FIND[t.find]?.(this, d, used, places);
      if (!found) continue;
      const n = this.made.filter((m) => m.template === t.template).length + 1;
      const { template: _, find: __, ...body } = t;
      const def = { ...fill(body, found.vars), id: `${t.template}-${n}`, template: t.template, placeKey: found.key, areas: found.areas };
      this.made.push(def);
      this.addDef(def);
      this.state[def.id] = { status: 'idle', history: [] };
      this.start(def.id);
      return def;
    }
    return null;
  }

  // Places for the templates, from the city now. Helpers: metres between points, a zone's neighbourhood.
  m(a, b) { return Math.hypot((a.lon - b.lon) * this.C.kx, (a.lat - b.lat) * this.C.ky); }
  nbOf(z) { return this.C.zones.neighbourhood[z]; }
  at(z) { return { lon: this.C.zones.lon[z], lat: this.C.zones.lat[z] }; }
  downtown(p) { return this.m(p, UNION) < ARCS.template.downtownKm * 1000; }
  // The nearest station on a subway or LRT line, and its line (the most crowded there).
  rapidNear(p, d) {
    const C = this.C;
    const rapid = new Set(C.rail.lines.filter((l) => l.mode === 'subway' || l.mode === 'lrt').map((l) => l.id));
    let best = null;
    for (const st of C.rail.stations) {
      if (!st.inCity || !st.lines.some((l) => rapid.has(l))) continue;
      const dist = this.m(p, st);
      if (!best || dist < best.dist) best = { st, dist };
    }
    if (!best) return null;
    const line = best.st.lines.filter((l) => rapid.has(l)).sort((a, b) => (d.lines[b]?.leftBehind ?? 0) - (d.lines[a]?.leftBehind ?? 0))[0];
    return { ...best, line, lineName: C.rail.lines.find((l) => l.id === line)?.name ?? line };
  }
  // Where most of a neighbourhood's notable commuters go (or come from, `into`), other than itself.
  flowOf(nbs, d, into = false) {
    const set = new Set(nbs);
    const sum = new Map();
    for (const [k, p] of d.pairs) {
      const f = Math.floor(k / 1000), to = k % 1000;
      const [mine, other] = into ? [to, f] : [f, to];
      if (!set.has(mine) || set.has(other)) continue;
      sum.set(other, (sum.get(other) ?? 0) + p.all);
    }
    let best = null;
    for (const [n, all] of sum) if (!best || all > best.all) best = { n, all };
    return best?.n ?? null;
  }

  home(id) { return this.areas.get(id)[this.defs.get(id).home] ?? []; }

  // Does a trigger hold? All its conditions; `any`: at least one of a list of triggers.
  holds(t, id) {
    if (!t) return true;
    const C = this.C;
    const d = C.latest;
    for (const [k, v] of Object.entries(t)) {
      if (k === 'any') { if (!v.some((x) => this.holds(x, id))) return false; continue; }
      if (k === 'yearMin') { if (dateOf(C.day * 1440).year < v) return false; continue; }
      if (k === 'checksMin') { if (C.checks < v) return false; continue; }
      if (k === 'standing') { if (Object.entries(v).some(([i, min]) => C.standing[i] < min)) return false; continue; }
      if (k === 'arcDone') { if (v.some((a) => this.state[a]?.status !== 'done')) return false; continue; }
      if (k === 'ridership') { if (!d || (d.lines[v.line]?.boardings ?? 0) < v.min) return false; continue; } // weekday boardings
      if (k === 'gateway') { // people a weekday driving in across a side of the city
        const side = C.sides.find((x) => x.name.toLowerCase().includes(v.side.toLowerCase()));
        if (!d?.gates || !side || side.road.reduce((a, g) => a + (d.gates.get(g)?.[0] ?? 0), 0) < v.min) return false;
        continue;
      }
      if (k === 'carCommute') { // weekday car commuters between two of the arc's areas
        const A = this.areas.get(id);
        let car = 0;
        for (const f of A[v.from]) for (const to of A[v.to]) car += d?.pairs.get(f * 1000 + to)?.car ?? 0;
        if (car < v.min) return false;
        continue;
      }
      if (k === 'crowding') { if (!d || !v.lines.some((l) => C.typicalLeft(l) >= v.leftBehind)) return false; continue; } // a usual weekday's
      if (k === 'landValueRise') { // the area's average rise in land value since the start, %
        const zones = this.zonesOf(this.areas.get(id)[v.area]);
        const L = C.landValue;
        if (!L?.v || !zones.length) return false;
        if ((100 * zones.reduce((a, z) => a + L.change(z), 0)) / zones.length < v.pct) return false;
        continue;
      }
      console.warn(`Arc ${id}: unknown trigger ${k}`);
      return false;
    }
    return true;
  }

  zonesOf(nbs) { return nbs.flatMap((n) => this.C.nb[n].zones); }

  start(id) {
    const s = this.state[id];
    Object.assign(s, { status: 'active', step: this.defs.get(id).first, history: [], started: this.C.checks, startDay: this.C.day, finished: undefined, grade: undefined, branch: undefined });
    this.lastStart = this.C.checks;
    this.say(id, 'start');
    this.begin(id);
  }

  // Into a step: its standing effects, its message, its contracts.
  begin(id) {
    const def = this.defs.get(id);
    const s = this.state[id];
    const step = def.steps[s.step];
    s.history.push({ step: s.step, title: step.title, grade: null, contracts: [] });
    if (this.already(id)) { this.grade(id, 'met'); return; }
    for (const [issuer, d] of Object.entries(step.standing ?? {})) this.C.adjust(issuer, d, `${def.title}: ${step.title}`, { arc: id });
    this.say(id, `${s.step}.start`);
    s.wait = 0;
    this.issue(id);
  }

  // Is all the step asks for there already? Only a step of commutes, each with too little left to gain.
  already(id) {
    const { latest } = this.C;
    return !!latest && this.defs.get(id).steps[this.state[id].step].contracts.every((t) => (t.family === 'commute' || t.family === 'transitway')
      && this.candidate(t, this.areas.get(id), latest, id)?.already);
  }

  // Make the step's contracts; if none can be made yet, wait (and past ARCS.waitChecks, count the step as met).
  issue(id) {
    const s = this.state[id];
    const def = this.defs.get(id);
    const h = s.history.at(-1);
    const made = def.steps[s.step].contracts.flatMap((t, i) => this.make(id, t, i) ?? []);
    if (made.length) {
      delete s.wait;
      for (const c of made) h.contracts.push({ id: c.id, title: c.title, outcome: null, ...(c.role ? { role: c.role } : {}) });
      this.C.onChange?.();
      return;
    }
    if (++s.wait > ARCS.waitChecks || this.already(id)) { delete s.wait; this.grade(id, 'met'); }
  }

  // A contract (or a pair) from a template, on the board or (a mandate) held at once. null if it can't be made.
  make(id, t, i) {
    const C = this.C;
    const d = C.latest;
    if (!d) return null;
    const def = this.defs.get(id);
    const A = this.areas.get(id);
    const tag = { arc: id, arcTitle: def.title, arcStep: this.state[id].step };
    const key = `arc:${id}:${tag.arcStep}:${i}`;
    if (t.pair === 'civic') {
      const pair = C.civicPair(d, new Set(), { nbs: A[t.area], force: true });
      if (!pair) return null;
      for (const c of pair) Object.assign(c, tag, { key: `${key}:${c.family}`, expiresIn: ARCS.offerChecks });
      C.board.push(...pair);
      return pair;
    }
    if (t.role) tag.role = t.role;
    if (t.family === 'event') { // a City order at a venue, held at once
      const c = C.eventOrder(t.venue, { ...tag, key });
      return c ? [c] : null;
    }
    const cand = this.candidate(t, A, d, id);
    if (!cand || cand.already) return null;
    const vars = { now: cand.start ?? 0, start: cand.start ?? 0, ...cand.vars };
    let target = t.target !== undefined ? formula(t.target, vars) : cand.target;
    if (cand.most) target = Math.min(target, cand.most);
    if (cand.share) target = Math.round(target * 100) / 100;
    const gap = cand.gapOf ? cand.gapOf(target) : Math.abs(target - cand.start) * (cand.per ?? 1);
    if (!(gap > 0) || (cand.start !== null && (cand.lower ? target >= cand.start : target <= cand.start))) return null;
    const order = !!t.order;
    const fields = { ...cand.c, ...tag, key, issuer: t.issuer ?? (order ? 'metrolinx' : cand.c.issuer),
      title: t.title ?? (order && t.project ? `Provincial order: the ${t.project}` : cand.c.title),
      start: cand.start, now: cand.now ?? cand.start, target, gap, lower: !!cand.lower, mandate: !!t.mandate || order, order,
      project: t.project, difficulty: t.difficulty ?? cand.difficulty ?? 3, deadline: t.deadline ?? cand.deadline };
    const c = cand.c.rail ? C.priceRail(fields, t.pay ?? (order ? RAIL.order.payShare : 1), order ? RAIL.order.grantShare : RAIL.grantShare)
      : C.price(fields, t.pay ?? 1);
    if (t.sustain) c.sustain = t.sustain;
    if (c.mandate) {
      Object.assign(c, { status: 'active', checksLeft: c.deadline, takenAt: C.checks, history: [] });
      C.held.push(c);
      C.pay(c, c.pay.advance, 'advance');
      if (order) C.note(`The Province ordered the ${t.project ?? 'project'}: "${c.title}", with ${(c.grant / 1e9).toFixed(1)} billion to build it. The route is yours`, 'metrolinx', 0, { id: c.id, tone: 'warn' });
    } else {
      c.expiresIn = ARCS.offerChecks;
      C.board.push(c);
    }
    return [c];
  }

  // A family's contract for an arc's areas: {c (fields), start, target (the family's usual rule), vars (for
  // formulas), lower?, share?, per? (gap per unit of target), difficulty}. null if there is nothing to measure.
  candidate(t, A, d, id) {
    const C = this.C;
    const sum = (nbs, f) => nbs.reduce((a, n) => a + f(n), 0);
    const people = (nbs) => ({ residents: sum(nbs, (n) => C.nb[n].residents),
      jobs: sum(nbs, (n) => C.nb[n].zones.reduce((a, z) => a + C.zones.jobsTotal[z], 0)) });
    // A typical line for a named project or a rail contract: its km (given, else between the areas' middles × 1.2)
    // at the mode's cost per km over a usual mix of grades (ARCS.typical).
    const typical = (km, fallback) => {
      if (!t.km) return fallback ?? 0;
      const mode = RAIL_MODES[t.mode] ? t.mode : 'subway';
      const M = RAIL_MODES[mode];
      const mix = ARCS.typical[mode] ?? ARCS.typical.subway;
      const perKm = Object.entries(mix).reduce((a, [g, f]) => a + f * M.perKm[g], 0);
      return t.km ? t.km * perKm : fallback ?? 0;
    };
    const mid = (nbs) => [nbs.reduce((a, n) => a + C.nb[n].x, 0) / nbs.length, nbs.reduce((a, n) => a + C.nb[n].y, 0) / nbs.length];
    const kmBetween = (a, b) => { const [x0, y0] = mid(a); const [x1, y1] = mid(b); return Math.hypot((x0 - x1) * C.kx, (y0 - y1) * C.ky) / 1000; };
    if (t.family === 'relief') {
      const now = C.typicalLeft(t.line); // a usual weekday's (the median of the last few)
      if (!now) return null;
      const line = C.rail.lines.find((l) => l.id === t.line);
      if (t.rail || t.order) { // rail-sized, with a grant
        const R = RAIL.relief;
        const target = FN.round(now * R.keep, 100);
        return { c: { family: 'relief', rail: true, line: t.line, issuer: 'metrolinx', title: `Rapid transit: relieve ${line?.name ?? t.line}`,
          typical: typical(0, ((now - target) / R.perKm) * R.costPerKm) }, start: now, target, lower: true, vars: {}, difficulty: 4 };
      }
      return { c: { family: 'relief', line: t.line, issuer: 'city', title: `Relieve ${line?.name ?? t.line}` }, start: now,
        target: FN.round(now * TUNING.relief.keep, 100), lower: true, vars: {}, difficulty: Math.min(5, 1 + Math.round(now / 8000)) };
    }
    // A commute from its fields and the day's commuters: its target the family's usual gain (a share of the flow, at
    // least its minimum), but at most 60% of those not yet on transit (an arc's flows can be small), and never past
    // contracts.mostOf. All on the usual weekday (the last five), as it is judged. already: too little left to gain.
    // A rail-sized one starts from the first day of the game, if that was lower (player's report, 2026-12-28): a line
    // you built before being asked for it counts, and one that has done the job already meets the step.
    const commute = (c, all, T, step, difficulty) => {
      const usual = C.usualCommuters(c) ?? all;
      const now = C.measure(c) ?? C.measureDay(c, d);
      const first = c.rail && C.baseline ? C.measureDay(c, C.baseline) : now;
      const start = Math.min(now, first);
      const most = C.mostOf(c, usual);
      const gain = Math.max(20, Math.min(Math.max(T.minGap, T.share * usual), 0.6 * (usual - start)));
      const target = FN.round(start + gain, step);
      return { c: { ...c, commuters: usual, ...(start < now ? { fromFirst: true } : {}) }, start, now, target, most,
        already: most - now < Math.max(20, 0.05 * usual) || (start < now && now >= Math.min(target, most)), vars: { commuters: usual, ...people(c.fromSet) }, difficulty };
    };
    if (t.family === 'commute') {
      const fromSet = A[t.from];
      const toSet = A[t.to];
      let all = 0, car = 0, carMin = 0;
      for (const f of fromSet) for (const to of toSet) {
        const p = d.pairs.get(f * 1000 + to);
        if (p) { all += p.all; car += p.car; carMin += p.carMin; }
      }
      if (!all) return null;
      const maxMin = t.maxMin ?? Math.max(30, FN.ceil((car ? carMin / car : 30) * 1.5 + 10, 5));
      const c = { family: 'commute', from: fromSet[0], to: toSet[0], fromSet, toSet, maxMin, issuer: 'employers',
        title: `${C.nb[fromSet[0]].name} to ${C.nb[toSet[0]].name}` };
      if (t.rail || t.order) { // rail-sized, with a grant
        const R = RAIL.commute;
        c.rail = true;
        c.maxMin = t.maxMin ?? Math.max(35, FN.ceil((car ? carMin / car : 30) * 1.3 + 10, 5));
        c.issuer = 'metrolinx';
        c.title = `Rapid transit: ${C.nb[fromSet[0]].name} to ${C.nb[toSet[0]].name}`;
        c.typical = typical(0, kmBetween(fromSet, toSet) * R.costPerKm);
        return commute(c, all, R, 50, 4);
      }
      return commute(c, all, TUNING.commute, 20, 3);
    }
    if (t.family === 'jobs') { // residents within reach of the area's jobs; its reach is measured from the next Monday
      const key = `arc:${id}:${t.area}${t.near ? ':near' : ''}`;
      if (!this.centres.has(key)) {
        // near {lon, lat, km}: only the area's zones that close (a site inside a big neighbourhood)
        const zs = this.zonesOf(A[t.area]).filter((z) => !t.near
          || Math.hypot((C.zones.lon[z] - t.near.lon) * C.kx, (C.zones.lat[z] - t.near.lat) * C.ky) <= t.near.km * 1000);
        const zone = zs.reduce((a, b) => (C.zones.jobsTotal[b] > C.zones.jobsTotal[a] ? b : a));
        this.centres.set(key, { key, name: t.name ?? C.nb[A[t.area][0]].name, zone, jobs: Math.round(zs.reduce((a, z) => a + C.zones.jobsTotal[z], 0)), core: zs });
      }
      if (!C.reach.has(key)) return null; // waits for the week's access results
      const ce = this.centres.get(key);
      const maxMin = t.maxMin ?? TUNING.jobs.maxMin;
      const now = C.within(key, maxMin);
      return { c: { family: 'jobs', issuer: 'employers', centre: key, zone: ce.zone, core: ce.core, jobs: ce.jobs, maxMin,
        title: `Reach the jobs in ${ce.name}` }, start: now, target: FN.ceil(now + Math.max(TUNING.jobs.minGain, now * TUNING.jobs.gain), 10000),
        vars: { jobs: ce.jobs }, difficulty: 3 };
    }
    if (t.family === 'traffic' && t.stretch) { // the arc's stretch of road, as it drives now (measured, else as found)
      const s = t.stretch;
      const held = [...C.held, ...C.board].find((c) => c.family === 'traffic' && c.ways[0] === s.ways[0] && c.ways.at(-1) === s.ways.at(-1));
      const now = d.roads?.watch?.[held?.key] ?? d.roads?.stretches?.find((x) => x.ways[0] === s.ways[0] && x.ways.at(-1) === s.ways.at(-1))?.mins ?? s.mins;
      const delay = Math.max(0.1, now - s.free);
      const target = Math.floor((now - delay * (t.cut ?? TUNING.traffic.cut)) * 2) / 2;
      const lost = d.roads?.stretches?.find((x) => x.ways[0] === s.ways[0])?.lost ?? s.lost;
      // A road project pays what such a widening typically costs (a lane more each way along it, with a margin), on
      // top of the delay it cuts; its deadline allows for building it.
      const W = WIDEN.motorway;
      const build = t.widen ? s.km * 2 * W.perLaneKm * LINK.margin : 0;
      const weeks = t.widen ? Math.ceil((4 + s.km * W.daysPerKm) / 7) + FAMILIES.traffic.deadline : undefined;
      return { c: { family: 'traffic', issuer: t.issuer ?? 'drivers', road: s.name, dir: s.dir, from: s.from, to: s.to, ways: s.ways, km: s.km,
        free: s.free, at: s.at, widen: !!t.widen, build, title: `Traffic relief: ${s.name} ${s.dir}` },
        start: now, target, lower: true, gapOf: (tg) => (lost * (now - tg)) / delay + build / FAMILIES.traffic.unit, vars: { free: s.free, lost },
        deadline: weeks, difficulty: t.widen ? 4 : 3 };
    }
    if (t.family === 'transitway') { // a line's evening-rush run between two of its stops (measured from the day after the game opens)
      const run = runOf(t);
      const now = d.roads?.watch?.[run.id];
      if (!now) return null;
      const km = Math.round((Math.hypot((run.from[0] - run.to[0]) * C.kx, (run.from[1] - run.to[1]) * C.ky) / 1000) * 10) / 10;
      const name = C.rail.lines.find((l) => l.id === t.line)?.name ?? t.line;
      return { c: { family: 'transitway', issuer: 'community', run, line: t.line, from: t.from.name, to: t.to.name, km, title: `A faster ${name}` },
        start: now, target: FN.round(now * 0.9, 0.5), lower: true, already: km / (now / 60) > ARCS.fastKmh, vars: {}, difficulty: 2 };
    }
    if (t.family === 'gateway') { // people driving in across a side of the city
      const side = C.sides.find((x) => x.name.toLowerCase().includes(t.side.toLowerCase())); // "Mississauga" names "the Mississauga boundary"
      if (!side || !d.gates) return null;
      const now = side.road.reduce((a, g) => a + (d.gates.get(g)?.[0] ?? 0), 0);
      if (!now) return null;
      return { c: { family: 'gateway', issuer: 'metrolinx', gates: side.road, side: side.name, title: `Fewer cars in across ${side.name}` },
        start: now, target: FN.round(now * (1 - TUNING.gateway.cut), 100), lower: true, vars: {}, difficulty: 4 };
    }
    if (t.family === 'weekend') { // weekend transit trips to a place (named, else the busiest in the area)
      const day = C.weekend.at(-1) ?? C.lastWeekend.at(-1);
      if (!day) return null;
      const zs = new Set(this.zonesOf(A[t.area] ?? []));
      const places = C.places.filter((p) => (t.place ? p.name === t.place : p.zones.some((z) => zs.has(z))));
      if (!places.length) return null;
      const all = (p) => p.zones.reduce((a, z) => a + day.all[z], 0);
      const p = places.reduce((a, b) => (all(b) > all(a) ? b : a));
      const now = p.zones.reduce((a, z) => a + day.transit[z], 0);
      return { c: { family: 'weekend', issuer: 'city', place: p.name, zones: p.zones, trips: all(p), season: t.season, title: `Weekends at ${p.name}` },
        start: now, target: FN.ceil(now + Math.max(TUNING.weekend.minGain, all(p) * TUNING.weekend.gain), 100), vars: { trips: all(p) }, difficulty: 3 };
    }
    if (t.family === 'connect') { // a developer's project on a site in the area, of the size given
      const cands = C.offerConnect(d, true).filter((c) => A[t.area].includes(c.area) && (!t.use || c.site.use === t.use || t.homes || t.jobs));
      if (!cands.length) return null;
      const c = C.pick(cands);
      const T = DEVS.connect;
      const use = t.use ?? (t.jobs && !t.homes ? 'offices' : c.site.use === 'offices' && t.homes ? 'mixed' : c.site.use);
      const homes = use === 'offices' ? 0 : t.homes ?? c.site.homes;
      const jobs = use === 'offices' || use === 'mixed' ? t.jobs ?? c.site.jobs : 0;
      const people = homes * T.perHome + jobs;
      const build = C.buildDaysOf(use, c.site.zone, { homes, jobs });
      const name = t.name ?? c.site.name;
      // site {lon, lat}: the arc's own site (it may be empty land); the contract still measures the neighbourhood
      const at = t.site ? { lon: t.site.lon, lat: t.site.lat, zone: C.developments.zoneOf(t.site.lon, t.site.lat) } : {};
      return { c: { ...c, key: undefined, title: `${t.firm ?? c.site.firm}: ${name}`, issuer: t.issuer ?? c.issuer,
        site: { ...c.site, ...at, use, homes, jobs, name, firm: t.firm ?? c.site.firm, cost: build.cost }, people },
        start: c.start, target: c.target, vars: { people, homes, jobs }, gapOf: (target) => target * people, share: true,
        deadline: Math.ceil((7 + build.days) / 7) + T.afterOpen, difficulty: c.difficulty };
    }
    if (t.family === 'partner') { // build on a line near a station in the area
      const zs = new Set(this.zonesOf(A[t.area] ?? []));
      const taken = new Set([...C.board, ...C.held].filter((c) => c.family === 'partner').map((c) => c.stations[0]));
      const cands = C.offerPartner().filter((c) => !taken.has(c.stations[0]) && (!t.line || c.line === t.line) && (!zs.size || zs.has(C.developments.zoneOf(c.points[0][0], c.points[0][1]))));
      if (!cands.length) return null;
      const c = C.pick(cands);
      const homes = t.homes ?? c.homes;
      return { c: { ...c, homes }, start: 0, target: c.target, vars: { homes }, gapOf: () => homes, deadline: c.deadline, difficulty: c.difficulty };
    }
    if (t.family === 'link') { // a street through the arc's site: its ends, then its own developments to pass
      const ids = new Set(this.state[id].history.flatMap((h) => h.contracts.map((x) => x.id)));
      const devs = C.developments.list.filter((x) => ids.has(x.contract)).map((x) => ({ name: x.name, lon: x.lon, lat: x.lat, r: LINK.placeM }));
      const ends = (t.ends ?? []).map((e) => ({ ...e, r: e.r ?? LINK.endM, join: true }));
      const places = [...ends, ...devs, ...(t.via ?? []).map((v) => ({ ...v, r: v.r ?? LINK.placeM }))];
      if (places.length < 2) return null;
      // Its typical length: from the first end, the nearest place each time, then the last end; corners on top.
      const m = (a, b) => Math.hypot((a.lon - b.lon) * C.kx, (a.lat - b.lat) * C.ky);
      let at = ends[0] ?? places[0];
      const left = places.filter((p) => p !== at && p !== ends[1]);
      let len = 0;
      while (left.length) {
        const k = left.reduce((bi, p, i) => (m(at, p) < m(at, left[bi]) ? i : bi), 0);
        len += m(at, left[k]);
        at = left.splice(k, 1)[0];
      }
      if (ends[1]) len += m(at, ends[1]);
      const cost = (len / 1000) * LINK.detour * STREET_KINDS.collector.perKm * LINK.margin;
      return { c: { family: 'link', issuer: t.issuer ?? 'drivers', places, title: t.title ?? `Streets for ${C.nb[A[t.area ?? Object.keys(A)[0]][0]].name}` },
        start: 0, target: 1, gapOf: () => cost, vars: {}, difficulty: t.difficulty ?? 2 };
    }
    if (t.family === 'coverage' && t.sites) { // the arc's own developments (homes and jobs) near frequent service
      const ids = new Set(this.state[id].history.flatMap((h) => h.contracts.map((x) => x.id)));
      const sites = C.developments.list.filter((x) => ids.has(x.contract)).map((x) => ({ name: x.name, lon: x.lon, lat: x.lat,
        people: Math.round(x.homes * DEVS.connect.perHome + x.jobs) }));
      if (!sites.length) return null;
      const all = sites.reduce((a, x) => a + x.people, 0);
      const c = { family: 'coverage', sites, area: A[t.area][0], issuer: 'community', title: `Frequent service at ${sites.map((x) => x.name).join(' and ')}` };
      const now = C.coverageFor(c);
      return { c, start: now, target: 100, per: all / 100, vars: { people: all }, difficulty: 2 };
    }
    if (t.family === 'coverage') {
      const n = A[t.area].reduce((a, b) => (C.nb[b].residents > C.nb[a].residents ? b : a));
      const now = C.coveragePct(n);
      const a = C.nb[n];
      return { c: { family: 'coverage', area: n, issuer: 'community', title: `Frequent service in ${a.name}` }, start: now,
        target: Math.min(95, FN.ceil(now + Math.max(15, (100 - now) * 0.4), 5)), per: a.residents / 100, vars: people([n]),
        difficulty: 2 };
    }
    if (t.family === 'share') {
      const n = A[t.area].reduce((a, b) => (d.destAll[b] > d.destAll[a] ? b : a));
      if (!d.destAll[n]) return null;
      const now = d.destTransit[n] / d.destAll[n];
      return { c: { family: 'share', area: n, issuer: 'employers', title: `Transit to ${C.nb[n].name}`, trips: d.destAll[n] }, start: now,
        target: now + 0.08, share: true, per: d.destAll[n], vars: { trips: d.destAll[n], ...people([n]) }, difficulty: 3 };
    }
    console.warn(`Arcs: no template for family ${t.family}`);
    return null;
  }

  // ---------------- outcomes (from the contracts)

  // A contract of an arc ended: completed, failed or abandoned (finish), expired on the board, or withdrawn (its
  // rival was taken).
  resolved(c, outcome) {
    const s = this.state[c.arc];
    const h = s?.history.at(-1);
    const e = h?.contracts.find((x) => x.id === c.id);
    if (!e || s.status !== 'active') return;
    e.outcome = outcome === 'completed' ? (this.closed(c) >= ARCS.strong ? 'strong' : 'met') : outcome;
    this.save(); // (at once: the contracts are saved as they end, and a reload before the weekly check lost this)
    if (h.contracts.some((x) => x.outcome === null)) return;
    const graded = h.contracts.filter((x) => x.outcome !== 'withdrawn');
    // Nothing taken from the arc's first offer: it goes dormant.
    if (s.history.length === 1 && graded.every((x) => x.outcome === 'expired')) {
      Object.assign(s, { status: 'dormant', dormantFor: ARCS.dormantChecks, step: undefined });
      s.history = [];
      this.say(c.arc, 'dormant');
      this.save();
      return;
    }
    // A step of roles (Downsview's housing and jobs): its branch is the roles met (all of them: 'mixed'), its
    // grade the best; otherwise the grade is the worst contract's.
    if (h.contracts.some((x) => x.role)) {
      const roles = new Set(h.contracts.filter((x) => x.role).map((x) => x.role));
      const met = new Set(graded.filter((x) => x.role && this.gradeOf(x.outcome) !== 'poor').map((x) => x.role));
      const branch = !met.size ? 'poor' : met.size === roles.size && roles.size > 1 ? 'mixed' : [...met][0];
      const best = graded.reduce((a, x) => (RANK[this.gradeOf(x.outcome)] > RANK[a] ? this.gradeOf(x.outcome) : a), 'poor');
      this.grade(c.arc, best, branch);
      return;
    }
    const g = graded.reduce((a, x) => (RANK[this.gradeOf(x.outcome)] < RANK[a] ? this.gradeOf(x.outcome) : a), 'strong');
    this.grade(c.arc, g);
  }

  gradeOf(outcome) { return outcome === 'strong' || outcome === 'met' ? outcome : 'poor'; }

  // A step's contracts that ended without the arc hearing (arcs and contracts are saved apart): told again from the
  // contracts' own record, on load and at each weekly check. One no longer kept anywhere has expired (else its
  // story would wait for it for good).
  catchUp() {
    for (const [arc, s] of Object.entries(this.state)) {
      if (s.status !== 'active') continue;
      const h = s.history.at(-1);
      for (const e of h?.contracts ?? []) {
        if (e.outcome !== null) continue;
        const c = this.C.done.find((x) => x.id === e.id);
        if (c) this.resolved(c, c.status === 'completed' ? 'completed' : c.why === 'abandoned' ? 'abandoned' : 'failed');
        else if (![...this.C.board, ...this.C.held].some((x) => x.id === e.id)) this.resolved({ arc, id: e.id }, 'expired');
        if (s.status !== 'active' || s.history.at(-1) !== h) break; // graded: the next step has begun
      }
    }
  }

  // How much of the gap from start to target a completed contract closed over the days it held (1 = the target).
  closed(c) {
    const span = c.target - c.start;
    const vals = (c.history ?? []).slice(-holdOf(c)).filter((v) => v !== null);
    if (!span || !vals.length || (!c.lower && span < 0)) return 1; // (a commute's target that came down past its start)
    return (vals.reduce((a, b) => a + b, 0) / vals.length - c.start) / span;
  }

  // branch: a step of roles' outcome (housing, jobs, mixed or poor); it picks the next step and the finale's kind.
  grade(id, g, branch) {
    const s = this.state[id];
    const h = s.history.at(-1);
    h.grade = g;
    if (branch) { h.branch = branch; if (branch !== 'poor') s.branch = branch; }
    this.say(id, branch ? `${s.step}.${branch}` : `${s.step}.${g}`);
    const nexts = this.defs.get(id).steps[s.step].next ?? {};
    const next = (branch && branch in nexts ? nexts[branch] : g !== 'poor' && s.branch && s.branch in nexts ? nexts[s.branch] : nexts[g]) ?? null;
    if (next === null) this.finale(id);
    else {
      s.step = next;
      this.begin(id);
    }
    this.save();
    this.C.onChange?.();
  }

  // The finale: the lead issuer's boost (bigger for a strong arc), and the district recorded (part 3 draws it).
  finale(id) {
    const def = this.defs.get(id);
    const s = this.state[id];
    const strongs = s.history.filter((h) => h.grade === 'strong').length;
    const grade = strongs * 2 > s.history.length ? 'strong' : 'recovered';
    Object.assign(s, { status: 'done', step: undefined, finished: this.C.checks, grade });
    const F = { ...def.finale, ...(def.finale?.byBranch?.[s.branch] ?? {}) }; // the finale of the branch taken
    for (const [issuer, d] of Object.entries((grade === 'strong' && F.strongStanding) || F.standing || {})) {
      this.C.adjust(issuer, d, `${def.title} is finished${grade === 'strong' ? ', and strong' : ''}`, { arc: id, tone: 'good' });
    }
    // Where its skyline rises: the finale's site, else the middle of its home area.
    const site = F.site ?? (() => {
      const zs = this.zonesOf(this.home(id));
      const z = this.C.zones;
      return { lon: zs.reduce((a, q) => a + z.lon[q], 0) / zs.length, lat: zs.reduce((a, q) => a + z.lat[q], 0) / zs.length };
    })();
    const district = { arc: id, landmark: F.landmark ?? def.title, grade, check: this.C.checks, lon: site.lon, lat: site.lat,
      use: F.use ?? 'mixed', branch: s.branch, since: s.startDay ?? 0 }; // since: the day it began (before/after)
    this.districts.push(district);
    this.say(id, s.branch && def.messages?.[`finale.${s.branch}`] ? `finale.${s.branch}` : 'finale');
    this.onFinale?.(district, def, F); // the skyline is built (main.js), and the label drawn
  }

  // A character's line, if the arc has one for this moment: into the inbox, and told as news (a toast).
  say(id, key) {
    const m = this.defs.get(id).messages?.[key];
    if (!m) return;
    this.inbox.unshift({ arc: id, who: m.who, text: m.text, check: this.C.checks, day: this.C.day });
    this.inbox.length = Math.min(this.inbox.length, ARCS.inbox);
    const p = this.speaker(id, m.who);
    this.C.note(m.text, p.issuer, 0, { arc: id, who: m.who, speaker: p.name });
  }

  // A rail project attached to an arc's contract: its characters' lines on the grade (<step>.tunnel when at least
  // half is underground, else <step>.surface), once each.
  lineGrade(c, tunnelShare) {
    const key = `${c.arcStep}.${tunnelShare >= 0.5 ? 'tunnel' : 'surface'}`;
    if (c.gradeSaid === key || !this.defs.get(c.arc)?.messages?.[key]) return;
    c.gradeSaid = key;
    this.say(c.arc, key);
    this.save();
  }

  speaker(id, who) {
    const def = this.defs.get(id);
    return speaker(def, who, this.C.nb[this.home(id)[0]]?.name);
  }

  // Arcs a finished arc makes possible, by title (those not written yet are left out).
  opens(id) { return (this.defs.get(id).finale?.opens ?? []).filter((a) => this.defs.has(a)).map((a) => this.defs.get(a).title); }

  get unread() { return Math.max(0, this.inbox.length - this.read); }
  markRead() { if (this.read !== this.inbox.length) { this.read = this.inbox.length; this.save(); } }
}
