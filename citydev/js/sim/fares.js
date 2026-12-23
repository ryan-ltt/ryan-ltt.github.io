// Fare policy (SPEC §8.1): the player's fare rules and the local fare each rider pays.
//
// - Structure: a flat fare, or distance-based (a base plus a rate per km of straight-line distance, up to a most).
// - Discounts by rider type, as a share off the adult fare. A rider gets the best one they qualify for:
//   children (12 and under), youth (13-19), post-secondary students, seniors (65+), and Fair Pass (low income).
// - Off-peak: a share off outside the weekday rushes (6-10 and 15-19) and all weekend.
// - Monthly fare cap (TTC from Sept 2026): after `cap` paid trips in a month the rest are free. A rider's month is
//   estimated from their transit trips on the last weekday and the last weekend day; a rider past the cap pays,
//   and feels, the average: fare × cap ÷ trips a month.
// - GO at the local fare: GO and UP trips entirely inside the city cost the local fare instead of GO's distance
//   fare (otherwise One Fare: the higher of the two).
// Defaults are the TTC's PRESTO fares in December 2026.

export const DEFAULT_FARES = {
  structure: 'flat', // or 'distance'
  adult: 3.3,
  base: 2.25, // distance: dollars to board…
  perKm: 0.2, // …plus this a km…
  most: 6, // …up to this
  // Percent off the adult fare, from TTC PRESTO fares: youth $2.35, senior $2.25, Fair Pass $2.10.
  discount: { child: 100, youth: 29, student: 0, senior: 32, fairPass: 36 },
  offPeak: 0, // percent off
  cap: 47, // paid trips a month; 0 for no cap
  goLocal: false,
};

export const RIDER_TYPES = [
  ['child', 'Children', '12 and under'],
  ['youth', 'Youth', '13-19'],
  ['student', 'Students', 'post-secondary'],
  ['senior', 'Seniors', '65+'],
  ['fairPass', 'Fair Pass', 'low income'],
];

// Real days of each kind in a month, for the monthly cap.
const WEEKDAYS_A_MONTH = 21.7;
const WEEKEND_DAYS_A_MONTH = 8.7;

const clamp = (x, lo, hi, d) => (Number.isFinite(+x) ? Math.min(hi, Math.max(lo, +x)) : d);

// A complete, valid policy from a saved or edited one.
export function normalizeFares(p = {}) {
  const D = DEFAULT_FARES;
  const discount = {};
  for (const [k] of RIDER_TYPES) discount[k] = clamp(p.discount?.[k], 0, 100, D.discount[k]);
  return {
    structure: p.structure === 'distance' ? 'distance' : 'flat',
    adult: clamp(p.adult, 0, 20, D.adult),
    base: clamp(p.base, 0, 20, D.base),
    perKm: clamp(p.perKm, 0, 2, D.perKm),
    most: clamp(p.most, 0, 40, D.most),
    discount,
    offPeak: clamp(p.offPeak, 0, 100, D.offPeak),
    cap: Math.round(clamp(p.cap, 0, 200, D.cap)),
    goLocal: !!p.goLocal,
  };
}

const AGE_UNDER5 = 0;
export const AGE_SCHOOL = 1;
export const SHARE_RIDE = 2.2; // dollars a bike share ride, memberships and single rides together (2025: $17.1M over 7.8M rides)
const AGE_TEEN = 2;
const AGE_SENIOR = 5;
const ROLE_CAMPUS = 3;

// Rider i's discount, as a fraction off.
function discountOf(P, A, i) {
  const age = A.age[i];
  const d = P.discount;
  if (age === AGE_UNDER5 || age === AGE_SCHOOL) return d.child / 100;
  let best = 0;
  if (age === AGE_TEEN) best = Math.max(best, d.youth);
  if (A.role[i] === ROLE_CAMPUS) best = Math.max(best, d.student);
  if (age === AGE_SENIOR) best = Math.max(best, d.senior);
  if (A.lowIncome[i]) best = Math.max(best, d.fairPass);
  return best / 100;
}

export const isPeak = (kind, hour) => kind === 'weekday' && ((hour >= 6 && hour < 10) || (hour >= 15 && hour < 19));

// The local fare rider i pays for a trip of `metres` (straight line), before any monthly cap.
export function localFare(P, A, i, metres, kind, hour) {
  const full = P.structure === 'distance' ? Math.min(P.most, P.base + (P.perKm * metres) / 1000) : P.adult;
  const off = isPeak(kind, hour) ? 0 : P.offPeak / 100;
  return full * (1 - discountOf(P, A, i)) * (1 - off);
}

// Transit trips per rider, for the monthly cap: today's so far, the last weekday's and the last weekend day's.
export class TripCounts {
  constructor(n) {
    this.today = new Uint8Array(n);
    this.weekday = new Uint8Array(n);
    this.weekend = new Uint8Array(n);
  }

  add(i) {
    if (this.today[i] < 255) this.today[i]++;
  }

  // At midnight: today's counts become the usual for that kind of day.
  endDay(kind) {
    (kind === 'weekday' ? this.weekday : this.weekend).set(this.today);
    this.today.fill(0);
  }

  monthly(i) {
    return WEEKDAYS_A_MONTH * this.weekday[i] + WEEKEND_DAYS_A_MONTH * this.weekend[i];
  }

  // The share of the fare rider i pays under a monthly cap of `cap` trips.
  capShare(i, cap) {
    if (!cap) return 1;
    const m = this.monthly(i);
    return m > cap ? cap / m : 1;
  }

  // Riders (agents) whose month passes the cap.
  capped(cap) {
    if (!cap) return 0;
    let n = 0;
    for (let i = 0; i < this.weekday.length; i++) if (this.monthly(i) > cap) n++;
    return n;
  }
}
