// Bike share (SPEC §6.7, M7 stage 5): Bike Share Toronto's stations (data/toronto/bikeshare.json), yours to run from the
// first day, with those you add, resize and remove. The worker rides them (travel.js setBikeShare); the books take their
// rides and running costs (finance.js). Saved in the browser (`citydev.bikeshare.v1`): only what differs from the city's.

import { store } from './store.js';

const KEY = 'citydev.bikeshare.v1';

export const SHARE = {
  station: 25e3, // a new station (panels, terminal, map), and each dock with its share of the bikes
  dock: 2e3,
  dockYear: 1000, // running it a year, per dock: vans, repairs, staff (2025: $20M for 20,900 docks)
  docks: 19, // a new station's, until changed; in steps, within limits
  step: 4,
  min: 7,
  max: 59,
  apartM: 60, // between stations
};

export class BikeShare {
  constructor() {
    this.base = []; // the city's: [{id, name, lon, lat, docks}]
    this.added = []; // yours, alike
    this.docksOf = {}; // docks at the city's stations you changed (0: removed), by id
    this.next = 1;
    this.use = new Map(); // id → {rides, missed} on the last whole day (or today, on the first)
    try {
      const saved = JSON.parse(store.getItem(KEY) || 'null');
      if (saved) Object.assign(this, { added: saved.added, docksOf: saved.docksOf, next: saved.next });
    } catch (e) {
      console.warn('Could not read the saved bike share stations', e);
    }
    this.ready = fetch('data/toronto/bikeshare.json').then((r) => r.json()).then((j) => {
      this.base = j.stations.map(([name, lon, lat, docks], k) => ({ id: `B${k}`, name: name.replace(/\s+/g, ' '), lon, lat, docks }));
    });
  }

  save() {
    try {
      store.setItem(KEY, JSON.stringify({ version: 1, added: this.added, docksOf: this.docksOf, next: this.next }));
    } catch (e) {
      console.warn('Could not save the bike share stations', e);
    }
  }

  // Every station open now.
  get list() {
    return [...this.base.map((s) => (s.id in this.docksOf ? { ...s, docks: this.docksOf[s.id] } : s)), ...this.added].filter((s) => s.docks > 0);
  }

  get docks() { return this.list.reduce((t, s) => t + s.docks, 0); }

  // For the worker.
  forSim() { return this.list.map(({ id, lon, lat, docks }) => ({ id, lon, lat, docks })); }

  // The worker's counts ('shareUse'): rows [id, rides, turned away today, rides, turned away yesterday].
  setUse(rows) {
    const whole = rows.some((r) => r[3]);
    this.use = new Map(rows.map((r) => [r[0], whole ? { rides: r[3], missed: r[4] } : { rides: r[1], missed: r[2] }]));
    this.useDay = whole ? 'yesterday' : 'today';
  }

  // What changes ({added: [{name, lon, lat, docks}], docksOf: {id: docks, 0 to remove}}) come to: {cost, year (running costs
  // more a year), docks, opened, removed, resized}.
  price(ch) {
    const out = { cost: 0, year: 0, docks: 0, opened: ch.added.length, removed: 0, resized: 0 };
    for (const s of ch.added) { out.cost += SHARE.station + SHARE.dock * s.docks; out.docks += s.docks; }
    const now = new Map(this.list.map((s) => [s.id, s.docks]));
    for (const [id, n] of Object.entries(ch.docksOf)) {
      const d = n - now.get(id);
      if (!d) continue;
      if (n) out.resized++; else out.removed++;
      out.cost += Math.max(0, d) * SHARE.dock;
      out.docks += d;
    }
    out.year = out.docks * SHARE.dockYear;
    return out;
  }

  // The changes made (they were paid for).
  apply(ch) {
    for (const [id, n] of Object.entries(ch.docksOf)) {
      const own = this.added.find((s) => s.id === id);
      if (own) own.docks = n; else this.docksOf[id] = n;
    }
    this.added = [...this.added.filter((s) => s.docks > 0), ...ch.added.map((s) => ({ id: `N${this.next++}`, name: s.name, lon: s.lon, lat: s.lat, docks: s.docks }))];
    this.save();
  }
}
