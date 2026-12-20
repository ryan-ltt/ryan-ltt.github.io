// Developments on the map (SPEC §6.6, M6 stage 3): each project's lot, fitted to its street, and its massing
// going through the construction stages: announced (outline and sign), demolition (hoarding goes up, the old
// buildings go and the lot turns to bare ground), excavation (a pit), rising (floor by floor, bare frame over the
// cladding, a crane on tall ones), complete (gold for a couple of days), then its normal colour while people move in.

import { firstSymbolLayer, PICKED } from './basemap.js';
import { stageOf } from '../game/developments.js';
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
        const seg = [pts[j - 1][0] / 1e5, pts[j - 1][1] / 1e5, pts[j][0] / 1e5, pts[j][1] / 1e5, cls];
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
const segsAt = (grid, key) => { const a = grid.get(key); const b = ownGrid.get(key); return b ? [...(a ?? []), ...b] : a; };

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
// water.json's lines (delta-encoded, 1e-5 degrees).
export function setWater(data) {
  barrierGrids.water = gridOf(data.lines.map((flat) => {
    const pts = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i < flat.length; i += 2) { x += flat[i]; y += flat[i + 1]; pts.push([x / 1e5, y / 1e5]); }
    return pts;
  }));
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
// street and y toward the site. {lon, lat, ux, uy, vx, vy, cls, highwayM, railM, room, blocked}; with no street
// near, a north-facing frame centred on the site. A lot never faces a motorway; highwayM is how far the site is from
// one (Infinity past the search), so infill keeps off them, and railM from track. room: how far the block runs from
// the lot's origin to the next streets and barriers, to each side and behind ({left, right, back} metres, at most
// ROOM_M), so a lot keeps off them. blocked: a barrier at the lot's own frontage.
const ROOM_M = 250;
const HALF = { motorway: 15, trunk: 12, primary: 10, secondary: 9, tertiary: 7 }; // half a street's width, metres
// A site too cramped for its lot: a barrier at its frontage, or a design that outgrew the room it was given (need:
// the lot it must hold, {w, d} metres; developments.js plan). Tried again SHIFT_M away to each side of the nearest
// barrier, or along the street both ways and behind the block, then twice as far, keeping the roomiest.
const SHIFT_M = 45;
export async function fitStreet(lon, lat, need = null) {
  const want = need ?? { w: 30, d: 20 };
  const cramped = (x) => x.blocked || (x.room && (x.room.back < want.d || x.room.left + x.room.right < want.w));
  const f = await fitAt(lon, lat);
  if (!cramped(f) || (!need && !f.blocked)) return f;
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
      const g = await fitAt(lon + (dx * far) / kx, lat + (dy * far) / M_LAT);
      if ((cramped(best) && !cramped(g)) || (cramped(best) === cramped(g) && area(g) > area(best))) best = g;
    }
    if (!cramped(best)) break;
  }
  return best;
}
async function fitAt(lon, lat) {
  const grid = await loadStreets();
  const kx = mLon(lat);
  const cx = Math.floor(lon / CELL);
  const cy = Math.floor(lat / CELL);
  let best = null;
  let highwayM = Infinity;
  const near = []; // the street segments around, metres from the site: [ax, ay, bx, by, half width]
  const motorways = []; // of them, motorways
  const bars = barriersAround(lon, lat);
  const railM = nearestOf(bars.filter((s) => s[5] === 'rail'))?.d ?? Infinity;
  for (let i = -2; i <= 2; i++) {
    for (let j = -2; j <= 2; j++) {
      for (const [x0, y0, x1, y1, cls] of segsAt(grid, `${cx + i},${cy + j}`) ?? []) {
        const ax = (x0 - lon) * kx;
        const ay = (y0 - lat) * M_LAT;
        const dx = (x1 - x0) * kx;
        const dy = (y1 - y0) * M_LAT;
        near.push([ax, ay, ax + dx, ay + dy, HALF[cls] ?? 5]);
        const len2 = dx * dx + dy * dy;
        if (len2 < 1) continue;
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
        const px = ax + t * dx;
        const py = ay + t * dy;
        const d = Math.hypot(px, py);
        if (cls === 'motorway') { highwayM = Math.min(highwayM, d); motorways.push([ax, ay, ax + dx, ay + dy]); continue; }
        if (d <= SEARCH_M && (!best || d < best.d) && !bars.some((s) => crosses(px, py, s))) best = { d, px, py, dx, dy, cls };
      }
    }
  }
  if (!best) {
    // An open site (no street near; player's report 2026-12-19, a lot on Brown's Line): its lot is centred on it, so
    // the site moves straight away from any barrier or motorway nearer than OPEN_CLEAR (an interchange's land), a few
    // times for some on two sides.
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
    return { lon: lon + sx / kx, lat: lat + sy / M_LAT, ux: 1, uy: 0, vx: 0, vy: 1, cls: null, centre: true, highwayM, railM: at };
  }
  const len = Math.hypot(best.dx, best.dy);
  let ux = best.dx / len;
  let uy = best.dy / len;
  // y points from the street to the site (to the left of the street when the site is on it).
  let vx = -uy;
  let vy = ux;
  if (best.d > 1 && -best.px * vx - best.py * vy < 0) { vx = -vx; vy = -vy; ux = -ux; uy = -uy; }
  // The street's edge: a few metres off its centre line.
  const half = HALF[best.cls] ?? 5;
  // Track along the street on the site's side of its centre line (a line of yours drawn down the road's edge;
  // player's report 2026-12-19): the lot's front moves back from the street edge to its clearance behind it. Track
  // down the far half of the street leaves the lot facing the street, as along any line in a median.
  let set = 0;
  for (const [ax, ay, bx, by, clear, kind] of bars) {
    if (kind !== 'rail') continue;
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 4));
    for (let k = 0; k <= n; k++) {
      const qx = ax + ((bx - ax) * k) / n - best.px;
      const qy = ay + ((by - ay) * k) / n - best.py;
      const x = qx * ux + qy * uy;
      const y = qx * vx + qy * vy - half; // from the street's edge, toward the site
      if (Math.abs(x) <= 30 && y > -half && y < clear) set = Math.max(set, y + clear);
    }
  }
  const ox = best.px + vx * (half + set);
  const oy = best.py + vy * (half + set);
  // The block (player's report 2026-12-19: lots across streets): every street and barrier around, as points every
  // 4 m in the lot's frame, nearest first; each the block would reach cuts its back or the side it is on, whichever
  // keeps more, to the line's clearance (half a street's width; a barrier's CLEAR). A line on the street's side of
  // the frontage cuts only a side, and only where it crosses the frontage (a cross street, not the street itself or
  // a line down its median).
  const room = { left: ROOM_M, right: ROOM_M, back: ROOM_M };
  const pts = [];
  const lines = [...near.map((s) => [...s, 'street']), ...bars];
  for (const [ax, ay, bx, by, clear, kind] of lines) {
    const [x0, y0, x1, y1] = [(ax - ox) * ux + (ay - oy) * uy, (ax - ox) * vx + (ay - oy) * vy, (bx - ox) * ux + (by - oy) * uy, (bx - ox) * vx + (by - oy) * vy];
    if (Math.max(y0, y1) <= -clear || Math.min(y0, y1) >= ROOM_M + clear || Math.max(x0, x1) <= -ROOM_M - clear || Math.min(x0, x1) >= ROOM_M + clear) continue;
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4));
    const across = Math.max(y0, y1) > 0;
    for (let k = 0; k <= n; k++) pts.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n, clear, across, kind]);
  }
  pts.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
  for (const [x, y, clear, across] of pts) {
    if (y <= -clear || y >= room.back + clear || x <= -room.left - clear || x >= room.right + clear) continue;
    const side = Math.max(0, Math.abs(x) - clear);
    if (y <= 0) {
      if (!across) continue;
      if (x >= 0) room.right = Math.min(room.right, side);
      else room.left = Math.min(room.left, side);
      continue;
    }
    const back = Math.max(0, y - clear);
    const byBack = (room.left + room.right) * back;
    const bySide = (x >= 0 ? room.left + side : side + room.right) * room.back;
    if (byBack >= bySide) room.back = back;
    else if (x >= 0) room.right = side;
    else room.left = side;
  }
  for (const k in room) room[k] = Math.max(0, Math.round(room[k]));
  // A barrier at the lot's own frontage (a lot always reaches the origin, and is at least 20 × 15 m): no cut helps.
  const blocked = pts.some(([x, y, clear, across, kind]) => kind !== 'street' && Math.abs(x) < clear && (y > 0 || (across && y > -clear)) && y < 15 + clear);
  return { lon: lon + ox / kx, lat: lat + oy / M_LAT, ux, uy, vx, vy, cls: best.cls, highwayM, railM, room, blocked };
}

// ---------------------------------------------------------------- geometry

// A point in a lot's frame (metres) on the map, and back.
function toMap(f, x, y) {
  return [f.lon + (x * f.ux + y * f.vx) / mLon(f.lat), f.lat + (x * f.uy + y * f.vy) / M_LAT];
}
export function fromMap(f, lon, lat) {
  const ex = (lon - f.lon) * mLon(f.lat);
  const ey = (lat - f.lat) * M_LAT;
  return [ex * f.ux + ey * f.uy, ex * f.vx + ey * f.vy];
}
const ring = (f, x0, y0, x1, y1) => [[toMap(f, x0, y0), toMap(f, x1, y0), toMap(f, x1, y1), toMap(f, x0, y1), toMap(f, x0, y0)]];
const polyRing = (f, poly) => [[...poly.map(([x, y]) => toMap(f, x, y)), toMap(f, ...poly[0])]];
const boxOf = (poly) => ({ x0: Math.min(...poly.map((p) => p[0])), x1: Math.max(...poly.map((p) => p[0])),
  y0: Math.min(...poly.map((p) => p[1])), y1: Math.max(...poly.map((p) => p[1])) });
// A frame centred on its site has its lot centred too.
export const frameOf = (d) => (d.frame.centre ? { ...d.frame, lon: d.frame.lon, lat: d.frame.lat - (d.massing.lot.y1 / 2) / M_LAT } : d.frame);
// A development's lot on the map: a closed ring of [lon, lat] (what it clears).
export function lotRing(d) {
  const L = d.massing.lot;
  return ring(frameOf(d), L.x0, L.y0 ?? 0, L.x1, L.y1)[0];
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
    if (stage !== 'open' && stage !== 'complete') {
      const L = { x0: lot.x0, y0: lot.y0 + 1, x1: lot.x1, y1: lot.y1 };
      lots.push({ type: 'Feature', properties: { dev: d.id, bare: working, stage }, geometry: { type: 'Polygon', coordinates: ring(f, L.x0, L.y0, L.x1, L.y1) } });
      if (stage === 'excavation') lots.push({ type: 'Feature', properties: { dev: d.id, pit: true, stage }, geometry: { type: 'Polygon', coordinates: ring(f, L.x0 + 2, L.y0 + 2, L.x1 - 2, L.y1 - 2) } });
      // The hoarding's sign: the project's name and how far along it is.
      const word = stage === 'announced' && d.approval ? 'In approval' : STAGE_WORD[stage];
      const label = working ? `${d.name}\n${word} · ${Math.round((100 * d.built) / d.buildDays)}%` : `${d.name}\n${word}`;
      signs.push({ type: 'Feature', properties: { dev: d.id, label }, geometry: { type: 'Point', coordinates: centre } });
    }
    if (stage === 'announced') continue;
    const mesh = { dev: d.id, frame: f, place: (x, y) => toMap(f, x, y), parts: [], frames: [], crane: null,
      hoarding: working ? { x0: lot.x0, y0: lot.y0 + 1, x1: lot.x1, y1: lot.y1 } : null,
      ground: stage === 'demolition' || stage === 'excavation' ? { x0: lot.x0, y0: lot.y0 + 1, x1: lot.x1, y1: lot.y1, colour: COLOUR.ground } : null,
      pit: stage === 'excavation' ? { x0: lot.x0 + 2, y0: lot.y0 + 3, x1: lot.x1 - 2, y1: lot.y1 - 2, depth: dig * (height > 30 ? PIT_M.tall : PIT_M.low) } : null };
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
  return { lots: fc(lots), parts: fc(parts), signs: fc(signs), cranes: fc(cranes), meshes };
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
  for (const id of ['dev-lots', 'dev-signs', 'dev-cranes']) map.addSource(id, { type: 'geojson', data: empty });
  map.addSource('dev-parts', { type: 'geojson', data: empty, promoteId: 'dev' }); // (by development, for pickDev)
  map.addImage('dev-crane', craneIcon().image, { pixelRatio: 2 });
  // A development whose panel is open: gold like a city building's.
  const picked = (normal) => ['case', ['boolean', ['feature-state', 'pick'], false], PICKED, normal];
  const before = firstSymbolLayer(map);
  const lotOnly = ['!', ['has', 'pit']];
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
      paint: { 'circle-radius': ['match', ['get', 'h'], 'move', 8, 'site', 10, 7],
        'circle-color': ['match', ['get', 'h'], 'move', '#2b2620', 'size', '#2b2620', 'site', '#e3a92b', '#fff'],
        'circle-stroke-color': ['match', ['get', 'h'], 'move', '#fff', 'size', '#fff', 'site', '#2b2620', COLOUR.outline], 'circle-stroke-width': 2.5 } });
  }
  const features = [];
  if (d) {
    map.moveLayer('dz-handle'); // over everything
    const f = frameOf(d);
    const L = custom.lot;
    const pt = (h, x, y) => features.push({ type: 'Feature', properties: { h }, geometry: { type: 'Point', coordinates: toMap(f, x, y) } });
    pt('lot-x0', L.x0, L.y1 / 2);
    pt('lot-x1', L.x1, L.y1 / 2);
    pt('lot-y1', (L.x0 + L.x1) / 2, L.y1);
    pt('site', (L.x0 + L.x1) / 2, 0); // (gold, at the front: drags the whole site)
    const q = sel != null ? custom.parts[sel] : null;
    if (q) {
      pt('move', q.x, q.y + q.d / 2);
      pt('size', q.x + q.w / 2, q.y + q.d);
    }
  }
  map.getSource('dz-handles').setData({ type: 'FeatureCollection', features });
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
  map.getSource('dev-parts')?.setData(g.parts);
  map.getSource('dev-signs')?.setData(g.signs);
  map.getSource('dev-cranes')?.setData(g.cranes);
  setDetailMeshes(g.meshes);
  cleared.list = list.filter((d) => stageOf(d).stage !== 'announced');
  hideCleared(map);
}

// The city's buildings on cleared lots, by id, gathered from what the map draws whenever a cleared lot is in view,
// and kept for each lot (a design preview moving away gives its buildings back). A building goes when most of its
// corners are on the lot.
const cleared = { list: [], byLot: new Map(), applied: '', base: null, timer: 0, hooked: false };
const lotKey = (d) => { const f = frameOf(d); const l = d.massing.lot; return `${d.id}|${f.lon}|${f.lat}|${l.x0}|${l.x1}|${l.y1}`; };
function hideCleared(map) {
  if (!cleared.hooked) {
    cleared.hooked = true;
    const later = () => {
      if (!cleared.list.length) return;
      clearTimeout(cleared.timer);
      cleared.timer = setTimeout(() => hideCleared(map), 300);
    };
    map.on('moveend', later);
    map.on('sourcedata', (e) => { if (e.sourceId === 'city' && e.isSourceLoaded) later(); });
  }
  const layer = map.getLayoutProperty('buildings-3d', 'visibility') === 'visible' ? 'buildings-3d' : 'building';
  const canLook = map.getLayer(layer) && map.getZoom() >= 13;
  const canvas = map.getCanvas();
  const keys = new Set();
  for (const d of cleared.list) {
    const key = lotKey(d);
    keys.add(key);
    if (!cleared.byLot.has(key)) cleared.byLot.set(key, new Set());
    if (!canLook) continue;
    const ids = cleared.byLot.get(key);
    const f = frameOf(d);
    const kx = mLon(f.lat);
    const { lot } = d.massing;
    const corners = [[lot.x0, lot.y0], [lot.x1, lot.y0], [lot.x1, lot.y1], [lot.x0, lot.y1]].map(([x, y]) => map.project(toMap(f, x, y)));
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    const box = [[Math.max(0, Math.min(...xs)), Math.max(0, Math.min(...ys))], [Math.min(canvas.clientWidth, Math.max(...xs)), Math.min(canvas.clientHeight, Math.max(...ys))]];
    if (box[0][0] >= box[1][0] || box[0][1] >= box[1][1]) continue; // off screen
    const onLot = ([lon, lat]) => {
      const ex = (lon - f.lon) * kx;
      const ey = (lat - f.lat) * M_LAT;
      const x = ex * f.ux + ey * f.uy;
      const y = ex * f.vx + ey * f.vy;
      return x >= lot.x0 && x <= lot.x1 && y >= lot.y0 && y <= lot.y1;
    };
    for (const ft of map.queryRenderedFeatures(box, { layers: [layer] })) {
      if (ft.id == null || ids.has(ft.id)) continue;
      const rings = ft.geometry.type === 'Polygon' ? [ft.geometry.coordinates[0]] : ft.geometry.coordinates.map((poly) => poly[0]);
      let on = 0;
      let all = 0;
      for (const r of rings) for (const pt of r) { all++; if (onLot(pt)) on++; }
      if (all && on / all > 0.5) ids.add(ft.id);
    }
  }
  for (const k of cleared.byLot.keys()) if (!keys.has(k)) cleared.byLot.delete(k);
  const hidden = [...new Set([...cleared.byLot.values()].flatMap((x) => [...x]))].sort((a, b) => a - b);
  const sig = hidden.join(',');
  if (sig === cleared.applied) return;
  cleared.applied = sig;
  cleared.base ??= { '3d': map.getFilter('buildings-3d') ?? null, flat: map.getFilter('building') ?? null };
  const not = ['!', ['in', ['id'], ['literal', hidden]]];
  const join = (f) => (f ? ['all', f, not] : not);
  map.setFilter('buildings-3d', hidden.length ? join(cleared.base['3d']) : cleared.base['3d']);
  if (map.getLayer('building')) map.setFilter('building', hidden.length ? join(cleared.base.flat) : cleared.base.flat);
}
