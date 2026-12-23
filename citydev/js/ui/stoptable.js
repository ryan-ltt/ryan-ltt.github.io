// Stops in a table with their riders over the last 24 hours: a line's Stations subtab (its own riders only) and the Stations
// tab (the whole network). A column's header sorts by it: most first, then least, then the order the rows came in.

const COLUMNS = {
  waiting: ['Waiting', 'Waiting now'],
  on: ['Boarded', 'Boarded in the last 24 hours'],
  from: ['From', 'Came out of a new development and boarded here'],
  to: ['To', 'Got off here for a new development'],
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n = (x) => (x ? Math.round(x).toLocaleString('en-CA') : '–');
// A corner's name, short: "Pharmacy Avenue at Craigton Drive" → "Pharmacy at Craigton" (the whole name on hover).
const short = (s) => (s.includes(' at ') ? s.replace(/ (Avenue|Road|Street|Drive|Boulevard|Crescent)\b/g, '') : s);

export class StopTable {
  // sort: {key, dir} (key null: as they come), kept by the caller and changed here. onSort(): it was changed. onPick(row): clicked.
  constructor(el, { columns, sort, ranked = false, onPick, onSort }) {
    Object.assign(this, { el, columns, sort, ranked, rows: [] });
    el.classList.add('stops');
    el.style.setProperty('--cols', columns.length);
    el.onclick = (e) => {
      const h = e.target.closest('[data-sort]');
      if (h) {
        const k = h.dataset.sort;
        if (sort.key !== k) Object.assign(sort, { key: k, dir: -1 });
        else if (sort.dir < 0) sort.dir = 1;
        else Object.assign(sort, ranked ? { dir: -1 } : { key: null, dir: -1 });
        this.draw();
        onSort?.();
        return;
      }
      const r = e.target.closest('[data-stop-row]');
      if (r) onPick(this.rows.find((x) => x.id === r.dataset.stopRow));
    };
  }

  // rows: [{id, name, lon, lat, chips, waiting, on, from, to}]. Under the pointer the order holds still: only the numbers change.
  set(rows) {
    this.rows = rows;
    const drawn = [...this.el.querySelectorAll('[data-stop-row]')];
    if (!drawn.length || !this.el.matches(':hover')) { this.draw(); return; }
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const row of drawn) {
      const r = byId.get(row.dataset.stopRow);
      if (r) this.columns.forEach((c, i) => { row.children[i + 1].textContent = n(r[c]); });
    }
  }

  draw() {
    const { key, dir } = this.sort;
    const rows = key ? [...this.rows].sort((a, b) => dir * (a[key] - b[key])) : this.rows;
    const arrow = (c) => (key === c ? (dir > 0 ? ' ↑' : ' ↓') : '');
    this.el.innerHTML = `<div class="st-head"><span>Last 24 hours</span>
        ${this.columns.map((c) => `${c === 'from' ? '<em>New developments</em>' : ''}<button data-sort="${c}" title="${COLUMNS[c][1]}">${COLUMNS[c][0]}${arrow(c)}</button>`).join('')}</div>
      ${rows.map((r, i) => `<button class="st-row" data-stop-row="${esc(r.id)}"><span class="st-name">${this.ranked && dir < 0 ? `<i>${i + 1}</i>` : ''}<b title="${esc(r.name)}">${esc(short(r.name))}</b>${r.chips ?? ''}</span>${
        this.columns.map((c) => `<span>${n(r[c])}</span>`).join('')}</button>`).join('')}`;
  }
}
