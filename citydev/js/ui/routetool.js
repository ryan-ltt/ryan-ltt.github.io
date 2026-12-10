// The bus route tool (SPEC §9.2): draw a route on the streets, edit its stops, set its buses and timetable.
//
// Click the map to add a point; the route follows the streets through the points in order, each direction on
// streets it may drive (the worker routes it, busroutes.js). Drag a point to move it, right-click it to remove
// it, click the route to put a new point there. Stops are suggested at stations, streetcar stops and cross
// streets, in pairs across a divided road; click a stop to remove it (both platforms), or a small dot (a
// junction, from zoom 13.5) to add one. The worker applies the player's stop changes each time it routes.
// Nothing changes in the city until the route is saved.

import { DRAFT_CHOICES, DRAFT_PATH, DRAFT_STOPS, setDraft } from '../map/busmap.js';
import { HEADWAYS, KINDS, PALETTE, routeName, routeStats, VEHICLES } from '../game/network.js';
import { SERVICE_PERIODS } from '../sim/transit.js';
import { chip } from './panels.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (n) => n.toLocaleString('en-CA');
const busChip = (r) => chip({ ref: r.ref, mode: 'bus', colour: r.colour });
const HISTORY = 50;
// "24 min, 31 in rush hour": midday and the slowest period with service, in the traffic the simulation expects.
const endToEnd = (st) => (Math.round(st.slowest) > Math.round(st.oneWay) + 1
  ? `${Math.round(st.oneWay)} min, ${Math.round(st.slowest)} at worst` : `about ${Math.round(st.oneWay)} min`);

export class RouteEditor {
  // hooks: {onSave(route), onDelete(id), onClose()}
  constructor(map, sim, panel, hooks) {
    Object.assign(this, { map, sim, panel, hooks });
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
    // A route saved before both directions were routed: the worker works out its stop changes from its stops.
    this.keep = route.dirs ? null : (route.stops ?? []).map((s) => s.id);
    this.good = route.waypoints.slice();
    this.error = '';
    this.history = [];
    this.map.getCanvas().style.cursor = 'crosshair';
    this.renderPanel();
    this.renderMarkers();
    this.request();
  }

  close() {
    for (const m of this.markers) m.remove();
    this.markers = [];
    this.draft = null;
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
      added: [...this.added], keep: this.keep });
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
    Object.assign(d, { dirs: m.dirs, wpAt: m.wpAt, choices: m.choices, count: m.count, runMin: m.runMin });
    if (this.keep) { // the changes the worker worked out for an old save
      this.removed = new Set(m.removed);
      this.added = new Set(m.added);
      this.keep = null;
    }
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
    this.snapshot();
    if (pick(DRAFT_PATH) && d.wpAt.length === d.waypoints.length) {
      // On the route: a new point between the two it falls between (measured on the outbound path).
      let best = 0;
      let bestPx = Infinity;
      d.dirs[0].path.forEach((q, i) => {
        const s = this.map.project(q);
        const px = Math.hypot(s.x - e.point.x, s.y - e.point.y);
        if (px < bestPx) { bestPx = px; best = i; }
      });
      let k = 0;
      while (k < d.wpAt.length - 2 && d.wpAt[k + 1] <= best) k++;
      d.waypoints.splice(k + 1, 0, p);
    } else d.waypoints.push(p);
    this.renderMarkers();
    this.request();
  }

  hover(e) {
    const box = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
    const on = this.map.queryRenderedFeatures(box, { layers: [DRAFT_STOPS, DRAFT_CHOICES, DRAFT_PATH] }).length;
    this.map.getCanvas().style.cursor = on ? 'pointer' : 'crosshair';
  }

  // ---------------------------------------------------------------- the panel

  renderPanel() {
    const d = this.draft;
    const periods = SERVICE_PERIODS.map((P, p) => `<tr><th>${P.label}<span>${P.from}–${P.to}</span></th>${KINDS.map(([k]) =>
      `<td><select data-kind="${k}" data-p="${p}">${HEADWAYS.map((h) =>
        `<option value="${h}"${d.headways[k][p] === h ? ' selected' : ''}>${h ? `${h} min` : 'none'}</option>`).join('')}</select></td>`).join('')}</tr>`);
    this.panel.innerHTML = `
      <button class="close" aria-label="Cancel">×</button>
      <h2><span data-chip>${busChip(d)}</span><input class="route-name" value="${esc(d.name)}" placeholder="${esc(routeName(d))}" aria-label="Route name"></h2>
      <div class="kind">Bus route · ${this.isNew ? 'new' : 'editing'}</div>
      <div class="swatches">${PALETTE.map((c) => `<button data-colour="${c}" style="background:${c}"${c === d.colour ? ' class="on"' : ''} aria-label="Colour ${c}"></button>`).join('')}</div>
      <div class="seg" role="group" aria-label="Vehicle">${Object.entries(VEHICLES).map(([k, v]) =>
        `<button data-vehicle="${k}"${d.vehicle === k ? ' class="on"' : ''}>${v.label}<span>${v.capacity} riders</span></button>`).join('')}</div>
      <div class="section">Every how many minutes</div>
      <table class="timetable"><tr><th></th>${KINDS.map(([, label]) => `<th>${label}</th>`).join('')}</tr>${periods.join('')}</table>
      <dl data-stats></dl>
      <div class="error" data-error hidden></div>
      <div class="note">Click the map to add points; the route follows the streets. Drag a point to move it,
        right-click to remove it, click the route to add a point there. Click a stop to remove it; zoom in to see
        dots where a stop can be added.</div>
      <div class="actions">
        ${this.isNew ? '' : '<button data-act="delete" class="danger">Delete</button>'}
        <button data-act="undo">Undo</button>
        <button data-act="cancel">Cancel</button>
        <button data-act="save" class="primary">Save route</button>
      </div>`;
    this.panel.hidden = false;
    const q = (s) => this.panel.querySelector(s);
    q('.close').onclick = () => this.cancel();
    q('.route-name').oninput = (e) => { d.name = e.target.value.trim(); };
    this.panel.querySelectorAll('[data-colour]').forEach((b) => {
      b.onclick = () => {
        d.colour = b.dataset.colour;
        this.panel.querySelectorAll('[data-colour]').forEach((x) => x.classList.toggle('on', x === b));
        this.renderMarkers();
        this.refresh();
      };
    });
    this.panel.querySelectorAll('[data-vehicle]').forEach((b) => {
      b.onclick = () => {
        d.vehicle = b.dataset.vehicle;
        this.panel.querySelectorAll('[data-vehicle]').forEach((x) => x.classList.toggle('on', x === b));
        this.refresh();
      };
    });
    this.panel.querySelectorAll('select[data-kind]').forEach((s) => {
      s.onchange = () => { d.headways[s.dataset.kind][+s.dataset.p] = +s.value; this.refresh(); };
    });
    this.panel.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = () => ({ save: () => this.save(), cancel: () => this.cancel(), undo: () => this.undo(),
        delete: () => this.remove() })[b.dataset.act]();
    });
  }

  // Redraw the draft and the numbers that change (the form keeps its focus).
  refresh() {
    const d = this.draft;
    if (!d) return;
    setDraft(this.map, d);
    const q = (s) => this.panel.querySelector(s);
    q('[data-chip]').innerHTML = busChip(d);
    q('.route-name').placeholder = routeName(d);
    const st = routeStats(d);
    q('[data-stats]').innerHTML = d.dirs.length ? `
      <dt>Length</dt><dd>${st.km.toFixed(1)} km</dd>
      <dt>Stops</dt><dd>${st.stops}</dd>
      <dt>End to end</dt><dd>${endToEnd(st)}</dd>
      <dt>Buses needed</dt><dd>${st.peak} at the busiest time</dd>
      <dt>Bus hours a weekday</dt><dd>${fmt(st.busHours)}</dd>` : '<dt>Route</dt><dd>click the map to start</dd>';
    const err = q('[data-error]');
    err.hidden = !this.error;
    err.textContent = this.error;
    q('[data-act="save"]').disabled = !(d.dirs.length === 2 && d.dirs.every((x) => x.stops.length >= 2));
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
export function showBusRoute(panel, r, { onEdit, onClose }) {
  const st = routeStats(r);
  const am = r.headways.weekday[1];
  panel.innerHTML = `
    <button class="close" aria-label="Close">×</button>
    <h2>${busChip(r)} ${esc(routeName(r))}</h2>
    <div class="kind">Bus route · yours</div>
    <dl>
      <dt>Vehicle</dt><dd>${VEHICLES[r.vehicle].label}</dd>
      <dt>Length</dt><dd>${st.km.toFixed(1)} km · ${st.stops} stops</dd>
      <dt>End to end</dt><dd>${endToEnd(st)}</dd>
      <dt>Morning rush</dt><dd>${am ? `every ${am} min` : 'no service'}</dd>
      <dt>Buses needed</dt><dd>${st.peak}</dd>
    </dl>
    <div class="section">Today</div>
    <dl class="line-live">
      <dt>Riders so far</dt><dd data-live="boardings">…</dd>
      <dt>On board now</dt><dd data-live="onBoard">…</dd>
      <dt>Left at the stop</dt><dd data-live="leftBehind">…</dd>
      <dt>Buses on the road</dt><dd data-live="vehicles">…</dd>
    </dl>
    <div class="actions"><button data-act="edit" class="primary">Edit route</button></div>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="edit"]').onclick = onEdit;
}

// The player's routes in the Lines dock, and the new-route button.
export function renderBusList(el, routes, onPick, onNew) {
  el.innerHTML = `${routes.map((r) =>
    `<button class="line-row" data-bus="${r.id}">${busChip(r)}<span>${esc(routeName(r))}</span></button>`).join('')}
    <button class="line-row new-route" data-new>+ New bus route <kbd>B</kbd></button>`;
  el.onclick = (e) => {
    const row = e.target.closest('.line-row');
    if (!row) return;
    if (row.dataset.new !== undefined) onNew();
    else onPick(row.dataset.bus);
  };
}
