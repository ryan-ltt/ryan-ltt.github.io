// The Lines tab (SPEC §9.1): every line and bus route in a table with numbers from the simulation over the last 24
// hours (riders, riders left at a stop, vehicles running and how full they are: in the busiest hour or on average,
// a toggle), filtered by mode and sorted by any column. The rows are
// built when the lines, the filter or the sort change; the numbers are written into them each second, so the order
// holds still under the pointer until the player sorts again.

import { relShare } from './panels.js';

export const FILTERS = [
  ['all', 'All'],
  ['rapid', 'Subway & LRT'],
  ['streetcar', 'Streetcar'],
  ['regional', 'GO & UP'],
  ['bus', 'Buses'],
];
const COLUMNS = [
  ['name', 'Line', ''],
  ['riders', 'Riders', 'Riders in the last 24 hours'],
  ['left', 'Left', 'Riders left at a stop by a full vehicle in the last 24 hours'],
  ['running', 'Running', { peak: 'Vehicles running in the busiest hour of the last 24', avg: 'Vehicles running, on average over the last 24 hours' }],
  ['full', 'Full', { peak: 'How full the vehicles were in the fullest hour of the last 24', avg: 'How full the vehicles were, on average over the last 24 hours' }],
  ['ontime', 'On time', 'Buses and streetcars: timepoint departures on time this week (1 min early to 5 late)'],
];
const MODES = [['peak', 'Peak hour'], ['avg', 'Average']];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (n) => (n >= 1e5 ? `${Math.round(n / 1000)}k` : n >= 1e4 ? `${(n / 1000).toFixed(1)}k` : Math.round(n).toLocaleString('en-CA'));

export class LineTable {
  // el: where to draw. onPick(id): a row was clicked. onNew(): the new-route row.
  constructor(el, { onPick, onNew }) {
    this.el = el;
    this.rows = []; // {id, chip, name, group, cap}, in the network's order
    this.stats = {};
    this.filter = 'all';
    this.sort = null; // [column, direction] or null for the network's order
    this.mode = 'peak'; // Running and Full: the busiest hour of the last 24 ('peak') or the 24 hours' average ('avg')
    this.selected = null;
    el.addEventListener('click', (e) => {
      const f = e.target.closest('[data-filter]');
      if (f) { this.filter = f.dataset.filter; this.draw(); return; }
      const m = e.target.closest('[data-mode]');
      if (m) { this.mode = m.dataset.mode; this.draw(); return; }
      const h = e.target.closest('[data-sort]');
      if (h) {
        const c = h.dataset.sort;
        // name: A→Z then back to the network's order; numbers: biggest first, smallest first, network's order.
        const first = c === 'name' ? 1 : -1;
        this.sort = this.sort?.[0] !== c ? [c, first] : this.sort[1] === first ? [c, -first] : null;
        this.draw();
        return;
      }
      if (e.target.closest('[data-new]')) { onNew(); return; }
      const r = e.target.closest('[data-row]');
      if (r) onPick(r.dataset.row);
    });
  }

  setRows(rows) {
    this.rows = rows;
    this.draw();
  }

  value(r, c) {
    const s = this.stats[r.id];
    if (c === 'name') return r.name;
    if (!s) return 0;
    const d = s.day;
    const peak = this.mode === 'peak';
    if (c === 'riders') return d?.riders ?? 0;
    if (c === 'left') return d?.left ?? 0;
    if (c === 'running') return (peak ? d?.runPeak : d?.runAvg) ?? 0;
    if (c === 'ontime') { const w = s.reliability?.week; return w?.timed ? w.onTime / w.timed : -1; }
    return (peak ? d?.fullPeak : d?.fullAvg) ?? 0;
  }

  draw() {
    const counts = Object.fromEntries(FILTERS.map(([f]) => [f, this.rows.filter((r) => f === 'all' || r.group === f).length]));
    let rows = this.rows.filter((r) => this.filter === 'all' || r.group === this.filter);
    if (this.sort) {
      const [c, dir] = this.sort;
      rows = [...rows].sort((a, b) => {
        const x = this.value(a, c);
        const y = this.value(b, c);
        return dir * (typeof x === 'string' ? x.localeCompare(y, 'en', { numeric: true }) : x - y);
      });
    }
    const arrow = (c) => (this.sort?.[0] === c ? (this.sort[1] > 0 ? ' ↑' : ' ↓') : '');
    this.el.innerHTML = `
      <div class="subtabs">${FILTERS.filter(([f]) => counts[f] || f === 'bus').map(([f, label]) =>
        `<button data-filter="${f}" aria-pressed="${this.filter === f}">${label}</button>`).join('')}</div>
      <div class="lt-mode"><span>Last 24 hours · running and full:</span>${MODES.map(([m, label]) =>
        `<button data-mode="${m}" aria-pressed="${this.mode === m}">${label}</button>`).join('')}</div>
      <div class="ltable">
        <div class="lt-head">${COLUMNS.map(([c, label, title]) =>
          `<button data-sort="${c}" title="${(title?.[this.mode] ?? title) || 'Sort'}">${label}${arrow(c)}</button>`).join('')}</div>
        ${rows.map((r) => `<button class="lt-row${r.id === this.selected ? ' selected' : ''}" data-row="${esc(r.id)}"${r.broken ? ` title="Not running: ${esc(r.broken.toLowerCase())}"` : ''}>
          <span class="lt-name">${r.chip}<span>${esc(r.name)}</span></span>
          <span data-c="riders"></span><span data-c="left"></span><span data-c="running"></span>
          <span class="lt-full" data-c="full"><i></i><b></b></span><span data-c="ontime"></span></button>`).join('')}
        ${this.filter === 'all' || this.filter === 'bus' ? '<button class="lt-new" data-new>+ New bus route <kbd>B</kbd></button>' : ''}
      </div>`;
    this.byId = new Map([...this.el.querySelectorAll('[data-row]')].map((e) => [e.dataset.row, e]));
    this.update(this.stats);
  }

  // stats: the worker's stats.lines, by line id.
  update(stats) {
    this.stats = stats ?? {};
    for (const r of this.rows) {
      const row = this.byId?.get(r.id);
      if (!row) continue;
      const s = this.stats[r.id];
      const d = s?.day;
      row.querySelector('[data-c="riders"]').textContent = d ? fmt(d.riders) : '—';
      row.querySelector('[data-c="left"]').textContent = d ? fmt(d.left) : '—';
      const run = this.value(r, 'running');
      row.querySelector('[data-c="running"]').textContent = d ? (run > 0 && run < 9.95 ? run.toFixed(1) : fmt(run)) : '—';
      if (r.broken) row.querySelector('[data-c="running"]').innerHTML = '<span class="neg">stopped</span>';
      const f = this.value(r, 'full');
      const cell = row.querySelector('[data-c="full"]');
      cell.querySelector('i').style.width = `${Math.min(100, f * 100)}%`;
      cell.querySelector('i').className = f > 0.9 ? 'hot' : f > 0.6 ? 'warm' : '';
      cell.querySelector('b').textContent = run ? `${Math.round(f * 100)}%` : '';
      row.querySelector('[data-c="left"]').classList.toggle('neg', (d?.left ?? 0) > 0);
      row.querySelector('[data-c="ontime"]').textContent = s?.reliability ? relShare(s.reliability.week, 'onTime') : '';
    }
  }

  select(id) {
    this.selected = id;
    for (const [rid, row] of this.byId ?? []) row.classList.toggle('selected', rid === id);
  }
}
