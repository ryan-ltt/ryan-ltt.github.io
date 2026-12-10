// Seeded randomness (SPEC §11: a save reloads into the same state).

export function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Standard normal (Box-Muller).
export function normal(rng) {
  let u = 0;
  while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

// Running totals of weights, for picking an index in proportion to its weight.
export function cumulative(weights) {
  const cum = new Float64Array(weights.length);
  let t = 0;
  for (let i = 0; i < weights.length; i++) { t += Math.max(0, weights[i]); cum[i] = t; }
  return cum;
}

export function pick(rng, cum, n = cum.length) {
  const total = cum[n - 1];
  if (!(total > 0)) return -1;
  const r = rng() * total;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] > r) hi = mid; else lo = mid + 1;
  }
  return lo;
}
