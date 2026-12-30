// A street's cross-section from streets.json's lane fields (pipeline/streets.py): the strips across it, from the
// sidewalk on one side to the other. lanes.js draws it; the worker uses it to put walkers on the sidewalks and
// cyclists in the bike lanes up close (sideOffsets). Metres, offsets to the right of the street's a→b direction.

export const LANE_M = 3.3;
export const CENTRE_M = 3.0;
export const BIKE_M = 1.8;
export const PARK_M = 2.4;
export const WALK_M = 2.0;
export const VERGE_M = 0.6; // between the kerb and the sidewalk

// streets.json's lane fields for edge k, as section() takes them.
export function edgeSection(E, k) {
  return { f: E.lanesF[k], b: E.lanesB[k], busF: E.busF[k], busB: E.busB[k], mid: E.mid?.[k] ?? 0, centre: E.centre[k], walk: E.walk[k],
    curb: E.curb?.[k] ?? 10, bike: E.bikeSide[k] || (E.bike[k] >= 2 && E.bike[k] <= 3 ? (E.oneway[k] ? (E.oneway[k] === 2 ? 2 : 1) : 3) : 0),
    medSide: E.medSide?.[k] ?? 0, medGap: E.medGap?.[k] ?? 0, carfree: E.carfree?.[k] ?? 0, shift: (E.shift?.[k] ?? 0) * LANE_M };
}

// The cross-section of a street: [{t, o (offset, m), w (width, m), trim}] from its lanes each way.
// d: {f, b (lanes each way; b 0 one-way), busF, busB, mid (a streetcar lane inside: bits 1 forward, 2 back), centre, walk, bike (bits 1 right, 2 left),
//     curb (right + 4 × left: 0 no parking, 1 outside rush hours, 2 parking), medSide (the side facing the other half of
//     a divided road, 0 none) and medGap (metres to that half's centre line), carfree (1 a pedestrian street of yours,
//     2 a cycling street: paved from kerb to kerb, with a bikeway down the middle of a cycling street)}.
export function section(d) {
  if (d.shift) return section({ ...d, shift: 0 }).map((p) => ({ ...p, o: p.o + d.shift })); // (a street you turned: playerstreets.js turnEdge)
  // One way against a→b (a street you turned): laid out as the other way round, and mirrored.
  if (!d.f && d.b) {
    const swap = (x, n) => (x >> n) | ((x & ((1 << n) - 1)) << n);
    return section({ ...d, f: d.b, b: 0, busF: d.busB, busB: 0, walk: swap(d.walk, 1), bike: swap(d.bike, 1), curb: swap(d.curb, 2), medSide: swap(d.medSide, 1) })
      .map((p) => ({ ...p, o: -p.o }));
  }
  const out = [];
  const two = d.b > 0;
  // Where each side's lanes start (from the centre line) and which way they grow.
  const mid = two ? (d.centre ? CENTRE_M / 2 : 0) : -(d.f * LANE_M) / 2;
  const sides = two ? [[1, d.f, d.busF, 1], [-1, d.b, d.busB, 2]] : [[1, d.f, d.busF, 1]];
  let right = two ? mid : mid + d.f * LANE_M;
  let left = two ? -mid : mid;
  const kerb = { 1: 0, 2: 0 };
  for (const [dir, n, bus, bit] of sides) {
    const from = two ? dir * mid : mid; // the inside edge of this side's lanes
    for (let i = 0; i < n; i++) {
      const o = from + dir * (i + 0.5) * LANE_M;
      if (i >= n - bus || (i === 0 && (d.mid ?? 0) & bit)) out.push({ t: 'bus', o, w: LANE_M });
      if (i > 0) out.push({ t: 'line', o: from + dir * i * LANE_M, w: 0.15 });
    }
    kerb[bit] = from + dir * n * LANE_M;
  }
  if (!two) { kerb[1] = right; kerb[2] = left; }
  // Outside the traffic lanes: a bike lane, then parking, on each side as tagged.
  const edges = {};
  for (const [bit, dir] of [[1, 1], [2, -1]]) {
    let at = kerb[bit];
    out.push({ t: 'edge', o: at - dir * 0.3, w: 0.12 });
    if (d.medSide === bit) { // the median, out to halfway to the other half
      const w = d.medGap / 2 - Math.abs(at);
      if (w > 0.5) out.push({ t: 'walk', o: at + dir * w / 2, w, median: true });
      edges[bit] = at;
      continue;
    }
    if (d.bike & bit) { out.push({ t: 'bike', o: at + dir * BIKE_M / 2, w: BIKE_M }); at += dir * BIKE_M; }
    const park = (d.curb >> (bit === 1 ? 0 : 2)) & 3;
    const lanes = two && bit === 2 ? d.b : d.f;
    const bus = two && bit === 2 ? d.busB : d.busF;
    if (park === 1 && lanes >= 2 && !bus) {
      out.push({ t: 'offpeak', o: kerb[bit] - dir * LANE_M / 2, w: LANE_M * 0.75 }); // (its curb lane, a traffic lane at rush hour)
    } else if (park) {
      out.push({ t: park === 1 ? 'offpeak' : 'park', o: at + dir * PARK_M / 2, w: PARK_M });
      at += dir * PARK_M;
    }
    edges[bit] = at;
    if (d.walk & bit) out.push({ t: 'walk', o: at + dir * (VERGE_M + WALK_M / 2), w: WALK_M });
  }
  right = edges[1];
  left = edges[2];
  const road = { o: (right + left) / 2, w: right - left };
  if (d.carfree) {
    return [{ t: 'asphalt', ...road }, { t: 'plaza', ...road }, ...(d.carfree === 2 ? [{ t: 'bike', o: road.o, w: Math.min(4, road.w) }] : []),
      ...out.filter((p) => p.t === 'walk')];
  }
  out.unshift({ t: 'asphalt', ...road });
  if (two) {
    if (d.centre) {
      out.push({ t: 'centre', o: CENTRE_M / 2, w: 0.15 }, { t: 'centre', o: -CENTRE_M / 2, w: 0.15 });
    } else out.push({ t: 'centre', o: 0.15, w: 0.12 }, { t: 'centre', o: -0.15, w: 0.12 });
  }
  return out;
}

// Where a walker or cyclist goes on edge k, travelling a→b (forward) or back: metres to the right of the way they
// go. Walkers on the sidewalk on their right if there is one, else the other, else at the road's edge; cyclists in
// the bike lane on their right, else just inside the road's edge.
export function sideOffsets(E, k) {
  const d = E.lanesF?.[k] !== undefined ? edgeSection(E, k) : { f: 1, b: 1, busF: 0, busB: 0, centre: 0, walk: 3, curb: 10, bike: 0 };
  const strips = section(d);
  const road = strips[0]; // (asphalt)
  const pick = (t, sign, edge) => {
    const o = strips.filter((p) => p.t === t && !p.median).map((p) => sign * p.o);
    const right = o.filter((x) => x > 0);
    if (right.length) return Math.min(...right);
    if (o.length && t === 'walk') return Math.max(...o);
    return edge;
  };
  const out = new Float32Array(4); // walk forward, walk back, bike forward, bike back
  for (const [i, sign] of [[0, 1], [1, -1]]) {
    const edge = sign > 0 ? road.o + road.w / 2 : -(road.o - road.w / 2);
    out[i] = pick('walk', sign, edge + 0.3);
    out[2 + i] = pick('bike', sign, edge - 1);
  }
  return out;
}
