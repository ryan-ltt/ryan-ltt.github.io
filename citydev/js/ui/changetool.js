// The Change tool (SPEC §12.3 stage 1c): select stretches of a subway or LRT line and plan a change to them.
// Its controls are in the tool palette along the bottom (SPEC §9.1).
//
// One plan can hold a part of each kind (re-grade, tracks, stations, convert), worked on together: the kind
// buttons pick which part the clicks edit, each with its own selection; a dot marks the parts with work in them.
// Click a stretch of the line (between two stations) to select it, again to drop it; shift-click selects every
// stretch from the last one clicked. Stations: click the selected track to add a station there, a station to
// close it (again to keep it). Platforms: every station that needs new ones is picked, on the extensions too; click one to
// leave it out. Convert works on the whole line. Nothing is built: the plan shows its cost, time
// and the closures it would cause, and can carry a replacement bus route for them.

import { CHANGE_STATIONS, CHANGE_TRACK, setChangeView } from '../map/railplans.js';
import { blankPart, canRegrade, CHANGE_LABEL, changeTitle, evaluateChange, nearestM, partOf, tunnels } from '../game/railchange.js';
import { GRADE_LABEL, GRADES } from '../game/railplan.js';
import { chip } from './panels.js';
import { money } from '../game/finance.js';
import { years } from './railtool.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const HISTORY = 50;
const HINTS = {
  regrade: 'Click the line to select it in pieces, station to station or where its grade changes (shift-click for every piece from the last). Re-grading closes the stretches being worked on.',
  tracks: 'Click stretches to select them (shift-click for every one from the last). Expresses can skip the stations between them.',
  stations: 'Click a station to close it, or a closed one (✕) to reopen it: no selection needed. To add one, select stretches, then click the selected track.',
  platforms: 'Click a station to leave it out or put it back.',
  convert: 'Converting rebuilds the whole line for subway trains; it closes while that is done.',
};

// What the change costs and closes, as rows for the details popover and the plan's panel.
export function changeRows(ev, line) {
  const rows = ev.items.map(([l, c]) => [esc(l), c ? money(c) : '—']);
  rows.push(['Cost', `<b>${money(ev.cost)}</b>`]);
  rows.push(['Build time', `about ${years(ev.days)} (${Math.round(ev.days)} days)`]);
  rows.push(['Closes', ev.closedRuns?.length ? ev.closedRuns.map((r) => `${esc(r.text)} (${r.km.toFixed(1)} km)`).join(', ') : 'nothing: the line keeps running']);
  if (ev.closedRuns?.length) rows.push(['Meanwhile', ev.pieces.length ? `${esc(line.name.replace(/^(Line \d+).*/, '$1'))} runs ${ev.pieces.map(esc).join(' and ')}` : 'no trains on the line']);
  return rows;
}

// A plan's new platforms on the map: {stations, more} for setChangeView (P: ctx.platforms), or none where it has none.
export function platformView(plan, P) {
  const c = partOf(plan, 'platforms');
  if (!c) return { stations: [] };
  return { more: P.more, stations: P.list(c.kind).map((s) => ({ ...s, state: s.state !== 'todo' ? s.state : c.at.includes(s.id) ? 'todo' : 'skip' })) };
}

export class ChangeEditor {
  // hooks: {onSave(plan), onDelete(id), onClose(), name(lon, lat, bearing) → Promise<string>, ctx, stationName(id),
  // closed(line id) → station ids changes already closed on it,
  // fit(coords) (show them all), replacement(plan) (leave to draw a replacement bus route; the editor reopens after), busInfo(route) → text}
  constructor(map, palette, hooks) {
    Object.assign(this, { map, palette, hooks });
    this.draft = null;
    this.history = [];
  }

  get active() {
    return this.draft !== null;
  }

  open(plan, isNew, line, stretches) {
    this.close();
    Object.assign(this, { isNew, line, stretches });
    this.draft = structuredClone(plan);
    this.type = this.draft.parts[0].type; // the part the clicks edit
    this.platforms = this.hooks.ctx.platforms(line.id, plan);
    this.lastK = null;
    this.history = [];
    this.map.getCanvas().style.cursor = 'pointer';
    this.map.boxZoom.disable(); // (it takes shift-clicks)
    this.renderPanel();
    this.update();
  }

  close() {
    this.draft = null;
    this.palette.hidden = true;
    this.palette.innerHTML = '';
    setChangeView(this.map, null);
    this.map.boxZoom.enable();
    this.map.getCanvas().style.cursor = '';
  }

  // The part being edited (made when its kind is first picked).
  part() {
    let p = this.draft.parts.find((x) => x.type === this.type);
    if (!p) {
      p = blankPart(this.type, this.line);
      if (this.type === 'platforms') this.pickAll(p, this.platforms.kinds[0]);
      this.draft.parts.push(p);
    }
    return p;
  }

  pickAll(c, kind) {
    Object.assign(c, { kind, at: this.platforms.list(kind).filter((s) => s.state === 'todo').map((s) => s.id) });
  }

  snapshot() {
    this.history.push(JSON.stringify([this.draft.parts, this.type]));
    if (this.history.length > HISTORY) this.history.shift();
  }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    [this.draft.parts, this.type] = JSON.parse(last);
    this.lastK = this.part().sel?.at(-1) ?? null;
    this.renderPanel();
    this.update();
  }

  update() {
    const d = this.draft;
    const c = this.part();
    this.ev = evaluateChange(d, this.line, this.stretches, this.hooks.ctx);
    const st = d.parts.find((x) => x.type === 'stations'); // (its closures and new stations show whichever part is edited)
    const shut = this.hooks.closed(this.line.id); // closed by changes already built
    const byId = Object.fromEntries(this.hooks.ctx.stations.map((s) => [s.id, s]));
    const ids = [...new Set([...this.stretches.flatMap((s) => [s.from, s.to]), ...shut])]; // (a closed station ends no stretch)
    const stations = ids.filter((id) => byId[id] && !this.line.fixed?.includes(id)).map((id) => ({ id, name: byId[id].name, lon: byId[id].lon, lat: byId[id].lat,
      state: shut.includes(id) ? (st?.open?.includes(id) ? 'reopen' : 'shut') : st?.close.includes(id) ? 'closed' : '' }));
    for (const s of st?.add ?? []) stations.push({ id: `new:${s.m}`, name: s.name, lon: s.lon, lat: s.lat, state: 'new' });
    const sel = c.type === 'convert' ? this.stretches.units.map((x) => x.u) : c.sel;
    setChangeView(this.map, { stretches: this.stretches, colour: this.line.colour, sel, closed: this.ev.closed, stations,
      ...(c.type === 'platforms' ? platformView(d, this.platforms) : {}) });
    this.refresh();
  }

  // The part of the line (u: a stretch split where its grade changes) under a click, or null.
  partAt(e) {
    const box = [[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]];
    const f = this.map.queryRenderedFeatures(box, { layers: CHANGE_TRACK })[0];
    const u = f?.properties.u;
    return u === undefined || (this.type === 'regrade' && !canRegrade(this.line, this.stretches, u)) ? null : u;
  }

  click(e) {
    const c = this.part();
    const d = c; // (the selection is the part's own)
    if (c.type === 'convert') return;
    if (c.type === 'platforms') {
      const id = this.platformAt(e);
      if (!id) return;
      this.snapshot();
      c.at = c.at.includes(id) ? c.at.filter((x) => x !== id) : [...c.at, id];
      this.update();
      return;
    }
    const box = [[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]];
    if (c.type === 'stations') {
      const st = this.map.queryRenderedFeatures(box, { layers: [CHANGE_STATIONS] })[0];
      if (st) {
        this.snapshot();
        const id = st.properties.id;
        const toggle = (xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]);
        if (id.startsWith('new:')) c.add = c.add.filter((x) => `new:${x.m}` !== id);
        else if (this.hooks.closed(this.line.id).includes(id)) c.open = toggle(c.open ?? []); // closed already: reopen
        else c.close = toggle(c.close);
        this.update();
        return;
      }
      const u = this.partAt(e);
      if (u !== null && d.sel.includes(u)) {
        this.snapshot();
        const s = this.stretches.units[u];
        const at = this.stretches[s.k].at;
        const m = Math.round(nearestM(s, [e.lngLat.lng, e.lngLat.lat])); // (metres along the line)
        const [lon, lat] = at(m);
        const add = { m, lon, lat, name: '…' };
        c.add.push(add);
        this.update();
        const a = at(m - 30);
        const b = at(m + 30);
        this.hooks.name(lon, lat, Math.atan2((b[1] - a[1]) * 111132, (b[0] - a[0]) * 80480)).then((name) => {
          add.name = name || 'New station';
          if (this.draft && this.part() === c) this.update();
        });
        return;
      }
    }
    const k = this.partAt(e);
    if (k === null) return;
    this.snapshot();
    // (tracks go station to station: expresses need them the whole way between two)
    const units = this.stretches.units;
    const with_ = (u) => (c.type === 'tracks' ? units.filter((x) => x.k === units[u].k).map((x) => x.u) : [u]);
    if (e.originalEvent?.shiftKey && this.lastK !== null) {
      const [a, b] = [Math.min(k, this.lastK), Math.max(k, this.lastK)];
      const whole = new Set(Array.from({ length: b - a + 1 }, (_, i) => with_(a + i)).flat());
      for (const j of whole) if (!d.sel.includes(j) && (c.type !== 'regrade' || canRegrade(this.line, this.stretches, j))) d.sel.push(j);
    } else if (d.sel.includes(k)) d.sel = d.sel.filter((x) => !with_(k).includes(x));
    else d.sel.push(...with_(k).filter((x) => !d.sel.includes(x)));
    this.lastK = k;
    this.update();
  }

  // The station nearest a click on or beside its dot that could get new platforms, or null.
  platformAt(e) {
    const far = (s) => { const p = this.map.project([s.lon, s.lat]); return Math.hypot(p.x - e.point.x, p.y - e.point.y); };
    const s = this.platforms.list(this.part().kind).reduce((a, b) => (a && far(a) <= far(b) ? a : b), null);
    return s?.state === 'todo' && far(s) <= 16 ? s.id : null;
  }

  hover(e) {
    if (this.type === 'platforms') { this.map.getCanvas().style.cursor = this.platformAt(e) ? 'pointer' : ''; return; }
    const box = [[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]];
    const on = this.type === 'regrade' ? this.partAt(e) !== null : this.map.queryRenderedFeatures(box, { layers: [...CHANGE_TRACK, CHANGE_STATIONS] }).length;
    this.map.getCanvas().style.cursor = on && this.type !== 'convert' ? 'pointer' : '';
  }

  // ---------------------------------------------------------------- the palette

  renderPanel() {
    const c = this.part();
    const lrt = this.line.mode === 'lrt';
    const go = this.line.mode === 'regional'; // a GO line or UP Express: infill stations and tracks
    const own = !!this.line.own; // a new line of yours: stations and tracks
    const kinds = this.platforms.kinds;
    const types = Object.entries(CHANGE_LABEL).filter(([k]) => (k === 'platforms' ? kinds.length || this.type === k : go || own ? k === 'stations' || k === 'tracks' : k !== 'convert' || lrt));
    const options = {
      regrade: `<div class="seg plain" role="group" aria-label="New grade" data-grades>${GRADES.map((g) =>
        `<button data-grade="${g}"${c.grade === g ? ' class="on"' : ''}><i class="grade-sw ${g}"></i>${GRADE_LABEL[g]}</button>`).join('')}</div>`,
      tracks: '',
      stations: go ? '<span class="pal-label">Metrolinx stops every train at a new station</span>' : '',
      platforms: `${kinds.length > 1 ? `<div class="seg plain" role="group" aria-label="Platforms for" data-kinds>${kinds.map((k) =>
        `<button data-kind="${k}"${c.kind === k ? ' class="on"' : ''}>${{ high: 'Light metro', longer: 'Longer trains' }[k]}</button>`).join('')}</div>` : ''}
        <span class="pal-label" data-key></span><button class="pal-btn" data-act="all"></button>`,
      convert: `<span class="pal-label">To subway; street track goes</span><div class="seg plain" role="group" aria-label="Street track" data-grades>${['tunnel', 'elevated'].map((g) =>
        `<button data-grade="${g}"${c.grade === g ? ' class="on"' : ''}><i class="grade-sw ${g}"></i>${GRADE_LABEL[g]}</button>`).join('')}</div>`,
    }[c.type];
    const pal = this.palette;
    pal.innerHTML = `
      <div class="pal-row">
        ${chip(this.line)}<span class="pal-title">Change ${esc(this.line.name)}</span>
        <div class="seg plain" role="group" aria-label="Change" data-types>${types.map(([k, l]) =>
          `<button data-type="${k}"${c.type === k ? ' class="on"' : ''}>${l}</button>`).join('')}</div>
        ${options}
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
      <div class="pal-closure" data-closure></div>
      <div class="pal-hint"><span class="error" data-error hidden></span><span data-hint></span></div>
      <div class="popover" data-details hidden><dl class="plan-rows" data-rows></dl>
        <div class="pal-note">A plan is only drawn: nothing is built, closed or spent yet.</div></div>`;
    pal.hidden = false;
    const q = (sel) => pal.querySelector(sel);
    q('[data-types]').onclick = (e) => {
      const b = e.target.closest('[data-type]');
      if (!b || b.dataset.type === this.type) return;
      this.type = b.dataset.type; // (the other parts keep their work)
      this.lastK = null;
      if (this.type === 'platforms' && this.platforms.more.length) this.hooks.fit(this.platforms.list(this.platforms.kinds[0]).map((s) => [s.lon, s.lat]));
      this.renderPanel();
      this.update();
    };
    const grades = q('[data-grades]');
    if (grades) grades.onclick = (e) => {
      const b = e.target.closest('[data-grade]');
      if (!b) return;
      this.snapshot();
      c.grade = b.dataset.grade;
      grades.querySelectorAll('[data-grade]').forEach((x) => x.classList.toggle('on', x === b));
      this.update();
    };
    const kindSeg = q('[data-kinds]');
    if (kindSeg) kindSeg.onclick = (e) => {
      const k = e.target.closest('[data-kind]')?.dataset.kind;
      if (!k || k === c.kind) return;
      this.snapshot();
      this.pickAll(c, k);
      this.renderPanel();
      this.update();
    };
    const details = (open) => {
      q('[data-details]').hidden = !open;
      q('[data-act="details"]').setAttribute('aria-expanded', String(open));
    };
    pal.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = () => ({ save: () => this.save(), cancel: () => this.cancel(), undo: () => this.undo(),
        all: () => { this.snapshot(); if (c.at.length) c.at = []; else this.pickAll(c, c.kind); this.update(); },
        delete: () => this.remove(), details: () => details(q('[data-details]').hidden) })[b.dataset.act]();
    });
  }

  refresh() {
    const d = this.draft;
    if (!d) return;
    const ev = this.ev;
    // The kinds with work in them, dotted.
    this.palette.querySelectorAll('[data-type]').forEach((b) => {
      const j = d.parts.findIndex((x) => x.type === b.dataset.type);
      b.classList.toggle('has', j >= 0 && !ev.parts[j].nothing);
    });
    const pe = ev.parts[d.parts.indexOf(this.part())];
    const q = (sel) => this.palette.querySelector(sel);
    q('[data-hint]').textContent = this.type !== 'stations' ? HINTS[this.type] : this.line.mode === 'regional'
      ? 'To add a station, select a stretch, then click it again (1 km or more from the next). Click a station to close it.'
      : this.line.own ? 'Click a station to close it. To add one, select stretches, then click the selected track.' : HINTS[this.type];
    if (this.type === 'regrade' && this.stretches.units.some((x) => !canRegrade(this.line, this.stretches, x.u))) q('[data-hint]').append(' Extensions keep the grade they were built at.');
    if (this.type === 'platforms') {
      const c = this.part();
      const n = { ready: 0, busy: 0, todo: 0, skip: 0 };
      for (const s of platformView(d, this.platforms).stations) n[s.state]++;
      q('[data-key]').innerHTML = [['ready', 'ready'], ['busy', 'under way'], ['todo', 'to rebuild'], ['skip', 'left out']].filter(([k]) => n[k])
        .map(([k, l]) => `<i class="plat-sw ${k}"></i>${n[k]} ${l}`).join(' ');
      const all = q('[data-act="all"]');
      all.textContent = c.at.length ? 'Leave all out' : 'Pick all';
      all.hidden = !(n.todo + n.skip);
      if (!(n.todo + n.skip)) q('[data-hint]').textContent = '';
    }
    const n = ev.stationsIn.length;
    q('[data-stats]').innerHTML = !ev.nothing
      ? `${esc(changeTitle({ ...d, sel: ev.sel }, this.stretches, this.hooks.stationName))}${ev.sel.length ? ` · <b>${ev.km.toFixed(1)} km</b> · ${n} station${n === 1 ? '' : 's'}` : ''}${ev.nothing ? ''
        : ` · <b>${money(ev.cost)}</b> · about <b>${years(ev.days)}</b>${this.hooks.team?.(ev.cost, ev.days,
          tunnels(d) ? 1 : 0) ?? ''}`}`
      : this.type !== 'platforms' ? 'Click the line to select stretches.' : this.platforms.list(this.part().kind).some((s) => s.state === 'todo') ? 'No stations picked.' : 'Nothing left to rebuild.';
    q('[data-rows]').innerHTML = changeRows(ev, this.line).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
    // Closures, and the replacement bus for them.
    const cl = q('[data-closure]');
    if (ev.closedRuns?.length) {
      const bus = d.replacement ? this.hooks.busInfo(d.replacement) : '';
      cl.innerHTML = `<b>Closes ${ev.closedRuns.map((r) => esc(r.text)).join(', ')}</b> for about ${years(ev.days)}${ev.pieces.length
        ? `; trains run ${ev.pieces.map(esc).join(' and ')} meanwhile` : ''}.
        ${bus ? `<span class="bus-note">Replacement bus: ${bus}</span>` : '<span class="bus-note warn">No replacement bus: riders of the closed stretch lose it, and Community standing falls.</span>'}
        <button class="pal-btn" data-act="bus">${d.replacement ? 'Edit replacement bus' : 'Plan a replacement bus'}</button>`;
      cl.querySelector('[data-act="bus"]').onclick = () => this.hooks.replacement(this.draft, ev, this.isNew);
    } else cl.innerHTML = ev.sel.length && !ev.problems.length ? 'No closures: the line keeps running.' : '';
    cl.hidden = !cl.innerHTML;
    const err = q('[data-error]');
    // The plan's problems, and the part being edited's own while it has nothing to do (an empty part is left out).
    const problems = [...new Set([...(ev.nothing ? [] : ev.problems), ...(pe?.nothing && this.type !== 'platforms' && (pe.sel.length || ev.nothing) ? pe.problems : [])])];
    err.hidden = !problems.length;
    err.textContent = problems.join(' · ');
    q('[data-act="save"]').disabled = ev.nothing;
    q('[data-act="undo"]').disabled = !this.history.length;
  }

  save() {
    const d = this.draft;
    d.parts = d.parts.filter((_, j) => !this.ev.parts[j].nothing);
    for (const p of d.parts) if (p.type === 'convert') p.sel = this.stretches.units.map((x) => x.u);
    if (!this.ev.closedRuns?.length) d.replacement = null;
    this.close();
    this.hooks.onSave(d);
  }

  cancel() {
    this.close();
    this.hooks.onClose();
  }

  remove() {
    if (!confirm('Delete this change plan?')) return;
    const id = this.draft.id;
    this.close();
    this.hooks.onDelete(id);
  }
}

// The panel for a saved change plan.
export function showChange(panel, plan, line, ev, title, { onEdit, onClose, busInfo }) {
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${chip(line)} ${esc(title)}</h2>
    <div class="kind">Change to ${esc(line.name)} · plan, not built</div>
    <dl>${changeRows(ev, line).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}
      ${ev.closedRuns?.length ? `<dt>Replacement bus</dt><dd>${plan.replacement ? busInfo(plan.replacement) : 'none planned'}</dd>` : ''}</dl>
    ${ev.note ? `<div class="note">${esc(ev.note)}</div>` : ''}
    ${ev.problems.length ? `<div class="note warn">To fix before building: ${esc(ev.problems.join('; '))}.</div>` : ''}
    <div class="actions"><button data-act="edit" class="primary">Edit plan</button></div>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="edit"]').onclick = onEdit;
}
