// Every finished trip of the day, for contracts (SPEC §7.3: people are counted by their actual trips). One row per
// agent trip (K real people): where from and to (zones; −1 outside the city), mode, purpose, the hour it started
// and how long it took door to door, in minutes. The worker posts the day's rows at midnight ('trips') and starts
// again; the game measures contracts from them (js/game/contracts.js).

export class TripLog {
  constructor(cap = 1 << 16) {
    this.n = 0;
    this.alloc(cap);
  }

  alloc(cap) {
    const old = this.n ? this : null;
    const from = new Int16Array(cap);
    const to = new Int16Array(cap);
    const mode = new Uint8Array(cap);
    const purpose = new Uint8Array(cap);
    const hour = new Uint8Array(cap);
    const min = new Uint16Array(cap);
    if (old) {
      from.set(old.from.subarray(0, this.n));
      to.set(old.to.subarray(0, this.n));
      mode.set(old.mode.subarray(0, this.n));
      purpose.set(old.purpose.subarray(0, this.n));
      hour.set(old.hour.subarray(0, this.n));
      min.set(old.min.subarray(0, this.n));
    }
    Object.assign(this, { from, to, mode, purpose, hour, min });
  }

  add(from, to, mode, purpose, startMinute, minutes) {
    if (this.n === this.from.length) this.alloc(this.n * 2);
    const i = this.n++;
    this.from[i] = from;
    this.to[i] = to;
    this.mode[i] = mode;
    this.purpose[i] = purpose;
    this.hour[i] = Math.floor(startMinute / 60) % 24;
    this.min[i] = Math.min(65535, Math.round(minutes));
  }

  // Rows saved earlier in the day (a reload mid-day: main.js), added as they were.
  append(t) {
    while (this.n + t.n > this.from.length) this.alloc(this.from.length * 2);
    for (const k of ['from', 'to', 'mode', 'purpose', 'hour', 'min']) this[k].set(t[k].subarray(0, t.n), this.n);
    this.n += t.n;
  }

  // The day's rows from row `start` on, copied (saved with the game), the log kept.
  copy(start = 0) {
    const n = this.n;
    return { start, n: n - start, from: this.from.slice(start, n), to: this.to.slice(start, n), mode: this.mode.slice(start, n),
      purpose: this.purpose.slice(start, n), hour: this.hour.slice(start, n), min: this.min.slice(start, n) };
  }

  // The day's rows as their own arrays (to transfer), and a fresh log at the same size.
  take() {
    const n = this.n;
    const out = { n, from: this.from.slice(0, n), to: this.to.slice(0, n), mode: this.mode.slice(0, n),
      purpose: this.purpose.slice(0, n), hour: this.hour.slice(0, n), min: this.min.slice(0, n) };
    this.n = 0;
    return out;
  }
}
