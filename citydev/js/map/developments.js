// Developments on the map (SPEC §6.6, M6 stage 3): each project's lot, fitted to its street, and its massing
// going through the construction stages: announced (outline and sign), demolition (hoarding goes up, the old
// buildings go and the lot turns to bare ground), excavation (a pit), rising (floor by floor, bare frame over the
// cladding, a crane on tall ones), complete (gold for a couple of days), then its normal colour while people move in.

import { firstSymbolLayer, landLayer, PICKED } from './basemap.js';
import { stageOf } from '../game/developments.js';
import { outline } from '../game/designs.js';
import { boundsOf, inset, inside, landAround, lotPoly, turned } from '../game/shapes.js';
import { detailLayer, setDetailGrowth, setDetailMeshes, setDetailOn, setDetailPicked } from './devdetail.js';

export { setCraneMotion } from './devdetail.js';

const M_LAT = 110540; // metres per degree of latitude
const mLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);
const COLOUR = { rising: '#f7f3ea', gold: '#e9c15a', crane: '#d99a2b', ground: '#d8c6a5', outline: '#9c7c4a', park: '#b9d9a4',
  landmark: '#c9d8e6', // a district's skyline (an arc's finale), glassy once open
  pit: '#a88f6a', hoarding: '#3f4a55' };
// A finished building's materials (designs.js), three tones each, kept soft beside the city's cream buildings.
const MATERIAL = {
  brick: ['#dbc3b2', '#d1b5a2', '#e3cfc0'], precast: ['#ede6d9', '#e4dccc', '#f1ebe0'], glass: ['#c8d6de', '#bccdd7', '#d3dee4'],
  metal: ['#d6d7d5', '#cbcdcc', '#dedcd5'], retail: ['#e3c991'], roof: ['#d3ccbf'], park: [COLOUR.park],
  asphalt: ['#b3b1ac'], paint: ['#f4f1e8'], deck: ['#8f8d88'], // (park-and-ride)
};
const SEARCH_M = 150; // how far a site looks for its street
const CELL = 0.002; // street index cell, degrees

// ---------------------------------------------------------------- streets

let streets = null;
// The street network as segments in a grid, for finding the street a site faces (motorways kept to measure how
// far a site is from one: fitStreet never faces them).
function loadStreets() {
  streets ??= fetch('data/toronto/streets.json').then((r) => r.json()).then((s) => {
    const E = s.edges;
    const grid = new Map();
    const skip = new Set(['trail']);
    for (let k = 0; k < E.a.length; k++) {
      const cls = s.classes[E.cls[k]];
      if (skip.has(cls)) continue;
      let x = s.nodes[2 * E.a[k]];
      let y = s.nodes[2 * E.a[k] + 1];
      const pts = [[x, y]];
      const g = s.geom[k];
      for (let j = 0; j < g.length; j += 2) pts.push([(x += g[j]), (y += g[j + 1])]);
      pts.push([s.nodes[2 * E.b[k]], s.nodes[2 * E.b[k] + 1]]);
      for (let j = 1; j < pts.length; j++) {
        const seg = [pts[j - 1][0] / 1e5, pts[j - 1][1] / 1e5, pts[j][0] / 1e5, pts[j][1] / 1e5, cls, k, s.names[E.name[k]]];
        const key = `${Math.floor((seg[0] + seg[2]) / 2 / CELL)},${Math.floor((seg[1] + seg[3]) / 2 / CELL)}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(seg);
      }
    }
    return grid;
  });
  return streets;
}
// Streets you built and opened (M7): their segments in a grid of their own, looked up with the city's.
let ownGrid = new Map();
export function setPlayerStreets(segs) {
  ownGrid = new Map();
  // (in pieces under half a cell, as the city's are short: a site looks only a few cells around it)
  for (const [x0, y0, x1, y1, cls] of segs) {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / (CELL / 2)));
    for (let i = 0; i < n; i++) {
      const seg = [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, x0 + ((x1 - x0) * (i + 1)) / n, y0 + ((y1 - y0) * (i + 1)) / n, cls];
      const key = `${Math.floor((seg[0] + seg[2]) / 2 / CELL)},${Math.floor((seg[1] + seg[3]) / 2 / CELL)}`;
      if (!ownGrid.has(key)) ownGrid.set(key, []);
      ownGrid.get(key).push(seg);
    }
  }
}
// The city's streets cleared (streets.js isCleared): a lot may be built over them.
let isGone = null;
export const setGoneStreets = (fn) => { isGone = fn; };
const segsAt = (grid, key) => {
  const a = isGone ? grid.get(key)?.filter((s) => !isGone(s[5])) : grid.get(key);
  const b = ownGrid.get(key);
  return b ? [...(a ?? []), ...b] : a;
};

// ---------------------------------------------------------------- barriers: rail and water

// Lines a lot keeps off besides streets (player's reports 2026-12-19): rail track at the surface or elevated (towers
// on the Barrie line; setRailTrack) and water's edge (the lake shore, rivers, ponds: water.json; setWater). A lot
// keeps CLEAR metres off them and never faces a street across one; developers don't pick a site beside track
// (railNear). Segments [lon0, lat0, lon1, lat1] in the street grid's cells, cut short so each sits in its cell.
const CLEAR = { rail: 15, water: 5 }; // metres from the line: a two-track corridor and its fence; a shore path
const OPEN_CLEAR = 100; // a site with no street near (its lot centred on it) moves this far from a barrier
const barrierGrids = { rail: new Map(), water: new Map() };
function gridOf(polylines) {
  const grid = new Map();
  for (const pts of polylines) {
    for (let j = 1; j < pts.length; j++) {
      const [a, b] = [pts[j - 1], pts[j]];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (CELL / 2)));
      for (let k = 0; k < n; k++) {
        const seg = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, a[0] + ((b[0] - a[0]) * (k + 1)) / n, a[1] + ((b[1] - a[1]) * (k + 1)) / n];
        const key = `${Math.floor((seg[0] + seg[2]) / 2 / CELL)},${Math.floor((seg[1] + seg[3]) / 2 / CELL)}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(seg);
      }
    }
  }
  return grid;
}
export function setRailTrack(polylines) { barrierGrids.rail = gridOf(polylines); }
// water.json (delta-encoded, 1e-5 degrees): its lines, and the edges of its areas.
export function setWater(data) {
  const read = (list) => list.map((flat) => {
    const pts = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i < flat.length; i += 2) { x += flat[i]; y += flat[i + 1]; pts.push([x / 1e5, y / 1e5]); }
    return pts;
  });
  const areas = read(data.areas);
  barrierGrids.water = gridOf([...read(data.lines), ...areas]);
  shores.clear();
  for (const pts of areas) {
    for (let j = 1; j < pts.length; j++) {
      const [a, b] = [pts[j - 1], pts[j]];
      for (let k = Math.floor(Math.min(a[1], b[1]) / CELL); k <= Math.floor(Math.max(a[1], b[1]) / CELL); k++) {
        if (!shores.has(k)) shores.set(k, []);
        shores.get(k).push([a[0], a[1], b[0], b[1]]);
      }
    }
  }
}
const shores = new Map(); // the areas' edges, by rows of cells
/** Is a point in the lake, a pond, a channel or a wide river? */
export function onWater(lon, lat) {
  let wet = false;
  for (const [x0, y0, x1, y1] of shores.get(Math.floor(lat / CELL)) ?? []) if ((y0 > lat) !== (y1 > lat) && lon < x0 + ((lat - y0) * (x1 - x0)) / (y1 - y0)) wet = !wet;
  return wet;
}
/** A lot (its ring, [lon, lat]) with any of it in water. */
export function lotWet(ring) {
  const b = boundsOf([ring]);
  for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) { const p = [b.x0 + ((b.x1 - b.x0) * i) / 8, b.y0 + ((b.y1 - b.y0) * j) / 8]; if (inside(p, ring) && onWater(...p)) return true; }
  return ring.some((p) => onWater(...p));
}
/** The nearest land to a point in water, 40 m in from its shore: [lon, lat]; the point itself on land. */
export function landNear(lon, lat) {
  if (!onWater(lon, lat)) return [lon, lat];
  const at = (m, a) => [lon + (m * Math.cos(a)) / mLon(lat), lat + (m * Math.sin(a)) / M_LAT];
  for (let m = 10; m <= 3000; m += 10) {
    for (let k = 0; k < 32; k++) {
      const a = (k * Math.PI) / 16;
      if ([0, 20, 40, 60].every((d) => !onWater(...at(m + d, a)))) return at(m + 40, a);
    }
  }
  return [lon, lat];
}
// The barriers around a point, in metres from it (east, north): [[ax, ay, bx, by, clear, kind]].
function barriersAround(lon, lat, kinds = ['rail', 'water']) {
  const kx = mLon(lat);
  const cx = Math.floor(lon / CELL);
  const cy = Math.floor(lat / CELL);
  const out = [];
  for (const kind of kinds) {
    for (let i = -2; i <= 2; i++) {
      for (let j = -2; j <= 2; j++) {
        for (const [x0, y0, x1, y1] of barrierGrids[kind].get(`${cx + i},${cy + j}`) ?? []) {
          out.push([(x0 - lon) * kx, (y0 - lat) * M_LAT, (x1 - lon) * kx, (y1 - lat) * M_LAT, CLEAR[kind], kind]);
        }
      }
    }
  }
  return out;
}
const distToSeg = (px, py, [ax, ay, bx, by]) => {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(ax + t * dx - px, ay + t * dy - py);
};
const nearestOf = (segs, x = 0, y = 0) => {
  let best = null;
  for (const s of segs) { const d = distToSeg(x, y, s); if (!best || d < best.d) best = { d, s }; }
  return best;
};
// Metres from a point to the nearest surface or elevated track (Infinity past about 300 m).
export function railNear(lon, lat) {
  return nearestOf(barriersAround(lon, lat, ['rail']))?.d ?? Infinity;
}
// Whether segment (0,0)–(px,py) crosses segment s.
const crosses = (px, py, [ax, ay, bx, by]) => {
  const side = (x0, y0, x1, y1, x, y) => Math.sign((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0));
  return side(0, 0, px, py, ax, ay) * side(0, 0, px, py, bx, by) < 0 && side(ax, ay, bx, by, 0, 0) * side(ax, ay, bx, by, px, py) < 0;
};

// The street a site faces: the lot's frame, its origin on the street's edge nearest the site, x along the
// street and y toward the site. {lon, lat, ux, uy, vx, vy, cls, name, highwayM, railM, room, blocked}; with no street
// near, a north-facing frame centred on the site. A lot never faces a motorway; highwayM is how far the site is from
// one (Infinity past the search), so infill keeps off them, and railM from track. room: the biggest lot the block has
// room for at the origin, to the next streets and barriers ({left, right, back} metres), so a lot keeps off them.
// blocked: a barrier at the lot's own frontage.
const ROOM_M = 250;
export const LOT_M = [250, 250]; // the biggest lot there is: along the street, and deep
const HALF = { motorway: 15, trunk: 12, primary: 10, secondary: 9, tertiary: 7 }; // half a street's width, metres
const FACE = {
  along: 45, // metres either way of the site its street is followed for the line the lot is set to
  same: Math.cos((30 * Math.PI) / 180), // two directions as good as one
  bend: 4, // metres the street itself may bend into the lot before it counts
  main: { trunk: 10, primary: 10, secondary: 10, tertiary: 5 }, // as if this much nearer: a site faces the main street of two
  cramped: 60, // as if this much further: no room for a lot
  short: 25, // the same: a lot too shallow to reach the site
  keep: 45, // as if this much nearer, each: the street, and the side, the site faced before
};
// A site too cramped for its lot: a barrier at its frontage, or a design that outgrew the room it was given (need:
// the lot it must hold, {w, d} metres; developments.js plan). Tried again SHIFT_M away to each side of the nearest
// barrier, or along the street both ways and behind the block, then twice as far, keeping the roomiest.
const SHIFT_M = 45;
const WANT = { w: 30, d: 20 };
const cramped = (f, want) => f.blocked || (f.room && (f.room.back < want.d || f.room.left + f.room.right < want.w));
export async function fitStreet(lon, lat, need = null) {
  const want = need ?? WANT;
  const f = await fitAt(lon, lat, want);
  if (!cramped(f, want) || (!need && !f.blocked)) return f;
  const near = nearestOf(barriersAround(lon, lat));
  let dirs;
  if (near && near.d < 100) {
    const [ax, ay, bx, by] = near.s;
    const n = Math.hypot(bx - ax, by - ay) || 1;
    dirs = [[-(by - ay) / n, (bx - ax) / n], [(by - ay) / n, -(bx - ax) / n]];
  } else if (f.cls) dirs = [[f.ux, f.uy], [-f.ux, -f.uy], [f.vx, f.vy]];
  else return f;
  const kx = mLon(lat);
  const area = (x) => (x.room ? (x.room.left + x.room.right) * x.room.back : Infinity);
  let best = f;
  for (const far of [SHIFT_M, 2 * SHIFT_M]) {
    for (const [dx, dy] of dirs) {
      const g = await fitAt(lon + (dx * far) / kx, lat + (dy * far) / M_LAT, want);
      const [a, b] = [cramped(best, want), cramped(g, want)];
      if ((a && !b) || (a === b && area(g) > area(best))) best = g;
    }
    if (!cramped(best, want)) break;
  }
  return best;
}
// The streets a site could face, the best first: the frames of those round its block (one for each side of it). was:
// the frame it had, whose street it keeps if it can. lots: rings to keep off too (other developments).
export async function facesAt(lon, lat, was = null, want = WANT, lots = []) {
  const grid = await loadStreets();
  const kx = mLon(lat);
  const cx = Math.floor(lon / CELL);
  const cy = Math.floor(lat / CELL);
  const near = []; // the street segments around, metres from the site: [ax, ay, bx, by, half width, class, name]
  const motorways = []; // of them, motorways
  const bars = barriersAround(lon, lat);
  for (const ring of lots) for (let i = 1; i < ring.length; i++) bars.push([...[ring[i - 1], ring[i]].flatMap(([x, y]) => [(x - lon) * kx, (y - lat) * M_LAT]), 1, 'lot']);
  const railM = nearestOf(bars.filter((s) => s[5] === 'rail'))?.d ?? Infinity;
  for (let i = -2; i <= 2; i++) {
    for (let j = -2; j <= 2; j++) {
      for (const [x0, y0, x1, y1, cls, , name] of segsAt(grid, `${cx + i},${cy + j}`) ?? []) {
        const s = [(x0 - lon) * kx, (y0 - lat) * M_LAT, (x1 - lon) * kx, (y1 - lat) * M_LAT, HALF[cls] ?? 5, cls, name ?? ''];
        near.push(s);
        if (cls === 'motorway') motorways.push(s);
      }
    }
  }
  const highwayM = nearestOf(motorways)?.d ?? Infinity;
  const out = [];
  out.motorways = motorways;
  out.bars = bars;
  const feet = [];
  for (const s of near) {
    const [ax, ay, bx, by, , cls] = s;
    const [dx, dy] = [bx - ax, by - ay];
    const len2 = dx * dx + dy * dy;
    if (cls === 'motorway' || len2 < 1) continue;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    const [px, py] = [ax + t * dx, ay + t * dy];
    const d = Math.hypot(px, py);
    if (d <= SEARCH_M) feet.push({ d, px, py, s, past: Math.abs(px * dx + py * dy) > Math.abs(px * dy - py * dx) });
  }
  // (past: a street that ends well before the site, not alongside it, is faced only for want of another)
  feet.sort((a, b) => a.past - b.past || a.d - b.d);
  for (const { d, px, py, s, past } of feet) {
    if (past && out.length) break;
    // (a street across another one, or across track or water, is not on the site's block)
    if (bars.some((b) => crosses(px, py, b)) || near.some((b) => b !== s && crosses(px * 0.95, py * 0.95, b))) continue;
    let f = frameOn(px, py, d, s, near, bars);
    // (the street bends into the lot, or a corner is cut off: set back a little if that gives it room)
    for (const back of [5, 10, 20]) {
      if (!cramped(f, want)) break;
      const g = frameOn(px, py, d, s, near, bars, back);
      if (!cramped(g, want)) f = g;
    }
    // (one frame a side of the block: the street's next segments, or a street that only changes its name)
    if (out.some((g) => { const c = g.vx * f.vx + g.vy * f.vy; return g.name === f.name ? c > 0.5 : c > FACE.same && Math.abs((f.ox - g.ox) * g.vx + (f.oy - g.oy) * g.vy) < 15; })) continue;
    const y = -f.ox * f.vx - f.oy * f.vy; // how deep the site is
    const kept = was?.cls ? FACE.keep * ((was.name === f.name) + (was.vx * f.vx + was.vy * f.vy > FACE.same)) : 0;
    f.score = d - (FACE.main[f.cls] ?? 0) - kept + (cramped(f, want) ? FACE.cramped : 0) + (f.room.back < y ? FACE.short : 0);
    out.push(f);
  }
  out.sort((a, b) => a.score - b.score);
  return Object.assign(out.map(({ ox, oy, score, bounds, lines, ...f }) => {
    const g = { lon: lon + ox / kx, lat: lat + oy / M_LAT, ...f, highwayM, railM };
    Object.defineProperties(g, { bounds: { value: bounds }, lines: { value: lines } }); // (what is around the lot, for limitsOf and blockAround: never saved)
    return g;
  }), { motorways, bars, highwayM });
}
async function fitAt(lon, lat, want) {
  const faces = await facesAt(lon, lat, null, want);
  if (faces.length) return faces[0];
  // An open site (no street near; player's report 2026-12-19, a lot on Brown's Line): its lot is centred on it, so
  // the site moves straight away from any barrier or motorway nearer than OPEN_CLEAR (an interchange's land), a few
  // times for some on two sides.
  const { bars, motorways, highwayM } = faces;
  const avoid = [...bars, ...motorways];
  let sx = 0;
  let sy = 0;
  for (let t = 0; t < 4; t++) {
    const nb = nearestOf(avoid, sx, sy);
    if (!nb || nb.d >= OPEN_CLEAR) break;
    const [ax, ay, bx, by] = nb.s;
    const dx = bx - ax;
    const dy = by - ay;
    const k = Math.max(0, Math.min(1, ((sx - ax) * dx + (sy - ay) * dy) / (dx * dx + dy * dy || 1)));
    const fx = ax + k * dx;
    const fy = ay + k * dy;
    let nx = sx - fx;
    let ny = sy - fy;
    if (Math.hypot(nx, ny) < 0.5) { nx = -dy; ny = dx; } // on the line: off to one side
    const n = Math.hypot(nx, ny) || 1;
    sx = fx + (nx / n) * OPEN_CLEAR;
    sy = fy + (ny / n) * OPEN_CLEAR;
  }
  const at = nearestOf(bars.filter((s) => s[5] === 'rail'), sx, sy)?.d ?? Infinity;
  return { lon: lon + sx / mLon(lat), lat: lat + sy / M_LAT, ux: 1, uy: 0, vx: 0, vy: 1, cls: null, centre: true, highwayM, railM: at };
}
// The frame of a lot on street segment s, nearest the site (0, 0) at (px, py), d metres away; extra: set back further.
function frameOn(px, py, d, s, near, bars, extra = 0) {
  const [, , , , half, cls, name] = s;
  let len = Math.hypot(s[2] - s[0], s[3] - s[1]);
  let ux = (s[2] - s[0]) / len;
  let uy = (s[3] - s[1]) / len;
  // The street itself: its pieces along the site that go the same way, so one short or crooked segment does not turn the
  // lot, and a bend further on is not taken for a cross street (player's report 2026-12-24, Queens Quay).
  const own = new Set();
  let [sx, sy, cx, cy, w] = [0, 0, 0, 0, 0];
  for (const q of near) {
    const [dx, dy] = [q[2] - q[0], q[3] - q[1]];
    const l = Math.hypot(dx, dy);
    if (l < 0.5 || (q !== s && q[6] !== name && q[5] !== cls)) continue;
    const c = (dx * ux + dy * uy) / l;
    if (q !== s && Math.abs(c) < FACE.same) continue;
    const off = (x, y) => Math.abs((x - px) * uy - (y - py) * ux);
    if (q !== s && Math.min(off(q[0], q[1]), off(q[2], q[3])) > (q[6] === name ? 25 : 6)) continue;
    own.add(q);
    const n = Math.max(1, Math.ceil(l / 5));
    for (let k = 0; k < n; k++) {
      const [x, y] = [q[0] + (dx * (k + 0.5)) / n, q[1] + (dy * (k + 0.5)) / n];
      if (Math.hypot(x - px, y - py) > FACE.along || off(x, y) > 8) continue;
      const e = l / n;
      sx += (Math.sign(c) * dx * e) / l; sy += (Math.sign(c) * dy * e) / l;
      cx += x * e; cy += y * e; w += e;
    }
  }
  if (w > 0) {
    len = Math.hypot(sx, sy);
    [ux, uy] = [sx / len, sy / len];
    const t = (px - cx / w) * ux + (py - cy / w) * uy;
    [px, py] = [cx / w + t * ux, cy / w + t * uy];
  }
  // y points from the street to the site (to the left of the street when the site is on it).
  let vx = -uy;
  let vy = ux;
  if (d > 1 && -px * vx - py * vy < 0) { vx = -vx; vy = -vy; ux = -ux; uy = -uy; }
  // Track along the street on the site's side of its centre line (a line of yours drawn down the road's edge;
  // player's report 2026-12-19): the lot's front moves back from the street edge to its clearance behind it. Track
  // down the far half of the street leaves the lot facing the street, as along any line in a median.
  let set = extra;
  for (const [ax, ay, bx, by, clear, kind] of bars) {
    if (kind !== 'rail') continue;
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 4));
    for (let k = 0; k <= n; k++) {
      const qx = ax + ((bx - ax) * k) / n - px;
      const qy = ay + ((by - ay) * k) / n - py;
      const x = qx * ux + qy * uy;
      const y = qx * vx + qy * vy - half; // from the street's edge, toward the site
      if (Math.abs(x) <= 30 && y > -half && y < clear) set = Math.max(set, y + clear);
    }
  }
  const ox = px + vx * (half + set);
  const oy = py + vy * (half + set);
  // What is around the lot (player's report 2026-12-19: lots across streets): every street and barrier, as points
  // every 4 m in the lot's frame, each kept off by its line's clearance (half a street's width; a barrier's CLEAR). A
  // line on the street's side of the frontage counts only where it crosses the frontage (a cross street, not the street
  // itself or a line down its median).
  const bounds = [];
  const lines = []; // (the same whole, with their full clearance: blockAround)
  let blocked = false;
  for (const q of [...near, ...bars]) {
    const [ax, ay, bx, by] = q;
    const bar = q.length === 6;
    const clear = own.has(q) ? q[4] - FACE.bend : q[4];
    const [x0, y0, x1, y1] = [(ax - ox) * ux + (ay - oy) * uy, (ax - ox) * vx + (ay - oy) * vy, (bx - ox) * ux + (by - oy) * uy, (bx - ox) * vx + (by - oy) * vy];
    lines.push([x0, y0, x1, y1, q[4]]);
    if (Math.max(y0, y1) <= -clear || Math.min(y0, y1) >= ROOM_M + clear || Math.max(x0, x1) <= -ROOM_M - clear || Math.min(x0, x1) >= ROOM_M + clear) continue;
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4));
    const across = Math.max(y0, y1) > 0 && !own.has(q);
    for (let k = 0; k <= n; k++) {
      const [x, y] = [x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n];
      if (y <= -clear || (y <= 0 && !across && !own.has(q))) continue;
      bounds.push([x, y, clear]);
      // A barrier at the lot's own frontage (a lot always reaches the origin, and is at least 20 × 15 m): no cut helps.
      if (bar && q[5] !== 'lot' && Math.abs(x) < clear && y < 15 + clear) blocked = true;
    }
  }
  bounds.sort((a, b) => a[1] - a[2] - b[1] + b[2]);
  // The biggest lot at the origin: as it grows deeper it meets each in turn, which then cuts the side it is on.
  const room = { left: 0, right: 0, back: 0 };
  let [left, right, best] = [ROOM_M, ROOM_M, -1];
  const depth = -ox * vx - oy * vy; // (one that reaches the site counts for more)
  const tryAt = (back) => {
    const area = Math.min(LOT_M[0], left + right) * Math.min(LOT_M[1], back) * (back < Math.min(depth, LOT_M[1]) ? 0.6 : 1);
    if (left + right > 0 && area > best) { best = area; Object.assign(room, { left, right, back }); }
  };
  for (const [x, y, clear] of bounds) {
    if (y - clear >= ROOM_M) break;
    if (y - clear > 0) tryAt(y - clear);
    if (x >= 0) right = Math.min(right, x - clear); else left = Math.min(left, -x - clear);
  }
  tryAt(ROOM_M);
  for (const k in room) room[k] = Math.floor(room[k]);
  return { ox, oy, ux, uy, vx, vy, cls, name, room, blocked, bounds, lines };
}
// The block round a point of a frame (metres), as a polygon: the land to its streets, track, water and neighbours' lots,
// at most LOT_M; null if the point is on none of it.
export function blockAround(f, [x, y]) {
  const w = LOT_M[0] / 2;
  const land = (x0, x1) => landAround([x, y], f.lines, { x0, x1, y0: -20, y1: LOT_M[1] });
  if (f.lines) {
    let P = land(x - w, x + w);
    let b = P && boundsOf([P]);
    if (!P || (b.x0 > x - w + 5 && b.x1 < x + w - 5)) return P;
    P = land(x - 2 * w, x + 2 * w) ?? P; // (it goes on past the first look)
    b = boundsOf([P]);
    if (b.x1 - b.x0 <= 2 * w) return P;
    const x0 = Math.max(b.x0, Math.min(b.x1 - 2 * w, x - w)); // (too long a block: the stretch round the point)
    return land(x0, x0 + 2 * w);
  }
  return [[-w, 0], [w, 0], [w, 120], [-w, 120]];
}
// How far each edge of a lot could go with the others where they are: {left, right, back}, metres as in room.
export function limitsOf(f, L) {
  if (!f.bounds) return f.room ?? { left: 125, right: 125, back: 120 };
  const out = { left: L.x1 - LOT_M[0], right: L.x0 + LOT_M[0], back: LOT_M[1] };
  for (const [x, y, clear] of f.bounds) {
    const beside = y - clear < L.y1 - 1;
    if (beside && x > (L.x0 + L.x1) / 2) out.right = Math.min(out.right, x - clear);
    else if (beside) out.left = Math.max(out.left, x + clear);
    else if (x + clear > L.x0 + 1 && x - clear < L.x1 - 1) out.back = Math.min(out.back, y - clear);
  }
  return { left: -Math.ceil(out.left), right: Math.floor(out.right), back: Math.floor(out.back) };
}

// ---------------------------------------------------------------- geometry

// A point in a lot's frame (metres) on the map, and back.
export function toMap(f, x, y) {
  return [f.lon + (x * f.ux + y * f.vx) / mLon(f.lat), f.lat + (x * f.uy + y * f.vy) / M_LAT];
}
export function fromMap(f, lon, lat) {
  const ex = (lon - f.lon) * mLon(f.lat);
  const ey = (lat - f.lat) * M_LAT;
  return [ex * f.ux + ey * f.uy, ex * f.vx + ey * f.vy];
}
const polyRing = (f, poly) => [[...poly.map(([x, y]) => toMap(f, x, y)), toMap(f, ...poly[0])]];
const boxOf = (poly) => ({ x0: Math.min(...poly.map((p) => p[0])), x1: Math.max(...poly.map((p) => p[0])),
  y0: Math.min(...poly.map((p) => p[1])), y1: Math.max(...poly.map((p) => p[1])) });
// A frame centred on its site has its lot centred too.
export const frameOf = (d) => (d.frame.centre ? { ...d.frame, lon: d.frame.lon, lat: d.frame.lat - (d.massing.lot.y1 / 2) / M_LAT } : d.frame);
// A development's lot on the map: a closed ring of [lon, lat] (what it clears).
export function lotRing(d) {
  return polyRing(frameOf(d), lotPoly(d.massing.lot))[0];
}

// Construction you can see (development look stage 4): hoarding round the lot once work starts, a pit while the
// foundations are dug, then the structure rising as bare slabs and columns with the cladding CLAD_LAG floors
// behind, and a crane on tall projects.
const CLAD_LAG = 3; // floors of bare frame over the cladding
const STOREY = 3.2; // metres a floor while rising
const PIT_M = { low: 4, tall: 9 }; // how deep the foundations are dug, a building up to 30 m and taller
const STAGE_WORD = { announced: 'Announced', demolition: 'Clearing the site', excavation: 'Digging', rising: 'Rising' };

export function devGeoJSON(list) {
  const lots = [];
  const land = []; // finished ones' lots, over the driveways that were there
  const parts = [];
  const signs = [];
  const cranes = []; // the flat view's crane icons
  const meshes = []; // drawn by our own layer in 3D (devdetail.js): the construction in both looks, the parts in Detailed
  for (const d of list) {
    const f = frameOf(d);
    const { lot, parts: boxes, height } = d.massing;
    const { stage, rise, dig } = stageOf(d);
    const centre = toMap(f, (lot.x0 + lot.x1) / 2, lot.y1 / 2);
    const working = stage === 'demolition' || stage === 'excavation' || stage === 'rising';
    const edge = lot.poly ?? lotPoly({ ...lot, y0: lot.y0 + 1 }); // the lot's edge, a box's a metre back from the street
    const hole = stage === 'excavation' ? inset(edge, 2) : null;
    if (stage !== 'open' && stage !== 'complete') {
      lots.push({ type: 'Feature', properties: { dev: d.id, bare: working, stage }, geometry: { type: 'Polygon', coordinates: polyRing(f, edge) } });
      if (stage === 'excavation' && hole) lots.push({ type: 'Feature', properties: { dev: d.id, pit: true, stage }, geometry: { type: 'Polygon', coordinates: polyRing(f, hole) } });
      // The hoarding's sign: the project's name and how far along it is.
      const word = stage === 'announced' && d.approval ? 'In approval' : STAGE_WORD[stage];
      const label = working ? `${d.name}\n${word} · ${Math.round((100 * d.built) / d.buildDays)}%` : `${d.name}\n${word}`;
      signs.push({ type: 'Feature', properties: { dev: d.id, label }, geometry: { type: 'Point', coordinates: centre } });
    } else land.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: polyRing(f, edge) } });
    if (stage === 'announced') continue;
    const mesh = { dev: d.id, frame: f, place: (x, y) => toMap(f, x, y), parts: [], frames: [], crane: null,
      hoarding: working ? edge : null,
      ground: stage === 'demolition' || stage === 'excavation' ? { poly: edge, colour: COLOUR.ground } : null,
      pit: hole ? { poly: hole, depth: dig * (height > 30 ? PIT_M.tall : PIT_M.low) } : null };
    meshes.push(mesh);
    if (stage === 'demolition' || stage === 'excavation') continue;
    // Rising: the frame to the current floor, clad to a few floors under it.
    const now = stage === 'rising' ? Math.max(STOREY, Math.floor((rise * height) / STOREY) * STOREY) : Infinity;
    const clad = stage === 'rising' ? now - CLAD_LAG * STOREY : Infinity;
    const colour = stage === 'complete' ? COLOUR.gold : stage === 'open' && d.landmark ? COLOUR.landmark : null;
    for (const p of boxes) {
      if (p.base >= now) continue;
      const mat = MATERIAL[p.mat] ?? MATERIAL.precast;
      const park = p.mat === 'park';
      const c = park ? (stage === 'rising' ? COLOUR.ground : COLOUR.park) : colour ?? mat[p.shade % mat.length];
      const flat = stage === 'rising' && !park ? COLOUR.rising : c; // seen from above while rising: its slabs
      const top = park ? Math.min(p.top, now) : Math.min(p.top, clad);
      const feature = (base, t, frame) => parts.push({ type: 'Feature', properties: { dev: d.id, base, top: t, colour: c, flat, part: p.src ?? -1, frame },
        geometry: { type: 'Polygon', coordinates: polyRing(f, p.poly) } });
      if (top > p.base) {
        feature(p.base, top, false);
        mesh.parts.push({ poly: p.poly, base: p.base, top, fullTop: p.top, floors: p.floors, role: p.role, mat: p.mat, shade: p.shade, colour: c });
      }
      const fb = Math.max(p.base, top);
      const ft = Math.min(p.top, now);
      if (!park && ft > fb) {
        feature(fb, ft, true); // (the flat view's footprint; in 3D the frame is our own layer's)
        mesh.frames.push({ poly: p.poly, base: fb, top: ft });
      }
    }
    // A crane on tall projects, beside the tallest part, a little above the work.
    if (stage === 'rising' && height > 30) {
      // (beside the body: a plant room or crown on top is smaller than the floors under it)
      const tp = boxes.filter((p) => p.role !== 'plant' && p.role !== 'crown').reduce((a, b) => (b.top > a.top ? b : a), boxes[0]);
      const t = { ...boxOf(tp.poly), top: tp.top };
      const x = t.x1 + 2;
      const y = (t.y0 + t.y1) / 2;
      mesh.crane = { x, y, h: Math.min(now, t.top) + 12, colour: COLOUR.crane, phase: ((parseInt(String(d.id).replace(/\D/g, ''), 10) || 0) * 2.39996) % (2 * Math.PI) }; // (ids are D1, D2…)
      cranes.push({ type: 'Feature', properties: { dev: d.id }, geometry: { type: 'Point', coordinates: toMap(f, x + 1.5, y) } });
    }
  }
  const fc = (features) => ({ type: 'FeatureCollection', features });
  return { lots: fc(lots), land: fc(land), parts: fc(parts), signs: fc(signs), cranes: fc(cranes), meshes };
}

// The flat view's crane: a tower crane side on, in the crane's colour with a dark edge.
function craneIcon() {
  const r = 2;
  const W = 30;
  const H = 30;
  const c = document.createElement('canvas');
  c.width = W * r;
  c.height = H * r;
  const g = c.getContext('2d');
  g.scale(r, r);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const draw = (w, colour) => {
    g.strokeStyle = colour;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(19, 28); g.lineTo(19, 7); // mast
    g.moveTo(3, 8); g.lineTo(27, 8); // jib and counter-jib
    g.moveTo(19, 3); g.lineTo(19, 8); // peak
    g.moveTo(19, 3); g.lineTo(5, 8); g.moveTo(19, 3); g.lineTo(26, 8); // ties
    g.moveTo(8, 8); g.lineTo(8, 15); // hook line
    g.stroke();
  };
  draw(4.5, '#3a2a12');
  draw(2.2, COLOUR.crane);
  g.fillStyle = '#3a2a12';
  g.fillRect(23.5, 8.5, 4, 3.5); // counterweight
  g.fillRect(6.5, 14.5, 3, 2.5); // hook
  return { image: g.getImageData(0, 0, W * r, H * r), pixelRatio: r };
}

// ---------------------------------------------------------------- layers

export function addDevelopments(map) {
  const empty = { type: 'FeatureCollection', features: [] };
  for (const id of ['dev-lots', 'dev-land', 'dev-signs', 'dev-cranes']) map.addSource(id, { type: 'geojson', data: empty });
  map.addSource('dev-parts', { type: 'geojson', data: empty, promoteId: 'dev' }); // (by development, for pickDev)
  map.addImage('dev-crane', craneIcon().image, { pixelRatio: 2 });
  // A development whose panel is open: gold like a city building's.
  const picked = (normal) => ['case', ['boolean', ['feature-state', 'pick'], false], PICKED, normal];
  const before = firstSymbolLayer(map);
  const lotOnly = ['!', ['has', 'pit']];
  landLayer(map, { id: 'dev-land', type: 'fill', source: 'dev-land', paint: { 'fill-color': '#f7f2e8' } }); // (basemap.js residential)
  map.addLayer({ id: 'dev-ground', type: 'fill', source: 'dev-lots', filter: ['all', lotOnly, ['get', 'bare']],
    paint: { 'fill-color': COLOUR.ground } }, before);
  map.addLayer({ id: 'dev-pit', type: 'fill', source: 'dev-lots', filter: ['has', 'pit'],
    paint: { 'fill-color': COLOUR.pit, 'fill-outline-color': COLOUR.outline } }, before);
  // Announced: a dashed outline; once work starts, the hoarding.
  map.addLayer({ id: 'dev-outline', type: 'line', source: 'dev-lots', filter: ['all', lotOnly, ['!', ['get', 'bare']]],
    paint: { 'line-color': COLOUR.outline, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 16, 2], 'line-dasharray': [2, 1.5] } }, before);
  map.addLayer({ id: 'dev-hoarding', type: 'line', source: 'dev-lots', filter: ['all', lotOnly, ['get', 'bare']],
    paint: { 'line-color': COLOUR.hoarding, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.2, 16, 3] } }, before);
  map.addLayer({ id: 'dev-flat', type: 'fill', source: 'dev-parts',
    paint: { 'fill-color': picked(['get', 'flat']), 'fill-outline-color': '#cdbfa8' } }, before);
  map.addLayer({ id: 'dev-3d', type: 'fill-extrusion', source: 'dev-parts', filter: ['!', ['get', 'frame']], layout: { visibility: 'none' },
    paint: {
      'fill-extrusion-color': picked(['get', 'colour']),
      'fill-extrusion-height': ['get', 'top'], 'fill-extrusion-base': ['get', 'base'],
      'fill-extrusion-opacity': 0.95, 'fill-extrusion-vertical-gradient': true,
    } }, before);
  map.addLayer({ id: 'dev-sign', type: 'circle', source: 'dev-signs',
    paint: { 'circle-radius': 6, 'circle-color': COLOUR.crane, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'dev-label', type: 'symbol', source: 'dev-signs', minzoom: 13,
    layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-offset': [0, 1.2], 'text-anchor': 'top' },
    paint: { 'text-color': '#6b5530', 'text-halo-color': '#fffaf0', 'text-halo-width': 1.5 } });
  // Cranes in the flat view (in 3D they are drawn as cranes, devdetail.js).
  map.addLayer({ id: 'dev-crane', type: 'symbol', source: 'dev-cranes', minzoom: 13,
    layout: { 'icon-image': 'dev-crane', 'icon-anchor': 'bottom', 'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.8, 16, 1.2],
      'icon-allow-overlap': true, 'icon-ignore-placement': true } });
  map.addLayer(detailLayer(), before); // after the 3D buildings (sharing their depth), under the labels
  applyLook(map);
}

// The look (Settings → Display → Buildings): Simple draws the parts as MapLibre extrusions; Detailed, in 3D, draws
// them with our own layer (devdetail.js) and keeps the extrusions at no opacity, still there to be clicked. In 3D
// our own layer draws the construction (hoarding, pits, frames, cranes) in both.
const look = { three: false, detailed: false };
function applyLook(map) {
  if (!map.getLayer('dev-3d')) return;
  const on = look.three && look.detailed;
  map.setPaintProperty('dev-3d', 'fill-extrusion-opacity', on ? 0 : 0.95);
  setDetailOn(look.three, on);
}
export function setDevLook(map, detailed) {
  look.detailed = detailed;
  applyLook(map);
}
// The development whose panel is open, highlighted (null: none).
let pickedDev = null;
export function pickDev(map, id) {
  if (pickedDev !== null) map.setFeatureState({ source: 'dev-parts', id: pickedDev }, { pick: false });
  pickedDev = id;
  if (id !== null) map.setFeatureState({ source: 'dev-parts', id }, { pick: true });
  setDetailPicked(id, PICKED);
}

// Surface parking lots while you pick a site (game/parking.js geojson), or none.
export function showParking(map, data) {
  if (!map.getSource('parking-lots')) {
    if (!data) return;
    map.addSource('parking-lots', { type: 'geojson', data });
    const before = map.getLayer('dev-ground') ? 'dev-ground' : undefined;
    map.addLayer({ id: 'parking-fill', type: 'fill', source: 'parking-lots', minzoom: 12,
      paint: { 'fill-color': '#8a8f99', 'fill-opacity': 0.35 } }, before);
    map.addLayer({ id: 'parking-line', type: 'line', source: 'parking-lots', minzoom: 12,
      paint: { 'line-color': '#5d636e', 'line-width': 1, 'line-dasharray': [2, 1.5] } }, before);
    map.addLayer({ id: 'parking-label', type: 'symbol', source: 'parking-lots', minzoom: 14.5,
      layout: { 'text-field': 'P', 'text-font': ['Noto Sans Regular'], 'text-size': 12 },
      paint: { 'text-color': '#4b505a', 'text-halo-color': '#fbf7f0', 'text-halo-width': 1.2 } });
  }
  for (const id of ['parking-fill', 'parking-line', 'parking-label']) map.setLayoutProperty(id, 'visibility', data ? 'visible' : 'none');
}

export const DEV_LAYERS = ['dev-sign', 'dev-3d', 'dev-flat', 'dev-ground', 'dev-pit', 'dev-outline', 'dev-hoarding'];

// The handles of your own design (development look stage 2b), dragged on the map: the lot's left, right and back
// edges, and the picked part's middle (move) and back corner (size). d: the preview development; custom: its
// design; sel: the picked part (or null). null d: none.
export function setDesignHandles(map, d, custom, sel) {
  if (!map.getSource('dz-handles')) {
    map.addSource('dz-handles', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'dz-handle', type: 'circle', source: 'dz-handles',
      paint: { 'circle-radius': ['match', ['get', 'k'], 'move', 8, 'site', 10, 'mid', 4, 7],
        'circle-color': ['match', ['get', 'k'], ['move', 'size', 'corner'], '#2b2620', ['site', 'turn'], '#e3a92b', '#fff'],
        'circle-stroke-color': ['match', ['get', 'k'], ['move', 'size', 'corner'], '#fff', ['site', 'turn'], '#2b2620', COLOUR.outline], 'circle-stroke-width': ['match', ['get', 'k'], 'mid', 1.5, 2.5] } });
  }
  const features = [];
  if (d) {
    map.moveLayer('dz-handle'); // over everything
    const f = frameOf(d);
    const L = custom.lot;
    const pt = (h, x, y, k = h) => features.push({ type: 'Feature', properties: { h, k }, geometry: { type: 'Point', coordinates: toMap(f, x, y) } });
    // A polygon's corners, and between them the middles that become new ones: dragged as h + its number.
    const corners = (poly, h, m, k) => poly.forEach(([x, y], i) => {
      const [bx, by] = poly[(i + 1) % poly.length];
      if (Math.hypot(bx - x, by - y) > 12) pt(`${m}${i}`, (x + bx) / 2, (y + by) / 2, 'mid');
      pt(`${h}${i}`, x, y, k);
    });
    const q = sel != null ? custom.parts[sel] : null;
    if (!q && L.poly) corners(L.poly, 'lc', 'lm', 'lot');
    else if (!q) {
      pt('lot-x0', L.x0, L.y1 / 2, 'lot');
      pt('lot-x1', L.x1, L.y1 / 2, 'lot');
      pt('lot-y1', (L.x0 + L.x1) / 2, L.y1, 'lot');
    }
    pt('site', (L.x0 + L.x1) / 2, 0); // (gold, at the front: drags the whole site)
    if (q) {
      const [cx, cy] = [q.x, q.y + q.d / 2];
      const at = (x, y) => turned([[cx + x, cy + y]], q.turn, [cx, cy])[0];
      pt('move', cx, cy);
      pt('turn', ...at(0, q.d / 2 + 12));
      if (q.shape === 'poly') corners(outline(q), 'c', 'm', 'corner');
      else pt('size', ...at(q.w / 2, q.d / 2));
    }
  }
  map.getSource('dz-handles').setData({ type: 'FeatureCollection', features });
}

// The lot of a site being picked or designed: its outline, the side on its street in gold (ring: lotRing's), or null.
export function setGhostLot(map, ring) {
  if (!map.getSource('dz-ghost')) {
    if (!ring) return;
    map.addSource('dz-ghost', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const before = map.getLayer('dev-ground') ? 'dev-ground' : undefined;
    map.addLayer({ id: 'dz-ghost-fill', type: 'fill', source: 'dz-ghost', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': COLOUR.gold, 'fill-opacity': 0.25 } }, before);
    map.addLayer({ id: 'dz-ghost-line', type: 'line', source: 'dz-ghost', layout: { 'line-cap': 'round' },
      paint: { 'line-color': ['case', ['has', 'front'], '#e3a92b', COLOUR.outline], 'line-width': ['case', ['has', 'front'], 6, 2] } }, before);
  }
  map.getSource('dz-ghost').setData({ type: 'FeatureCollection', features: ring ? [
    { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } },
    { type: 'Feature', properties: { front: 1 }, geometry: { type: 'LineString', coordinates: ring.slice(0, 2) } }] : [] });
}

// A building being drawn: its corners so far and the line to the cursor ([lon, lat] each), or null.
export function setDrawing(map, pts) {
  if (!map.getSource('dz-draw')) {
    if (!pts) return;
    map.addSource('dz-draw', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'dz-draw-fill', type: 'fill', source: 'dz-draw', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': COLOUR.gold, 'fill-opacity': 0.35 } });
    map.addLayer({ id: 'dz-draw-line', type: 'line', source: 'dz-draw', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#e3a92b', 'line-width': 3 } });
    map.addLayer({ id: 'dz-draw-dot', type: 'circle', source: 'dz-draw', filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': ['case', ['has', 'first'], 8, 5], 'circle-color': '#fff', 'circle-stroke-color': '#e3a92b', 'circle-stroke-width': 3 } });
  }
  const f = (type, coordinates, properties = {}) => ({ type: 'Feature', properties, geometry: { type, coordinates } });
  map.getSource('dz-draw').setData({ type: 'FeatureCollection', features: !pts?.length ? [] : [
    ...(pts.length > 2 ? [f('Polygon', [[...pts, pts[0]]])] : []), ...(pts.length > 1 ? [f('LineString', pts)] : []),
    ...pts.map((p, i) => f('Point', p, i ? {} : { first: 1 }))] });
}

// The 3D view shows the massing extruded, the flat view its footprints. MapLibre draws flat fills over 3D
// buildings, so in 3D the bare ground, pits, hoarding and cranes are our own layer's (devdetail.js), hidden
// properly behind what stands in front.
export function setDevView(map, three) {
  look.three = three;
  applyLook(map);
  map.setLayoutProperty('dev-3d', 'visibility', three ? 'visible' : 'none');
  for (const id of ['dev-flat', 'dev-ground', 'dev-pit', 'dev-hoarding', 'dev-crane']) map.setLayoutProperty(id, 'visibility', three ? 'none' : 'visible');
}

// The growth overlay (stage 9): every development gold (parks green) over the basemap's buildings greyed.
const GROWTH = { gold: '#e3a92b', grey: '#dcd9d3', paint: null };
export function setDevGrowth(map, on) {
  if ((!on && !GROWTH.paint) || !map.getLayer('dev-3d')) return; // never on, or the layers aren't there yet
  GROWTH.paint ??= { dev3d: map.getPaintProperty('dev-3d', 'fill-extrusion-color'), devFlat: map.getPaintProperty('dev-flat', 'fill-color'),
    b3d: map.getPaintProperty('buildings-3d', 'fill-extrusion-color'), bFlat: map.getLayer('building') ? map.getPaintProperty('building', 'fill-color') : null };
  const P = GROWTH.paint;
  const gold = ['match', ['get', 'colour'], COLOUR.park, COLOUR.park, GROWTH.gold];
  map.setPaintProperty('dev-3d', 'fill-extrusion-color', on ? gold : P.dev3d);
  map.setPaintProperty('dev-flat', 'fill-color', on ? gold : P.devFlat);
  setDetailGrowth(on ? GROWTH.gold : null);
  map.setPaintProperty('buildings-3d', 'fill-extrusion-color', on ? GROWTH.grey : P.b3d);
  if (P.bFlat !== null) map.setPaintProperty('building', 'fill-color', on ? GROWTH.grey : P.bFlat);
}

// The before/after view (stage 9): developments left out of the drawing (their lots' old buildings come back).
const hidden = { ids: new Set() };
export function setHiddenDevs(ids) { hidden.ids = new Set(ids); }

// A building shown before it exists (a developer's offer, main.js), drawn with the developments until taken away.
let offer = null;
let lastAll = [];
export function setOfferPreview(map, d) {
  offer = d;
  drawDevelopments(map, lastAll);
}

// Draw the developments, and hide the basemap's buildings on lots being cleared or built on.
export function drawDevelopments(map, all) {
  lastAll = all;
  const list = [...(hidden.ids.size ? all.filter((d) => !hidden.ids.has(d.id)) : all), ...(offer ? [offer] : [])];
  const g = devGeoJSON(list);
  map.getSource('dev-lots')?.setData(g.lots);
  map.getSource('dev-land')?.setData(g.land);
  map.getSource('dev-parts')?.setData(g.parts);
  map.getSource('dev-signs')?.setData(g.signs);
  map.getSource('dev-cranes')?.setData(g.cranes);
  setDetailMeshes(g.meshes);
  cleared.list = list.filter((d) => stageOf(d).stage !== 'announced');
  hideCleared(map);
}

// The city's buildings on cleared lots, by id, found in the building tiles by lotworker.js, once a lot, and kept for
// each lot (a design preview moving away gives its buildings back).
// Buildings you demolished (game/demolish.js), hidden with them.
let demolished = [];
export function setDemolished(map, ids) { demolished = ids; applyCleared(map); }
export const hiddenBuildings = () => new Set(cleared.ids);
const cleared = { ids: [], list: [], byLot: new Map(), applied: '', base: null, worker: null }; // byLot: key -> [ids], null while looked up
const lotKey = (d) => { const f = frameOf(d); const l = d.massing.lot; return `${d.id}|${f.lon}|${f.lat}|${l.x0}|${l.x1}|${l.y1}${l.poly ? `|${l.poly}` : ''}`; };
function hideCleared(map) {
  const keys = new Set();
  const ask = [];
  for (const d of cleared.list) {
    const key = lotKey(d);
    keys.add(key);
    if (cleared.byLot.has(key)) continue;
    cleared.byLot.set(key, null);
    const f = frameOf(d);
    const { x0, y0, x1, y1, poly } = d.massing.lot;
    ask.push({ key, lon: f.lon, lat: f.lat, kx: mLon(f.lat), ky: M_LAT, ux: f.ux, uy: f.uy, vx: f.vx, vy: f.vy, x0, y0, x1, y1, poly });
  }
  for (const k of cleared.byLot.keys()) if (!keys.has(k)) cleared.byLot.delete(k);
  if (ask.length) {
    if (!cleared.worker) {
      cleared.worker = new Worker(new URL('./lotworker.js', import.meta.url), { type: 'module' });
      cleared.worker.onmessage = ({ data }) => {
        for (const [k, ids] of data.found) if (cleared.byLot.has(k)) cleared.byLot.set(k, ids);
        applyCleared(map);
      };
    }
    cleared.worker.postMessage({ url: new URL('data/toronto/buildings/', location.href).href, lots: ask });
  }
  applyCleared(map);
}

// Changing a filter makes the map read all its building tiles again, so it waits until every lot is looked up.
function applyCleared(map) {
  const lots = [...cleared.byLot.values()];
  if (lots.includes(null)) return;
  const hidden = [...new Set([...lots.flat(), ...demolished])].sort((a, b) => a - b);
  const sig = hidden.join(',');
  if (sig === cleared.applied) return;
  cleared.applied = sig;
  cleared.ids = hidden;
  cleared.base ??= { '3d': map.getFilter('buildings-3d') ?? null, flat: map.getFilter('building') ?? null };
  const not = ['!', ['in', ['id'], ['literal', hidden]]];
  const join = (f) => (f ? ['all', f, not] : not);
  map.setFilter('buildings-3d', hidden.length ? join(cleared.base['3d']) : cleared.base['3d']);
  if (map.getLayer('building')) map.setFilter('building', hidden.length ? join(cleared.base.flat) : cleared.base.flat);
}
