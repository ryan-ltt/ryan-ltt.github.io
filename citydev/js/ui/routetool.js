// The bus route tool (SPEC §6.3): draw a route on the streets, edit its stops, set its buses and timetable. Its
// controls are in the tool palette along the bottom (SPEC §9.1); the info panel is free while it is open.
//
// Click the map to add a point; the route follows the streets through the points in order, each direction on
// streets it may drive (the worker routes it, busroutes.js). Drag a point to move it, right-click it to remove
// it, click the route to put a new point there, or drag the route itself onto another street (a new point where it
// is let go: a via point, not a stop; feedback after M6). Stops are suggested at stations, streetcar stops and cross
// streets, in pairs across a divided road; click a stop to remove it (both platforms), or a small dot (a
// junction, from zoom 13.5) to add one. With Place stops on, a click on the route puts a stop there, partway along a
// street if you like (busroutes.js midStop). The worker applies the player's stop changes each time it routes.
// Nothing changes in the city until the route is saved.

import { DRAFT_CHOICES, DRAFT_PATH, DRAFT_STOPS, setDraft } from '../map/busmap.js';
import { HEADWAYS, KINDS, lanesFor, PALETTE, routeName, routeStats, VEHICLES } from '../game/network.js';
import { midKey } from '../sim/busroutes.js';
import { PADDING, SERVICE_PERIODS } from '../sim/transit.js';
import { chip, numberChip, numberField, RELIABILITY } from './panels.js';
import { money } from '../game/finance.js';

const PAD_LABEL = { tight: 'Tight', normal: 'Normal', generous: 'Generous' };

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (n) => n.toLocaleString('en-CA');
export const busChip = (r) => chip({ ref: r.ref, mode: 'bus', colour: r.colour });
const HISTORY = 50;
// "24 min, 31 in rush hour": midday and the slowest period with service, in the traffic the simulation expects.
const endToEnd = (st) => (Math.round(st.slowest) > Math.round(st.oneWay) + 1
  ? `${Math.round(st.oneWay)} min, ${Math.round(st.slowest)} at worst` : `about ${Math.round(st.oneWay)} min`);

export class RouteEditor {
  // hooks: {onSave(route), onDelete(id), onClose(), fleet(draft) → {own, need} buses of the draft's vehicle
  // type with the draft in service, buy(vehicle, n) → bought?, price(vehicle)}
  constructor(map, sim, palette, hooks) {
    Object.assign(this, { map, sim, palette, hooks });
    this.draft = null;
    this.req = 0;
    this.markers = [];
    this.history = [];
  }

  get active() {
    return this.draft !== null;
  }

  // Start editing a route: a saved one (a copy is edited) or a fresh one.
  open(route, isNew) {
    this.close();
    this.isNew = isNew;
    this.draft = { ...structuredClone(route), dirs: route.dirs ?? [], choices: [], wpAt: [] };
    this.removed = new Set(route.removed ?? []);
    this.added = new Set(route.added ?? []);
    this.good = route.waypoints.slice();
    this.error = '';
    this.had = isNew ? null : route.vehicle; // (a route that lost its bus lanes keeps its buses)
    this.history = [];
    this.placing = false; // Place stops: clicks on the route add stops, not points
    this.map.getCanvas().style.cursor = 'crosshair';
    this.onDown = (e) => this.down(e);
    this.map.on('mousedown', this.onDown);
    this.renderPanel();
    this.renderMarkers();
    this.request();
  }

  close() {
    if (this.onDown) this.map.off('mousedown', this.onDown);
    this.onDown = null;
    for (const m of this.markers) m.remove();
    this.markers = [];
    this.draft = null;
    this.palette.hidden = true;
    this.palette.innerHTML = '';
    setDraft(this.map, null);
    this.map.getCanvas().style.cursor = '';
  }

  // ---------------------------------------------------------------- the route

  snapshot() {
    this.history.push(JSON.stringify([this.draft.waypoints, [...this.removed], [...this.added]]));
    if (this.history.length > HISTORY) this.history.shift();
  }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    const [wps, removed, added] = JSON.parse(last);
    this.draft.waypoints = wps;
    this.removed = new Set(removed);
    this.added = new Set(added);
    this.renderMarkers();
    this.request();
  }

  request() {
    const d = this.draft;
    if (d.waypoints.length < 2) {
      Object.assign(d, { dirs: [], choices: [], wpAt: [], count: 0 });
      this.good = d.waypoints.slice();
      this.refresh();
      return;
    }
    this.sim.postMessage({ type: 'route', req: ++this.req, waypoints: d.waypoints, removed: [...this.removed],
      added: [...this.added] });
  }

  // The worker's reply to request().
  onRoute(m) {
    const d = this.draft;
    if (!d || m.req !== this.req) return;
    if (m.error) {
      this.error = m.error;
      d.waypoints = this.good.slice();
      this.renderMarkers();
      this.refresh();
      return;
    }
    this.error = '';
    Object.assign(d, { dirs: m.dirs, wpAt: m.wpAt, choices: m.choices, count: m.count, runMin: m.runMin, laneShare: m.laneShare });
    this.good = d.waypoints.slice();
    this.refresh();
  }

  renderMarkers() {
    for (const m of this.markers) m.remove();
    const wps = this.draft.waypoints;
    this.markers = wps.map(([lon, lat], i) => {
      const el = document.createElement('div');
      el.className = `waypoint${i === 0 || i === wps.length - 1 ? ' end' : ''}`;
      el.style.borderColor = this.draft.colour;
      el.title = 'Drag to move · right-click to remove';
      const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([lon, lat]).addTo(this.map);
      mk.on('dragend', () => {
        this.snapshot();
        const p = mk.getLngLat();
        this.draft.waypoints[i] = [p.lng, p.lat];
        this.request();
      });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.snapshot();
        this.draft.waypoints.splice(i, 1);
        this.renderMarkers();
        this.request();
      });
      el.addEventListener('click', (e) => e.stopPropagation());
      return mk;
    });
  }

  // Where a new point on the route goes among the waypoints, for a screen point on it (measured on the outbound
  // path): the index to insert it at.
  insertAt(point) {
    const d = this.draft;
    let best = 0;
    let bestPx = Infinity;
    d.dirs[0].path.forEach((q, i) => {
      const s = this.map.project(q);
      const px = Math.hypot(s.x - point.x, s.y - point.y);
      if (px < bestPx) { bestPx = px; best = i; }
    });
    let k = 0;
    while (k < d.wpAt.length - 2 && d.wpAt[k + 1] <= best) k++;
    return k + 1;
  }

  // Pressing on the route: dragging it pulls a new point along (the map doesn't pan), let go where it should pass.
  down(e) {
    const d = this.draft;
    if (!d || this.placing || e.originalEvent.button !== 0 || d.wpAt.length !== d.waypoints.length) return;
    // A press on a point drags that point (its marker), never a new one: both at once added a stray point, and
    // redrawing the markers as the route let go removed the dragged one before MapLibre's own mouse-up reached it
    // ("this._map is undefined").
    if (e.originalEvent.target.closest?.('.maplibregl-marker')) return;
    const box = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
    if (!this.map.queryRenderedFeatures(box, { layers: [DRAFT_PATH] }).length) return;
    e.preventDefault(); // no panning (a press on a stop or junction dot that isn't dragged is still a click on it)
    const at = this.insertAt(e.point);
    const start = e.point;
    let ghost = null;
    const move = (m) => {
      if (!ghost && Math.hypot(m.point.x - start.x, m.point.y - start.y) < 5) return;
      if (!ghost) {
        const el = document.createElement('div');
        el.className = 'waypoint';
        el.style.borderColor = d.colour;
        ghost = new maplibregl.Marker({ element: el }).setLngLat(m.lngLat).addTo(this.map);
      }
      ghost.setLngLat(m.lngLat);
    };
    const up = (u) => {
      this.map.off('mousemove', move);
      if (!ghost) return; // not dragged: a click (a new point there, as before); a drag fires no click
      ghost.remove();
      this.snapshot();
      d.waypoints.splice(at, 0, [u.lngLat.lng, u.lngLat.lat]);
      this.renderMarkers();
      this.request();
    };
    this.map.on('mousemove', move);
    this.map.once('mouseup', up);
  }

  // A map click while editing.
  click(e) {
    const box = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
    const pick = (layer) => this.map.queryRenderedFeatures(box, { layers: [layer] })[0];
    const stop = pick(DRAFT_STOPS);
    if (stop) {
      this.snapshot();
      const { key } = stop.properties;
      if (this.added.has(key)) this.added.delete(key);
      else this.removed.add(key);
      this.request();
      return;
    }
    const choice = pick(DRAFT_CHOICES);
    if (choice) {
      this.snapshot();
      const id = choice.properties.id;
      if (this.removed.has(id)) this.removed.delete(id);
      else this.added.add(id);
      this.request();
      return;
    }
    const d = this.draft;
    const p = [e.lngLat.lng, e.lngLat.lat];
    if (this.placing) { // a stop where the route was clicked (the worker puts it on each direction's path)
      if (!pick(DRAFT_PATH)) return;
      this.snapshot();
      this.added.add(midKey(...p));
      this.request();
      return;
    }
    this.snapshot();
    if (pick(DRAFT_PATH) && d.wpAt.length === d.waypoints.length) d.waypoints.splice(this.insertAt(e.point), 0, p); // between the two it falls between
    else d.waypoints.push(p);
    this.renderMarkers();
    this.request();
  }

  hover(e) {
    const box = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
    const on = this.map.queryRenderedFeatures(box, { layers: [DRAFT_STOPS, DRAFT_CHOICES, DRAFT_PATH] }).length;
    this.map.getCanvas().style.cursor = on ? 'pointer' : 'crosshair';
  }

  // ---------------------------------------------------------------- the palette

  renderPanel() {
    const d = this.draft;
    const periods = SERVICE_PERIODS.map((P, p) => `<tr><th>${P.label}<span>${P.from}–${P.to}</span></th>${KINDS.map(([k]) =>
      `<td><select data-kind="${k}" data-p="${p}">${HEADWAYS.map((h) =>
        `<option value="${h}"${d.headways[k][p] === h ? ' selected' : ''}>${h ? `${h} min` : 'none'}</option>`).join('')}</select></td>`).join('')}</tr>`);
    const pal = this.palette;
    pal.innerHTML = `
      <div class="pal-row">
        <span data-chip>${busChip(d)}</span>
        <input class="route-name" value="${esc(d.name)}" placeholder="${esc(routeName(d))}" aria-label="Route name">
        <div class="swatches" role="group" aria-label="Colour">${PALETTE.map((c) => `<button data-colour="${c}" style="background:${c}"${c === d.colour ? ' class="on"' : ''} aria-label="Colour ${c}"></button>`).join('')}</div>
        <select data-vehicle aria-label="Vehicle">${Object.entries(VEHICLES).map(([k, v]) =>
          `<option value="${k}"${d.vehicle === k ? ' selected' : ''}>${v.label} · ${v.capacity} riders</option>`).join('')}</select>
        <button class="pal-btn" data-act="stops" aria-pressed="false">Place stops</button>
        <button class="pal-btn" data-act="timetable" aria-expanded="false">Timetable</button>
      </div>
      <div class="pal-row">
        <div class="pal-stats" data-stats></div>
        <div class="pal-fleet" data-fleet hidden></div>
        <div class="actions">
          ${this.isNew ? '' : '<button data-act="delete" class="danger">Delete</button>'}
          <button data-act="undo" title="Undo (Ctrl+Z)">Undo</button>
          <button data-act="cancel">Cancel</button>
          <button data-act="save" class="primary">Save route</button>
        </div>
      </div>
      <div class="pal-hint"><span class="error" data-error hidden></span><span data-hint>Click the map to add points; the route follows
        the streets. Drag a point to move it, right-click to remove it, click the route to add one there or drag the route onto another street. Click a stop
        to remove it; zoom in for dots where one can be added.</span></div>
      <div class="popover" data-timetable hidden>
        <div class="section">Every how many minutes</div>
        <table class="timetable"><tr><th></th>${KINDS.map(([, label]) => `<th>${label}</th>`).join('')}</tr>${periods.join('')}</table>
        <div class="section">Padding</div>
        <div class="seg padding" role="group" aria-label="Padding" data-padding></div>
        <div class="pal-note">More padding: buses keep to time more often, but trips are slower and need more buses.
          Early buses wait at timepoints.</div>
      </div>`;
    pal.hidden = false;
    const q = (sel) => pal.querySelector(sel);
    q('.route-name').oninput = (e) => { d.name = e.target.value.trim(); };
    pal.querySelectorAll('[data-colour]').forEach((b) => {
      b.onclick = () => {
        d.colour = b.dataset.colour;
        pal.querySelectorAll('[data-colour]').forEach((x) => x.classList.toggle('on', x === b));
        this.renderMarkers();
        this.refresh();
      };
    });
    q('[data-vehicle]').onchange = (e) => { d.vehicle = e.target.value; this.refresh(); };
    pal.querySelectorAll('select[data-kind]').forEach((sel) => {
      sel.onchange = () => { d.headways[sel.dataset.kind][+sel.dataset.p] = +sel.value; this.refresh(); };
    });
    q('[data-padding]').onclick = (e) => {
      const b = e.target.closest('[data-pad]');
      if (!b) return;
      d.padding = b.dataset.pad;
      this.refresh();
    };
    const placing = (on) => {
      this.placing = on;
      const b = q('[data-act="stops"]');
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      q('[data-hint]').innerHTML = on ? 'Click anywhere on the route to put a stop there (a platform each way). Click a stop to remove it. Turn Place stops off to change the route.' : `Click the map to add points; the route follows
        the streets. Drag a point to move it, right-click to remove it, click the route to add one there or drag the route onto another street. Click a stop
        to remove it; zoom in for dots where one can be added.`;
    };
    const timetable = (open) => {
      q('[data-timetable]').hidden = !open;
      q('[data-act="timetable"]').setAttribute('aria-expanded', String(open));
    };
    pal.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = () => ({ save: () => this.save(), cancel: () => this.cancel(), undo: () => this.undo(),
        delete: () => this.remove(), timetable: () => timetable(q('[data-timetable]').hidden), stops: () => placing(!this.placing) })[b.dataset.act]();
    });
  }

  // Redraw the draft and the numbers that change (the form keeps its focus).
  refresh() {
    const d = this.draft;
    if (!d) return;
    setDraft(this.map, d);
    const q = (sel) => this.palette.querySelector(sel);
    q('[data-chip]').innerHTML = busChip(d);
    // Padding choices with what each means for this route: minutes on the timetable, buses at the busiest time.
    q('[data-padding]').innerHTML = Object.entries(PADDING).map(([k, f]) => {
      const st = routeStats({ ...d, padding: k });
      return `<button data-pad="${k}"${(d.padding ?? 'normal') === k ? ' class="on"' : ''}>${PAD_LABEL[k]}<span>+${Math.round((f - 1) * 100)}%${d.dirs.length
        ? ` · ${Math.round(st.scheduled)} min · ${st.peak} buses` : ''}</span></button>`;
    }).join('');
    q('.route-name').placeholder = routeName(d);
    const st = routeStats(d);
    q('[data-stats]').innerHTML = d.dirs.length
      ? `<b>${st.km.toFixed(1)} km</b> · <b>${st.stops}</b> stops · <b>${Math.round(st.oneWay)} min</b> end to end${Math.round(st.slowest) > Math.round(st.oneWay) + 1
        ? ` (${Math.round(st.slowest)} at worst)` : ''} ·
        <b>${st.peak}</b> buses at the busiest time · <b>${fmt(st.busHours)}</b> bus-hours a weekday`
      : 'Click the map to start the route.';
    // Short of buses with this route running: say so, with a button to buy the difference.
    const f = d.dirs.length ? this.hooks.fleet(d) : null;
    const short = f ? Math.max(0, f.need - f.own) : 0;
    const pf = q('[data-fleet]');
    pf.hidden = !short;
    if (short) {
      const cost = short * this.hooks.price(d.vehicle);
      pf.innerHTML = `Own ${f.own}, need ${f.need} <button${lanesFor(d) ? '' : ' disabled'}>Buy ${short} · ${money(cost)}</button>`;
      pf.querySelector('button').onclick = () => { if (this.hooks.buy(d.vehicle, short)) this.refresh(); };
    }
    const err = q('[data-error]');
    const v = VEHICLES[d.vehicle];
    const lacks = v.lanes && d.dirs.length && (d.vehicle !== this.had || short) && !lanesFor(d)
      ? `${v.label}: needs bus lanes on ${Math.round(v.lanes * 100)}% of the route (now ${Math.floor((d.laneShare ?? 0) * 100)}%)` : '';
    err.hidden = !this.error && !lacks;
    err.textContent = this.error || lacks;
    q('[data-act="save"]').disabled = (!!lacks && d.vehicle !== this.had) || !(d.dirs.length === 2 && d.dirs.every((x) => x.stops.length >= 2));
    q('[data-act="undo"]').disabled = !this.history.length;
  }

  save() {
    const d = this.draft;
    const { choices, wpAt, ...route } = d;
    route.removed = [...this.removed];
    route.added = [...this.added];
    this.close();
    this.hooks.onSave(route);
  }

  cancel() {
    this.close();
    this.hooks.onClose();
  }

  remove() {
    const d = this.draft;
    if (!confirm(`Delete route ${d.ref} ${routeName(d)}? Its buses finish their trips, and riders find another way.`)) return;
    this.close();
    this.hooks.onDelete(d.id);
  }
}

// The panel for a saved route (not being edited).
// onNumber(v): renumbered (numberField). fleetNote: a line of HTML about the route's buses when it is short of them, or ''.
export function showBusRoute(panel, r, { onEdit, onClose, onNumber, fleetNote = '' }) {
  const st = routeStats(r);
  const am = r.headways.weekday[1];
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${numberChip(r)} <span data-name>${esc(routeName(r))}</span></h2>
    <div class="kind">Bus route · yours</div>
    <dl>
      <dt>Vehicle</dt><dd>${VEHICLES[r.vehicle].label}</dd>
      <dt>Length</dt><dd>${st.km.toFixed(1)} km · ${st.stops} stops</dd>
      <dt>End to end</dt><dd>${endToEnd(st)}</dd>
      <dt>Morning rush</dt><dd>${am ? `every ${am} min` : 'no service'}</dd>
      <dt>Padding</dt><dd>${PAD_LABEL[r.padding ?? 'normal']} (+${Math.round((PADDING[r.padding ?? 'normal'] - 1) * 100)}%)</dd>
      <dt>Buses needed</dt><dd>${st.peak}</dd>
    </dl>
    ${fleetNote ? `<div class="note warn">${fleetNote}</div>` : ''}
    <div class="section">Now and the last 24 hours</div>
    <dl class="line-live">
      <dt>Riders, last 24 hours</dt><dd data-live="day.riders">…</dd>
      <dt>On board now</dt><dd data-live="onBoard">…</dd>
      <dt>Left at the stop, last 24 hours</dt><dd data-live="day.left">…</dd>
      <dt>Buses on the road</dt><dd data-live="vehicles">…</dd>
      ${RELIABILITY}
    </dl>
    <div class="actions"><button data-act="edit" class="primary">Edit route</button></div>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="edit"]').onclick = onEdit;
  numberField(panel.querySelector('.number-edit'), onNumber);
}
