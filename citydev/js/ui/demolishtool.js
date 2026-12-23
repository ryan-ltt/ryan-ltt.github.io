// The demolish tool (M7 stage 7, Build → Demolish): click buildings, or draw an area to take everything in it, and choose what
// their land becomes.

import { buildingPrice, DEMOLISH, demolishDays, demolishStanding, inTheWay } from '../game/demolish.js';
import { money } from '../game/finance.js';
import { drawAreas, POINT_LAYER } from '../map/areas.js';
import { buildingsAt, drawPicks } from '../map/demolish.js';

const LANDS = [['green', 'Green space', 'People like it, and spend time there'], ['clear', 'Cleared land', 'Developers can build on it']];
const m2Of = (ring) => {
  const k = 111320 * Math.cos((ring[0][1] * Math.PI) / 180);
  return Math.abs(ring.reduce((a, p, i) => { const q = ring[(i + 1) % ring.length]; return a + (p[0] - ring[0][0]) * (q[1] - ring[0][1]) - (q[0] - ring[0][0]) * (p[1] - ring[0][1]); }, 0) / 2) * k * 111132;
};

export class DemolishTool {
  // hooks: {pick(point) → {bld: a building on the map} | {dev: a development} | null, free(building id) → may it still be bought,
  //   devsIn(ring) → developments ([{id, name, rings, m2, cost, blocked: why not}]), dev(id) → one, count({sim, devs, ring}) → Promise of
  //   {res, jobs}, available() → dollars, onSave(demolition) → whether it could be paid, onClose()}
  constructor(map, palette, hooks) {
    Object.assign(this, { map, palette, hooks });
    this.draft = null;
  }

  get active() { return this.draft !== null; }

  open(first = null) {
    this.draft = { mode: 'click', land: 'green', items: [], area: null, ring: [] };
    this.history = [];
    this.people = null;
    this.message = '';
    this.palette.hidden = false;
    this.map.getCanvas().style.cursor = 'crosshair';
    this.update();
    if (first) this.toggle(first);
  }

  close() {
    this.draft = null;
    this.palette.hidden = true;
    this.palette.innerHTML = '';
    this.map.getCanvas().style.cursor = '';
    drawPicks(this.map, []);
  }

  cancel() { this.close(); this.hooks.onClose(); }

  set(x) { this.history.push(JSON.stringify(this.draft)); Object.assign(this.draft, x); this.message = ''; this.update(); }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    this.draft = JSON.parse(last);
    this.message = '';
    this.update();
  }

  say(text) { this.message = text; this.render(); }

  click(e) {
    const d = this.draft;
    if (d.mode === 'click') { const h = this.hooks.pick(e.point); if (h) this.toggle(h); return; }
    if (d.ring.length >= 3 && this.map.queryRenderedFeatures([[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]], { layers: [POINT_LAYER] })[0]?.properties.i === 0) { this.take(); return; }
    this.set({ ring: [...d.ring, [e.lngLat.lng, e.lngLat.lat]] });
  }

  hover(e) {
    if (this.draft.ring.length && !this.map.isMoving()) drawAreas(this.map, [], { type: 'charge', ring: this.draft.ring }, [e.lngLat.lng, e.lngLat.lat]);
  }

  // One building, picked or put back.
  async toggle({ bld, dev }) {
    const key = dev ?? bld.id;
    const { items } = this.draft;
    if (items.some((x) => x.id === key)) { this.set({ items: items.filter((x) => x.id !== key), area: null }); return; }
    if (dev) {
      const v = this.hooks.dev(dev);
      if (v.blocked) { this.say(v.blocked); return; }
      this.set({ items: [...items, { ...v, isDev: true }] });
      return;
    }
    const c = bld.geometry.coordinates.flat(bld.geometry.type === 'MultiPolygon' ? 2 : 1);
    const [xs, ys] = [c.map((p) => p[0]), c.map((p) => p[1])];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const [b] = await buildingsAt({ ring: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], ids: [bld.id] });
    if (!b || !this.active || this.draft.items.some((x) => x.id === b.id)) return;
    this.set({ items: [...this.draft.items, { ...b, cost: buildingPrice(b.floor) }] });
  }

  // Everything in the area drawn.
  async take() {
    const { ring } = this.draft;
    const found = (await buildingsAt({ ring })).filter((b) => this.hooks.free(b.id));
    if (!this.active || this.draft.ring !== ring) return;
    const devs = this.hooks.devsIn(ring);
    const items = this.draft.items.slice();
    for (const b of [...found.map((x) => ({ ...x, cost: buildingPrice(x.floor) })), ...devs.filter((v) => !v.blocked).map((v) => ({ ...v, isDev: true }))]) if (!items.some((x) => x.id === b.id)) items.push(b);
    const only = !this.draft.items.length; // (its land is the area itself, not just the lots)
    this.set({ items, ring: [], area: only && items.length ? ring : null, mode: 'click' });
    const no = devs.find((v) => v.blocked);
    if (no) this.say(no.blocked); else if (!items.length) this.say('No buildings in there');
  }

  // What would be demolished, as the game keeps it (game/demolish.js).
  plan() {
    const { items, area, land } = this.draft;
    const rings = items.flatMap((x) => x.rings);
    const all = area ?? rings.flat();
    const under = items.reduce((a, x) => a + x.m2, 0);
    return { bld: items.filter((x) => !x.isDev).map((x) => x.id), sim: items.flatMap((x) => x.sim ?? []), devs: items.filter((x) => x.isDev).map((x) => x.id), rings,
      ...(area ? { area } : {}), land, n: items.length, name: items.length === 1 ? items[0].name ?? '' : '',
      lon: all.reduce((a, p) => a + p[0] / all.length, 0), lat: all.reduce((a, p) => a + p[1] / all.length, 0),
      m2: Math.round(area ? Math.min(m2Of(area), under * DEMOLISH.yard) : under), cost: items.reduce((a, x) => a + x.cost, 0), days: demolishDays(items.length), ...this.people };
  }

  update() {
    const d = this.draft;
    drawPicks(this.map, d.items.flatMap((x) => x.rings));
    drawAreas(this.map, [], d.ring.length ? { type: 'charge', ring: d.ring } : d.area ? { type: 'charge', ring: d.area, closed: true } : null);
    const key = d.items.map((x) => x.id).join();
    if (key !== this.key) {
      this.key = key;
      this.people = null;
      if (d.items.length) {
        const p = this.plan();
        this.hooks.count({ sim: p.sim, devs: p.devs, ring: p.area }).then(({ res, jobs }) => { if (this.active && this.key === key) { this.people = { res, jobs }; this.render(); } });
      }
    }
    this.render();
  }

  render() {
    const d = this.draft;
    const p = d.items.length ? this.plan() : null;
    const short = p && p.cost > this.hooks.available();
    const st = p && this.people && demolishStanding(p);
    const pm = (x) => `${x > 0 ? '+' : '−'}${Math.abs(x)}`;
    const seg = (key, list) => `<div class="seg plain">${list.map(([v, label, title]) =>
      `<button data-${key}="${v}" class="${d[key] === v ? 'on' : ''}" aria-pressed="${d[key] === v}"${title ? ` title="${title}"` : ''}>${label}</button>`).join('')}</div>`;
    const standing = st && [st.community && `Community ${pm(st.community)}`, st.employers && `Employers ${pm(st.employers)}`].filter(Boolean).join(', ');
    this.palette.innerHTML = `
      <div class="pal-row">${seg('mode', [['click', 'Click buildings'], ['draw', 'Draw an area']])}${seg('land', LANDS)}</div>
      <div class="pal-row">
        <div class="pal-stats">${!p ? `<span class="soft">${d.mode === 'click' ? 'Click a building' : d.ring.length ? 'Click the first corner to close the area' : 'Click the first corner'}</span>`
    : `<b>${st ? inTheWay(p) : `${p.n} building${p.n === 1 ? '' : 's'}, counting people…`}</b><br><b>${money(p.cost)}</b> · ${p.days} days${standing ? ` · <span class="soft">${standing}</span>` : ''}`}</div>
        <div class="actions">
          <button data-act="undo" title="Undo (Ctrl+Z)"${this.history.length ? '' : ' disabled'}>Undo</button>
          <button data-act="cancel">Cancel</button>
          <button data-act="save" class="primary"${p && st && !short ? '' : ' disabled'}>Demolish</button>
        </div>
      </div>
      ${this.message || short ? `<div class="pal-hint"><span class="error">${this.message || 'Not enough cash and credit for it'}</span></div>` : ''}`;
    const each = (sel, f) => this.palette.querySelectorAll(sel).forEach((b) => { b.onclick = () => f(b.dataset); });
    each('[data-mode]', (b) => this.set({ mode: b.mode, ring: [] }));
    each('[data-land]', (b) => this.set({ land: b.land }));
    each('[data-act]', (b) => ({ undo: () => this.undo(), cancel: () => this.cancel(), save: () => this.save() })[b.act]());
  }

  save() {
    if (!this.people || !this.draft.items.length) return;
    if (!this.hooks.onSave(this.plan())) { this.render(); return; }
    this.close();
    this.hooks.onClose();
  }
}
