// The park-and-ride tool (M7 stage 6, Build → Park-and-ride): pick a surface lot or a garage, its spaces and the day's fee, then
// click a site near a station. It is built like any development (game/developments.js).

import { money } from '../game/finance.js';

const n0 = (x) => Math.round(x).toLocaleString('en-CA');
export const PARKTOOL = { withinM: 400, step: 100, spaces: { parklot: [100, 800], garage: [200, 2000] }, fee: [0, 15], buildDays: { parklot: 5, garage: 21 },
  convert: 2e3 }; // fitting out a lot that is already there, per space

export class ParkTool {
  // hooks: {available() → dollars, near(lon, lat) → {name, m} the nearest station, plan(draft) → Promise {site…, spaces, land, build, clash, lot} or
  //   {error}, preview(plan or null), show(on) (the area round the stations, and the lots), onBuild(draft, plan) → whether it could be paid, onClose()}
  constructor(map, palette, hooks) {
    Object.assign(this, { map, palette, hooks });
    this.draft = null;
  }

  get active() { return this.draft !== null; }

  open() {
    this.draft = { form: 'parklot', spaces: 400, fee: 5, at: null };
    this.plan = null;
    this.message = '';
    this.req = 0;
    this.map.getCanvas().style.cursor = 'crosshair';
    this.palette.hidden = false;
    this.hooks.show(true);
    this.render();
  }

  close() {
    this.draft = null;
    this.palette.hidden = true;
    this.palette.innerHTML = '';
    this.map.getCanvas().style.cursor = '';
    this.hooks.preview(null);
    this.hooks.show(false);
  }

  undo() {}

  hover() {}

  click(e) {
    const { lng, lat } = e.lngLat;
    const st = this.hooks.near(lng, lat);
    if (!st || st.m > PARKTOOL.withinM) {
      this.message = `Too far from a station: click inside the purple area, within ${PARKTOOL.withinM} m of a subway, LRT or GO station`;
      this.render();
      return;
    }
    this.draft.at = [lng, lat];
    this.draft.station = st.name;
    this.fit();
  }

  // The lot worked out where it was clicked, as the choices are now.
  async fit() {
    this.message = '';
    if (!this.draft.at) { this.render(); return; }
    const req = ++this.req;
    const p = await this.hooks.plan(this.draft);
    if (!this.active || req !== this.req) return;
    this.plan = p.error ? null : p;
    this.message = p.error ?? (p.clash ? `It overlaps ${p.clash}: pick another place, or fewer spaces` : '');
    this.hooks.preview(this.plan);
    this.render();
  }

  render() {
    const d = this.draft;
    const p = this.plan;
    const [lo, hi] = PARKTOOL.spaces[d.form];
    const btn = (k, label) => `<button data-form="${k}" class="${d.form === k ? 'on' : ''}" aria-pressed="${d.form === k}">${label}</button>`;
    const cost = p ? p.land + p.build : 0;
    const short = cost > this.hooks.available();
    const stats = !p ? '<span class="soft">Click a site inside the purple area. A click on a parking lot (grey, P) buys it and fits it out, with no paving to do.</span>'
      : `<b>${n0(p.spaces)} spaces</b> near ${p.station}${p.spaces < d.spaces ? ' (all its block has room for)' : ''}${p.lot ? ', on the parking lot there' : ''}<br>
        <b>${money(cost)}</b>: land ${money(p.land)}, building ${money(p.build)} · ${p.days} days · ${money(p.year)} a year to run${p.moves ? `<br>Clears the homes and workplaces of ${p.moves}, who move nearby` : ''}${p.green ? `<br>Takes green space: Community standing −${p.green}` : ''}`;
    const err = this.message || (short ? 'Not enough cash and credit for it' : '');
    this.palette.innerHTML = `
      <div class="pal-row">
        <div class="seg plain">${btn('parklot', 'Surface lot')}${btn('garage', 'Garage')}</div>
        <div class="actions"><button data-spaces="-1" aria-label="Fewer spaces"${d.spaces <= lo ? ' disabled' : ''}>−</button>
          <b class="dock-count">${n0(d.spaces)} spaces</b><button data-spaces="1" aria-label="More spaces"${d.spaces >= hi ? ' disabled' : ''}>+</button></div>
        <div class="actions"><button data-fee="-1" aria-label="$1 less"${d.fee <= PARKTOOL.fee[0] ? ' disabled' : ''}>−</button>
          <b class="dock-count">${d.fee ? `$${d.fee} a day` : 'Free'}</b><button data-fee="1" aria-label="$1 more"${d.fee >= PARKTOOL.fee[1] ? ' disabled' : ''}>+</button></div>
      </div>
      <div class="pal-row">
        <div class="pal-stats">${stats}</div>
        <div class="actions"><button data-act="cancel">Cancel</button>
          <button data-act="build" class="primary"${p && !p.clash && !short ? '' : ' disabled'}>Build it</button></div>
      </div>
      <div class="pal-hint">${err ? `<span class="error">${err}</span>` : ''}<span>People with a car drive to it and go on by transit. A garage costs about four times as
        much a space and leaves most of the land free. The land can be sold later, at what it is worth then, for homes.</span></div>`;
    const each = (sel, f) => this.palette.querySelectorAll(sel).forEach((b) => { b.onclick = () => f(b.dataset); });
    each('[data-form]', (b) => { d.form = b.form; const [a, z] = PARKTOOL.spaces[b.form]; d.spaces = Math.max(a, Math.min(z, d.spaces)); this.fit(); });
    each('[data-spaces]', (b) => { d.spaces += PARKTOOL.step * Number(b.spaces); this.fit(); });
    each('[data-fee]', (b) => { d.fee += Number(b.fee); this.render(); });
    each('[data-act]', (b) => (b.act === 'cancel' ? this.cancel() : this.build()));
  }

  async build() {
    if (!this.plan || this.plan.clash) return;
    const { draft, plan } = this;
    if (!(await this.hooks.onBuild(draft, plan))) this.render();
  }

  cancel() {
    this.close();
    this.hooks.onClose();
  }
}
