// Bus lanes, transit-only streets and signal priority (SPEC §12.5 stage 2): which way along which street edge a
// lane is reserved for transit, and when. The city's come from its by-laws (streets.json busHrs, pipeline/buslanes.py);
// yours from street plans you opened (js/game/streets.js streetsForSim): {type: 'buslane', ways: [[edge, 1 along
// a->b | 0 against]], lane: 'curb' | 'middle' (over the tracks: streetcars only) | 'parking', hours: 'all' | 'rush'},
// {type: 'transit', edges}, {type: 'priority', edges}. Used by the worker (bus and streetcar times, road capacity) and the map (lanes drawn red).
//
// Bike lanes and car-free streets (M7 stage 3): {type: 'bikelane', ways, bike: 'painted' | 'protected', lane:
// 'traffic' | 'parking'} (a protected lane takes a traffic lane, a road diet, or the parking; a painted one is fitted
// in), {type: 'carfree', edges, who: 'walk' | 'bike'} (closed to cars, which drive a block of it only to reach a place
// on it; open to walkers, and cyclists riding (a cycling street) or walking their bikes (a pedestrian street); buses
// and streetcars keep running on it, free of traffic: closing a street to them too waits for routes that survive
// street changes, stage 7).
//
// In force: by road period (roads.js PERIODS: 0 morning rush, 1 midday, 2 evening rush, 3 evening and night) and
// kind of day, a mask: 1, 2, 4 those weekday periods, 8 evenings and weekends too.

import { mayDrive } from './playerstreets.js';

export const HOURS = { all: 15, rush: 5 };
const ROW = 256;
const INNER_F = 512;
const INNER_B = 1024;

export const inForce = (mask, kind, period) => (kind === 'weekday' && period < 3 ? (mask & (1 << period)) !== 0 : (mask & 8) !== 0);

// Per edge and way (index 2k forward along a->b, 2k + 1 back): hrs (in-force mask), inner (a lane streetcars use
// too: a right-of-way, an inner lane, a transit-only street), loss (cars lose a traffic lane while it is in force),
// park (a lane taken from parking: drawn there), mid (the inside lane is transit's: 1 the city's, buses too; 2 yours
// over the city's; 3 yours, for streetcars only); per edge only (transit-only street). lanes: streets.json's edges
// (busHrs read if there), list: the plans (other types ignored).
export function laneState(E, list = [], origin = null) {
  const n = E.a.length;
  // (a city street you split with a junction of yours: its pieces take its lanes)
  const pieces = new Map();
  if (origin) for (let k = 0; k < origin.length; k++) if (origin[k] >= 0 && origin[k] !== k) pieces.set(origin[k], [...(pieces.get(origin[k]) ?? []), k]);
  const each = (k) => [k, ...(pieces.get(k) ?? [])];
  // A way traffic runs (a lane against a street made one-way since is gone, but for its contraflow lane).
  const open = (k, fwd) => mayDrive(E.oneway?.[k], fwd) || E.contra?.[k] === 1;
  const st = { hrs: new Uint8Array(2 * n), inner: new Uint8Array(2 * n), loss: new Uint8Array(2 * n), park: new Uint8Array(2 * n), mid: new Uint8Array(2 * n),
    only: new Uint8Array(n), n: 0,
    bike: new Uint8Array(2 * n), // a bike lane of yours that way: streets.json BIKE index (2 painted, 3 protected)
    diet: new Uint8Array(2 * n), // it took a traffic lane
    bikePark: new Uint8Array(2 * n), // it took the parking
    carfree: new Uint8Array(n) }; // 1 pedestrian street, 2 cycling street
  const bus = E.busHrs;
  if (bus) {
    for (let k = 0; k < bus.length; k++) {
      const h = bus[k];
      if (!h) continue;
      const row = (h & ROW) !== 0;
      for (const [i, m, inner] of [[2 * k, h & 15, h & INNER_F], [2 * k + 1, (h >> 4) & 15, h & INNER_B]]) {
        if (!m || !open(k, i === 2 * k)) continue;
        st.hrs[i] = m;
        st.inner[i] = row || inner ? 1 : 0;
        st.loss[i] = row ? 0 : 1;
        if (inner && !row && !E.oneway?.[k] && ((i === 2 * k ? E.lanesF?.[k] : E.lanesB?.[k]) || 0) >= 2) st.mid[i] = 1;
      }
    }
  }
  for (const s of list) {
    if (s.type === 'buslane') {
      for (const [k0, f] of s.ways ?? []) {
        for (const k of each(k0)) {
          if (k >= n || !mayDrive(E.oneway?.[k], f)) continue;
          const i = 2 * k + (f ? 0 : 1);
          if (s.lane === 'middle') { st.mid[i] = st.mid[i] === 1 || st.mid[i] === 2 ? 2 : 3; st.inner[i] = 1; }
          st.hrs[i] |= HOURS[s.hours] ?? 15;
          if (s.lane === 'parking') st.park[i] = 1;
          else st.loss[i] = 1;
        }
      }
    } else if (s.type === 'bikelane') {
      const b = s.bike === 'protected' ? 3 : 2;
      for (const [k0, f] of s.ways ?? []) {
        for (const k of each(k0)) {
          if (k >= n) continue;
          const i = 2 * k + (f ? 0 : 1);
          st.bike[i] = Math.max(st.bike[i], b);
          if (b === 3 && s.lane === 'traffic') st.diet[i] = 1;
          if (b === 3 && s.lane === 'parking') st.bikePark[i] = 1;
        }
      }
    } else if (s.type === 'carfree') {
      for (const k of (s.edges ?? []).flatMap(each)) {
        if (k >= n) continue;
        st.only[k] = 1;
        st.carfree[k] = s.who === 'bike' ? 2 : 1;
        for (const i of [2 * k, 2 * k + 1]) { st.hrs[i] = 15; st.inner[i] = 1; }
      }
    } else if (s.type === 'transit') {
      for (const k of (s.edges ?? []).flatMap(each)) {
        if (k >= n) continue;
        st.only[k] = 1;
        for (const i of [2 * k, 2 * k + 1]) { st.hrs[i] = 15; st.inner[i] = 1; }
      }
    }
  }
  // Contraflow lanes on streets you made one-way: transit's all day (and no traffic lane lost: it's in the lane counts).
  if (E.contra) {
    for (let k = 0; k < n; k++) {
      if (!E.contra[k]) continue;
      const i = 2 * k + (E.oneway[k] === 1 ? 1 : 0);
      st.hrs[i] = 15;
      st.inner[i] = 1;
      st.loss[i] = 0;
      st.mid[i] = 0;
    }
  }
  for (let i = 0; i < 2 * n; i++) if (st.hrs[i] || st.bike[i]) st.n++;
  for (let k = 0; k < n; k++) if (st.only[k]) { st.n++; st.mid[2 * k] = st.mid[2 * k + 1] = 0; }
  return st;
}

// Does a vehicle of this mode ('bus', else on rails) run free of traffic on edge k going `fwd` (along a->b)?
export function laneFree(st, k, fwd, bus, kind, period) {
  const i = 2 * k + (fwd ? 0 : 1);
  return st.hrs[i] !== 0 && (bus ? st.mid[i] !== 3 : st.inner[i] !== 0) && inForce(st.hrs[i], kind, period);
}

// The share of edge k's car capacity going `fwd` left while its lanes are in force (lanes: that way's traffic lanes).
export function laneCapShare(st, E, k, fwd, kind, period) {
  const i = 2 * k + (fwd ? 0 : 1);
  const lost = (st.loss[i] && inForce(st.hrs[i], kind, period) ? 1 : 0) + st.diet[i];
  if (!lost) return 1;
  const L = (fwd ? E.lanesF?.[k] : E.lanesB?.[k]) || E.lanes[k] || 1;
  return Math.max(1, L - lost) / L;
}

// Lane fields of edge k as drawn (map/section.js edgeSection's): a curb bus lane where the by-law or a plan of yours
// has one and OSM drew none, a lane added on the parking side, a middle lane (mid, bits: 1 forward, 2 back; yours, all day,
// takes the off-peak parking from the lane left for cars), a transit-only street red across.
export function drawnLanes(st, E, k, d) {
  if (st.carfree[k]) return d; // (a car-free street: its paving is drawn over its lanes, section.js)
  if (st.only[k]) return { ...d, busF: d.f, busB: d.b };
  const out = { ...d };
  for (const [i, f, side] of [[2 * k, 'f', 1], [2 * k + 1, 'b', 4]]) {
    if (st.mid[i] && !st.park[i] && out[f]) {
      out.mid = (out.mid ?? 0) | (side === 1 ? 1 : 2);
      if (st.mid[i] === 1) out[f === 'f' ? 'busF' : 'busB'] = 0; // (OpenStreetMap's is the same one)
      else if ((st.hrs[i] & 2) && ((out.curb / side) & 3) === 1) out.curb -= side;
      continue;
    }
    if (!st.hrs[i] || (st.inner[i] && !st.park[i])) continue;
    const bus = f === 'f' ? 'busF' : 'busB';
    if (st.park[i] && out[f]) {
      out[f] += 1;
      out[bus] = Math.max(out[bus], 0) + 1;
      const right = out.curb & 3;
      const left = (out.curb >> 2) & 3;
      // (the parking strip on that side goes: along a->b, forward traffic parks on the right, backward on the left)
      out.curb = side === 1 ? left * 4 : right;
    } else if (out[f]) out[bus] = Math.max(out[bus], 1);
  }
  return out;
}
