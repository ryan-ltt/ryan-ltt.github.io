// Finds the city's buildings under cleared lots, off the main thread, from the building tiles themselves
// (data/toronto/buildings, vector tiles). Asking the map what it draws there instead (queryRenderedFeatures) froze the
// game after each move of the camera in 3D: up to a second with a hundred lots in view.
//
// In: {url, lots: [{key, lon, lat, kx, ky, ux, uy, vx, vy, x0, y0, x1, y1}]}: a lot's frame (developments.js frameOf;
// kx, ky metres a degree) and its rectangle in it. Out: {found: [[key, [building ids]]]}. A building is under a lot
// when most of the corners of one of its pieces are on it.

const Z = 13; // the tiles' closest zoom (basemap.js)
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
    layer.each((g, v) => {
      if (g === 5) out.extent = v;
      if (g !== 2) return;
      let id = null;
      let rings = [];
      v.each((h, w) => { if (h === 1) id = w; else if (h === 4) rings = outerRings(w); });
      if (id === null || !rings.length) return;
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (const p of rings) for (let i = 0; i < p.length; i += 2) {
        box[0] = Math.min(box[0], p[i]); box[1] = Math.min(box[1], p[i + 1]);
        box[2] = Math.max(box[2], p[i]); box[3] = Math.max(box[3], p[i + 1]);
      }
      out.push({ id, box, rings });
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
          if (x >= l.x0 && x <= l.x1 && y >= l.y0 && y <= l.y1) on++;
        }
        if (on / all > 0.5) ids.add(id);
      }
    }
  }
  return [...ids];
}

onmessage = async ({ data: { url, lots } }) => {
  // (lots in the same tile one after the other, so each tile is read once)
  const order = [...lots].sort((a, b) => Math.floor(tx(a.lon)) - Math.floor(tx(b.lon)) || ty(a.lat) - ty(b.lat));
  const found = [];
  for (const l of order) found.push([l.key, await under(url, l)]);
  postMessage({ found });
};
