// The rail tool (SPEC §6.1, §12.3 stage 1): draw a subway or LRT line, or extend one from its end, as a plan.
// Its controls are in the tool palette along the bottom (SPEC §9.1).
//
// Three ways to click, chosen in the palette: Track (click the map to add a point, the track runs through the
// points with curves between; drag a point to move it, right-click to remove it, click the track to add one
// there), Stations (click the track to add a station, a station to remove it) and Grade (click a stretch to set
// it to the chosen grade; new track takes that grade too). Nothing is built: a plan is saved to look at and
// cost; construction comes in stage 2.

import { DRAFT_STATIONS, DRAFT_TRACK, setPlanDraft } from '../map/railplans.js';
import { evaluatePlan, GRADE_LABEL, GRADES, planName, RAIL_COLOURS, RAIL_MODES } from '../game/railplan.js';
import { chip, numberChip, numberField } from './panels.js';
import { money } from '../game/finance.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const HISTORY = 50;
const CLICKS = { track: 'Track', stations: 'Stations', grade: 'Grade' };
const HINTS = {
  track: 'Click the map to lay track; curves are drawn between the points. Drag a point to move it, right-click to remove it, click the track to add one there.',
  stations: 'Click the track to add a station; click a station to remove it. A station within 150 m of another line’s is an interchange.',
  grade: 'Click a stretch of track (between two points) to make it the grade chosen. Tunnels cost most but ignore what’s above; on the surface and elevated, dense areas cost up to twice as much.',
};
export const planChip = (p) => chip({ ref: p.ref, mode: p.mode, colour: p.colour });
export const years = (days) => (days < 14 ? `${Math.ceil(days)} day${days > 1 ? 's' : ''}` : `${(days / 28).toFixed(1)} years`);
const km = (x) => `${x.toFixed(1)} km`;

// What a plan costs and gives, as rows for the palette's details and the plan's panel.
export function planRows(p, ev) {
  const M = RAIL_MODES[p.mode];
  const rows = GRADES.filter((g) => ev.km[g] > 0.005).map((g) => [`${GRADE_LABEL[g]} track`, `${km(ev.km[g])} · ${money(ev.cost.track[g])}`]);
  const fresh = ev.stations.filter((s) => !s.terminal);
  rows.push(['Stations', `${fresh.length} · ${money(ev.cost.stations)}`]);
  if (ev.cost.portalCount) rows.push(['Tunnel portals', `${ev.cost.portalCount} · ${money(ev.cost.portals)}`]);
  if (ev.cost.premium > 1e6) rows.push(['Of which dense areas', money(ev.cost.premium)]);
  rows.push(['Cost', `<b>${money(ev.cost.total)}</b>`]);
  rows.push(['Build time', `about ${years(ev.days)} (${Math.round(ev.days)} days)`]);
  if (ev.minutes !== null) rows.push(['End to end', `${Math.round(ev.minutes)} min · ${M.label} at up to ${Math.max(...Object.values(M.kmh))} km/h`]);
  const links = ev.stations.filter((s) => s.link);
  if (links.length) rows.push(['Interchanges', links.map((s) => esc(s.link.name)).join(', ')]);
  return rows;
}

export class RailEditor {
  // hooks: {onSave(plan), onDelete(id), onClose(), name(lon, lat, bearing) → Promise<string>, ctx (planContext)}
  constructor(map, palette, hooks) {
    Object.assign(this, { map, palette, hooks });
    this.draft = null;
    this.markers = [];
    this.history = [];
    this.clickMode = 'track';
  }

  get active() {
    return this.draft !== null;
  }

  open(plan, isNew) {
    this.close();
    this.isNew = isNew;
    this.draft = structuredClone(plan);
    this.grade = plan.grades.at(-1) ?? RAIL_MODES[plan.mode].grade;
    this.clickMode = 'track';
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
    setPlanDraft(this.map, null, null);
    this.map.getCanvas().style.cursor = '';
  }

  snapshot() {
    const d = this.draft;
    this.history.push(JSON.stringify([d.waypoints, d.grades, d.stations]));
    if (this.history.length > HISTORY) this.history.shift();
  }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    [this.draft.waypoints, this.draft.grades, this.draft.stations] = JSON.parse(last);
    this.renderMarkers();
    this.update();
  }

  // Re-evaluate and redraw after any change.
  update() {
    const d = this.draft;
    this.ev = evaluatePlan(d, this.hooks.ctx);
    setPlanDraft(this.map, d, this.ev);
    this.refresh();
  }

  // The first waypoint of an extension is the line's terminal: fixed, no marker.
  renderMarkers() {
    for (const m of this.markers) m.remove();
    const d = this.draft;
    const wps = d.waypoints;
    this.markers = [];
    wps.forEach(([lon, lat], i) => {
      if (i === 0 && d.extend) return;
      const el = document.createElement('div');
      el.className = `waypoint${i === 0 || i === wps.length - 1 ? ' end' : ''}`;
      el.style.borderColor = d.colour;
      el.title = 'Drag to move · right-click to remove';
      const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([lon, lat]).addTo(this.map);
      mk.on('drag', () => {
        const p = mk.getLngLat();
        d.waypoints[i] = [+p.lng.toFixed(6), +p.lat.toFixed(6)];
        this.update();
      });
      mk.on('dragstart', () => this.snapshot());
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.snapshot();
        this.removeWaypoint(i);
        this.renderMarkers();
        this.update();
      });
      el.addEventListener('click', (e) => e.stopPropagation());
      this.markers.push(mk);
    });
  }

  removeWaypoint(i) {
    const d = this.draft;
    // Stretch k runs from waypoint k to k + 1: an inner point joins its two stretches (the first's grade stays).
    if (i === 0) d.grades.shift();
    else if (i === d.waypoints.length - 1) d.grades.pop();
    else d.grades.splice(i, 1);
    d.waypoints.splice(i, 1);
  }

  // The stretch (between waypoints i and i + 1) and track point under a click, or null.
  trackAt(e) {
    const box = [[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]];
    if (!this.map.queryRenderedFeatures(box, { layers: DRAFT_TRACK }).length) return null;
    const i = nearestIndex(this.ev.ll, [e.lngLat.lng, e.lngLat.lat]);
    return { i, seg: this.segOf(i) };
  }

  // Which stretch track point i is on: the waypoint before it along the track.
  segOf(i) {
    const p = this.ev.ll[i];
    const wps = this.draft.waypoints;
    let best = 0;
    let bd = Infinity;
    for (let k = 0; k < wps.length - 1; k++) {
      const d = distToSeg(p, wps[k], wps[k + 1]);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  click(e) {
    const d = this.draft;
    const box = [[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]];
    const p = [+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)];
    if (this.clickMode === 'stations') {
      const st = this.map.queryRenderedFeatures(box, { layers: [DRAFT_STATIONS] })[0];
      if (st) {
        const s = this.ev.stations[st.properties.k];
        if (s.terminal) return;
        this.snapshot();
        d.stations = d.stations.filter((x) => nearestIndex(this.ev.ll, [x.lon, x.lat]) !== s.i);
        this.update();
        return;
      }
      const t = this.trackAt(e);
      if (!t) return;
      this.snapshot();
      const [lon, lat] = this.ev.ll[t.i];
      const s = { lon, lat, name: '…' };
      d.stations.push(s);
      this.update();
      // Named after the cross street (or the interchange it makes).
      const at = this.ev.stations.find((x) => x.i === t.i);
      if (at?.link) { s.name = at.link.name; this.update(); return; }
      const a = this.ev.ll[Math.max(0, t.i - 2)];
      const b = this.ev.ll[Math.min(this.ev.ll.length - 1, t.i + 2)];
      const bearing = Math.atan2((b[1] - a[1]) * 111132, (b[0] - a[0]) * 80480);
      this.hooks.name(lon, lat, bearing).then((name) => {
        s.name = name || `Station ${d.stations.indexOf(s) + 1}`;
        if (this.draft === d) this.update();
      });
      return;
    }
    if (this.clickMode === 'grade') {
      const t = this.trackAt(e);
      if (!t || d.grades[t.seg] === this.grade) return;
      this.snapshot();
      d.grades[t.seg] = this.grade;
      this.update();
      return;
    }
    // Track: on the track, a new point between the two it falls between; else one more at the end.
    this.snapshot();
    const t = d.waypoints.length >= 2 ? this.trackAt(e) : null;
    if (t) {
      d.waypoints.splice(t.seg + 1, 0, p);
      d.grades.splice(t.seg + 1, 0, d.grades[t.seg]);
    } else {
      d.waypoints.push(p);
      if (d.waypoints.length >= 2) d.grades.push(this.grade);
    }
    this.renderMarkers();
    this.update();
  }

  hover(e) {
    const box = [[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]];
    const layers = this.clickMode === 'track' ? DRAFT_TRACK : [...DRAFT_TRACK, DRAFT_STATIONS];
    const on = this.clickMode !== 'track' && this.map.queryRenderedFeatures(box, { layers }).length;
    this.map.getCanvas().style.cursor = on ? 'pointer' : 'crosshair';
  }

  // ---------------------------------------------------------------- the palette

  renderPanel() {
    const d = this.draft;
    const pal = this.palette;
    pal.innerHTML = `
      <div class="pal-row">
        <span data-chip>${planChip(d)}</span>
        ${d.extend ? `<span class="pal-title">${esc(d.name)}</span>`
          : `<input class="route-name" value="${esc(d.name)}" placeholder="${esc(planName(d))}" aria-label="Line name">
        <div class="seg plain" role="group" aria-label="Mode">${Object.entries(RAIL_MODES).filter(([, M]) => !M.extendOnly).map(([k, M]) =>
          `<button data-mode="${k}"${d.mode === k ? ' class="on"' : ''}>${M.label}</button>`).join('')}</div>
        <div class="swatches" role="group" aria-label="Colour">${RAIL_COLOURS.map((c) => `<button data-colour="${c}" style="background:${c}"${c === d.colour ? ' class="on"' : ''} aria-label="Colour ${c}"></button>`).join('')}</div>`}
        <div class="seg plain" role="group" aria-label="Click to place" data-clicks>${Object.entries(CLICKS).map(([k, l]) =>
          `<button data-click="${k}">${l}</button>`).join('')}</div>
        <div class="seg plain" role="group" aria-label="Grade" data-grades${RAIL_MODES[d.mode].grades ? ' hidden' : ''}>${GRADES.map((g) =>
          `<button data-grade="${g}"><i class="grade-sw ${g}"></i>${GRADE_LABEL[g]}</button>`).join('')}</div>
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
      <div class="pal-hint"><span class="error" data-error hidden></span><span data-hint></span></div>
      <div class="popover" data-details hidden><dl class="plan-rows" data-rows></dl>
        <div class="pal-note">A plan is only drawn: nothing is built and nothing is spent. Costs are before any
          savings from an in-house team.</div></div>`;
    pal.hidden = false;
    const q = (sel) => pal.querySelector(sel);
    const name = q('.route-name');
    if (name) name.oninput = (e) => { d.name = e.target.value.trim(); };
    pal.querySelectorAll('[data-colour]').forEach((b) => {
      b.onclick = () => {
        d.colour = b.dataset.colour;
        pal.querySelectorAll('[data-colour]').forEach((x) => x.classList.toggle('on', x === b));
        this.renderMarkers();
        this.update();
      };
    });
    pal.querySelectorAll('[data-mode]').forEach((b) => {
      b.onclick = () => {
        if (d.mode === b.dataset.mode) return;
        this.snapshot();
        d.mode = b.dataset.mode;
        // Grades that suit the new mode: a subway leaves the street, an LRT comes up to it.
        const g = RAIL_MODES[d.mode].grade;
        if (d.mode === 'subway') d.grades = d.grades.map((x) => (x === 'surface' ? g : x));
        else d.grades = d.grades.map((x) => (x === 'tunnel' ? g : x));
        this.grade = g;
        pal.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('on', x === b));
        this.update();
      };
    });
    q('[data-clicks]').onclick = (e) => {
      const b = e.target.closest('[data-click]');
      if (b) { this.clickMode = b.dataset.click; this.refresh(); }
    };
    q('[data-grades]').onclick = (e) => {
      const b = e.target.closest('[data-grade]');
      if (b) { this.grade = b.dataset.grade; if (this.clickMode === 'stations') this.clickMode = 'grade'; this.refresh(); }
    };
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
    q('[data-chip]').innerHTML = planChip(d);
    const name = q('.route-name');
    if (name) name.placeholder = planName(d);
    this.palette.querySelectorAll('[data-click]').forEach((b) => b.classList.toggle('on', b.dataset.click === this.clickMode));
    this.palette.querySelectorAll('[data-grade]').forEach((b) => b.classList.toggle('on', b.dataset.grade === this.grade));
    q('[data-hint]').textContent = HINTS[this.clickMode];
    const fresh = ev.stations.filter((s) => !s.terminal).length;
    q('[data-stats]').innerHTML = ev.ll.length >= 2
      ? `<b>${km(ev.lengthKm)}</b> · <b>${fresh}</b> station${fresh === 1 ? '' : 's'}${ev.minutes !== null ? ` · <b>${Math.round(ev.minutes)} min</b> end to end` : ''} ·
        <b>${money(ev.cost.total)}</b> · about <b>${years(ev.days)}</b> to build${this.hooks.team?.(ev.cost.total, ev.days,
          ev.km.tunnel / Math.max(1e-9, ev.km.surface + ev.km.elevated + ev.km.tunnel)) ?? ''}`
      : d.extend ? `Extending from ${esc(d.extend.name)}: click the map to lay track.` : 'Click the map to start the line.';
    q('[data-rows]').innerHTML = ev.cost ? planRows(d, ev).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('') : '';
    const err = q('[data-error]');
    const problems = ev.ll.length >= 2 ? ev.problems : [];
    err.hidden = !problems.length;
    err.textContent = problems.join(' · ');
    q('[data-act="save"]').disabled = ev.ll.length < 2;
    q('[data-act="undo"]').disabled = !this.history.length;
  }

  save() {
    const d = this.draft;
    this.close();
    this.hooks.onSave(d);
  }

  cancel() {
    this.close();
    this.hooks.onClose();
  }

  remove() {
    const d = this.draft;
    if (!confirm(`Delete the plan for ${planName(d)}?`)) return;
    this.close();
    this.hooks.onDelete(d.id);
  }
}

// The track point nearest p.
function nearestIndex(ll, p) {
  let best = 0;
  let bd = Infinity;
  ll.forEach((q, i) => { const d = Math.hypot(q[0] - p[0], (q[1] - p[1]) * 1.4); if (d < bd) { bd = d; best = i; } });
  return best;
}

// Distance from p to the segment a–b, in rough local units (only compared nearby).
function distToSeg(p, a, b) {
  const k = 1.4; // a degree of latitude is ≈1.4 of longitude here
  const [px, py, ax, ay, bx, by] = [p[0], p[1] * k, a[0], a[1] * k, b[0], b[1] * k];
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy || 1e-12;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// The panel for a saved plan (not being edited).
// onRename(j, name): a new station renamed (plan.stations[j]). join(k): the interchange choice for its k-th station
// ({joined: name of the interchange or null, label, on}), or null. onNumber(v): the line renumbered (numberField).
export function showPlan(panel, p, ev, { onEdit, onClose, onRename, onNumber, join }) {
  const M = RAIL_MODES[p.mode];
  const joins = ev.stations.map((s, k) => (s.terminal ? null : join?.(k) ?? null));
  const names = `<ol class="station-list">${ev.stations.map((s, k) => {
    if (s.terminal) return `<li>${esc(s.name)} <span class="soft">(existing)</span></li>`;
    const J = joins[k];
    const btn = J ? ` <button class="link-btn" data-join="${k}">${esc(J.label)}</button>` : '';
    return J?.joined ? `<li>${esc(J.joined)} <span class="soft">(interchange)</span>${btn}</li>`
      : `<li><input class="name-edit small" data-j="${s.j}" value="${esc(s.name)}" aria-label="Station name" title="Rename this station">${btn}</li>`;
  }).join('')}</ol>`;
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${p.extend ? planChip(p) : numberChip(p)} <span data-name>${esc(planName(p))}</span></h2>
    <div class="kind">${M.label} ${p.extend ? 'extension' : 'line'} · plan, not built</div>
    <dl>
      <dt>Length</dt><dd>${km(ev.lengthKm)}</dd>
      ${planRows(p, ev).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}
    </dl>
    ${ev.stations.length ? `<div class="section">Stations</div>${names}` : ''}
    ${ev.problems.length ? `<div class="note warn">To fix before building: ${esc(ev.problems.join('; '))}.</div>` : ''}
    <div class="actions"><button data-act="edit" class="primary">Edit plan</button></div>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="edit"]').onclick = onEdit;
  if (!p.extend) numberField(panel.querySelector('.number-edit'), onNumber);
  panel.querySelectorAll('.station-list input').forEach((el) => nameField(el, (name) => onRename?.(Number(el.dataset.j), name)));
  panel.querySelectorAll('.station-list [data-join]').forEach((b) => { b.onclick = () => joins[Number(b.dataset.join)].on(); });
}

// A name typed in a field: kept on Enter or leaving it (empty: as it was), Escape puts it back.
export function nameField(el, onName) {
  let was = el.value;
  el.onkeydown = (e) => {
    e.stopPropagation(); // (not the map's shortcuts)
    if (e.key === 'Enter') el.blur();
    if (e.key === 'Escape') { el.value = was; el.blur(); }
  };
  el.onchange = () => {
    const name = el.value.trim();
    if (!name || name === was) { el.value = was; return; }
    el.value = was = name;
    onName(name);
  };
}
