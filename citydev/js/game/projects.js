// Construction (SPEC §12.3 stage 2): a plan started as a project.
//
// A project lives on its plan (`plan.project`, saved with the plans): {order, cuts (metres along a line plan where
// one phase ends and the next begins, at stations), phase, worked (share of the phase done, 0–1), spent, saved (by
// the in-house team), paused,
// stalled, age (days since it started), due (Community standing owed this week), built, busId (a replacement bus
// running while it closes track)}.
//
// Phases are built one after another, each with its own site setup. Each game day (at midnight) a working phase
// does 1 ÷ days of its work and pays that share of its cost, both cut by the in-house team (team.js) as it is that
// day; if cash and credit can't cover it, the work stalls until they can.
// Pausing stops the spending and the work, but the sites stay: road lanes stay closed, closed track stays
// closed, and the Community still minds. Work in progress lives as long as the clock is not saved (M9): the
// days of work are counted, not dates.

import { RAIL_MODES, SETUP_DAYS } from './railplan.js';
import { SEASONS, dateOf } from '../sim/calendar.js';

export const WORKS = {
  laneM: 40, // road arcs this close to open-air work lose capacity…
  boxM: 120, // …and this close to a station box or portal
  laneFactor: 0.5, // one lane of two
  sampleM: 50, // open-air work sampled this often, for the roads and standing
  // Community standing a week (SPEC §12.3): open-air work in dense areas, station boxes in dense areas, a closed
  // stretch of line with no replacement bus. A project costs at most `cap` a week.
  perDenseKm: -0.5,
  perDenseBox: -0.2,
  closure: -1,
  cap: -3,
};

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

// The phases of a line plan, split at `cuts` (metres at stations): [{p, a, b, from, to, km, stations, cost, days,
// workDays}]. A station at a cut ends the phase before it.
export function linePhases(plan, ev, cuts = []) {
  const M = RAIL_MODES[plan.mode];
  const N = ev.m.length;
  const L = ev.m[N - 1];
  const bounds = [0, ...[...cuts].filter((c) => c > 0 && c < L).sort((x, y) => x - y), L];
  const phases = bounds.slice(0, -1).map((a, p) => ({ p, a, b: bounds[p + 1], km: { surface: 0, elevated: 0, tunnel: 0 },
    stations: [], cost: 0, portals: 0 }));
  const at = (m) => {
    let p = 0;
    while (p < phases.length - 1 && m > phases[p].b + 0.5) p++;
    return phases[p];
  };
  for (let i = 0; i < N - 1; i++) {
    const ph = at((ev.m[i] + ev.m[i + 1]) / 2);
    ph.km[ev.grade[i]] += (ev.m[i + 1] - ev.m[i]) / 1000;
    ph.cost += ev.segCost[i];
  }
  for (const s of ev.stations) {
    if (s.terminal) continue;
    const ph = at(s.m);
    ph.cost += s.cost;
    ph.stations.push(s);
  }
  for (const m of ev.portalsAt) {
    const ph = at(m);
    ph.cost += M.portal;
    ph.portals++;
  }
  const nameAt = (m) => ev.stations.reduce((best, s) => (Math.abs(s.m - m) < Math.abs(best.m - m) ? s : best), ev.stations[0])?.name ?? '';
  for (const ph of phases) {
    ph.from = nameAt(ph.a);
    ph.to = nameAt(ph.b);
    ph.days = SETUP_DAYS + Object.entries(ph.km).reduce((t, [g, km]) => t + km * M.daysPerKm[g], 0)
      + sum(ph.stations.map((s) => M.daysPerStation[s.grade]));
    ph.workDays = Math.max(1, Math.ceil(ph.days));
    const km = ph.km.surface + ph.km.elevated + ph.km.tunnel;
    ph.tunnel = km ? ph.km.tunnel / km : 0; // share of the work tunnelled, for the tunnelling team
  }
  return phases;
}

// A change is one phase.
export const changePhases = (ev, name, tunnel = 0) => [{ p: 0, from: name, to: '', cost: ev.cost, days: ev.days,
  workDays: Math.max(1, Math.ceil(ev.days)), tunnel }];

// A phase as the team would build it now: {cost, days} (days may be fractional), with cuts {cost, time}, which leave alone what buys
// buildings in its way (land).
export const withTeam = (ph, cuts) => ({ cost: ph.cost - (ph.cost - (ph.land ?? 0)) * cuts.cost, days: Math.max(1, ph.workDays * (1 - cuts.time)) });

// Where a phase is being built: {hatch: [[lon, lat]…] lines to draw, open: [lon, lat] points of open-air work
// every sampleM, boxes: [lon, lat] station boxes and portals}.
export function lineSites(ev, ph) {
  const hatch = [];
  const open = [];
  const boxes = [];
  let run = null;
  let last = -Infinity;
  for (let i = 0; i < ev.m.length; i++) {
    const inside = ev.m[i] >= ph.a - 0.5 && ev.m[i] <= ph.b + 0.5;
    if (inside) (run ??= []).push(ev.ll[i]);
    else if (run) { hatch.push(run); run = null; }
    if (inside && ev.grade[Math.min(i, ev.grade.length - 1)] !== 'tunnel' && ev.m[i] - last >= WORKS.sampleM) {
      open.push(ev.ll[i]);
      last = ev.m[i];
    }
  }
  if (run && run.length > 1) hatch.push(run);
  for (const s of ph.stations) boxes.push([s.lon, s.lat]);
  for (const m of ev.portalsAt) {
    if (m < ph.a - 0.5 || m > ph.b + 0.5) continue;
    let i = 0;
    while (i < ev.m.length - 1 && ev.m[i] < m) i++;
    boxes.push(ev.ll[i]);
  }
  return { hatch, open, boxes };
}

export function changeSites(ev, stretches) {
  const units = stretches.units;
  const hatch = [];
  const open = [];
  for (const { u, open: air } of ev.work) {
    const x = units[u];
    hatch.push(x.coords);
    if (!air) continue;
    const at = stretches[x.k].at;
    for (let m = x.m0; m <= x.m1; m += WORKS.sampleM) open.push(at(m));
  }
  return { hatch, open, boxes: ev.boxes };
}

// Standing a week for a project's sites (negative), with `density(lon, lat)` people per km².
export function weeklyStanding(sites, density, closedRuns = 0) {
  const f = (p) => Math.min(1, Math.max(0, (density(p[0], p[1]) - 1000) / 2500)); // as the dense-area premium
  const km = sum(sites.open.map(f)) * (WORKS.sampleM / 1000);
  const boxes = sum(sites.boxes.map(f));
  return Math.max(WORKS.cap, km * WORKS.perDenseKm + boxes * WORKS.perDenseBox + closedRuns * WORKS.closure);
}

// "Summer, year 2"
export const seasonOf = (day) => {
  const d = dateOf(day * 1440);
  return `${SEASONS[d.season]}, year ${d.year}`;
};

// Days of work left on a project, and when each phase would finish from `today` if the money keeps coming.
// When each phase should be done, at the team's pace now (cutsOf(ph) → {cost, time}).
export function schedule(project, phases, today, cutsOf) {
  let t = today;
  return phases.map((ph, p) => {
    if (p < project.phase || project.built) return { done: true, day: null };
    const d = withTeam(ph, cutsOf(ph)).days;
    t += Math.ceil(p === project.phase ? d * (1 - project.worked) - 1e-9 : d);
    return { done: false, day: t };
  });
}

// One day of work on every project (at midnight, after the day is booked). `api`: {phasesOf(plan), finance,
// note(text), adjust(delta, why), standingOf(plan) (this week's, negative), cutsOf(ph) (the team's), onPhase(plan,
// phase), onBuilt(plan)}. Projects are paid in the order they were started. Returns what the team worked on:
// {any, tunnel}.
export function workDay(plans, api) {
  const work = { any: false, tunnel: false };
  const started = plans.filter((p) => p.project && !p.project.built).sort((a, b) => a.project.order - b.project.order);
  for (const plan of started) {
    const pr = plan.project;
    const name = api.nameOf(plan);
    pr.age++;
    pr.due += api.standingOf(plan) / 7;
    if (pr.age % 7 === 0 && pr.due <= -0.05) {
      api.adjust(Math.round(pr.due * 10) / 10, `Construction disruption: ${name}`);
      pr.due = 0;
    }
    if (pr.paused) continue;
    const phases = api.phasesOf(plan);
    const ph = phases[pr.phase];
    const cuts = api.cutsOf(ph);
    const team = withTeam(ph, cuts);
    const share = Math.min(1 / team.days, 1 - pr.worked);
    const daily = team.cost * share;
    if (!api.finance.build(daily)) {
      if (!pr.stalled) api.note(`Work on ${name} stopped: not enough money for a day's work (${api.money(daily)}).`);
      pr.stalled = true;
      continue;
    }
    if (pr.stalled) api.note(`Work on ${name} resumed.`);
    pr.stalled = false;
    pr.spent += daily;
    pr.saved = (pr.saved ?? 0) + ph.cost * share - daily;
    api.saved(ph.cost * share - daily);
    pr.worked += share;
    work.any = true;
    if (ph.tunnel > 0) work.tunnel = true;
    if (pr.worked < 1 - 1e-9) continue;
    pr.worked = 0;
    if (pr.phase < phases.length - 1) {
      pr.phase++;
      api.onPhase(plan, ph, phases.length);
    } else {
      pr.built = true;
      api.onBuilt(plan);
    }
  }
  return work;
}
