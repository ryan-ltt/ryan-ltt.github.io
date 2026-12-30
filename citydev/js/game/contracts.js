// Contracts (SPEC §7, M4 stage 4): the board of offers, the ones you hold, and how they are measured and paid.
//
// Measured from the simulation's trips (worker 'trips' each midnight) and lines (the 'ledger'), on weekdays: each
// weekday is summed into a day summary, and at each weekly check (the end of Saturday) every contract is judged on
// the average of that week's weekdays. Coverage is measured from the network itself.
//
// Families (contractdata.js; areas are Toronto's 158 neighbourhoods):
// - coverage:  share of an area's residents within 400 m of a stop with service every 10 min or better (weekday
//              morning). Higher is better.
// - commute:   people living in area A who ride transit to work in area B on weekday mornings within a time limit (as a share
//              of that day's commuters, times the usual number: measureDay).
// - share:     transit share of weekday trips into an area (any purpose but going home).
// - relief:    people a line leaves on the platform on a weekday. Lower is better.
// - connect:   a developer's project (taken, it is built): transit share of its people's weekday trips, once open.
// - partner:   build on the line: you pick the site near named stations and its design; occupancy (0–1).
//
// Lifecycle (SPEC §7.5, judged daily since the feedback after M6): offered → (take) active → completed once the
// target holds holdOf(c) measured days in a row (3 weekdays; 2 for coverage and developments; a weekend contract, 2
// weekend days). An active contract that misses its deadline (weekly checks) fails. Failing or abandoning claws
// back part of what was paid. Offers expire after TUNING.offerChecks checks. Deadlines count weekly checks, not
// dates, so they survive a reload (the game clock isn't saved yet).
//
// Pay (SPEC §7.10): gap × unit value × issuer weight × a little for standing, split into an advance (on taking) and
// the rest on completing, its held part (TUNING.split.sustain) up to half more for beating the target.
//
// Standing (SPEC §7.2, M4 stage 5): each issuer's, 0–100, from 50. Completing raises it, failing cuts it and puts
// the issuer on cooldown (no new offers for a while); fare rises cut Community and City standing. Standing moves
// pay a little, gives a week's grace at 70+, halves offers below 25, and the City's sets its subsidy per trip.
// Offers can be negotiated (SPEC §7.11), some come as conflicting pairs (§7.12), and neighbourhoods left badly
// served get council motions: coverage mandates that take no slot (§7.6). Every number is in contractdata.js.
//
// Rapid transit (SPEC §12.3 stage 5): Metrolinx offers rail-sized commute flows (an origin and a destination of
// several neighbourhoods each: fromSet, toSet) and relief of crowded subway and LRT lines, judged over years. Each
// has a capital grant: attach a rail project that serves it and the grant is paid as the project is built, by its
// share done (what's left of the grant × the share of the remaining work done that day). A missed deadline keeps
// the grant and what was paid, at a cost in standing. The Province also hands down orders now and then: the same
// with the whole typical cost as a grant, but non-refusable and taking no slot (§7.6).

import { store } from './store.js';
import { BONUS, holdOf, onMedian, CONFLICT, DEVS, EVENTS, FAMILIES, ISSUERS, MOTION, NEGOTIATE, RAIL, STANDING, TUNING } from './contractdata.js';
import { design, pickForm } from './designs.js';
import { money } from './finance.js';

const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
import { guidedOffer } from './guided.js';
import { routeName, shortage } from './network.js';
import { dateOf, DAYS, formatClock, SEASONS } from '../sim/calendar.js';

const KEY = 'citydev.contracts.v1';
const WORK = 1; // trips.js PURPOSES
const HOME = 0;
const TRANSIT = 4; // travel.js MODES
const CAR = 2;
const LIFT = 3; // only taken with no other way there: a stranded trip (SPEC §11.3)
const WALK = 0;
const BIKE = 1;
const SCHOOL = 2;
const LEISURE = 7;
const BIN_MIN = 5; // transit trip times in 5-minute bins…
const BINS = 30; // …up to 150 minutes

const lerp = ([a, b], f) => a + (b - a) * Math.max(0, Math.min(1, f));
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
// A fixed random number for a contract's n-th answer, so a reload doesn't change the issuer's mind.
const fixedRandom = (a, b) => { let h = (a * 2654435761 + b * 40503) >>> 0; h ^= h >>> 15; h = Math.imul(h, 2246822519) >>> 0; h ^= h >>> 13; return (h >>> 0) / 4294967296; };

// What fares cost riders overall, for standing (fares.js policy): the 5 km adult fare, less discounts by roughly
// who rides, less off-peak (about 45% of trips), and the monthly cap's effect.
export function fareIndex(P) {
  const full = P.structure === 'distance' ? Math.min(P.most, P.base + 5 * P.perKm) : P.adult;
  const W = { child: 0.1, youth: 0.08, student: 0.07, senior: 0.15, fairPass: 0.1 };
  const off = Object.entries(W).reduce((a, [k, w]) => a + (w * P.discount[k]) / 100, 0);
  const cap = P.cap ? Math.min(1, (P.cap / 47) ** 0.3) : 1.08;
  return full * (1 - off) * (1 - (0.45 * P.offPeak) / 100) * cap;
}

// A day summary to and from JSON (pipeline/seed_monday.mjs → data/toronto/monday.json): commute pairs of at
// least 100 people as [key, all, transit, car, carMin, [bin, n, bin, n, …]], whole numbers throughout.
export function packDay(d) {
  const pairs = [];
  for (const [key, p] of d.pairs) {
    if (p.all < 100) continue;
    const hist = [];
    p.hist.forEach((n, b) => { if (n) hist.push(b, Math.round(n)); });
    pairs.push([key, Math.round(p.all), Math.round(p.transit), Math.round(p.car), Math.round(p.carMin), hist]);
  }
  const ints = (a) => Array.from(a, Math.round);
  const stranded = [];
  d.stranded.forEach((n, z) => { if (n >= 1) stranded.push(z, Math.round(n)); });
  const gates = [...d.gates].map(([g, [car, transit]]) => [g, Math.round(car), Math.round(transit)]);
  return { pairs, destAll: ints(d.destAll), destTransit: ints(d.destTransit), lines: d.lines, stranded, gates,
    civicAll: ints(d.civicAll), civicGreen: ints(d.civicGreen) };
}

export function unpackDay(j, nz) {
  const stranded = new Float32Array(nz);
  for (let i = 0; i < j.stranded.length; i += 2) stranded[j.stranded[i]] = j.stranded[i + 1];
  const pairs = new Map();
  for (const [key, all, transit, car, carMin, h] of j.pairs) {
    const hist = new Float32Array(BINS);
    for (let i = 0; i < h.length; i += 2) hist[h[i]] = h[i + 1];
    pairs.set(key, { all, transit, car, carMin, hist });
  }
  return { pairs, destAll: Float64Array.from(j.destAll), destTransit: Float64Array.from(j.destTransit), lines: j.lines, devs: new Map(), stranded,
    gates: new Map(j.gates.map(([g, car, transit]) => [g, [car, transit]])),
    civicAll: Float64Array.from(j.civicAll), civicGreen: Float64Array.from(j.civicGreen) };
}

const fmt = (n) => Math.round(n).toLocaleString('en-CA');
// The worker's crossings for a day: gateway -> [people in by car or lift, by transit].
const gatesOf = (m) => new Map((m.gates ?? []).map(([g, car, transit]) => [g, [car, transit]]));
const round = (x, to) => Math.round(x / to) * to;
const ceilTo = (x, to) => Math.ceil(x / to) * to;

export class Contracts {
  // ctx: {zones, rail, network, finance, landValue, developments, gateways, destinations, onChange, onDevTaken}
  constructor(ctx) {
    Object.assign(this, ctx);
    const z = this.zones;
    this.nNb = z.neighbourhoods.length;
    this.kx = z.hex.kx;
    this.ky = z.hex.ky;
    // Each neighbourhood: its zones, residents and centre.
    this.nb = z.neighbourhoods.map((name) => ({ name, zones: [], residents: 0, x: 0, y: 0 }));
    z.neighbourhood.forEach((n, i) => {
      const a = this.nb[n];
      a.zones.push(i);
      a.residents += z.residents[i];
      a.x += z.lon[i];
      a.y += z.lat[i];
    });
    for (const a of this.nb) { a.x /= a.zones.length || 1; a.y /= a.zones.length || 1; }
    this.days = []; // this week's weekday summaries
    this.lastWeek = []; // last week's
    this.weekend = []; // this week's Sunday and Saturday (weekendDay), and last week's
    this.lastWeekend = [];
    this.season = 0; // of the latest day measured
    this.day = 0; // the latest day measured
    this.sides = this.gatewaySides();
    this.centres = []; // job centres sent with the last access request (jobCentres), and residents by minutes to each
    this.reach = new Map(); // centre key -> Float32Array of residents by ACCESS.binMin bins
    this.places = this.weekendPlaces();
    this.lineLeft = null; // the last weekday's {lineId: {boardings, leftBehind}}, until its trips arrive
    this.leftDays = []; // riders left behind by line ({lineId: n}) on the last TUNING.relief.days weekdays: typicalLeft
    this.coverageCache = null;
    this.nextId = 1;
    this.board = [];
    this.held = []; // active and sustaining
    this.done = []; // completed, failed, abandoned (newest first)
    this.checks = 0;
    this.standing = Object.fromEntries(Object.keys(ISSUERS).map((k) => [k, STANDING.start]));
    this.cooldown = {}; // issuer -> checks left without new offers
    this.neglect = {}; // neighbourhood -> weekly checks in a row badly served
    this.motionCooldown = 0;
    this.orderCooldown = 0; // weekly checks before the Province can order another project
    this.eventCooldown = 0; // weekly checks before another big event is booked
    this.completed = 0;
    this.log = []; // what happened, newest first: {check, text, issuer, delta}
    this.seenDay = false; // a weekday of this game has been measured (the baseline is no longer used)
    this.cutShort = null; // the day the game was opened partway through (main.js): its trips are not a whole day's
    this.projected = {}; // contract id -> projected value while a route is drawn (the ghost bar)
    this.samples = {}; // contract id -> the sample points last sent to the worker
    // The guided first contracts (guided.js): on for a new game.
    this.tutorial = { active: true, step: 0 };
    this.baseline = null;
    this.rng = Math.random;
    try {
      const s = JSON.parse(store.getItem(KEY) || 'null');
      if (s) {
        Object.assign(this, { nextId: s.nextId, board: s.board, held: s.held, done: s.done, checks: s.checks });
        for (const k of ['cooldown', 'neglect', 'motionCooldown', 'orderCooldown', 'completed', 'log', 'seenDay', 'day', 'eventCooldown', 'leftDays']) if (s[k] !== undefined) this[k] = s[k];
        this.tutorial = s.tutorial;
        Object.assign(this.standing, s.standing);
      }
    } catch (e) {
      console.warn('Could not read the saved contracts', e);
    }
    this.finance.subsidyScale = this.subsidyScale();
  }

  save() {
    try {
      store.setItem(KEY, JSON.stringify({ version: 1, nextId: this.nextId, board: this.board, held: this.held,
        done: this.done.filter((c, i) => i < 30 || c.attached), checks: this.checks, standing: this.standing, cooldown: this.cooldown,
        neglect: this.neglect, motionCooldown: this.motionCooldown, completed: this.completed, log: this.log.slice(0, 40),
        seenDay: this.seenDay, tutorial: this.tutorial, day: this.day, eventCooldown: this.eventCooldown,
        leftDays: this.leftDays }));
    } catch (e) {
      console.warn('Could not save the contracts', e);
    }
  }

  // Slots grow with contracts completed (SPEC §7.8). Mandates take none.
  get slots() { return Math.min(STANDING.maxSlots, TUNING.slots + Math.floor(this.completed / STANDING.slotsPer)); }

  get slotsFree() { return this.slots - this.held.filter((c) => !c.mandate && !c.guided).length; }

  // ---------------- the guided first contracts (guided.js)

  // Week one with the guide running: the board holds only the guided contracts.
  get guideOnly() { return this.tutorial.active && this.checks < 1; }

  // Offer the next guided contract when none is open; past the last, the guide is done.
  advanceTutorial() {
    const T = this.tutorial;
    if (!T.active || [...this.board, ...this.held].some((c) => c.guided)) return;
    while (T.step < 3) {
      const c = guidedOffer(this, T.step);
      if (c === 'wait') return;
      if (c) {
        this.board.unshift({ ...c, id: this.nextId++, status: 'offered', guideStep: T.step });
        this.save();
        return;
      }
      T.step++;
    }
    T.active = false;
    T.finished = true;
    this.note('Guide finished: the full board is open', null, 0, { board: true, tone: 'good' });
    this.topUp();
  }

  skipTutorial() {
    this.tutorial.active = false;
    this.tutorial.skipped = true;
    this.board = this.board.filter((c) => !c.guided);
    for (const c of this.held.filter((x) => x.guided)) this.finish(c, 'failed', 'guide skipped');
    this.topUp();
    this.save();
    this.onChange?.();
  }

  // Guided contracts are judged as soon as they can be: coverage now, the others on a weekday just measured (day).
  judgeGuided(day = null) {
    for (const c of [...this.held]) {
      if (!c.guided) continue;
      const v = c.family === 'coverage' ? this.coverageFor(c) : day ? this.measureDay(c, day) : null;
      if (v === null) continue;
      c.now = v;
      if (!this.meets(c, v)) continue;
      this.pay(c, c.pay.onTarget, 'target reached');
      this.finish(c, 'completed');
      this.nextGuide(c);
    }
  }

  // A route was saved (the guide's steps watch for it): held guided contracts note it and its rush-hour headway.
  routeSaved(r) {
    for (const c of this.held) {
      if (!c.guided) continue;
      c.routes = [...new Set([...(c.routes ?? []), r.id])];
      c.amHeadway = Math.min(c.amHeadway ?? 99, r.headways.weekday[1] || 99);
    }
    this.save();
  }

  nextGuide(c) {
    this.tutorial.step = Math.max(this.tutorial.step, c.guideStep + 1);
    this.advanceTutorial();
    this.save();
  }

  // ---------------- standing

  adjust(issuer, delta, why, extra = {}) {
    if (!delta) return;
    const was = this.standing[issuer];
    this.standing[issuer] = clamp(Math.round((was + delta) * 10) / 10, 0, 100);
    this.note(why, issuer, this.standing[issuer] - was, extra);
    if (issuer === 'city') this.finance.subsidyScale = this.subsidyScale();
  }

  // News (SPEC §9: toasts and the news list): {check, text, issuer, delta, id (a contract), tone}. Told to the UI
  // through onNews, which shows it as a toast.
  note(text, issuer = null, delta = 0, extra = {}) {
    const e = { check: this.checks, text, issuer, delta, tone: delta > 0 ? 'good' : delta < 0 ? 'bad' : 'info', ...extra };
    this.log.unshift(e);
    this.log.length = Math.min(this.log.length, 40);
    this.onNews?.(e);
  }

  payWeight(issuer) { return ISSUERS[issuer].weight * lerp(STANDING.payWeight, this.standing[issuer] / 100); }

  subsidyScale() { return lerp(STANDING.subsidy, this.standing.city / 100); }

  // A new fare policy took effect: rises cost Community and City standing, cuts earn a little back.
  fareChanged(before, after) {
    const pct = fareIndex(after) / fareIndex(before) - 1;
    if (Math.abs(pct) < 0.005) return;
    const sign = pct > 0 ? 'rise' : 'cut';
    for (const [issuer, per10] of Object.entries(STANDING.fareRise)) {
      const d = pct > 0 ? (per10 * pct) / 0.1 : Math.min(3, (-per10 * -pct) / 0.1 / 3);
      this.adjust(issuer, d, `Fare ${sign} of ${Math.abs(Math.round(pct * 100))}%`);
    }
    this.save();
    this.onChange?.();
  }

  // ---------------- measuring

  // The network changed: coverage is measured again when next asked.
  networkChanged() {
    this.coverageCache = null;
    this.judgeGuided();
  }

  // Residents of each neighbourhood within walkM of a stop with frequent weekday-morning service.
  coverage() {
    if (!this.coverageCache) this.coverageCache = this.coverageOf(this.network.routes);
    return this.coverageCache;
  }

  // The same with a given set of bus routes (the network's, or with a draft: projections).
  coverageOf(allRoutes) {
    const { walkM, maxHeadway } = TUNING.coverage;
    const grid = new Map();
    const put = (lon, lat) => {
      const gx = Math.floor((lon * this.kx) / walkM);
      const gy = Math.floor((lat * this.ky) / walkM);
      const k = `${gx},${gy}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push([lon, lat]);
    };
    const stations = new Map([...this.rail.stations, ...this.rail.stops].map((s) => [s.id, s]));
    for (const l of this.rail.lines) {
      const am = Math.max(...l.weekdayTripsPerHour.slice(6, 10));
      if (!am || 60 / am > maxHeadway) continue;
      for (const sv of l.services) for (const [sid] of sv.stops) { const s = stations.get(sid); if (s) put(s.lon, s.lat); }
    }
    const routes = allRoutes.filter((r) => r.dirs?.length);
    const short = shortage(routes, this.finance.fleet);
    for (const r of routes) {
      const h = r.headways.weekday[1];
      const ran = short[r.vehicle]?.weekday?.[1] ?? 1; // short of buses: they run less often
      if (!h || h / Math.max(0.01, ran) > maxHeadway) continue;
      for (const d of r.dirs) for (const s of d.stops) put(s.lon, s.lat);
    }
    // Is a point within walkM of a frequent stop?
    const near = (lon, lat) => {
      const gx = Math.floor((lon * this.kx) / walkM);
      const gy = Math.floor((lat * this.ky) / walkM);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const [x, y] of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
            if (Math.hypot((x - lon) * this.kx, (y - lat) * this.ky) <= walkM) return true;
          }
        }
      }
      return false;
    };
    const z = this.zones;
    const covered = new Float64Array(this.nNb);
    covered.near = near; // for sites (an arc's developments)
    for (let i = 0; i < z.lon.length; i++) {
      if (z.residents[i] && near(z.lon[i], z.lat[i])) covered[z.neighbourhood[i]] += z.residents[i];
    }
    return covered;
  }

  // ---------------- projections (SPEC §7.13): the ghost bar while a route is drawn. this.projected: {id: value}.

  // Coverage with the draft (routes: the network's with the draft in place of its old self): exact.
  projectCoverage(routes) {
    const cov = this.coverageOf(routes);
    for (const c of [...this.board, ...this.held]) {
      if (c.family !== 'coverage') continue;
      const v = this.coverageFor(c, cov);
      if (Math.abs(v - this.coverageFor(c)) >= 0.5) this.projected[c.id] = v;
      else delete this.projected[c.id];
    }
  }

  // Commute contracts the draft route comes near (2.5 km of either area's centre), with sample points for the
  // worker: each area's ten biggest zones, by residents at home and jobs at work.
  commuteInputs(route) {
    const stops = route.dirs.flatMap((d) => d.stops);
    const near = (a) => stops.some((s) => Math.hypot((s.lon - a.x) * this.kx, (s.lat - a.y) * this.ky) < 2500);
    const z = this.zones;
    const sample = (a, w) => [...a.zones].sort((p, q) => w[q] - w[p]).slice(0, 10).filter((i) => w[i] > 0)
      .map((i) => [z.lon[i], z.lat[i], w[i]]);
    return [...this.board, ...this.held]
      .filter((c) => c.family === 'commute' && (near(this.nb[c.from]) || near(this.nb[c.to])))
      .map((c) => ({ id: c.id, from: sample(this.nb[c.from], z.residents), to: sample(this.nb[c.to], z.jobsTotal) }))
      .filter((p) => p.from.length && p.to.length)
      .map((p) => { this.samples[p.id] = p; return p; });
  }

  // The worker's costs (per pair of sample points: before and after, -1 for no path) → projected commuters. The
  // logit model (theta) on each sample's transit cost, against the other modes' pull O, set so the samples give
  // today's measured transit share; trip times shift by the change in cost (generalized minutes run about 1.3
  // real ones). The projection is today's value plus the change this model sees.
  applyProjection(out, theta) {
    const GEN_PER_MIN = 1.3;
    for (const { id, before, after } of out) {
      const c = [...this.board, ...this.held].find((x) => x.id === id);
      const sp = this.samples[id];
      if (!c || !sp || before.length !== after.length) continue;
      if (before.every((b, i) => Math.abs(b - after[i]) < 0.2)) { delete this.projected[id]; continue; }
      const w = sp.from.flatMap(([, , fw]) => sp.to.map(([, , tw]) => fw * tw));
      const W = w.reduce((a, x) => a + x, 0);
      const p = this.latest?.pairs.get(c.from * 1000 + c.to) ?? { all: c.commuters ?? 0, transit: 0, hist: new Float32Array(BINS) };
      const s0 = clamp(p.transit / Math.max(1, p.all), 0.01, 0.95);
      const share = (cost, O) => (cost < 0 ? 0 : 1 / (1 + O * Math.exp(theta * cost)));
      const avg = (costs, O) => costs.reduce((a, cost, i) => a + w[i] * share(cost, O), 0) / W;
      // O by bisection (log scale): avg(before, O) = s0; with no path today at any sample, as if transit took 90.
      let O = Math.exp(-theta * 90) * (1 - s0) / s0;
      if (before.some((b) => b >= 0)) {
        let lo = -30;
        let hi = 30;
        for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (avg(before, Math.exp(mid)) > s0) lo = mid; else hi = mid; }
        O = Math.exp((lo + hi) / 2);
      }
      // Share of riders within the time limit, for each sample.
      let total = 0;
      p.hist.forEach((n) => { total += n; });
      const within = (dGen, cost) => {
        if (!total) return cost / GEN_PER_MIN <= c.maxMin ? 1 : 0;
        let n = 0;
        p.hist.forEach((x, b) => { if ((b + 0.5) * BIN_MIN + dGen / GEN_PER_MIN <= c.maxMin) n += x; });
        return n / total;
      };
      let gain = 0;
      before.forEach((b, i) => {
        const a = after[i];
        const was = share(b, O) * within(0, b);
        const will = share(a, O) * (b >= 0 ? within(a - b, a) : a / GEN_PER_MIN <= c.maxMin ? 1 : 0);
        gain += (w[i] * (will - was)) / W;
      });
      const now = this.measure(c) ?? 0;
      this.projected[id] = Math.max(0, now + gain * p.all);
    }
  }

  // Drawing ended: coverage projections go (the network says it now); commute ones stay until the next measured
  // weekday if the route was saved.
  endProjection(saved) {
    for (const id of Object.keys(this.projected)) {
      const c = [...this.board, ...this.held].find((x) => x.id === +id);
      if (!saved || !c || c.family !== 'commute') delete this.projected[id];
    }
  }

  // A coverage contract's value: its neighbourhood's, or with sites (an arc's developments) the share of their
  // people (homes and jobs) within walkM of a frequent stop. cov: coverage() or a draft's.
  coverageFor(c, cov = this.coverage()) {
    if (!c.sites) return (100 * cov[c.area]) / Math.max(1, this.nb[c.area].residents);
    const all = c.sites.reduce((a, x) => a + x.people, 0);
    return (100 * c.sites.reduce((a, x) => a + (cov.near(x.lon, x.lat) ? x.people : 0), 0)) / Math.max(1, all);
  }

  coveragePct(n) { return this.nb[n].residents ? (100 * this.coverage()[n]) / this.nb[n].residents : 0; }

  // The worker's ledger: keep the day's line figures for its trips summary.
  // The first Monday measured in advance (data/toronto/monday.json): stands in until the game's own first weekday is
  // measured, so offers (and the guided contracts) are there from the start.
  setBaseline(j) {
    this.baseline = unpackDay(j, this.zones.neighbourhood.length);
    if (this.seenDay) return;
    for (const c of [...this.board, ...this.held]) c.now ??= this.measure(c);
    this.advanceTutorial();
    this.topUp();
    this.onChange?.();
  }

  // A line's riders left behind on a usual weekday: the median of the last few (TUNING.relief.days), as one day
  // swings a lot with bunching; before any weekday of this game, the first Monday's.
  typicalLeft(id) {
    const vals = this.leftDays.map((d) => d[id]).filter((v) => v !== undefined);
    return vals.length ? median(vals) : this.latest?.lines[id]?.leftBehind ?? 0;
  }

  // The latest weekday summary: this week's, last week's, or the baseline before any.
  get latest() {
    return this.days.at(-1) ?? this.lastWeek.at(-1) ?? (this.seenDay ? null : this.baseline) ?? null;
  }

  // Stranded trips by zone on the latest weekday measured (or the first Monday's, after a reload): the overlay's.
  get stranded() { return (this.latest ?? this.baseline)?.stranded ?? null; }

  onLedger(m) {
    if (m.kind === 'weekday') this.lineLeft = m.lines ?? {};
  }

  // The worker's trips for a day that ended. Weekdays are summarised; Saturday's end is the weekly check.
  onTrips(m) {
    this.season = dateOf(m.day * 1440).season;
    this.day = m.day;
    this.judgeEvents(m);
    // Opened partway through, the day's trips and crowding count only from then: not judged or offered on.
    if (m.day === this.cutShort) {
      this.lineLeft = null;
      if (m.kind === 'saturday') this.check();
      this.onChange?.();
      return;
    }
    if (m.kind !== 'weekday') { this.weekend.push(this.weekendDay(m)); this.judgeDay(this.weekend.at(-1), true); }
    if (m.kind === 'weekday') {
      this.days.push(this.summarise(m));
      const left = Object.fromEntries(Object.entries(this.days.at(-1).lines).map(([id, v]) => [id, v.leftBehind ?? 0]));
      this.leftDays = [...this.leftDays, left].slice(-TUNING.relief.days);
      this.seenDay = true;
      this.projected = {}; // measured now
      this.judgeGuided(this.days.at(-1));
      this.advanceTutorial();
      this.lineLeft = null;
      // Each contract keeps its latest value, saved, for the meter after a reload (the week's days are not).
      for (const c of this.board) c.now = this.measure(c);
      this.judgeDay(this.days.at(-1));
      // Offers the new day shows already (half) met go; the board is topped up below. (Arc steps and the guide's stay.)
      this.board = this.board.filter((c) => c.arc || c.guided || c.conflictWith || !this.ripe(c));
      this.topUp();
      this.save();
    }
    if (m.kind === 'saturday') this.check();
    this.onChange?.();
  }

  summarise(m) {
    const nbOf = this.zones.neighbourhood;
    const { amFrom, amTo } = TUNING.commute;
    const pairs = new Map(); // from nb * 1000 + to nb -> {all, transit, car, carMin, hist}
    const destAll = new Float64Array(this.nNb);
    const destTransit = new Float64Array(this.nNb);
    const stranded = new Float32Array(nbOf.length); // lift trips by the home zone of who took them
    // School and leisure trips into each neighbourhood, all and on foot, by bike or by transit (park and school).
    const civicAll = new Float64Array(this.nNb);
    const civicGreen = new Float64Array(this.nNb);
    const workModes = new Float32Array(nbOf.length * 5); // trips to work by the zone they left from, × travel.js MODES
    const k = m.k;
    for (let i = 0; i < m.n; i++) {
      const t = m.to[i];
      if (m.purpose[i] === WORK && m.from[i] >= 0) workModes[m.from[i] * 5 + m.mode[i]] += k;
      if (m.mode[i] === LIFT) {
        const home = m.purpose[i] === HOME ? t : m.from[i];
        if (home >= 0) stranded[home] += k;
      }
      if (t < 0) continue;
      const tn = nbOf[t];
      if (m.purpose[i] !== HOME) {
        destAll[tn] += k;
        if (m.mode[i] === TRANSIT) destTransit[tn] += k;
      }
      if (m.purpose[i] === SCHOOL || m.purpose[i] === LEISURE) {
        civicAll[tn] += k;
        if (m.mode[i] === WALK || m.mode[i] === BIKE || m.mode[i] === TRANSIT) civicGreen[tn] += k;
      }
      const f = m.from[i];
      if (f < 0 || m.purpose[i] !== WORK || m.hour[i] < amFrom || m.hour[i] > amTo) continue;
      const fn = nbOf[f];
      if (fn === tn) continue;
      const key = fn * 1000 + tn;
      let p = pairs.get(key);
      if (!p) { p = { all: 0, transit: 0, car: 0, carMin: 0, hist: new Float32Array(BINS) }; pairs.set(key, p); }
      p.all += k;
      if (m.mode[i] === TRANSIT) {
        p.transit += k;
        p.hist[Math.min(BINS - 1, Math.floor(m.min[i] / BIN_MIN))] += k;
      } else if (m.mode[i] === CAR) {
        p.car += k;
        p.carMin += m.min[i] * k;
      }
    }
    // Developments' people: [id, trips, by transit] (worker), in real people.
    const devs = new Map((m.devs ?? []).map(([id, all, transit]) => [id, { all: all * k, transit: transit * k }]));
    return { pairs, destAll, destTransit, lines: this.lineLeft ?? {}, devs, stranded, gates: gatesOf(m), civicAll, civicGreen, workModes, roads: m.roads ?? null };
  }

  // A weekend day's trips: trips into each zone (not home), all and by transit, and the day's season.
  weekendDay(m) {
    const nz = this.zones.neighbourhood.length;
    const all = new Float32Array(nz);
    const transit = new Float32Array(nz);
    for (let i = 0; i < m.n; i++) {
      const t = m.to[i];
      if (t < 0 || m.purpose[i] === HOME) continue;
      all[t] += m.k;
      if (m.mode[i] === TRANSIT) transit[t] += m.k;
    }
    return { all, transit, season: dateOf(m.day * 1440).season };
  }

  // A contract's measure on one day's summary.
  measureDay(c, d) {
    if (c.family === 'commute') {
      // Those within the limit as a share of the day's commuters, times the usual number of them (the last five
      // weekdays'): who goes in to the office swings by a third from day to day (trips.js WORK_DAYS), which hid what
      // the network did (feedback after M6).
      const t = this.commuteOn(c, d);
      return t.all ? (t.within / t.all) * (this.usualCommuters(c) ?? t.all) : 0;
    }
    if (c.family === 'share') return d.destAll[c.area] ? d.destTransit[c.area] / d.destAll[c.area] : 0;
    if (c.family === 'relief') return d.lines[c.line]?.leftBehind ?? 0;
    if (c.family === 'gateway') return c.gates.reduce((a, g) => a + (d.gates?.get(g)?.[0] ?? 0), 0);
    if (c.family === 'traffic' || c.family === 'transitway') return d.roads?.watch?.[c.run?.id ?? c.key] ?? null; // (the day's evening-peak drive or bus run, minutes)
    if (c.family === 'weekend') return c.zones.reduce((a, z) => a + d.transit[z], 0);
    if (c.family === 'connect' || c.family === 'civic') { // a park and school: its visits not by car or lift
      const t = d.devs?.get(c.dev);
      return t?.all ? t.transit / t.all : null;
    }
    return 0;
  }

  // The last five weekdays (this week's so far, then last week's): each day of the week once, so the midweek office
  // peak and the quieter Mondays and Fridays even out (feedback after M6).
  recentDays() { return [...this.lastWeek, ...this.days].slice(-5); }

  // A commute's trip on one day's summary: its commuters, those by transit, those within the limit and those just
  // over it (up to 10 min), the median transit trip (to its 5-minute bin's middle) and the mean car trip, in minutes.
  commuteOn(c, d) {
    const r = { all: 0, transit: 0, within: 0, over: 0, transitMin: null, carMin: null };
    const hist = new Float64Array(BINS);
    let car = 0;
    let carMin = 0;
    for (const f of c.fromSet ?? [c.from]) for (const t of c.toSet ?? [c.to]) {
      const p = d?.pairs?.get(f * 1000 + t);
      if (!p) continue;
      r.all += p.all;
      r.transit += p.transit;
      car += p.car;
      carMin += p.carMin;
      for (let b = 0; b < BINS; b++) hist[b] += p.hist[b];
    }
    let seen = 0;
    for (let b = 0; b < BINS; b++) {
      const to = b * BIN_MIN + BIN_MIN;
      if (to <= c.maxMin) r.within += hist[b];
      else if (to <= c.maxMin + 10) r.over += hist[b];
      seen += hist[b];
      if (r.transitMin === null && r.transit && seen >= r.transit / 2) r.transitMin = b * BIN_MIN + BIN_MIN / 2;
    }
    if (car) r.carMin = carMin / car;
    return r;
  }

  // A commute's usual commuters: the average over the last five weekdays, or null before any.
  usualCommuters(c) {
    const n = this.recentDays().map((d) => this.commuteOn(c, d).all).filter((x) => x > 0);
    return n.length ? n.reduce((a, b) => a + b, 0) / n.length : null;
  }

  // The most a commute's target may ask for: a share of the people who usually make the trip.
  mostOf(c, usual = this.usualCommuters(c)) {
    return usual === null ? Infinity : Math.floor((usual * (c.rail ? RAIL : TUNING).commute.most) / 10) * 10;
  }

  // The contract's value now: coverage from the network; the rest the average of the last five weekdays, or the
  // last value kept (c.now). null before anything was measured.
  measure(c, days = this.recentDays()) {
    if (c.family === 'coverage') return this.coverageFor(c);
    if (c.family === 'link') return this.streetLink?.(c) ?? 0;
    if (c.family === 'partner') return c.dev ? this.developments.get(c.dev)?.occupancy ?? 0 : null;
    if (c.family === 'event') return c.now ?? null;
    if (c.family === 'relief') { // held, the median of its last days (what it is judged on); offered, a usual weekday's
      if (c.history?.length) return median(c.history.slice(-holdOf(c)));
      if (this.leftDays.length) return this.typicalLeft(c.line);
    }
    if (c.family === 'jobs') return this.reach.has(c.centre) ? this.within(c.centre, c.maxMin) : c.now ?? null;
    if (c.family === 'weekend') { // this week's weekend days so far (of its season, if it names one), or last week's
      const of = (w) => w.filter((d) => c.season === undefined || d.season === c.season);
      const w = of(this.weekend).length ? of(this.weekend) : of(this.lastWeekend);
      return w.length ? w.reduce((a, d) => a + this.measureDay(c, d), 0) / w.length : c.now ?? null;
    }
    if (c.family === 'connect' || c.family === 'civic') {
      // Once it is open and people have made trips; before, the last value kept.
      if (this.developments.get(c.dev)?.state !== 'open') return null;
      const vals = days.map((d) => this.measureDay(c, d)).filter((v) => v !== null);
      return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : c.now ?? null;
    }
    if (c.family === 'traffic' || c.family === 'transitway') { // the days it was measured (an offer is measured from the day after it came)
      const vals = days.map((d) => this.measureDay(c, d)).filter((v) => v !== null);
      return vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : c.now ?? null;
    }
    if (!days.length) return c.now ?? (!this.seenDay && this.baseline ? this.measureDay(c, this.baseline) : null);
    return days.reduce((a, d) => a + this.measureDay(c, d), 0) / days.length;
  }

  // (a road project's traffic relief: only once the widening it names is open)
  meets(c, v) { return v !== null && (c.lower ? v <= c.target : v >= c.target) && (!c.widen || !!this.widened?.(c)); }

  // ---------------- the weekly check (end of Saturday)

  check() {
    const week = this.days;
    this.checks++;
    for (const c of [...this.held]) {
      if (c.guided) { // no weekly judging; past the deadline it lapses, no penalty
        if (--c.checksLeft <= 0) {
          this.finish(c, 'failed', 'ran out of time (no penalty)');
          this.note(`"${c.title}" ran out of time. No penalty: the guide moves on`, c.issuer, 0, { id: c.id, tone: 'warn' });
          this.nextGuide(c);
        }
        continue;
      }
      if (c.family === 'event') continue; // judged the day after the event (judgeEvents)
      // Judged daily (judgeDay); here only the deadline counts down (a seasonal one only in its season).
      if (c.season !== undefined && c.season !== this.season) continue;
      if (--c.checksLeft <= 0) this.fail(c, 'missed the deadline', !!c.rail);
    }
    for (const c of [...this.board]) {
      if (--c.expiresIn > 0) continue;
      this.board.splice(this.board.indexOf(c), 1);
      if (c.arc) this.arcs?.resolved(c, 'expired');
    }
    for (const k of Object.keys(this.cooldown)) if (--this.cooldown[k] <= 0) delete this.cooldown[k];
    this.councilMotions();
    this.bookEvent();
    this.arcs?.check(); // arcs start and move on (their offers join the board before it is topped up)
    if (this.orderCooldown > 0) this.orderCooldown--;
    if (this.checks >= RAIL.order.fromCheck && !this.orderCooldown && !this.held.some((c) => c.order)) this.provincialOrder();
    this.lastWeek = week.length ? week : this.lastWeek;
    this.days = [];
    this.lastWeekend = this.weekend.length ? this.weekend : this.lastWeekend;
    this.weekend = [];
    // Weekly, maybe a conflicting pair: the oldest offers make room for it.
    let pair = false;
    if (!this.board.some((c) => c.conflictWith) && this.rng() < CONFLICT.chance) {
      pair = true;
      this.board.sort((a, b) => b.expiresIn - a.expiresIn || b.id - a.id);
      this.board.length = Math.min(this.board.length, TUNING.boardSize - 2);
      this.board.sort((a, b) => a.id - b.id);
    }
    this.topUp(pair);
    this.save();
  }

  // Political motions (SPEC §7.6): big neighbourhoods with poor coverage for MOTION.checks weeks in a row; the worst
  // gets a coverage mandate, one at a time.
  councilMotions() {
    if (this.motionCooldown > 0) this.motionCooldown--;
    for (let n = 0; n < this.nNb; n++) {
      if (this.nb[n].residents >= MOTION.residents && this.coveragePct(n) < MOTION.below) this.neglect[n] = (this.neglect[n] ?? 0) + 1;
      else delete this.neglect[n];
    }
    if (this.motionCooldown > 0 || this.held.some((c) => c.mandate)) return;
    const busy = new Set(this.held.filter((c) => c.family === 'coverage').map((c) => c.area));
    const due = Object.entries(this.neglect).filter(([n, k]) => k >= MOTION.checks && !busy.has(+n))
      .map(([n]) => +n).sort((a, b) => (this.nb[b].residents - this.coverage()[b]) - (this.nb[a].residents - this.coverage()[a]));
    if (!due.length) return;
    const n = due[0];
    const a = this.nb[n];
    const now = this.coveragePct(n);
    const target = Math.min(95, ceilTo(now + MOTION.gapPoints, 5));
    const c = this.price({ key: `motion:${n}`, family: 'coverage', issuer: 'city', area: n, mandate: true,
      title: `Council motion: service for ${a.name}`, start: now, now, target, gap: ((target - now) / 100) * a.residents,
      difficulty: Math.min(5, 1 + Math.round((target - now) / 12)) }, MOTION.payShare);
    Object.assign(c, { status: 'active', deadline: MOTION.deadline, sustain: MOTION.sustain, checksLeft: MOTION.deadline,
      takenAt: this.checks, history: [] });
    this.setPay(c, c.pay.total);
    this.board = this.board.filter((o) => !(o.family === 'coverage' && o.area === n));
    this.held.push(c);
    this.pay(c, c.pay.advance, 'advance');
    this.neglect[n] = 0;
    this.motionCooldown = MOTION.cooldown;
    this.note(`Council passed a motion: ${a.name} has gone without frequent service too long`, 'city', 0, { id: c.id, tone: 'warn' });
  }

  // A day measured (feedback after M6): each held contract's value that day; met once it holds holdOf(c) days in a
  // row, then paid the rest. day: a weekday summary, or with `weekend` a weekend day (only weekend contracts).
  judgeDay(day, weekend = false) {
    for (const c of [...this.held]) {
      if (c.guided || c.family === 'event' || (c.family === 'weekend') !== weekend) continue;
      if (c.season !== undefined && c.season !== this.season) continue;
      const v = c.family === 'coverage' ? this.coverageFor(c)
        : c.family === 'link' ? this.streetLink?.(c) ?? 0
        : c.family === 'partner' ? (c.dev ? this.developments.get(c.dev)?.occupancy ?? 0 : null)
        : c.family === 'jobs' ? (this.reach.has(c.centre) ? this.within(c.centre, c.maxMin) : null)
        : (c.family === 'connect' || c.family === 'civic') && this.developments.get(c.dev)?.state !== 'open' ? null
        : this.measureDay(c, day);
      if (v === null || v === undefined) continue;
      // Fewer people make a commute's trip than when it was set: its target comes down with them (and back up, at
      // most to what was asked), so it can always be met.
      if (c.family === 'commute') {
        c.asked ??= c.target;
        c.target = Math.min(c.asked, this.mostOf(c));
      }
      c.now = v;
      c.history = [...(c.history ?? []), v].slice(-12);
      const held = c.history.slice(-holdOf(c));
      let avg;
      if (onMedian(c)) { // on the median of the last days (2 of 3 on target): a line's or a commute's count swings
        c.streak = held.filter((x) => this.meets(c, x)).length;
        avg = median(held);
        if (held.length < holdOf(c) || !this.meets(c, avg)) continue;
      } else {
        c.streak = this.meets(c, v) ? (c.streak ?? 0) + 1 : 0;
        if (c.streak < holdOf(c)) continue;
        avg = held.reduce((a, x) => a + x, 0) / held.length;
      }
      // Beating the target: up to +50% at 150% of it over the days held (SPEC §7.10).
      const ratio = c.lower ? c.target / Math.max(1, avg) : avg / Math.max(1e-9, c.target);
      c.bonus = clamp(((ratio - 1) / (BONUS.at - 1)) * BONUS.max, 0, BONUS.max);
      const rest = c.pay.total - c.pay.advance;
      const extra = Math.round((c.pay.total * TUNING.split.sustain) * c.bonus);
      this.pay(c, rest + extra, c.bonus > 0.005 ? `target held, +${Math.round(c.bonus * 100)}% bonus` : 'target held');
      const how = onMedian(c) ? `on ${c.streak} of the last ${holdOf(c)} days` : `${holdOf(c)} ${weekend ? 'weekend days' : 'days'} running`;
      this.note(`"${c.title}" held its target ${how}: ${money(rest + extra)} paid`, c.issuer, 0, { id: c.id, tone: 'good' });
      this.finish(c, 'completed');
    }
  }

  pay(c, amount, why) {
    if (!amount) return;
    c.paid = (c.paid ?? 0) + amount;
    this.finance.contractPay(amount, `${c.title}: ${why}`);
  }

  finish(c, status, why = '') {
    this.held.splice(this.held.indexOf(c), 1);
    if (status !== 'completed') c.attached = null; // a grant stops with a failed contract; a met one's pays on until its projects are built
    c.status = status;
    c.why = why;
    this.done.unshift(c);
    if (status === 'completed') {
      if (!c.guided) this.completed++;
      this.adjust(c.issuer, STANDING.complete(c.difficulty), `Completed "${c.title}": ${money(c.paid ?? 0)} in all`, { id: c.id, tone: 'good' });
    }
    if (c.arc) this.arcs?.resolved(c, status === 'completed' ? 'completed' : why === 'abandoned' ? 'abandoned' : 'failed');
  }

  // keep: a rapid-transit contract that missed its deadline keeps what was paid (and its grant).
  fail(c, why, keep = false) {
    const back = keep ? 0 : Math.round((c.paid ?? 0) * TUNING.clawback);
    if (back) this.finance.contractPay(-back, `${c.title}: clawback`);
    c.clawback = back;
    this.finish(c, 'failed', why);
    if (c.order) for (const [issuer, d] of Object.entries(RAIL.order.fail)) this.adjust(issuer, d, `Failed the provincial order "${c.title}"`, { id: c.id });
    else if (c.family === 'event') for (const [issuer, d] of Object.entries(EVENTS.fail)) this.adjust(issuer, d, `Missed the target at ${c.title}`, { id: c.id });
    else if (c.mandate) for (const [issuer, d] of Object.entries(MOTION.fail)) this.adjust(issuer, d, `Failed the motion "${c.title}"`, { id: c.id });
    else {
      this.adjust(c.issuer, Math.round(STANDING.fail(c.difficulty) * (c.rail ? RAIL.failMore : 1)),
        `${why === 'abandoned' ? 'Abandoned' : `Failed (${why})`} "${c.title}"${keep ? ' (the money paid is kept)' : ''}`, { id: c.id });
      this.cooldown[c.issuer] = STANDING.cooldownChecks;
    }
  }

  // ---------------- player actions

  take(id) {
    const c = this.board.find((x) => x.id === id);
    if (!c || (this.slotsFree <= 0 && !c.guided)) return false;
    this.board.splice(this.board.indexOf(c), 1);
    // Good standing: a week's grace (SPEC §7.2).
    if (this.standing[c.issuer] >= STANDING.graceFrom && !c.guided) { c.deadline++; c.grace = true; }
    Object.assign(c, { status: 'active', checksLeft: c.deadline, takenAt: this.checks, history: [] });
    // Its rival is withdrawn, and that issuer is let down (SPEC §7.12).
    const rival = this.board.find((o) => o.id === c.conflictWith);
    if (rival) {
      this.board.splice(this.board.indexOf(rival), 1);
      this.adjust(rival.issuer, STANDING.conflictLost, `You took "${c.title}" over their "${rival.title}"`);
      if (rival.arc) this.arcs?.resolved(rival, 'withdrawn');
    }
    this.held.push(c);
    this.pay(c, c.pay.advance, 'advance');
    if (c.guided) this.judgeGuided();
    if (c.site || c.family === 'partner') this.onDevTaken?.(c); // the developer starts, or you pick a site
    this.save();
    this.onChange?.();
    return true;
  }

  abandon(id) {
    const c = this.held.find((x) => x.id === id);
    if (!c || c.mandate) return;
    if (c.guided) { // no penalty
      this.finish(c, 'failed', 'set aside');
      this.nextGuide(c);
      this.onChange?.();
      return;
    }
    this.fail(c, 'abandoned');
    this.save();
    this.onChange?.();
  }

  // Counter an offer (SPEC §7.11): the issuer accepts, meets you halfway or declines, by standing and how much is
  // asked. Returns the answer, or null if it can't be negotiated.
  negotiate(id, lever) {
    const c = this.board.find((x) => x.id === id);
    const L = NEGOTIATE.levers[lever];
    if (!c || !L || c.mandate || (c.counters ?? 0) >= NEGOTIATE.counters) return null;
    c.counters = (c.counters ?? 0) + 1;
    const p = clamp(NEGOTIATE.accept(this.standing[c.issuer]) + L.ease, 0.05, 0.95);
    const r = fixedRandom(c.id, c.counters);
    const answer = r < p ? 'accept' : r < p + (1 - p) / 2 ? 'half' : 'decline';
    const f = answer === 'accept' ? 1 : answer === 'half' ? 0.5 : 0;
    if (f) {
      const total = c.pay.total;
      if (lever === 'time') { c.deadline++; this.setPay(c, total * (f === 1 ? 0.9 : 0.85)); }
      if (lever === 'target') { this.moveTarget(c, 1 - 0.25 * f); this.setPay(c, total * (1 - 0.25 * f)); }
      if (lever === 'payTime') { c.deadline = Math.max(1, c.deadline - 1); this.setPay(c, total * (1 + 0.2 * f)); }
      if (lever === 'payTarget') { this.moveTarget(c, 1 + 0.25 * f); this.setPay(c, total * (1 + 0.2 * f)); }
    } else if (lever.startsWith('pay')) this.adjust(c.issuer, NEGOTIATE.pushCost, `Pushed for more pay on "${c.title}"`);
    c.answer = { lever, answer };
    this.save();
    this.onChange?.();
    return answer;
  }

  // Move the target so its distance from the start is × f (and the gap with it).
  moveTarget(c, f) {
    const step = { coverage: 1, share: 0.01, commute: c.rail ? 50 : 20, relief: 100, connect: 0.05, civic: 0.05, partner: 0.05, gateway: 100, weekend: 100, jobs: 1000, traffic: 0.5, transitway: 0.5 }[c.family];
    c.target = Math.round((c.start + (c.target - c.start) * f) / step) * step;
    if (c.family === 'share' || c.family === 'connect' || c.family === 'civic' || c.family === 'partner') c.target = Math.round(c.target * 100) / 100;
    c.gap *= f;
  }

  // ---------------- offers (SPEC §7.7: from demand, crowding and coverage gaps)

  topUp(pair = false) {
    const { latest } = this;
    if (!latest || this.guideOnly) return;
    const had = this.board.length;
    const taken = new Set([...this.board, ...this.held].map((c) => c.key));
    const count = (f) => this.board.filter((c) => (c.rail ? 'rail' : c.family) === f).length;
    const most = (f) => (f === 'rail' ? RAIL.perBoard : f === 'connect' || f === 'partner' ? DEVS.perBoard : TUNING.perFamily);
    // Issuers on cooldown offer nothing; those with poor standing, half as much (SPEC §7.2).
    const willing = (c) => !this.cooldown[c.issuer]
      && (this.standing[c.issuer] >= STANDING.fewOffersBelow || this.rng() < 0.5);
    // Sometimes a conflicting pair (SPEC §7.12), one at a time: on the first board and at weekly checks.
    if (!this.board.some((c) => c.conflictWith) && this.board.length <= TUNING.boardSize - 2
      && (pair || (!this.board.length && this.rng() < CONFLICT.chance))) {
      const pair = this.conflictPair(latest, taken);
      if (pair) for (const c of pair) { taken.add(c.key); this.board.push(c); }
    }
    const makers = { coverage: () => this.offerCoverage(), commute: () => this.offerCommute(latest),
      share: () => this.offerShare(latest), relief: () => this.offerRelief(latest), rail: () => this.offerRail(latest),
      connect: () => this.offerConnect(latest), partner: () => this.offerPartner(),
      gateway: () => this.offerGateway(latest), weekend: () => this.offerWeekend(), jobs: () => this.offerJobs(), traffic: () => this.offerTraffic(latest) };
    let tries = 0;
    while (this.board.length < TUNING.boardSize && tries++ < 20) {
      const fams = Object.keys(makers).filter((f) => count(f) < most(f));
      if (!fams.length) break;
      // The family with the fewest offers first, so the board keeps a spread (SPEC §7.3).
      fams.sort((a, b) => count(a) - count(b) || this.rng() - 0.5);
      const cands = makers[fams[0]]().map((c) => this.rebase(c)).filter((c) => !taken.has(c.key) && willing(c) && !this.ripe(c));
      if (!cands.length) { makers[fams[0]] = () => []; continue; }
      const c = this.pick(cands);
      taken.add(c.key);
      this.board.push(c.rail ? this.priceRail(c) : this.price(c));
    }
    const added = this.board.length - had;
    if (added > 0) this.note(`${added} new offer${added === 1 ? '' : 's'} on the board`, null, 0, { board: true });
    this.save();
  }

  // Offers are worked out on the latest weekday, but shown as the average of the last five (feedback after M6: a
  // day's swing, 10% or more at a gateway, left offers met the day they came). These start from the average
  // instead, the target moved with it: by the same ratio for a cut (gateway, relief), by the same step for a gain.
  rebase(c) {
    if (!['gateway', 'relief', 'commute', 'share'].includes(c.family) || c.rail) return c;
    const v = this.measure(c);
    if (v === null || v === c.start || !(c.start > 0 || c.family === 'commute' || c.family === 'share')) return c;
    if (c.lower) {
      const target = round(c.target * (v / c.start), 100);
      return { ...c, start: v, now: v, target, gap: v - target, weight: v - target };
    }
    const target = c.family === 'share' ? Math.round((c.target + v - c.start) * 100) / 100 : round(c.target + v - c.start, 20);
    return { ...c, start: v, now: v, target };
  }

  // An offer its measure (the last five weekdays' average) already meets, or half meets: not worth offering.
  ripe(c) {
    if (c.start === null || c.start === undefined || c.target === undefined) return false;
    const v = this.measure(c);
    return v !== null && (this.meets(c, v) || this.progress(c, v) >= 0.5);
  }

  // One candidate, weighted by its size.
  pick(cands) {
    const total = cands.reduce((a, c) => a + c.weight, 0);
    let r = this.rng() * total;
    for (const c of cands) if ((r -= c.weight) <= 0) return c;
    return cands[0];
  }

  // Pay and terms for a candidate {family, issuer, gap, difficulty, …}; × share for mandates.
  price(c, share = 1) {
    const F = c.rail ? { ...RAIL[c.family], deadline: RAIL.deadline, sustain: RAIL.sustain } : FAMILIES[c.family];
    const weight = this.payWeight(c.issuer);
    const out = { ...c, id: this.nextId++, status: 'offered', expiresIn: c.rail ? RAIL.offerChecks : TUNING.offerChecks,
      deadline: c.deadline ?? F.deadline, sustain: F.sustain, issuerWeight: weight, unit: F.unit, counters: 0 };
    this.setPay(out, c.gap * F.unit * weight * share);
    return out;
  }

  setPay(c, total) {
    total = Math.min(c.rail || c.widen ? RAIL.maxPay : TUNING.maxPay, Math.max(TUNING.minPay, round(total, 1e5))); // (a road project pays for building it)
    const S = TUNING.split;
    c.pay = { total, advance: round(total * S.advance, 1e5), onTarget: round(total * S.onTarget, 1e5),
      perSeason: round((total * S.sustain) / c.sustain, 1e5) };
  }

  // A conflicting pair, a kind at random (another if that one has none).
  conflictPair(d, taken) {
    const kinds = ['civic', 'express', 'lanes'].map((k) => [this.rng(), k]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    for (const k of kinds) {
      const pair = k === 'civic' ? this.civicPair(d, taken) : k === 'express' ? this.expressPair(d, taken) : this.lanesPair(d, taken);
      if (pair) return pair;
    }
    return null;
  }

  // Street space (M7 stage 2, SPEC §7.12): on a jammed street, the community's buses held up in it against drivers who
  // want it kept moving. The community's is met by any means that speeds the bus (a bus lane, a transit-only street,
  // signal priority); a lane taken from cars is what slows the drive.
  lanesPair(d, taken) {
    if (this.cooldown.drivers || this.cooldown.community) return null;
    const T = TUNING.lanes;
    const highway = (s) => /Highway|Expressway|Parkway|Gardiner|Allen Road|^4\d\d\b/.test(s.name);
    const cands = (d?.roads?.stretches ?? []).filter((s) => s.bus && !highway(s) && s.bus[0] - s.bus[1] >= T.minDelay
      && !taken.has(`transitway:${s.ways[0]}:${s.ways.at(-1)}`) && !taken.has(`traffic:${s.ways[0]}:${s.ways.at(-1)}`));
    if (!cands.length) return null;
    const s = this.pick(cands);
    const where = { road: s.name, dir: s.dir, from: s.from, to: s.to, ways: s.ways, km: s.km, at: s.at, lower: true };
    const [busNow, busFree] = s.bus;
    const busTarget = Math.floor((busNow - (busNow - busFree) * T.cut) * 2) / 2;
    const bus = this.price({ ...where, key: `transitway:${s.ways[0]}:${s.ways.at(-1)}`, family: 'transitway', issuer: 'community',
      title: `Buses first on ${s.name}`, free: busFree, start: busNow, now: busNow, target: busTarget, gap: busNow - busTarget,
      difficulty: Math.min(5, 1 + Math.round(s.km / 2)) });
    const keep = Math.ceil(s.mins * (1 + T.slack) * 2) / 2;
    const drivers = this.price({ ...where, key: `traffic:${s.ways[0]}:${s.ways.at(-1)}`, family: 'traffic', issuer: 'drivers', keep: true,
      title: `Keep ${s.name} moving`, free: s.free, start: s.mins, now: s.mins, target: keep, gap: s.lost * T.keepShare, difficulty: 2 });
    bus.conflictWith = drivers.id;
    drivers.conflictWith = bus.id;
    return [bus, drivers];
  }

  // A developer's towers against the community's park and school, on the same lot (SPEC §7.12, M6 stage 6). The
  // community's is built by the city and school board; you serve it, judged on how its visitors get there.
  // opts (an arc's): {nbs: only sites in these neighbourhoods, force: whatever the issuers' cooldowns}.
  civicPair(d, taken, opts = {}) {
    if ((!opts.force && (this.cooldown.developers || this.cooldown.community)) || !d?.civicAll) return null;
    const T = DEVS.civic;
    const cands = this.offerConnect(d, opts.force).filter((c) => c.site.use !== 'offices' && !taken.has(c.key)
      && (!opts.nbs || opts.nbs.includes(c.area)));
    if (!cands.length) return null;
    const dev = this.pick(cands);
    const s = dev.site;
    const nb = dev.area;
    const name = this.nb[nb].name;
    const start = d.civicAll[nb] ? d.civicGreen[nb] / d.civicAll[nb] : 0.5;
    const target = clamp(ceilTo(Math.round((start + T.above) * 100), 5) / 100, T.target[0], T.target[1]);
    const seats = round(lerp(T.seats, this.rng()), 50);
    const build = this.buildDaysOf('school', s.zone, { seats });
    const developer = this.price(dev);
    const civic = this.price({ key: `civic:${s.zone}`, family: 'civic', issuer: 'community', area: nb,
      title: `A park and school, not towers, in ${name}`,
      site: { lon: s.lon, lat: s.lat, zone: s.zone, use: 'school', seats, name: `${name} Park and School`, cost: build.cost },
      start, now: null, target, gap: seats, deadline: Math.ceil((7 + build.days) / 7) + T.afterOpen,
      difficulty: clamp(1 + Math.round((target - start) * 10), 1, 5) });
    developer.conflictWith = civic.id;
    civic.conflictWith = developer.id;
    return [developer, civic];
  }

  // An employer's express commute from an area against the community's local stops there (SPEC §7.12).
  expressPair(d, taken) {
    const cands = this.offerCommute(d, CONFLICT.expressFactor).filter((c) => !taken.has(c.key) && !this.cooldown.employers
      && !this.cooldown.community && this.nb[c.from].residents >= TUNING.coverage.minResidents && this.coveragePct(c.from) < 70
      && !taken.has(`coverage:${c.from}`));
    if (!cands.length) return null;
    const ex = this.pick(cands);
    const a = this.nb[ex.from];
    const now = this.coveragePct(ex.from);
    const target = Math.min(95, ceilTo(now + Math.max(15, (100 - now) * 0.4), 5));
    const gap = ((target - now) / 100) * a.residents;
    const express = this.price({ ...ex, key: `express:${ex.from}:${ex.to}`, title: `Express: ${ex.title}` });
    const local = this.price({ key: `coverage:${ex.from}`, family: 'coverage', issuer: 'community', area: ex.from, now,
      title: `Keep local stops in ${a.name}`, start: now, target, gap, difficulty: Math.min(5, 1 + Math.round((target - now) / 12)) });
    express.conflictWith = local.id;
    local.conflictWith = express.id;
    return [express, local];
  }

  offerCoverage() {
    const T = TUNING.coverage;
    const out = [];
    // Stranded trips (lifts with no other way) by neighbourhood: the community presses hardest where they are.
    const stranded = new Float64Array(this.nNb);
    this.latest?.stranded.forEach((v, z) => { stranded[this.zones.neighbourhood[z]] += v; });
    this.nb.forEach((a, n) => {
      if (a.residents < T.minResidents) return;
      const now = this.coveragePct(n);
      if (now >= T.below) return;
      const target = Math.min(95, ceilTo(now + Math.max(15, (100 - now) * 0.4), 5));
      const gap = ((target - now) / 100) * a.residents;
      out.push({ key: `coverage:${n}`, family: 'coverage', issuer: a.residents > 25000 ? 'city' : 'community', area: n,
        title: `Frequent service in ${a.name}`, start: now, target, gap, weight: gap + stranded[n],
        difficulty: Math.min(5, 1 + Math.round((target - now) / 12)) });
    });
    return out;
  }

  offerCommute(d, tighter = 1.5) {
    const T = TUNING.commute;
    const out = [];
    for (const [key, p] of d.pairs) {
      if (p.all < T.minPeople || (p.car / p.all) < T.minCarShare) continue;
      const from = Math.floor(key / 1000);
      const to = key % 1000;
      const A = this.nb[from];
      const B = this.nb[to];
      const km = Math.hypot((A.x - B.x) * this.kx, (A.y - B.y) * this.ky) / 1000;
      if (km < T.minKm) continue;
      const carMin = p.car ? p.carMin / p.car : 30;
      const maxMin = Math.max(tighter < 1.5 ? 25 : 30, ceilTo(carMin * tighter + (tighter < 1.5 ? 5 : 10), 5));
      const c = { family: 'commute', from, to, maxMin };
      const now = this.measureDay(c, d);
      const all = this.usualCommuters(c) ?? p.all;
      // A share of those not yet within the limit (riding already, but too slowly, or not riding).
      const gap = Math.max(T.minGap, round(T.share * (all - now), 20));
      const target = round(now + gap, 20);
      if (target > all * T.most) continue;
      out.push({ ...c, now, key: `commute:${from}:${to}`, issuer: 'employers', title: `${A.name} to ${B.name}`,
        start: now, target, gap, commuters: all, weight: p.car,
        difficulty: Math.min(5, 1 + Math.round(((target - now) / all) * 6 + km / 15)) });
    }
    return out;
  }

  offerShare(d) {
    const T = TUNING.share;
    const out = [];
    for (let n = 0; n < this.nNb; n++) {
      const all = d.destAll[n];
      if (all < T.minTrips) continue;
      const now = d.destTransit[n] / all;
      if (now >= T.below) continue;
      const target = Math.round((now + (now < 0.15 ? 0.06 : 0.08)) * 100) / 100;
      const gap = (target - now) * all;
      out.push({ now, key: `share:${n}`, family: 'share', issuer: 'employers', area: n,
        title: `Transit to ${this.nb[n].name}`, start: now, target, gap, trips: all, weight: gap,
        difficulty: Math.min(5, 2 + Math.round(all / 60000)) });
    }
    return out;
  }

  offerRelief(d) {
    const T = TUNING.relief;
    const out = [];
    for (const id of Object.keys(d.lines)) {
      const left = this.typicalLeft(id); // a usual weekday's
      if (left < T.minLeft) continue;
      const line = this.rail.lines.find((l) => l.id === id);
      const route = line ? null : this.network.get(id);
      if (!line && !route) continue;
      if ((line?.mode === 'subway' || line?.mode === 'lrt') && left >= RAIL.relief.minLeft) continue; // rail-sized (offerRail)
      const target = round(left * T.keep, 100);
      const gap = left - target;
      const rapid = line && (line.mode === 'subway' || line.mode === 'lrt' || line.mode === 'regional');
      out.push({ now: left, key: `relief:${id}`, family: 'relief', issuer: rapid ? 'metrolinx' : 'city', line: id, lower: true,
        title: `Relieve ${line ? line.name : routeName(route)}`, start: left, target, gap, weight: gap,
        difficulty: Math.min(5, 1 + Math.round(gap / 8000)) });
    }
    return out;
  }

  // ---------------- big events (SPEC §5.5, §7.6, M6 stage 6)

  // Weekly, maybe: an event at a venue a week or two ahead, as a City order (no slot, can't be refused) judged on
  // the transit share of the fans' trips that day.
  bookEvent() {
    if (this.eventCooldown > 0) { this.eventCooldown--; return; }
    if (this.checks < EVENTS.fromCheck || this.held.some((c) => c.family === 'event') || this.rng() >= EVENTS.chance) return;
    const places = new Map((this.destinations?.places ?? []).map(([name, , , , lon, lat]) => [name, [lon, lat]]));
    const venues = Object.keys(EVENTS.venues).filter((name) => places.has(name));
    if (!venues.length) return;
    if (this.eventOrder(venues[Math.floor(this.rng() * venues.length)])) this.eventCooldown = EVENTS.cooldown;
  }

  // An event at a venue (EVENTS.venues), held at once as a City order; extra: fields to add (an arc's). Returns it,
  // or null if the venue isn't on the map.
  eventOrder(name, extra = {}) {
    const v = EVENTS.venues[name];
    const place = (this.destinations?.places ?? []).find((p) => p[0] === name);
    if (!v || !place) return null;
    const [, , , , lon, lat] = place;
    const z = this.zones;
    const zones = [];
    let zone = 0;
    for (let i = 0; i < z.lon.length; i++) {
      const d = Math.hypot((z.lon[i] - lon) * this.kx, (z.lat[i] - lat) * this.ky);
      if (d <= TUNING.weekend.radiusM) zones.push(i);
      if (d < Math.hypot((z.lon[zone] - lon) * this.kx, (z.lat[zone] - lat) * this.ky)) zone = i;
    }
    const day = this.day + EVENTS.ahead[0] + Math.floor(this.rng() * (EVENTS.ahead[1] - EVENTS.ahead[0] + 1));
    const dow = day % 7;
    const startMin = (dow === 0 || dow === 6) && this.rng() < 0.5 ? EVENTS.afternoon : EVENTS.evening;
    const fans = round(v.fans * (0.8 + 0.2 * this.rng()), 1000);
    // Target: the usual weekend transit share of trips there, + `vsUsual`, to the next 5%.
    const w = this.lastWeekend.at(-1) ?? this.weekend.at(-1);
    const usual = w ? zones.reduce((a, q) => a + w.transit[q], 0) / Math.max(1, zones.reduce((a, q) => a + w.all[q], 0)) : 0.3;
    const target = clamp(ceilTo(Math.round((usual + EVENTS.vsUsual) * 100), 5) / 100, EVENTS.target[0], EVENTS.target[1]);
    const what = v.what[Math.floor(this.rng() * v.what.length)];
    const c = { id: this.nextId++, key: `event:${day}`, family: 'event', issuer: 'city', mandate: true, venue: name, what,
      lon, lat, zone, zones, day, startMin, endMin: startMin + EVENTS.hours * 60, fans, title: `${what[0].toUpperCase()}${what.slice(1)} at ${name}`,
      start: 0, target, gap: fans, difficulty: Math.min(5, 2 + Math.round(fans / 20000)), status: 'active',
      deadline: 1, sustain: 0, checksLeft: 1, takenAt: this.checks, history: [], unit: EVENTS.perFan, issuerWeight: 1, ...extra };
    c.when = `${formatClock(day * 1440 + startMin).replace(/^Y(\d+) (\w+) · /, '')}, ${SEASONS[dateOf(day * 1440).season].toLowerCase()} year ${dateOf(day * 1440).year}`;
    this.setPay(c, fans * EVENTS.perFan);
    this.held.push(c);
    this.note(`${what[0].toUpperCase()}${what.slice(1)} at ${name} on ${c.when}: about ${fmt(fans)} fans. The City wants ${Math.round(target * 100)}% of their trips on transit`, 'city', 0, { id: c.id });
    this.onEvents?.();
    return c;
  }

  // Events for the worker ({type: 'events'}): the fans' trips are planned the evening before.
  eventsForSim() {
    return this.held.filter((c) => c.family === 'event').map((c) => ({ day: c.day, lon: c.lon, lat: c.lat, zone: c.zone,
      start: c.startMin, end: c.endMin, fans: c.fans }));
  }

  // The day after an event (trips home can end after midnight), its share: paid in full if met.
  judgeEvents(m) {
    for (const c of this.held.filter((x) => x.family === 'event' && m.day > x.day)) {
      const t = (m.events ?? []).find(([d]) => d === c.day);
      if (!t && m.day === c.day + 1) continue;
      const v = t && t[1] ? t[2] / t[1] : null;
      c.now = v;
      c.history = v === null ? [] : [v];
      c.fansCounted = t ? t[1] * m.k : 0;
      if (v === null) { this.finish(c, 'failed', 'no fans were measured (no penalty)'); continue; }
      if (this.meets(c, v)) {
        this.pay(c, c.pay.total, 'target met');
        this.note(`${c.title}: ${Math.round(v * 100)}% of fans' trips by transit. ${money(c.pay.total)} paid`, 'city', 0, { id: c.id, tone: 'good' });
        this.finish(c, 'completed');
      } else {
        this.note(`${c.title}: only ${Math.round(v * 100)}% of fans' trips by transit (target ${Math.round(c.target * 100)}%)`, 'city', 0, { id: c.id, tone: 'warn' });
        this.fail(c, 'missed the target');
      }
      this.onEvents?.();
    }
  }

  // The next event coming up, for the top bar: "Rogers Centre Thu 19:00, in 5 days".
  nextEvent(today) {
    const c = this.held.filter((x) => x.family === 'event' && x.day >= today).sort((a, b) => a.day - b.day)[0];
    if (!c) return null;
    const n = c.day - today;
    return `${c.venue} ${DAYS[c.day % 7]} ${String(Math.floor(c.startMin / 60)).padStart(2, '0')}:${String(c.startMin % 60).padStart(2, '0')}${
      n === 0 ? ', today' : n === 1 ? ', tomorrow' : `, in ${n} days`}`;
  }

  // ---------------- job centres (SPEC §7.3, M6 stage 6)

  // The city's job centres: the zones with the most jobs within `radiusM`, at least `minJobs`, each at least
  // `apartM` from a bigger one; named after its neighbourhood. {key, name, zone, jobs, core (zones within coreM)}.
  jobCentres() {
    const T = TUNING.jobs;
    const z = this.zones;
    const n = z.lon.length;
    const J = z.jobsTotal;
    const d = (a, b) => Math.hypot((z.lon[a] - z.lon[b]) * this.kx, (z.lat[a] - z.lat[b]) * this.ky);
    const win = new Float64Array(n);
    const withJobs = [];
    for (let i = 0; i < n; i++) if (J[i]) withJobs.push(i);
    for (const a of withJobs) for (const b of withJobs) if (d(a, b) <= T.radiusM) win[a] += J[b];
    const out = [];
    for (const a of withJobs.sort((x, y) => win[y] - win[x])) {
      if (win[a] < T.minJobs) break;
      if (out.some((c) => d(c.zone, a) < T.apartM)) continue;
      const name = z.neighbourhoods[z.neighbourhood[a]];
      const core = withJobs.filter((b) => d(a, b) <= T.coreM);
      out.push({ key: name, name, zone: a, jobs: Math.round(win[a]), core });
    }
    return out;
  }

  // The centres to send with an access request ({type: 'access', centres}); their reach comes back with it.
  centresForAccess() {
    this.centres = [...this.jobCentres(), ...(this.arcs?.centres.values() ?? [])];
    return this.centres.map((c) => c.core);
  }

  setReach(bins) {
    if (!bins) return;
    const B = bins.length / Math.max(1, this.centres.length);
    this.centres.forEach((c, k) => this.reach.set(c.key, bins.slice(k * B, (k + 1) * B)));
  }

  // Residents within maxMin clock minutes of a centre by transit (or on foot).
  within(key, maxMin) {
    const r = this.reach.get(key);
    if (!r) return 0;
    let n = 0;
    for (let b = 0; (b + 1) * TUNING.jobs.binMin <= maxMin && b < r.length - 1; b++) n += r[b];
    return n;
  }

  offerJobs() {
    const T = TUNING.jobs;
    if (!this.reach.size) return [];
    const city = this.nb.reduce((a, x) => a + x.residents, 0);
    const out = [];
    for (const c of this.centres) {
      const now = this.within(c.key, T.maxMin);
      if (now / city >= T.below) continue;
      const target = ceilTo(now + Math.max(T.minGain, now * T.gain), 10000);
      const gap = target - now;
      out.push({ now, key: `jobs:${c.key}`, family: 'jobs', issuer: 'employers', centre: c.key, zone: c.zone, core: c.core,
        jobs: c.jobs, maxMin: T.maxMin, title: `Reach the jobs in ${c.name}`, start: now, target, gap, weight: gap,
        difficulty: Math.min(5, 2 + Math.round(gap / 100000)) });
    }
    return out;
  }

  // ---------------- gateways and weekends (SPEC §7.3, M6 stage 6)

  // Road and rail crossings grouped by the side of the city they are on: [{name, gates (indices), road}].
  gatewaySides() {
    const sides = TUNING.gateway.sides.map((x) => ({ ...x, gates: [], road: [] }));
    (this.gateways ?? []).forEach((g, i) => {
      const side = sides.find((x) => x.test(g.lon, g.lat));
      side.gates.push(i);
      if (g.mode === 'road' && g.capIn > 0) side.road.push(i);
    });
    return sides;
  }

  offerGateway(d) {
    const T = TUNING.gateway;
    if (!d.gates) return [];
    const out = [];
    for (const side of this.sides) {
      const now = side.road.reduce((a, g) => a + (d.gates.get(g)?.[0] ?? 0), 0);
      if (now < T.minCars) continue;
      const target = round(now * (1 - T.cut), 100);
      const gap = now - target;
      out.push({ now, key: `gateway:${side.name}`, family: 'gateway', issuer: 'metrolinx', gates: side.road, side: side.name,
        lower: true, title: `Fewer cars in across ${side.name}`, start: now, target, gap, weight: gap,
        difficulty: Math.min(5, 3 + Math.round(gap / 10000)) });
    }
    return out;
  }

  // Traffic relief (SPEC §7.4, M7 stage 1 part 2): a stretch of road that stays jammed in the evening peak, from
  // Drivers & freight (the Province for highways): cut its drive by `cut`, by any means (transit that pulls drivers
  // off, a widening, a grade separation). Judged on the stretch's weekday evening-peak drive, minutes (the worker
  // measures the stretches of offers and contracts: 'trafficWatch'). Paid per vehicle-hour of delay cut a peak.
  offerTraffic(d) {
    const T = TUNING.traffic;
    return (d.roads?.stretches ?? []).filter((s) => s.lost >= T.minLost && s.mins - s.free >= T.minDelay).map((s) => {
      const target = Math.floor((s.mins - (s.mins - s.free) * T.cut) * 2) / 2;
      const highway = /Highway|Expressway|Parkway|Gardiner|Allen Road|^4\d\d\b/.test(s.name);
      const gap = s.lost * ((s.mins - target) / Math.max(0.1, s.mins - s.free));
      return { key: `traffic:${s.ways[0]}:${s.ways.at(-1)}`, family: 'traffic', issuer: 'drivers', highway,
        road: s.name, dir: s.dir, from: s.from, to: s.to, ways: s.ways, km: s.km, free: s.free, at: s.at, lower: true,
        title: `Traffic relief: ${s.name} ${s.dir}`, start: s.mins, now: s.mins, target, gap, weight: gap,
        difficulty: Math.min(5, 2 + Math.round(s.km / 2)) };
    });
  }

  // Streets removed (city edges, a Set): offers measured on them go (contracts you hold keep theirs: streets.js evaluateRemove).
  streetsGone(edges) {
    this.board = this.board.filter((c) => c.arc || !c.ways?.some((w) => edges.has(w >> 1)));
  }

  // The stretches the worker measures: traffic relief offers and contracts.
  trafficWatch() {
    const all = [...this.board, ...this.held].filter((c) => c.family === 'traffic' || c.family === 'transitway');
    const runs = new Map([...all.flatMap((c) => c.run ?? []), ...(this.arcs?.runs() ?? [])].map((r) => [r.id, r])); // (a line between two stops)
    return [...all.filter((c) => c.ways).map((c) => ({ id: c.key, ways: c.ways, bus: c.family === 'transitway' })), ...runs.values()];
  }

  // Weekend places (destinations.json): a park, beach, mall, stadium or attraction, with the zones within reach of it.
  weekendPlaces() {
    const T = TUNING.weekend;
    const z = this.zones;
    const seen = new Set();
    const out = [];
    for (const [name, kind, , , lon, lat] of this.destinations?.places ?? []) {
      if (!T.kinds.includes(kind) || seen.has(name)) continue;
      seen.add(name);
      const zones = [];
      for (let i = 0; i < z.lon.length; i++) {
        if (Math.hypot((z.lon[i] - lon) * this.kx, (z.lat[i] - lat) * this.ky) <= T.radiusM) zones.push(i);
      }
      if (zones.length) out.push({ name, kind, lon, lat, zones });
    }
    return out;
  }

  offerWeekend() {
    const T = TUNING.weekend;
    const day = this.weekend.at(-1) ?? this.lastWeekend.at(-1);
    if (!day) return [];
    const out = [];
    for (const p of this.places) {
      const all = p.zones.reduce((a, z) => a + day.all[z], 0);
      if (all < T.minTrips) continue;
      const now = p.zones.reduce((a, z) => a + day.transit[z], 0);
      if (now / all >= T.below) continue;
      const target = ceilTo(now + Math.max(T.minGain, all * T.gain), 100);
      const gap = target - now;
      out.push({ now, key: `weekend:${p.name}`, family: 'weekend', issuer: p.kind === 'mall' ? 'employers' : 'city',
        place: p.name, zones: p.zones, trips: all, title: `Weekends at ${p.name}`, start: now, target, gap, weight: gap,
        difficulty: Math.min(5, 1 + Math.round(gap / 1500)) });
    }
    // Places close together share their zones: only the biggest gap of each cluster is offered.
    const used = new Set();
    return out.sort((a, b) => b.gap - a.gap).filter((c) => {
      if (c.zones.some((z) => used.has(z))) return false;
      c.zones.forEach((z) => used.add(z));
      return true;
    });
  }

  // ---------------- developments (SPEC §6.4, M6 stage 4)

  // Build time a design would take (game/developments.js), for deadlines.
  buildDaysOf(use, zone, size) {
    const setting = (this.landValue.access?.rapidM[zone] ?? Infinity) <= 500 ? 'station' : 'arterial';
    const m = design({ use, form: pickForm(use, setting, size), ...size, seed: 'estimate' });
    return { days: Math.min(60, 14 + Math.round(m.height / 5)), cost: m.cost };
  }

  // A developer's project where land value is high or rising: the developer picks the site and the design.
  // any: every built-up zone not yet used, whatever its land value (an arc's site).
  offerConnect(d, any = false) {
    const T = DEVS.connect;
    const L = this.landValue;
    if (!L?.access || !L.v) return [];
    const z = this.zones;
    const used = new Set([...this.developments.list.filter((x) => !x.infill).map((x) => x.zone), ...[...this.board, ...this.held].map((c) => c.site?.zone)]);
    const cands = [];
    for (let i = 0; i < z.lon.length; i++) {
      if (used.has(i) || z.residents[i] + z.jobsTotal[i] < 500) continue; // built-up places only
      const s = L.scores(i).total;
      if (s >= T.minScore || any) cands.push([i, Math.max(0.05, s), Math.max(0, L.change(i))]);
    }
    return cands.map(([i, s, rise]) => {
      const f = this.rng();
      const nb = z.neighbourhood[i];
      const use = z.jobsTotal[i] > 2 * z.residents[i] ? 'offices' : (L.access.rapidM[i] <= 500 ? 'mixed' : 'homes');
      const homes = use === 'offices' ? 0 : round(lerp(T.homes, f), 50);
      const jobs = use === 'offices' ? round(lerp(T.jobs, f), 50) : 0;
      const people = homes * T.perHome + jobs;
      const start = d.destAll[nb] ? d.destTransit[nb] / d.destAll[nb] : 0;
      const target = Math.min(0.8, Math.ceil((start + T.above) * 20) / 20);
      const firm = DEVS.firms[i % DEVS.firms.length];
      const name = `${this.nb[nb].name} ${use === 'offices' ? 'Office Centre' : use === 'mixed' ? 'Square' : 'Residences'}`;
      const build = this.buildDaysOf(use, i, { homes, jobs });
      // Developers build on surface parking where there is a big lot near (data/toronto/parking.json); never beside
      // surface or elevated rail track (nearRail: map/developments.js railNear), the zone's centre in place of a lot
      // there, and no offer if that is beside it too.
      const clear = (ll) => !(this.nearRail?.(ll[0], ll[1]) < T.railM);
      let lot = this.parking?.near(z.lon[i], z.lat[i], T.lotM, T.lotM2);
      if (lot && !clear(lot.centre)) lot = null;
      const [lon, lat] = lot ? lot.centre : [z.lon[i], z.lat[i]];
      if (!clear([lon, lat])) return null;
      return { key: `connect:${i}`, family: 'connect', issuer: 'developers', title: `${firm}: ${name}`, area: nb,
        site: { lon, lat, zone: i, use, homes, jobs, name, firm, cost: build.cost, ...(lot ? { lot: { id: lot.id, spaces: lot.spaces } } : {}) },
        start, now: null, target, gap: target * people, people, weight: s * (1 + 10 * rise),
        deadline: Math.ceil((7 + build.days) / 7) + T.afterOpen,
        difficulty: clamp(1 + Math.round((target - start) * 10 + (1 - s) * 4), 1, 5) };
    }).filter(Boolean);
  }

  // Build on the line: near a few stations of a subway or LRT line, you pick the site and design.
  offerPartner() {
    const T = DEVS.partner;
    const L = this.landValue;
    if (!L?.access || !L.v) return [];
    const rapid = new Map(this.rail.lines.filter((l) => l.mode === 'subway' || l.mode === 'lrt').map((l) => [l.id, l]));
    const sts = this.rail.stations.filter((s) => s.inCity && s.lines.some((id) => rapid.has(id)));
    const m = (a, b) => Math.hypot((a.lon - b.lon) * this.kx, (a.lat - b.lat) * this.ky);
    const out = [];
    for (const st of sts) {
      const lineId = st.lines.find((id) => rapid.has(id));
      const zone = this.developments.zoneOf(st.lon, st.lat);
      const s = L.scores(zone);
      const group = [st, ...sts.filter((o) => o !== st && o.lines.includes(lineId) && m(o, st) <= T.alongM)
        .sort((a, b) => m(a, st) - m(b, st)).slice(0, T.stations - 1)];
      const zones = [];
      for (let i = 0; i < this.zones.lon.length; i++) {
        const p = { lon: this.zones.lon[i], lat: this.zones.lat[i] };
        if (group.some((g) => m(p, g) <= T.radiusM + 150)) zones.push(i);
      }
      const homes = round(lerp(T.homes, this.rng()), 50);
      const build = this.buildDaysOf('homes', zone, { homes });
      const names = group.map((g) => g.name);
      out.push({ key: `partner:${st.id}`, family: 'partner', issuer: 'developers',
        title: `Build on ${rapid.get(lineId).name.replace(/ (subway|LRT)$/i, '')} near ${st.name}`, area: this.zones.neighbourhood[zone],
        stations: names, points: group.map((g) => [g.lon, g.lat]), zones, line: lineId, homes, budget: build.cost,
        start: 0, now: null, target: T.fullBy, gap: homes, weight: s.total * (1 + 10 * Math.max(0, L.change(zone))),
        deadline: 2 + Math.ceil(build.days / 7) + T.fillChecks, difficulty: clamp(2 + Math.round((1 - s.total) * 4), 1, 5) });
    }
    return out;
  }

  // The development behind a held contract started (connect) or its site was picked (partner): its deadline
  // runs from now, over its build and then the time to reach the target.
  devStarted(c, d) {
    c.dev = d.id;
    if (c.site) Object.assign(c.site, { homes: d.homes, jobs: d.jobs }); // as designed
    const weeks = c.family === 'connect' || c.family === 'civic' ? Math.ceil((d.announceDays + d.buildDays) / 7) + DEVS[c.family].afterOpen
      : Math.ceil((d.announceDays + d.buildDays) / 7) + DEVS.partner.fillChecks; // (a partnership's announce days: its approval)
    c.checksLeft = weeks;
    c.deadline = weeks;
    this.save();
    this.onChange?.();
  }

  // ---------------- rapid transit (SPEC §12.3 stage 5)

  km(a, b) { return Math.hypot((this.nb[a].x - this.nb[b].x) * this.kx, (this.nb[a].y - this.nb[b].y) * this.ky) / 1000; }

  near(n, km) {
    const out = [];
    for (let m = 0; m < this.nNb; m++) if (this.nb[m].zones.length && this.km(n, m) <= km) out.push(m);
    return out;
  }

  // Rail-sized commute flows (an origin group to a job hub's group) and relief of crowded subway and LRT lines.
  offerRail(d) {
    const T = RAIL.commute;
    const out = [];
    const inflow = new Float64Array(this.nNb);
    for (const [key, p] of d.pairs) inflow[key % 1000] += p.all;
    const hubs = [...inflow.keys()].sort((a, b) => inflow[b] - inflow[a]).slice(0, T.hubs);
    for (const hub of hubs) {
      const toSet = this.near(hub, T.toR);
      for (let o = 0; o < this.nNb; o++) {
        const km = this.km(o, hub);
        if (km < T.minKm || !this.nb[o].residents) continue;
        const fromSet = this.near(o, T.fromR).filter((m) => !toSet.includes(m));
        let all = 0, car = 0, carMin = 0;
        for (const f of fromSet) for (const t of toSet) {
          const p = d.pairs.get(f * 1000 + t);
          if (p) { all += p.all; car += p.car; carMin += p.carMin; }
        }
        if (all < T.minPeople || car / all < T.minCarShare) continue;
        const maxMin = Math.max(35, ceilTo((car ? carMin / car : 30) * 1.3 + 10, 5));
        const c = { family: 'commute', rail: true, from: o, to: hub, fromSet, toSet, maxMin };
        const now = this.measureDay(c, d);
        const usual = this.usualCommuters(c) ?? all;
        // A share of those not yet within the limit (riding already, but too slowly, or not riding).
        const gap = Math.max(T.minGap, round(T.share * (usual - now), 50));
        const target = round(now + gap, 50);
        if (target > usual * T.most) continue;
        out.push({ ...c, now, key: `rail:commute:${o}:${hub}`, issuer: 'metrolinx',
          title: `Rapid transit: around ${this.nb[o].name} to ${this.nb[hub].name}`, start: now, target, gap, commuters: usual,
          weight: car, typical: km * T.costPerKm, difficulty: Math.min(5, 3 + Math.round(km / 15)) });
      }
    }
    const R = RAIL.relief;
    for (const id of Object.keys(d.lines)) {
      const line = this.rail.lines.find((l) => l.id === id);
      const left = this.typicalLeft(id); // a usual weekday's
      if (!line || (line.mode !== 'subway' && line.mode !== 'lrt') || left < R.minLeft) continue;
      const target = round(left * R.keep, 100);
      const gap = left - target;
      out.push({ now: left, key: `rail:relief:${id}`, family: 'relief', rail: true, issuer: 'metrolinx', line: id, lower: true,
        title: `Rapid transit: relieve ${line.name}`, start: left, target, gap, weight: gap,
        typical: (gap / R.perKm) * R.costPerKm, difficulty: Math.min(5, 3 + Math.round(gap / 15000)) });
    }
    return out;
  }

  // A rail offer's pay and its capital grant.
  priceRail(c, share = 1, grantShare = RAIL.grantShare) {
    const out = this.price(c, share);
    out.grant = round(c.typical * grantShare, 1e7);
    out.grantPaid = 0;
    return out;
  }

  // The Province orders a project (SPEC §7.6): the biggest rail-sized commute flow, as a mandate with its envelope.
  provincialOrder() {
    if (!this.latest) return null;
    const busy = new Set([...this.board, ...this.held].map((c) => c.key));
    const cands = this.offerRail(this.latest).filter((c) => c.family === 'commute' && !busy.has(c.key)).sort((a, b) => b.weight - a.weight);
    if (!cands.length) return null;
    const O = RAIL.order;
    const c = this.priceRail({ ...cands[0], key: `order:${cands[0].from}:${cands[0].to}`, mandate: true, order: true,
      title: cands[0].title.replace(/^Rapid transit: /, 'Provincial order: ') }, O.payShare, O.grantShare);
    Object.assign(c, { status: 'active', checksLeft: c.deadline, takenAt: this.checks, history: [] });
    this.held.push(c);
    this.pay(c, c.pay.advance, 'advance');
    this.orderCooldown = O.cooldown;
    this.note(`The Province ordered a rapid-transit project: "${c.title}", with ${money(c.grant)} to build it`, 'metrolinx', 0, { id: c.id, tone: 'warn' });
    this.save();
    this.onChange?.();
    return c;
  }

  // A grant's projects (user's ask, 2026-12-17: a line and its extension on one contract): c.attached, their plan
  // ids (null when none). Their share built together, each weighed by its cost, 0–1. P: {progressOf(planId) → 0–1,
  // or null if the plan is gone; costOf(planId)}.
  builtShare(c, P) {
    let all = 0;
    let done = 0;
    for (const pid of c.attached ?? []) {
      const p = P.progressOf(pid);
      if (p === null) continue;
      const w = Math.max(1, P.costOf(pid) || 0);
      all += w;
      done += w * p;
    }
    return all ? done / all : 0;
  }

  // The contracts with a grant still paying: those held, and those met before their projects were built.
  get granting() { return [...this.held, ...this.done].filter((c) => c.attached); }

  // Attach a rail plan to a held rapid-transit contract, with any it has. What is left of the grant is paid over
  // what is left to build of them all, from now (grantP: their share built now).
  attach(id, planId, P) {
    const c = this.held.find((x) => x.id === id);
    if (!c?.grant || this.granting.some((x) => x.attached.includes(planId))) return false;
    c.attached = [...(c.attached ?? []), planId];
    c.grantFor = [...new Set([...(c.grantFor ?? []), planId])];
    c.grantP = Math.min(this.builtShare(c, P), 0.999);
    this.save();
    this.onChange?.();
    return true;
  }

  detach(id, planId, P) {
    const c = this.granting.find((x) => x.id === id);
    if (!c?.attached?.includes(planId)) return;
    c.attached = c.attached.filter((x) => x !== planId);
    if (!c.attached.length) c.attached = null;
    else c.grantP = Math.min(this.builtShare(c, P), 0.999);
    this.save();
    this.onChange?.();
  }

  // Each midnight after the work: pay grants for the work done on attached projects (builtShare). A plan gone or no
  // longer being built is detached.
  grantDay(P, nameOf) {
    for (const c of this.granting) {
      for (const pid of c.attached.filter((x) => P.progressOf(x) === null)) {
        this.detach(c.id, pid, P);
        this.note(c.attached ? `"${c.title}": a project was dropped, so the grant goes to the others`
          : `"${c.title}": the project was dropped, so its grant stopped (${money(c.grantPaid)} kept)`, c.issuer, 0, { id: c.id, tone: 'warn' });
      }
      if (!c.attached) continue;
      const p = this.builtShare(c, P);
      if (p <= c.grantP) continue;
      const amount = Math.round(((c.grant - c.grantPaid) * (p - c.grantP)) / (1 - c.grantP));
      c.grantP = p;
      if (amount <= 0) continue;
      c.grantPaid += amount;
      this.finance.grant(amount, `${c.title}: grant toward ${c.attached.map(nameOf).join(' and ')}`);
      if (p >= 1) {
        this.note(`"${c.title}": the grant is paid in full (${money(c.grantPaid)})`, c.issuer, 0, { id: c.id, tone: 'good' });
        c.attached = null;
      }
    }
    this.save();
  }

  // ---------------- words

  // The target as a sentence, and the value as text.
  targetText(c) {
    if (c.family === 'link') {
      const ends = c.places.filter((p) => p.join).map((p) => p.name);
      const past = c.places.filter((p) => !p.join).map((p) => p.name);
      return `A street of yours (Build → Street), open, joining ${ends.join(' and ')}${past.length ? `, past ${past.join(' and ')}` : ''}: streets you build that connect count together`;
    }
    if (c.family === 'coverage' && c.sites) return `${c.target}% of the people in ${c.sites.map((x) => x.name).join(' and ')} within ${TUNING.coverage.walkM} m of a stop with service every ${TUNING.coverage.maxHeadway} min or better on weekday mornings`;
    if (c.family === 'coverage') return `${c.target}% of ${this.nb[c.area].name}'s ${fmt(this.nb[c.area].residents)} residents within ${TUNING.coverage.walkM} m of a stop with service every ${TUNING.coverage.maxHeadway} min or better on weekday mornings`;
    if (c.family === 'commute' && c.fromSet) {
      const set = (ids, n) => (ids.length === 1 ? `in ${this.nb[ids[0]].name}` : `around ${this.nb[n].name} (${ids.length} neighbourhoods)`);
      return `${fmt(c.target)} people living ${set(c.fromSet, c.from)} and working ${set(c.toSet, c.to)} take transit there on a usual weekday morning, in ${c.maxMin} min or less`;
    }
    if (c.family === 'commute') return `${fmt(c.target)} people living in ${this.nb[c.from].name} and working in ${this.nb[c.to].name} take transit there on a usual weekday morning, in ${c.maxMin} min or less`;
    if (c.family === 'share') return `${Math.round(c.target * 100)}% of weekday trips into ${this.nb[c.area].name} by transit`;
    if (c.family === 'event') return `${Math.round(c.target * 100)}% of the fans' trips to and from ${c.venue} by transit on ${c.when} (about ${fmt(c.fans)} fans, ${EVENTS.hours} hours)`;
    if (c.family === 'jobs') return `${fmt(c.target)} residents within ${c.maxMin} min of the jobs in ${c.title.replace(/^Reach the jobs in /, '')} (${fmt(c.jobs)} jobs) by transit or on foot on a weekday morning, door to door. Checked each Monday`;
    if (c.family === 'gateway') return `At most ${fmt(c.target)} people a weekday driving into the city across ${c.side} (${c.gates.length} crossings, by car or lift)`;
    if (c.family === 'traffic' && c.widen) return `A road project: ${c.road} widened ${c.dir}${c.from && c.to ? ` between ${c.from} and ${c.to}` : ''} (Build → Street → Widen a road), open, and then the weekday evening-peak drive along it (${c.km} km) down to ${c.target.toFixed(1)} min (${c.free.toFixed(1)} min on empty roads)`;
    if (c.family === 'traffic' && c.keep) return `The weekday evening-peak drive along ${c.road} ${c.dir}${c.from && c.to ? ` from ${c.from} to ${c.to}` : ''} (${c.km} km) no slower than ${c.target.toFixed(1)} min (${c.start.toFixed(1)} min now): keep its lanes for traffic`;
    if (c.family === 'transitway' && c.run) return `The weekday evening-rush ${c.line} between ${c.from} and ${c.to} (${c.km} km, stops included, both ways averaged) down to ${c.target.toFixed(1)} min. Signal priority or a transit-only street (Build → Street)`;
    if (c.family === 'transitway') return `The weekday evening-peak bus run along ${c.road} ${c.dir}${c.from && c.to ? ` from ${c.from} to ${c.to}` : ''} (${c.km} km) down to ${c.target.toFixed(1)} min (${c.free.toFixed(1)} min clear of traffic). Any way counts: a bus lane, a transit-only street, signal priority (Build → Street)`;
    if (c.family === 'traffic') return `The weekday evening-peak drive along ${c.road} ${c.dir}${c.from && c.to ? ` from ${c.from} to ${c.to}` : ''} (${c.km} km) down to ${c.target.toFixed(1)} min (${c.free.toFixed(1)} min on empty roads). Any way counts: transit that takes drivers off it, a widening, a grade separation`;
    if (c.family === 'weekend') return `${fmt(c.target)} transit trips a day to ${c.place} on weekends${c.season === undefined ? '' : ` in ${['spring', 'summer', 'fall', 'winter'][c.season]}`} (Saturday and Sunday averaged)`;
    if (c.family === 'connect') {
      const s = c.site;
      const what = [s.homes && `${fmt(s.homes)} homes`, s.jobs && `${fmt(s.jobs)} jobs`].filter(Boolean).join(' and ');
      return `${s.name} (${what}, by ${s.firm}): ${Math.round(c.target * 100)}% of its ${s.use === 'offices' ? 'workers\'' : 'residents\''} weekday trips by transit once it opens. Taken, it is announced and built; it fills faster with good transit`;
    }
    if (c.family === 'civic') {
      const s = c.site;
      return `${s.name} (a ${fmt(s.seats)}-pupil school and a park, built by the city and the school board): ${Math.round(c.target * 100)}% of its visitors' weekday trips (pupils, staff, people using the park) on foot, by bike or by transit once it opens. Taken, the developer's towers there are off`;
    }
    if (c.family === 'partner') return `A development of your own within ${DEVS.partner.radiusM} m of ${c.stations.join(', ')}, about ${fmt(c.homes)} homes (yours to design), ${Math.round(c.target * 100)}% full. You pay ${Math.round(DEVS.partner.share * 100)}% of its cost as work starts and earn ${Math.round(DEVS.partner.share * 100)}% of its rent once open`;
    return `At most ${fmt(c.target)} people a weekday left on the platform by ${c.title.replace(/^Relieve /, '')}`;
  }

  valueText(c, v) {
    if (v === null || v === undefined) return '—';
    if (c.family === 'coverage') return `${Math.round(v)}%`;
    if (c.family === 'traffic' || c.family === 'transitway') return `${v.toFixed(1)} min`;
    if (c.family === 'link') return `${Math.round(v * c.places.length)} of ${c.places.length} places`;
    if (c.family === 'share' || c.family === 'connect' || c.family === 'civic' || c.family === 'partner' || c.family === 'event') return `${Math.round(v * 100)}%`;
    return fmt(v);
  }

  // Progress from where the offer started (0) to the target (1).
  progress(c, v) {
    if (v === null) return 0;
    const span = c.target - c.start;
    if (!c.lower && span < 0) return Math.min(1, v / c.target); // (a commute's target that came down past its start)
    return span ? Math.max(0, Math.min(1, (v - c.start) / span)) : 1;
  }
}
