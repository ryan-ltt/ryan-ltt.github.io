// The Statistics tab's numbers (player's ask 2026-12-19): one small record a day, kept in this browser, from the
// day's finished trips (the worker's 'trips'), its ledger (boardings and crowding by line) and its books (finance).
// Day 1 is the city as inherited: the same record made from the seeded first Monday (pipeline/seed_monday.mjs →
// monday.json stats), so every save compares against the same day.
import { store } from './store.js';
import { MODES } from '../sim/travel.js';
import { PURPOSES } from '../sim/trips.js';
import { ECONOMY } from './finance.js';

const KEY = 'citydev.stats.v1';
const TRANSIT = MODES.indexOf('transit');
export const BOARD_MODES = [['subway', 'Subway'], ['lrt', 'LRT'], ['streetcar', 'Streetcar'], ['bus', 'Bus'], ['regional', 'GO and UP Express']];

// From the day's trips: {day, kind, modes: people by mode (MODES order), mins: their door-to-door minutes summed,
// pAll / pTr: trips and transit trips by purpose (PURPOSES order), hAll / hTr: by the hour they started,
// inCar / inTr: people entering the city by car or lift / by transit, devAll / devTr: trips by developments'
// people (their residents, and their workers' trips to work)}. All real people.
// schools: ids of parks and schools (their counts are visits, not their people's trips).
export function tripStats(m, schools = new Set()) {
  const k = m.k;
  const modes = new Array(MODES.length).fill(0);
  const mins = new Array(MODES.length).fill(0);
  const pAll = new Array(PURPOSES.length).fill(0);
  const pTr = new Array(PURPOSES.length).fill(0);
  const hAll = new Array(24).fill(0);
  const hTr = new Array(24).fill(0);
  for (let i = 0; i < m.n; i++) {
    const md = m.mode[i];
    const tr = md === TRANSIT;
    modes[md] += k;
    mins[md] += m.min[i] * k;
    pAll[m.purpose[i]] += k;
    hAll[m.hour[i] % 24] += k;
    if (tr) { pTr[m.purpose[i]] += k; hTr[m.hour[i] % 24] += k; }
  }
  let inCar = 0, inTr = 0, devAll = 0, devTr = 0;
  for (const [, car, transit] of m.gates ?? []) { inCar += car; inTr += transit; }
  for (const [id, all, transit] of m.devs ?? []) if (!schools.has(id)) { devAll += all * k; devTr += transit * k; }
  return { day: m.day, kind: m.kind, modes, mins, pAll, pTr, hAll, hTr, inCar, inTr, devAll, devTr };
}

// From the day's ledger: boardings by mode (BOARD_MODES; modeOf(line id) → one of them), on your own new lines,
// and people left behind; top: the 8 busiest lines [id, boardings], worst: the 5 leaving the most behind [id, people].
// Real people.
export function ledgerStats(ledger, modeOf, own = () => false) {
  const board = Object.fromEntries(BOARD_MODES.map(([m]) => [m, 0]));
  let mine = 0, left = 0;
  for (const [id, v] of Object.entries(ledger.lines ?? {})) {
    const m = modeOf(id);
    board[m in board ? m : 'bus'] += v.boardings;
    if (own(id)) mine += v.boardings;
    left += v.leftBehind ?? 0;
  }
  const rows = Object.entries(ledger.lines ?? {});
  const top = rows.map(([id, v]) => [id, Math.round(v.boardings)]).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const worst = rows.filter(([, v]) => v.leftBehind > 0).map(([id, v]) => [id, Math.round(v.leftBehind)]).sort((a, b) => b[1] - a[1]).slice(0, 5);
  return { board, mine, left, top, worst };
}

// From the day's books (finance.bookOf): fares and the running cost of the service hours (vehicle-hours by mode;
// not upkeep or the team, which depend on the save's fleet), in the day's own dollars (not booked × 365/28).
export function dayMoney(b) {
  const S = ECONOMY.bookScale;
  const c = b.costs;
  return { fares: b.fares / S, op: ((c.rapid ?? 0) + (c.streetcar ?? 0) + (c.regional ?? 0) + (c.bus ?? 0)) / S };
}

export class StatsLog {
  constructor() {
    const s = JSON.parse(store.getItem(KEY) ?? 'null');
    this.days = s?.days ?? [];
  }

  // A day's record (one a day: a day measured again replaces it).
  add(rec) {
    this.days = [...this.days.filter((d) => d.day !== rec.day), rec].sort((a, b) => a.day - b.day);
    this.save();
  }

  save() { store.setItem(KEY, JSON.stringify({ days: this.days })); }

  latest(kind = null) { return [...this.days].reverse().find((d) => !kind || (kind === 'weekday' ? d.kind === 'weekday' : d.kind !== 'weekday')) ?? null; }
}
