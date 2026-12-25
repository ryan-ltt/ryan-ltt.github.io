// Money (SPEC §8, M4 stage 2): cash, the daily books and the bus fleet.
//
// The simulation reports each day that ends (worker 'ledger': fares, transit trips and vehicle-hours by line, all
// in-city shares). Each simulated day stands for 365/28 real days of its kind, so its fares, subsidy and running
// costs are booked × 365/28; upkeep is a yearly figure booked 1/28 a day. Buses are bought outright.
//
// Cash and the fleet are saved in the browser with the bus network. The day-by-day books are not (the game clock
// is not saved until M9's save/load, so a reload starts a new set of books with the same cash).

import { store } from './store.js';
import { dateOf, DAYS, SEASONS } from '../sim/calendar.js';
import { VEHICLES } from './network.js';

import { DEFAULT_FARES, normalizeFares, SHARE_RIDE } from '../sim/fares.js';
import { SHARE } from './bikeshare.js';

const KEY = 'citydev.finance.v1';

// All figures are placeholders until balancing (SPEC §8). Calibrated on a simulated week of the inherited network
// (2026-12-10): ≈$1.31B fares, ≈420M trips and ≈$1.93B running costs a year, so a $0.75 subsidy a trip gives ≈84%
// recovery and a deficit of ≈$300M a year: the $650M cushion (cash + credit) lasts about two years.
export const ECONOMY = {
  bookScale: 365 / 28,
  startCash: 400e6,
  credit: 250e6,
  subsidyPerTrip: 1.1, // the City's, per transit trip (scaled by City standing from stage 5); sets recovery ≈ 84%
  // Running cost per vehicle-hour (a train is the whole train).
  hourly: { subway: 1800, lrt: 700, streetcar: 300, regional: 3000, UP: 1500, standard: 185, articulated: 210, electric: 155, eartic: 180, biartic: 235 },
  stationYear: { subway: 3e6, lrt: 1e6, regional: 1.5e6, streetcar: 0.1e6 }, // upkeep per in-city station
  busYear: 25e3, // per bus owned: storage, insurance, upkeep not tied to hours
  busPrice: { standard: 1.0e6, articulated: 1.4e6, electric: 1.6e6, eartic: 2.3e6, biartic: 3.0e6 },
  lotYear: { parklot: 300, garage: 700 }, // running park-and-ride, a year for each space
  clearKmYear: 12e3, // winter clearing (M7 stage 3): a year, per km of protected lane or trail kept clear of snow
};

// Cost groups shown in the books, in order.
export const GROUPS = [['rapid', 'Subway and LRT'], ['streetcar', 'Streetcars'], ['regional', 'GO and UP Express'],
  ['bus', 'Your buses'], ['upkeep', 'Stations and fleet'], ['agency', 'In-house team'], ['streets', 'Winter clearing'], ['bikeshare', 'Running bike share'], ['lots', 'Running park-and-ride'], ['pricing', 'Running charges and levies']];
// Income from drivers (M7 stage 6), booked with the day but kept out of operating recovery (SPEC §8): [stream, label].
export const DRIVER_INCOME = [['charge', 'Congestion charge'], ['levy', 'Parking levy'], ['park', 'Park-and-ride fees']];

export class Finance {
  // rail: rail.json (for line modes and stations); routeOf(id): the player's route with that id, or null.
  constructor(rail, routeOf) {
    this.rail = rail;
    this.routeOf = routeOf;
    this.runOf = {}; // line → × its mode's cost a train-hour (its trains' model: railservice.js MODELS)
    this.modeOf = Object.fromEntries(rail.lines.map((l) => [l.id, l.mode]));
    this.cash = ECONOMY.startCash;
    this.fleet = Object.fromEntries(Object.keys(VEHICLES).map((v) => [v, 0]));
    this.days = []; // booked days, oldest first
    this.bought = 0; // spent on buses since the last booked day
    this.built = 0; // spent on construction since the last booked day (projects.js)
    this.contracts = 0; // paid by contracts (less clawbacks) since the last booked day
    this.grants = 0; // capital grants toward projects (contracts.js) since the last booked day
    this.captured = 0; // value capture (landvalue.js) since the last booked day
    this.rented = 0; // rent from partnership shares (developments.js) since the last booked day
    this.invested = 0; // your shares of partnership developments' cost since the last booked day
    this.fares = normalizeFares(DEFAULT_FARES); // the fare policy in effect (SPEC §8.1)…
    this.pendingFares = null; // …and one waiting for midnight
    this.winterClearing = false; // protected bike lanes and trails cleared of snow (M7 stage 3)…
    this.clearKm = 0; // …this many km of them (set by main)
    try {
      const saved = JSON.parse(store.getItem(KEY) || 'null');
      if (saved) {
        this.cash = saved.cash;
        Object.assign(this.fleet, saved.fleet);
        if (saved.fares) this.fares = normalizeFares(saved.fares);
        if (saved.pendingFares) this.pendingFares = normalizeFares(saved.pendingFares);
        this.winterClearing = !!saved.winterClearing;
      }
    } catch (e) {
      console.warn('Could not read the saved finances', e);
    }
    // Station upkeep a year: each in-city station once, at the cost of its biggest mode.
    const rank = ['regional', 'lrt', 'subway'];
    this.stationsYear = 0;
    for (const s of rail.stations) {
      if (s.inCity === false) continue;
      const best = s.lines.map((id) => this.modeOf[id]).filter((m) => rank.includes(m))
        .sort((a, b) => rank.indexOf(b) - rank.indexOf(a))[0];
      if (best) this.stationsYear += ECONOMY.stationYear[best];
    }
  }

  save() {
    try {
      store.setItem(KEY, JSON.stringify({ version: 1, cash: this.cash, fleet: this.fleet, fares: this.fares,
        pendingFares: this.pendingFares, winterClearing: this.winterClearing }));
    } catch (e) {
      console.warn('Could not save the finances', e);
    }
  }

  get available() { // cash plus what is left of the credit line
    return this.cash + ECONOMY.credit;
  }

  // A cost group and the hourly rate for a line id.
  rateOf(id) {
    const mode = this.modeOf[id];
    if (id === 'UP') return ['regional', ECONOMY.hourly.UP];
    if (mode === 'subway' || mode === 'lrt') return ['rapid', ECONOMY.hourly[mode] * (this.runOf[id] ?? 1)];
    if (mode) return [mode, ECONOMY.hourly[mode] * (this.runOf[id] ?? 1)];
    return ['bus', ECONOMY.hourly[this.routeOf(id)?.vehicle ?? 'standard']];
  }

  // A day's books from the simulation's figures (a 'ledger' or the live 'money' of stats), booked × 365/28:
  // {day, trips, fares, subsidy, share, costs: {group: dollars}, bought, net}.
  bookOf(m, day) {
    const S = ECONOMY.bookScale;
    const costs = Object.fromEntries(GROUPS.map(([g]) => [g, 0]));
    for (const [id, h] of Object.entries(m.vehicleHours)) {
      const [g, rate] = this.rateOf(id);
      costs[g] += h * rate * S;
    }
    const buses = Object.values(this.fleet).reduce((a, b) => a + b, 0);
    costs.upkeep = (this.stationsYear + (this.newStationsYear ?? 0) + buses * ECONOMY.busYear) / 28;
    costs.agency = (this.teamYear?.() ?? 0) / 28; // the in-house team's salaries (team.js), set by main
    costs.streets = this.winterClearing ? (this.clearKm * ECONOMY.clearKmYear) / 28 : 0;
    costs.bikeshare = ((this.shareDocks?.() ?? 0) * SHARE.dockYear) / 28; // set by main
    costs.lots = (this.lotsYear?.() ?? 0) / 28;
    costs.pricing = (this.pricingYear?.() ?? 0) / 28;
    const share = (m.share ?? 0) * SHARE_RIDE * S; // bike share's memberships and rides
    const drivers = Object.fromEntries(DRIVER_INCOME.map(([k]) => [k, (m[k] ?? 0) * S]));
    const driven = Object.values(drivers).reduce((a, b) => a + b, 0);
    const fares = m.fares * S;
    const subsidy = m.trips * ECONOMY.subsidyPerTrip * (this.subsidyScale ?? 1) * S; // × City standing (stage 5)
    const cost = Object.values(costs).reduce((a, b) => a + b, 0);
    return { day, trips: m.trips, fares, subsidy, share, ...drivers, costs, cost, net: fares + subsidy + share + driven - cost };
  }

  // The day that ended: book it and move the cash.
  book(m) {
    const b = this.bookOf(m, m.day);
    b.bought = this.bought;
    b.built = this.built;
    b.contracts = this.contracts;
    b.grants = this.grants;
    b.capture = this.captured;
    b.rent = this.rented;
    b.invested = this.invested;
    b.capped = m.capped ?? null;
    this.bought = 0;
    this.built = 0;
    this.contracts = 0;
    this.grants = 0;
    this.captured = 0;
    this.rented = 0;
    this.invested = 0;
    this.days.push(b);
    this.cash += b.net;
    this.save();
    return b;
  }

  // A contract payment (or a clawback, negative): cash at once, in the books with the next day booked.
  contractPay(amount, why) {
    this.cash += amount;
    this.contracts += amount;
    this.save();
    console.info(`Contract ${amount >= 0 ? 'payment' : 'clawback'} ${money(amount)}: ${why}`);
  }

  // A capital grant toward a project (rapid-transit contracts): cash at once, booked with the next day.
  grant(amount, why) {
    this.cash += amount;
    this.grants += amount;
    this.save();
    console.info(`Capital grant ${money(amount)}: ${why}`);
  }

  // Value capture (development charges near stations you built): cash at once, booked with the next day.
  capture(amount) {
    if (!(amount > 0)) return;
    this.cash += amount;
    this.captured += amount;
    this.save();
  }

  // Your share of a partnership development's cost, as work starts, if the money (with credit) allows.
  invest(amount) {
    if (amount > this.available) return false;
    this.cash -= amount;
    this.invested += amount;
    this.save();
    return true;
  }

  // Rent from your share of partnership developments: cash at once, booked with the next day.
  rent(amount) {
    if (!(amount > 0)) return;
    this.cash += amount;
    this.rented += amount;
    this.save();
  }

  // Buy n buses of a type, if the money (with credit) allows. Returns whether it did.
  buy(vehicle, n) {
    const cost = n * ECONOMY.busPrice[vehicle];
    if (n <= 0 || cost > this.available) return false;
    this.cash -= cost;
    this.bought += cost;
    this.fleet[vehicle] += n;
    this.save();
    return true;
  }

  // Trains ordered (railservice.js): paid when ordered, booked with vehicles bought. Returns whether it could.
  buyTrains(cost) {
    if (cost <= 0 || cost > this.available) return false;
    this.cash -= cost;
    this.bought += cost;
    this.save();
    return true;
  }

  // A day's construction work, if the money (with credit) allows. Returns whether it did.
  build(amount) {
    if (amount > this.available) return false;
    this.cash -= amount;
    this.built += amount;
    this.save();
    return true;
  }

  // Land of yours sold (a park-and-ride lot): cash at once, in the books against the day's construction.
  sold(amount) {
    this.cash += amount;
    this.built -= amount;
    this.save();
  }

  // Totals over booked days: {days, fares, subsidy, cost, costs, bought, net, recovery}; which: 'season' or 'year'
  // (the one the last booked day is in).
  totals(which) {
    const last = this.days.at(-1);
    if (!last) return null;
    const at = dateOf(last.day * 1440);
    const same = (b) => {
      const d = dateOf(b.day * 1440);
      return d.year === at.year && (which === 'year' || d.season === at.season);
    };
    const t = { days: 0, fares: 0, subsidy: 0, share: 0, charge: 0, levy: 0, park: 0, cost: 0, bought: 0, built: 0, contracts: 0, grants: 0, capture: 0, rent: 0, invested: 0, net: 0, costs: Object.fromEntries(GROUPS.map(([g]) => [g, 0])) };
    for (const b of this.days.filter(same)) {
      t.days++;
      for (const k of ['fares', 'subsidy', 'share', 'cost', 'net']) t[k] += b[k];
      for (const [k] of DRIVER_INCOME) t[k] += b[k];
      t.bought += b.bought ?? 0;
      t.built += b.built ?? 0;
      t.contracts += b.contracts ?? 0;
      t.grants += b.grants ?? 0;
      t.capture += b.capture ?? 0;
      t.rent += b.rent ?? 0;
      t.invested += b.invested ?? 0;
      for (const [g] of GROUPS) t.costs[g] += b.costs[g];
    }
    t.label = which === 'year' ? `Year ${at.year}` : `${SEASONS[at.season]}, year ${at.year}`;
    return t;
  }
}

// Operating recovery (SPEC §8): fares, subsidy and bike share's income over running costs, without what drivers pay or what
// charging and parking them costs.
export const recovery = (b) => {
  const cost = b.cost - b.costs.lots - b.costs.pricing;
  return cost ? (b.fares + b.subsidy + b.share) / cost : 0;
};

// "$412M", "$1.2B", "−$3.4M", "$850k".
export function money(x, signed = false) {
  const a = Math.abs(x);
  const s = a >= 1e9 ? `$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(a / 1e6).toFixed(a >= 100e6 ? 0 : 1)}M`
    : a >= 1e3 ? `$${Math.round(a / 1e3)}k` : `$${Math.round(a)}`;
  return x < 0 ? `−${s}` : signed && x > 0 ? `+${s}` : s;
}

export const dayLabel = (day) => {
  const d = dateOf(day * 1440);
  return `${DAYS[d.dow]}, ${SEASONS[d.season]} year ${d.year}`;
};
