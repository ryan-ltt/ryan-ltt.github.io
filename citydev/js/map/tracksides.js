// Where a line's tracks lie beside its path: for the map (decks.js, lanes.js) and for its trains (sim/worker.js), so the two
// agree. Four tracks are today's two with one more outside each, the platforms between them: a train that stops at all
// stations and an express share an island platform.

export const TRACK_M = 2.1; // each track from its line's middle, where the city's track isn't known (streettrack.json)
const OUTER_M = 6; // an outer track from the one beside it
const NEAR_M = 7; // a track this close beside the path, running along it, is one it could be on
const NEAR_OWN_M = 18; // and of a line with its own tracks (the two tubes of a tunnel lie further apart)
const LEAD_M = 90; // where four tracks begin at a station, the outer ones leave the others this far past it,
const TAPER_M = 70; // over this far
const GRID_M = 50;

export class TrackSides {
  // tracks: streettrack.json's; kx, ky: metres a degree
  constructor(tracks, kx, ky) {
    this.grid = new Map();
    for (const t of tracks ?? []) {
      for (let i = 0; i + 3 < t.c.length; i += 2) {
        const a = [(t.c[i] / 1e5) * kx, (t.c[i + 1] / 1e5) * ky];
        const b = [(t.c[i + 2] / 1e5) * kx, (t.c[i + 3] / 1e5) * ky];
        const seen = new Set();
        const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (GRID_M / 2)) || 1;
        for (let j = 0; j <= n; j++) {
          const p = [a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n];
          const key = `${Math.floor(p[0] / GRID_M)},${Math.floor(p[1] / GRID_M)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (!this.grid.has(key)) this.grid.set(key, []);
          this.grid.get(key).push([a, b, t.lines]);
        }
      }
    }
  }

  // The tracks beside a path at (x, y) metres going (dx, dy): metres to the right of it of the rightmost track each way
  // would take (outbound: the most to the right; back: the most to the left), 0 where there is none. own: a subway, LRT
  // or GO line, only on its own track.
  at(own, x, y, dx, dy) {
    const L = Math.hypot(dx, dy);
    const none = own ? [TRACK_M, -TRACK_M] : [0, 0];
    if (!L) return none;
    const ux = dx / L;
    const uy = dy / L;
    let lo = Infinity;
    let hi = -Infinity;
    const cx = Math.floor(x / GRID_M);
    const cy = Math.floor(y / GRID_M);
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) {
      for (const [a, b, ids] of this.grid.get(`${i},${j}`) ?? []) {
        if (own && !ids?.includes(own)) continue;
        const vx = b[0] - a[0];
        const vy = b[1] - a[1];
        const vl = Math.hypot(vx, vy);
        if (!vl || Math.abs((vx * ux + vy * uy) / vl) < 0.85) continue;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / (vl * vl)));
        const qx = a[0] + vx * t - x;
        const qy = a[1] + vy * t - y;
        if (Math.hypot(qx, qy) > (own ? NEAR_OWN_M : NEAR_M)) continue;
        const lat = qx * uy - qy * ux; // (to the right of the way it goes)
        lo = Math.min(lo, lat);
        hi = Math.max(hi, lat);
      }
    }
    return hi === -Infinity ? none : [hi, lo];
  }
}

// How far outside its line's own tracks the outer ones run at m metres along a path (length long) with four tracks on
// `quad` ([[m0, m1]], from station to station); 0 where there are two. turn: {at: the metres where expresses turn back,
// trainM}: at such an end of a stretch the outer tracks don't join the others, but end past the platform.
export function outerAt(quad, m, length, turn = null) {
  for (const [a, b] of quad ?? []) {
    const [ta, tb] = [a, b].map((e) => !!turn?.at.some((x) => Math.abs(x - e) < 5));
    const tail = turn ? turn.trainM / 2 + 15 : 0;
    if (m < a - (ta ? tail : 0) || m > b + (tb ? tail : 0)) continue;
    const k = Math.min(1, (b - a) / 500); // (a short stretch: sooner)
    const from = (d) => { const f = Math.min(1, Math.max(0, (d - LEAD_M * k) / (TAPER_M * k))); return f * f * (3 - 2 * f); };
    return OUTER_M * Math.min(ta || a <= 1 ? 1 : from(m - a), tb || b >= length - 1 ? 1 : from(b - m)); // (at the line's end they run on)
  }
  return 0;
}
