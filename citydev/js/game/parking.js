// Surface parking lots (data/toronto/parking.json, pipeline/parking.py): development sites, and the car parking a
// development takes away (recorded on it for M7's drivers). Player's ask 2026-12-19.
import { lotArea } from './shapes.js';

const CELL = 0.01; // degrees: the lookup grid
const M_LAT = 110540;
const M2_PER_SPACE = 25; // a space and its share of the aisles (pipeline/parking.py)

// The spaces a development on a parking lot takes: those under its own lot (a design's lot, metres), at most the lot's.
export function spacesLost(spaces, lot) {
  return Math.min(spaces, Math.round(lotArea(lot) / M2_PER_SPACE));
}

export class Parking {
  constructor(json) {
    this.lots = json.lots.map(([id, spaces, areaM2, flat]) => {
      const ring = [];
      let x = flat[0];
      let y = flat[1];
      ring.push([x / 1e5, y / 1e5]);
      for (let i = 2; i < flat.length; i += 2) ring.push([(x += flat[i]) / 1e5, (y += flat[i + 1]) / 1e5]);
      // Its centre: the area-weighted centroid, or the middle of its box when that falls outside it (an L-shaped lot).
      let a = 0, cx = 0, cy = 0;
      for (let i = 1; i < ring.length; i++) {
        const [x0, y0] = ring[i - 1];
        const [x1, y1] = ring[i];
        const f = x0 * y1 - x1 * y0;
        a += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f;
      }
      const lons = ring.map((p) => p[0]);
      const lats = ring.map((p) => p[1]);
      const box = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
      const lot = { id, spaces, areaM2, ring, box, centre: a ? [cx / (3 * a), cy / (3 * a)] : [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] };
      if (!inside(lot.centre, ring)) lot.centre = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
      return lot;
    });
    this.grid = new Map();
    for (const lot of this.lots) {
      for (let i = Math.floor(lot.box[0] / CELL); i <= Math.floor(lot.box[2] / CELL); i++) {
        for (let j = Math.floor(lot.box[1] / CELL); j <= Math.floor(lot.box[3] / CELL); j++) {
          const k = `${i},${j}`;
          if (!this.grid.has(k)) this.grid.set(k, []);
          this.grid.get(k).push(lot);
        }
      }
    }
  }

  // The lot a point is on, or null.
  at(lon, lat) {
    const p = [lon, lat];
    return (this.grid.get(`${Math.floor(lon / CELL)},${Math.floor(lat / CELL)}`) ?? []).find((l) =>
      lon >= l.box[0] && lon <= l.box[2] && lat >= l.box[1] && lat <= l.box[3] && inside(p, l.ring)) ?? null;
  }

  // The biggest lot of at least minM2 whose centre is within maxM of a point, or null (a developer's site).
  near(lon, lat, maxM, minM2) {
    const kx = M_LAT * Math.cos((lat * Math.PI) / 180);
    const r = Math.ceil(maxM / (kx * CELL));
    const seen = new Set();
    let best = null;
    for (let i = -r; i <= r; i++) {
      for (let j = -r; j <= r; j++) {
        for (const l of this.grid.get(`${Math.floor(lon / CELL) + i},${Math.floor(lat / CELL) + j}`) ?? []) {
          if (seen.has(l) || l.areaM2 < minM2) continue;
          seen.add(l);
          if (Math.hypot((l.centre[0] - lon) * kx, (l.centre[1] - lat) * M_LAT) <= maxM && (!best || l.areaM2 > best.areaM2)) best = l;
        }
      }
    }
    return best;
  }

  geojson() {
    return { type: 'FeatureCollection', features: this.lots.map((l) => ({ type: 'Feature', properties: { id: l.id, spaces: l.spaces },
      geometry: { type: 'Polygon', coordinates: [l.ring] } })) };
  }
}

function inside([x, y], ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
