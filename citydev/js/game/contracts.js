// Contracts (SPEC §7, M4 stage 4): the board of offers, the ones you hold, and how they are measured and paid.
//
// Measured from the simulation's trips (worker 'trips' each midnight) and lines (the 'ledger'), on weekdays: each
// weekday is summed into a day summary, and at each weekly check (the end of Saturday) every contract is judged on
// the average of that week's weekdays. Coverage is measured from the network itself.
//
// Families (contractdata.js; areas are Toronto's 158 neighbourhoods):
// - coverage:  share of an area's residents within 400 m of a stop with service every 10 min or better (weekday
//              morning). Higher is better.
// - commute:   people living in area A who ride transit to work in area B on weekday mornings within a time limit.
// - share:     transit share of weekday trips into an area (any purpose but going home).
// - relief:    people a line leaves on the platform on a weekday. Lower is better.
//
// Lifecycle (SPEC §7.5): offered → (take) active → (target met at a check) sustaining → (sustain checks pass)
// completed. An active contract that misses its deadline fails; a sustaining one below target gets a warning and
// one more check, then fails. Failing or abandoning claws back part of what was paid. Offers expire after
// TUNING.offerChecks checks. Deadlines count weekly checks, not dates, so they survive a reload (the game clock
// isn't saved yet).
//
// Pay (SPEC §7.10): gap × unit value × issuer weight × a little for standing, split into an advance (on taking), a
// payment on reaching the target and the rest over the sustain checks, which grow by up to half for beating the
// target.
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

import { BONUS, CONFLICT, FAMILIES, ISSUERS, MOTION, NEGOTIATE, RAIL, STANDING, TUNING } from './contractdata.js';
import { money } from './finance.js';
import { guidedOffer } from './guided.js';
import { routeName, shortage } from './network.js';

const KEY = 'citydev.contracts.v1';
const WORK = 1; // trips.js PURPOSES
const HOME = 0;
const TRANSIT = 4; // travel.js MODES
const CAR = 2;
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
  return { pairs, destAll: ints(d.destAll), destTransit: ints(d.destTransit), lines: d.lines };
}

export function unpackDay(j) {
  const pairs = new Map();
  for (const [key, all, transit, car, carMin, h] of j.pairs) {
    const hist = new Float32Array(BINS);
    for (let i = 0; i < h.length; i += 2) hist[h[i]] = h[i + 1];
    pairs.set(key, { all, transit, car, carMin, hist });
  }
  return { pairs, destAll: Float64Array.from(j.destAll), destTransit: Float64Array.from(j.destTransit), lines: j.lines };
}

const fmt = (n) => Math.round(n).toLocaleString('en-CA');
const round = (x, to) => Math.round(x / to) * to;
const ceilTo = (x, to) => Math.ceil(x / to) * to;

export class Contracts {
  // ctx: {zones, rail, network, finance, onChange}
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
    this.lineLeft = null; // the last weekday's {lineId: {boardings, leftBehind}}, until its trips arrive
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
    this.completed = 0;
    this.log = []; // what happened, newest first: {check, text, issuer, delta}
    this.seenDay = false; // a weekday of this game has been measured (the baseline is no longer used)
    this.projected = {}; // contract id -> projected value while a route is drawn (the ghost bar)
    this.samples = {}; // contract id -> the sample points last sent to the worker
    // The guided first contracts (guided.js): on for a new game.
    this.tutorial = { active: true, step: 0 };
    this.baseline = null;
    this.rng = Math.random;
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s) {
        Object.assign(this, { nextId: s.nextId, board: s.board, held: s.held, done: s.done, checks: s.checks });
        for (const k of ['cooldown', 'neglect', 'motionCooldown', 'orderCooldown', 'completed', 'log', 'seenDay']) if (s[k] !== undefined) this[k] = s[k];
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
      localStorage.setItem(KEY, JSON.stringify({ version: 1, nextId: this.nextId, board: this.board, held: this.held,
        done: this.done.slice(0, 30), checks: this.checks, standing: this.standing, cooldown: this.cooldown,
        neglect: this.neglect, motionCooldown: this.motionCooldown, completed: this.completed, log: this.log.slice(0, 40),
        seenDay: this.seenDay, tutorial: this.tutorial }));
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
      const v = c.family === 'coverage' ? this.coveragePct(c.area) : day ? this.measureDay(c, day) : null;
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
    const z = this.zones;
    const covered = new Float64Array(this.nNb);
    for (let i = 0; i < z.lon.length; i++) {
      if (!z.residents[i]) continue;
      const gx = Math.floor((z.lon[i] * this.kx) / walkM);
      const gy = Math.floor((z.lat[i] * this.ky) / walkM);
      let near = false;
      for (let dx = -1; dx <= 1 && !near; dx++) {
        for (let dy = -1; dy <= 1 && !near; dy++) {
          for (const [lon, lat] of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
            if (Math.hypot((lon - z.lon[i]) * this.kx, (lat - z.lat[i]) * this.ky) <= walkM) { near = true; break; }
          }
        }
      }
      if (near) covered[z.neighbourhood[i]] += z.residents[i];
    }
    return covered;
  }

  // ---------------- projections (SPEC §7.13): the ghost bar while a route is drawn. this.projected: {id: value}.

  // Coverage with the draft (routes: the network's with the draft in place of its old self): exact.
  projectCoverage(routes) {
    const cov = this.coverageOf(routes);
    for (const c of [...this.board, ...this.held]) {
      if (c.family !== 'coverage') continue;
      const v = (100 * cov[c.area]) / Math.max(1, this.nb[c.area].residents);
      if (Math.abs(v - this.coveragePct(c.area)) >= 0.5) this.projected[c.id] = v;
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

  coveragePct(n) { return this.nb[n].residents ? (100 * this.coverage()[n]) / this.nb[n].residents : 0; }

  // The worker's ledger: keep the day's line figures for its trips summary.
  // The first Monday measured in advance (data/toronto/monday.json): stands in until the game's own first weekday is
  // measured, so offers (and the guided contracts) are there from the start.
  setBaseline(j) {
    this.baseline = unpackDay(j);
    if (this.seenDay) return;
    for (const c of [...this.board, ...this.held]) c.now ??= this.measure(c);
    this.advanceTutorial();
    this.topUp();
    this.onChange?.();
  }

  // The latest weekday summary: this week's, last week's, or the baseline before any.
  get latest() {
    return this.days.at(-1) ?? this.lastWeek.at(-1) ?? (this.seenDay ? null : this.baseline) ?? null;
  }

  onLedger(m) {
    if (m.kind === 'weekday') this.lineLeft = m.lines ?? {};
  }

  // The worker's trips for a day that ended. Weekdays are summarised; Saturday's end is the weekly check.
  onTrips(m) {
    if (m.kind === 'weekday') {
      this.days.push(this.summarise(m));
      this.seenDay = true;
      this.projected = {}; // measured now
      this.judgeGuided(this.days.at(-1));
      this.advanceTutorial();
      this.lineLeft = null;
      // Each contract keeps its latest value, saved, for the meter after a reload (the week's days are not).
      for (const c of [...this.board, ...this.held]) c.now = this.measure(c);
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
    const k = m.k;
    for (let i = 0; i < m.n; i++) {
      const t = m.to[i];
      if (t < 0) continue;
      const tn = nbOf[t];
      if (m.purpose[i] !== HOME) {
        destAll[tn] += k;
        if (m.mode[i] === TRANSIT) destTransit[tn] += k;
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
    return { pairs, destAll, destTransit, lines: this.lineLeft ?? {} };
  }

  // A contract's measure on one day's summary.
  measureDay(c, d) {
    if (c.family === 'commute') {
      let n = 0;
      for (const f of c.fromSet ?? [c.from]) for (const t of c.toSet ?? [c.to]) {
        const p = d.pairs.get(f * 1000 + t);
        if (p) for (let b = 0; b * BIN_MIN + BIN_MIN <= c.maxMin && b < BINS; b++) n += p.hist[b];
      }
      return n;
    }
    if (c.family === 'share') return d.destAll[c.area] ? d.destTransit[c.area] / d.destAll[c.area] : 0;
    if (c.family === 'relief') return d.lines[c.line]?.leftBehind ?? 0;
    return 0;
  }

  // The contract's value now: coverage from the network; the rest the average of this week's weekdays so far,
  // or last week's before any, or the last value kept (c.now). null before anything was measured.
  measure(c, days = this.days.length ? this.days : this.lastWeek) {
    if (c.family === 'coverage') return this.coveragePct(c.area);
    if (!days.length) return c.now ?? (!this.seenDay && this.baseline ? this.measureDay(c, this.baseline) : null);
    return days.reduce((a, d) => a + this.measureDay(c, d), 0) / days.length;
  }

  meets(c, v) { return v !== null && (c.lower ? v <= c.target : v >= c.target); }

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
      const v = this.measure(c, week);
      c.history = [...(c.history ?? []), v].slice(-12);
      const ok = this.meets(c, v);
      if (c.status === 'active') {
        if (ok) {
          c.status = 'sustaining';
          c.sustainLeft = c.sustain;
          this.pay(c, c.pay.onTarget, 'on target');
          this.note(`"${c.title}" reached its target: ${money(c.pay.onTarget)} paid`, c.issuer, 0, { id: c.id, tone: 'good' });
        } else if (--c.checksLeft <= 0) this.fail(c, 'missed the deadline', !!c.rail);
      } else if (c.status === 'sustaining') {
        if (ok) {
          c.warned = false;
          // Beating the target: up to +50% at 150% of it (SPEC §7.10).
          const ratio = c.lower ? c.target / Math.max(1, v) : v / Math.max(1e-9, c.target);
          c.bonus = clamp(((ratio - 1) / (BONUS.at - 1)) * BONUS.max, 0, BONUS.max);
          this.pay(c, Math.round(c.pay.perSeason * (1 + c.bonus)), c.bonus > 0.005 ? `sustained, +${Math.round(c.bonus * 100)}% bonus` : 'sustained');
          if (--c.sustainLeft <= 0) this.finish(c, 'completed');
        } else if (c.warned) this.fail(c, 'fell below target twice');
        else {
          c.warned = true;
          this.note(`"${c.title}" fell below its target: one week to recover`, c.issuer, 0, { id: c.id, tone: 'warn' });
        }
      }
    }
    for (const c of [...this.board]) if (--c.expiresIn <= 0) this.board.splice(this.board.indexOf(c), 1);
    for (const k of Object.keys(this.cooldown)) if (--this.cooldown[k] <= 0) delete this.cooldown[k];
    this.councilMotions();
    if (this.orderCooldown > 0) this.orderCooldown--;
    if (this.checks >= RAIL.order.fromCheck && !this.orderCooldown && !this.held.some((c) => c.order)) this.provincialOrder();
    this.lastWeek = week.length ? week : this.lastWeek;
    this.days = [];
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

  pay(c, amount, why) {
    if (!amount) return;
    c.paid = (c.paid ?? 0) + amount;
    this.finance.contractPay(amount, `${c.title}: ${why}`);
  }

  finish(c, status, why = '') {
    this.held.splice(this.held.indexOf(c), 1);
    c.attached = null; // a grant stops with its contract
    c.status = status;
    c.why = why;
    this.done.unshift(c);
    if (status === 'completed') {
      if (!c.guided) this.completed++;
      this.adjust(c.issuer, STANDING.complete(c.difficulty), `Completed "${c.title}": ${money(c.paid ?? 0)} in all`, { id: c.id, tone: 'good' });
    }
  }

  // keep: a rapid-transit contract that missed its deadline keeps what was paid (and its grant).
  fail(c, why, keep = false) {
    const back = keep ? 0 : Math.round((c.paid ?? 0) * TUNING.clawback);
    if (back) this.finance.contractPay(-back, `${c.title}: clawback`);
    c.clawback = back;
    this.finish(c, 'failed', why);
    if (c.order) for (const [issuer, d] of Object.entries(RAIL.order.fail)) this.adjust(issuer, d, `Failed the provincial order "${c.title}"`, { id: c.id });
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
    }
    this.held.push(c);
    this.pay(c, c.pay.advance, 'advance');
    if (c.guided) this.judgeGuided();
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
    const step = { coverage: 1, share: 0.01, commute: c.rail ? 50 : 20, relief: 100 }[c.family];
    c.target = Math.round((c.start + (c.target - c.start) * f) / step) * step;
    if (c.family === 'share') c.target = Math.round(c.target * 100) / 100;
    c.gap *= f;
  }

  // ---------------- offers (SPEC §7.7: from demand, crowding and coverage gaps)

  topUp(pair = false) {
    const { latest } = this;
    if (!latest || this.guideOnly) return;
    const had = this.board.length;
    const taken = new Set([...this.board, ...this.held].map((c) => c.key));
    const count = (f) => this.board.filter((c) => (c.rail ? 'rail' : c.family) === f).length;
    const most = (f) => (f === 'rail' ? RAIL.perBoard : TUNING.perFamily);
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
      share: () => this.offerShare(latest), relief: () => this.offerRelief(latest), rail: () => this.offerRail(latest) };
    let tries = 0;
    while (this.board.length < TUNING.boardSize && tries++ < 20) {
      const fams = Object.keys(makers).filter((f) => count(f) < most(f));
      if (!fams.length) break;
      // The family with the fewest offers first, so the board keeps a spread (SPEC §7.3).
      fams.sort((a, b) => count(a) - count(b) || this.rng() - 0.5);
      const cands = makers[fams[0]]().filter((c) => !taken.has(c.key) && willing(c));
      if (!cands.length) { makers[fams[0]] = () => []; continue; }
      const c = this.pick(cands);
      taken.add(c.key);
      this.board.push(c.rail ? this.priceRail(c) : this.price(c));
    }
    const added = this.board.length - had;
    if (added > 0) this.note(`${added} new offer${added === 1 ? '' : 's'} on the board`, null, 0, { board: true });
    this.save();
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
      deadline: F.deadline, sustain: F.sustain, issuerWeight: weight, unit: F.unit, counters: 0 };
    this.setPay(out, c.gap * F.unit * weight * share);
    return out;
  }

  setPay(c, total) {
    total = Math.min(c.rail ? RAIL.maxPay : TUNING.maxPay, Math.max(TUNING.minPay, round(total, 1e5)));
    const S = TUNING.split;
    c.pay = { total, advance: round(total * S.advance, 1e5), onTarget: round(total * S.onTarget, 1e5),
      perSeason: round((total * S.sustain) / c.sustain, 1e5) };
  }

  // An employer's express commute from an area against the community's local stops there (SPEC §7.12).
  conflictPair(d, taken) {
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
    this.nb.forEach((a, n) => {
      if (a.residents < T.minResidents) return;
      const now = this.coveragePct(n);
      if (now >= T.below) return;
      const target = Math.min(95, ceilTo(now + Math.max(15, (100 - now) * 0.4), 5));
      const gap = ((target - now) / 100) * a.residents;
      out.push({ key: `coverage:${n}`, family: 'coverage', issuer: a.residents > 25000 ? 'city' : 'community', area: n,
        title: `Frequent service in ${a.name}`, start: now, target, gap, weight: gap,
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
      const gap = Math.max(T.minGap, round(T.share * p.all, 20));
      const target = round(now + gap, 20);
      if (target > p.all * 0.85) continue;
      out.push({ ...c, now, key: `commute:${from}:${to}`, issuer: 'employers', title: `${A.name} to ${B.name}`,
        start: now, target, gap, commuters: p.all, weight: p.car,
        difficulty: Math.min(5, 1 + Math.round(((target - now) / p.all) * 6 + km / 15)) });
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
    for (const [id, v] of Object.entries(d.lines)) {
      if (v.leftBehind < T.minLeft) continue;
      const line = this.rail.lines.find((l) => l.id === id);
      const route = line ? null : this.network.get(id);
      if (!line && !route) continue;
      if ((line?.mode === 'subway' || line?.mode === 'lrt') && v.leftBehind >= RAIL.relief.minLeft) continue; // rail-sized (offerRail)
      const target = round(v.leftBehind * T.keep, 100);
      const gap = v.leftBehind - target;
      const rapid = line && (line.mode === 'subway' || line.mode === 'lrt' || line.mode === 'regional');
      out.push({ now: v.leftBehind, key: `relief:${id}`, family: 'relief', issuer: rapid ? 'metrolinx' : 'city', line: id, lower: true,
        title: `Relieve ${line ? line.name : routeName(route)}`, start: v.leftBehind, target, gap, weight: gap,
        difficulty: Math.min(5, 1 + Math.round(gap / 8000)) });
    }
    return out;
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
        const gap = Math.max(T.minGap, round(T.share * all, 50));
        const target = round(now + gap, 50);
        if (target > all * 0.8) continue;
        out.push({ ...c, now, key: `rail:commute:${o}:${hub}`, issuer: 'metrolinx',
          title: `Rapid transit: around ${this.nb[o].name} to ${this.nb[hub].name}`, start: now, target, gap, commuters: all,
          weight: car, typical: km * T.costPerKm, difficulty: Math.min(5, 3 + Math.round(km / 15)) });
      }
    }
    const R = RAIL.relief;
    for (const [id, v] of Object.entries(d.lines)) {
      const line = this.rail.lines.find((l) => l.id === id);
      if (!line || (line.mode !== 'subway' && line.mode !== 'lrt') || v.leftBehind < R.minLeft) continue;
      const target = round(v.leftBehind * R.keep, 100);
      const gap = v.leftBehind - target;
      out.push({ now: v.leftBehind, key: `rail:relief:${id}`, family: 'relief', rail: true, issuer: 'metrolinx', line: id, lower: true,
        title: `Rapid transit: relieve ${line.name}`, start: v.leftBehind, target, gap, weight: gap,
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

  // Attach a rail plan to a held rapid-transit contract (progress: the plan's share built now, 0–1).
  attach(id, planId, progress) {
    const c = this.held.find((x) => x.id === id);
    if (!c?.grant || this.held.some((x) => x.attached === planId)) return false;
    Object.assign(c, { attached: planId, grantFor: planId, grantP: Math.min(progress, 0.999) });
    this.save();
    this.onChange?.();
    return true;
  }

  detach(id) {
    const c = this.held.find((x) => x.id === id);
    if (!c?.attached) return;
    c.attached = null;
    this.save();
    this.onChange?.();
  }

  // Each midnight after the work: pay grants for the work done on attached projects. progressOf(planId) → 0–1, or
  // null if the plan is gone or no longer being built (it is detached).
  grantDay(progressOf, nameOf) {
    for (const c of this.held) {
      if (!c.attached) continue;
      const p = progressOf(c.attached);
      if (p === null) {
        this.note(`"${c.title}": the project was dropped, so its grant stopped (${money(c.grantPaid)} kept)`, c.issuer, 0, { id: c.id, tone: 'warn' });
        c.attached = null;
        continue;
      }
      if (p <= c.grantP) continue;
      const amount = Math.round(((c.grant - c.grantPaid) * (p - c.grantP)) / (1 - c.grantP));
      c.grantP = p;
      if (amount <= 0) continue;
      c.grantPaid += amount;
      this.finance.grant(amount, `${c.title}: grant toward ${nameOf(c.attached)}`);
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
    if (c.family === 'coverage') return `${c.target}% of ${this.nb[c.area].name}'s ${fmt(this.nb[c.area].residents)} residents within ${TUNING.coverage.walkM} m of a stop with service every ${TUNING.coverage.maxHeadway} min or better on weekday mornings`;
    if (c.family === 'commute' && c.fromSet) return `${fmt(c.target)} people living around ${this.nb[c.from].name} (${c.fromSet.length} neighbourhoods) and working around ${this.nb[c.to].name} (${c.toSet.length}) take transit there on weekday mornings, in ${c.maxMin} min or less`;
    if (c.family === 'commute') return `${fmt(c.target)} people living in ${this.nb[c.from].name} and working in ${this.nb[c.to].name} take transit there on weekday mornings, in ${c.maxMin} min or less`;
    if (c.family === 'share') return `${Math.round(c.target * 100)}% of weekday trips into ${this.nb[c.area].name} by transit`;
    return `At most ${fmt(c.target)} people a weekday left on the platform by ${c.title.replace(/^Relieve /, '')}`;
  }

  valueText(c, v) {
    if (v === null || v === undefined) return '—';
    if (c.family === 'coverage') return `${Math.round(v)}%`;
    if (c.family === 'share') return `${Math.round(v * 100)}%`;
    return fmt(v);
  }

  // Progress from where the offer started (0) to the target (1).
  progress(c, v) {
    if (v === null) return 0;
    const span = c.target - c.start;
    return span ? Math.max(0, Math.min(1, (v - c.start) / span)) : 1;
  }
}
