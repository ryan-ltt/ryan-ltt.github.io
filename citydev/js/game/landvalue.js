// Land value (SPEC §6.4, M6 stage 1): every zone's worth, which follows its transit access.
//
// A zone's access (0–1) blends walking distance to a frequent stop, walking distance to a subway, LRT or GO
// station, and the jobs it reaches by transit (counted fully within 30 weighted minutes, fading to none at 75;
// sim/access.js, measured weekly in the worker). Its value is what is built there (homes and jobs at a flat
// worth each) × (base + lift × access), so a zone gains up to ~85% from no access to full access. Values move toward that target over about a game year;
// a station under construction already counts for half a built one in the walking part (anticipation).
//
// Value capture: development charges on the value gained (since you took over) within captureM of stations you
// built, a yearly share booked daily. Tuned so a busy new line's stations earn back roughly a quarter of its cost
// over ten game years. Saved in the browser (`citydev.landvalue.v1`): the value on the day you took over, and now.

import { store } from './store.js';

const KEY = 'citydev.landvalue.v1';

export const LAND = {
  homeValue: 800e3, // property worth per dwelling…
  jobValue: 150e3, // …and per job (offices, shops, workshops)
  weights: { frequent: 0.25, rapid: 0.25, reach: 0.5 },
  frequentM: [400, 800], // full score within the first, none past the second
  rapidM: [500, 1200],
  reachFull: 0.4, // reaching this share of the city's jobs scores full; less scores its square root (4% → 0.32)
  base: 0.7,
  lift: 0.6,
  rampDays: 28, // a game year to settle
  anticipation: 0.5,
  captureM: 800,
  captureRate: 0.04, // a year, of the value gained near stations you built
};

const score = (m, [full, none]) => (m <= full ? 1 : m >= none ? 0 : (none - m) / (none - full));

export class LandValue {
  constructor(zones) {
    this.zones = zones;
    this.nz = zones.lon.length;
    this.kx = zones.hex.kx;
    this.ky = zones.hex.ky;
    this.totalJobs = zones.jobsTotal.reduce((a, b) => a + b, 0);
    this.worth = Float64Array.from(zones.dwellings, (d, z) => d * LAND.homeValue + zones.jobsTotal[z] * LAND.jobValue);
    this.access = null; // the last measurement from the worker
    this.target = null;
    this.v0 = null; // the day you took over
    this.v = null; // now
    try {
      const s = JSON.parse(store.getItem(KEY) || 'null');
      if (s?.v0?.length === this.nz) { this.v0 = Float64Array.from(s.v0, (x) => x * 1e5); this.v = Float64Array.from(s.v, (x) => x * 1e5); }
    } catch (e) {
      console.warn('Could not read the saved land values', e);
    }
  }

  save() {
    const pack = (a) => Array.from(a, (x) => Math.round(x / 1e5)); // in $100k
    store.setItem(KEY, JSON.stringify({ v0: pack(this.v0), v: pack(this.v) }));
  }

  // Each zone's access score parts and total, with stations under construction (planned: [[lon, lat]]) counted
  // for anticipation.
  scores(z, plannedM = Infinity) {
    const a = this.access;
    const frequent = score(a.frequentM[z], LAND.frequentM);
    const rapid = Math.max(score(a.rapidM[z], LAND.rapidM), LAND.anticipation * score(plannedM, LAND.rapidM));
    const reach = Math.sqrt(Math.min(1, a.reach[z] / (LAND.reachFull * this.totalJobs)));
    const W = LAND.weights;
    return { frequent, rapid, reach, total: W.frequent * frequent + W.rapid * rapid + W.reach * reach };
  }

  // A new measurement (worker 'access'); planned: stations under construction [[lon, lat]].
  setAccess(access, planned = []) {
    this.access = access;
    const near = this.nearest(planned);
    this.target = new Float64Array(this.nz);
    for (let z = 0; z < this.nz; z++) this.target[z] = this.worth[z] * (LAND.base + LAND.lift * this.scores(z, near(z)).total);
    if (!this.v0) { this.v0 = this.target.slice(); this.v = this.target.slice(); this.save(); }
  }

  // Zones' homes or jobs changed (developments): their worth, and targets with it.
  refreshWorth() {
    const { zones } = this;
    this.totalJobs = zones.jobsTotal.reduce((a, b) => a + b, 0);
    for (let z = 0; z < this.nz; z++) {
      const w = zones.dwellings[z] * LAND.homeValue + zones.jobsTotal[z] * LAND.jobValue;
      if (this.target) {
        this.target[z] = this.worth[z] > 0 ? (this.target[z] * w) / this.worth[z]
          : w * (LAND.base + LAND.lift * (this.access ? this.scores(z).total : 0));
      }
      this.worth[z] = w;
    }
  }

  // A day: values move a step toward their targets.
  day() {
    if (!this.target) return;
    for (let z = 0; z < this.nz; z++) this.v[z] += (this.target[z] - this.v[z]) / LAND.rampDays;
    this.save();
  }

  change(z) { return this.v0[z] ? this.v[z] / this.v0[z] - 1 : 0; }

  // Metres from each zone to the nearest of some points: (z) → metres.
  nearest(points) {
    const xy = points.map(([lon, lat]) => [lon * this.kx, lat * this.ky]);
    return (z) => {
      const x = this.zones.lon[z] * this.kx;
      const y = this.zones.lat[z] * this.ky;
      let best = Infinity;
      for (const [px, py] of xy) best = Math.min(best, Math.hypot(px - x, py - y));
      return best;
    };
  }

  // Value capture a year from stations you built ([[lon, lat]]): {yearly, zones, gained}.
  capture(stations) {
    if (!this.v || !stations.length) return { yearly: 0, zones: 0, gained: 0 };
    const near = this.nearest(stations);
    let gained = 0;
    let zones = 0;
    for (let z = 0; z < this.nz; z++) {
      if (near(z) > LAND.captureM) continue;
      zones++;
      gained += Math.max(0, this.v[z] - this.v0[z]);
    }
    return { yearly: gained * LAND.captureRate, zones, gained };
  }
}
