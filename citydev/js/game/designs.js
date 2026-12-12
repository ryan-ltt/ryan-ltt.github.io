// Development designs (SPEC §6.6, M6 stage 3): what a project looks like, from its use, its setting and the
// choices made for it (form, number of towers, budget). The massing is generated from these and a seed; saves
// keep the choices, not the geometry.
//
// Coordinates are metres in the lot's own frame: x along the street (lot centred on 0), y away from it (the
// street's edge at 0). js/map/developments.js turns them into map polygons.

export const FORMS = {
  lowrise: { label: 'Townhouses', storeys: [3, 4], cost: 3000, homeM2: 140, setback: 6 },
  midrise: { label: 'Mid-rise street wall', storeys: [6, 11], cost: 4000, homeM2: 90, setback: 3 },
  towers: { label: 'Podium and towers', storeys: [15, 70], podium: [3, 6], cost: 5000, homeM2: 80, setback: 3 },
  slab: { label: 'Office slabs', storeys: [8, 20], cost: 4000, setback: 10 },
  retail: { label: 'Shopping centre', storeys: [1, 2], cost: 3000, setback: 20 },
  campus: { label: 'Campus buildings', storeys: [3, 6], cost: 5000, setback: 10 },
  parkschool: { label: 'Park and school', storeys: [2, 3], cost: 4000, setback: 8 },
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

// The forms each use can take, the ones suiting the setting first (station: a rapid-transit station within
// 500 m; arterial: on a main street; local: elsewhere). The first is what a developer would build.
const CHOICES = {
  homes: { station: ['towers', 'midrise', 'lowrise'], arterial: ['midrise', 'towers', 'lowrise'], local: ['lowrise', 'midrise', 'towers'] },
  mixed: { station: ['towers', 'midrise'], arterial: ['midrise', 'towers'], local: ['midrise', 'towers'] },
  offices: { station: ['towers', 'slab'], arterial: ['slab', 'towers'], local: ['slab', 'towers'] },
  shops: { station: ['midrise', 'retail'], arterial: ['midrise', 'retail'], local: ['retail', 'midrise'] },
  campus: { station: ['campus', 'slab', 'towers'], arterial: ['campus', 'slab', 'towers'], local: ['campus', 'slab'] },
  school: { station: ['parkschool'], arterial: ['parkschool'], local: ['parkschool'] },
};
export const formsFor = (use, setting) => CHOICES[use][setting] ?? CHOICES[use].local;

// What a developer builds: the first form suiting the setting that holds it all on a lot fitting a city block
// (LOT_FITS, metres), else the one with the smallest lot.
const LOT_FITS = [250, 120];
export function pickForm(use, setting, size) {
  let best = null;
  for (const form of formsFor(use, setting)) {
    const { lot, floorM2 } = design({ use, form, ...size, seed: 'fit' });
    const w = lot.x1 - lot.x0;
    if (w <= LOT_FITS[0] && lot.y1 <= LOT_FITS[1] && floorM2 >= 0.95 * floorArea({ use, form, ...size })) return form;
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

// A design: {use, form, towers?, budget? or homes/jobs, seed} → its massing, floor area, homes, jobs and cost.
// parts: [{x0, y0, x1, y1, base, top, tower}] in metres; lot: {x0, y0, x1, y1}.
export function design({ use, form, towers, budget = 0, homes = 0, jobs = 0, seats = 0, seed }) {
  const f = FORMS[form];
  if (!f) throw new Error(`Unknown form ${form}: ${Object.keys(FORMS).join(', ')}`);
  const r = rng(seed);
  const jobUse = use === 'homes' ? null : use === 'mixed' ? 'shops' : use;
  const homeUse = use === 'homes' || use === 'mixed';
  const storeyH = homeUse ? STOREY.homes : STOREY.jobs;
  let F = floorArea({ use, form, homes, jobs, budget, seats });
  const parts = [];
  let ground = 0; // ground-floor area (shops under homes in a mixed design)
  const box = (x0, y0, x1, y1, base, top, tower = false, park = false) => parts.push({ x0, y0, x1, y1, base, top, tower, park });
  const y0 = f.setback;

  if (form === 'towers') {
    // A podium along the street and slender towers on it, stepped back from its front.
    const [pw, pd] = PLATE[homeUse ? 'homes' : 'offices'];
    const n = clamp(towers ?? Math.round(F / 30000), 1, MAX_TOWERS); // a tower for about 30,000 m², unless chosen
    const rows = n > 2 ? 2 : 1;
    const perRow = Math.ceil(n / rows);
    const gap = 25;
    const w = perRow * pw + (perRow - 1) * gap + 10;
    const d = rows * pd + (rows - 1) * gap + 10;
    const podiumH = n === 1 && F < 20000 ? 2 : pick(r, f.podium);
    const podArea = w * d;
    ground = podArea;
    const towerArea = Math.max(0, F - podArea * podiumH);
    const avg = towerArea / (n * pw * pd);
    // Heights staggered around the average, keeping the total.
    const shares = Array.from({ length: n }, () => 0.75 + r() * 0.5);
    const sum = shares.reduce((a, b) => a + b, 0);
    const podTop = STOREY.ground + (podiumH - 1) * storeyH;
    box(-w / 2, y0, w / 2, y0 + d, 0, podTop);
    let built = podArea * podiumH;
    for (let k = 0; k < n; k++) {
      const row = Math.floor(k / perRow);
      const col = k % perRow;
      const inRow = Math.min(perRow, n - row * perRow);
      const rw = inRow * pw + (inRow - 1) * gap;
      const x = -rw / 2 + col * (pw + gap);
      const y = y0 + 5 + row * (pd + gap);
      const s = clamp(Math.round((avg * shares[k] * n) / sum), f.storeys[0] - podiumH, f.storeys[1] - podiumH);
      box(x, y, x + pw, y + pd, podTop, podTop + s * storeyH, true);
      built += s * pw * pd;
    }
    F = built;
  } else if (form === 'midrise') {
    // A continuous street wall, 20 m deep, its top floors stepped back 3 m; a second wall behind if it is long.
    const s = pick(r, f.storeys);
    const len = F / (20 * s);
    const rows = clamp(Math.ceil(len / 200), 1, 3);
    const w = clamp(len / rows, 30, 200);
    for (let k = 0; k < rows; k++) {
      const y = y0 + k * 40;
      const low = s - 2;
      const lowTop = STOREY.ground + (low - 1) * storeyH;
      box(-w / 2, y, w / 2, y + 20, 0, lowTop);
      box(-w / 2, y + 3, w / 2, y + 20, lowTop, lowTop + 2 * storeyH);
    }
    ground = w * 20 * rows;
    F = w * 20 * s * rows;
  } else if (form === 'lowrise') {
    // Rows of townhouse blocks (36 × 12 m) with lanes between.
    const s = pick(r, f.storeys);
    const blocks = Math.max(1, Math.ceil(F / (36 * 12 * s)));
    const cols = clamp(Math.ceil(Math.sqrt(blocks * 1.5)), 1, 8);
    for (let k = 0; k < blocks; k++) {
      const row = Math.floor(k / cols);
      const col = k % cols;
      const x = -(cols * 36 + (cols - 1) * 6) / 2 + col * 42;
      const y = y0 + row * 24;
      box(x, y, x + 36, y + 12, 0, s * STOREY.homes);
    }
    F = blocks * 36 * 12 * s;
  } else if (form === 'slab') {
    // Office slabs (60 × 20 m) behind a plaza, side by side.
    const per = 60 * 20;
    const n = clamp(Math.ceil(F / (per * 12)), 1, 6);
    const s = clamp(Math.round(F / (n * per)), f.storeys[0], f.storeys[1]);
    const w = n * 60 + (n - 1) * 20;
    for (let k = 0; k < n; k++) {
      const x = -w / 2 + k * 80;
      box(x, y0, x + 60, y0 + 20, 0, STOREY.ground + (s - 1) * STOREY.jobs);
    }
    F = n * per * s;
  } else if (form === 'retail') {
    // One big box behind its parking.
    const s = pick(r, f.storeys);
    const area = F / s;
    const d = clamp(Math.sqrt(area / 2), 20, 120);
    const w = area / d;
    box(-w / 2, y0, w / 2, y0 + d, 0, s * STOREY.ground);
  } else if (form === 'parkschool') {
    // A school along the street, its playing field and park beside it (a flat green part).
    const s = pick(r, f.storeys);
    const w = clamp(F / (s * 25), 40, 110);
    const [pw, pd] = SCHOOL.park;
    const x0 = -(w + 10 + pw) / 2;
    box(x0, y0, x0 + w, y0 + 25, 0, STOREY.ground + (s - 1) * STOREY.jobs);
    box(x0 + w + 10, 3, x0 + w + 10 + pw, 3 + pd, 0, 0.3, false, true);
    F = w * 25 * s;
  } else if (form === 'apartment') {
    // One block, 16 m deep, along the street.
    const s = pick(r, f.storeys);
    const w = clamp(Math.round(F / (s * 16)), 14, 80);
    box(-w / 2, y0, w / 2, y0 + 16, 0, s * STOREY.homes);
    F = w * 16 * s;
  } else if (form === 'mainstreet') {
    // Shops on the ground floor at the sidewalk, flats above, 14 m deep: wide enough for both.
    const s = pick(r, f.storeys);
    const jobsM = jobs * JOB_M2.shops;
    const w = clamp(Math.round(Math.max(jobsM / 14, (homes * f.homeM2) / ((s - 1) * 14))), 8, 60);
    box(-w / 2, y0, w / 2, y0 + 14, 0, STOREY.ground);
    box(-w / 2, y0, w / 2, y0 + 14, STOREY.ground, STOREY.ground + (s - 1) * STOREY.homes);
    ground = w * 14;
    F = w * 14 * s;
  } else if (form === 'campus') {
    // Wings (50 × 15 m) around quads.
    const s = pick(r, f.storeys);
    const n = Math.max(1, Math.ceil(F / (50 * 15 * s)));
    const quads = Math.ceil(n / 4);
    for (let k = 0; k < n; k++) {
      const q = Math.floor(k / 4);
      const side = k % 4;
      const cx = (q - (quads - 1) / 2) * 100;
      const cy = y0 + 40;
      const [x0, yy0, x1, y1] = side === 0 ? [cx - 25, cy - 40, cx + 25, cy - 25] : side === 1 ? [cx + 25, cy - 25, cx + 40, cy + 25]
        : side === 2 ? [cx - 25, cy + 25, cx + 25, cy + 40] : [cx - 40, cy - 25, cx - 25, cy + 25];
      box(x0, yy0, x1, y1, 0, s * STOREY.jobs);
    }
    F = n * 50 * 15 * s;
  }

  // What it holds: a mixed design has shops on its ground floor and homes above.
  const homeM2 = f.homeM2 ?? 90;
  let outHomes = 0;
  let outJobs = 0;
  if (use === 'school') outJobs = Math.round(seats / SCHOOL.perStaff);
  else if (use === 'mixed') {
    outJobs = Math.round(ground / JOB_M2.shops);
    outHomes = Math.round(Math.max(0, F - ground) / homeM2);
  } else if (homeUse) outHomes = Math.round(F / homeM2);
  else outJobs = Math.round(F / JOB_M2[jobUse]);
  const lot = {
    x0: Math.min(...parts.map((p) => p.x0)) - 3, x1: Math.max(...parts.map((p) => p.x1)) + 3,
    y0: 0, y1: Math.max(...parts.map((p) => p.y1)) + 3,
  };
  const height = Math.max(...parts.map((p) => p.top));
  return { form, towers: form === 'towers' ? parts.filter((p) => p.tower).length : 0, parts, lot, height, seats: use === 'school' ? seats : 0,
    floorM2: Math.round(F), homes: outHomes, jobs: outJobs, cost: Math.round((F * f.cost) / 1e6) * 1e6 };
}
