// Cars taking turns at junctions (map/cars.js). Each plans its whole way through one: the way it comes by, any short
// pieces inside (between a divided road's halves), and the way out. Where two such ways cross or merge, one car goes
// before the other: those already in go in the order they came; one coming up gives way to a bigger road's, and with
// the same light a left turn gives way to those coming the other way (it waits inside, and goes as the light changes).
// No one goes in without room on the way out.

const REACH_M = 45; // cars this far short of the line are coming up to it
const TOUCH_M = 2.4; // two ways this near are the same place
const STEP_M = 1.5;
const SHORT_M = 1.5; // a car waits this far short of where the other goes by
const SPARE_S = 0.8; // the time it wants to spare
const [STRAIGHT, RIGHT, LEFT] = [0, 1, 2];
const GOES = 2; // (car.light: too close to stop for it; cars.js)
const HARD_BRAKE = 6;

export class Junctions {
  constructor(cars) {
    this.cars = cars;
    this.seq = 0;
    this.ids = 0;
  }

  // New streets: which ways are inside a junction, and which junction each node is of (-1: none).
  set() {
    const { w, into, out } = this.cars;
    const at = (v) => new Set([...(into.get(v) ?? []), ...(out.get(v) ?? [])].map((e) => w.edge[e])).size;
    this.of = new Map();
    const joins = new Set(w.joins); // (a divided road's halves become one street, a ramp leaves: nothing crosses)
    for (const v of new Set([...into.keys(), ...out.keys()])) this.of.set(v, at(v) > 2 && !joins.has(v) ? v : -1);
    const root = (v) => { while (this.of.get(v) !== v) v = this.of.get(v); return v; };
    this.inner = new Uint8Array(w.n);
    for (let e = 0; e < w.n; e++) {
      if (this.of.get(w.from[e]) < 0 || this.of.get(w.to[e]) < 0 || !w.inner[e]) continue;
      this.inner[e] = 1;
      this.of.set(root(w.from[e]), root(w.to[e]));
    }
    for (const [v, o] of this.of) if (o >= 0) this.of.set(v, root(v));
    this.clear();
  }

  clear() {
    this.routes = new Map();
    this.lists = new Map();
  }

  // Which ways a car on way e takes next: one, and on through the pieces inside a junction. ok: its lane's turns.
  plan(car) {
    const { cars } = this;
    for (let n = 0; ; n++) {
      const ways = [cars.choose(car.e, 0)];
      let turn = ways[0] >= 0 ? cars.turn(car.e, ways[0]) : 0;
      while (ways[ways.length - 1] >= 0 && this.inner[ways[ways.length - 1]] && ways.length < 4) {
        const last = ways[ways.length - 1];
        const b = cars.choose(last, turn);
        if (b < 0) break;
        turn += cars.turn(last, b);
        ways.push(b);
      }
      car.kind = turn > 0.6 ? RIGHT : turn < -0.6 ? LEFT : STRAIGHT;
      car.next = ways[0];
      car.lanes = cars.lanesFor(car.e, ways[0], car.kind);
      car.then = ways.slice(1);
      car.turn = undefined;
      car.ahead = null;
      if (n > 5 || !car.near || this.inLane(car)) return;
    }
  }

  // Is it in a lane for its turn?
  inLane(car) { return car.lane >= car.lanes[0] && car.lane <= car.lanes[1]; }

  // Its route through the junction ahead: {ways, lanes, off (metres from the junction's first corner to each way's
  // start), pts [metres, x, y], line (where it waits), end (clear of it), kind, rank, lit}. Null: no junction there.
  route(car) {
    const { cars } = this;
    const { w } = cars;
    if (car.next < 0 || !cars.q[car.next] || !(this.of.get(w.to[car.e]) >= 0)) return null;
    const key = `${car.e},${car.lane},${car.next},${car.then}`;
    const had = this.routes.get(key);
    if (had) return had;
    const ways = [car.e, car.next, ...car.then];
    const lanes = [car.lane];
    const len = cars.pathOf(car.e).len;
    const off = [-len];
    for (let i = 1; i < ways.length; i++) {
      off.push(off[i - 1] + cars.pathOf(ways[i - 1]).len);
      lanes.push(cars.laneOn(ways[i - 1], lanes[i - 1], ways[i]));
    }
    const last = ways.length - 1;
    const lit = w.signal[4 * car.e + 1] > 0;
    const wide = (v) => (cars.reach.get(v) ?? 6) + 2;
    const line = (lit ? w.signal[4 * car.e] : Math.max(2, len - wide(w.to[car.e]))) - len;
    const end = off[last] + Math.min(cars.pathOf(ways[last]).len, wide(w.from[ways[last]]));
    const pts = [];
    const P = {};
    for (let i = 0; i <= last; i++) {
      const L = cars.pathOf(ways[i]).len;
      const [from, to] = [i ? 0 : Math.max(0, L + line), i === last ? Math.min(L, end - off[last] + 3) : L];
      for (let s = from; s < to || (i === last && s < to + STEP_M); s += STEP_M) {
        cars.place({ e: ways[i], s: Math.min(s, to), len: 0, lane: lanes[i], over: 0, prev: i ? ways[i - 1] : -1, prevLane: lanes[i - 1],
          came: i ? cars.turn(ways[i - 1], ways[i]) : 0, next: i < last ? ways[i + 1] : -1, to: lanes[i + 1] }, P);
        pts.push(off[i] + Math.min(s, to), P.x, P.y);
      }
    }
    const R = { id: ++this.ids, j: this.of.get(w.to[car.e]), ways, lanes, off, pts, line, end, kind: car.kind, rank: w.rank[car.e] + (cars.ramps.get(cars.pair(car.e, car.next))?.ramp ? 0.5 : 0), lit, meets: new Map() };
    this.routes.set(key, R);
    return R;
  }

  // Where routes A and B are in the same place: [A's first and last metres there, B's], or null.
  cross(A, B) {
    let x = A.meets.get(B.id);
    if (x !== undefined) return x;
    x = null;
    const [a, b] = [A.pts, B.pts];
    for (let i = 0; i < a.length; i += 3) {
      for (let k = 0; k < b.length; k += 3) {
        if ((a[i + 1] - b[k + 1]) ** 2 + (a[i + 2] - b[k + 2]) ** 2 > TOUCH_M * TOUCH_M) continue;
        if (!x) x = [a[i], a[i], b[k], b[k]];
        else { x[1] = a[i]; x[2] = Math.min(x[2], b[k]); x[3] = Math.max(x[3], b[k]); }
      }
    }
    A.meets.set(B.id, x);
    B.meets.set(A.id, x && [x[2], x[3], x[0], x[1]]);
    return x;
  }

  // Who is in each junction and who is coming up to it: {R, u (its nose, metres from the first corner), car}.
  collect() {
    for (const l of this.lists.values()) { l.inside.length = 0; l.near.length = 0; }
    const list = (j) => { let l = this.lists.get(j); if (!l) this.lists.set(j, (l = { inside: [], near: [] })); return l; };
    for (const car of this.cars.cars) {
      if (car.e < 0) continue;
      if (car.box) {
        const { R } = car.box;
        const i = R.ways.indexOf(car.e);
        car.u = i < 0 ? Infinity : R.off[i] + car.s;
        if (car.u - car.len > R.end) car.box = null;
        else list(R.j).inside.push(car);
      }
      if (car.box && car.box.R.ways.at(-1) !== car.e) continue;
      const left = this.cars.pathOf(car.e).len - car.s;
      if (left > REACH_M + 40) continue;
      if (!car.ahead || car.ahead.lanes[0] !== car.lane) car.ahead = this.route(car);
      if (car.ahead && -left > car.ahead.line - REACH_M) list(car.ahead.j).near.push(car);
    }
  }

  // How much further a car may go for the others at a junction: metres (Infinity: as far as it likes). first: no one
  // between it and the line. car.yields: it waits for its turn (not stuck).
  hold(car, first) {
    car.yields = false;
    let free = Infinity;
    if (car.box) free = this.inside(car);
    if (!car.ahead || !first || car.box?.R === car.ahead) return free;
    const R = car.ahead;
    const u = car.s - this.cars.pathOf(car.e).len;
    if (u > R.line - 0.3 || (car.v * car.v) / (2 * HARD_BRAKE) > R.line - u || this.may(car, R, u)) {
      if (u >= R.line - 0.3) { car.box = { R }; car.u = u; car.seq = ++this.seq; car.shut = false; this.lists.get(R.j)?.inside.push(car); }
      car.shut = false;
      return free;
    }
    car.shut = true;
    return Math.min(free, Math.max(0, R.line - u));
  }

  // May it go in?
  may(car, R, u) {
    const l = this.lists.get(R.j);
    const { cars } = this;
    const v = Math.max(car.v, 3);
    // Room on the way out, past those already going there.
    const last = R.ways.length - 1;
    const b = R.ways[last];
    const queue = cars.q[b]?.[R.lanes[last]];
    const tail = queue?.[queue.length - 1];
    let need = R.end - R.off[last] + car.len + 1;
    if (!l) return true;
    for (const o of l.inside) if (o !== car && o.e !== b && o.box.R.ways.at(-1) === b && o.box.R.lanes.at(-1) === R.lanes[last]) need += o.len + 2;
    if ((R.lit || R.kind !== STRAIGHT) && tail && tail.v < 6 && tail.s - tail.len + (tail.v * tail.v) / 4 < need) return false; // (were it to stop)
    for (const o of l.inside) {
      if (o === car) continue;
      const O = o.box.R;
      if (O.ways[0] === R.ways[0]) { if (O.lanes[0] === R.lanes[0] && (o.yields || (o.v < 1 && o.u - o.len < R.end))) return false; continue; }
      const x = this.cross(R, O);
      if (!x || o.u - o.len > x[3] || (o.e === b && O.lanes.at(-1) === R.lanes[last])) continue;
      if (o.yields && o.u < x[2]) continue; // (it waits for this one)
      if ((x[3] + o.len - o.u) / Math.max(o.v, 1) + 0.3 < (x[0] - u) / v) continue; // (gone by then)
      return false;
    }
    if (R.lit) return true; // (a left turn waits for those coming the other way inside)
    return !this.gives(car, R, u, l);
  }

  // Is one coming up that it has to let by? From where (its own metres), or 0.
  gives(car, R, u, l) {
    let at = 0;
    const tired = car.still > 20 ? 0.4 : 1; // (it takes a smaller gap in the end)
    for (const o of l.near) {
      const O = o.ahead;
      if (o === car || !O || O.ways[0] === R.ways[0] || o.shut || o.box?.R === O) continue;
      if (O.lit ? this.cars.light(o.e) && o.light !== GOES : false) continue;
      const before = R.lit && O.lit ? O.kind - R.kind : (O.rank - R.rank) || (O.kind - R.kind) || (o.still < car.still ? 1 : -1) * (o.still !== car.still) || 0;
      if (before > 0 || (before === 0 && (R.lit || o.v < 1))) continue;
      const x = this.cross(R, O);
      if (!x || u > x[0]) continue;
      const nose = o.s - this.cars.pathOf(o.e).len;
      const comes = (x[2] - nose) / Math.max(o.v, 4);
      const clear = (x[1] + car.len - u) / Math.max(car.v, 5) + 0.5;
      if (comes < (clear + SPARE_S) * tired) at = at ? Math.min(at, x[0]) : x[0];
    }
    return at;
  }

  // Inside: up to where it has to let another by.
  inside(car) {
    const { R } = car.box;
    const l = this.lists.get(R.j);
    if (!l || car.u > R.end) return Infinity;
    let to = Infinity;
    for (const o of l.inside) {
      if (o === car || !o.box || o.box.R.ways[0] === R.ways[0]) continue;
      const O = o.box.R;
      const x = this.cross(R, O);
      if (!x || car.u > x[0] - 0.3 || o.u - o.len > x[3] || (o.e === R.ways.at(-1) && O.ways.at(-1) === o.e)) continue;
      const there = o.u > x[2] - 0.3;
      if (!there && (o.yields || o.seq > car.seq)) continue;
      if (!there && (x[1] + car.len - car.u) / Math.max(car.v, 3) + 1 < (x[2] - o.u) / Math.max(o.v, 3)) continue;
      if (there && (x[3] + o.len - o.u) / Math.max(o.v, 0.5) < (x[0] - car.u) / Math.max(car.v, 3)) continue;
      to = Math.min(to, x[0] - SHORT_M);
    }
    if (R.lit && R.kind !== STRAIGHT) {
      const at = this.gives(car, R, car.u, l);
      if (at) { to = Math.min(to, at - SHORT_M); car.yields = true; }
    }
    return to === Infinity ? to : Math.max(0, to - car.u);
  }
}
