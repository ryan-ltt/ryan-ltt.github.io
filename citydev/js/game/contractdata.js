// Every contract number in one place (SPEC §7.16: tuned in playtesting). Money in dollars, people real people,
// time in weekly checks (a game week is a season).

export const ISSUERS = {
  city: { label: 'City of Toronto', short: 'City', weight: 1.0 },
  metrolinx: { label: 'Metrolinx', short: 'Metrolinx', weight: 1.3 },
  employers: { label: 'Employers & institutions', short: 'Employers', weight: 1.15 },
  community: { label: 'Community groups', short: 'Community', weight: 0.7 },
};

export const FAMILIES = {
  coverage: { label: 'Coverage', unit: 4000, deadline: 2, sustain: 2 }, // unit: per resident brought into reach
  commute: { label: 'Commute flow', unit: 90000, deadline: 3, sustain: 3 }, // per extra commuter on transit
  share: { label: 'Destination access', unit: 15000, deadline: 3, sustain: 3 }, // per extra transit trip a day
  relief: { label: 'Crowding relief', unit: 1800, deadline: 2, sustain: 3 }, // per person fewer left behind
};

// Rapid-transit contracts (SPEC §12.3 stage 5): rail-sized commute flows and line relief from Metrolinx, judged on
// outcomes over years, with a capital grant paid as an attached project is built (by its share done: build it for
// less and keep the difference). A missed deadline keeps the grant and what was paid, but costs standing.
export const RAIL = {
  commute: {
    hubs: 12, // the neighbourhoods with the most commuters in…
    toR: 1.5, // …and those within this many km of each, make a destination
    fromR: 2.5, // an origin is a neighbourhood and those within this many km
    minKm: 7, // between them
    minPeople: 2500, // commuters between the two
    minCarShare: 0.3,
    share: 0.25, // the target adds this share of the commuters (at least minGap)
    minGap: 800,
    unit: 90000, // per extra commuter on transit
    costPerKm: 350e6, // a typical solution, for the grant
  },
  relief: {
    minLeft: 8000, // a subway or LRT line leaving this many behind a weekday gets rail-sized relief offers
    keep: 0.3,
    unit: 6000, // per person fewer left behind
    perKm: 2000, // a typical solution: a km of new line for each this many fewer left behind…
    costPerKm: 400e6, // …at this cost
  },
  deadline: 12, // weekly checks: three game years
  sustain: 8, // two years
  offerChecks: 3,
  perBoard: 1, // rapid-transit offers on the board at once
  maxPay: 600e6,
  grantShare: 0.5, // of a typical solution's cost
  servesM: 1000, // an attached project needs a station this close to the origin areas (or the crowded line)
  failMore: 1.5, // standing lost on failing × this
  // Provincial orders (SPEC §7.6): non-refusable, no slot, the whole typical cost as a funding envelope.
  order: { fromCheck: 8, cooldown: 12, grantShare: 1, payShare: 0.5, fail: { metrolinx: -15, city: -5 } },
};

export const TUNING = {
  boardSize: 6, // offers on the board at once
  perFamily: 2, // at most this many of a family on the board
  slots: 3, // active contracts at once (SPEC §7.6)
  offerChecks: 2, // an offer expires after this many weekly checks untaken
  split: { advance: 0.2, onTarget: 0.4, sustain: 0.4 }, // of the total pay (SPEC §7.10)
  clawback: 0.5, // of what was paid, on failure or abandoning
  minPay: 4e6,
  maxPay: 90e6,
  coverage: { walkM: 400, maxHeadway: 10, minResidents: 8000, below: 55 }, // %; frequent = every 10 min or better
  commute: { minPeople: 400, minCarShare: 0.35, minKm: 3, amFrom: 5, amTo: 9, share: 0.2, minGap: 100 },
  share: { minTrips: 20000, below: 0.35 },
  relief: { minLeft: 3000, keep: 0.5 },
};

// Standing with each issuer, 0–100 (SPEC §7.2, M4 stage 5).
export const STANDING = {
  start: 50,
  payWeight: [0.85, 1.15], // pay × this, from standing 0 to 100 (SPEC §7.10: a little)
  graceFrom: 70, // at or above: one more week to reach a target
  fewOffersBelow: 25, // below: half as many offers
  cooldownChecks: 2, // after a failure: no new offers from that issuer for this long
  complete: (difficulty) => 4 + 2 * difficulty,
  fail: (difficulty) => -(6 + 2 * difficulty),
  conflictLost: -4, // the issuer of an offer withdrawn because you took its rival
  subsidy: [0.8, 1.2], // the City's subsidy per trip × this, from City standing 0 to 100
  // Fare changes (SPEC §8.1): per 10% rise in the fare index; cuts earn back a third of that, at most 3 a change.
  fareRise: { community: -4, city: -2 },
  slotsPer: 3, // one more contract slot for each this many completed…
  maxSlots: 6, // …up to this
};

// Overachievement (SPEC §7.10): sustained pay × (1 + bonus), the bonus growing to `max` at `at` × the target.
export const BONUS = { max: 0.5, at: 1.5 };

// Negotiation (SPEC §7.11): up to `counters` per offer. Each lever's change, and how willing issuers are.
export const NEGOTIATE = {
  counters: 2,
  levers: {
    time: { label: 'More time', detail: '+1 week, −10% pay', ease: 0.15 },
    target: { label: 'Lower target', detail: 'target ¼ easier, −25% pay', ease: 0.1 },
    payTime: { label: 'More pay, less time', detail: '+20% pay, −1 week', ease: -0.1 },
    payTarget: { label: 'More pay, higher target', detail: '+20% pay, target ¼ harder', ease: -0.05 },
  },
  accept: (standing) => 0.2 + 0.6 * (standing / 100), // chance of accepting outright, before `ease`
  pushCost: -1, // standing lost when a request for more pay is declined
};

// Conflicting pairs (SPEC §7.12): an employer's express commute from an area, against the community's wish for
// local stops (coverage) there.
export const CONFLICT = { chance: 0.5, expressFactor: 1.2 }; // chance a board top-up adds a pair; tighter time limit

// Political motions (SPEC §7.6): a neighbourhood badly served for long enough gets a council motion, a coverage
// mandate that takes no slot and can't be refused or negotiated.
export const MOTION = {
  residents: 15000, // neighbourhoods at least this big…
  below: 25, // …with coverage under this % …
  checks: 4, // …for this many weekly checks in a row
  gapPoints: 20, // target: coverage + this
  deadline: 3,
  sustain: 2,
  payShare: 0.5, // of a normal offer's pay
  cooldown: 3, // checks between motions
  fail: { city: -12, community: -6 },
};
