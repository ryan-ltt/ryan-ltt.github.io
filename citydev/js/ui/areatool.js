// The pricing tool (M7 stage 6, Build → Driving charges): draw an area on the map, corner by corner, and set its congestion
// charge or parking levy.

import { money } from '../game/finance.js';
import { entering, mostYear, PRICING, Pricing, standingOf } from '../game/pricing.js';
import { drawAreas, POINT_LAYER } from '../map/areas.js';
import { CHARGE_HOURS } from '../sim/roads.js';

const n0 = (x) => Math.round(x).toLocaleString('en-CA');
const n100 = (x) => n0(Math.round(x / 100) * 100);
// Downtown: Bathurst to Jarvis, Bloor to the rail corridor.
const DOWNTOWN = [[-79.4022, 43.6389], [-79.4113, 43.6655], [-79.3797, 43.6717], [-79.3712, 43.6490], [-79.3800, 43.6442]];
const NOTES = {
  charge: 'Drivers pay to drive into the area, once a day, whoever they are; those passing through may go round. Drivers & freight take it badly; the community likes it.',
  levy: 'Drivers who park in the area for work pay this a day on top of the parking, and a third of it for a shorter stop. Parking at home is free. Drivers & freight dislike it; the community likes it a little.',
};
export const priceText = (a) => `$${a.price}${a.type === 'charge' ? '' : ' a day'}`;

export class AreaTool {
  // hooks: {pricing (game/pricing.js), available() → dollars, count(ring) → Promise of the worker's areaCount, name(ring) → a place's
  //   name, onSave(area, cost) → whether it could be paid, onClose()}
  constructor(map, palette, hooks) {
    Object.assign(this, { map, palette, hooks });
    this.draft = null;
    map.on('mousedown', POINT_LAYER, (e) => this.grab(e));
  }

  get active() { return this.draft !== null; }

  draw(cursor = null) {
    const list = this.hooks.pricing.list.filter((a) => a.id !== this.draft?.id)
      .map((a) => ({ ...a, label: `${PRICING[a.type].label} ${priceText(a)}` }));
    drawAreas(this.map, list, this.draft, cursor);
  }

  // A new area, or yours with this id.
  open(id = null) {
    const was = id && this.hooks.pricing.get(id);
    this.was = was ?? null;
    this.draft = was ? { ...structuredClone(was), closed: true } : { type: 'charge', ring: [], closed: false, price: PRICING.charge.price, hours: 'days' };
    this.history = [];
    this.count = null;
    this.message = '';
    this.map.getCanvas().style.cursor = 'crosshair';
    this.palette.hidden = false;
    this.update();
  }

  close() {
    this.draft = null;
    this.palette.hidden = true;
    this.palette.innerHTML = '';
    this.map.getCanvas().style.cursor = '';
    this.draw();
  }

  snapshot() { this.history.push(JSON.stringify(this.draft)); }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    this.draft = JSON.parse(last);
    this.message = '';
    this.update();
  }

  pointAt(point) {
    return this.map.queryRenderedFeatures([[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]], { layers: [POINT_LAYER] })[0]?.properties.i ?? -1;
  }

  click(e) {
    const d = this.draft;
    if (d.closed || this.moved) { this.moved = false; return; }
    const i = this.pointAt(e.point);
    this.message = '';
    if (i === 0 && d.ring.length >= 3) { this.finish(); return; }
    if (i >= 0) return;
    this.snapshot();
    d.ring.push([e.lngLat.lng, e.lngLat.lat]);
    this.update();
  }

  finish() {
    if (crosses(this.draft.ring)) { this.message = 'Its sides cross: drag a corner, or undo'; this.update(); return; }
    this.snapshot();
    this.draft.closed = true;
    this.update();
  }

  hover(e) {
    if (this.map.isMoving() || this.dragging) return;
    const i = this.pointAt(e.point);
    const { closed, ring } = this.draft;
    this.map.getCanvas().style.cursor = i === 0 && !closed && ring.length >= 3 ? 'pointer' : i >= 0 ? 'grab' : closed ? '' : 'crosshair';
    if (!closed && ring.length) this.draw([e.lngLat.lng, e.lngLat.lat]);
  }

  // A corner dragged.
  grab(e) {
    if (!this.active) return;
    const i = e.features[0].properties.i;
    const from = e.point;
    e.preventDefault(); // (the map stays put)
    this.dragging = true;
    let begun = false;
    const move = (m) => {
      if (!begun && Math.hypot(m.point.x - from.x, m.point.y - from.y) < 4) return;
      if (!begun) { begun = true; this.snapshot(); }
      this.draft.ring[i] = [m.lngLat.lng, m.lngLat.lat];
      this.draw();
    };
    this.map.on('mousemove', move);
    this.map.once('mouseup', () => {
      this.map.off('mousemove', move);
      this.dragging = false;
      if (!begun || !this.active) return;
      this.moved = !this.draft.closed; // (the click that follows adds no corner)
      setTimeout(() => { this.moved = false; });
      this.message = '';
      this.update();
    });
  }

  update() {
    this.draw();
    const d = this.draft;
    if (d.closed && crosses(d.ring)) this.message = 'Its sides cross: drag a corner, or undo';
    this.render();
    if (!d.closed) { this.count = null; return; }
    const key = JSON.stringify(d.ring);
    if (key === this.countKey && this.count) return;
    this.countKey = key;
    this.hooks.count(d.ring).then((c) => {
      if (!this.active || this.countKey !== key) return;
      this.count = c;
      this.render();
    });
  }

  // The area as it would be saved. (Its reach is measured when it is first drawn, or drawn anew: the charge itself lowers it.)
  area() {
    const { closed, ...d } = this.draft;
    const c = this.count;
    const same = this.was?.type === d.type && JSON.stringify(this.was.ring) === JSON.stringify(d.ring);
    const reach = same ? this.was.reach : d.type === 'levy' ? c.work + c.other : entering(c, 'days') ?? c.jobs * 0.4;
    return { ...d, name: this.was?.name ?? d.name ?? this.hooks.name(d.ring), roads: c.roads, reach, before: same ? this.was.before : c };
  }

  render() {
    const d = this.draft;
    const P = PRICING[d.type];
    const c = d.closed ? this.count : null;
    const btn = (attr, on, label, off = false) => `<button ${attr} class="${on ? 'on' : ''}" aria-pressed="${on}"${off ? ' disabled' : ''}>${label}</button>`;
    let stats = `<span class="soft">${d.ring.length ? 'Click the next corner; click the first one to close it' : 'Click the map for the first corner'}</span>`;
    let short = false;
    let ok = false;
    if (c) {
      const a = this.area();
      const cost = Pricing.cost(a, this.was);
      const most = mostYear(a, c);
      const st = standingOf(a);
      const had = this.was ? standingOf(this.was) : {};
      const change = (who) => { const x = Math.round((st[who] - (had[who] ?? 0)) * 10) / 10; return `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x)}`; };
      const cars = d.type === 'charge' ? entering(c, d.hours) : null;
      short = cost.now > this.hooks.available();
      ok = !crosses(d.ring) && c.zones > 0;
      stats = `<b>${n0(c.residents)}</b> residents, <b>${n0(c.jobs)}</b> jobs · ${
        d.type === 'levy' ? `<b>${n100(c.work)}</b> cars parked for work a weekday, ${n100(c.other)} for shorter stops`
          : cars === null ? 'vehicles driving in are counted over the next weekday' : `<b>${n100(cars)}</b> vehicles driving in at those hours`}<br>
        <b>${money(cost.now)}</b> to set up${c.roads && d.type === 'charge' ? ` (${c.roads} roads in)` : ''}, ${money(cost.year)} a year to run${most ? ` · takes in up to <b>${money(most)}</b> a year, less as people stop driving` : ''}<br>
        <span class="soft">Standing: Drivers & freight ${change('drivers')}, Community groups ${change('community')}</span>`;
    } else if (d.closed) stats = '<span class="soft">Counting…</span>';
    const err = this.message || (short ? 'Not enough cash and credit for it' : c && !c.zones ? 'Too small: it holds no place people go to' : '');
    this.palette.innerHTML = `
      <div class="pal-row">
        <div class="seg plain">${Object.entries(PRICING).map(([k, x]) => btn(`data-type="${k}"`, d.type === k, x.label, !!this.was)).join('')}</div>
        ${d.type === 'charge' ? `<div class="seg plain">${Object.entries(CHARGE_HOURS).map(([k, h]) => btn(`data-hours="${k}" title="${h.note}"`, d.hours === k, h.label)).join('')}</div>` : ''}
        <div class="actions"><button data-price="-1" aria-label="$1 less"${d.price <= P.min ? ' disabled' : ''}>−</button>
          <b class="dock-count">${d.type === 'charge' ? `$${d.price} to drive in` : `$${d.price} a day`}</b>
          <button data-price="1" aria-label="$1 more"${d.price >= P.max ? ' disabled' : ''}>+</button></div>
        ${!d.ring.length ? '<div class="actions"><button data-act="downtown">Use downtown</button></div>' : ''}
      </div>
      <div class="pal-row">
        <div class="pal-stats">${stats}</div>
        <div class="actions">
          <button data-act="undo" title="Undo (Ctrl+Z)"${this.history.length ? '' : ' disabled'}>Undo</button>
          <button data-act="cancel">Cancel</button>
          <button data-act="save" class="primary"${ok && !short ? '' : ' disabled'}>${this.was ? 'Save' : 'Start it'}</button>
        </div>
      </div>
      <div class="pal-hint">${err ? `<span class="error">${err}</span>` : ''}<span>${NOTES[d.type]}${d.closed ? ' Drag a corner to move it.' : ''}</span></div>`;
    const each = (sel, f) => this.palette.querySelectorAll(sel).forEach((b) => { b.onclick = () => f(b.dataset); });
    const set = (x) => { this.snapshot(); Object.assign(this.draft, x); this.update(); };
    each('[data-type]', (b) => { if (b.type !== d.type) set({ type: b.type, price: PRICING[b.type].price }); });
    each('[data-hours]', (b) => { if (b.hours !== d.hours) set({ hours: b.hours }); });
    each('[data-price]', (b) => set({ price: d.price + Number(b.price) }));
    each('[data-act]', (b) => ({ undo: () => this.undo(), cancel: () => this.cancel(), save: () => this.save(),
      downtown: () => { set({ ring: structuredClone(DOWNTOWN), closed: true, name: 'Downtown' }); this.frame(); } })[b.act]());
  }

  // The whole area in view.
  frame() {
    const { ring } = this.draft;
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    this.hooks.fit([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]]);
  }

  save() {
    if (!this.count) return;
    const a = this.area();
    if (!this.hooks.onSave(a, Pricing.cost(a, this.was), this.was)) { this.render(); return; }
    this.close();
    this.hooks.onClose();
  }

  cancel() {
    this.close();
    this.hooks.onClose();
  }
}

// Do any two sides of a ring cross?
function crosses(ring) {
  const n = ring.length;
  const side = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [a, b, c, d] = [ring[i], ring[i + 1], ring[j], ring[(j + 1) % n]];
      if (side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b)) return true;
    }
  }
  return false;
}
