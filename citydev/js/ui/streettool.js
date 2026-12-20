// The street tool (SPEC §6.7, M7 stage 1): draw a street as a plan, then build it from its panel like a rail line.
// Click the map to add a point (a point within 30 m of a junction joins it); drag a point to move it, right-click
// to remove it, click the street to add a point there. A street must join another at one end at least, and crossing a
// street needs a point where they meet (a junction).

import { evaluateStreet, STREET_KINDS, SNAP_M } from '../game/streets.js';
import { setStreetDraft, STREET_DRAFT_LINE } from '../map/streets.js';
import { money } from '../game/finance.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const HISTORY = 50;
const days = (d) => `${Math.round(d)} days`;
export const streetName = (p) => p.name || `New street ${p.ref}`;
export const streetChip = () => '<span class="chip street-chip" aria-hidden="true"></span>';

// What a street plan costs, as rows.
export function streetRows(p, ev) {
  const K = STREET_KINDS[p.type];
  return [
    ['Kind', K.label],
    ['Length', `${ev.lengthKm.toFixed(2)} km`],
    ['Joins', `${ev.joined} of ${ev.ll.length} points at a junction`],
    ['Cost', `<b>${money(ev.cost)}</b> (${money(K.perKm)} a km)`],
    ['Build time', `about ${days(ev.days)}`],
  ];
}

export class StreetEditor {
  // hooks: {opened() → your open streets (plans), onSave(plan), onDelete(id), onClose(), team(cost, days) → html}
  constructor(map, palette, hooks) {
    Object.assign(this, { map, palette, hooks });
    this.draft = null;
    this.markers = [];
    this.history = [];
  }

  get active() { return this.draft !== null; }

  open(plan, isNew) {
    this.close();
    this.isNew = isNew;
    this.draft = structuredClone(plan);
    this.history = [];
    this.map.getCanvas().style.cursor = 'crosshair';
    this.renderPanel();
    this.renderMarkers();
    this.update();
  }

  close() {
    for (const m of this.markers) m.remove();
    this.markers = [];
    this.draft = null;
    this.palette.hidden = true;
    this.palette.innerHTML = '';
    setStreetDraft(this.map, null);
    this.map.getCanvas().style.cursor = '';
  }

  snapshot() {
    this.history.push(JSON.stringify(this.draft.points));
    if (this.history.length > HISTORY) this.history.shift();
  }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    this.draft.points = JSON.parse(last);
    this.renderMarkers();
    this.update();
  }

  update() {
    this.ev = evaluateStreet(this.draft, this.hooks.opened());
    setStreetDraft(this.map, this.ev);
    this.refresh();
  }

  renderMarkers() {
    for (const m of this.markers) m.remove();
    const d = this.draft;
    this.markers = d.points.map(([lon, lat], i) => {
      const el = document.createElement('div');
      el.className = 'waypoint street-point';
      el.title = 'Drag to move · right-click to remove';
      const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([lon, lat]).addTo(this.map);
      mk.on('dragstart', () => this.snapshot());
      mk.on('drag', () => { const p = mk.getLngLat(); d.points[i] = [+p.lng.toFixed(6), +p.lat.toFixed(6)]; this.update(); });
      // Let go near a junction: the point moves onto it.
      mk.on('dragend', () => { mk.setLngLat(this.ev.ll[i]); });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.snapshot();
        d.points.splice(i, 1);
        this.renderMarkers();
        this.update();
      });
      el.addEventListener('click', (e) => e.stopPropagation());
      return mk;
    });
  }

  click(e) {
    const d = this.draft;
    const p = [+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)];
    this.snapshot();
    // On the street: a point between the two it falls between; else one more at the end.
    const box = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
    const onLine = d.points.length >= 2 && this.map.queryRenderedFeatures(box, { layers: [STREET_DRAFT_LINE] }).length;
    if (onLine) {
      let best = 0;
      let bd = Infinity;
      for (let i = 1; i < d.points.length; i++) {
        const dd = distToSeg(p, d.points[i - 1], d.points[i]);
        if (dd < bd) { bd = dd; best = i; }
      }
      d.points.splice(best, 0, p);
    } else d.points.push(p);
    this.renderMarkers();
    this.update();
  }

  hover() { this.map.getCanvas().style.cursor = 'crosshair'; }

  renderPanel() {
    const d = this.draft;
    const pal = this.palette;
    pal.innerHTML = `
      <div class="pal-row">
        <input class="route-name" value="${esc(d.name)}" placeholder="${esc(streetName(d))}" aria-label="Street name">
        <div class="seg plain" role="group" aria-label="Kind of street">${Object.entries(STREET_KINDS).map(([k, K]) =>
          `<button data-type="${k}"${d.type === k ? ' class="on"' : ''}>${K.label}</button>`).join('')}</div>
        <button class="pal-btn" data-act="details" aria-expanded="false">Details</button>
      </div>
      <div class="pal-row">
        <div class="pal-stats" data-stats></div>
        <div class="actions">
          ${this.isNew ? '' : '<button data-act="delete" class="danger">Delete</button>'}
          <button data-act="undo" title="Undo (Ctrl+Z)">Undo</button>
          <button data-act="cancel">Cancel</button>
          <button data-act="save" class="primary">Save plan</button>
        </div>
      </div>
      <div class="pal-hint"><span class="error" data-error hidden></span><span data-hint>Click the map to lay the street.
        A point within ${SNAP_M} m of a junction joins it (filled). Drag a point to move it, right-click to remove it,
        click the street to add one there.</span></div>
      <div class="popover" data-details hidden><dl class="plan-rows" data-rows></dl>
        <div class="pal-note" data-note></div></div>`;
    pal.hidden = false;
    const q = (sel) => pal.querySelector(sel);
    q('.route-name').oninput = (e) => { d.name = e.target.value.trim(); };
    q('.route-name').onkeydown = (e) => e.stopPropagation();
    pal.querySelectorAll('[data-type]').forEach((b) => {
      b.onclick = () => {
        d.type = b.dataset.type;
        pal.querySelectorAll('[data-type]').forEach((x) => x.classList.toggle('on', x === b));
        this.update();
      };
    });
    const details = (open) => {
      q('[data-details]').hidden = !open;
      q('[data-act="details"]').setAttribute('aria-expanded', String(open));
    };
    pal.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = () => ({ save: () => this.save(), cancel: () => this.cancel(), undo: () => this.undo(),
        delete: () => this.remove(), details: () => details(q('[data-details]').hidden) })[b.dataset.act]();
    });
  }

  refresh() {
    const d = this.draft;
    if (!d) return;
    const ev = this.ev;
    const q = (sel) => this.palette.querySelector(sel);
    q('.route-name').placeholder = streetName(d);
    q('[data-stats]').innerHTML = ev.ll.length >= 2
      ? `<b>${ev.lengthKm.toFixed(2)} km</b> · <b>${money(ev.cost)}</b> · about <b>${days(ev.days)}</b> to build${this.hooks.team?.(ev.cost, ev.days) ?? ''}`
      : 'Click the map to start the street.';
    q('[data-rows]').innerHTML = ev.ll.length >= 2 ? streetRows(d, ev).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('') : '';
    q('[data-note]').textContent = STREET_KINDS[d.type].note;
    const err = q('[data-error]');
    const problems = ev.ll.length >= 2 ? ev.problems : [];
    err.hidden = !problems.length;
    err.textContent = problems.join(' · ');
    q('[data-act="save"]').disabled = ev.ll.length < 2;
    q('[data-act="undo"]').disabled = !this.history.length;
  }

  save() {
    const d = this.draft;
    d.points = this.ev.ll.map((p) => [+p[0].toFixed(6), +p[1].toFixed(6)]); // snapped onto their junctions
    this.close();
    this.hooks.onSave(d);
  }

  cancel() {
    this.close();
    this.hooks.onClose();
  }

  remove() {
    const d = this.draft;
    if (!confirm(`Delete the plan for ${streetName(d)}?`)) return;
    this.close();
    this.hooks.onDelete(d.id);
  }
}

function distToSeg(p, a, b) {
  const k = 1.4;
  const [px, py, ax, ay, bx, by] = [p[0], p[1] * k, a[0], a[1] * k, b[0], b[1] * k];
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1e-12)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// The panel for a saved street plan (or a street being built, or open: main adds the Construction section).
export function showStreet(panel, p, ev, { onEdit, onClose, onRename }) {
  const open = !!p.opened;
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${streetChip()} <input class="name-edit" value="${esc(streetName(p))}" aria-label="Street name"></h2>
    <div class="kind">${STREET_KINDS[p.type].label} · ${open ? 'open' : 'plan, not built'}</div>
    <dl>${streetRows(p, ev).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    <div class="note">${esc(STREET_KINDS[p.type].note)}${open ? ' Draw a bus route along it in Build → Bus route.' : ''}</div>
    ${!open && ev.problems.length ? `<div class="note warn">To fix before building: ${esc(ev.problems.join('; '))}.</div>` : ''}
    <div class="actions">${open ? '' : '<button data-act="edit" class="primary">Edit plan</button>'}</div>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="edit"]')?.addEventListener('click', onEdit);
  const name = panel.querySelector('.name-edit');
  name.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') name.blur(); };
  name.onchange = () => { const v = name.value.trim(); if (v) onRename(v); };
}
