// People getting on (+n, green) and off (−n, red) at stops as vehicles call there, floating up from the platform
// and fading (SPEC §9.2). The worker sends the calls in view with each frame, zoomed in, one entry per platform
// (a line at a stop; worker stopCalls). Each label starts with a dot in its line's colour. A transfer station's
// platforms each get their own label, stacked so they don't cover each other.

const LIFE_MS = 1600;
const MAX_LIVE = 120;
const STACK_PX = 14;

const count = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(Math.round(n)));

export class CallLabels {
  constructor(map) {
    this.map = map;
    this.el = document.createElement('div');
    this.el.className = 'call-labels';
    map.getContainer().append(this.el);
    this.live = new Map(); // "lon,lat" (a platform) -> {el, ll, until, stop, slot}
    map.on('move', () => this.place());
  }

  // calls: [lon, lat, on, off, colour 0xRRGGBB, stop] per platform (real people).
  show(calls) {
    const now = performance.now();
    for (const [key, l] of this.live) { // the oldest first: drop the expired
      if (l.until > now) break;
      l.el.remove();
      this.live.delete(key);
    }
    for (let i = 0; i < calls.length; i += 6) {
      const on = calls[i + 2];
      const off = calls[i + 3];
      if (on < 1 && off < 1) continue;
      const key = `${calls[i]},${calls[i + 1]}`;
      const stop = calls[i + 5];
      const old = this.live.get(key);
      old?.el.remove(); // a new call at the same platform replaces the last one, in its place in the stack
      this.live.delete(key);
      // The lowest free place in the stack of this station's labels.
      let slot = old?.slot ?? 0;
      if (!old) {
        const used = new Set([...this.live.values()].filter((l) => l.stop === stop).map((l) => l.slot));
        while (used.has(slot)) slot++;
      }
      const el = document.createElement('div');
      el.className = 'call';
      const colour = `#${Math.round(calls[i + 4]).toString(16).padStart(6, '0')}`;
      el.innerHTML = `<span style="margin-top:${-7 - slot * STACK_PX}px"><i style="background:${colour}"></i>${on >= 1 ? `<b class="on">+${count(on)}</b>` : ''}${off >= 1 ? `<b class="off">−${count(off)}</b>` : ''}</span>`;
      this.el.append(el);
      const l = { el, ll: [calls[i], calls[i + 1]], until: now + LIFE_MS, stop, slot };
      this.live.set(key, l);
      this.placeOne(l);
    }
    while (this.live.size > MAX_LIVE) { // over the cap: the oldest go
      const [key, l] = this.live.entries().next().value;
      l.el.remove();
      this.live.delete(key);
    }
  }

  placeOne(l) {
    const p = this.map.project(l.ll);
    l.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
  }

  place() {
    for (const l of this.live.values()) this.placeOne(l);
  }

  clear() {
    for (const l of this.live.values()) l.el.remove();
    this.live.clear();
  }
}
