// Car parking by zone (M7 stage 6): the spaces in surface lots (game/parking.js), on the street (the curb data and your street
// plans: map/lanes.js) and in private lots and garages (estimated from jobs). What is left of a zone's and its neighbours'
// spaces, against the start, sets how dear and hard parking is there (sim/travel.js parkingPressure).

const SPACE_M = 7; // of curb a parked car takes
const CURB_USED = 0.5; // the share of a block's curb with room to park: the rest is driveways, hydrants, stops and corners
const RUSH_BAN = 0.5; // a side with parking only outside rush hours counts this much
const PRIVATE = [0.45, 0.35]; // private spaces for each job: this, less the second × how built up the zone is
const FULL_JOBS = 25000;

export class ParkingSupply {
  // jobs0: the zones' jobs at the start, before any development filled.
  constructor(zones, parking, jobs0) {
    this.zones = zones;
    this.nz = zones.lon.length;
    this.size = zones.hex.acrossM / Math.sqrt(3); // a hexagon's side
    this.byHex = new Map(zones.q.map((q, z) => [`${q},${zones.r[z]}`, z]));
    this.near = zones.q.map((q, z) => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]]
      .map(([dq, dr]) => this.byHex.get(`${q + dq},${zones.r[z] + dr}`)).filter((k) => k !== undefined));
    this.lots0 = new Float64Array(this.nz);
    for (const l of parking.lots) { const z = this.zoneAt(...l.centre); if (z !== undefined) this.lots0[z] += l.spaces; }
    this.jobs0 = jobs0;
    this.street0 = null;
  }

  // The zone (undefined: outside the city) a point is in, by its hexagon.
  zoneAt(lon, lat) {
    const { kx, ky } = this.zones.hex;
    const x = lon * kx;
    const y = lat * ky;
    const q = ((Math.sqrt(3) / 3) * x - y / 3) / this.size;
    const r = ((2 / 3) * y) / this.size;
    let [a, b, c] = [Math.round(q), Math.round(r), Math.round(-q - r)];
    const [da, db, dc] = [Math.abs(a - q), Math.abs(b - r), Math.abs(c + q + r)];
    if (da > db && da > dc) a = -b - c; else if (db > dc) b = -a - c;
    return this.byHex.get(`${a},${b}`);
  }

  // Spaces on the street by zone, from a street graph's nodes, edges and curb codes (2 bits a side: 0 none, 1 outside rush hours, 2 parking).
  streetSpaces({ nodes, edges, curb, skip }) {
    const out = new Float64Array(this.nz);
    const side = [0, RUSH_BAN, 1, 1];
    for (let k = 0; k < curb.length; k++) {
      if (!curb[k] || skip[edges.cls[k]]) continue;
      const [a, b] = [edges.a[k], edges.b[k]];
      const z = this.zoneAt((nodes[2 * a] + nodes[2 * b]) / 2e5, (nodes[2 * a + 1] + nodes[2 * b + 1]) / 2e5);
      if (z !== undefined) out[z] += ((side[curb[k] & 3] + side[(curb[k] >> 2) & 3]) * CURB_USED * edges.len[k]) / SPACE_M;
    }
    return out;
  }

  // curbs: map/lanes.js curbs() ({nodes, edges, curb0, curb, skip}); lost: [[lon, lat, spaces]] of the surface lots built on.
  update(curbs, lost) {
    this.street0 ??= this.streetSpaces({ ...curbs, curb: curbs.curb0 });
    this.street = this.streetSpaces(curbs);
    this.lots = this.lots0.slice();
    for (const [lon, lat, n] of lost) { const z = this.zoneAt(lon, lat); if (z !== undefined) this.lots[z] = Math.max(0, this.lots[z] - n); }
    const priv = (jobs, z) => jobs * (PRIVATE[0] - PRIVATE[1] * Math.min(1, this.jobs0[z] / FULL_JOBS));
    this.priv0 = Float64Array.from(this.jobs0, priv);
    this.priv = Float64Array.from(this.zones.jobsTotal, priv);
    const pool = (z, ...parts) => this.near[z].reduce((t, k) => t + parts.reduce((s, p) => s + p[k], 0), 0);
    this.start = Float64Array.from({ length: this.nz }, (_, z) => pool(z, this.lots0, this.street0, this.priv0));
    this.now = Float64Array.from({ length: this.nz }, (_, z) => pool(z, this.lots, this.street, this.priv));
    this.share = Float32Array.from(this.now, (n, z) => (this.start[z] >= 1 ? n / this.start[z] : 1));
    return this.share;
  }
}
