// A street often starts with a short piece at its junction (the map splits it where a tag changes). For drawing, and
// for the cars drawn, such a stub is part of the street it leads to.

const WIDE_M = 80;
const REACH_M = 60; // how far from its end a half is moved over, at most
const STUB_M = 30; // (a piece this short between two junctions is inside one instead)

// The streets with their stubs joined on: {a, b, len (as E's, for the joined streets), into: Map stub -> [the street it was
// joined to, 0 at that one's a end or 1 at its b end, whether both run the same way, the node between them]}, in the order joined, spot(k, m): where
// metres m of an old street are now: [street, metres]}. skip(k): not a street here (trails, removed).
export function joinStubs(E, skip) {
  const a = Array.from(E.a);
  const b = Array.from(E.b);
  const len = Array.from(E.len);
  const into = new Map();
  const parts = new Map(); // joined street -> its pieces [street, c, d]: metres m of it are c + d·m of the whole
  const of = new Map(); // piece -> the street it is in
  const at = new Map();
  for (let k = 0; k < a.length; k++) {
    if (skip(k)) continue;
    for (const v of [a[k], b[k]]) { if (!at.has(v)) at.set(v, []); at.get(v).push(k); }
  }
  const short = [];
  for (let k = 0; k < a.length; k++) if (len[k] < STUB_M && a[k] !== b[k] && !skip(k)) short.push(k);
  for (let i = 0; i < short.length; i++) {
    const k = short[i];
    if (into.has(k) || len[k] >= STUB_M) continue;
    const [da, db] = [at.get(a[k]).length, at.get(b[k]).length];
    if (!(da > 2 && db === 2) && !(db > 2 && da === 2)) continue;
    const [v, m] = da > 2 ? [a[k], b[k]] : [b[k], a[k]];
    const o = at.get(m).find((x) => x !== k);
    if (o === undefined || a[o] === b[o] || (a[o] === m ? b[o] : a[o]) === v || !E.oneway[o] !== !E.oneway[k]) continue;
    const end = a[o] === m ? 0 : 1;
    if (end) b[o] = v; else a[o] = v;
    len[o] += len[k];
    const same = end ? a[k] === m : b[k] === m;
    into.set(k, [o, end, same, m]);
    const mine = parts.get(o) ?? [[o, 0, 1]];
    const L = len[k];
    const add = (parts.get(k) ?? [[k, 0, 1]]).map(([x, c, d]) => (same ? [x, c, d] : [x, L - c, -d]));
    const before = len[o] - L;
    parts.set(o, end ? [...mine, ...add.map(([x, c, d]) => [x, c + before, d])] : [...add, ...mine.map(([x, c, d]) => [x, c + L, d])]);
    parts.delete(k);
    at.set(m, []);
    const list = at.get(v);
    list[list.indexOf(k)] = o;
    if (len[o] < STUB_M) short.push(o); // (still a stub: on to the next)
  }
  for (const [o, list] of parts) for (const [x, c, d] of list) of.set(x, [o, c, d]);
  return { a, b, len, into, spot: (k, m) => { const p = of.get(k); return p ? [p[0], p[1] + p[2] * m] : [k, m]; } };
}

// Which streets are pieces inside a junction: short ones between two junctions, and longer ones with the same signal at
// both ends (across a wide boulevard). marks: [[node, signal cluster]]. Returns a function of the street.
export function insideOf(E, deg, marks) {
  const at = new Map();
  for (const [v, c] of marks) { if (!at.has(v)) at.set(v, new Set()); at.get(v).add(c); }
  return (k) => {
    const [a, b] = [E.a[k], E.b[k]];
    if (a === b || E.len[k] >= WIDE_M || deg(a) <= 2 || deg(b) <= 2) return false;
    if (E.len[k] < STUB_M) return true;
    const other = at.get(b);
    return !!other && [...(at.get(a) ?? [])].some((c) => other.has(c));
  };
}

// Moves the points of a line from a join on over to at least `least` metres along n from the join's axis.
function besideAxis(m, n, least, kx, ky) {
  return (l) => {
    let d = 0;
    let last = null;
    return l.map((q) => {
      const [x, y] = m(q);
      if (last) d += Math.hypot(x - last[0], y - last[1]);
      last = [x, y];
      const over = least - (x * n[0] + y * n[1]);
      return d > REACH_M || over <= 0 ? q : [q[0] + (over * n[0]) / kx, q[1] + (over * n[1]) / ky];
    });
  };
}

// Ramps likewise: one-way roads, two joining into one or one parting into two at a slight angle, all brought to the
// middle line by the map. The smaller is led to the outside lanes of the one road, on its side. Returns node ->
// {halves, long (as above), one (the one road), ramp, main, side (the ramp's: 1 right, -1 left), parts (one into two)}.
export function joinRamps(E, at, line, lane, kx, ky) {
  const out = new Map();
  for (const [v, ks] of at) {
    if (ks.length !== 3 || ks.some((k) => !E.oneway[k])) continue;
    const comes = (k) => (E.oneway[k] === 2 ? E.a[k] : E.b[k]) === v;
    const into = ks.filter(comes);
    if (into.length === 0 || into.length === 3) continue;
    const one = into.length === 1 ? into[0] : ks.find((k) => !comes(k));
    const pts = line(one, v);
    const m = ([lon, lat]) => [(lon - pts[0][0]) * kx, (lat - pts[0][1]) * ky];
    const far = (k) => { const l = line(k, v); const q = m(l.find((x, i) => i && Math.hypot(...m(x)) > 25) ?? l.at(-1)); const L = Math.hypot(...q) || 1; return [q[0] / L, q[1] / L]; };
    const p = far(one);
    const u = [-p[0], -p[1]];
    const two = ks.filter((k) => k !== one);
    const dirs = two.map(far);
    if (dirs.some((q) => q[0] * u[0] + q[1] * u[1] < 0.7)) continue;
    const right = into.length === 1 ? [u[1], -u[0]] : [-u[1], u[0]]; // (of the traffic)
    const across = dirs.map((q) => q[0] * right[0] + q[1] * right[1]);
    const r = lane(two[0]) < lane(two[1]) || (lane(two[0]) === lane(two[1]) && (E.cls[two[0]] > E.cls[two[1]] || (E.cls[two[0]] === E.cls[two[1]] && Math.abs(across[0]) > Math.abs(across[1])))) ? 0 : 1;
    const [ramp, main] = [two[r], two[1 - r]];
    const side = across[r] > across[1 - r] ? 1 : -1;
    const n = [right[0] * side, right[1] * side];
    const spare = (k) => Math.max(0, lane(one) - lane(k)); // (lane: half its lanes' width)
    const halves = [[ramp, besideAxis(m, n, spare(ramp), kx, ky)]];
    if (spare(main)) halves.push([main, (l) => l.map((q, i) => (i ? q : [q[0] - (spare(main) * n[0]) / kx, q[1] - (spare(main) * n[1]) / ky]))]);
    out.set(v, { long: E.cls[main] === 0 || two.every((k) => E.len[k] >= STUB_M), halves, one, ramp, main, side, parts: into.length === 1 });
  }
  return out;
}

// Where a divided road's halves join into one street the map brings both to a point on its middle line. Each half is
// led to its own side instead: its inside lane beside the street's middle line, so nothing has to cross.
// at: node -> the streets there, line(k, v): street k's points [lon, lat] from its end at v, lane(k): metres from a
// half's line to its inside edge, mid(k): from a street's middle line to its first lanes. Returns node -> {halves:
// [[street, bend(points from the join on, the same moved over)]], long: no other junction close by}.
export function joinHalves(E, at, line, lane, mid, kx, ky) {
  const out = new Map();
  for (const [v, ks] of at) {
    if (ks.length !== 3) continue;
    const street = ks.find((k) => !E.oneway[k]);
    const halves = ks.filter((k) => E.oneway[k]);
    if (street === undefined || halves.length !== 2 || !E.name[street] || halves.some((k) => E.name[k] !== E.name[street])) continue;
    const comes = (k) => (E.oneway[k] === 2 ? E.a[k] : E.b[k]) === v;
    if (comes(halves[0]) === comes(halves[1])) continue;
    const pts = line(street, v);
    const m = ([lon, lat]) => [(lon - pts[0][0]) * kx, (lat - pts[0][1]) * ky];
    const p = m(pts.find((q, i) => i && Math.hypot(...m(q)) > 15) ?? pts.at(-1));
    const L = Math.hypot(...p);
    if (!L) continue;
    const u = [-p[0] / L, -p[1] / L]; // on past the join, between the halves
    const far = (k) => { const l = line(k, v); return m(l.find((q, i) => i && Math.hypot(...m(q)) > 20) ?? l.at(-1)); };
    if (halves.some((k) => { const q = far(k); return q[0] * u[0] + q[1] * u[1] < 0.5 * Math.hypot(...q); })) continue;
    const n = [u[1], -u[0]];
    out.set(v, { long: halves.every((k) => E.len[k] >= STUB_M), halves: halves.map((k) => [k, // (to the right, going its way)
      besideAxis(m, comes(k) ? [-n[0], -n[1]] : n, mid(street) + lane(k), kx, ky)]) });
  }
  return out;
}
