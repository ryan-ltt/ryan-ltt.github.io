// Polygons for lots and buildings of any shape (player's ask 2026-12-24): [[x, y], …] in metres, counter-clockwise, not
// closed. Pure geometry: used by the designs, the map, the editor and the construction meshes.

const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const next = (P, i) => P[(i + 1) % P.length];
const signed = (P) => P.reduce((a, p, i) => a + p[0] * next(P, i)[1] - next(P, i)[0] * p[1], 0) / 2;
export const areaOf = (P) => Math.abs(signed(P));
export const boundsOf = (polys) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const P of polys) for (const [x, y] of P) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
};
export function inside([x, y], P) {
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > y) !== (P[j][1] > y) && x < ((P[j][0] - P[i][0]) * (y - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) c = !c;
  return c;
}
// The point of segment a–b nearest p.
const onSeg = (p, a, b) => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return [a[0] + t * dx, a[1] + t * dy];
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
// The nearest point of a polygon's edge: {q, d, i: the edge it is on}.
export function nearestOn(p, P) {
  let best = { d: Infinity };
  for (let i = 0; i < P.length; i++) { const q = onSeg(p, P[i], next(P, i)); const d = dist(p, q); if (d < best.d) best = { q, d, i }; }
  return best;
}
// Metres inside a polygon (negative outside).
const depth = (p, P) => (inside(p, P) ? 1 : -1) * nearestOn(p, P).d;
const samples = (P, step) => P.flatMap((a, i) => {
  const b = next(P, i);
  const n = Math.max(1, Math.ceil(dist(a, b) / step));
  return Array.from({ length: n }, (_, k) => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
});
const middle = (P) => P.reduce((m, p) => [m[0] + p[0] / P.length, m[1] + p[1] / P.length], [0, 0]);
// Is polygon Q inside P, give or take slack metres?
export const within = (P, Q, slack = 0.3) => samples(Q, 3).every((p) => depth(p, P) >= -slack) && P.every((p) => depth(p, Q) <= slack + 0.01);
// Do two polygons overlap by more than half a metre?
export function overlap(A, B) {
  const [a, b] = [boundsOf([A]), boundsOf([B])];
  if (a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0) return false;
  return inside(middle(A), B) || inside(middle(B), A) || samples(A, 4).some((p) => depth(p, B) > 0.5) || samples(B, 4).some((p) => depth(p, A) > 0.5);
}
// Metres between two polygons (0 where they overlap).
export const between = (A, B) => (overlap(A, B) ? 0 : Math.min(...A.map((p) => nearestOn(p, B).d), ...B.map((p) => nearestOn(p, A).d)));
// Does no edge cross another?
export function simple(P) {
  for (let i = 0; i < P.length; i++) {
    for (let j = i + 2; j < P.length; j++) {
      if (i === 0 && j === P.length - 1) continue;
      const [a, b, c, d] = [P[i], next(P, i), P[j], next(P, j)];
      const apart = (k) => Math.max(a[k], b[k]) < Math.min(c[k], d[k]) || Math.max(c[k], d[k]) < Math.min(a[k], b[k]); // (two edges in one line are not touching)
      if (!apart(0) && !apart(1) && cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0) return false;
    }
  }
  return P.length > 2 && areaOf(P) > 1;
}
export const ccw = (P) => (signed(P) < 0 ? [...P].reverse() : P);
// Turned by deg (counter-clockwise) about a point.
export function turned(P, deg, [cx, cy]) {
  if (!deg) return P;
  const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
  return P.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]);
}
// Corners that say nothing (nearly on the line of their neighbours, or nearly on one) left out.
export function tidy(P, off = 0.7, apart = 3) {
  const Q = [...P];
  for (let i = 0; i < Q.length && Q.length > 3;) {
    const [a, b] = [Q[(i + Q.length - 1) % Q.length], next(Q, i)];
    if (dist(Q[i], b) < apart || dist(Q[i], onSeg(Q[i], a, b)) < off) { Q.splice(i, 1); i = Math.max(0, i - 1); } else i++;
  }
  return Q;
}

// ---------------------------------------------------------------- outlines from a field

// The outlines where f(x, y) passes zero (inside where positive) on a grid, counter-clockwise round the inside.
function contours(f, { x0, y0, x1, y1 }, step) {
  const [nx, ny] = [Math.ceil((x1 - x0) / step) + 3, Math.ceil((y1 - y0) / step) + 3];
  const [ox, oy] = [x0 - step, y0 - step];
  const V = new Float64Array(nx * ny);
  // (never positive at the grid's edge, so every outline closes)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const [x, y] = [ox + i * step, oy + j * step];
    V[j * nx + i] = Math.min(f(x, y), x - x0, x1 - x, y - y0, y1 - y) || -1e-6;
  }
  const at = new Map();
  const to = new Map();
  const cut = (i, j, up) => { // where the grid edge from (i, j), to the right or up, passes zero
    const key = 2 * (j * nx + i) + up;
    if (!at.has(key)) {
      const [a, b] = [V[j * nx + i], V[(j + up) * nx + i + 1 - up]];
      const t = a / (a - b);
      at.set(key, [ox + (i + (up ? 0 : t)) * step, oy + (j + (up ? t : 0)) * step]);
    }
    return key;
  };
  const CASES = { 1: ['BL'], 2: ['RB'], 3: ['RL'], 4: ['TR'], 5: ['BL', 'TR'], 6: ['TB'], 7: ['TL'], 8: ['LT'], 9: ['BT'], 10: ['RB', 'LT'], 11: ['RT'], 12: ['LR'], 13: ['BR'], 14: ['LB'] };
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const c = (V[j * nx + i] > 0) + 2 * (V[j * nx + i + 1] > 0) + 4 * (V[(j + 1) * nx + i + 1] > 0) + 8 * (V[(j + 1) * nx + i] > 0);
    const side = { B: () => cut(i, j, 0), R: () => cut(i + 1, j, 1), T: () => cut(i, j + 1, 0), L: () => cut(i, j, 1) };
    for (const [a, b] of CASES[c] ?? []) to.set(side[a](), side[b]());
  }
  const out = [];
  while (to.size) {
    const P = [];
    let k = to.keys().next().value;
    while (to.has(k)) { P.push(at.get(k)); const n = to.get(k); to.delete(k); k = n; }
    if (P.length > 2) out.push(P);
  }
  return out;
}
// An outline with few corners: straight within tol metres, at most `most` corners, and square where a curve only rounds one off.
function straighten(P, tol = 0.8, most = 18) {
  const cutDown = (t) => {
    const far = P.reduce((b, p, i) => (dist(p, P[0]) > dist(P[b], P[0]) ? i : b), 0);
    const line = (a, b) => { // (a, b]: indices, going round
      let [w, d] = [-1, t];
      for (let i = a + 1; i < b; i++) { const e = dist(P[i % P.length], onSeg(P[i % P.length], P[a % P.length], P[b % P.length])); if (e > d) { w = i; d = e; } }
      return w < 0 ? [P[b % P.length]] : [...line(a, w), ...line(w, b)];
    };
    return [...line(0, far), ...line(far, P.length)];
  };
  let Q = cutDown(tol);
  for (let t = tol * 1.5; Q.length > most && t < 20; t *= 1.5) Q = cutDown(t);
  for (let i = 0; i < Q.length && Q.length > 4; i++) {
    const n = Q.length;
    const [a, b, c, d] = [Q[(i + n - 1) % n], Q[i], Q[(i + 1) % n], Q[(i + 2) % n]];
    if (dist(b, c) > 13 || dist(a, b) < 10 || dist(c, d) < 10) continue;
    const x = meet(a, b, c, d);
    if (!x || dist(x, b) > 11 || dist(x, c) > 11) continue;
    Q[i] = x;
    Q.splice((i + 1) % n, 1);
    i = Math.max(-1, i - 2);
  }
  return tidy(Q).map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
}
// Where the lines a–b and c–d meet (null if they are nearly parallel).
function meet(a, b, c, d) {
  const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
  const k = ux * vy - uy * vx;
  if (Math.abs(k) < 0.2 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) return null;
  const t = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / k;
  return [a[0] + t * ux, a[1] + t * uy];
}

// The land round a point between lines [[x0, y0, x1, y1, clear]] it keeps clear metres off, inside a box; null if there is none.
export function landAround(seed, lines, box) {
  // (nothing thinner than the grid's cells, 3 m: the outline would slip through a neighbour's edge)
  const L = lines.map(([a, b, c, d, k]) => [a, b, c, d, Math.max(k, 2.2)]).filter(([a, b, c, d, k]) => Math.max(a, c) > box.x0 - k && Math.min(a, c) < box.x1 + k && Math.max(b, d) > box.y0 - k && Math.min(b, d) < box.y1 + k);
  const off = (x, y) => {
    let m = Infinity;
    for (const [ax, ay, bx, by, k] of L) {
      const [dx, dy] = [bx - ax, by - ay];
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      m = Math.min(m, Math.hypot(ax + t * dx - x, ay + t * dy - y) - k);
    }
    return m;
  };
  const round = contours(off, box, 3).filter((P) => signed(P) > 0 && inside(seed, P)).sort((a, b) => areaOf(a) - areaOf(b))[0];
  if (!round) return null;
  const P = straighten(round);
  return simple(P) ? P : null;
}
// The part of polygon Q inside P (its biggest piece), or null.
export function clipTo(P, Q) {
  const all = contours((x, y) => Math.min(depth([x, y], P), depth([x, y], Q)), boundsOf([Q]), 1.5).filter((R) => signed(R) > 0);
  const best = all.sort((a, b) => areaOf(b) - areaOf(a))[0];
  const R = best && straighten(best, 0.5);
  return R && simple(R) ? R : null;
}
// A polygon drawn in by k metres all round (its biggest piece), or null if nothing is left.
export function inset(P, k) {
  const Q = P.map((b, i) => {
    const a = P[(i + P.length - 1) % P.length];
    const c = next(P, i);
    const shift = (p, q) => { const l = dist(p, q) || 1; const n = [(-(q[1] - p[1]) / l) * k, ((q[0] - p[0]) / l) * k]; return [[p[0] + n[0], p[1] + n[1]], [q[0] + n[0], q[1] + n[1]]]; };
    const [[a1, b1], [b2, c2]] = [shift(a, b), shift(b, c)];
    return meet(a1, b1, b2, c2) ?? [(b1[0] + b2[0]) / 2, (b1[1] + b2[1]) / 2];
  });
  const same = Q.every((q, i) => { const [a, b, r] = [P[i], next(P, i), next(Q, i)]; return (b[0] - a[0]) * (r[0] - q[0]) + (b[1] - a[1]) * (r[1] - q[1]) > 0; });
  if (same && simple(Q) && signed(Q) > 0 && samples(Q, 4).every((p) => depth(p, P) > k * 0.9)) return Q;
  const all = contours((x, y) => depth([x, y], P) - k, boundsOf([P]), 2).filter((R) => signed(R) > 0);
  const best = all.sort((a, b) => areaOf(b) - areaOf(a))[0];
  const R = best && straighten(best, 0.5);
  return R && simple(R) ? R : null;
}
// What is left of P round a hole H inside it, as two pieces with no hole of their own.
export function ringOf(P, H) {
  const i0 = 0;
  const i1 = H.reduce((b, p, i) => (dist(p, H[0]) > dist(H[b], H[0]) ? i : b), 0);
  const cuts = [i0, i1].map((i) => ({ i, ...nearestOn(H[i], P) }));
  const outer = ([a, b]) => { // round P from cut a to cut b
    const out = [a.q];
    const back = a.i === b.i && dist(P[a.i], b.q) < dist(P[a.i], a.q);
    let n = (b.i - a.i + P.length) % P.length;
    if (back) n = P.length;
    for (let k = 1; k <= n; k++) out.push(P[(a.i + k) % P.length]);
    out.push(b.q);
    return out;
  };
  const inner = (a, b) => { const out = []; for (let k = b; ; k = (k + H.length - 1) % H.length) { out.push(H[k]); if (k === a) return out; } }; // (backwards)
  const drop = (R) => R.filter((p, i) => dist(p, next(R, i)) > 0.05);
  return [drop([...outer([cuts[0], cuts[1]]), ...inner(i0, i1)]), drop([...outer([cuts[1], cuts[0]]), ...inner(i1, i0)])];
}
// The point of a polygon furthest from its edges: {p, d}.
export function innermost(P) {
  const b = boundsOf([P]);
  let best = { p: P[0], d: -Infinity };
  for (let i = 1; i < 16; i++) for (let j = 1; j < 16; j++) {
    const p = [b.x0 + ((b.x1 - b.x0) * i) / 16, b.y0 + ((b.y1 - b.y0) * j) / 16];
    const d = depth(p, P);
    if (d > best.d) best = { p, d };
  }
  return best;
}
// A point pulled into a polygon: onto a corner within 5 m, onto an edge within 3 m or from outside, else where it is.
export function snapInto(P, p) {
  const c = P.reduce((a, b) => (dist(p, b) < dist(p, a) ? b : a));
  if (dist(p, c) < 5) return [...c];
  const e = nearestOn(p, P);
  return e.d < 3 || !inside(p, P) ? [...e.q] : p;
}

// ---------------------------------------------------------------- lots

// A lot: {x0, x1, y0?, y1, poly?}: its box in its frame, and its outline when it isn't the box itself.
export const lotPoly = (L) => L.poly ?? [[L.x0, L.y0 ?? 0], [L.x1, L.y0 ?? 0], [L.x1, L.y1], [L.x0, L.y1]];
export const lotArea = (L) => areaOf(lotPoly(L));
// A lot from an outline, its street side first.
export function lotOf(P) {
  const front = P.reduce((b, p, i) => {
    const q = next(P, i);
    const s = (Math.abs(p[1]) + Math.abs(q[1])) / 2 - 0.1 * (q[0] - p[0]);
    return s < b.s ? { s, i } : b;
  }, { s: Infinity, i: 0 }).i;
  return { ...boundsOf([P]), poly: [...P.slice(front), ...P.slice(0, front)] };
}
