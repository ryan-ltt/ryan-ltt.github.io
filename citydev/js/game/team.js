// The in-house team (SPEC §6.9, the Agency tab): keeping knowledge in-house cuts construction cost and time.
//
// Each discipline has 0–5 steps of staff (a step ≈ 50 people) and an experience (0–1, the staff's average). A
// discipline's effect = its share × steps/5 × experience. Experience grows only while the staff work on a project
// (tunnelling: on tunnelled work), filling in about two years; new hires join with none. A discipline idle for
// more than a season loses a step each season. Saved in the browser (`citydev.team.v1`).

import { store } from './store.js';

const KEY = 'citydev.team.v1';

export const DISCIPLINES = [
  { id: 'planning', name: 'Planning & design', cost: 0.1, time: 0.1, note: 'Fewer redesigns and change orders' },
  { id: 'engineering', name: 'Engineering', cost: 0.2, time: 0, note: 'Standard designs reused from project to project' },
  { id: 'pm', name: 'Project management', cost: 0.1, time: 0.2, note: 'Fewer delays and overruns' },
  { id: 'tunnelling', name: 'Tunnelling', cost: 0.1, time: 0, note: 'Tunnelled work only', tunnel: true },
];

export const TEAM = {
  maxSteps: 5,
  stepPeople: 50,
  stepYear: 10e6, // salaries a year per step
  fillDays: 56, // days of work from no experience to full (two years)
  idleDays: 7, // a season without work is free; each season after costs a step
};

// Cost and time cuts for a phase of work whose cost is `tunnel` (0–1) tunnelled.
export function cutsFor(effects, tunnel = 0) {
  let cost = 0;
  let time = 0;
  for (const d of DISCIPLINES) {
    const e = effects[d.id] ?? 0;
    cost += d.cost * e * (d.tunnel ? tunnel : 1);
    time += d.time * e;
  }
  return { cost, time };
}

export class Team {
  constructor() {
    this.staff = Object.fromEntries(DISCIPLINES.map((d) => [d.id, { steps: 0, exp: 0, idle: 0 }]));
    this.saved = 0; // construction money saved so far
    try {
      const s = JSON.parse(store.getItem(KEY) || 'null');
      if (s) {
        for (const d of DISCIPLINES) Object.assign(this.staff[d.id], s.staff?.[d.id]);
        this.saved = s.saved ?? 0;
      }
    } catch (e) {
      console.warn('Could not read the saved team', e);
    }
  }

  save() {
    store.setItem(KEY, JSON.stringify({ staff: this.staff, saved: this.saved }));
  }

  // Each discipline's effect now (0–1 of its share).
  effects() {
    return Object.fromEntries(DISCIPLINES.map((d) => {
      const s = this.staff[d.id];
      return [d.id, (s.steps / TEAM.maxSteps) * s.exp];
    }));
  }

  cuts(tunnel = 0) {
    return cutsFor(this.effects(), tunnel);
  }

  get steps() {
    return Object.values(this.staff).reduce((t, s) => t + s.steps, 0);
  }

  get salaryYear() {
    return this.steps * TEAM.stepYear;
  }

  // Add (+1) or cut (−1) a step: new hires bring no experience; those who leave take theirs.
  hire(id, delta) {
    const s = this.staff[id];
    const n = Math.max(0, Math.min(TEAM.maxSteps, s.steps + delta));
    if (n === s.steps) return false;
    if (n > s.steps) s.exp = (s.exp * s.steps) / n;
    s.steps = n;
    if (!n) { s.exp = 0; s.idle = 0; }
    this.save();
    return true;
  }

  // A day: work = {any (a project was worked on today), tunnel (some of it tunnelled)}. Returns notes.
  day(work) {
    const left = [];
    for (const d of DISCIPLINES) {
      const s = this.staff[d.id];
      if (!s.steps) continue;
      if (d.tunnel ? work.tunnel : work.any) {
        s.exp = Math.min(1, s.exp + 1 / TEAM.fillDays);
        s.idle = 0;
        continue;
      }
      s.idle++;
      if (s.idle > TEAM.idleDays && s.idle % TEAM.idleDays === 1) {
        s.steps--;
        if (!s.steps) s.exp = 0;
        left.push(d.name);
      }
    }
    this.save();
    return left.length ? [`No work for the in-house team for over a season: ${TEAM.stepPeople} staff each left ${left.join(', ')}, taking their experience with them.`] : [];
  }
}
