// The Lines tab (SPEC §9.1): every line and bus route in a table with live numbers from the simulation (riders
// today, vehicles running now, how full they are now), filtered by mode and sorted by any column. The rows are
// built when the lines, the filter or the sort change; the numbers are written into them each second, so the order
// holds still under the pointer until the player sorts again.

import { relShare } from './panels.js';

const FILTERS = [
  ['all', 'All'],
  ['rapid', 'Subway & LRT'],
  ['streetcar', 'Streetcar'],
  ['regional', 'GO & UP'],
  ['bus', 'Buses'],
];
const COLUMNS = [
  ['name', 'Line', ''],
  ['riders', 'Riders', 'Riders today'],
  ['running', 'Running', 'Vehicles running now'],
  ['full', 'Full', 'How full the vehicles running now are, on average'],
  ['ontime', 'On time', 'Buses and streetcars: timepoint departures on time this week (1 min early to 5 late)'],
];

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
    this.selected = null;
    el.addEventListener('click', (e) => {
      const f = e.target.closest('[data-filter]');
      if (f) { this.filter = f.dataset.filter; this.draw(); return; }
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
    if (c === 'riders') return s.boardings;
    if (c === 'running') return s.vehicles;
    if (c === 'ontime') { const w = s.reliability?.week; return w?.timed ? w.onTime / w.timed : -1; }
    return s.vehicles && r.cap ? s.onBoard / (s.vehicles * r.cap) : 0;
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
      <div class="ltable">
        <div class="lt-head">${COLUMNS.map(([c, label, title]) =>
          `<button data-sort="${c}" title="${title || 'Sort'}">${label}${arrow(c)}</button>`).join('')}</div>
        ${rows.map((r) => `<button class="lt-row${r.id === this.selected ? ' selected' : ''}" data-row="${esc(r.id)}">
          <span class="lt-name">${r.chip}<span>${esc(r.name)}</span></span>
          <span data-c="riders"></span><span data-c="running"></span>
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
      row.querySelector('[data-c="riders"]').textContent = s ? fmt(s.boardings) : '—';
      row.querySelector('[data-c="running"]').textContent = s ? fmt(s.vehicles) : '—';
      const f = this.value(r, 'full');
      const cell = row.querySelector('[data-c="full"]');
      cell.querySelector('i').style.width = `${Math.min(100, f * 100)}%`;
      cell.querySelector('i').className = f > 0.9 ? 'hot' : f > 0.6 ? 'warm' : '';
      cell.querySelector('b').textContent = s?.vehicles ? `${Math.round(f * 100)}%` : '';
      row.querySelector('[data-c="ontime"]').textContent = s?.reliability ? relShare(s.reliability.week, 'onTime') : '';
    }
  }

  select(id) {
    this.selected = id;
    for (const [rid, row] of this.byId ?? []) row.classList.toggle('selected', rid === id);
  }
}
