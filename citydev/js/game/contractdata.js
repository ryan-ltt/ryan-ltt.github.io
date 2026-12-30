// Every contract number in one place (SPEC §7.16: tuned in playtesting). Money in dollars, people real people,
// time in weekly checks (a game week is a season).

export const ISSUERS = {
  city: { label: 'City of Toronto', short: 'City', weight: 1.0 },
  metrolinx: { label: 'Metrolinx', short: 'Metrolinx', weight: 1.3 },
  employers: { label: 'Employers & institutions', short: 'Employers', weight: 1.15 },
  community: { label: 'Community groups', short: 'Community', weight: 0.7 },
  developers: { label: 'Developers', short: 'Developers', weight: 1.2 },
  // Motorists, trucking and suburban business groups (SPEC §7.2, M7 stage 1): road projects and links.
  drivers: { label: 'Drivers & freight', short: 'Drivers', weight: 1.1 },
};

export const FAMILIES = {
  coverage: { label: 'Coverage', unit: 4000, deadline: 2, sustain: 2 }, // unit: per resident brought into reach
  commute: { label: 'Commute flow', unit: 90000, deadline: 3, sustain: 3 }, // per extra commuter on transit
  share: { label: 'Destination access', unit: 15000, deadline: 3, sustain: 3 }, // per extra transit trip a day
  relief: { label: 'Crowding relief', unit: 1800, deadline: 2, sustain: 3 }, // per person fewer left behind
  connect: { label: 'Connect a development', unit: 40000, deadline: 12, sustain: 4 }, // per person riding at the target
  civic: { label: 'Park and school', unit: 40000, deadline: 12, sustain: 4 }, // per pupil's seat
  partner: { label: 'Build on the line', unit: 20000, deadline: 16, sustain: 4 }, // per home suggested
  gateway: { label: 'Gateway', unit: 10000, deadline: 4, sustain: 3 }, // per person fewer driving in a weekday
  weekend: { label: 'Weekend destination', unit: 15000, deadline: 3, sustain: 3 }, // per extra transit trip a day
  event: { label: 'Big event', unit: 300, deadline: 1, sustain: 0 }, // per fan, paid in full if met
  jobs: { label: 'Job-centre access', unit: 300, deadline: 3, sustain: 3 }, // per resident brought within reach
  // A street link (M7 stage 1): streets of yours joining the city's that reach the places named; paid the typical
  // cost of building it (gap: a collector along the places, LINK) × the issuer's weight, so a well-drawn street pays.
  link: { label: 'Street link', unit: 1, deadline: 8, sustain: 1 },
  // Traffic relief (M7 stage 1 part 2): per vehicle-hour of delay cut on the stretch each weekday evening peak.
  traffic: { label: 'Traffic relief', unit: 60000, deadline: 8, sustain: 3 },
  transitway: { label: 'Transit priority', unit: 5e6, deadline: 6, sustain: 3 }, // per bus-minute cut along the stretch
};
export const LINK = { endM: 100, placeM: 150, detour: 1.3, margin: 1.25 }; // join within endM of an end; pass within placeM of a place

// Development contracts (SPEC §6.4, M6 stage 4), from the Developers, offered where land value is high or rising.
// connect (developer-led): the developer picks the site and design; taken, it is announced and built (untaken, it
// isn't). Judged on the transit share of its people's weekday trips (residents', or workers' for workplaces) once
// it is open, with `afterOpen` weekly checks to get there. partner (build on the line): you pick the site within
// `radiusM` of the named stations and its design, pay `share` of the cost as work starts, and earn `share` of
// its rent (`rentYield` of the cost a year × occupancy) from opening; the target is `fullBy` occupancy, which
// takes good transit. Its deadline restarts when the site is picked.
export const DEVS = {
  firms: ['Harbourline Homes', 'Ravine Capital', 'Kestrel Urban'], // fictional
  perBoard: 1, // of each kind
  connect: {
    minScore: 0.45, // zones with at least this land value access score, weighted by score × (1 + 10 × its rise)
    homes: [300, 2000], jobs: [500, 3000], // a size in between, at random
    above: 0.1, // target: the neighbourhood's transit share + this, to the next 5%
    afterOpen: 4, // weekly checks after opening to reach the target
    perHome: 2.2,
    lotM: 400, lotM2: 2000, // the site: the biggest surface parking lot this big this near the zone's centre, if any
    railM: 60, // and never this near surface or elevated rail track (2026-12-19)
  },
  // The community's park and school on a developer's lot (a conflicting pair, SPEC §7.12).
  civic: {
    seats: [400, 800], // pupils, at random
    above: 0.2, // target: the neighbourhood's school and leisure trips on foot, by bike or transit + this, to the next 5%
    // (a new school draws its nearest pupils, so it starts above its neighbourhood: 65% against about 50% in a test)
    target: [0.5, 0.9],
    afterOpen: 4,
  },
  partner: {
    radiusM: 500,
    stations: 3, // a station and the nearest on its line within…
    alongM: 2500, // …this far
    homes: [300, 1500], // suggested, at random
    share: 0.3, rentYield: 0.05, fullBy: 0.8,
    fillChecks: 8, // weekly checks after the build to reach `fullBy`
  },
  // Public housing (Build → Public housing, player's ask 2026-12-19): your own homes within `radiusM` of a subway
  // or LRT station, no contract. No developer pays in: you pay `pay` × the cost (public builders pay more) and keep
  // all the rent, at the lower `rentYield` of public housing.
  // A GO or UP Express station counts too where its trains (all its lines together, each way) run at least `goTph`
  // an hour in every weekday hour of `goHours` (every 15 min, 7am to 7pm: today only UP Express; GO lines get there
  // with your timetable). Player's ask 2026-12-21.
  public: { use: 'homes', title: 'Public housing', radiusM: 500, pay: 1.2, rentYield: 0.03, budget: 200e6, goTph: 4, goHours: [7, 19] },
  // Offices of your own (Build → Offices, player's ask 2026-12-24): the same places and price, at the market's rents.
  offices: { use: 'offices', title: 'Offices', pay: 1.2, rentYield: 0.05, budget: 200e6 },
};

// A development's site cleared of homes (sim/growth.js): Community standing −1 per `perPoint` residents displaced (to
// the half point), at most `max`, when it was your choice (a contract taken or your own). Player's ask 2026-12-19.
export const DISPLACE = { perPoint: 100, max: 5 };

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
    share: 0.25, // the target adds this share of the commuters not yet within the limit (at least minGap)
    minGap: 500,
    most: 0.8, // a target never asks for more than this share of the usual commuters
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
  boardSize: 7, // offers on the board at once
  perFamily: 2, // at most this many of a family on the board
  slots: 3, // active contracts at once (SPEC §7.6)
  offerChecks: 2, // an offer expires after this many weekly checks untaken
  split: { advance: 0.2, onTarget: 0.4, sustain: 0.4 }, // of the total pay (SPEC §7.10)
  clawback: 0.5, // of what was paid, on failure or abandoning
  minPay: 4e6,
  maxPay: 90e6,
  coverage: { walkM: 400, maxHeadway: 10, minResidents: 8000, below: 55 }, // %; frequent = every 10 min or better
  commute: { minPeople: 400, minCarShare: 0.35, minKm: 3, amFrom: 5, amTo: 9, share: 0.2, minGap: 100, most: 0.85 },
  share: { minTrips: 20000, below: 0.35 },
  // (a line's usual weekday: the median of the last `days` weekdays, as one day swings a lot with bunching)
  relief: { minLeft: 3000, keep: 0.5, days: 5 },
  // Gateways (M6 stage 6): road crossings by side of the city; a side with this many people driving in a weekday
  // gets offers to cut that by `cut`.
  // Traffic relief: a stretch losing at least minLost vehicle-hours an evening peak, minDelay minutes over free flow;
  // the target cuts `cut` of its delay.
  traffic: { minLost: 300, minDelay: 2, cut: 0.25 },
  // Bus lanes against keeping a road moving (a conflicting pair, M7 stage 2): on a jammed street (not a highway) where
  // a bus is held up at least minDelay minutes, the community wants half that cut (cut), drivers want the drive no
  // more than `slack` slower than now, paid as if keeping `keepShare` of its delay off.
  lanes: { minDelay: 1, cut: 0.5, slack: 0.1, keepShare: 0.05 },
  gateway: {
    minCars: 20000, cut: 0.05,
    sides: [ // the first whose test a crossing passes
      { name: 'the Pickering boundary', test: (lon) => lon >= -79.2 },
      { name: 'the Mississauga boundary', test: (lon, lat) => lon < -79.54 && lat < 43.725 },
      { name: 'the Brampton and Vaughan boundary', test: (lon) => lon < -79.54 },
      { name: 'Steeles Avenue', test: () => true },
    ],
  },
  // Job centres: the zones with the most jobs within radiusM (at least minJobs, apartM from a bigger one), their core
  // the zones within coreM; offered where under `below` of the city's residents are within maxMin clock minutes
  // (access.js bins of binMin), target + max(minGain, gain × now) to the next 10,000.
  jobs: { radiusM: 1000, minJobs: 12000, apartM: 3000, coreM: 500, maxMin: 45, binMin: 5, below: 0.3, gain: 0.15, minGain: 50000 },
  // Weekend destinations: places of these kinds with the zones within radiusM, at least minTrips a weekend day
  // into them and under `below` by transit; target + max(minGain, gain × all trips there).
  weekend: {
    kinds: ['park', 'beach', 'mall', 'stadium', 'attraction', 'zoo', 'theme_park', 'nature_reserve'],
    radiusM: 600, minTrips: 5000, below: 0.35, gain: 0.06, minGain: 300,
  },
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
  // Street space for transit (M7 stage 2), on opening: per km of lane (one way) or of street, each issuer's change, and
  // the most one project moves it. A parking lane costs drivers less (they keep their lanes); signal priority nothing.
  lanes: {
    buslane: { drivers: -1, community: 0.5 },
    parking: { drivers: -0.4, community: 0.3 },
    transit: { drivers: -3, community: 1 },
    // (M7 stage 3) A road diet costs drivers a lane; a lane from parking costs them less; paint, little; a car-free
    // street, as a transit-only one. Community groups like them all.
    diet: { drivers: -1, community: 0.6 },
    bikeParking: { drivers: -0.4, community: 0.5 },
    painted: { drivers: -0.1, community: 0.3 },
    carfree: { drivers: -3, community: 1.5 },
    // (M7 stage 4) A street made one-way carries drivers better and is worse to live on, and the reverse when it is made
    // two-way again; a lower limit, per 10 km/h (raised again, the reverse); traffic calming.
    oneway: { drivers: 0.3, community: -0.3 },
    twoway: { drivers: -0.3, community: 0.3 },
    speed: { drivers: -0.4, community: 0.3 },
    calm: { drivers: -0.4, community: 0.5 }, // (a street removed: streets.js REMOVE and REMOVED_LAND)
    max: 8,
  },
  bikeshare: { opened: 0.05, removed: -0.1 }, // Community, per bike share station (M7 stage 5)
  // Pricing (M7 stage 6): per dollar of a congestion charge or a day's parking levy, in full where it reaches this many
  // vehicles a weekday; at most `max` for one area. Lowered or removed, it comes back.
  pricing: { charge: { drivers: -0.8, community: 0.3 }, levy: { drivers: -0.6, community: 0.2 }, reach: 100e3, max: 15 },
  slotsPer: 3, // one more contract slot for each this many completed…
  maxSlots: 6, // …up to this
};

// Daily judging (feedback after M6): a held contract is met once its target holds this many measured days in a
// row (weekdays; a weekend contract, weekend days), then paid the rest at once. Deadlines still count weeks. Crowding
// relief is held on the median of its last 3 weekdays instead (2 of 3 under the target): a line's count swings.
export const HOLD = { days: 3, easy: 2, easyFamilies: ['coverage', 'partner', 'connect', 'civic'], weekend: 2 };
// Judged on the median of the last days held (2 of any 3 on target): their counts swing from day to day, a line's
// with bunching, a commute's with who goes in to the office that day.
export const onMedian = (c) => c.family === 'relief' || c.family === 'commute';
export const holdOf = (c) => (c.family === 'link' ? 1 : c.family === 'weekend' ? HOLD.weekend : HOLD.easyFamilies.includes(c.family) ? HOLD.easy : HOLD.days);

// Overachievement (SPEC §7.10): the held part of the pay × (1 + bonus), the bonus growing to `max` at `at` × the
// target (the average over the days held).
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
// Arcs (SPEC §7.15, M6 stage 7, js/game/arcs.js).
// Organic infill (SPEC §6.6, M6 stage 9): small buildings without a contract where land value rises near
// frequent transit. Scenery that adds a few people, never the main loop.
export const INFILL = {
  perWeek: 3, // at most, citywide
  minRise: 0.03, // a zone's land value at least this much above the start
  frequentM: 400, // and a frequent stop this close
  minPeople: 300, // residents and jobs: built-up places only
  quietDays: 28, // never in a zone with a development begun, or open less than this
  spreadM: 180, // a spot this far from the zone's centre at most
  highwayM: 80, // and at least this far from a motorway, facing a street of its own (feedback after M6)
  railM: 60, // and from surface or elevated rail track (2026-12-19)
  spacingM: 80, // and this far from any other development
  jobsShare: 0.3, // a zone with jobs above this share of its residents gets main-street buildings
  apartment: { homes: [30, 90] },
  mainstreet: { homes: [10, 40], jobs: [10, 30] },
  announceDays: 3,
  buildDays: [10, 20],
};

export const ARCS = {
  maxActive: 3, // arcs running at once (one per home area)
  fastKmh: 13, // a streetcar run (as the crow flies) already this quick needs no contract
  strong: 1.2, // a step is strong when its result closes this much of the gap from start to target
  offerChecks: 3, // weekly checks an arc's offer stays on the board
  dormantChecks: 8, // an arc whose first offer expired unanswered can start again after this many
  waitChecks: 4, // a step whose contracts can't be made yet counts as met after this many
  inbox: 60, // messages kept
  fromCheck: 2, // the first arc can start at the end of week 2, so it arrives with week 3
  spacing: 4, // weekly checks (a game year) at least between arcs starting
  quiet: 8, // weekly checks with no arc starting before a templated one does, launch arcs still waiting or not
  // A typical line's mix of grades, for a named project's envelope or a rail contract given its km.
  typical: { subway: { tunnel: 0.6, elevated: 0.4 }, lrt: { tunnel: 0.3, surface: 0.7 } },
  // A finale's skyline: towers over homes and shops, built by developers at the district's site.
  skyline: { strong: { towers: 4, budget: 1.0e9 }, recovered: { towers: 2, budget: 0.4e9 } },
  // Templated arcs (stage 9), once the ten launch arcs are finished or none has started for a while (quiet): where
  // each template's finder looks.
  template: {
    downtownKm: 3, // employment districts and malls are found outside downtown (it is one already)
    stationM: 1000, // an employment district's biggest workplace within this of a rapid station
    employJobs: 10000, employRise: 0.02, // an employment district: jobs in the neighbourhood, land value risen since the start
    towerRise: 0.03, // a tower cluster: the station's land value risen since the start
    mallStationM: 1000, // a mall this near a rapid station redevelops with a partnership, else on its own site
    mallCoverage: 80, // malls are found where fewer than this % of residents are near frequent service
    corridorM: 300, corridorKm: [4, 15], // a corridor's neighbourhoods: zones this near the line; its LRT's km
    industrialRatio: 3, industrialJobs: 1000, // industrial land: zones with this many jobs, and per resident, and
    // land cheaper per person (jobs + residents) than the city's median zone (offices are dear; warehouses aren't)
  },
};

export const CONFLICT = { chance: 0.5, expressFactor: 1.2, civic: 0.5 }; // chance a board top-up adds a pair; tighter
// time limit; chance the pair is towers against a park and school (else express against local stops)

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

// Big events (SPEC §5.5, §7.6, M6 stage 6): from weekly check `fromCheck`, a `chance` each check (none held, after
// `cooldown` checks) of an event at a venue `ahead` days on; fans × 0.8–1 of the venue's, in the evening (weekends:
// half in the afternoon) for `hours`. A City order: no slot, can't be refused; target the usual weekend transit
// share of trips to the venue's area + `vsUsual` (fans come from all over, so they start lower: tested 24.5% at
// Rogers Centre against 35% usual), to the next 5%, within `target`; paid perFan × fans if met, `fail` if not.
export const EVENTS = {
  fromCheck: 1, chance: 0.5, cooldown: 1, ahead: [7, 13],
  evening: 19 * 60, afternoon: 13 * 60, hours: 3,
  vsUsual: -0.05, target: [0.2, 0.7], perFan: 300,
  fail: { city: -5, community: -3 },
  venues: { // capacities, rounded
    'Rogers Centre': { fans: 40000, what: ['a baseball game', 'a concert'] },
    'Rogers Stadium': { fans: 50000, what: ['a stadium concert'] },
    'BMO Field': { fans: 30000, what: ['a soccer match', 'a football game'] },
    'Scotiabank Arena': { fans: 19000, what: ['a hockey game', 'a basketball game', 'a concert'] },
    'Sobeys Stadium': { fans: 12000, what: ['a tennis final'] },
    'Coca-Cola Coliseum': { fans: 8000, what: ['a hockey game'] },
  },
};
