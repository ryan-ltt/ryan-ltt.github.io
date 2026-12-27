// Development designs (SPEC §6.6, M6 stage 3; development look stage 2a): what a project looks like, from its
// use, its setting and the choices made for it (form, number of towers, budget). The massing is generated from
// these and a seed; saves keep the choices, not the geometry.
//
// Coordinates are metres in the lot's own frame: x along the street (lot centred on 0), y away from it (the
// street's edge at 0). js/map/developments.js turns them into map polygons.
//
// A building is a list of parts, each a footprint polygon raised from a base to a top: {poly, base, top, floors
// (storeys of floor area it holds; 0 for a rooftop plant room or a park), role, mat (its material: brick, precast,
// glass, metal; retail for a shop front, roof for plant rooms, park), shade (one of the material's tones)}. The
// site's room (how far the block runs to each side and behind, from fitStreet) keeps the lot off the streets
// around it.

import { areaOf, boundsOf, ccw, innermost, inset, inside, lotArea, lotPoly, ringOf, turned } from './shapes.js';

export const FORMS = {
  lowrise: { label: 'Townhouses', storeys: [3, 4], cost: 3000, homeM2: 140, setback: 6 },
  midrise: { label: 'Mid-rise street wall', storeys: [6, 11], cost: 4000, homeM2: 90, setback: 3 },
  towers: { label: 'Podium and towers', storeys: [15, 70], podium: [3, 6], cost: 5000, homeM2: 80, setback: 3 },
  slab: { label: 'Office slabs', storeys: [8, 20], cost: 4000, setback: 10 },
  retail: { label: 'Shopping centre', storeys: [1, 2], cost: 3000, setback: 20 },
  campus: { label: 'Campus buildings', storeys: [3, 6], cost: 5000, setback: 10 },
  parkschool: { label: 'Park and school', storeys: [2, 3], cost: 4000, setback: 8 },
  // Park-and-ride (M7 stage 6): cost here is per space.
  parklot: { label: 'Surface lot', storeys: [1, 1], cost: 10e3, setback: 3 },
  garage: { label: 'Parking garage', storeys: [2, 7], cost: 45e3, setback: 5 },
  // Organic infill (stage 9): small buildings that come without a contract.
  apartment: { label: 'Low-rise apartment', storeys: [4, 6], cost: 3500, homeM2: 85, setback: 4 },
  mainstreet: { label: 'Main-street building', storeys: [3, 4], cost: 3500, homeM2: 80, setback: 0 },
};
// A school: floor area per pupil's seat (m²) and pupils per member of staff; its park, metres.
export const SCHOOL = { seatM2: 10, perStaff: 12, park: [130, 110] };
// Floor area per job, m².
export const JOB_M2 = { offices: 20, shops: 40, campus: 30 };
// Tower floor plates, m² (Toronto's guideline for residential point towers is 750).
const PLATE = { homes: [25, 30], offices: [30, 50] };
const STOREY = { homes: 3.2, jobs: 4, ground: 4.5 };
const MAX_TOWERS = 4;
// Park-and-ride: ground a space takes with its aisles, m² (a garage's ramps too), and the widest and deepest one gets.
export const PARK_RIDE = { lotM2: 25, garageM2: 32, deckM: 3.2, lot: [170, 110], garage: [110, 65] };

// The forms each use can take, the ones suiting the setting first (station: a rapid-transit station within
// 500 m; arterial: on a main street; local: elsewhere). The first is what a developer would build.
const CHOICES = {
  homes: { station: ['towers', 'midrise', 'lowrise'], arterial: ['midrise', 'towers', 'lowrise'], local: ['lowrise', 'midrise', 'towers'] },
  mixed: { station: ['towers', 'midrise'], arterial: ['midrise', 'towers'], local: ['midrise', 'towers'] },
  offices: { station: ['towers', 'slab'], arterial: ['slab', 'towers'], local: ['slab', 'towers'] },
  shops: { station: ['midrise', 'retail'], arterial: ['midrise', 'retail'], local: ['retail', 'midrise'] },
  campus: { station: ['campus', 'slab', 'towers'], arterial: ['campus', 'slab', 'towers'], local: ['campus', 'slab'] },
  school: { station: ['parkschool'], arterial: ['parkschool'], local: ['parkschool'] },
  parking: { station: ['parklot', 'garage'], arterial: ['parklot', 'garage'], local: ['parklot', 'garage'] },
};
export const formsFor = (use, setting) => CHOICES[use][setting] ?? CHOICES[use].local;

// What a developer builds: the first form suiting the setting that holds it all on a lot fitting a city block
// (LOT_FITS, metres), else the one with the smallest lot.
const LOT_FITS = [250, 120];
export function pickForm(use, setting, size) {
  let best = null;
  const room = size.room;
  const fits = room ? [Math.min(LOT_FITS[0], room.left + room.right), Math.min(LOT_FITS[1], room.back)] : LOT_FITS;
  for (const form of formsFor(use, setting)) {
    const { lot, floorM2 } = design({ use, form, ...size, setting, seed: 'fit' });
    const w = lot.x1 - lot.x0;
    if (w <= fits[0] && lot.y1 <= fits[1] && floorM2 >= 0.95 * floorArea({ use, form, ...size })) return form;
    if (!best || w * lot.y1 < best[1]) best = [form, w * lot.y1];
  }
  return best[0];
}

// A small seeded generator, so a development always gets the same shape.
function rng(seed) {
  let s = 0;
  for (const ch of String(seed)) s = (Math.imul(s ^ ch.charCodeAt(0), 2654435761) + 1) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, [a, b]) => a + Math.floor(r() * (b - a + 1));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// Floor area a design needs for some homes and jobs, or that a budget buys.
export function floorArea({ use, form, homes = 0, jobs = 0, budget = 0, seats = 0 }) {
  const f = FORMS[form];
  if (budget > 0) return budget / f.cost;
  if (use === 'school') return seats * SCHOOL.seatM2;
  return homes * (f.homeM2 ?? 90) + jobs * (JOB_M2[use === 'mixed' ? 'shops' : use] ?? 30);
}

// ---------------------------------------------------------------- shapes (polygons, counter-clockwise)

const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
// A rectangle with corners cut by c: cut[k] for the corners (x0,y0), (x1,y0), (x1,y1), (x0,y1).
function chamfer(x0, y0, x1, y1, c, cut = [1, 1, 1, 1]) {
  const out = [];
  if (cut[0]) out.push([x0, y0 + c], [x0 + c, y0]); else out.push([x0, y0]);
  if (cut[1]) out.push([x1 - c, y0], [x1, y0 + c]); else out.push([x1, y0]);
  if (cut[2]) out.push([x1, y1 - c], [x1 - c, y1]); else out.push([x1, y1]);
  if (cut[3]) out.push([x0 + c, y1], [x0, y1 - c]); else out.push([x0, y1]);
  return out;
}
// An L: a bar along the street (depth bar) and a wing (width wing) running back to y1 at one end.
function ell(x0, y0, x1, y1, bar, wing, right) {
  return right
    ? [[x0, y0], [x1, y0], [x1, y1], [x1 - wing, y1], [x1 - wing, y0 + bar], [x0, y0 + bar]]
    : [[x0, y0], [x1, y0], [x1, y0 + bar], [x0 + wing, y0 + bar], [x0 + wing, y1], [x0, y1]];
}
// A round tower plate (a 12-sided polygon) filling the box.
function round(x0, y0, x1, y1) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  return Array.from({ length: 12 }, (_, k) => [cx + rx * Math.cos((k * Math.PI) / 6), cy + ry * Math.sin((k * Math.PI) / 6)]);
}

// ---------------------------------------------------------------- materials

// Weights by setting: glass is likelier by a station, brick on a local street. A shade picks one of the
// material's tones (the map's colours).
const LOOKS = {
  tower: { homes: { glass: 4, precast: 4, metal: 2 }, jobs: { glass: 7, metal: 3 } },
  podium: { brick: 5, precast: 5 },
  midrise: { brick: 5, precast: 4, metal: 2 },
  low: { brick: 8, precast: 2 },
  slab: { glass: 5, precast: 3, metal: 2 },
  retail: { metal: 6, precast: 4 },
  campus: { brick: 5, precast: 3, glass: 2 },
};
const SHADES = 3;
function material(r, weights, setting) {
  const w = Object.entries(weights).map(([m, x]) => [m, x * (setting === 'station' && m === 'glass' ? 1.5 : setting === 'local' && m === 'brick' ? 1.5 : 1)]);
  let t = r() * w.reduce((a, [, x]) => a + x, 0);
  for (const [m, x] of w) if ((t -= x) <= 0) return m;
  return w[0][0];
}

// ---------------------------------------------------------------- designs

// A design: {use, form, towers?, budget? or homes/jobs, seats?, room? ({left, right, back} metres of block from
// the lot's origin), setting?, seed} → its parts, lot ({x0, y0, x1, y1}), floor area, homes, jobs and cost.
export function design({ use, form, towers, budget = 0, homes = 0, jobs = 0, seats = 0, spaces = 0, room, setting = 'local', seed, custom, limits }) {
  if (custom) return customDesign(custom, setting, seed, limits);
  if (use === 'parking') return parkRide(form, spaces, room);
  const f = FORMS[form];
  if (!f) throw new Error(`Unknown form ${form}: ${Object.keys(FORMS).join(', ')}`);
  const r = rng(seed);
  const jobUse = use === 'homes' ? null : use === 'mixed' ? 'shops' : use;
  const homeUse = use === 'homes' || use === 'mixed';
  const shopFront = use === 'mixed' || use === 'shops'; // a retail ground floor in its own colour
  const storeyH = homeUse ? STOREY.homes : STOREY.jobs;
  const F = floorArea({ use, form, homes, jobs, budget, seats });
  // The room on the block: the lot keeps 3 m off the streets to its sides and behind.
  const W = room ? Math.max(20, room.left + room.right - 6) : Infinity;
  const D = room ? Math.max(15, room.back - 3) : Infinity;
  const parts = [];
  const add = (poly, base, top, floors, role, mat, shade = 0) => parts.push({ poly, base, top, floors, role, mat, shade });
  const shade = () => Math.floor(r() * SHADES);
  const y0 = Math.min(f.setback, Math.max(0, D - 15));
  const top = (s, h = storeyH) => STOREY.ground + (s - 1) * h; // the height of s storeys, the ground one taller
  // A plant room on a roof: a box in the middle of the part below, 5 m tall.
  const plant = (x0, yy0, x1, yy1, at, frac = 0.4) => {
    const cx = (x0 + x1) / 2, cy = (yy0 + yy1) / 2, hw = ((x1 - x0) * frac) / 2, hd = ((yy1 - yy0) * frac) / 2;
    add(rect(cx - hw, cy - hd, cx + hw, cy + hd), at, at + 5, 0, 'plant', 'roof');
  };
  // A bar along the street of s storeys: a shop front for the ground floor if it has one, its top floors stepped
  // back from the street (back metres, the last `steps` storeys), on the shape given by shapeAt(inset).
  const bar = (shapeAt, s, mat, sh, { steps = 0, back = 3, shops = shopFront, h = storeyH } = {}) => {
    const low = s - steps;
    if (shops) add(shapeAt(0), 0, STOREY.ground, 1, 'retail', 'retail');
    if (low > (shops ? 1 : 0)) add(shapeAt(0), shops ? STOREY.ground : 0, top(low, h), shops ? low - 1 : low, 'body', mat, sh);
    if (steps > 0) add(shapeAt(back), top(low, h), top(s, h), steps, 'body', mat, sh);
    return top(s, h);
  };

  if (form === 'towers') {
    // A podium along the street and slender towers on it, stepped back from its front; plates square, chamfered
    // or round for homes, broader for offices; some with a stepped crown; plant rooms on top.
    const [pw, pd] = homeUse ? [27, 27] : [32, 44];
    const gap = 25;
    const fitRow = Math.max(1, Math.floor((W - 10 + gap) / (pw + gap)));
    const fitRows = Math.max(1, Math.floor((D - y0 - 10 + gap) / (pd + gap)));
    const n = clamp(towers ?? Math.round(F / 30000), 1, Math.min(MAX_TOWERS, fitRow * Math.min(2, fitRows)));
    const rows = n > 2 && fitRows > 1 ? 2 : 1;
    const perRow = Math.ceil(n / rows);
    const w = perRow * pw + (perRow - 1) * gap + 10;
    const d = rows * pd + (rows - 1) * gap + 10;
    const podiumH = n === 1 && F < 20000 ? 2 : pick(r, f.podium);
    const podMat = material(r, LOOKS.podium, setting);
    const cut = r() < 0.5 ? 6 : 0;
    const podTop = bar((i) => (cut ? chamfer(-w / 2, y0 + i, w / 2, y0 + d, cut, [1, 1, 0, 0]) : rect(-w / 2, y0 + i, w / 2, y0 + d)),
      podiumH, podMat, shade(), { steps: podiumH >= 4 ? 1 : 0, shops: shopFront || (!homeUse && r() < 0.5) });
    const towerMat = material(r, LOOKS.tower[homeUse ? 'homes' : 'jobs'], setting);
    const plate = homeUse ? (r() < 0.15 ? 'round' : r() < 0.6 ? 'chamfer' : 'square') : r() < 0.4 ? 'chamfer' : 'square';
    const shapeOf = (x0, yy0, x1, yy1) => (plate === 'round' ? round(x0, yy0, x1, yy1) : plate === 'chamfer' ? chamfer(x0, yy0, x1, yy1, 4) : rect(x0, yy0, x1, yy1));
    const podArea = areaOf(parts[0].poly);
    const avg = Math.max(0, F - podArea * podiumH) / (n * areaOf(shapeOf(0, 0, pw, pd)));
    // Heights staggered around the average, keeping the total.
    const shares = Array.from({ length: n }, () => 0.75 + r() * 0.5);
    const sum = shares.reduce((a, b) => a + b, 0);
    const sh = shade();
    for (let k = 0; k < n; k++) {
      const row = Math.floor(k / perRow);
      const col = k % perRow;
      const inRow = Math.min(perRow, n - row * perRow);
      const rw = inRow * pw + (inRow - 1) * gap;
      const x = -rw / 2 + col * (pw + gap);
      const y = y0 + 5 + row * (pd + gap);
      const s = clamp(Math.round((avg * shares[k] * n) / sum), f.storeys[0] - podiumH, f.storeys[1] - podiumH);
      const crown = s >= 20 && r() < 0.5 ? Math.min(6, Math.floor(s / 6)) : 0; // a stepped top, 2 m in all round
      const mid = podTop + (s - crown) * storeyH;
      add(shapeOf(x, y, x + pw, y + pd), podTop, mid, s - crown, 'tower', towerMat, sh);
      if (crown) add(shapeOf(x + 2, y + 2, x + pw - 2, y + pd - 2), mid, mid + crown * storeyH, crown, 'crown', towerMat, sh);
      plant(x, y, x + pw, y + pd, mid + crown * storeyH, 0.45);
    }
  } else if (form === 'midrise') {
    // A continuous street wall, 20 m deep, its top floors stepped back 3 m; an L when the block is deep enough,
    // chamfered at a corner now and then; a second wall behind if it is long.
    let s = pick(r, f.storeys);
    const rows = clamp(Math.ceil(F / (20 * s) / 200), 1, Math.min(3, Math.max(1, Math.floor((D - y0 - 20) / 40) + 1)));
    const w = clamp(F / (20 * s) / rows, 30, Math.min(200, W));
    const wingBack = Math.min(25, D - y0 - 20);
    const wingRight = r() < 0.5;
    const L = rows === 1 && w >= 50 && wingBack >= 15 && r() < 0.45;
    const cut = r() < 0.4 ? [r() < 0.5 ? 1 : 0, 1, 0, 0] : null;
    const area = w * 20 * rows + (L ? 20 * wingBack : 0);
    s = clamp(Math.max(s, Math.ceil(F / area)), f.storeys[0], f.storeys[1]); // taller where the block is short
    const mat = material(r, LOOKS.midrise, setting);
    for (let k = 0; k < rows; k++) {
      const y = y0 + k * 40;
      const shapeAt = (i) => (L && k === 0 ? ell(-w / 2, y + i, w / 2, y + 20 + wingBack, 20 - i, 20, wingRight)
        : cut && k === 0 ? chamfer(-w / 2, y + i, w / 2, y + 20, 6, cut) : rect(-w / 2, y + i, w / 2, y + 20));
      const t = bar(shapeAt, s, mat, shade(), { steps: 2, shops: shopFront && k === 0 });
      plant(-w / 4, y + 3, w / 4, y + 20, t, 0.3);
    }
  } else if (form === 'lowrise') {
    // Townhouse rows: separate units 5.5–7 m wide and 12 m deep, each a little different in height, in rows of
    // up to eight with lanes between, brick in alternating tones.
    const s = pick(r, f.storeys);
    const u = 5.5 + r() * 1.5;
    const units = Math.max(2, Math.ceil(F / (u * 12 * s)));
    const perRow = clamp(Math.floor((Math.min(W, 260) + 6) / (8 * u + 6)) * 8, 4, 64);
    const rowsMax = Math.max(1, Math.floor((D - y0 - 12) / 24) + 1);
    const per = Math.min(perRow, Math.max(8, Math.ceil(Math.sqrt(units * 4)), Math.ceil(units / rowsMax))); // wide rows
    const mat = material(r, LOOKS.low, setting);
    const sh0 = shade();
    const fit = Math.min(units, per * rowsMax); // no more than the block holds
    for (let k = 0; k < fit; k++) {
      const row = Math.floor(k / per);
      const inRow = Math.min(per, fit - row * per);
      const col = k % per;
      const gaps = Math.floor(col / 8);
      const len = inRow * u + Math.floor((inRow - 1) / 8) * 6;
      const x = -len / 2 + col * u + gaps * 6;
      const y = y0 + row * 24;
      const lift = Math.floor(r() * 3) * 0.5; // parapets 0, 0.5 or 1 m apart
      add(rect(x, y, x + u, y + 12), 0, s * STOREY.homes + lift, s, 'unit', mat, (sh0 + k) % SHADES);
    }
  } else if (form === 'slab') {
    // Office slabs (60 × 20 m) behind a plaza, side by side, some with a wing or chamfered ends.
    const per = 60 * 20;
    const n = clamp(Math.ceil(F / (per * 12)), 1, Math.max(1, Math.min(6, Math.floor((W + 20) / 80))));
    const s = clamp(Math.round(F / (n * per)), f.storeys[0], f.storeys[1]);
    const mat = material(r, LOOKS.slab, setting);
    const sh = shade();
    const wing = D - y0 >= 50 && r() < 0.35;
    const cut = !wing && r() < 0.4;
    const w = n * 60 + (n - 1) * 20;
    for (let k = 0; k < n; k++) {
      const x = -w / 2 + k * 80;
      const poly = wing ? ell(x, y0, x + 60, y0 + 45, 20, 18, k % 2 === 0) : cut ? chamfer(x, y0, x + 60, y0 + 20, 5) : rect(x, y0, x + 60, y0 + 20);
      const t = top(s, STOREY.jobs);
      add(poly, 0, t, s, 'body', mat, sh);
      plant(x, y0, x + 60, y0 + 20, t, 0.35);
    }
  } else if (form === 'retail') {
    // One big box behind its parking, plant on its roof.
    const s = pick(r, f.storeys);
    const area = F / s;
    const d = clamp(Math.sqrt(area / 2), 20, Math.min(120, D - y0));
    const w = Math.min(area / d, W);
    const mat = material(r, LOOKS.retail, setting);
    add(rect(-w / 2, y0, w / 2, y0 + d), 0, s * STOREY.ground, s, 'body', mat, shade());
    add(rect(-w / 2, y0, w / 2, y0 + 1.5), 0, STOREY.ground, 0, 'front', 'retail'); // its shop front
    for (let k = 0; k < 3; k++) {
      const x = -w / 2 + (w * (k + 1)) / 4;
      add(rect(x - 2, y0 + d / 2 - 1.5, x + 2, y0 + d / 2 + 1.5), s * STOREY.ground, s * STOREY.ground + 2, 0, 'plant', 'roof');
    }
  } else if (form === 'parkschool') {
    // A school along the street (an L where it is long), its playing field and park beside it.
    const s = pick(r, f.storeys);
    const area = F / s;
    const L = area > 2200 && r() < 0.6;
    const w = clamp(L ? (area - 20 * 25) / 25 : area / 25, 40, 110);
    const [pw, pd] = SCHOOL.park;
    const x0 = -(w + 10 + pw) / 2;
    const mat = material(r, LOOKS.low, setting);
    add(L ? ell(x0, y0, x0 + w, y0 + 50, 25, 20, false) : rect(x0, y0, x0 + w, y0 + 25), 0, top(s, STOREY.jobs), s, 'body', mat, shade());
    add(rect(x0 + w + 10, 3, x0 + w + 10 + pw, 3 + pd), 0, 0.3, 0, 'park', 'park');
  } else if (form === 'apartment') {
    // One block, 16 m deep, along the street: now and then an L or with chamfered corners; plant on the roof.
    let s = pick(r, f.storeys);
    let w = clamp(Math.round(F / (s * 16)), 14, Math.min(80, W));
    s = clamp(Math.max(s, Math.ceil(F / (w * 16))), f.storeys[0], f.storeys[1]);
    const L = w >= 36 && D - y0 >= 36 && r() < 0.35;
    if (L) w = clamp(Math.round((F / s - 16 * 16) / 16), 20, Math.min(80, W));
    const cut = !L && r() < 0.35;
    const mat = material(r, LOOKS.low, setting);
    const right = r() < 0.5;
    const poly = L ? ell(-w / 2, y0, w / 2, y0 + 32, 16, 16, right) : cut ? chamfer(-w / 2, y0, w / 2, y0 + 16, 3, [1, 1, 0, 0]) : rect(-w / 2, y0, w / 2, y0 + 16);
    add(poly, 0, s * STOREY.homes, s, 'body', mat, shade());
    plant(-w / 2, y0, w / 2, y0 + 16, s * STOREY.homes, 0.3);
  } else if (form === 'mainstreet') {
    // Shops on the ground floor at the sidewalk, flats above, 14 m deep, in bays 6–10 m wide of their own heights
    // and tones, like buildings put up one at a time; the top floor stepped back now and then.
    const s = pick(r, f.storeys);
    const w = clamp(Math.round(Math.max((jobs * JOB_M2.shops) / 14, (homes * f.homeM2) / ((s - 1) * 14))), 8, Math.min(60, W));
    const mat = material(r, LOOKS.low, setting);
    add(rect(-w / 2, y0, w / 2, y0 + 14), 0, STOREY.ground, 1, 'retail', 'retail');
    const stepped = s >= 4 && r() < 0.4;
    for (let x = -w / 2; x < w / 2 - 0.5;) {
      const bw = Math.min(w / 2 - x, 6 + r() * 4);
      const bx = w / 2 - (x + bw) < 4 ? w / 2 : x + bw; // no sliver at the end
      const lift = Math.floor(r() * 3) * 0.6;
      const sh = shade();
      const upper = stepped ? s - 2 : s - 1;
      add(rect(x, y0, bx, y0 + 14), STOREY.ground, STOREY.ground + upper * STOREY.homes + (stepped ? 0 : lift), upper, 'body', mat, sh);
      if (stepped) add(rect(x, y0 + 2, bx, y0 + 14), STOREY.ground + upper * STOREY.homes, STOREY.ground + (upper + 1) * STOREY.homes + lift, 1, 'body', mat, sh);
      x = bx;
    }
  } else if (form === 'campus') {
    // Wings (50 × 15 m) around quads, each its own height; one wing in each quad glass.
    const s = pick(r, f.storeys);
    const quads = Math.min(Math.ceil(Math.max(1, Math.ceil(F / (50 * 15 * s))) / 4), Math.max(1, Math.floor((W + 20) / 100)));
    const n = Math.min(Math.max(1, Math.ceil(F / (50 * 15 * s))), quads * 4 * Math.max(1, Math.floor((D - y0) / 80))); // as the block holds
    const perQuad = Math.ceil(n / quads);
    const mat = material(r, LOOKS.campus, setting);
    const sh = shade();
    for (let k = 0; k < n; k++) {
      const q = Math.floor(k / perQuad);
      const side = k % perQuad;
      const ring = Math.floor(side / 4); // quads with more than four wings stack them further back
      const cx = (q - (quads - 1) / 2) * 100;
      const cy = y0 + 40 + ring * 80;
      const sd = side % 4;
      const [x0, yy0, x1, y1] = sd === 0 ? [cx - 25, cy - 40, cx + 25, cy - 25] : sd === 1 ? [cx + 25, cy - 25, cx + 40, cy + 25]
        : sd === 2 ? [cx - 25, cy + 25, cx + 25, cy + 40] : [cx - 40, cy - 25, cx - 25, cy + 25];
      const ws = clamp(s + Math.floor(r() * 3) - 1, f.storeys[0], f.storeys[1]);
      add(rect(x0, yy0, x1, y1), 0, ws * STOREY.jobs, ws, 'wing', sd === 1 ? 'glass' : mat, sh);
    }
  }

  // Kept within the block: slid along the street to fit between the streets to its sides.
  if (room) {
    const b = boundsOf(parts.map((p) => p.poly));
    let dx = 0;
    if (b.x1 > room.right - 3) dx = room.right - 3 - b.x1;
    if (b.x0 + dx < -room.left + 3) dx = -room.left + 3 - b.x0;
    if (dx) for (const p of parts) p.poly = p.poly.map(([x, y]) => [x + dx, y]);
  }

  // What it holds: a mixed design has shops on its ground floor and homes above.
  let floorM2 = 0;
  let ground = 0;
  for (const p of parts) {
    const a = areaOf(p.poly) * p.floors;
    floorM2 += a;
    if (p.role === 'retail') ground += a;
  }
  const homeM2 = f.homeM2 ?? 90;
  let outHomes = 0;
  let outJobs = 0;
  if (use === 'school') outJobs = Math.round(seats / SCHOOL.perStaff);
  else if (use === 'mixed') {
    outJobs = Math.round(ground / JOB_M2.shops);
    outHomes = Math.round(Math.max(0, floorM2 - ground) / homeM2);
  } else if (homeUse) outHomes = Math.round(floorM2 / homeM2);
  else outJobs = Math.round(floorM2 / JOB_M2[jobUse]);
  const b = boundsOf(parts.map((p) => p.poly));
  const lot = { x0: b.x0 - 3, x1: b.x1 + 3, y0: 0, y1: b.y1 + 3 };
  const height = Math.max(...parts.filter((p) => p.floors > 0).map((p) => p.top));
  return { form, towers: parts.filter((p) => p.role === 'tower').length, parts, lot, height, seats: use === 'school' ? seats : 0,
    floorM2: Math.round(floorM2), homes: outHomes, jobs: outJobs, cost: Math.round((floorM2 * f.cost) / 1e6) * 1e6 };
}

// A park-and-ride lot or garage for `spaces` cars, or as many as the block has room for: a marked lot, or open decks as few
// storeys high as the block allows.
function parkRide(form, spaces, room) {
  const f = FORMS[form];
  const garage = form === 'garage';
  const [mw, md] = PARK_RIDE[garage ? 'garage' : 'lot'];
  const W = Math.min(mw, room ? Math.max(20, room.left + room.right - 6) : Infinity);
  const D = Math.min(md, room ? Math.max(15, room.back - 3 - f.setback) : Infinity);
  const per = garage ? PARK_RIDE.garageM2 : PARK_RIDE.lotM2;
  const s = clamp(Math.ceil((spaces * per) / (W * D)), garage ? 3 : 1, f.storeys[1]);
  const foot = Math.min(W * D, (spaces * per) / s);
  const d = clamp(Math.sqrt(foot / 1.6), foot / W, D);
  const w = foot / d;
  const fits = Math.min(spaces, Math.floor((w * d * s) / per / 10 + 0.01) * 10);
  let dx = 0; // (slid along the street to stay on its block)
  if (room) dx = Math.min(0, room.right - 3 - w / 2) || Math.max(0, w / 2 + 3 - room.left);
  const [x0, x1, y0, y1] = [dx - w / 2, dx + w / 2, f.setback, f.setback + d];
  const parts = [];
  const add = (poly, base, top, floors, role, mat, shade = 0) => parts.push({ poly, base, top, floors, role, mat, shade });
  const deck = garage ? s * PARK_RIDE.deckM : 0;
  if (garage) {
    for (let k = 0; k < s; k++) { // open decks: a wall, and the gap above it set back
      const z = k * PARK_RIDE.deckM;
      add(rect(x0 + 0.5, y0 + 0.5, x1 - 0.5, y1 - 0.5), z, z + PARK_RIDE.deckM, 1, 'body', 'deck');
      add(rect(x0, y0, x1, y1), z, z + 1.3, 0, 'wall', 'precast', k % 2);
    }
  }
  add(rect(x0, y0, x1, y1), deck, deck + 0.15, 0, 'lot', 'asphalt');
  for (let y = y0 + 8; y < y1 - 3; y += 16) add(rect(x0 + 4, y - 0.3, x1 - 4, y + 0.3), deck, deck + 0.25, 0, 'line', 'paint'); // (between the rows of cars)
  return { form, towers: 0, parts, lot: { x0: x0 - 3, x1: x1 + 3, y0: 0, y1: y1 + 3 }, height: garage ? deck : 0.3, seats: 0, spaces: fits,
    floorM2: Math.round(w * d * s), homes: 0, jobs: 0, cost: Math.round((fits * f.cost) / 1e5) * 1e5 };
}

// ---------------------------------------------------------------- your own designs (development look stage 2b)

// A partnership development you design yourself: parts you place and size, its lot, the mix of homes and its
// parking. custom = {parts: [{kind, x (centre along the street), y (front, metres from the street), w, d,
// storeys, shape, step (top storeys stepped back), retail (shops on the ground floor), mat, turn? (degrees, about its
// middle), court? (a courtyard in the middle), pts? (shape 'poly': its corners, 0–1 across its box and back), fill? (as
// big as the lot)}], lot: {x0, x1, y1, y0?, poly? (its outline: shapes.js)},
// mix: {studio, one, two, three} (percent), car, bike (parking spaces per home), use? ('offices': workplaces instead of homes)}.
export const EDIT = {
  kinds: {
    block: { label: 'Block', storeys: [1, 12], cost: 4000, shapes: ['rect', 'chamfer', 'L', 'poly'] }, // a podium, street wall or wing
    tower: { label: 'Tower', storeys: [4, 80], cost: 5000, shapes: ['rect', 'chamfer', 'round', 'poly'] },
    row: { label: 'Townhouse row', storeys: [2, 4], cost: 3000, shapes: ['rect'] },
  },
  // What "+ Add" puts in, at the lot's middle.
  adds: {
    block: { kind: 'block', w: 40, d: 20, storeys: 4, shape: 'rect', step: 0 },
    wing: { kind: 'block', w: 20, d: 40, storeys: 4, shape: 'rect', step: 0 },
    tower: { kind: 'tower', w: 27, d: 27, storeys: 20, shape: 'chamfer', step: 0 },
    row: { kind: 'row', w: 48, d: 12, storeys: 3, shape: 'rect', step: 0 },
  },
  officeTower: { w: 32, d: 44 }, // broader plates
  shapeLabels: { rect: 'Rectangle', chamfer: 'Cut corners', L: 'L', round: 'Round', poly: 'Free' },
  mats: { brick: 'Brick', precast: 'Precast', glass: 'Glass', metal: 'Metal panel' },
  // Homes: floor area (m², before corridors and walls: × gross) and people in each.
  units: { studio: { label: 'Studios', m2: 40, people: 1.1 }, one: { label: '1-bedroom', m2: 55, people: 1.5 },
    two: { label: '2-bedroom', m2: 80, people: 2.4 }, three: { label: '3-bedroom', m2: 100, people: 3.3 } },
  gross: 1.25,
  rowPeople: 3.3, // a townhouse is one home, a family's
  court: 18, // metres deep round a courtyard, light from both sides
  courtMin: 50, // a block at least this wide and deep can have one
  minSize: 8, // metres, a part's least width or depth
  carSpace: 100000, // $ a parking space underground
  carM2: 30, // m² of garage a space takes, with its aisle
  bikeSpace: 1000, // $ a bike space
  // As of right (decided 2026-12-13): height and floor area as a multiple of the lot's, by setting. Each 10% over
  // either adds 10 days of approval before work starts and costs 1 Community standing, at most 120 days and 10.
  limits: { station: { heightM: 100, fsi: 6 }, arterial: { heightM: 40, fsi: 3 }, local: { heightM: 12, fsi: 1 } },
  // Where at least `count` buildings within `m` metres are bigger than that, another as big as the count-th is as of right too
  // (player's ask 2026-12-24: neighbours used to towers accept one more); from `bigM` metres tall. The lots of the city's
  // buildings are not known: each metre of height counts as `fsi` of floor area (a 100 m tower alone on its lot, about 10×).
  near: { m: 300, count: 3, bigM: 20, fsi: 0.1 },
  over: { step: 0.1, days: 10, standing: 1, maxDays: 120, maxStanding: 10 },
  parking: { station: 0.3, arterial: 0.6, local: 1 }, // car spaces per home to start with
};

// A site's as-of-right limits, among the buildings near it: [{h (metres), fsi? (floor area over its lot's)}].
export function limitsNear(setting, near = []) {
  const L = EDIT.limits[setting] ?? EDIT.limits.local;
  const big = near.filter((b) => b.h >= EDIT.near.bigM);
  const nth = (list) => list.sort((a, b) => b - a)[EDIT.near.count - 1] ?? 0;
  const h = Math.ceil(nth(big.map((b) => b.h)) / 5) * 5;
  const f = Math.ceil(nth(big.map((b) => Math.max(b.fsi ?? 0, b.h * EDIT.near.fsi))) * 2) / 2;
  return { heightM: Math.max(L.heightM, h), fsi: Math.max(L.fsi, f), nearH: h > L.heightM, nearFsi: f > L.fsi };
}

const storeyOf = (c) => (c.use === 'offices' ? STOREY.jobs : STOREY.homes);
const hOf = (base, s, h = STOREY.homes) => (s <= 0 ? base : base > 0 ? base + s * h : STOREY.ground + (s - 1) * h);

// A part's footprint, inset metres all round and front metres more from the street.
function footprint(p, inset = 0, front = 0) {
  const x0 = p.x - p.w / 2 + inset, x1 = p.x + p.w / 2 - inset, y0 = p.y + inset + front, y1 = p.y + p.d - inset;
  const c = Math.min(4, (x1 - x0) / 4, (y1 - y0) / 4);
  if (p.shape === 'chamfer') return chamfer(x0, y0, x1, y1, c, p.kind === 'tower' ? [1, 1, 1, 1] : [1, 1, 0, 0]);
  if (p.shape === 'L') return ell(x0, y0, x1, y1, Math.min(20, (y1 - y0) / 2), Math.min(20, (x1 - x0) / 2), true);
  if (p.shape === 'round') return round(x0, y0, x1, y1);
  if (p.shape === 'poly') return p.pts.map(([u, v]) => [p.x + (u - 0.5) * p.w, p.y + v * p.d]);
  return rect(x0, y0, x1, y1);
}
const midOf = (p) => [p.x, p.y + p.d / 2];
// A part's outline on the lot, turned.
export const outline = (p) => turned(footprint(p), p.turn, midOf(p));
// A part given an outline: its box, and its corners in it.
export function setOutline(p, P) {
  const b = boundsOf([P]);
  const [w, d] = [Math.max(1, b.x1 - b.x0), Math.max(1, b.y1 - b.y0)];
  Object.assign(p, { x: (b.x0 + b.x1) / 2, y: b.y0, w, d, shape: 'poly', pts: ccw(P).map(([x, y]) => [+((x - b.x0) / w).toFixed(4), +((y - b.y0) / d).toFixed(4)]) });
  delete p.turn;
}
// The floor plates of a part, as polygons: one, or two round a courtyard.
export function plates(p, back = 0, front = 0) {
  const free = p.shape === 'poly' || p.court;
  const whole = free ? outline(p) : turned(footprint(p, back, front), p.turn, midOf(p));
  const out = free && (back || front) ? inset(whole, back || front) ?? whole : whole;
  const hole = p.court ? inset(outline(p), EDIT.court) : null;
  return hole && areaOf(hole) > 150 ? ringOf(out, hole) : [out];
}
// The height a tower starts at: the top of the block under its middle.
export function baseOf(c, p) {
  if (p.kind !== 'tower') return 0;
  let base = 0;
  for (const b of c.parts) if (b.kind === 'block' && onBlock(b, p)) base = Math.max(base, hOf(0, b.storeys, storeyOf(c)));
  return base;
}
export const onBlock = (b, p) => plates(b).some((q) => inside(midOf(p), q));

function customDesign(c, setting, seed, limits) {
  const r = rng(seed);
  const parts = [];
  const add = (poly, base, top, floors, role, mat, shade, src) => parts.push({ poly, base, top, floors, role, mat, shade, src });
  let units = 0; // townhouses
  const H = storeyOf(c);
  c.parts.forEach((p, k) => {
    const sh = k % SHADES;
    if (p.kind === 'row') {
      const n = Math.max(1, Math.round(p.w / 6));
      const u = p.w / n;
      for (let i = 0; i < n; i++) {
        const x = p.x - p.w / 2 + i * u;
        add(turned(rect(x, p.y, x + u, p.y + p.d), p.turn, midOf(p)), 0, p.storeys * STOREY.homes + Math.floor(r() * 3) * 0.5, p.storeys, 'unit', p.mat, (k + i) % SHADES, k);
      }
      units += n;
      return;
    }
    const base = baseOf(c, p);
    const step = clamp(p.step, 0, p.storeys - 1);
    const low = p.storeys - step;
    const shops = p.retail && base === 0;
    const role = p.kind === 'tower' ? 'tower' : 'body';
    const all = plates(p);
    if (shops) for (const q of all) add(q, 0, STOREY.ground, 1, 'retail', 'retail', 0, k);
    if (low > (shops ? 1 : 0)) for (const q of all) add(q, shops ? STOREY.ground : base, hOf(base, low, H), shops ? low - 1 : low, role, p.mat, sh, k);
    if (step) for (const q of p.kind === 'tower' ? plates(p, 2) : plates(p, 0, 3)) add(q, hOf(base, low, H), hOf(base, p.storeys, H), step, p.kind === 'tower' ? 'crown' : 'body', p.mat, sh, k);
    if (p.kind === 'tower' || p.storeys >= 6) {
      const t = hOf(base, p.storeys, H);
      if (p.shape === 'poly' || p.court) { // (on the widest part of its roof)
        const { p: [x, y], d } = plates(p, 0, step ? 3 : 0).map(innermost).reduce((a, b) => (b.d > a.d ? b : a));
        const h = Math.min(p.kind === 'tower' ? 7 : 9, d * 0.55);
        if (h > 1) add(rect(x - h, y - h, x + h, y + h), t, t + 5, 0, 'plant', 'roof', 0, k);
        return;
      }
      const q = p.kind === 'tower' ? 0.45 : 0.3;
      const hw = (p.w * q) / 2, hd = (Math.min(p.d, p.shape === 'L' ? 20 : p.d) * q) / 2, cy = p.y + Math.min(p.d, p.shape === 'L' ? 20 : p.d) / 2;
      add(turned(rect(p.x - hw, cy - hd, p.x + hw, cy + hd), p.turn, midOf(p)), t, t + 5, 0, 'plant', 'roof', 0, k);
    }
  });
  // Floor area, homes by size and the people in them, shops' jobs, parking and cost.
  let floorM2 = 0, retailM2 = 0, rowM2 = 0, cost = 0;
  for (const p of parts) {
    const a = areaOf(p.poly) * p.floors;
    floorM2 += a;
    if (p.role === 'retail') retailM2 += a;
    if (p.role === 'unit') rowM2 += a;
    cost += a * EDIT.kinds[c.parts[p.src].kind].cost;
  }
  const mixSum = Object.values(c.mix).reduce((a, b) => a + b, 0) || 1;
  const avg = Object.entries(c.mix).reduce((a, [t, v]) => a + (v / mixSum) * EDIT.units[t].m2, 0) * EDIT.gross;
  const offices = c.use === 'offices';
  const flats = offices ? 0 : Math.round(Math.max(0, floorM2 - retailM2 - rowM2) / avg);
  const byType = Object.fromEntries(Object.entries(c.mix).map(([t, v]) => [t, Math.round((flats * v) / mixSum)]));
  const homes = Object.values(byType).reduce((a, b) => a + b, 0) + units;
  const people = Object.entries(byType).reduce((a, [t, n]) => a + n * EDIT.units[t].people, 0) + units * EDIT.rowPeople;
  const family = homes ? (byType.two + byType.three + units) / homes : 0; // homes with room for children
  const cars = Math.round(c.car * homes);
  const bikes = Math.round(c.bike * homes);
  cost += cars * EDIT.carSpace + bikes * EDIT.bikeSpace;
  const lot = { x0: c.lot.x0, x1: c.lot.x1, y0: c.lot.y0 ?? 0, y1: c.lot.y1, ...(c.lot.poly ? { poly: c.lot.poly } : {}) };
  const lotM2 = Math.max(1, lotArea(lot));
  const height = Math.max(0, ...parts.filter((p) => p.floors > 0).map((p) => p.top));
  // Against the site's as-of-right limits.
  const L = limits ?? limitsNear(setting);
  const fsi = floorM2 / lotM2;
  const over = Math.max(0, height / L.heightM - 1, fsi / L.fsi - 1);
  const steps = over > 0 ? Math.ceil(over / EDIT.over.step - 1e-9) : 0;
  return {
    form: 'custom', towers: c.parts.filter((p) => p.kind === 'tower').length, parts, lot, height, seats: 0,
    floorM2: Math.round(floorM2), homes, jobs: Math.round(retailM2 / JOB_M2.shops + (offices ? (floorM2 - retailM2) / JOB_M2.offices : 0)), cost: Math.round(cost / 1e6) * 1e6,
    use: offices ? 'offices' : retailM2 > 0 ? 'mixed' : 'homes', shopJobs: Math.round(retailM2 / JOB_M2.shops),
    perHome: homes ? people / homes : 2.2, people: Math.round(people), byType, units, family, cars, bikes,
    levels: cars ? Math.ceil((cars * EDIT.carM2) / lotM2) : 0, fsi, limit: L,
    approvalDays: Math.min(EDIT.over.maxDays, steps * EDIT.over.days), standing: Math.min(EDIT.over.maxStanding, steps * EDIT.over.standing),
  };
}

// One building filling a lot (your outline of the block, shapes.js lotOf), round a courtyard where it is big enough, sized to
// the budget: a design to start from.
export function fillLot({ lot, use, budget, setting = 'local', seed }) {
  const mat = material(rng(seed), use === 'offices' ? LOOKS.slab : LOOKS.midrise, setting);
  const q = { kind: 'block', storeys: 4, step: 0, retail: false, mat, fill: true };
  if (!fillPart(q, lot)) return null;
  sizeTo(q, budget);
  return { ...(use === 'offices' ? { use } : {}), parts: [q], lot, mix: { studio: 20, one: 40, two: 30, three: 10 }, car: EDIT.parking[setting] ?? 1, bike: 1 };
}
// A block as tall as a budget pays for.
export function sizeTo(q, budget) {
  const area = plates(q).reduce((a, x) => a + areaOf(x), 0);
  q.storeys = clamp(Math.round(budget / (EDIT.kinds.block.cost * area)), 3, EDIT.kinds.block.storeys[1]);
  q.step = q.storeys > 5 ? 1 : 0;
}
// A part made as big as the lot, 3 m in from its edges.
export function fillPart(q, lot) {
  const P = inset(lotPoly(lot), 3);
  if (!P) return false;
  setOutline(q, P);
  q.court = q.kind === 'block' && Math.min(q.w, q.d) >= EDIT.courtMin;
  return true;
}

// The design you start from on a site: the form suiting it, sized to the contract's budget, as parts you can
// change. {form ('towers', 'midrise', 'lowrise', or 'slab' for offices), use, budget, room, setting, seed} → custom.
export function starter({ form, use, budget, room, setting = 'local', seed }) {
  const r = rng(seed);
  const W = room ? Math.max(30, room.left + room.right - 6) : 200;
  const D = room ? Math.max(20, room.back - 3) : 120;
  const shops = use === 'mixed';
  const offices = use === 'offices';
  const H = offices ? STOREY.jobs : STOREY.homes;
  const L = EDIT.limits[setting] ?? EDIT.limits.local;
  const parts = [];
  if (form === 'towers') {
    const F = budget / EDIT.kinds.tower.cost;
    const [pw, pd, gap] = offices ? [Math.min(EDIT.officeTower.w, W - 6), Math.min(EDIT.officeTower.d, D - 10), 25] : [27, 27, 25];
    const plate = offices ? pw * pd : 700;
    const fitRow = Math.max(1, Math.floor((W - 10 + gap) / (pw + gap)));
    // Towers no taller than the limit where enough of them fit.
    const sMax = Math.max(8, Math.floor((L.heightM - hOf(0, 4, H)) / H));
    const most = Math.min(MAX_TOWERS, fitRow * (D >= 2 * pd + gap + 15 ? 2 : 1));
    // The fewest towers (from one for about 30,000 m²) whose height stays under the limit, as far as they fit.
    const size = (n) => {
      const rows = (n > 2 || n > fitRow) && D >= 2 * pd + gap + 15 ? 2 : 1;
      const perRow = Math.ceil(n / rows);
      const w = Math.min(W, perRow * pw + (perRow - 1) * gap + 10);
      const d = Math.min(D - 3, rows * pd + (rows - 1) * gap + 10);
      return { n, rows, perRow, w, d, s: (F - w * d * 4) / (n * plate) };
    };
    let t = size(clamp(Math.round(F / 30000), 1, most));
    while (t.s > sMax && t.n < most) t = size(t.n + 1);
    const { n, perRow, w, d } = t;
    const podMat = material(r, LOOKS.podium, setting);
    const towerMat = material(r, LOOKS.tower[offices ? 'jobs' : 'homes'], setting);
    parts.push({ kind: 'block', x: 0, y: 3, w, d, storeys: 4, shape: 'rect', step: 1, retail: shops, mat: podMat });
    const s = clamp(Math.round((F - w * d * 4) / (n * plate)), 8, 76);
    const top = s <= sMax ? sMax : 76; // staggered, under the limit when they can be
    for (let k = 0; k < n; k++) {
      const row = Math.floor(k / perRow), col = k % perRow, inRow = Math.min(perRow, n - row * perRow);
      const x = -(inRow * pw + (inRow - 1) * gap) / 2 + col * (pw + gap) + pw / 2;
      parts.push({ kind: 'tower', x, y: 8 + row * (pd + gap), w: pw, d: pd, storeys: clamp(Math.round(s * (0.85 + r() * 0.3)), 8, top), shape: 'chamfer', step: 0, retail: false, mat: towerMat });
    }
  } else if (form === 'midrise') {
    const F = budget / EDIT.kinds.block.cost;
    const s = 8;
    const rows = clamp(Math.ceil(F / (20 * s) / Math.min(200, W)), 1, Math.max(1, Math.min(3, Math.floor((D - 23) / 40) + 1)));
    const w = clamp(Math.round(F / (20 * s * rows)), 30, Math.min(200, W));
    const mat = material(r, LOOKS.midrise, setting);
    for (let k = 0; k < rows; k++) parts.push({ kind: 'block', x: 0, y: 3 + k * 40, w, d: 20, storeys: s, shape: 'rect', step: 2, retail: shops && k === 0, mat });
  } else if (form === 'slab') { // (a second row behind where the block is deep)
    const F = budget / EDIT.kinds.block.cost;
    const w = Math.min(60, W);
    const across = Math.max(1, Math.floor((Math.min(W, 200) + 20) / (w + 20)));
    const n = clamp(Math.round(F / (w * 20 * 10)), 1, across * (D >= 70 ? 2 : 1));
    const perRow = Math.min(n, across);
    const s = clamp(Math.round(F / (n * w * 20)), 4, EDIT.kinds.block.storeys[1]);
    const mat = material(r, LOOKS.slab, setting);
    for (let k = 0; k < n; k++) {
      const row = Math.floor(k / perRow), inRow = Math.min(perRow, n - row * perRow);
      parts.push({ kind: 'block', x: (k % perRow - (inRow - 1) / 2) * (w + 20), y: 6 + row * 42, w, d: Math.min(20, D - 6), storeys: s, shape: 'rect', step: 0, retail: false, mat });
    }
  } else {
    const F = budget / EDIT.kinds.row.cost;
    const deep = Math.max(1, Math.floor((D - 18) / 24) + 1);
    const nRows = clamp(Math.round(F / (48 * 12 * 3)), 1, deep * Math.max(1, Math.floor((W + 6) / 54)));
    const cols = Math.ceil(nRows / deep);
    const mat = material(r, LOOKS.low, setting);
    const w = Math.min(48, W);
    for (let k = 0; k < nRows; k++) {
      const col = Math.floor(k / deep), row = k % deep;
      parts.push({ kind: 'row', x: (col - (cols - 1) / 2) * 54, y: 6 + row * 24, w, d: 12, storeys: 3, shape: 'rect', step: 0, retail: false, mat });
    }
  }
  const b = boundsOf(parts.map((p) => rect(p.x - p.w / 2, p.y, p.x + p.w / 2, p.y + p.d)));
  const lot = { x0: Math.floor(b.x0 - 3), x1: Math.ceil(b.x1 + 3), y1: Math.ceil(b.y1 + 3) };
  // The lot large enough for the floor area allowed as of right (open space round the building), deeper first,
  // then wider, as far as the block and a city block's size (LOT_FITS) allow.
  const out = { ...(offices ? { use } : {}), parts, lot, mix: { studio: 20, one: 40, two: 30, three: 10 }, car: EDIT.parking[setting] ?? 1, bike: 1 };
  const need = customDesign(out, setting, seed).floorM2 / L.fsi;
  lot.y1 = Math.max(lot.y1, Math.min(LOT_FITS[1], D + 3, Math.ceil(need / (lot.x1 - lot.x0))));
  const wide = Math.min(LOT_FITS[0], W + 6, Math.ceil(need / lot.y1));
  if (wide > lot.x1 - lot.x0) { const grow = (wide - (lot.x1 - lot.x0)) / 2; lot.x0 = Math.floor(lot.x0 - grow); lot.x1 = Math.ceil(lot.x1 + grow); }
  if (room) { // slid along the street into the block, as the generator does
    let dx = 0;
    if (lot.x1 > room.right) dx = room.right - lot.x1;
    if (lot.x0 + dx < -room.left) dx = -room.left - lot.x0;
    lot.x0 += dx; lot.x1 += dx;
    for (const p of parts) p.x += dx;
  }
  return out;
}
