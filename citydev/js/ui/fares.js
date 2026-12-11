// The Fares page of the Finance tab (SPEC §8.1, M4 stage 3): edit the fare policy (sim/fares.js) and apply it
// from the next midnight. Drawn on its own, apart from the books that redraw every second, so typing isn't lost.

import { DEFAULT_FARES, normalizeFares, RIDER_TYPES } from '../sim/fares.js';

const dollars = (x) => `$${x.toFixed(2)}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// el: the element to draw in. fin: the Finance (fares in effect, pending). apply(policy): send it to the
// simulation for midnight. capped(): riders past the cap yesterday, or null.
export class FaresPanel {
  constructor(el, fin, apply, capped) {
    this.el = el;
    this.fin = fin;
    this.apply = apply;
    this.capped = capped;
    this.draft = structuredClone(fin.pendingFares ?? fin.fares);
    el.addEventListener('input', (e) => this.onInput(e));
    el.addEventListener('click', (e) => this.onClick(e));
    this.draw();
  }

  onInput(e) {
    const t = e.target;
    const k = t.dataset.k;
    if (!k) return;
    const v = t.type === 'checkbox' ? t.checked : t.value === '' ? NaN : +t.value;
    if (k.startsWith('d.')) this.draft.discount[k.slice(2)] = v;
    else this.draft[k] = v;
    this.refresh();
  }

  onClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.structure) { this.draft.structure = b.dataset.structure; this.draw(); }
    if (b.dataset.act === 'apply') {
      const p = normalizeFares(this.draft);
      this.draft = structuredClone(p);
      this.apply(same(p, this.fin.fares) ? null : p);
      this.draw();
    }
    if (b.dataset.act === 'undo') { this.draft = structuredClone(this.fin.fares); this.apply(null); this.draw(); }
    if (b.dataset.act === 'ttc') { this.draft = structuredClone(DEFAULT_FARES); this.draw(); }
  }

  // The whole section, when its shape changes (structure, applied, a new day).
  draw() {
    const d = this.draft;
    const num = (k, v, step, unit, pre = '') => `<label class="fare-num">${pre}<input type="number" min="0" step="${step}" data-k="${k}" value="${v}">${unit}</label>`;
    this.el.innerHTML = `
      <div class="fare-seg">
        <button data-structure="flat" aria-pressed="${d.structure === 'flat'}">Flat</button>
        <button data-structure="distance" aria-pressed="${d.structure === 'distance'}">By distance</button>
      </div>
      <div class="fare-grid">
        ${d.structure === 'flat'
          ? `<span>Adult fare</span>${num('adult', d.adult, 0.05, '', '$')}<b class="fare-eq"></b>`
          : `<span>To board</span>${num('base', d.base, 0.05, '', '$')}<b class="fare-eq"></b>
             <span>Per km</span>${num('perKm', d.perKm, 0.01, '', '$')}<b class="fare-eq" data-eq="km5"></b>
             <span>At most</span>${num('most', d.most, 0.25, '', '$')}<b class="fare-eq"></b>`}
      </div>
      <div class="fare-sub">Discounts <span class="soft">off the adult fare</span></div>
      <div class="fare-grid">
        ${RIDER_TYPES.map(([k, label, who]) => `<span>${label} <span class="soft">${who}</span></span>${num(`d.${k}`, d.discount[k], 1, '%')}<b class="fare-eq" data-eq="${k}"></b>`).join('')}
        <span>Off-peak <span class="soft">outside rushes</span></span>${num('offPeak', d.offPeak, 5, '%')}<b class="fare-eq"></b>
      </div>
      <div class="fare-grid">
        <span>Monthly cap <span class="soft">paid trips, 0 = none</span></span>${num('cap', d.cap, 1, '')}<b class="fare-eq" data-eq="cap"></b>
      </div>
      <label class="fare-check"><input type="checkbox" data-k="goLocal"${d.goLocal ? ' checked' : ''}>
        <span>GO and UP inside the city at the local fare</span></label>
      <div class="fare-actions">
        <button data-act="apply" class="primary">Apply at midnight</button>
        <button data-act="undo">Undo</button>
        <button data-act="ttc" title="Today's TTC PRESTO fares">TTC fares</button>
      </div>
      <div class="fin-note" data-status></div>`;
    this.refresh();
  }

  // The figures that follow the inputs, the buttons and the status line.
  refresh() {
    const p = normalizeFares(this.draft);
    const full = p.structure === 'flat' ? p.adult : Math.min(p.most, p.base + 5 * p.perKm);
    const at = p.structure === 'flat' ? '' : ' at 5 km';
    for (const [k] of RIDER_TYPES) {
      const el = this.el.querySelector(`[data-eq="${k}"]`);
      el.textContent = p.discount[k] >= 100 ? 'free' : dollars(full * (1 - p.discount[k] / 100));
    }
    const km5 = this.el.querySelector('[data-eq="km5"]');
    if (km5) { km5.textContent = `5 km ${dollars(full)}`; km5.title = 'An adult fare for 5 km'; }
    this.el.querySelector('[data-eq="cap"]').textContent = p.cap ? `≤ $${Math.round(p.cap * full)}` : '';
    this.el.querySelector('[data-eq="cap"]').title = p.cap ? `The most an adult pays in a month${at}` : '';
    const pending = this.fin.pendingFares;
    const changed = !same(p, pending ?? this.fin.fares);
    this.el.querySelector('[data-act="apply"]').disabled = !changed;
    this.el.querySelector('[data-act="undo"]').disabled = !changed && !pending;
    const capped = this.capped();
    const status = [];
    if (pending) status.push('<b>New fares from midnight.</b>');
    else if (changed) status.push('Not applied yet.');
    status.push('Fare changes take effect at the next midnight. Riders weigh the fare against their time, so cheaper fares win riders and lose revenue a trip.');
    if (capped) status.push(`Yesterday ${Math.round(capped).toLocaleString('en-CA')} riders were past the monthly cap.`);
    this.el.querySelector('[data-status]').innerHTML = status.join(' ');
  }
}
