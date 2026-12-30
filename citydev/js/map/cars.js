// Cars on the map, up close: for show. The simulation has no cars of its own, only how many use each road in a period
// (sim/roads.js); on the streets in view this keeps about that many driving (sim/carflows.js sends the flows, lanes
// and signals). Each one follows the car ahead (the intelligent driver model), stops at the red lights drawn on the
// map, slows to turn, picks its way at each junction by how busy the ways on are, and takes turns there with those
// whose way crosses its own (map/junctions.js). Nothing they do reaches the
// simulation. They queue behind buses and streetcars, or go round them, and stop for a streetcar's open doors
// (map/amongcars.js). They come in at the edge of the view, and fade in and out along the streets where the flow asks for more
// or fewer (driveways and side streets).

import { AmongCars } from './amongcars.js';
import { Junctions } from './junctions.js';
import { decksOver, LANES_MIN_Z, stopLines, streetcarPlatforms } from './lanes.js';
import { isDark } from './theme.js';

export const CARS_MIN_Z = 14;
const MAX_CARS = 3000; // in view; busier than that, each stands for more
const MAX_RATE = 8; // × speed: past this the cars go no faster (nor their signals)
const GAME_SECONDS = 6; // a real second at 1×
const M = 28.99e6; // metres a Mercator unit here
const LANE_M = 3.3;
const STEP_S = 0.4; // game seconds a step at most
const FADE_S = 0.7; // real seconds
const [ACCEL, BRAKE, HEADWAY_S, GAP_M] = [1.8, 2.5, 1.1, 2];
const TURN_MS = 6; // through a sharp turn
const GIVE_WAY_MS = 3; // out of a small street onto a bigger one with no light
const AMBER_S = 3;
const LANE_VPH = 1500; // cars an hour a lane takes while its light is green
const BEHIND_M = 130; // one coming up this near behind has cars look for another lane
const NEAR_M = 38; // a stop line this close to a junction is the junction's
const HARD_BRAKE = 6;
const [STOPS, GOES] = [1, 2]; // what a car does about the light it meets, until it is green again
const LANE_CHANGE_M = 25; // driven while moving over a lane
const REROUTE_S = 6; // standing this long with no red light, a car tries another way on;
const STUCK_S = 45; // this long, it goes (a knot of cars waiting for each other)
// Vehicles by the hour, over the busiest hour of the period (first Monday's trips).
const HOURS = [0.35, 0.2, 0.08, 0.05, 0.05, 0.2, 0.45, 1, 1, 0.65, 0.9, 0.9, 0.95, 0.95, 1, 1, 0.9, 0.95, 0.8, 1, 0.6, 0.4, 0.35, 0.35];
// [share, length, width, height, cabin]
const KINDS = [[0.62, 4.5, 1.8, 1.45, 1], [0.27, 4.9, 1.95, 1.8, 1], [0.05, 6, 2.1, 2.4, 0], [0.06, 9, 2.5, 3.3, 0]];
const PAINT = ['#f4f4f2', '#f4f4f2', '#d4d6d8', '#b3b7bb', '#8b9197', '#5b6168', '#3d4248', '#33373c', '#a33a35', '#3f5f8c', '#5c7f9e', '#6f7f63', '#c9b68c'];
const VAN_PAINT = ['#f4f4f2', '#ecebe6', '#d9d6cc', '#c3cad1', '#b99f6a'];
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

// A car: a body, and a cabin with sloped glass on it. Each point: along, across (halves), height (share), light, part
// (0 body roof, 1 body side, 2 glass, 3 cabin roof).
const MESH = (() => {
  const out = [];
  const box = (b, t, side, top) => { // b, t: [x0, x1, half width, z] at the bottom and top
    const c = ([x0, x1, y, z]) => [[x0, -y, z], [x1, -y, z], [x1, y, z], [x0, y, z]];
    const B = c(b);
    const T = c(t);
    const quad = (q, light, part) => { for (const i of [0, 1, 2, 0, 2, 3]) out.push(...q[i], light, part); };
    [0.88, 0.8, 0.7, 0.76].forEach((light, i) => quad([B[i], B[(i + 1) % 4], T[(i + 1) % 4], T[i]], light, side));
    quad(T, 1, top);
  };
  box([-0.5, 0.5, 0.5, 0.1], [-0.5, 0.5, 0.5, 0.58], 1, 0);
  box([-0.42, 0.24, 0.45, 0.58], [-0.32, 0.08, 0.36, 1], 2, 3);
  return Float32Array.from(out);
})();

const VERT = `#version 300 es
in vec3 a_at;
in vec2 a_look; // light, part
in vec4 i_at; // metres from the anchor, the way it faces
in vec4 i_size; // length, width, height, 1 with a cabin
in vec4 i_rgba;
uniform mat4 u_matrix;
uniform float u_up; // Mercator units a metre up (0: flat)
uniform float u_mpp;
out vec4 v_c;
out vec2 v_q; // metres from its middle
out vec2 v_half;
flat out int v_part;
void main() {
  v_part = int(a_look.y + 0.5);
  vec2 size = max(i_size.xy, vec2(2.8, 1.7) * u_mpp);
  bool cabin = i_size.w > 0.5;
  bool top = v_part >= 2;
  float pad = v_part == 0 ? 0.7 * u_mpp : 0.0;
  v_half = 0.5 * size;
  v_q = a_at.xy * size + sign(a_at.xy) * pad;
  float z = cabin || a_at.z < 0.3 ? a_at.z : 1.0;
  vec2 p = i_at.xy + i_at.zw * v_q.x + vec2(-i_at.w, i_at.z) * v_q.y;
  gl_Position = top && !cabin ? vec4(2.0, 2.0, 2.0, 1.0) : u_matrix * vec4(p / ${M.toFixed(1)}, z * i_size.z * u_up, 1.0);
  v_c = vec4(v_part == 2 ? mix(vec3(0.13, 0.16, 0.2), i_rgba.rgb, 0.12) * a_look.x : i_rgba.rgb * a_look.x, i_rgba.a);
  if (!cabin && v_part == 0) v_c.rgb *= 0.97;
}`;
const FRAG = `#version 300 es
precision highp float;
in vec4 v_c;
in vec2 v_q;
in vec2 v_half;
flat in int v_part;
uniform float u_mpp;
uniform float u_alpha;
out vec4 colour;
void main() {
  float a = v_c.a * u_alpha;
  if (v_part == 0) { // rounded corners, a soft edge
    float r = 0.3 * v_half.y;
    vec2 e = abs(v_q) - (v_half - r);
    float d = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0) - r;
    a *= 1.0 - smoothstep(-0.6 * u_mpp, 0.6 * u_mpp, d);
    if (a < 0.02) discard;
  }
  colour = vec4(v_c.rgb * a, a);
}`;

// Elevated track, drawn into the depth alone: the cars under it don't show.
const DECK_VERT = `#version 300 es
in vec3 a_at; // metres from the anchor, metres up
uniform mat4 u_matrix;
uniform float u_up;
void main() {
  gl_Position = u_matrix * vec4(a_at.xy / ${M.toFixed(1)}, a_at.z * u_up, 1.0);
  gl_Position.z -= 0.0005 * gl_Position.w;
}`;
const DECK_FRAG = `#version 300 es
precision mediump float;
out vec4 colour;
void main() { colour = vec4(0.0); }`;
const STOREY_M = 7;

export class Cars {
  // program, movers: movers.js's. ask: sends for the streets, the first time they are needed.
  constructor(map, gl, program, ask, movers) {
    this.map = map;
    this.gl = gl;
    this.ask = ask;
    this.on = true;
    this.w = null; // the ways cars drive (sim/carflows.js carWays)
    this.live = []; // those in view
    this.cars = [];
    this.last = 0;
    this.t = 0; // game seconds on the cars' clock
    this.called = new Map(); // way -> its light's green just now, where a bus or streetcar called for it
    this.viewAt = 0;
    this.cursor = 0;
    this.transit = new AmongCars(this, movers);
    this.junctions = new Junctions(this);
    this.vs = new Map(); // the buses and streetcars on each way now
    this.scale = 1;
    this.program = program(gl, VERT, FRAG);
    this.loc = Object.fromEntries(['a_at', 'a_look', 'i_at', 'i_size', 'i_rgba'].map((a) => [a, gl.getAttribLocation(this.program, a)]));
    for (const u of ['u_matrix', 'u_up', 'u_mpp', 'u_alpha']) this.loc[u] = gl.getUniformLocation(this.program, u);
    this.deckProgram = program(gl, DECK_VERT, DECK_FRAG);
    this.deckLoc = { at: gl.getAttribLocation(this.deckProgram, 'a_at'), matrix: gl.getUniformLocation(this.deckProgram, 'u_matrix'), up: gl.getUniformLocation(this.deckProgram, 'u_up') };
    this.deckBuf = gl.createBuffer();
    this.decks = { from: null, n: 0 };
    this.mesh = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.mesh);
    gl.bufferData(gl.ARRAY_BUFFER, MESH, gl.STATIC_DRAW);
    this.buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    map.on('move', () => { this.moved = true; });
  }

  show(on) {
    this.on = on;
    if (!on) this.clear();
  }

  clear() {
    for (const e of this.live) this.q[e] = null;
    this.live = [];
    this.cars = [];
    this.transit.lags = new Map();
    this.moved = true;
  }

  // From the worker: the streets (when they are new), and this period's flows on them.
  set(m) {
    if (m.ways) {
      this.clear();
      const w = (this.w = m.ways);
      this.lined = false;
      this.q = new Array(w.n).fill(null); // of each way in view: a line of cars a lane, the first ahead
      this.box = new Float32Array(4 * w.n);
      this.path = new Array(w.n).fill(null);
      this.out = new Map(); // node -> the ways out of it
      this.into = new Map();
      this.reach = new Map(); // node -> half the widest road there
      this.top = new Map(); // node -> the biggest road's class
      const file = (map, v, e) => { if (map.has(v)) map.get(v).push(e); else map.set(v, [e]); };
      for (let e = 0; e < w.n; e++) {
        let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
        for (let i = w.start[e]; i < w.start[e + 1]; i++) {
          x0 = Math.min(x0, w.pts[2 * i]); x1 = Math.max(x1, w.pts[2 * i]);
          y0 = Math.min(y0, w.pts[2 * i + 1]); y1 = Math.max(y1, w.pts[2 * i + 1]);
        }
        this.box.set([x0, y0, x1, y1], 4 * e);
        file(this.out, w.from[e], e);
        file(this.into, w.to[e], e);
        for (const v of [w.from[e], w.to[e]]) {
          this.reach.set(v, Math.max(this.reach.get(v) ?? 0, w.half[e]));
          this.top.set(v, Math.min(this.top.get(v) ?? 99, w.rank[e]));
        }
      }
      this.ramps = new Map(); // two streets' pair at a ramp -> {right: their right lanes meet (else their left), ramp: it comes in by it}
      for (let i = 0; i < (w.ramps?.length ?? 0); i += 4) {
        const [one, main, ramp, side] = w.ramps.subarray(i, i + 4);
        for (const [k, right] of [[ramp, side > 0], [main, side < 0]]) {
          this.ramps.set(k * 2 ** 24 + one, { right, ramp: k === ramp });
          this.ramps.set(one * 2 ** 24 + k, { right, ramp: false });
        }
      }
      this.junctions.set();
    }
    // No more than its lights let through (as the simulation's queues: sim/transit.js QUEUE), or it would only jam.
    const { signal, lanes } = this.w;
    this.vph = m.vph.map((x, e) => Math.min(x, LANE_VPH * lanes[e] * (signal[4 * e + 1] ? signal[4 * e + 3] / signal[4 * e + 1] : 1)));
    this.slow = m.slow;
    this.moved = true;
  }

  // Up close cars stop at the lines drawn, short of the crosswalks: known once the lanes are (map/lanes.js).
  async line() {
    this.lined = true;
    const { w } = this;
    const { a, b, stops } = await stopLines();
    const X = (lon) => ((lon + 180) / 360 - this.anchor[0]) * M;
    this.transit.platforms = (await streetcarPlatforms()).flat().map(([lon, lat]) => [X(lon), this.mercY(lat)]);
    if (w !== this.w) return;
    for (let e = 0; e < w.n; e++) {
      const k = w.edge[e];
      if (!w.signal[4 * e + 1] || !(k < a.length)) continue;
      const on = w.from[e] === a[k] && w.to[e] === b[k];
      if (!on && (w.from[e] !== b[k] || w.to[e] !== a[k])) continue;
      const back = stops[2 * k + (on ? 1 : 0)];
      const len = this.pathOf(e).len;
      if (back && len - w.signal[4 * e] < NEAR_M) w.signal[4 * e] = Math.max(2, len - back); // (else a crossing partway along)
    }
    this.junctions.clear();
    for (const car of this.cars) car.ahead = null;
  }

  // A way's line, its lengths along and the way to its right at each point, worked out the first time it is driven.
  pathOf(e) {
    if (this.path[e]) return this.path[e];
    const { start, pts } = this.w;
    const xs = [];
    const ys = [];
    const at = [];
    for (let i = start[e]; i < start[e + 1]; i++) {
      const [x, y] = [pts[2 * i], pts[2 * i + 1]];
      const n = xs.length;
      const d = n ? Math.hypot(x - xs[n - 1], y - ys[n - 1]) : 0;
      if (n && d < 0.05) continue;
      xs.push(x); ys.push(y); at.push(n ? at[n - 1] + d : 0);
    }
    if (xs.length < 2) { xs.push(xs[0] + 0.5); ys.push(ys[0]); at.push(0.5); }
    const n = xs.length;
    const nx = new Float64Array(n);
    const ny = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let ux = 0;
      let uy = 0;
      for (const j of [i - 1, i]) {
        if (j < 0 || j + 1 >= n) continue;
        const d = at[j + 1] - at[j];
        ux += (xs[j + 1] - xs[j]) / d; uy += (ys[j + 1] - ys[j]) / d;
      }
      const L = Math.hypot(ux, uy) || 1;
      nx[i] = -uy / L; ny[i] = ux / L;
    }
    return (this.path[e] = { xs, ys, at, nx, ny, len: at[n - 1] });
  }

  // m metres along a way, o to the right of its line: into P, its direction there too.
  point(e, m, o, P) {
    const p = this.pathOf(e);
    let i = 0;
    while (i < p.at.length - 2 && p.at[i + 1] < m) i++;
    const d = p.at[i + 1] - p.at[i];
    const f = Math.min(1, Math.max(0, (m - p.at[i]) / d));
    P.ux = (p.xs[i + 1] - p.xs[i]) / d;
    P.uy = (p.ys[i + 1] - p.ys[i]) / d;
    P.x = p.xs[i] + (p.xs[i + 1] - p.xs[i]) * f + (p.nx[i] + (p.nx[i + 1] - p.nx[i]) * f) * o;
    P.y = p.ys[i] + (p.ys[i + 1] - p.ys[i]) * f + (p.ny[i] + (p.ny[i + 1] - p.ny[i]) * f) * o;
  }

  // How sharply way b leaves way a: the turn's angle, to the right positive.
  turn(a, b) {
    const p = this.pathOf(a);
    const q = this.pathOf(b);
    const n = p.xs.length;
    const [ax, ay] = [p.xs[n - 1] - p.xs[n - 2], p.ys[n - 1] - p.ys[n - 2]];
    const [bx, by] = [q.xs[1] - q.xs[0], q.ys[1] - q.ys[0]];
    return Math.atan2(ax * by - ay * bx, ax * bx + ay * by); // (y runs south)
  }

  held(e) {
    let n = 0;
    for (const l of this.q[e]) n += l.length;
    return n;
  }

  // Which way next, at the end of way e: the busier the likelier, straight on before turning, no U-turns, and away
  // from those with more cars than their flow makes. turned: how far it has turned in this junction already.
  choose(e, turned) {
    const { edge, to } = this.w;
    const ways = this.out.get(to[e]) ?? [];
    let total = 0;
    const W = ways.map((b) => {
      if (edge[b] === edge[e]) return 0;
      const a = Math.abs(turned + this.turn(e, b));
      const room = this.q[b] ? Math.min(1.5, (this.target(b) + 1) / (this.held(b) + 1)) : 1;
      const w = (this.vph[b] + 1) * (a < 0.6 ? 3 : a < 2.4 ? 1 : 0.02) * room * room;
      total += w;
      return w;
    });
    let r = Math.random() * total;
    for (let i = 0; i < W.length; i++) if (W[i] && (r -= W[i]) <= 0) return ways[i];
    return -1;
  }

  // Cars a way holds now, on average: its flow over the time they take along it, and at its light.
  target(e) {
    const f = (this.vph[e] / 3600) * this.scale * this.hour;
    const { signal, kmh, lanes } = this.w;
    const len = this.pathOf(e).len;
    const C = signal[4 * e + 1];
    const red = C ? C - signal[4 * e + 3] : 0;
    return Math.min(f * (len / ((kmh[e] / 3.6) / this.slow[e]) + (C ? (red * red) / (2 * C) : 0)), (len * lanes[e]) / 9);
  }

  mercY(lat) {
    const s = Math.sin((lat * Math.PI) / 180);
    return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) - this.anchor[1]) * M;
  }

  // The ways in view (and a little past it), and how many cars each car drawn stands for there.
  look() {
    this.moved = false;
    this.viewAt = performance.now();
    const c = this.map.getCenter();
    const b = this.map.getBounds();
    const X = (lon) => ((lon + 180) / 360 - this.anchor[0]) * M;
    const Y = (lat) => this.mercY(lat);
    const el = this.map.getCanvas();
    const mpp = M / (512 * 2 ** this.map.getZoom());
    const far = Math.max(el.clientWidth, el.clientHeight) * mpp; // (tilted, the view runs to the horizon)
    const pad = 150;
    const [x0, x1] = [Math.max(X(b.getWest()) - pad, X(c.lng) - far), Math.min(X(b.getEast()) + pad, X(c.lng) + far)];
    const [y0, y1] = [Math.max(Y(b.getNorth()) - pad, Y(c.lat) - far), Math.min(Y(b.getSouth()) + pad, Y(c.lat) + far)];
    this.view = [x0, y0, x1, y1];
    const B = this.box;
    const live = [];
    for (let e = 0; e < this.w.n; e++) {
      if (B[4 * e] < x1 && B[4 * e + 2] > x0 && B[4 * e + 1] < y1 && B[4 * e + 3] > y0 && this.vph[e] > 0) live.push(e);
    }
    if (!this.lined && this.map.getZoom() >= LANES_MIN_Z) this.line();
    this.scale = 1;
    let total = 0;
    for (const e of live) total += this.target(e);
    this.scale = Math.min(1, MAX_CARS / Math.max(1, total));
    const was = this.q;
    const keep = new Set(live);
    let gone = false;
    for (const e of this.live) if (!keep.has(e)) { for (const l of was[e]) for (const car of l) { car.e = -1; gone = true; } was[e] = null; }
    if (gone) this.cars = this.cars.filter((car) => car.e >= 0);
    this.live = live;
    const fresh = live.filter((e) => !was[e]);
    for (const e of fresh) was[e] = Array.from({ length: this.w.lanes[e] }, () => []);
    for (const e of fresh) this.fill(e);
    // Where cars come in: from ways out of view.
    this.gates = live.filter((e) => (this.into.get(this.w.from[e]) ?? []).some((a) => this.w.edge[a] !== this.w.edge[e] && !was[a]));
  }

  make(e, lane, s, v, alpha) {
    let r = Math.random();
    let kind = 0;
    while (kind < KINDS.length - 1 && (r -= KINDS[kind][0]) > 0) kind++;
    const paint = kind > 1 ? VAN_PAINT : PAINT;
    const [, len, wide, high, cabin] = KINDS[kind];
    const car = { e, lane, s, v, next: -1, then: [], prev: -1, prevLane: 0, len: len * (0.94 + 0.12 * Math.random()), wide, high, cabin,
      rgb: rgb(paint[Math.floor(Math.random() * paint.length)]), will: 0.85 + 0.3 * Math.random(), alpha, fade: alpha < 1 ? 1 : 0, over: 0, still: 0, light: 0, hx: 0, hy: 0, wait: Math.random() };
    this.junctions.plan(car);
    this.cars.push(car);
    return car;
  }

  pace(e) { return Math.max(2, this.w.kmh[e] / 3.6 / this.slow[e]); }

  // A way coming into view: its cars, spread along it.
  fill(e) {
    const n = Math.floor(this.target(e) + Math.random());
    const len = this.pathOf(e).len;
    const lanes = this.q[e];
    for (let i = 0; i < n; i++) {
      const lane = i % lanes.length;
      const row = Math.ceil((n - lane) / lanes.length);
      const k = Math.floor(i / lanes.length);
      const s = len * (1 - (k + 0.15 + 0.7 * Math.random()) / row);
      const ahead = lanes[lane][lanes[lane].length - 1];
      if (ahead && ahead.s - ahead.len - s < 2) continue;
      lanes[lane].push(this.make(e, lane, s, this.pace(e) * 0.8, 1));
    }
  }

  // Is there room in a lane of way e for a car with its nose at s? The place in the line, or -1.
  room(e, lane, s, len, gap = 4) {
    const l = this.q[e][lane];
    let i = 0;
    while (i < l.length && l[i].s >= s) i++;
    if (i && l[i - 1].s - l[i - 1].len - s < gap) return -1;
    if (i < l.length && s - len - l[i].s < gap + 0.5 * l[i].v) return -1;
    if (this.vs.get(e)?.some((V) => V.lanes[lane] && s > V.s - V.len - gap && s - len < V.s + gap + 2 * V.v)) return -1;
    return i;
  }

  // Is a bus or streetcar in a car's way in this lane: a slow one ahead, open doors, or one coming up behind it?
  blocked(vs, lane, car, pace) {
    return vs.some((V) => {
      const gap = V.s - V.len - car.s;
      if (gap > -1) return gap < 60 && V.v < 0.6 * pace && (V.lanes[lane] || (V.doors && lane > V.right));
      return V.lanes[lane] && car.s - car.len - V.s < BEHIND_M;
    });
  }

  // A way at a time: more cars or fewer where they have drifted from the flow.
  tend(real) {
    let n = Math.min(this.live.length, Math.ceil((this.live.length * real) / 1.5));
    while (n-- > 0) {
      this.cursor = (this.cursor + 1) % this.live.length;
      const e = this.live[this.cursor];
      const lanes = this.q[e];
      const want = this.target(e);
      const off = want - this.held(e); // (with some give: they bunch at the lights)
      if (off > 0.5 + 0.3 * want + Math.random() && this.cars.length < 1.3 * MAX_CARS) {
        const lane = Math.floor(Math.random() * lanes.length);
        const s = 6 + Math.random() * Math.max(0, this.pathOf(e).len - 12);
        const i = this.room(e, lane, s, 6, 6);
        if (i >= 0) lanes[lane].splice(i, 0, this.make(e, lane, s, this.pace(e) * 0.6, 0));
      } else if (off < -1 - 0.5 * want - 2 * Math.random()) {
        const l = lanes[Math.floor(Math.random() * lanes.length)];
        if (l.length) l[l.length - 1].fade = -1;
      }
    }
  }

  // A bus or streetcar waiting at a red light stands behind the cars the simulation has there (sim/transit.js QUEUE): where
  // fewer are drawn, the ones missing come in, from the last back.
  queue(e, vs, stop) {
    for (const V of vs) {
      if (!V.waits || V.s < 0 || stop - V.s < 9 || vs.some((o) => o !== V && o.lanes[V.right] && o.s > V.s)) continue;
      const l = this.q[e][V.right];
      const i = l.findIndex((car) => car.s <= V.s + 2);
      const n = i < 0 ? l.length : i; // (those ahead of it)
      const last = n ? l[n - 1] : null;
      const s = Math.min(stop - 0.5, last ? last.s - last.len - GAP_M : Infinity);
      if (s - V.s < 6.5 || last?.v > 1 || this.cars.length > 1.3 * MAX_CARS) continue;
      const car = this.make(e, V.right, s, 0, 0);
      car.len = Math.min(car.len, s - V.s - 1);
      l.splice(n, 0, car);
    }
  }

  // The lights called for by a bus or streetcar with priority (worker.js calledNow): [way, green start (mod 1200), length, …].
  callLights(list) {
    this.called.clear();
    for (let i = 0; i < list.length; i += 3) this.called.set(list[i], [list[i + 1], list[i + 2]]);
  }

  // The light at the end of way e: 0 green (or none), 1 amber, 2 red.
  light(e) {
    const { signal } = this.w;
    const called = this.called.get(e);
    if (called) {
      const into = (((this.t - called[0]) % 1200) + 1200) % 1200 - called[1];
      return into < 0 ? 0 : into < AMBER_S ? 1 : 2;
    }
    const C = signal[4 * e + 1];
    if (!C) return 0;
    const into = (((this.t - signal[4 * e + 2]) % C) + C) % C - signal[4 * e + 3];
    return into < 0 ? 0 : into < AMBER_S ? 1 : 2;
  }

  // The cars' time, for the lights drawn: past MAX_RATE it falls behind the game's. Null while there are none.
  lightTime() { return this.on && this.live.length && this.t ? this.t : null; }

  step(dt) {
    const { signal, lanes, lane0, rank, to } = this.w;
    const quick = (1 + this.rate) / 2; // (fading out of a bus's way: sooner the faster the game)
    for (const e of this.gates) {
      if (Math.random() > (this.vph[e] / 3600) * this.scale * this.hour * dt || this.held(e) > 1.3 * this.target(e) + 2) continue;
      const lane = Math.floor(Math.random() * lanes[e]);
      const l = this.q[e][lane];
      const last = l[l.length - 1];
      if ((!last || last.s - last.len > 8) && this.room(e, lane, 0.5, 5) >= 0) l.push(this.make(e, lane, 0.5, this.pace(e) * 0.9, 1));
    }
    this.junctions.collect();
    const P = {};
    for (const e of this.live) {
      const Q = this.q[e];
      const pace = this.pace(e);
      const len = this.pathOf(e).len;
      const stop = signal[4 * e];
      const lit = signal[4 * e + 1] > 0;
      const light = this.light(e);
      const vs = this.vs.get(e);
      if (vs && light === 2) this.queue(e, vs, stop);
      // Buses and streetcars about the junctions at both ends of it.
      const path = this.pathOf(e);
      const [near, behind] = [path.xs.length - 1, 0].map((i) => this.transit.bodies.get(this.transit.cell(path.xs[i], path.ys[i])));
      const line = lit ? stop : Math.max(2, len - (this.reach.get(to[e]) ?? 6) - 2); // (where it waits for one to go by)
      const minor = !lit && rank[e] > (this.top.get(to[e]) ?? 99) && (this.out.get(to[e])?.length ?? 0) > 2;
      for (let lane = 0; lane < Q.length; lane++) {
        const l = Q[lane];
        let ahead = null;
        for (let i = 0; i < l.length; i++) {
          const car = l[i];
          const v0 = pace * car.will;
          let gap = Infinity; // to what it must stop behind
          let lead = 0; // how fast that goes
          if (ahead) { gap = ahead.s - ahead.len - car.s; lead = ahead.v; }
          let waiting = false;
          // Not green: it stops at the line if it still can, and stays there until green.
          if (!light) car.light = 0;
          else if (car.s < stop) {
            car.light ||= (car.v * car.v) / (2 * (light === 1 ? BRAKE : HARD_BRAKE)) < stop - car.s ? STOPS : GOES;
            waiting = car.light === STOPS;
            if (waiting && stop + GAP_M - car.s < gap) { gap = stop + GAP_M - car.s; lead = 0; }
          }
          let limit = v0;
          let held = false; // behind a bus or streetcar
          let brisk = 1; // holding one up: off sooner
          for (const V of vs ?? []) {
            const g = V.s - V.len - car.s;
            if (g > -1) {
              // Behind it; or beside where people get on and off: short of the rear doors, if it still can.
              const beside = V.doors && lane > V.right && (car.v * car.v) / (2 * HARD_BRAKE) < g + 1;
              if ((V.lanes[lane] || beside) && g < gap) { gap = Math.max(0.3, g); lead = V.lanes[lane] ? V.v : 0; held = true; }
            } else if (V.lanes[lane] && !car.fade) {
              // In front of it: it keeps up, and turns off (fades) where it would be run into, by one that can hang back no more.
              const d = car.s - car.len - V.s;
              if (d < 25) limit = Math.max(limit, 1.1 * V.v);
              if (V.lag > 2 && d < BEHIND_M) brisk = 1.8;
              const reach = V.a < -0.1 ? (V.v * V.v) / (-2 * V.a) : Infinity;
              if (d < -3 || (V.push && V.v > car.v && d < reach && d / (V.v - car.v) < (FADE_S * GAME_SECONDS * this.rate) / quick)) car.fade = -quick;
            }
          }
          const next = car.next >= 0 && this.q[car.next] ? car.next : -1;
          const left = len - car.s;
          // At a junction: a bus or streetcar across its way (it waits at the line, or, past that, short of it), and
          // its turn among the cars.
          const first = !ahead || ahead.s >= line;
          let hold = Infinity;
          const route = car.box?.R ?? (first && left < 60 ? car.ahead : null);
          const by = route && (near ?? behind);
          if (by) {
            const u = car.box ? car.u : car.s - len;
            const at = this.transit.meets(by, route.pts, e, car.box ? u - car.len : -Infinity, car.box ? 0.7 : lit ? 1.5 : 3);
            if (at < u) car.fade ||= -quick; // (it drives through where the car stands)
            else if (at < Infinity) {
              if (car.box) hold = Math.max(0, at - 1.5 - u);
              else if ((car.v * car.v) / (2 * HARD_BRAKE) < line - car.s) hold = line - car.s;
              held = hold < Infinity;
            }
          }
          if (!waiting) hold = Math.min(hold, this.junctions.hold(car, first && hold === Infinity));
          held ||= car.yields;
          if (hold < Infinity && hold + GAP_M < gap) { gap = hold + GAP_M; lead = 0; }
          if (left < 60) {
            if (next >= 0) {
              if (!ahead) { // the last car round the corner
                const into = this.laneInto(car, next);
                const nl = this.q[next][into];
                const last = nl[nl.length - 1];
                for (const V of this.vs.get(next) ?? []) {
                  const g = left + V.s - V.len;
                  const beside = V.doors && into > V.right && (car.v * car.v) / (2 * HARD_BRAKE) < g + 1;
                  if ((V.lanes[into] || beside) && g > -1 && g < gap) { gap = Math.max(0.3, g); lead = V.lanes[into] ? V.v : 0; held = true; }
                }
                if (last && left + last.s - last.len < gap) { gap = left + last.s - last.len; lead = last.v; }
                const line = left + signal[4 * next] + GAP_M; // (a red light just round it)
                if (line < gap && this.light(next)) { gap = line; lead = 0; }
              }
              const sharp = Math.abs(car.turn ??= this.turn(e, next));
              const end = Math.min(minor ? GIVE_WAY_MS : Infinity, sharp > 0.45 ? TURN_MS + 8 * Math.max(0, 1.2 - sharp) : Infinity);
              if (end < limit) limit = Math.min(limit, Math.sqrt(end * end + 2 * 1.8 * Math.max(0, left - 8)));
            }
          }
          const closing = car.v - lead;
          const want = GAP_M + Math.max(0, (car.v * HEADWAY_S) / brisk + (car.v * closing) / (2 * Math.sqrt(ACCEL * BRAKE)));
          const free = car.v <= limit ? 1 - (car.v / limit) ** 4 : -Math.min(2, (car.v - limit) * 0.8);
          const a = Math.max(-8, ACCEL * brisk * (free - (gap < 200 ? (want / Math.max(0.3, gap)) ** 2 : 0)));
          let v = Math.max(0, car.v + a * dt);
          let ds = 0.5 * (car.v + v) * dt;
          if (gap < Infinity) ds = Math.min(ds, Math.max(0, gap - 0.5));
          if (waiting && car.s + ds > stop - 0.1) { ds = Math.max(0, stop - 0.1 - car.s); v = 0; } // (never over the line)
          if (ds > hold - 0.1) { ds = Math.max(0, hold - 0.1); v = 0; }
          car.s += ds;
          car.v = v;
          car.over *= Math.exp(-ds / (LANE_CHANGE_M / 3));
          car.still = v < 0.3 && !waiting && !held && !ahead ? car.still + dt : 0; // (first in line, with no light to wait for)
          if (!ahead && car.still > REROUTE_S) { // (the way it wants is full: another, or off down a side street)
            if (car.still > (car.box ? STUCK_S / 2 : STUCK_S)) car.fade = -1;
            else if (left < 40 && !car.box && Math.random() < dt / 4) this.junctions.plan(car);
          }
          ahead = car;
        }
      }
      // Into the lane their turn is from, when there is room beside them.
      if (Q.length > 1) {
        for (let lane = 0; lane < Q.length; lane++) {
          for (let i = Q[lane].length - 1; i >= 0; i--) {
            const car = Q[lane][i];
            if ((car.wait -= dt) > 0 || car.next < 0) continue;
            car.wait = 1.5;
            if (car.box?.R.ways.includes(e) && car.box.R.ways.at(-1) !== e) continue; // (no changing lanes in a junction)
            let best = Math.min(car.lanes[1], Math.max(car.lanes[0], lane));
            if (best !== lane && !car.near && len - car.s < 25) { car.near = true; this.junctions.plan(car); continue; } // (too late: it goes where its lane does)
            const stuck = vs && len - car.s > 15 && this.blocked(vs, lane, car, pace);
            if (vs && len - car.s > 40 && best !== lane && this.blocked(vs, lane + Math.sign(best - lane), car, pace)) best = lane;
            if (stuck && best === lane) best = [lane + 1, lane - 1].find((o) => o >= 0 && o < Q.length && !this.blocked(vs, o, car, pace)) ?? lane;
            if (best === lane || (car.v < 2 && !stuck) || car.s < 5) continue;
            const over = lane + Math.sign(best - lane);
            const j = this.room(e, over, car.s, car.len);
            if (j < 0) continue;
            Q[lane].splice(i, 1);
            Q[over].splice(j, 0, car);
            car.over += (lane - over) * LANE_M;
            car.lane = over;
          }
        }
      }
      // Past the end: on to the next way.
      for (const l of Q) {
        while (l.length && l[0].s >= len) {
          const car = l.shift();
          const b = car.next;
          if (b < 0 || !this.q[b]) { car.e = -1; continue; }
          const lane = this.laneInto(car, b);
          const nl = this.q[b][lane];
          const last = nl[nl.length - 1];
          car.s = Math.max(0, Math.min(car.s - len, last ? last.s - last.len - 0.5 : Infinity));
          if (Math.abs(car.turn ?? 0) < 0.14) { // (from where it is, eased into the lane)
            this.point(e, len, lane0[e] + car.lane * LANE_M + car.over, P);
            const [x, y] = [P.x, P.y];
            this.point(b, 0, lane0[b] + lane * LANE_M, P);
            car.over = (x - P.x) * -P.uy + (y - P.y) * P.ux;
          } else car.over = 0;
          car.prev = e;
          car.prevLane = car.lane;
          car.came = car.turn ?? 0;
          car.e = b;
          car.lane = lane;
          car.light = 0;
          car.near = false;
          if (car.then.length) { car.next = car.then.shift(); car.turn = undefined; car.lanes = [0, this.w.lanes[b] - 1]; } else this.junctions.plan(car);
          nl.push(car);
        }
      }
    }
  }

  // The lane it takes on way b: turning, the near one; going on, the one it is in.
  laneInto(car, b) { return this.laneOn(car.e, car.lane, b, (car.turn ??= this.turn(car.e, b))); }

  laneOn(e, lane, b, t = this.turn(e, b)) {
    const n = this.w.lanes[b];
    const x = this.ramps.get(this.pair(e, b));
    if (x) return Math.max(0, Math.min(n - 1, x.right ? lane + n - this.w.lanes[e] : lane));
    return t > 0.6 ? n - 1 : t < -0.6 ? 0 : Math.min(lane, n - 1);
  }

  // The lanes of way e that lead into way b: [first, last]. kind: straight on, right or left (junctions.js).
  lanesFor(e, b, kind) {
    const n = this.w.lanes[e];
    const x = b >= 0 ? this.ramps.get(this.pair(e, b)) : null;
    if (x) { const m = Math.min(n, this.w.lanes[b]); return x.right ? [n - m, n - 1] : [0, m - 1]; }
    return kind === 1 ? [n - 1, n - 1] : kind === 2 ? [0, 0] : [0, n - 1];
  }

  pair(e, b) { return this.w.edge[e] * 2 ** 24 + this.w.edge[b]; }

  // Round a junction, half of it on each way: how far before and after the corner a car starts to turn.
  corner(a, b) {
    const v = this.w.to[a];
    const r = (this.out.get(v)?.length ?? 0) > 2 ? (this.reach.get(v) ?? 6) + 2 : 5;
    return [Math.min(r, 0.5 * this.pathOf(a).len), Math.min(r, 0.5 * this.pathOf(b).len)];
  }

  // Where a car's middle is.
  place(car, P) {
    const { lane0 } = this.w;
    let e = car.e;
    let m = car.s - car.len / 2;
    let a = -1; // turning from way a into b, x metres past the corner
    let b;
    let x;
    let la;
    let lb;
    if (car.prev >= 0 && Math.abs(car.came) >= 0.14) {
      const [, after] = this.corner(car.prev, e);
      if (m < after) { a = car.prev; b = e; x = m; la = car.prevLane; lb = car.lane; }
    }
    if (a < 0 && car.next >= 0 && m >= 0) {
      const t = (car.turn ??= this.turn(e, car.next));
      const len = this.pathOf(e).len;
      if (len - m < 30 && Math.abs(t) >= 0.14 && len - m < this.corner(e, car.next)[0]) { a = e; b = car.next; x = m - len; la = car.lane; lb = car.to ?? this.laneInto(car, b); }
    }
    if (a >= 0) {
      const [ra, rb] = this.corner(a, b);
      const f = Math.min(1, Math.max(0, (x + ra) / (ra + rb)));
      const over = a === car.prev ? 0 : car.over;
      this.point(a, this.pathOf(a).len - ra, lane0[a] + la * LANE_M + over, P);
      const [ax, ay, aux, auy] = [P.x, P.y, P.ux, P.uy];
      this.point(b, rb, lane0[b] + lb * LANE_M + (a === car.prev ? car.over : 0), P);
      const det = aux * -P.uy + auy * P.ux;
      const [dx, dy] = [P.x - ax, P.y - ay];
      let g = Math.abs(det) > 0.1 ? (dx * -P.uy + dy * P.ux) / det : -1; // (where the two lines meet)
      const d = Math.hypot(dx, dy);
      if (g < 0 || g > 2 * d) g = d / 2;
      const [cx, cy] = [ax + aux * g, ay + auy * g];
      const h = 1 - f;
      const [bx, by] = [P.x, P.y];
      P.ux = h * (cx - ax) + f * (bx - cx);
      P.uy = h * (cy - ay) + f * (by - cy);
      P.x = h * h * ax + 2 * h * f * cx + f * f * bx;
      P.y = h * h * ay + 2 * h * f * cy + f * f * by;
      const L = Math.hypot(P.ux, P.uy) || 1;
      P.ux /= L; P.uy /= L;
      return;
    }
    if (m < 0 && car.prev >= 0) { // (its tail still on the way before)
      e = car.prev;
      const n = this.pathOf(e).len;
      this.point(e, Math.max(0, n + m), lane0[car.e] + car.lane * LANE_M + car.over, P);
      return;
    }
    this.point(e, m, lane0[e] + car.lane * LANE_M + car.over, P);
  }

  // The elevated track shown, as triangles for the depth (made again when it changes): how many points.
  deckMesh() {
    const from = decksOver();
    if (this.decks.from === from) return this.decks.n;
    const X = (lon) => ((lon + 180) / 360 - this.anchor[0]) * M;
    const out = [];
    for (const { pts, off, half, up } of from) {
      const p = pts.map(([lon, lat]) => [X(lon), this.mercY(lat)]);
      for (let i = 0; i < p.length - 1; i++) {
        const [dx, dy] = [p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]];
        const d = Math.hypot(dx, dy);
        if (!d) continue;
        const [nx, ny] = [-dy / d, dx / d];
        const at = (q, o, s) => [q[0] + nx * o + (dx / d) * s, q[1] + ny * o + (dy / d) * s, up * STOREY_M];
        const q = [at(p[i], off - half, -0.5), at(p[i + 1], off - half, 0.5), at(p[i + 1], off + half, 0.5), at(p[i], off + half, -0.5)];
        for (const j of [0, 1, 2, 0, 2, 3]) out.push(...q[j]);
      }
    }
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.deckBuf);
    gl.bufferData(gl.ARRAY_BUFFER, Float32Array.from(out), gl.STATIC_DRAW);
    this.decks = { from, n: out.length / 3 };
    return this.decks.n;
  }

  // One picture: the cars moved on by the time since the last (none while paused), then drawn. clock: game minutes now, f: the part of the frame gone.
  draw(u, z, dpr, { moving, speed, clock, f, up, anchor }) {
    this.anchor = anchor;
    const now = performance.now();
    const real = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!this.on) return;
    if (z < CARS_MIN_Z) { if (this.live.length) this.clear(); return; }
    if (!this.w) { this.ask?.(); this.ask = null; return; }
    const at = (clock / 60) % 24;
    const h = Math.floor(at);
    this.hour = HOURS[h] + (HOURS[(h + 1) % 24] - HOURS[h]) * (at - h);
    if (this.moved && now - this.viewAt > 200) this.look();
    if (!this.live.length) return;
    if (moving) {
      const dt = real * GAME_SECONDS * Math.min(speed, MAX_RATE);
      const n = Math.max(1, Math.ceil(dt / STEP_S));
      this.rate = Math.min(speed, MAX_RATE);
      this.vs = speed <= MAX_RATE ? this.transit.now(f, dt) : new Map(); // (faster than that, they fly through the cars)
      if (speed > MAX_RATE) this.transit.lags = new Map();
      const end = speed <= MAX_RATE ? clock * 60 : this.t + dt;
      for (let i = 1; i <= n; i++) { this.t = end - ((n - i) * dt) / n; this.step(dt / n); }
      this.tend(real);
      let gone = false;
      for (const car of this.cars) {
        if (car.e < 0) { gone = true; continue; }
        if (!car.fade) continue;
        car.alpha += (car.fade * real) / FADE_S;
        if (car.alpha >= 1) { car.alpha = 1; car.fade = 0; }
        if (car.alpha <= 0) { const l = this.q[car.e][car.lane]; l.splice(l.indexOf(car), 1); car.e = -1; gone = true; }
      }
      if (gone) this.cars = this.cars.filter((car) => car.e >= 0);
    }
    const count = this.cars.length;
    if (!count) return;
    if (!this.data || this.data.length < 9 * count) { this.data = new Float32Array(9 * (count + 500)); this.bytes = new Uint8Array(this.data.buffer); }
    const D = this.data;
    const P = {};
    const shade = isDark() ? 0.82 : 1;
    for (let i = 0; i < count; i++) {
      const car = this.cars[i];
      this.place(car, P);
      if (!car.hx && !car.hy) { car.hx = P.ux; car.hy = P.uy; }
      const turn = moving ? Math.min(1, 0.05 + car.v * real * 1.2 * Math.min(speed, MAX_RATE)) : 0; // (it comes round as it goes)
      car.hx += (P.ux - car.hx) * turn;
      car.hy += (P.uy - car.hy) * turn;
      const L = Math.hypot(car.hx, car.hy) || 1;
      const o = 9 * i;
      D[o] = P.x; D[o + 1] = P.y; D[o + 2] = car.hx / L; D[o + 3] = car.hy / L;
      D[o + 4] = car.len; D[o + 5] = car.wide; D[o + 6] = car.high; D[o + 7] = car.cabin;
      const c = 4 * (o + 8);
      this.bytes[c] = car.rgb[0] * shade; this.bytes[c + 1] = car.rgb[1] * shade; this.bytes[c + 2] = car.rgb[2] * shade;
      this.bytes[c + 3] = 255 * Math.min(1, Math.max(0, car.alpha));
    }
    const gl = this.gl;
    const l = this.loc;
    const deck = this.deckMesh();
    if (up > 0 || deck) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.clear(gl.DEPTH_BUFFER_BIT); }
    if (deck) {
      gl.useProgram(this.deckProgram);
      gl.uniformMatrix4fv(this.deckLoc.matrix, false, u);
      gl.uniform1f(this.deckLoc.up, up);
      gl.colorMask(false, false, false, false);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.deckBuf);
      gl.enableVertexAttribArray(this.deckLoc.at);
      gl.vertexAttribPointer(this.deckLoc.at, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, deck);
      gl.disableVertexAttribArray(this.deckLoc.at);
      gl.colorMask(true, true, true, true);
      if (!up) gl.depthMask(false); // (flat, the cars are all at one height)
    }
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(l.u_matrix, false, u);
    gl.uniform1f(l.u_up, up);
    gl.uniform1f(l.u_mpp, M / (512 * 2 ** z * dpr));
    gl.uniform1f(l.u_alpha, Math.min(1, 0.25 + (z - CARS_MIN_Z) * 1.5));
    const attr = (a, n, type, norm, stride, from, each) => {
      gl.enableVertexAttribArray(a);
      gl.vertexAttribPointer(a, n, type, norm, stride, from);
      gl.vertexAttribDivisor(a, each);
    };
    gl.bindBuffer(gl.ARRAY_BUFFER, this.mesh);
    attr(l.a_at, 3, gl.FLOAT, false, 20, 0, 0);
    attr(l.a_look, 2, gl.FLOAT, false, 20, 12, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, D.subarray(0, 9 * count), gl.DYNAMIC_DRAW);
    attr(l.i_at, 4, gl.FLOAT, false, 36, 0, 1);
    attr(l.i_size, 4, gl.FLOAT, false, 36, 16, 1);
    attr(l.i_rgba, 4, gl.UNSIGNED_BYTE, true, 36, 32, 1);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, MESH.length / 5, count);
    gl.depthMask(true);
    gl.disable(gl.DEPTH_TEST);
    for (const a of ['a_at', 'a_look', 'i_at', 'i_size', 'i_rgba']) { gl.vertexAttribDivisor(l[a], 0); gl.disableVertexAttribArray(l[a]); }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
}
