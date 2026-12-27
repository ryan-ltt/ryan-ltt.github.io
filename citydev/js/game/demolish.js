// Buildings you demolish (M7 stage 7): bought at once, then torn down over a few days. Their people move to homes and work
// nearby (sim/growth.js demolish), and the land becomes a green space or is cleared, which developers build on. A new street
// takes the buildings in its way too (its plan's `takes`), when it opens.
//
// One: {id: 'X3', name, bld: [the city's buildings, by their id on the map], sim: [the simulation's buildings in them],
// devs: [developments], rings: [their land, [lon, lat] rings], area?: the ring you drew, land: 'green' | 'clear' | 'street', lon,
// lat, zone, m2, res, jobs (real people), cost, days, worked, done, day (when it began), full? (no room left to build on it),
// built? (m² of a green space you built on)}.

import { areaOf, boundsOf, inside } from './shapes.js';
import { store } from './store.js';

const KEY = 'citydev.demolish.v1';
export const DEMOLISH = {
  perM2: 5000, min: 2e5, // what a building costs to buy and tear down: a square metre of floor, and at least
  setupDays: 3, perDay: 20, maxDays: 14, // a day for every 20 buildings
  res: 100, maxRes: 10, jobs: 200, maxJobs: 5, // residents a point of Community standing, jobs a point of Employers'
  perHa: 1, maxGreen: 3, // Community standing for a green space
  lostPerHa: 2, minLost: 0.5, // …and what building on one costs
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
// Community standing lost by building on green spaces (greenUnder's list).
export function greenLost(list) {
  const m2 = list.reduce((a, g) => a + g.m2, 0);
  return m2 ? Math.max(DEMOLISH.minLost, Math.round((m2 / 1e4) * DEMOLISH.lostPerHa * 2) / 2) : 0;
}
// Hectares of park left in a green space.
const parkOf = (x) => (x.land === 'green' ? Math.min(3, Math.max(0, x.m2 - (x.built ?? 0)) / 1e4) : 0);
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
    return list.filter((x) => x.done).map((x) => { const { id, sim, devs, area, zone } = x; return { id, sim, devs, ring: area ?? null, zone, park: parkOf(x) }; });
  }

  // The simulation's buildings that are gone.
  goneSim() { return new Set(this.list.filter((x) => x.done).flatMap((x) => x.sim)); }

  // The finished green spaces under a lot (its ring): [{x, m2 of it covered}].
  greenUnder(lot) {
    const b = boundsOf([lot]);
    const pts = [];
    for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) { const p = [b.x0 + ((b.x1 - b.x0) * (i + 0.5)) / 24, b.y0 + ((b.y1 - b.y0) * (j + 0.5)) / 24]; if (inside(p, lot)) pts.push(p); }
    const out = [];
    for (const x of this.list) {
      if (!x.done || x.land !== 'green') continue;
      const rings = x.area ? [x.area] : x.rings;
      const hit = pts.filter((p) => rings.some((r) => inside(p, r))).length;
      const all = rings.reduce((a, r) => a + areaOf(r), 0);
      if (hit) out.push({ x, m2: Math.min(x.m2, (x.m2 * areaOf(lot) * hit) / pts.length / all) });
    }
    return out;
  }

  // Built on (greenUnder's list): what the worker takes off their parks.
  buildOn(list) {
    const less = list.map(({ x, m2 }) => {
      const was = parkOf(x);
      x.built = (x.built ?? 0) + m2;
      return { id: `${x.id}-${Math.round(x.built)}`, sim: [], devs: [], ring: null, zone: x.zone, park: parkOf(x) - was };
    });
    if (less.length) this.save();
    return less;
  }

  // Land kept free ([ring]): demolitions going on, and (but for what you build yourself) green spaces.
  kept(yours = false) { return this.list.filter((x) => ((x.land === 'green' && !yours) || !x.done) && x.land !== 'street').flatMap((x) => (x.area ? [x.area] : x.rings)); }

  // Cleared land with room to build on.
  sites() { return this.list.filter((x) => x.done && x.land === 'clear' && !x.full && x.m2 >= DEMOLISH.siteM2); }
}
