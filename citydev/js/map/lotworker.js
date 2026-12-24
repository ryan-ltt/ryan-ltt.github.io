// Finds the city's buildings under cleared lots, off the main thread, from the building tiles themselves
// (data/toronto/buildings, vector tiles). Asking the map what it draws there instead (queryRenderedFeatures) froze the
// game after each move of the camera in 3D: up to a second with a hundred lots in view.
//
// In: {url, lots: [{key, lon, lat, kx, ky, ux, uy, vx, vy, x0, y0, x1, y1}]}: a lot's frame (developments.js frameOf;
// kx, ky metres a degree) and its rectangle in it. Out: {found: [[key, [building ids]]]}. A building is under a lot
// when most of the corners of one of its pieces are on it.
//
// Or {req, url, take: {ring | line, half, ids}} (buildings to demolish: map/demolish.js buildingsAt). Out: {req, list: [{id, sim
// (the simulation's buildings in it), h, floor (m², all its storeys), m2 (on the ground), rings (its outline)}]}.

const Z = 14; // the tiles' closest zoom (basemap.js): the ones further out leave out sheds
const KEEP = 12; // tiles kept read
const tiles = new Map(); // 'x/y' -> promise of [{id, box, rings (outer ones, [x, y, …] in tile units)}], extent on it

// A varint reader over a slice of a protobuf message; each(message, fn) calls fn(field, reader, wire).
class Reader {
  constructor(b, at = 0, end = b.length) { this.b = b; this.at = at; this.end = end; }
  int() {
    let v = 0;
    let m = 1;
    for (;;) {
      const x = this.b[this.at++];
      v += (x & 127) * m;
      if (x < 128) return v;
      m *= 128;
    }
  }
  sub() { const n = this.int(); const r = new Reader(this.b, this.at, this.at + n); this.at += n; return r; }
  each(fn) {
    while (this.at < this.end) {
      const tag = this.int();
      const wire = tag & 7;
      if (wire === 2) fn(tag >> 3, this.sub());
      else if (wire === 0) fn(tag >> 3, this.int());
      else this.at += wire === 1 ? 8 : 4;
    }
  }
}

// A layer's value (a string or a number), and a feature's property.
function value(v) {
  const q = new Reader(v.b, v.at, v.end);
  const tag = q.int();
  const wire = tag & 7;
  if (wire === 2) { const s = q.sub(); return new TextDecoder().decode(s.b.subarray(s.at, s.end)); }
  if (wire === 5) return new DataView(q.b.buffer, q.b.byteOffset + q.at).getFloat32(0, true);
  if (wire === 1) return new DataView(q.b.buffer, q.b.byteOffset + q.at).getFloat64(0, true);
  const n = q.int();
  return tag >> 3 === 6 ? (n % 2 ? -(n + 1) / 2 : n / 2) : n;
}
function prop(f, key) {
  const k = f.layer.keys.indexOf(key);
  if (k < 0 || !f.tags) return undefined;
  const t = new Reader(f.tags.b, f.tags.at, f.tags.end);
  while (t.at < t.end) { const a = t.int(); const b = t.int(); if (a === k) return value(f.layer.values[b]); }
  return undefined;
}

// A polygon's outer rings: the first, and those that turn the same way.
function outerRings(r) {
  const rings = [];
  let x = 0;
  let y = 0;
  let ring = null;
  while (r.at < r.end) {
    const cmd = r.int();
    const op = cmd & 7;
    if (op === 7) { if (ring) ring.push(ring[0], ring[1]); continue; }
    for (let n = cmd >> 3; n > 0; n--) {
      const dx = r.int();
      const dy = r.int();
      x += dx % 2 ? -(dx + 1) / 2 : dx / 2;
      y += dy % 2 ? -(dy + 1) / 2 : dy / 2;
      if (op === 1) rings.push(ring = []);
      ring.push(x, y);
    }
  }
  const turn = (p) => { let a = 0; for (let i = 0; i + 3 < p.length; i += 2) a += p[i] * p[i + 3] - p[i + 2] * p[i + 1]; return Math.sign(a); };
  return rings.filter((p) => turn(p) === turn(rings[0]));
}

function read(buffer) {
  const out = [];
  out.extent = 4096;
  new Reader(new Uint8Array(buffer)).each((f, layer) => {
    if (f !== 3) return;
    const L = { keys: [], values: [] };
    layer.each((g, v) => {
      if (g === 3) L.keys.push(new TextDecoder().decode(v.b.subarray(v.at, v.end)));
      if (g === 4) L.values.push(v);
      if (g === 5) out.extent = v;
      if (g !== 2) return;
      let id = null;
      let rings = [];
      let tags = null;
      v.each((h, w) => { if (h === 1) id = w; else if (h === 2) tags = new Reader(w.b, w.at, w.end); else if (h === 4) rings = outerRings(w); });
      if (id === null || !rings.length) return;
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (const p of rings) for (let i = 0; i < p.length; i += 2) {
        box[0] = Math.min(box[0], p[i]); box[1] = Math.min(box[1], p[i + 1]);
        box[2] = Math.max(box[2], p[i]); box[3] = Math.max(box[3], p[i + 1]);
      }
      out.push({ id, box, rings, tags, layer: L });
    });
  });
  return out;
}

function tile(url, x, y) {
  const key = `${x}/${y}`;
  const t = tiles.get(key) ?? fetch(`${url}${Z}/${key}.pbf`).then((r) => (r.ok ? r.arrayBuffer().then(read) : [])).catch(() => { tiles.delete(key); return []; });
  tiles.delete(key); // (the last used go last)
  tiles.set(key, t);
  if (tiles.size > KEEP) tiles.delete(tiles.keys().next().value);
  return t;
}

const N = 2 ** Z;
const tx = (lon) => ((lon + 180) / 360) * N;
const ty = (lat) => { const s = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N; };
const lonOf = (x) => (x / N) * 360 - 180;
const latOf = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / N))) * 180) / Math.PI;

async function under(url, l) {
  // The lot's corners in tiles (its frame is turned: u across, v deep, unit vectors in metres east and north).
  const xs = [];
  const ys = [];
  for (const [x, y] of [[l.x0, l.y0], [l.x1, l.y0], [l.x1, l.y1], [l.x0, l.y1]]) {
    xs.push(tx(l.lon + (x * l.ux + y * l.vx) / l.kx));
    ys.push(ty(l.lat + (x * l.uy + y * l.vy) / l.ky));
  }
  const [ax, bx, ay, by] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const ids = new Set();
  for (let i = Math.floor(ax); i <= Math.floor(bx); i++) {
    for (let j = Math.floor(ay); j <= Math.floor(by); j++) {
      const fs = await tile(url, i, j);
      const E = fs.extent;
      for (const { id, box, rings } of fs) {
        if (ids.has(id) || i + box[2] / E < ax || i + box[0] / E > bx || j + box[3] / E < ay || j + box[1] / E > by) continue;
        let on = 0;
        let all = 0;
        for (const p of rings) for (let k = 0; k < p.length; k += 2) {
          const ex = (lonOf(i + p[k] / E) - l.lon) * l.kx;
          const ey = (latOf(j + p[k + 1] / E) - l.lat) * l.ky;
          const x = ex * l.ux + ey * l.uy;
          const y = ex * l.vx + ey * l.vy;
          all++;
          if (x >= l.x0 && x <= l.x1 && y >= l.y0 && y <= l.y1 && (!l.poly || inRing(x, y, l.poly))) on++;
        }
        if (on / all > 0.5) ids.add(id);
      }
    }
  }
  return [...ids];
}

const inRing = (x, y, P) => {
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > y) !== (P[j][1] > y) && x < ((P[j][0] - P[i][0]) * (y - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) c = !c;
  return c;
};
const toSeg = (x, y, a, b) => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
};
// A ring ([x, y, …] in tile units) cut to its own tile: tiles carry a margin, so a building on the edge is in both.
function clip(p, E) {
  let q = [];
  for (let k = 0; k < p.length; k += 2) q.push([p[k], p[k + 1]]);
  for (const [a, s, at] of [[0, 1, 0], [0, -1, -E], [1, 1, 0], [1, -1, -E]]) { // (kept: s × coordinate ≥ at)
    const cut = [];
    q.forEach((v, i) => {
      const w = q[(i + 1) % q.length];
      const [dv, dw] = [v[a] * s - at, w[a] * s - at];
      if (dv >= 0) cut.push(v);
      if ((dv >= 0) !== (dw >= 0)) { const t = dv / (dv - dw); cut.push([v[0] + (w[0] - v[0]) * t, v[1] + (w[1] - v[1]) * t]); }
    });
    q = cut;
  }
  return q;
}

async function take(url, { ring, line, half, ids }) {
  const at = ring ?? line;
  const [lon, lat] = at[0];
  const kx = 111320 * Math.cos((lat * Math.PI) / 180);
  const ky = 111132;
  const P = at.map((p) => [(p[0] - lon) * kx, (p[1] - lat) * ky]);
  const xs = at.map((p) => p[0]);
  const ys = at.map((p) => p[1]);
  const [ax, bx] = [tx(Math.min(...xs) - half / kx), tx(Math.max(...xs) + half / kx)];
  const [ay, by] = [ty(Math.max(...ys) + half / ky), ty(Math.min(...ys) - half / ky)];
  const want = ids && new Set(ids);
  const found = new Map();
  for (let i = Math.floor(ax); i <= Math.floor(bx); i++) {
    for (let j = Math.floor(ay); j <= Math.floor(by); j++) {
      const fs = await tile(url, i, j);
      const E = fs.extent;
      for (const f of fs) {
        const { id, box } = f;
        if ((want && !want.has(id)) || i + box[2] / E < ax || i + box[0] / E > bx || j + box[3] / E < ay || j + box[1] / E > by) continue;
        const parts = f.rings.map((p) => clip(p, E)).filter((p) => p.length > 2);
        if (!parts.length) continue;
        const b = found.get(id) ?? { id, sim: new Set(), h: 0, floor: 0, m2: 0, rings: [], hit: false };
        found.set(id, b);
        const h = Number(prop(f, 'h')) || 0;
        b.h = Math.max(b.h, h);
        for (const s of String(prop(f, 's') ?? '').split(',')) if (s !== '') b.sim.add(Number(s));
        for (const p of parts) {
          const m = p.map(([x, y]) => [(lonOf(i + x / E) - lon) * kx, (latOf(j + y / E) - lat) * ky]);
          let area = 0;
          m.forEach((q, k) => { const n = m[(k + 1) % m.length]; area += q[0] * n[1] - n[0] * q[1]; });
          b.m2 += Math.abs(area) / 2;
          b.floor += (Math.abs(area) / 2) * Math.max(1, Math.round(h / 3.3));
          b.rings.push(m.map(([x, y]) => [+(lon + x / kx).toFixed(6), +(lat + y / ky).toFixed(6)]));
          if (ring && m.filter((q) => inRing(q[0], q[1], P)).length > m.length / 2) b.hit = true;
          if (line && !b.hit) {
            for (let s = 1; s < P.length && !b.hit; s++) {
              b.hit = m.some((q) => toSeg(q[0], q[1], P[s - 1], P[s]) <= half);
              const n = Math.max(1, Math.ceil(Math.hypot(P[s][0] - P[s - 1][0], P[s][1] - P[s - 1][1]) / 3)); // (or it runs right through)
              for (let k = 0; k <= n && !b.hit; k++) b.hit = inRing(P[s - 1][0] + ((P[s][0] - P[s - 1][0]) * k) / n, P[s - 1][1] + ((P[s][1] - P[s - 1][1]) * k) / n, m);
            }
          }
        }
      }
    }
  }
  return [...found.values()].filter((b) => want || b.hit)
    .map((b) => ({ id: b.id, sim: [...b.sim], h: b.h, floor: Math.round(b.floor), m2: Math.round(b.m2), rings: b.rings }));
}

onmessage = async ({ data: { url, lots, req, take: t } }) => {
  if (t) { postMessage({ req, list: await take(url, t) }); return; }
  // (lots in the same tile one after the other, so each tile is read once)
  const order = [...lots].sort((a, b) => Math.floor(tx(a.lon)) - Math.floor(tx(b.lon)) || ty(a.lat) - ty(b.lat));
  const found = [];
  for (const l of order) found.push([l.key, await under(url, l)]);
  postMessage({ found });
};
