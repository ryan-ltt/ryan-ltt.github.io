// The bike share tool (M7 stage 5, Build → Bike share): every station on the map, coloured by how busy it is. Click a
// street for a new one, a station to change its docks or remove it; the changes are paid for together, on Save.

import { money } from '../game/finance.js';
import { SHARE } from '../game/bikeshare.js';
import { dockSpot, SNAP_DOCK_M } from '../game/streets.js';
import { DOCK_LAYER, setDocks } from '../map/bikeshare.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const n0 = (x) => Math.round(x).toLocaleString('en-CA');
const count = (n, one) => `${n0(n)} ${one}${n === 1 ? '' : 's'}`;
const pct = (x) => `${(100 * x).toFixed(1)}%`;

export class BikeTool {
  // hooks: {share (game/bikeshare.js), available() → dollars, cover(stations) → Promise {homes, jobs}, onSave(changes, price) →
  //   whether it could be paid, onClose()}
  constructor(map, palette, hooks) {
    Object.assign(this, { map, palette, hooks });
    this.draft = null;
    this.shown = false; // (the overlay)
  }

  get active() { return this.draft !== null; }

  open(sel = null) {
    this.draft = { added: [], docksOf: {} };
    this.history = [];
    this.sel = sel;
    this.message = '';
    this.fresh = 0;
    this.was = this.now = null; // who lives and works near a station, before and after the changes
    this.map.getCanvas().style.cursor = 'crosshair';
    this.render();
    this.update();
  }

  close() {
    this.draft = null;
    this.palette.hidden = true;
    this.palette.innerHTML = '';
    this.map.getCanvas().style.cursor = '';
    this.draw();
  }

  // Every station as the changes leave it.
  stations() {
    const { share } = this.hooks;
    const d = this.draft;
    const use = (id) => share.use.get(id) ?? { rides: 0, missed: 0 };
    const out = share.list.map((s) => {
      const n = d?.docksOf[s.id];
      return { ...s, ...use(s.id), docks: n || s.docks, was: s.docks, gone: n === 0, fresh: n > 0 && n !== s.docks, sel: !!d && s.id === this.sel };
    });
    for (const s of d?.added ?? []) out.push({ ...s, rides: 0, missed: 0, fresh: true, isNew: true, sel: s.id === this.sel });
    return out;
  }

  draw() { setDocks(this.map, this.active || this.shown ? this.stations() : null); }

  // The changes so far, as one string (undo).
  snapshot() { this.history.push(JSON.stringify(this.draft)); }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    this.draft = JSON.parse(last);
    this.message = '';
    this.update();
  }

  at(point) {
    const box = [[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]];
    return this.map.queryRenderedFeatures(box, { layers: [DOCK_LAYER] })[0]?.properties.id ?? null;
  }

  click(e) {
    const id = this.at(e.point);
    this.message = '';
    if (id) { this.sel = id; this.update(); return; }
    const spot = dockSpot(e.lngLat.lng, e.lngLat.lat);
    if (!spot) {
      this.message = `Stations stand beside a street (not a highway): click within ${SNAP_DOCK_M} m of one`;
    } else {
      const near = this.stations().find((s) => !s.gone && Math.hypot((s.lon - spot.lon) * 80500, (s.lat - spot.lat) * 111132) < SHARE.apartM);
      if (near) {
        this.message = `${near.name} is within ${SHARE.apartM} m: add docks to it instead`;
        this.sel = near.id;
      } else {
        this.snapshot();
        const s = { id: `new${++this.fresh}`, name: spot.name, lon: spot.lon, lat: spot.lat, docks: SHARE.docks };
        this.draft.added.push(s);
        this.sel = s.id;
      }
    }
    this.update();
  }

  hover(e) {
    if (this.map.isMoving()) return;
    this.map.getCanvas().style.cursor = this.at(e.point) ? 'pointer' : 'crosshair';
  }

  // The selected station's docks (0: removed).
  set(n) {
    const s = this.stations().find((x) => x.id === this.sel);
    if (!s) return;
    this.snapshot();
    const d = this.draft;
    if (s.isNew) {
      if (n) d.added.find((x) => x.id === s.id).docks = n;
      else { d.added = d.added.filter((x) => x.id !== s.id); this.sel = null; }
    } else if (n === s.was) delete d.docksOf[s.id];
    else d.docksOf[s.id] = n;
    this.update();
  }

  render() {
    const pal = this.palette;
    pal.innerHTML = `
      <div class="pal-row"><div class="pal-stats" data-system></div></div>
      <div class="pal-row" data-station hidden></div>
      <div class="pal-row">
        <div class="pal-stats" data-stats></div>
        <div class="actions">
          <button data-act="undo" title="Undo (Ctrl+Z)">Undo</button>
          <button data-act="cancel">Cancel</button>
          <button data-act="save" class="primary">Save</button>
        </div>
      </div>
      <div class="pal-hint"><span class="error" data-error hidden></span><span>Click a street for a new station, or a station
        to change it. The stronger the green, the busier; orange turned riders away for want of a bike or a free dock. People without a
        bike ride between stations within 300 m of each end, or to and from the subway, LRT and GO.</span></div>`;
    pal.hidden = false;
    pal.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = () => ({ undo: () => this.undo(), cancel: () => this.cancel(), save: () => this.save() })[b.dataset.act]();
    });
  }

  update() {
    this.draw();
    this.refresh();
    const list = this.stations().filter((s) => !s.gone);
    const key = JSON.stringify([this.draft.added.map((s) => s.id), Object.keys(this.draft.docksOf).filter((id) => !this.draft.docksOf[id])]);
    if (key === this.coverKey && this.now) return;
    this.coverKey = key;
    this.hooks.cover(list.map((s) => [s.lon, s.lat])).then((c) => {
      if (!this.active) return;
      if (key === '[[],[]]') this.was = c; // (as it is now: the first asked)
      if (this.coverKey !== key) return;
      this.now = c;
      this.refresh();
    });
  }

  refresh() {
    if (!this.active) return;
    const { share } = this.hooks;
    const q = (sel) => this.palette.querySelector(sel);
    const all = this.stations();
    const sum = (f) => all.reduce((t, s) => t + f(s), 0);
    const day = share.useDay ?? 'today';
    q('[data-system]').innerHTML = `<b>Bike share</b> · ${count(share.list.length, 'station')} · ${count(share.docks, 'dock')} · <b>${n0(sum((s) => s.rides) / 2)}</b> rides ${day}${
      sum((s) => s.missed) ? ` · ${n0(sum((s) => s.missed))} turned away` : ''}`;
    // The station picked: its use, docks and removing it.
    const st = q('[data-station]');
    const s = all.find((x) => x.id === this.sel);
    st.hidden = !s;
    if (s) {
      st.innerHTML = `<div class="pal-stats"><b>${esc(s.name)}</b><br>${s.isNew ? 'New station'
        : `${n0(s.rides)} rides out and in ${day}${s.missed ? ` · ${n0(s.missed)} turned away` : ''}`}${s.gone ? ' · to be removed' : ''}</div>
        <div class="actions">${s.gone ? '<button data-to="keep">Keep it</button>' : `
          <button data-to="less" aria-label="${SHARE.step} docks fewer"${s.docks <= SHARE.min ? ' disabled' : ''}>−</button>
          <b class="dock-count">${s.docks} docks</b>
          <button data-to="more" aria-label="${SHARE.step} docks more"${s.docks >= SHARE.max ? ' disabled' : ''}>+</button>
          <button data-to="none" class="danger">Remove</button>`}</div>`;
      const to = { keep: () => s.was, less: () => Math.max(SHARE.min, s.docks - SHARE.step), more: () => Math.min(SHARE.max, s.docks + SHARE.step), none: () => 0 };
      st.querySelectorAll('[data-to]').forEach((b) => { b.onclick = () => this.set(to[b.dataset.to]()); });
    }
    // All the changes: their cost, and who has a station near.
    const p = share.price(this.draft);
    const any = p.opened + p.removed + p.resized > 0;
    const near = !this.now ? '' : this.was && any && (pct(this.was.homes) !== pct(this.now.homes) || pct(this.was.jobs) !== pct(this.now.jobs))
      ? `Within 300 m of a station: ${pct(this.was.homes)} → <b>${pct(this.now.homes)}</b> of residents, ${pct(this.was.jobs)} → <b>${pct(this.now.jobs)}</b> of jobs`
      : `Within 300 m of a station: <b>${pct(this.now.homes)}</b> of residents, <b>${pct(this.now.jobs)}</b> of jobs`;
    const what = [p.opened && `${p.opened} new`, p.resized && `${p.resized} resized`, p.removed && `${p.removed} removed`].filter(Boolean).join(', ');
    q('[data-stats]').innerHTML = `${any ? `${what} · <b>${money(p.cost)}</b> · ${p.year ? `${money(p.year, true)} a year to run` : 'no change in running costs'}<br>` : ''}<span class="soft">${near}</span>`;
    const short = p.cost > this.hooks.available();
    const err = q('[data-error]');
    err.textContent = this.message || (short ? 'Not enough cash and credit for these changes' : '');
    err.hidden = !err.textContent;
    q('[data-act="save"]').disabled = !any || short;
    q('[data-act="undo"]').disabled = !this.history.length;
  }

  save() {
    if (!this.hooks.onSave(this.draft, this.hooks.share.price(this.draft))) { this.refresh(); return; }
    this.close();
    this.hooks.onClose();
  }

  cancel() {
    this.close();
    this.hooks.onClose();
  }
}
