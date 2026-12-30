// Buses and streetcars among the cars drawn (map/cars.js): where each one is on the streets the cars drive, which car
// lanes it takes up and whether its doors are open, so the cars can queue behind it, go round it or get out of its
// way, and wait at a junction while one is across it. Theirs is the simulation's motion, but one about to run into the
// car (or the one of theirs) drawn ahead of it hangs back a little, and catches up once that has moved on (lag).

const M = 28.99e6; // metres a Mercator unit here
const LANE_M = 3.3;
const VEHICLE_FLOATS = 44; // (sim/worker.js)
const CELL_M = 50;
const OFF_M = 14; // a path this far from a street isn't on it
const BESIDE_M = 2.2; // a lane whose middle is nearer than this to the vehicle's is taken
const NEAR_M = 40; // this close to the next street, it is on that one's cars' minds too
const PLATFORM_M = 14;
const BODY_M = 3; // a vehicle's body: a point this often along it
const SWEEP_S = 3; // and on along its path, as far as it gets in this long
// Hanging back: at most maxM (past that the cars ahead make way: they fade), speeding up and braking at up, down
// (metres a second a second), catching up by a catchS-th of the way a second and no more than catchMs faster.
const LAG = { maxM: 80, up: 1.5, down: 3, catchS: 2, catchMs: 6, gapM: 1.5 };
const CLEAR_M = 2.6; // a car's middle this near one's middle line would touch it

export class AmongCars {
  // cars: cars.js. movers: movers.js (the vehicles' paths and the last frame).
  constructor(cars, movers) {
    this.cars = cars;
    this.movers = movers;
    this.ways = null;
    this.paths = null;
    this.lags = new Map(); // vehicle -> {lag (metres behind where the simulation has it), v (as drawn, m/s)}
    this.bodies = new Map(); // cell -> the vehicles in it or by it (now)
    this.platforms = []; // the streetcar platforms in the street [x, y], metres from the anchor: no one steps out into the traffic there
  }

  // The streets by cell, and which one each stretch of path is on (found as it is needed): anew when either changes.
  fresh() {
    const { w } = this.cars;
    if (this.paths !== this.movers.pathData) { this.paths = this.movers.pathData; this.found = new Map(); }
    if (this.ways === w) return;
    this.ways = w;
    this.found = new Map();
    this.cells = new Map();
    for (let e = 0; e < w.n; e++) {
      let last = null;
      for (let i = w.start[e]; i + 1 < w.start[e + 1]; i++) {
        const [x0, y0, x1, y1] = w.pts.subarray(2 * i, 2 * i + 4);
        const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (CELL_M / 2)) || 1;
        for (let k = 0; k <= n; k++) {
          const key = this.cell(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
          if (key === last) continue;
          last = key;
          const list = this.cells.get(key);
          if (!list) this.cells.set(key, [e]); else if (list[list.length - 1] !== e) list.push(e);
        }
      }
    }
  }

  cell(x, y, dx = 0, dy = 0) { return (Math.floor(x / CELL_M) + dx + 5000) * 10000 + Math.floor(y / CELL_M) + dy + 5000; }

  // Point (x, y) against way e: [metres along it, metres to its right, how far off, its direction there].
  onto(e, x, y) {
    const p = this.cars.pathOf(e);
    let best = null;
    for (let i = 0; i + 1 < p.at.length; i++) {
      const L = p.at[i + 1] - p.at[i];
      const ux = (p.xs[i + 1] - p.xs[i]) / L;
      const uy = (p.ys[i + 1] - p.ys[i]) / L;
      const along = (x - p.xs[i]) * ux + (y - p.ys[i]) * uy;
      const m = Math.min(i + 2 === p.at.length ? Infinity : L, Math.max(i ? 0 : -Infinity, along)); // (straight on past its ends)
      const off = Math.hypot(x - p.xs[i] - ux * Math.min(L, Math.max(0, m)), y - p.ys[i] - uy * Math.min(L, Math.max(0, m)));
      if (!best || off < best.off) best = { s: p.at[i] + m, right: (y - p.ys[i]) * ux - (x - p.xs[i]) * uy, off, ux, uy };
    }
    return best;
  }

  // The way under stretch j of a service's path, going out (dir 0) or back (1): -1 for none.
  way(row, j, dir) {
    const { pathWidth: W } = this.movers;
    if (j < 0 || j > W - 2) return -1;
    const key = 2 * (row * W + j) + dir;
    const had = this.found.get(key);
    if (had !== undefined) return had;
    const o = 2 * (row * W + j);
    const [ax, ay, bx, by] = this.paths.subarray(o, o + 4);
    const L = Math.hypot(bx - ax, by - ay);
    let best = -1;
    if (L > 0) {
      const sign = dir ? -1 : 1;
      const [ux, uy] = [(sign * (bx - ax)) / L, (sign * (by - ay)) / L];
      const [x, y] = [((ax + bx) / 2) * M, ((ay + by) / 2) * M];
      const seen = new Set();
      let cost = Infinity;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const e of this.cells.get(this.cell(x, y, dx, dy)) ?? []) {
            if (seen.has(e)) continue;
            seen.add(e);
            const at = this.onto(e, x, y);
            const same = at.ux * ux + at.uy * uy;
            const c = at.off + 15 * (1 - same);
            if (at.off < OFF_M && same > 0.7 && c < cost) { cost = c; best = e; }
          }
        }
      }
    }
    this.found.set(key, best);
    return best;
  }

  // Those in view at fraction f of the frame, by way: {s (its front, metres along), len, lag (metres it hangs back), push (as far as it can), v and a (game seconds), doors
  // (open onto the street), waits (standing other than at a stop), lanes (those it takes up), right (the furthest right of them)}.
  now(f, dt) {
    const { movers: mv, cars } = this;
    const out = new Map();
    const lags = new Map();
    const before = this.lags;
    this.lags = lags;
    this.bodies = new Map();
    const t = mv.trains;
    const span = (mv.clock[1] - mv.clock[0]) * 60;
    if (!t || !(span > 0) || !cars.view) return out;
    this.fresh();
    const { w, view } = cars;
    const { pathWidth: W, pathStep, pathData: P, sideData: S } = mv;
    for (let i = 0; i < t.running; i++) {
      const kind = mv.lineKind[t.lines[i]];
      if (kind < 2 || t.rest?.[i] || (t.fade?.[i] ?? 255) < 128) continue;
      const o = VEHICLE_FLOATS * i;
      const row = t.pos[o];
      let k = 0;
      while (k + 1 < 10 && t.pos[o + 8 + 4 * k] <= 1 && f >= t.pos[o + 8 + 4 * k]) k++;
      const [from, m0, vf, af] = t.pos.subarray(o + 4 + 4 * k, o + 8 + 4 * k);
      const d = f - from;
      const dir = t.dirs?.[i] ? 1 : 0;
      const sign = dir ? -1 : 1;
      const G = before.get(t.ids[i]);
      const m = (m0 < 0 ? -1 - m0 : m0) + vf * d + af * d * d - sign * (G?.lag ?? 0);
      const j = Math.min(W - 2, Math.max(0, Math.floor(m / pathStep)));
      const g = m / pathStep - j;
      const q = 2 * (row * W + j);
      const dx = P[q + 2] - P[q];
      const dy = P[q + 3] - P[q + 1];
      let x = (P[q] + dx * g) * M;
      let y = (P[q + 1] + dy * g) * M;
      if (x < view[0] || x > view[2] || y < view[1] || y > view[3]) continue;
      const len = mv.lineLen[t.lines[i]];
      const goes = Math.max(0, (sign * (vf + 2 * af * d)) / span); // (the simulation's speed)
      const v = G ? G.v : goes;
      const a = G ? 0 : (sign * 2 * af) / (span * span);
      const body = this.body(row, m, sign, dir, len, v, a);
      const e = this.way(row, j, dir);
      if (e < 0 || !cars.q[e]) { this.hang(lags, t.ids[i], G, goes, Infinity, 0, dt); continue; }
      body.ways.push(e);
      const L = Math.hypot(dx, dy);
      const side = L ? S[q + dir] : 0;
      x += (-dy / (L || 1)) * side;
      y += (dx / (L || 1)) * side;
      const at = this.onto(e, x, y);
      const lanes = this.lanes(e, at.right);
      const stands = !vf && !af && !(G?.lag > 3);
      const V = { id: t.ids[i], lag: G?.lag ?? 0, push: G?.lag > 0.9 * LAG.maxM, s: at.s + len / 2, len, v, a, lanes, right: lanes.lastIndexOf(true), waits: stands && m0 < 0,
        doors: kind === 2 && stands && m0 >= 0 && !this.platforms.some((p) => Math.abs(p[0] - x) < PLATFORM_M && Math.abs(p[1] - y) < PLATFORM_M) };
      if (V.right < 0) { // (on its own lane or tracks: beside a middle lane, cars wait for its open doors)
        this.hang(lags, V.id, G, goes, Infinity, 0, dt);
        if (V.doors && w.mid?.[e]) this.file(out, e, V);
        continue;
      }
      let on = -1; // the way its path goes on to
      const end = cars.pathOf(e).len;
      for (let n = 1; end - V.s < NEAR_M && n * pathStep < NEAR_M + len && on < 0; n++) {
        const b = this.way(row, j + sign * n, dir);
        if (b >= 0 && b !== e && w.from[b] === w.to[e]) on = b;
      }
      const [gap, lead] = this.ahead(e, V, on);
      this.hang(lags, V.id, G, goes, gap, lead, dt);
      this.file(out, e, V);
      // Its front nearly on the next way, its tail still on the last.
      for (const [go, close] of [[1, end - V.s < NEAR_M], [-1, V.s - len < 0]]) {
        if (!close) continue;
        for (let n = 1; n < 4; n++) {
          const b = this.way(row, j + go * sign * n, dir);
          if (b === e) continue;
          if (b < 0 || !cars.q[b] || (go > 0 ? w.from[b] !== w.to[e] : w.to[b] !== w.from[e])) break;
          const l = Math.min(V.right, w.lanes[b] - 1);
          body.ways.push(b);
          this.file(out, b, { ...V, s: go > 0 ? V.s - end : cars.pathOf(b).len + V.s, lanes: Array.from({ length: w.lanes[b] }, (_, z) => z === l), right: l });
          break;
        }
      }
    }
    return out;
  }

  // The room ahead of vehicle V on way e to the next car or vehicle in the lanes it takes up, on the next way (on) too, and that one's speed.
  ahead(e, V, on) {
    const { cars } = this;
    let gap = Infinity;
    let lead = 0;
    const see = (b, lane, off) => {
      const l = cars.q[b]?.[lane] ?? [];
      for (let i = l.length - 1; i >= 0; i--) {
        const g = off + l[i].s - l[i].len - V.s;
        if (g < -3 || l[i].fade < 0) continue; // (behind its front, or on its way out)
        if (g < gap) { gap = g; lead = l[i].v; }
        break;
      }
      for (const o of cars.vs.get(b) ?? []) {
        const g = off + o.s - o.len - V.s;
        if (o.id !== V.id && o.lanes[lane] && off + o.s > V.s + 1 && g > -8 && g < gap) { gap = g; lead = o.v; }
      }
    };
    V.lanes.forEach((taken, lane) => { if (taken) see(e, lane, 0); });
    if (gap === Infinity && on >= 0 && cars.q[on]) see(on, cars.laneOn(e, V.right, on), cars.pathOf(e).len);
    return [gap, lead];
  }

  // How far vehicle id hangs back after dt more game seconds: the simulation has it going at `goes`, and there is `gap`
  // metres to one going at `lead`.
  hang(lags, id, G, goes, gap, lead, dt) {
    const lag = G?.lag ?? 0;
    const was = G?.v ?? goes;
    const room = gap - LAG.gapM;
    const most = room > 0 ? Math.sqrt(lead * lead + 2 * LAG.down * 0.7 * room) : 0;
    let v = Math.min(goes + Math.min(LAG.catchMs, lag / LAG.catchS), most);
    if (lag < 0.05 && v >= goes) return; // (just as the simulation has it)
    v = Math.max(0, Math.max(was - LAG.down * dt, Math.min(was + LAG.up * dt, v)));
    let next = lag + (goes - v) * dt;
    if (next > LAG.maxM) { next = LAG.maxM; v = Math.max(v, goes); }
    if (next > 0.02) lags.set(id, { lag: next, v });
  }

  // A vehicle's body along its path, its middle at metres m, as points [x, y, metres ahead of its front (0: its body)]:
  // {pts, v, a, ways (those it is on)}, kept by the cells round it.
  body(row, m, sign, dir, len, v, a) {
    const { pathWidth: W, pathStep, pathData: P, sideData: S } = this.movers;
    const pts = [];
    const ahead = v * SWEEP_S + 0.5 * Math.max(0, a) * SWEEP_S * SWEEP_S;
    for (let u = -len / 2; u <= len / 2 + ahead; u += BODY_M) {
      const q = (m + sign * u) / pathStep;
      const j = Math.min(W - 2, Math.max(0, Math.floor(q)));
      const g = Math.min(1, Math.max(0, q - j));
      const o = 2 * (row * W + j);
      const [dx, dy] = [P[o + 2] - P[o], P[o + 3] - P[o + 1]];
      const L = Math.hypot(dx, dy) || 1;
      const side = S[o + dir];
      pts.push((P[o] + dx * g) * M - (dy / L) * side, (P[o + 1] + dy * g) * M + (dx / L) * side, Math.max(0, u - len / 2));
    }
    const body = { pts, v, a, ways: [] };
    const cells = new Set();
    for (let i = 0; i < pts.length; i += 3) for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) cells.add(this.cell(pts[i], pts[i + 1], x, y));
    for (const c of cells) this.file(this.bodies, c, body);
    return body;
  }

  // Where a car on a way through a junction (path: junctions.js, a route's pts) next meets one of these vehicles, itself or where
  // it will be within `soon` seconds: metres past the corner, from u on; Infinity: nowhere. Not those on its own way,
  // which it follows.
  meets(bodies, path, own, u, soon) {
    let first = Infinity;
    for (const { pts, v, a, ways } of bodies) {
      if (ways.includes(own)) continue;
      const far = soon && Math.min(v * soon + 0.5 * Math.max(0, a) * soon * soon, a < -0.1 ? (v * v) / (-2 * a) : Infinity);
      for (let i = 0; i < path.length; i += 3) {
        if (path[i] < u) continue;
        if (path[i] >= first) break;
        for (let k = 0; k < pts.length && pts[k + 2] <= far; k += 3) {
          const [dx, dy] = [pts[k] - path[i + 1], pts[k + 1] - path[i + 2]];
          if (dx * dx + dy * dy < CLEAR_M * CLEAR_M) { first = path[i]; break; }
        }
      }
    }
    return first;
  }

  file(out, e, V) { if (out.has(e)) out.get(e).push(V); else out.set(e, [V]); }

  lanes(e, right) {
    const { lanes, lane0 } = this.cars.w;
    return Array.from({ length: lanes[e] }, (_, l) => Math.abs(right - lane0[e] - l * LANE_M) < BESIDE_M);
  }
}
