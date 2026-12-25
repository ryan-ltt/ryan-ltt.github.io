// Pricing areas (SPEC §6.7, M7 stage 6): congestion charges and parking levies on areas you draw. The worker makes
// drivers pay (roads.js tollArcs, travel.js), the books take the income (finance.js), and standing follows the price and how
// many it reaches (STANDING.pricing). Saved in the browser (`citydev.pricing.v1`).

import { store } from './store.js';
import { STANDING } from './contractdata.js';

const KEY = 'citydev.pricing.v1';

export const PRICING = {
  charge: { label: 'Congestion charge', price: 10, min: 1, max: 30,
    setup: 20e6, perRoad: 0.5e6, // cameras and accounts; each road into the area
    year: 10e6, roadYear: 0.1e6 }, // running it
  levy: { label: 'Parking levy', price: 10, min: 1, max: 40, setup: 2e6, perRoad: 0, year: 3e6, roadYear: 0 },
};
// Days a year (365/28 of the game's) each charge is in force; a levy is every day, and most of its cars are weekday ones.
export const DAYS_YEAR = { peaks: 261, days: 261, daily: 365, levy: 300 };
const PERIODS_ON = { peaks: [0, 2], days: [0, 1, 2], daily: [0, 1, 2] };

// Vehicles driving in while a charge is on, a weekday, from the worker's 'areaCount' (null: not counted yet).
export function entering(count, hours) {
  if (!count) return null;
  const on = PERIODS_ON[hours].map((p) => count.enter[p]);
  return on.includes(null) ? null : on.reduce((a, b) => a + b, 0);
}
// What an area would take in a year if everyone kept driving (more than it will: some stop).
export function mostYear(a, count) {
  if (!count) return null;
  if (a.type === 'levy') return a.price * (count.work + count.other / 3) * DAYS_YEAR.levy;
  const n = entering(count, a.hours);
  return n === null ? null : a.price * n * DAYS_YEAR[a.hours];
}
const cut = (x) => Math.trunc(+(x * 10).toFixed(6)) / 10;
// The standing an area at its price costs and earns: {drivers, community}. reach: vehicles (or cars parked) a weekday when it was drawn.
export function standingOf(a) {
  const S = STANDING.pricing;
  const f = Math.min(1, a.reach / S.reach) * a.price;
  return Object.fromEntries(Object.entries(S[a.type]).map(([who, per]) => [who, cut(Math.max(-S.max, Math.min(S.max, per * f)))]));
}

export class Pricing {
  constructor() {
    this.list = []; // [{id, type, name, ring, price, hours, roads, reach, before: areaCount's, day}]
    this.next = 1;
    try {
      const s = JSON.parse(store.getItem(KEY) || 'null');
      if (s) Object.assign(this, { list: s.list, next: s.next });
    } catch (e) {
      console.warn('Could not read the saved pricing areas', e);
    }
  }

  save() {
    try {
      store.setItem(KEY, JSON.stringify({ version: 1, list: this.list, next: this.next }));
    } catch (e) {
      console.warn('Could not save the pricing areas', e);
    }
  }

  get(id) { return this.list.find((a) => a.id === id); }

  // For the worker.
  forSim() { return this.list.map(({ id, type, ring, price, hours }) => ({ id, type, ring, price, hours })); }

  // What making area a (or changing `was` into it) costs now, and running it a year.
  static cost(a, was = null) {
    const P = PRICING[a.type];
    const moved = !was || JSON.stringify(was.ring) !== JSON.stringify(a.ring);
    return { now: (was ? 0 : P.setup) + (moved ? P.perRoad * a.roads : 0), year: P.year + P.roadYear * a.roads };
  }

  get yearCost() { return this.list.reduce((t, a) => t + Pricing.cost(a).year, 0); }

  // Put in area a (paid for): new, or in place of the one with its id. Returns {area, standing: what changes for each issuer}.
  set(a) {
    const was = a.id ? this.get(a.id) : null;
    const area = { ...a, id: a.id ?? `A${this.next++}` };
    if (was) this.list[this.list.indexOf(was)] = area; else this.list.push(area);
    this.save();
    return { area, standing: diff(standingOf(area), was && standingOf(was)) };
  }

  remove(id) {
    const was = this.get(id);
    this.list = this.list.filter((a) => a !== was);
    this.save();
    return { area: was, standing: diff({ drivers: 0, community: 0 }, standingOf(was)) };
  }
}
const diff = (now, was) => Object.fromEntries(Object.entries(now).map(([k, v]) => [k, Math.round((v - (was?.[k] ?? 0)) * 10) / 10]));
