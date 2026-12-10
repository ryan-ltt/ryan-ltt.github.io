// The player's bus network (SPEC §6.2, §6.3, §12.1): routes as drawn, turned into lines for the simulation, and
// autosaved to localStorage. Money comes in M4: until then a route shows the buses it needs, nothing limits it.
//
// A route: {id, ref, name, colour, vehicle, headways, waypoints, removed, added (the player's stop changes, see
// busroutes.js), dirs: [{path, lengthM, stops: [{id, key, name, lon, lat, m}], edges, ends, signals}] (outbound,
// inbound; the street edges driven, for road times), count, runMin (weekday minutes end to end, [out, back] per
// service period, estimated when drawn)}. Routes saved before both directions were routed (path and stops
// instead of dirs) or before road times (no edges) are routed again on load.

import { MODE, SERVICE_PERIODS } from '../sim/transit.js';

const KEY = 'citydev.network.v1';
export const KINDS = [['weekday', 'Weekday'], ['saturday', 'Sat'], ['sunday', 'Sun']];
export const VEHICLES = {
  standard: { label: '12 m bus', capacity: 51 },
  articulated: { label: 'Articulated bus', capacity: 77 },
};
// Minutes between buses a player can pick; 0 = no service.
export const HEADWAYS = [0, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30];
const DEFAULT_HEADWAYS = { weekday: [0, 10, 15, 10, 20], saturday: [0, 15, 15, 15, 20], sunday: [0, 20, 15, 15, 20] };
export const PALETTE = ['#d6336c', '#1c7ed6', '#2b8a3e', '#e8590c', '#7048e8', '#0c8599', '#c2255c', '#5c940d',
  '#a61e4d', '#364fc7', '#d9480f', '#087f5b'];
const LAYOVER = 1.1; // a round trip takes this much longer than driving it, for recovery time at the ends
const FIRST_NUMBER = 7; // route numbers start above the subway lines' (1–6), like the TTC's

export class Network {
  constructor() {
    this.routes = [];
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (saved?.routes) this.routes = saved.routes;
    } catch (e) {
      console.warn('Could not read the saved bus network', e);
    }
  }

  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ version: 1, routes: this.routes }));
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
    return {
      id: `B${n}`, ref: String(n), name: '', colour: PALETTE[this.routes.length % PALETTE.length],
      vehicle: 'standard', waypoints: [], removed: [], added: [], dirs: [], count: 0,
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

  // The lines for the simulation (rail.json's line format, plus definitions of the route's street stops).
  lineDefs() {
    return this.routes.filter((r) => !needsRouting(r)).map((r) => lineDef(r));
  }
}

export const needsRouting = (r) => !r.dirs?.length || !r.dirs[0].edges;

export function lineDef(r) {
  const tripsPerHour = {};
  for (const [kind] of KINDS) {
    const tph = new Array(24).fill(0);
    SERVICE_PERIODS.forEach((P, p) => {
      const h = r.headways[kind][p];
      for (let hour = P.from; hour < P.to; hour++) tph[hour] = h ? 60 / h : 0;
    });
    tripsPerHour[kind] = tph;
  }
  return {
    id: r.id, ref: r.ref, name: routeName(r), mode: 'bus', colour: r.colour,
    vehicle: { capacity: VEHICLES[r.vehicle].capacity }, tripsPerHour,
    services: r.dirs.map((d, i) => ({ path: d.path, oneWay: i ? 'back' : 'out', stops: d.stops.map((s) => [s.id, s.m]),
      road: { edges: d.edges, ends: d.ends, signals: d.signals, stopAt: d.stops.map((s) => s.m) } })),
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
export function routeStats(r) {
  const dirs = r.dirs ?? [];
  const km = dirs.reduce((t, d) => t + d.lengthM, 0) / Math.max(1, dirs.length) / 1000;
  const m = MODE.bus;
  const flat = dirs.map((d) => (d.lengthM / 1000 / m.cruiseKmh) * 60 + Math.max(0, d.stops.length - 1) * m.dwellMin);
  const run = (p) => (r.runMin?.[p] ?? flat).reduce((a, b) => a + b, 0) / Math.max(1, dirs.length); // one way
  let peak = 0;
  let busHours = 0;
  let slowest = 0;
  SERVICE_PERIODS.forEach((P, p) => {
    const h = r.headways.weekday[p];
    if (!h || !dirs.length) return;
    const buses = Math.ceil((2 * run(p) * LAYOVER) / h);
    peak = Math.max(peak, buses);
    busHours += buses * (P.to - P.from);
    slowest = Math.max(slowest, run(p));
  });
  return { km, oneWay: dirs.length ? run(2) : 0, slowest, peak, busHours, stops: r.count ?? 0 };
}
