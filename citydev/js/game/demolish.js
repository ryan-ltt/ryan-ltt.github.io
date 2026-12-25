// Buildings you demolish (M7 stage 7): bought at once, then torn down over a few days. Their people move to homes and work
// nearby (sim/growth.js demolish), and the land becomes a green space or is cleared, which developers build on. A new street
// takes the buildings in its way too (its plan's `takes`), when it opens.
//
// One: {id: 'X3', name, bld: [the city's buildings, by their id on the map], sim: [the simulation's buildings in them],
// devs: [developments], rings: [their land, [lon, lat] rings], area?: the ring you drew, land: 'green' | 'clear' | 'street', lon,
// lat, zone, m2, res, jobs (real people), cost, days, worked, done, day (when it began), full? (no room left to build on it)}.

import { store } from './store.js';

const KEY = 'citydev.demolish.v1';
export const DEMOLISH = {
  perM2: 5000, min: 2e5, // what a building costs to buy and tear down: a square metre of floor, and at least
  setupDays: 3, perDay: 20, maxDays: 14, // a day for every 20 buildings
  res: 100, maxRes: 10, jobs: 200, maxJobs: 5, // residents a point of Community standing, jobs a point of Employers'
  perHa: 1, maxGreen: 3, // Community standing for a green space
  yard: 4, // an area drawn counts up to this many times what its buildings stand on (not the open land round a shed)
  siteM2: 600, // cleared land this big gets built on
};
export const buildingPrice = (floor) => Math.round(Math.max(DEMOLISH.min, floor * DEMOLISH.perM2) / 1e5) * 1e5;
export const demolishDays = (n) => Math.min(DEMOLISH.maxDays, DEMOLISH.setupDays + Math.floor(n / DEMOLISH.perDay));
export function demolishStanding({ res, jobs, m2, land }) {
  const D = DEMOLISH;
  const r1 = (x) => Math.round(x * 10) / 10;
  return { community: r1((land === 'green' ? Math.min(D.maxGreen, (m2 / 1e4) * D.perHa) : 0) - Math.min(D.maxRes, res / D.res)),
    employers: r1(-Math.min(D.maxJobs, jobs / D.jobs)) };
}
export const inTheWay = (t) => [`${t.n.toLocaleString('en-CA')} building${t.n === 1 ? '' : 's'}`, t.res && `${t.res.toLocaleString('en-CA')} residents`,
  t.jobs && `${t.jobs.toLocaleString('en-CA')} jobs`].filter(Boolean).join(', ');

export class Demolitions {
  constructor() {
    this.list = [];
    this.next = 1;
    try {
      const s = JSON.parse(store.getItem(KEY) || 'null');
      if (s?.version === 1) { this.list = s.list; this.next = s.next; }
    } catch (e) {
      console.warn('Could not read the saved demolitions', e);
    }
  }

  save() { store.setItem(KEY, JSON.stringify({ version: 1, list: this.list, next: this.next })); }

  get(id) { return this.list.find((x) => x.id === id); }

  add(x) {
    const d = { id: `X${this.next++}`, worked: 0, done: false, ...x };
    this.list.push(d);
    this.save();
    return d;
  }

  // Everything bought: {bld, devs} as sets (the city's buildings by map id, developments by id).
  taken() {
    return { bld: new Set(this.list.flatMap((x) => x.bld)), devs: new Set(this.list.flatMap((x) => x.devs)) };
  }

  // A day's work: the ones finished today.
  day() {
    const out = [];
    for (const x of this.list) if (!x.done && ++x.worked >= x.days) { x.done = true; out.push(x); }
    if (this.list.some((x) => !x.done) || out.length) this.save();
    return out;
  }

  // For the worker (growth.js demolish).
  forSim(list = this.list) {
    return list.filter((x) => x.done).map(({ id, sim, devs, area, zone, land, m2 }) => ({ id, sim, devs, ring: area ?? null, zone, park: land === 'green' ? Math.min(3, m2 / 1e4) : 0 }));
  }

  // The simulation's buildings that are gone.
  goneSim() { return new Set(this.list.filter((x) => x.done).flatMap((x) => x.sim)); }

  // Land nothing is built on: green spaces, and demolitions going on ([ring]).
  kept() { return this.list.filter((x) => (x.land === 'green' || !x.done) && x.land !== 'street').flatMap((x) => (x.area ? [x.area] : x.rings)); }

  // Cleared land with room to build on.
  sites() { return this.list.filter((x) => x.done && x.land === 'clear' && !x.full && x.m2 >= DEMOLISH.siteM2); }
}
