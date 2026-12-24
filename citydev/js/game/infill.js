// Organic infill (SPEC §6.6, M6 stage 9 part 1): each week a few small buildings rise without a contract, in
// zones whose land value has risen near frequent transit: a low-rise apartment, or where the zone has jobs, a
// main-street building with shops below and flats above. Weighted by the rise; zones whose value falls get none.
// They are ordinary developments (developments.js) marked `infill`: they rise and fill like the rest, quietly.

import { INFILL } from './contractdata.js';

// A building on land you cleared (game/demolish.js, a site): homes, somewhere on it that is clear of the others. Resolves to it, or
// null if there is no room left.
export async function buildOnCleared(D, site, nameOf, rng = Math.random, avoid = []) {
  const { kx, ky } = D.zones.hex;
  const rings = site.area ? [site.area] : site.rings;
  const homes = round10(Math.max(20, Math.min(400, (Math.min(4000, site.m2) * 1.8) / 85)));
  for (let t = 0; t < 10; t++) {
    const ring = rings[Math.floor(rng() * rings.length)];
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    const lon = lerp([Math.min(...xs), Math.max(...xs)], rng());
    const lat = lerp([Math.min(...ys), Math.max(...ys)], rng());
    const brief = { use: 'homes', homes, seed: `D${D.next}`, lon, lat };
    const p = await D.plan(brief);
    if (D.clash(p, avoid)) continue;
    const lot = D.hooks.ring(p).slice(0, -1).reduce((a, q, i, l) => [a[0] + q[0] / l.length, a[1] + q[1] / l.length], [0, 0]);
    if (!rings.some((g) => near(lot, g, kx, ky))) continue;
    return D.add({ ...brief, name: `New homes, ${nameOf(site.zone)}`, announceDays: INFILL.announceDays, source: 'Infill', infill: true });
  }
  return null;
}
// Is a point in a ring, or within 15 m of its corners' box (a lot faces the street, so a small one sits a little off)?
function near([lon, lat], ring, kx, ky) {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return lon >= Math.min(...xs) - 15 / kx && lon <= Math.max(...xs) + 15 / kx && lat >= Math.min(...ys) - 15 / ky && lat <= Math.max(...ys) + 15 / ky;
}

const lerp = ([a, b], t) => a + (b - a) * t;
const round10 = (x) => Math.max(10, Math.round(x / 10) * 10);

// This week's infill: started with D.add, resolved to the new developments. nameOf(zone): its neighbourhood; avoid:
// lots to keep off besides the developments' (sites on offer), as rings.
export async function infillWeek(D, L, nameOf, rng = Math.random, avoid = []) {
  if (!L?.access || !L.v) return [];
  const z = D.zones;
  const { kx, ky } = z.hex;
  const busy = new Set(D.list.filter((d) => d.state !== 'open' || d.openDays < INFILL.quietDays).map((d) => d.zone));
  const cands = [];
  for (let i = 0; i < z.lon.length; i++) {
    if (busy.has(i) || z.residents[i] + z.jobsTotal[i] < INFILL.minPeople) continue;
    const rise = L.change(i);
    if (rise >= INFILL.minRise && L.access.frequentM[i] <= INFILL.frequentM) cands.push([i, rise]);
  }
  const out = [];
  for (let n = 0; n < INFILL.perWeek && cands.length; n++) {
    let w = rng() * cands.reduce((a, c) => a + c[1], 0);
    const k = Math.max(0, cands.findIndex((c) => (w -= c[1]) <= 0));
    const [i] = cands.splice(k, 1)[0];
    const main = z.jobsTotal[i] > INFILL.jobsShare * z.residents[i];
    const T = main ? INFILL.mainstreet : INFILL.apartment;
    const brief = { use: main ? 'mixed' : 'homes', form: main ? 'mainstreet' : 'apartment',
      homes: round10(lerp(T.homes, rng())), jobs: main ? round10(lerp(T.jobs, rng())) : 0, seed: `D${D.next}` };
    // A spot in the zone clear of other developments, facing a street of its own and clear of motorways and rail. Its
    // lot is checked too: it moves to the front of the nearest street, where another's may have moved already.
    let spot = null;
    for (let t = 0; t < 8 && !spot; t++) {
      const a = rng() * 2 * Math.PI;
      const r = Math.sqrt(rng()) * INFILL.spreadM;
      const lon = z.lon[i] + (r * Math.cos(a)) / kx;
      const lat = z.lat[i] + (r * Math.sin(a)) / ky;
      if (!D.list.every((d) => Math.hypot((d.lon - lon) * kx, (d.lat - lat) * ky) >= INFILL.spacingM)) continue;
      const f = await D.hooks.fit(lon, lat);
      if (!f.cls || f.highwayM < INFILL.highwayM || f.railM < INFILL.railM) continue;
      if (!D.clash(await D.plan({ ...brief, lon, lat }), avoid)) spot = { lon, lat };
    }
    if (!spot) continue;
    out.push(await D.add({
      ...spot, ...brief,
      name: `${main ? 'Main-street building' : 'Low-rise apartment'}, ${nameOf(i)}`,
      announceDays: INFILL.announceDays, buildDays: Math.round(lerp(INFILL.buildDays, rng())), source: 'Infill', infill: true,
    }));
  }
  return out;
}
