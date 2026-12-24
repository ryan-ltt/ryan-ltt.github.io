// Developments (SPEC §6.4, M6 stage 2): new homes and workplaces that fill with people over time.
//
// A development has a site, a use (homes, offices, shops, campus, or mixed: homes over shops), a design (its
// form, towers and budget, or the homes and jobs it should hold: designs.js), and the contract or arc behind it
// (`source`; contracts come in stage 4, until then the console test hook `citydev.developments.add`). It is
// announced, built over `buildDays`, then opens and fills a little each day: full in about a game year with top
// transit access (the land value access score), about four years with none.
// The worker moves people in (sim/growth.js) from the running totals sent here: residents and workers as
// agents. Saved in the browser (`citydev.developments.v1`).

import { K } from '../sim/population.js';
import { design, FORMS, formsFor, pickForm } from './designs.js';
import { spacesLost } from './parking.js';

const KEY = 'citydev.developments.v1';

export const DEV = {
  fillDays: [112, 28], // days to fill from empty, at access 0 and at access 1
  carOdds: [1.3, 0.6], // × the zone's census car odds, at access 0 and at access 1 (transit-oriented buildings)
  announceDays: 7, // when none is given
  buildDays: [14, 60], // when none is given: 14 days and a day for every 5 m of height, at most 60
  stationM: 500, // a rapid-transit station within this suits towers
  railM: 60, // a site moved clear of another building keeps this far from track
};
export const USES = {
  homes: { label: 'Homes', homes: true, jobs: false },
  offices: { label: 'Offices', homes: false, jobs: true },
  shops: { label: 'Shops', homes: false, jobs: true },
  campus: { label: 'Campus', homes: false, jobs: true },
  mixed: { label: 'Homes over shops', homes: true, jobs: true },
  school: { label: 'Park and school', homes: false, jobs: true }, // pupils: `seats`; jobs: its staff
  parking: { label: 'Park-and-ride', homes: false, jobs: false }, // yours (M7 stage 6): `spaces`, a daily `fee`
};

const lerp = ([a, b], t) => a + (b - a) * Math.max(0, Math.min(1, t));

// What a design of your own changes in who lives there (development look stage 2b): carF scales the car odds by
// its parking (none: a quarter; one a home or more: as the neighbourhood, at most 1.2×), bikeF the bike odds by its
// bike spaces (none: half; one a home: as the neighbourhood; two: 1.5×), kids how many more children move in than
// the neighbourhood's share (by the share of family-sized homes: 2- and 3-bedrooms and townhouses, 40% as usual).
export const LIVING = { carNone: 0.25, carMost: 1.2, bikeNone: 0.5, bikePer: 0.5, familyUsual: 0.4, kidsPer: 2 };
function livingOf(m) {
  const homes = Math.max(1, m.homes);
  const car = m.cars / homes;
  const bike = m.bikes / homes;
  return {
    carF: Math.min(LIVING.carMost, LIVING.carNone + (1 - LIVING.carNone) * car),
    bikeF: LIVING.bikeNone + LIVING.bikePer * bike,
    kids: Math.max(-0.8, (m.family - LIVING.familyUsual) * LIVING.kidsPer),
  };
}
const ARTERIAL = new Set(['trunk', 'primary', 'secondary']);

// Where a development is in its construction: {stage, rise (0..1 of its height)}. The first 15% of the build
// clears the lot; the rest raises the building.
export function stageOf(d) {
  if (d.state === 'announced') return { stage: 'announced', rise: 0 };
  if (d.state === 'open') return { stage: d.openDays < 2 ? 'complete' : 'open', rise: 1 };
  const demo = Math.max(1, Math.round(d.buildDays * 0.15));
  // The site's days: the first half clearing it, the rest digging the foundations (dig: how far down, 0–1).
  const clear = Math.max(1, Math.round(demo / 2));
  if (d.built < clear) return { stage: 'demolition', rise: 0 };
  if (d.built < demo) return { stage: 'excavation', rise: 0, dig: (d.built - clear + 1) / (demo - clear) };
  return { stage: 'rising', rise: (d.built - demo + 1) / (d.buildDays - demo + 1) };
}

// A development's stage in words.
export function stageText(d) {
  const { stage, rise } = stageOf(d);
  if (stage === 'announced') return `${d.approval ? 'In approval' : 'Announced'}: work starts in ${d.announceDays - d.announced} days`;
  if (stage === 'demolition') return `Clearing the site: opens in ${d.buildDays - d.built} days`;
  if (stage === 'excavation') return `Digging the foundations: opens in ${d.buildDays - d.built} days`;
  if (stage === 'rising') return `Rising, ${Math.round(rise * 100)}%: opens in ${d.buildDays - d.built} days`;
  if (d.use === 'parking') return 'Open';
  return d.occupancy >= 1 ? 'Open and full' : `Open: people moving in, ${Math.round(d.occupancy * 100)}% full`;
}

export class Developments {
  // hooks: {fit(lon, lat) → the street frame (map/developments.js), rapidM(zone) → metres to a rapid station,
  // today() → the game day (kept as `day`: the before/after view hides what began after a day)}.
  constructor(zones, hooks) {
    this.zones = zones;
    this.hooks = hooks;
    this.list = [];
    this.gone = []; // those demolished (game/demolish.js): their people moved in, then out again, after a reload too
    this.next = 1;
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s?.version === 1) { this.list = s.list; this.gone = s.gone ?? []; this.next = s.next; }
    } catch (e) {
      console.warn('Could not read the saved developments', e);
    }
    // The massing is rebuilt from the design (saves keep the design, not the geometry). Homes of open
    // developments count in their zones (residents and jobs come from the worker as people move in).
    for (const d of this.list) {
      d.massing = design({ use: d.use, ...d.brief, seed: d.seed ?? d.id });
      if (d.state === 'open') zones.dwellings[d.zone] += d.homes;
    }
    for (const d of this.gone) d.massing = design({ use: d.use, ...d.brief, seed: d.seed ?? d.id });
  }

  save() {
    const bare = (l) => l.map(({ massing, ...d }) => d);
    localStorage.setItem(KEY, JSON.stringify({ version: 1, list: bare(this.list), gone: bare(this.gone), next: this.next }));
  }

  get(id) { return this.list.find((d) => d.id === id); }

  // The zone whose centre is nearest a point.
  zoneOf(lon, lat) {
    const { zones } = this;
    const kx = zones.hex.kx / zones.hex.ky;
    let best = 0;
    let bestD = Infinity;
    for (let z = 0; z < zones.lon.length; z++) {
      const d = ((zones.lon[z] - lon) * kx) ** 2 + (zones.lat[z] - lat) ** 2;
      if (d < bestD) { best = z; bestD = d; }
    }
    return best;
  }

  // A site's setting, and so the forms that suit it (designs.js): station, arterial or local.
  async site(lon, lat, need) {
    return this.siteOn(await this.hooks.fit(lon, lat, need), lon, lat);
  }

  siteOn(frame, lon, lat) {
    const zone = this.zoneOf(lon, lat);
    const setting = this.hooks.rapidM(zone) <= DEV.stationM ? 'station' : ARTERIAL.has(frame.cls) ? 'arterial' : 'local';
    return { frame, zone, setting };
  }

  // The designs a site could have for a use, the one a developer would build first: [{form, label, ...design}].
  async choices(lon, lat, use, size = {}) {
    const { setting, frame } = await this.site(lon, lat);
    return formsFor(use, setting).map((form) => ({ label: FORMS[form].label, ...design({ use, form, ...size, room: frame.room, setting, seed: 'preview' }) }));
  }

  // A new development, announced today: {name, lon, lat, use, form?, towers?, budget? or homes and jobs,
  // announceDays?, buildDays?, source? (its contract's title), contract? (id), partner? ({share}: yours, M6
  // stage 4)}. The form is the one suiting the site unless given.
  // What would be built at (lon, lat): the site, the brief and the design. add() builds from it, and a developer's
  // offer is previewed with it before it is taken (the same seed gives the same building).
  // custom: a design of your own (designs.js customDesign; a partnership's), kept whole in the brief.
  // site: the one you chose, with the street it faces (siteOn), else the best one at (lon, lat).
  async plan({ lon, lat, use = 'homes', form, towers, budget, homes = 0, jobs = 0, seats = 0, spaces, seed, custom, site }) {
    const u = USES[use];
    if (!u) throw new Error(`Unknown use ${use}: ${Object.keys(USES).join(', ')}`);
    let { frame, zone, setting } = site ?? await this.site(lon, lat);
    if (custom) {
      const brief = { form: 'custom', custom, setting };
      return { frame, zone, setting, brief, massing: design({ use, ...brief, seed }) };
    }
    // The block's room and the setting shape the design (designs.js), so they are kept with it.
    let room = frame.room;
    form ??= pickForm(use, setting, { budget, homes, jobs, towers, room });
    let brief = { form, towers, budget, homes: u.homes ? homes : 0, jobs: u.jobs ? jobs : 0, seats, ...(spaces ? { spaces } : {}), room, setting };
    let massing = design({ use, ...brief, seed });
    // A design bigger than its room (a form has a smallest lot): the site fitted again for that lot, so it never
    // spills across a street, onto track or into water (player's reports 2026-12-19).
    const L = massing.lot;
    if (room && (L.y1 > room.back + 0.5 || L.x1 > room.right + 0.5 || L.x0 < -room.left - 0.5)) {
      ({ frame, zone, setting } = await this.site(lon, lat, { w: L.x1 - L.x0 + 6, d: L.y1 + 3 }));
      room = frame.room;
      brief = { ...brief, room, setting };
      massing = design({ use, ...brief, seed });
    }
    if (massing.towers) brief.towers = massing.towers; // kept, so the design never changes after a reload
    return { frame, zone, setting, brief, massing };
  }

  // The development whose lot overlaps this one's (d: {id?, frame, massing}, such as plan() gives), if any; avoid: more
  // lots to keep off, as rings (hooks.ring).
  clash(d, avoid = []) {
    const { kx, ky } = this.zones.hex;
    const box = (ring) => ring.slice(0, 4).map(([lon, lat]) => [(lon - d.frame.lon) * kx, (lat - d.frame.lat) * ky]);
    const A = box(this.hooks.ring(d));
    const overlaps = (B) => {
      for (const P of [A, B]) {
        for (let i = 0; i < 2; i++) { // a rectangle's two directions
          const nx = P[i + 1][0] - P[i][0];
          const ny = P[i + 1][1] - P[i][1];
          const on = (Q) => Q.map(([x, y]) => (x * nx + y * ny) / Math.hypot(nx, ny));
          const [a, b] = [on(A), on(B)];
          if (Math.min(Math.max(...a) - Math.min(...b), Math.max(...b) - Math.min(...a)) < 0.5) return false;
        }
      }
      return true;
    };
    return this.list.find((o) => o.id !== d.id && Math.hypot((o.frame.lon - d.frame.lon) * kx, (o.frame.lat - d.frame.lat) * ky) < 700 && overlaps(box(this.hooks.ring(o))))
      ?? avoid.find((ring) => overlaps(box(ring))) ?? (this.onKept(this.hooks.ring(d)) ? { name: 'a green space or a demolition' } : null);
  }

  // Does a lot reach onto land kept free (hooks.kept: green spaces, and demolitions going on)?
  onKept(lot) {
    const inside = ([x, y], P) => {
      let c = false;
      for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > y) !== (P[j][1] > y) && x < ((P[j][0] - P[i][0]) * (y - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) c = !c;
      return c;
    };
    const [a, b, c, d] = lot;
    const pts = [];
    for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) pts.push([0, 1].map((k) => (a[k] * (6 - i) + b[k] * i) * (6 - j) / 36 + (d[k] * (6 - i) + c[k] * i) * j / 36));
    return (this.hooks.kept?.() ?? []).some((ring) => Math.abs(ring[0][0] - a[0]) < 0.02 && (pts.some((p) => inside(p, ring)) || ring.some((p) => inside(p, [a, b, c, d]))));
  }

  // A site for a brief (plan's) as near its own as its lot is clear of the others, up to 240 m away; its own if none is.
  async clearSite(brief) {
    const { kx, ky } = this.zones.hex;
    for (const r of [0, 60, 120, 180, 240]) {
      for (let k = 0; k < (r ? 8 : 1); k++) {
        const lon = brief.lon + (r * Math.cos((k * Math.PI) / 4)) / kx;
        const lat = brief.lat + (r * Math.sin((k * Math.PI) / 4)) / ky;
        const p = await this.plan({ ...brief, lon, lat });
        if (!this.clash(p) && (!r || !(p.frame.railM < DEV.railM))) return { lon, lat, moved: r > 0 };
      }
    }
    return { lon: brief.lon, lat: brief.lat, moved: false };
  }

  // lot: the surface parking lot it is built on ({id, spaces}: the spaces lost, for M7's drivers).
  async add({ name, lon, lat, use = 'homes', form, towers, budget, homes = 0, jobs = 0, seats = 0, announceDays = DEV.announceDays,
    buildDays, source = null, contract = null, partner = null, seed, infill = false, custom, approval = false, lot = null, spaces, fee, cost, site }) {
    const id = `D${this.next++}`;
    const { frame, zone, setting, brief, massing } = await this.plan({ lon, lat, use, form, towers, budget, homes, jobs, seats, spaces, seed: seed ?? id, custom, site });
    if (custom) use = massing.use; // homes, or homes over shops if any part has them
    const u = USES[use];
    // People per home: the zone's own ratio (Toronto's is about 2.2), or the design's mix of homes.
    const z = this.zones;
    const perHome = custom ? massing.perHome : z.dwellings[zone] > 0 ? Math.min(4, Math.max(1.5, z.residents[zone] / z.dwellings[zone])) : 2.2;
    const d = {
      id, name: name || `${u.label} development`, lon, lat, zone, use, brief, frame, setting, seed: seed ?? id,
      homes: massing.homes, jobs: massing.jobs, seats: massing.seats, cost: cost ?? massing.cost, perHome, ...(use === 'parking' ? { spaces: massing.spaces, fee } : {}),
      announceDays: Math.max(0, announceDays), announced: 0,
      buildDays: Math.max(2, buildDays ?? Math.min(DEV.buildDays[1], DEV.buildDays[0] + Math.round(massing.height / 5))),
      built: 0, state: announceDays > 0 ? 'announced' : 'building', occupancy: 0, openDays: 0, source, contract, carP: 0, massing,
      partner: partner && { ...partner, rent: 0 }, ...(infill ? { infill: true } : {}), day: this.hooks.today?.() ?? 0,
      ...(lot ? { lot: { id: lot.id, spaces: massing.lot ? spacesLost(lot.spaces, massing.lot) : lot.spaces } } : {}),
      ...(approval ? { approval: true } : {}), ...(custom ? livingOf(massing) : {}),
    };
    this.list.push(d);
    this.save();
    this.onChange?.();
    if (d.state === 'building') this.onStarted?.([d]); // (no announcement: work starts today)
    return d;
  }

  // A day's rent from your partnership shares (DEVS.partner) and public housing (DEVS.public, its own yield):
  // share × yield × cost × occupancy, a 28th of a year.
  rentDay(yieldPerYear) {
    let total = 0;
    for (const d of this.list) {
      if (!d.partner || d.state !== 'open') continue;
      const r = (d.partner.share * (d.partner.yield ?? yieldPerYear) * d.cost * d.occupancy) / 28;
      d.partner.rent += r;
      total += r;
    }
    return total;
  }

  // Your open park-and-ride lots, for the worker (travel.js setLots).
  lotsForSim() {
    return this.list.filter((d) => d.use === 'parking' && d.state === 'open').map((d) => {
      const [lon, lat] = this.hooks.ring(d).slice(0, 4).reduce((a, p) => [a[0] + p[0] / 4, a[1] + p[1] / 4], [0, 0]);
      return { id: d.id, lon, lat, zone: d.zone, spaces: d.spaces, fee: d.fee };
    });
  }

  // One gone for good (a park-and-ride lot sold).
  drop(id) {
    this.list = this.list.filter((d) => d.id !== id);
    this.save();
    this.onChange?.();
  }

  // One demolished.
  demolish(id) {
    const d = this.get(id);
    if (!d) return;
    if (d.state === 'open') this.zones.dwellings[d.zone] -= d.homes;
    this.gone.push(d);
    this.drop(id);
  }

  remove(id) {
    this.list = this.list.filter((d) => d.id !== id || d.state === 'open');
    this.save();
  }

  // The totals the worker should bring development d up to (sim/growth.js).
  // Once work has started, its lot's ring (hooks.ring): the city's buildings under it empty (sim/growth.js).
  target(d) {
    return {
      id: d.id, lon: d.lon, lat: d.lat, zone: d.zone, use: d.use, carP: d.carP, bikeF: d.bikeF ?? 1, kids: d.kids ?? 0,
      ...(d.state !== 'announced' && this.hooks.ring ? { clear: this.hooks.ring(d) } : {}),
      res: Math.floor((d.occupancy * d.homes * d.perHome) / K),
      jobs: Math.floor((d.occupancy * d.jobs) / K),
      pupils: Math.floor((d.occupancy * (d.seats ?? 0)) / K),
    };
  }

  // A day: construction moves on; open developments fill by their access (z → 0..1). Returns {started, opened,
  // full, changed} developments.
  day(accessOf) {
    const out = { started: [], opened: [], full: [], changed: [] };
    const P = this.zones.people;
    for (const d of this.list) {
      if (d.state === 'announced') {
        if (++d.announced >= d.announceDays) { d.state = 'building'; out.started.push(d); }
        continue;
      }
      if (d.state === 'building') {
        d.built++;
        if (d.built >= d.buildDays) {
          d.state = 'open';
          this.zones.dwellings[d.zone] += d.homes;
          out.opened.push(d);
        }
        continue;
      }
      d.openDays++;
      if (d.occupancy >= 1 || d.use === 'parking') continue;
      const a = accessOf(d.zone);
      const before = this.target(d);
      d.occupancy = Math.min(1, d.occupancy + 1 / lerp(DEV.fillDays, a));
      d.carP = Math.min(0.95, Math.min(0.95, (P.drive[d.zone] + P.passenger[d.zone]) / 1000 + 0.1) * lerp(DEV.carOdds, a) * (d.carF ?? 1));
      const after = this.target(d);
      if (after.res !== before.res || after.jobs !== before.jobs || after.pupils !== before.pupils) out.changed.push(d);
      if (d.occupancy >= 1) out.full.push(d);
    }
    this.save();
    return out;
  }
}
