// The guided first contracts (SPEC §7.14, M4 stage 6): three generous contracts, one at a time, each teaching a
// part of the game, with no failure penalty. They take no slot, are judged as soon as possible (coverage when
// the network changes, the others at each weekday's midnight) and complete on reaching the target. While the
// guide runs in week one the board holds only them; the full board opens when they're done or at the first
// weekly check. The steps shown for each are in js/ui/guide.js.
//
// 0 Coverage: a bus route through a neighbourhood with no frequent transit, ending at a subway station.
//   Teaches the bus route tool and stops.
// 1 Feeder: commuters from an area to their jobs within a time limit, by a bus to the subway. Teaches the
//   ghost bar and frequency.
// 2 Frequency fix: fewer people left behind by a crowded streetcar, with a frequent parallel bus. Teaches line
//   settings and running costs.

export const GUIDE = {
  pay: [8e6, 12e6, 10e6],
  advance: 0.3, // the rest on reaching the target
  deadline: 2, // weekly checks; then it lapses, no penalty
  coverage: { minResidents: 8000, maxResidents: 18000, below: 5, gain: 20, nearM: [800, 4000] }, // smaller areas: one route can do it
  feeder: { minPeople: 300, maxShare: 0.6, minKm: 5, gain: 0.08, minGain: 30, nearM: 4000 },
  relief: { keep: 0.9, minLeft: 2000 },
};

const RAPID = new Set(['subway', 'lrt']);

// Subway and LRT stations: [{name, lon, lat}].
function rapidStations(C) {
  const rapid = new Set(C.rail.lines.filter((l) => RAPID.has(l.mode)).map((l) => l.id));
  return C.rail.stations.filter((s) => s.inCity !== false && s.lines.some((l) => rapid.has(l)));
}

function nearest(C, list, x, y) {
  let best = null;
  let bm = Infinity;
  for (const s of list) {
    const m = Math.hypot((s.lon - x) * C.kx, (s.lat - y) * C.ky);
    if (m < bm) { bm = m; best = s; }
  }
  return [best, bm];
}

// The guided offer for a step: a contract, 'wait' (no measured day yet) or null (none fits: skip the step).
export function guidedOffer(C, step) {
  const stations = rapidStations(C);
  const base = { guided: true, expiresIn: 999, deadline: GUIDE.deadline, sustain: 0, counters: 99 };
  const pay = (total) => ({ total, advance: Math.round((total * GUIDE.advance) / 1e5) * 1e5,
    onTarget: total - Math.round((total * GUIDE.advance) / 1e5) * 1e5, perSeason: 0 });
  if (step === 0) {
    const G = GUIDE.coverage;
    let best = null;
    C.nb.forEach((a, n) => {
      if (a.residents < G.minResidents || a.residents > G.maxResidents) return;
      const now = C.coveragePct(n);
      if (now >= G.below) return;
      const [st, m] = nearest(C, stations, a.x, a.y);
      if (!st || m < G.nearM[0] || m > G.nearM[1]) return;
      const score = a.residents / (1 + m / 1000);
      if (!best || score > best.score) best = { n, now, st, score };
    });
    if (!best) return null;
    const a = C.nb[best.n];
    const target = Math.min(60, Math.ceil((best.now + G.gain) / 5) * 5);
    return { ...base, key: 'guide:0', family: 'coverage', issuer: 'community', area: best.n, now: best.now, start: best.now, target,
      gap: ((target - best.now) / 100) * a.residents, difficulty: 1, station: best.st.name,
      title: `Bus to ${best.st.name} for ${a.name}`, pay: pay(GUIDE.pay[0]) };
  }
  const d = C.latest;
  if (!d) return 'wait';
  if (step === 1) {
    const G = GUIDE.feeder;
    const skip = new Set([...C.done, ...C.held].filter((c) => c.guided && c.area !== undefined).map((c) => c.area));
    let best = null;
    for (const [key, p] of d.pairs) {
      const from = Math.floor(key / 1000);
      const to = key % 1000;
      if (p.all < G.minPeople || p.transit / p.all > G.maxShare || skip.has(from)) continue;
      const A = C.nb[from];
      const B = C.nb[to];
      if (Math.hypot((A.x - B.x) * C.kx, (A.y - B.y) * C.ky) < G.minKm * 1000) continue;
      const [st, m] = nearest(C, stations, A.x, A.y);
      if (!st || m > G.nearM) continue;
      const [, mb] = nearest(C, stations, B.x, B.y);
      if (mb > 1200) continue; // work near a station: the subway does the rest
      const score = p.all * (1 - p.transit / p.all);
      if (!best || score > best.score) best = { from, to, p, st, score };
    }
    if (!best) return null;
    const { from, to, p, st } = best;
    const carMin = p.car ? p.carMin / p.car : 30;
    const maxMin = Math.max(45, Math.ceil((carMin * 1.6 + 15) / 5) * 5);
    const c = { ...base, key: 'guide:1', family: 'commute', issuer: 'employers', from, to, maxMin, commuters: p.all,
      difficulty: 2, station: st.name, title: `Feeder: ${C.nb[from].name} to ${C.nb[to].name}`, pay: pay(GUIDE.pay[1]) };
    c.now = C.measureDay(c, d);
    c.start = c.now;
    c.target = Math.ceil((c.now + Math.max(G.minGain, G.gain * p.all)) / 10) * 10;
    c.gap = c.target - c.now;
    return c;
  }
  if (step === 2) {
    const G = GUIDE.relief;
    const cars = C.rail.lines.filter((l) => l.mode === 'streetcar');
    let best = null;
    for (const l of cars) {
      const v = d.lines[l.id]?.leftBehind ?? 0;
      if (v >= G.minLeft && (!best || v > best.v)) best = { l, v };
    }
    if (!best) return null;
    const target = Math.floor((best.v * G.keep) / 100) * 100;
    return { ...base, key: 'guide:2', family: 'relief', issuer: 'city', line: best.l.id, lower: true, now: best.v, start: best.v,
      target, gap: best.v - target, difficulty: 2, title: `Relieve ${best.l.name}`, pay: pay(GUIDE.pay[2]) };
  }
  return null;
}
