// The player's bus network (SPEC §6.2, §6.3, §12.1): routes as drawn, turned into lines for the simulation, and
// autosaved to store. Owned buses limit how often routes run (shortage()).
//
// A route: {id, ref, name, colour, vehicle, headways, padding (PADDING key), waypoints, removed, added (the player's stop changes, see
// busroutes.js), dirs: [{path, lengthM, stops: [{id, key, name, lon, lat, m}], edges, ends}] (outbound,
// inbound; the street edges driven, for road times, found again by its path when the streets change: busroutes.js refit), count, runMin (weekday minutes end to end, [out, back] per
// service period, estimated when drawn)}.

import { store } from './store.js';
import { LAYOVER_MIN, MODE, PADDING, SERVICE_PERIODS } from '../sim/transit.js';

const KEY = 'citydev.network.v1';
export const KINDS = [['weekday', 'Weekday'], ['saturday', 'Sat'], ['sunday', 'Sun']];
export const VEHICLES = {
  standard: { label: '12 m bus', capacity: 51, lengthM: 12 },
  articulated: { label: 'Articulated bus', capacity: 77, lengthM: 18 },
  electric: { label: 'Electric 12 m bus', capacity: 51, lengthM: 12 },
  eartic: { label: 'Electric articulated bus', capacity: 77, lengthM: 18 },
  biartic: { label: '24 m bus', capacity: 110, lengthM: 24, lanes: 0.5 }, // lanes: the share of a route with bus lanes it needs
};
// Whether a route has the bus lanes its buses (or a type of them) need.
export const lanesFor = (r, vehicle = r.vehicle) => (r.laneShare ?? 0) >= (VEHICLES[vehicle].lanes ?? 0);
export const ELECTRIC = { standard: 'electric', articulated: 'eartic' }; // the same bus, electric
// Minutes between buses a player can pick; 0 = no service.
export const HEADWAYS = [0, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30];
const DEFAULT_HEADWAYS = { weekday: [0, 10, 15, 10, 20], saturday: [0, 15, 15, 15, 20], sunday: [0, 20, 15, 15, 20] };
export const PALETTE = ['#d6336c', '#1c7ed6', '#2b8a3e', '#e8590c', '#7048e8', '#0c8599', '#c2255c', '#5c940d',
  '#a61e4d', '#364fc7', '#d9480f', '#087f5b'];
const FIRST_NUMBER = 7; // route numbers start above the subway lines' (1–6), like the TTC's

export class Network {
  constructor() {
    this.routes = [];
    try {
      const saved = JSON.parse(store.getItem(KEY) || 'null');
      if (saved?.routes) this.routes = saved.routes;
    } catch (e) {
      console.warn('Could not read the saved bus network', e);
    }
  }

  save() {
    try {
      store.setItem(KEY, JSON.stringify({ version: 1, routes: this.routes }));
    } catch (e) {
      console.warn('Could not save the bus network', e);
    }
  }

  get(id) {
    return this.routes.find((r) => r.id === id) ?? null;
  }

  // A new route's defaults: the next free number, a colour, standard buses and the default timetable.
  fresh(reserved = []) {
    const used = new Set([...this.routes.map((r) => Number(r.ref)), ...reserved]);
    let n = FIRST_NUMBER;
    while (used.has(n) || (n >= 500 && n < 600)) n++; // the 500s are the streetcars'
    let k = n; // (a renumbered route keeps its id)
    while (this.get(`B${k}`)) k++;
    return {
      id: `B${k}`, ref: String(n), name: '', colour: PALETTE[this.routes.length % PALETTE.length],
      vehicle: 'standard', padding: 'normal', waypoints: [], removed: [], added: [], dirs: [], count: 0,
      headways: structuredClone(DEFAULT_HEADWAYS),
    };
  }

  upsert(route) {
    const r = { ...route, dirs: route.dirs.map((d) => ({ ...d, path: d.path.map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)]) })) };
    delete r.path;
    delete r.stops;
    const i = this.routes.findIndex((x) => x.id === r.id);
    if (i >= 0) this.routes[i] = r;
    else this.routes.push(r);
    this.save();
  }

  remove(id) {
    this.routes = this.routes.filter((r) => r.id !== id);
    this.save();
  }

  // The lines for the simulation (rail.json's line format, plus definitions of the route's street stops). With a
  // fleet ({vehicle: buses owned}), routes short of buses run less often (shortage()).
  lineDefs(fleet = null) {
    const ready = this.routes.filter((r) => !needsRouting(r));
    const short = fleet ? shortage(ready, fleet) : null;
    return ready.map((r) => lineDef(r, short?.[r.vehicle]));
  }
}

// Buses a route needs at a kind of day and service period: a round trip on the padded timetable, with the least
// layover at each end, ÷ headway (as transit.js fleetOf).
export function busesFor(r, kind, p) {
  const h = r.headways[kind][p];
  return h && r.dirs?.length ? Math.ceil((2 * (scheduledMinutes(r, p) + LAYOVER_MIN)) / h) : 0;
}

// Minutes end to end one way on the timetable: the expected run, padded.
export const scheduledMinutes = (r, p) => runMinutes(r, p) * PADDING[r.padding ?? 'normal'];

// Buses all these routes need, by vehicle type, at the busiest kind of day and period: {vehicle: buses}.
export function fleetNeeds(routes) {
  const out = Object.fromEntries(Object.keys(VEHICLES).map((v) => [v, 0]));
  for (const [kind] of KINDS) {
    SERVICE_PERIODS.forEach((_, p) => {
      const sum = Object.fromEntries(Object.keys(VEHICLES).map((v) => [v, 0]));
      for (const r of routes) sum[r.vehicle] += busesFor(r, kind, p);
      for (const v of Object.keys(out)) out[v] = Math.max(out[v], sum[v]);
    });
  }
  return out;
}

// When routes need more buses than are owned, the buses are shared out: every route of that vehicle type runs
// the same fraction of its timetable. {vehicle: {kind: [fraction per period]}} (1 = full service).
export function shortage(routes, fleet) {
  const out = {};
  for (const v of Object.keys(VEHICLES)) {
    out[v] = {};
    for (const [kind] of KINDS) {
      out[v][kind] = SERVICE_PERIODS.map((_, p) => {
        const need = routes.reduce((t, r) => t + (r.vehicle === v ? busesFor(r, kind, p) : 0), 0);
        return need > (fleet[v] ?? 0) ? (fleet[v] ?? 0) / need : 1;
      });
    }
  }
  return out;
}

// A route not routed yet (being drawn), or with no way round a street removed since (broken): it doesn't run.
export const needsRouting = (r) => !r.dirs?.length || !r.dirs[0].edges || !!r.broken;

export function lineDef(r, scale = null) { // scale: {kind: [fraction of the timetable run, per period]}
  const tripsPerHour = {};
  for (const [kind] of KINDS) {
    const tph = new Array(24).fill(0);
    SERVICE_PERIODS.forEach((P, p) => {
      const h = r.headways[kind][p];
      for (let hour = P.from; hour < P.to; hour++) tph[hour] = h ? (60 / h) * (scale?.[kind][p] ?? 1) : 0;
    });
    tripsPerHour[kind] = tph;
  }
  // The buses it runs, by kind of day and period: what it needs, or its share when buses are short.
  const buses = Object.fromEntries(KINDS.map(([kind]) => [kind, SERVICE_PERIODS.map((_, p) => {
    const need = busesFor(r, kind, p);
    const f = scale?.[kind][p] ?? 1;
    return f >= 1 ? need : f > 0 ? Math.max(1, Math.floor(need * f + 1e-9)) : 0;
  })]));
  return {
    id: r.id, ref: r.ref, name: routeName(r), mode: 'bus', colour: r.colour, padding: r.padding ?? 'normal', buses,
    vehicle: { capacity: VEHICLES[r.vehicle].capacity, lengthM: VEHICLES[r.vehicle].lengthM }, tripsPerHour,
    services: r.dirs.map((d, i) => ({ path: d.path, oneWay: i ? 'back' : 'out', stops: d.stops.map((s) => [s.id, s.m]),
      road: { edges: d.edges, ends: d.ends, stopAt: d.stops.map((s) => s.m) } })),
    stops: r.dirs.flatMap((d) => d.stops.map(({ id, name, lon, lat }) => ({ id, name, lon, lat }))),
  };
}

// The route's name: the player's, else the busiest street it runs along, from its stop names.
export function routeName(r) {
  if (r.name) return r.name;
  const count = new Map();
  for (const s of r.dirs?.[0]?.stops ?? r.stops ?? []) {
    const street = s.name.split(' at ')[0];
    if (/ (Avenue|Street|Road|Drive|Boulevard|Parkway|Way|Lane|Crescent|Court|Place|Trail|Gate)\b/.test(street)) {
      count.set(street, (count.get(street) || 0) + 1);
    }
  }
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0].replace(/ (Avenue|Street|Road|Drive|Boulevard)( (East|West|North|South))?$/, '') : `Route ${r.ref}`;
}

// What a route takes to run: km one way (the mean of the two directions); minutes end to end at midday and at the
// slowest period (from the road-time estimate, runMin); buses needed at the busiest period (round trip with
// recovery time ÷ headway); bus-hours on a weekday.
// Minutes end to end, one way (the mean of the two directions), for buses leaving in service period p.
function runMinutes(r, p) {
  const dirs = r.dirs ?? [];
  if (r.runMin?.[p]) return r.runMin[p].reduce((a, b) => a + b, 0) / Math.max(1, dirs.length);
  const m = MODE.bus; // no road-time estimate: the flat speed
  return dirs.reduce((t, d) => t + (d.lengthM / 1000 / m.cruiseKmh) * 60 + Math.max(0, d.stops.length - 1) * m.dwellMin, 0)
    / Math.max(1, dirs.length);
}

export function routeStats(r) {
  const dirs = r.dirs ?? [];
  const km = dirs.reduce((t, d) => t + d.lengthM, 0) / Math.max(1, dirs.length) / 1000;
  const run = (p) => runMinutes(r, p);
  let peak = 0;
  let busHours = 0;
  let slowest = 0;
  SERVICE_PERIODS.forEach((P, p) => {
    const h = r.headways.weekday[p];
    if (!h || !dirs.length) return;
    const buses = busesFor(r, 'weekday', p);
    peak = Math.max(peak, buses);
    busHours += buses * (P.to - P.from);
    slowest = Math.max(slowest, run(p));
  });
  return { km, oneWay: dirs.length ? run(2) : 0, scheduled: dirs.length ? scheduledMinutes(r, 2) : 0, slowest, peak, busHours,
    stops: r.count ?? 0 };
}
