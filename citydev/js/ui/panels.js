// Details of a line, station, stop or zone (SPEC §9.1), drawn in the dock in place of the tab's page; its
// Back button (`.close`) returns to the tab.

const MODE_LABEL = {
  subway: 'Subway',
  lrt: 'LRT',
  streetcar: 'Streetcar',
  regional: 'Regional rail',
};

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function isLight(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 170;
}

export function chip(line) {
  const label = line.mode === 'regional' ? line.ref : line.ref.replace(/^(\d)$/, '$1');
  return `<span class="chip${isLight(line.colour) ? ' light' : ''}" style="background:${line.colour}">${esc(label)}</span>`;
}

// A line's number as a field that looks like its chip, for a line of yours: kept on Enter or leaving it, Escape puts
// it back. onNumber(v) → why it can't be that one, or null.
export const numberChip = (line) => `<input class="chip number-edit${isLight(line.colour) ? ' light' : ''}" style="background:${line.colour}" value="${esc(line.ref)}" size="3" maxlength="4" aria-label="Line number" title="Renumber">`;
export function numberField(el, onNumber) {
  let was = el.value;
  el.oninput = () => el.setCustomValidity('');
  el.onkeydown = (e) => {
    e.stopPropagation(); // (not the map's shortcuts)
    if (e.key === 'Enter') el.blur();
    if (e.key === 'Escape') { el.value = was; el.blur(); }
  };
  el.onchange = () => {
    const v = el.value.trim().toUpperCase();
    const why = !v || v === was ? null : /^[1-9]\d{0,2}[A-Z]?$/.test(v) ? onNumber(v) : 'A number like 7 or 85A';
    el.value = was = !v || why ? was : v;
    el.setCustomValidity(why ?? '');
    if (why) el.reportValidity();
  };
}

function hourChart(values, colour) {
  const max = Math.max(...values, 1);
  const w = 100 / values.length;
  const bars = values.map((v, h) => {
    const height = (v / max) * 48;
    return `<rect x="${h * w + 0.4}" y="${50 - height}" width="${w - 0.8}" height="${height}" rx="0.8" fill="${colour}"><title>${h}:00 · ${v} trips</title></rect>`;
  }).join('');
  return `<svg viewBox="0 0 100 56" preserveAspectRatio="none">${bars}
    <line x1="0" y1="50.5" x2="100" y2="50.5" style="stroke: var(--border)" stroke-width="0.6"/></svg>`;
}

const fmt = (n) => n.toLocaleString('en-CA');

export function showLine(panel, line, stationCount, onClose) {
  const trips = line.weekdayTripsPerHour;
  const amPeak = Math.max(...trips.slice(6, 10));
  const headway = amPeak ? 60 / amPeak : null;
  const peakCap = Math.max(...line.weekdayCapacityPerHour.slice(6, 10));
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${chip(line)} ${esc(line.name)}</h2>
    <div class="kind">${MODE_LABEL[line.mode]} · inherited</div>
    <dl>
      <dt>Vehicle</dt><dd>${esc(line.vehicle.label)}</dd>
      <dt>Capacity</dt><dd>${line.vehicle.capacity ? fmt(line.vehicle.capacity) + ' riders' : '—'}</dd>
      <dt>AM peak</dt><dd>${amPeak ? `${+amPeak.toFixed(1)} trips/h · every ${headway < 10 ? headway.toFixed(1) : Math.round(headway)} min` : 'no service'}</dd>
      <dt>Peak capacity</dt><dd>${fmt(Math.round(peakCap))} riders/h</dd>
      ${stationCount ? `<dt>Stations in service</dt><dd>${stationCount}</dd>` : ''}
    </dl>
    <div class="chart-label">Weekday trips per hour, one direction</div>
    ${hourChart(trips, line.colour)}
    <div class="section">Now and the last 24 hours</div>
    <dl class="line-live">
      <dt>Riders, last 24 hours</dt><dd data-live="day.riders">…</dd>
      <dt>On board now</dt><dd data-live="onBoard">…</dd>
      <dt>Left on the platform, last 24 hours</dt><dd data-live="day.left">…</dd>
      <dt>${line.mode === 'streetcar' ? 'Streetcars' : 'Trains'} running now</dt><dd data-live="vehicles">…</dd>
      ${line.mode === 'streetcar' ? RELIABILITY : ''}
    </dl>
    ${line.mode === 'streetcar' ? '<div class="note">Streetcar stops are placed at cross streets about every 250 m, near where the real ones are.</div>' : ''}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
}

// Where along a line people were left behind on the last weekday measured (feedback after M6; the worker's ledger
// `where`): the two busiest directions' stops in order, those with 2%+ of the line's named with a bar; a click
// (data-place) flies the map there. In a line's or route's panel and a relief contract's. A time of day can be picked
// (player's ask, 2026-12-19): every period's list is drawn, and the choice shows one (kept for the next panel).
const LEFT_WHEN = [['all', 'All day', ''], ['1', 'AM rush', '6–10'], ['2', 'Midday', '10–15'], ['3', 'PM rush', '15–19'],
  ['4', 'Evening', '19–24'], ['0', 'Night', '0–6']]; // (SERVICE_PERIODS indices: a stop's x[4])
let leftWhen = 'all';
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-lb-when]');
  if (!b) return;
  leftWhen = b.dataset.lbWhen;
  const box = b.closest('[data-lb]');
  box.querySelectorAll('[data-lb-when]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  box.querySelectorAll('[data-lb-list]').forEach((x) => { x.hidden = x.dataset.lbList !== leftWhen; });
});

function whereLeftList(where, when) {
  const of = (x) => (when === 'all' ? x[1] : x[4]?.[when] ?? 0);
  const sum = (w) => w.stops.reduce((s, x) => s + of(x), 0);
  const total = where.reduce((a, w) => a + sum(w), 0);
  if (!total) return '<div class="note">Nobody was left behind then.</div>';
  const top = Math.max(...where.flatMap((w) => w.stops.map(of)));
  const dirs = where.filter((w) => sum(w) > 0).sort((a, b) => sum(b) - sum(a)).slice(0, 2);
  return dirs.map((w) => `<div class="lb-dir">Towards ${esc(w.to)} <span class="soft">· ${Math.round(sum(w)).toLocaleString('en-CA')}</span></div>
    <ol class="lb-stops">${w.stops.filter((x) => of(x) > 0 && of(x) >= total * 0.02)
    .map((x) => `<li><a href="#" data-place="${x[2]},${x[3]}">${esc(x[0])}</a><i style="width:${Math.round((of(x) / top) * 100)}%"></i>
      <span>${Math.round(of(x)).toLocaleString('en-CA')}</span></li>`).join('')}</ol>`).join('');
}

export function whereLeftHtml(where) {
  if (!where?.some((w) => w.stops.length)) return '';
  return `<div data-lb><div class="section">Where people are left behind <span class="soft">(last weekday)</span></div>
    <div class="lt-mode lb-when">${LEFT_WHEN.map(([k, label, hours]) => `<button data-lb-when="${k}" aria-pressed="${k === leftWhen}"${hours ? ` title="${hours}"` : ''}>${label}</button>`).join('')}</div>
    ${LEFT_WHEN.map(([k]) => `<div data-lb-list="${k}"${k === leftWhen ? '' : ' hidden'}>${whereLeftList(where, k)}</div>`).join('')}</div>`;
}

// Street lines' reliability rows (filled by updateLineLive).
export const RELIABILITY = `
    <dt title="Timepoint departures from 1 min early to 5 min late (TTC's standard)">On time</dt><dd data-rel="onTime">…</dd>
    <dt title="Departures within a quarter of the headway of the vehicle ahead">Bunched</dt><dd data-rel="bunched">…</dd>`;

// A reliability share as text: on time (timepoint departures on time) or bunched (stop departures bunched).
export function relShare(r, key) {
  const [n, of] = key === 'onTime' ? [r?.onTime, r?.timed] : [r?.bunched, r?.departed];
  return of ? `${Math.round((100 * n) / of)}%` : '—';
}

// Live ridership for the open line panel (people, from the simulation).
export function updateLineLive(panel, stats) {
  if (!stats) return;
  for (const el of panel.querySelectorAll('[data-live]')) el.textContent = fmt(Math.round(el.dataset.live.split('.').reduce((o, k) => o?.[k], stats) ?? 0));
  for (const el of panel.querySelectorAll('[data-rel]')) {
    const r = stats.reliability;
    el.textContent = r ? `${relShare(r.day, el.dataset.rel)} last 24 hours · ${relShare(r.week, el.dataset.rel)} last 7 days` : '—';
  }
}

// Live numbers for a stop or station (people): waiting now, boarded in the last 24 hours.
const STOP_LIVE = `<dl>
      <dt>Waiting now</dt><dd data-stop="waiting">…</dd>
    </dl>
    <div class="section">Last 24 hours</div>
    <dl>
      <dt>Boarded</dt><dd data-stop="on">…</dd>
      <dt>From new developments</dt><dd data-stop="from">…</dd>
      <dt>To new developments</dt><dd data-stop="to">…</dd>
    </dl>`;

export function updateStopLive(panel, m) {
  for (const el of panel.querySelectorAll('[data-stop]')) el.textContent = fmt(Math.round(m[el.dataset.stop]));
}

// A development's people (homes × people a home × how full it is, rounded to tens; user's ask, 2026-12-17).
const residentsText = (d) => {
  const full = Math.round((d.homes * d.perHome) / 10) * 10;
  const now = Math.round((d.homes * d.perHome * d.occupancy) / 10) * 10;
  return d.occupancy >= 1 ? `about ${fmt(full)}` : d.occupancy > 0 ? `about ${fmt(now)} now, ${fmt(full)} when full` : `about ${fmt(full)} when full`;
};

// A development (M6 stage 3): what it is, where it is in its construction, and what it holds.
export function showDevelopment(panel, d, { useLabel, formLabel, stage, contract, money, partner, onContract }, onGo, onClose, onDemolish = null) {
  const moved = d.displaced && (d.displaced.res || d.displaced.jobs)
    ? `<dt>Displaced</dt><dd>${[d.displaced.res && `${fmt(d.displaced.res)} residents`, d.displaced.jobs && `${fmt(d.displaced.jobs)} jobs`].filter(Boolean).join(', ')}<small>moved nearby${d.homes ? '; residents first in line for its homes' : ''}</small></dd>` : '';
  const fmtLot = d.lot ? `<dt>Built on</dt><dd>a parking lot<small>${fmt(d.lot.spaces)} parking spaces gone</small></dd>` : '';
  const storeys = Math.round(d.massing.height / (d.use === 'offices' ? 4 : 3.3));
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(d.name)}</h2>
    <div class="kind">${esc(useLabel)}${formLabel === useLabel ? '' : ` · ${esc(formLabel)}`}${d.massing.towers > 1 ? ` (${d.massing.towers} towers)` : ''}</div>
    <dl>
      <dt>Stage</dt><dd>${esc(stage)}</dd>
      ${d.seats ? `<dt>Pupils</dt><dd>${fmt(d.seats)}</dd>` : ''}
      ${d.homes ? `<dt>Homes</dt><dd>${fmt(d.homes)}</dd><dt>Residents</dt><dd>${residentsText(d)}</dd>` : ''}
      ${d.jobs ? `<dt>Jobs</dt><dd>${fmt(d.jobs)}</dd>` : ''}
      <dt>Height</dt><dd>${storeys} storey${storeys > 1 ? 's' : ''} (${Math.round(d.massing.height)} m)</dd>
      <dt>Floor area</dt><dd>${fmt(Math.round(d.massing.floorM2 / 100) * 100)} m²</dd>
      <dt>Cost</dt><dd>${money(d.cost)}</dd>
      ${fmtLot}
      ${moved}
      <dt>Contract</dt><dd>${onContract ? `<a href="#" data-act="contract">${esc(contract)}</a>` : esc(contract)}</dd>
      ${partner ? `<dt>${d.partner.public ? 'Yours' : 'Your share'}</dt><dd>${esc(partner)}</dd>` : ''}
    </dl>
    <div class="actions">${onDemolish ? '<button data-act="demolish" class="danger">Demolish</button>' : ''}<button data-act="go" class="primary">Go to the site</button></div>`;
  if (onDemolish) panel.querySelector('[data-act="demolish"]').onclick = onDemolish;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="go"]').onclick = onGo;
  panel.querySelector('[data-act="contract"]')?.addEventListener('click', (e) => { e.preventDefault(); onContract(); });
}

// A park-and-ride lot of yours (M7 stage 6). use: [cars now, most on a day, spaces] or undefined until known.
export const lotUseText = ([now, most, spaces]) => `${fmt(now)}<small>${most ? `${fmt(most)} at most lately${most >= spaces ? ': it fills up' : ''}` : 'none yet'}</small>`;
export function showParkRide(panel, d, { form, stage, money, use, worth, maxFee, year }, { onGo, onFee, onSell, onClose }) {
  const moved = d.displaced && (d.displaced.res || d.displaced.jobs)
    ? `<dt>Displaced</dt><dd>${[d.displaced.res && `${fmt(d.displaced.res)} residents`, d.displaced.jobs && `${fmt(d.displaced.jobs)} jobs`].filter(Boolean).join(', ')}<small>moved nearby</small></dd>` : '';
  const open = d.state === 'open';
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(d.name)}</h2>
    <div class="kind">Park-and-ride · ${esc(form)}</div>
    <dl>
      <dt>Stage</dt><dd>${esc(stage)}</dd>
      <dt>Spaces</dt><dd>${fmt(d.spaces)}</dd>
      ${open ? `<dt>Cars there now</dt><dd id="lot-use">${use ? lotUseText(use) : '…'}</dd>` : ''}
      <dt>Fee</dt><dd class="stepper"><button data-fee="-1" aria-label="$1 less"${d.fee <= 0 ? ' disabled' : ''}>−</button> ${d.fee ? `$${d.fee} a day` : 'Free'}
        <button data-fee="1" aria-label="$1 more"${d.fee >= maxFee ? ' disabled' : ''}>+</button></dd>
      <dt>Cost</dt><dd>${money(d.cost)}<small>${year} a year to run</small></dd>
      ${moved}
      <dt>Its land is worth</dt><dd>${money(worth)}</dd>
    </dl>
    <p class="note">People with a car near here, and drivers from outside the city, leave it and go on by transit. Sold, the land goes to a developer for homes.</p>
    <div class="actions"><button data-act="go" class="primary">Go to it</button>${open ? '<button data-act="sell">Sell the land</button>' : ''}</div>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="go"]').onclick = onGo;
  panel.querySelectorAll('[data-fee]').forEach((b) => { b.onclick = () => onFee(d.fee + Number(b.dataset.fee)); });
  twice(panel.querySelector('[data-act="sell"]'), `Sell for ${money(worth)}?`, onSell);
}

// A button that asks once more before it does something that can't be undone.
function twice(button, ask, f) {
  if (!button) return;
  button.onclick = () => { button.textContent = ask; button.classList.add('danger'); button.onclick = f; };
}

// A pricing area of yours (M7 stage 6). was, now: vehicles driving in at its hours (a levy: cars parked for work) on a weekday, before it
// began and lately, or null until counted.
export function showArea(panel, a, { title, price, hours, was, now, year, day, several }, { onEdit, onRemove, onClose }) {
  const charge = a.type === 'charge';
  const n = (x) => fmt(Math.round(x / 100) * 100);
  const ch = was && now !== null ? Math.round((now / was - 1) * 100) : null;
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(a.name)}</h2>
    <div class="kind">${esc(title)}</div>
    <dl>
      <dt>Price</dt><dd>${price}<small>${charge ? 'to drive in, once a day' : 'for work; a third for a shorter stop'}</small></dd>
      ${hours ? `<dt>Hours</dt><dd>${hours.label}<small>${hours.note}</small></dd>` : ''}
      <dt>${charge ? 'Vehicles driving in' : 'Cars parked for work'}</dt>
      <dd>${now === null ? 'Not yet<small>counted over the next weekday</small>' : `${n(now)}<small>a weekday${charge ? ', at its hours' : ''}</small>`}${ch === null ? '' : `<small>${ch > 0 ? '+' : ch < 0 ? '−' : ''}${Math.abs(ch)}% from ${n(was)} before</small>`}</dd>
      ${day ? `<dt>Took in yesterday</dt><dd>${day}${several ? '<small>all of them together</small>' : ''}</dd>` : ''}
      <dt>To run</dt><dd>${year}<small>a year</small></dd>
    </dl>
    <p class="note">${charge ? 'It takes a few days to settle: the count is of the last weekday, and drivers learn the roads as they change.' : 'Each weekday’s count is ready the day after.'}</p>
    <div class="actions"><button data-act="edit" class="primary">Change it</button><button data-act="remove">Remove</button></div>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="edit"]').onclick = onEdit;
  twice(panel.querySelector('[data-act="remove"]'), 'Remove it?', onRemove);
}

// A city building's panel (clicked on the map): what it is, its height, and its people now. v: {name, kind, cats,
// height, residents, jobs, students}; residents etc. null when the simulation has none there.
export function showBuilding(panel, v, onClose, onDemolish = null) {
  const storeys = Math.max(1, Math.round(v.height / 3.3));
  const row = (label, n) => (n ? `<dt>${label}</dt><dd>${fmt(Math.round(n / 10) * 10 || n)}</dd>` : '');
  const people = v.residents || v.jobs || v.students;
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(v.name || v.kind)}</h2>
    ${v.name ? `<div class="kind">${esc(v.kind)}</div>` : ''}
    <dl>
      <dt>Height</dt><dd>${storeys} storey${storeys > 1 ? 's' : ''} (${Math.round(v.height)} m)</dd>
      ${row('Residents', v.residents)}
      ${row('Jobs', v.jobs)}
      ${v.jobs && v.cats.length ? `<dt>Work</dt><dd>${esc(v.cats.join(', '))}</dd>` : ''}
      ${row('Pupils and students', v.students)}
    </dl>
    <p class="note">${people ? 'People as the simulation has them now, rounded: those who moved to a development are gone.'
      : 'No one lives or works here in the simulation.'} Outline and height: City of Toronto 3D Massing.</p>
    ${onDemolish ? '<div class="actions"><button data-act="demolish" class="danger">Demolish</button></div>' : ''}`;
  if (onDemolish) panel.querySelector('[data-act="demolish"]').onclick = onDemolish;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
}

// Your own design for a partnership (development look stage 2b): where to start from, its parts (each changed
// here or dragged on the map), the mix of homes, parking, and live numbers against the site's as-of-right limits.
// v: designView in main.js; on: {start, select, add, set, clone, remove, mix, parking (live), place, move, cancel}.
// Returns update(v) for the numbers alone (while a slider or a handle on the map moves).
export function showDesign(panel, v, on) {
  const stats = (v) => {
    const t = v.stats;
    const over = (x, lim) => (x > lim * 1.0001 ? ' class="neg"' : '');
    const allowed = (near, x) => (near ? `<small title="Three buildings this big stand within 300 m: the neighbours accept another">like its neighbours: ${x}</small>` : `<small>as of right: ${x}</small>`);
    const kinds = Object.entries(t.byType).filter(([, n]) => n > 0).map(([k, n]) => `${fmt(n)} ${v.unitLabels[k].toLowerCase()}`);
    if (t.units) kinds.push(`${fmt(t.units)} townhouses`);
    return `<dl>
      <dt>Height</dt><dd${over(t.height, t.limitH)}>${t.storeys} storey${t.storeys > 1 ? 's' : ''} (${t.height} m)${allowed(t.nearH, `${t.limitH} m`)}</dd>
      <dt>Floor area</dt><dd${over(t.fsi, t.limitFsi)}>${fmt(t.floorM2)} m², ${t.fsi.toFixed(1)}× the lot${allowed(t.nearFsi, `${t.limitFsi}×`)}</dd>
      ${v.offices ? `<dt>Jobs</dt><dd>${fmt(t.jobs)}${t.shopJobs ? `<small>${fmt(t.shopJobs)} in shops</small>` : ''}</dd>` : `<dt>Homes</dt><dd>${fmt(t.homes)}${kinds.length ? `<small>${kinds.join(', ')}</small>` : ''}</dd>
      <dt>Residents</dt><dd>about ${fmt(Math.round(t.people / 10) * 10)}</dd>
      ${t.jobs ? `<dt>Jobs</dt><dd>${fmt(t.jobs)} in shops</dd>` : ''}
      <dt>Parking</dt><dd>${fmt(t.cars)} car${t.cars === 1 ? '' : 's'}${t.levels ? ` (${t.levels} level${t.levels > 1 ? 's' : ''} underground)` : ''}, ${fmt(t.bikes)} bike${t.bikes === 1 ? '' : 's'}</dd>`}
      ${v.lot ? `<dt>Site</dt><dd>a parking lot<small>${fmt(v.lot.spaces)} parking spaces gone</small></dd>` : ''}
      ${v.green ? `<dt>Green space</dt><dd class="neg">Community standing −${v.green}</dd>` : ''}
      <dt>Displaces</dt><dd${v.under?.standing ? ' class="neg"' : ''}>${!v.under ? 'counting…' : v.under.lost ? 'not known<small>the simulation did not answer: reload the page with Ctrl+Shift+R</small>' : !(v.under.res || v.under.jobs) ? 'nobody: no homes or jobs here'
        : `${[v.under.res && `${fmt(v.under.res)} residents`, v.under.jobs && `${fmt(v.under.jobs)} jobs`].filter(Boolean).join(', ')}<small>${v.under.standing ? `Community standing −${v.under.standing}; ` : ''}they move nearby${v.offices ? '' : ', residents first in line for its homes'}</small>`}</dd>
      <dt>Cost</dt><dd>${v.money(t.cost)}${v.own ? '' : `<small>suggested: ${v.money(t.budget)}</small>`}</dd>
      <dt>${v.own ? 'You pay' : 'Your share'}</dt><dd><b>${v.money(t.share)}</b> now${v.own ? `<small>${v.payPct}% of the cost: no developer pays in</small>` : ''}</dd>
      <dt>Approval</dt><dd${t.approvalDays ? ' class="neg"' : ''}>${t.approvalDays ? `${t.approvalDays} days before work starts<small>Community standing −${t.standing}</small>` : 'None needed'}</dd>
      <dt>Build</dt><dd>${t.buildDays} days</dd>
      <dt>Your rent when full</dt><dd>${v.money(t.rentYear)} a year${v.own ? `<small>${v.offices ? '' : 'public housing: lower rents, '}all yours</small>` : ''}</dd>
    </dl>${v.clash ? `<p class="note neg">Its lot overlaps ${esc(v.clash)}: move or shrink it.</p>` : ''}${v.canAfford ? '' : `<p class="note neg">Not enough money (with credit) for ${v.own ? 'it' : 'your share'}.</p>`}`;
  };
  const opt = (key, val, label, on2) => `<button data-${key}="${val}" aria-pressed="${on2}">${esc(label)}</button>`;
  const num = (key, label, val, min, max, unit = '') => `<label class="dz-num"><span>${label}${unit ? ` (${unit})` : ''}</span>
    <input type="number" data-set="${key}" value="${val}" min="${min}" max="${max}" step="1"></label>`;
  const p = v.part;
  const partEditor = p ? `<div class="dz-part">
      <div class="dz-nums">
        ${num('storeys', 'Storeys', p.storeys, v.kinds[p.kind].storeys[0], v.kinds[p.kind].storeys[1])}
        ${p.kind === 'row' ? '' : num('step', 'Top storeys set back', p.step, 0, p.storeys - 1)}
        ${num('w', p.kind === 'row' ? 'Length' : 'Width', Math.round(p.w), 8, v.most[0], 'm')}
        ${num('d', 'Depth', Math.round(p.d), 8, v.most[1], 'm')}
      </div>
      ${v.kinds[p.kind].shapes.length > 1 ? `<div class="dz-opts">${v.kinds[p.kind].shapes.map((sh) => opt('shape', sh, v.shapeLabels[sh], sh === p.shape)).join('')}</div>` : ''}
      <div class="dz-opts">${Object.entries(v.mats).map(([m, l]) => opt('mat', m, l, m === p.mat)).join('')}</div>
      <div class="dz-opts">
        ${v.canCourt ? opt('court', p.court ? 0 : 1, 'Courtyard', !!p.court) : ''}
        ${v.canShop ? opt('retail', p.retail ? 0 : 1, 'Shops on the ground floor', !!p.retail) : ''}
        <button data-remove>Remove this part</button>
      </div>
    </div>` : '<p class="note">Click a part to shape it. Drag the gold dot to move the site, the white ones to shape the lot.</p>';
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(v.title)}</h2>
    <div class="kind">${esc(v.note)}</div>
    ${v.faces.length ? `<div class="section">Faces</div>
    <div class="dz-opts">${v.faces.map((f, i) => opt('face', i, f.label, f.on)).join('')}</div>` : ''}
    <div class="section">Start from</div>
    <div class="dz-opts">${v.starts.map(([f, l], i) => opt('start', f, `${l}${i === 0 ? ' · suits the site' : ''}`, false)).join('')}</div>
    <div class="section">Parts</div>
    <div class="dz-parts">${v.parts.map((x, k) => `<div><button data-sel="${k}" aria-pressed="${k === v.sel}"><b>${esc(x.label)}</b> ${esc(x.line)}</button>${k === v.sel ? '<button data-clone>Clone</button>' : ''}</div>`).join('')}</div>
    <div class="dz-opts">${v.adds.map(([a, l]) => `<button data-add="${a}">+ ${esc(l)}</button>`).join('')}
      <button data-draw aria-pressed="${v.drawing}">${v.drawing ? 'Click the corners, then the first again' : 'Draw a building'}</button></div>
    <div class="section">Lot</div>
    <div class="dz-opts"><button data-whole aria-pressed="${v.whole}">Whole block</button></div>
    ${partEditor}
    ${v.offices ? '' : `<div class="section">Homes</div>
    <div class="dz-mix">${Object.entries(v.mix).map(([k, w]) => `<span>${esc(v.unitLabels[k])}</span>
      <button data-mix="${k}" data-d="-10" aria-label="Fewer">−</button><b>${v.mixPct[k]}%</b><button data-mix="${k}" data-d="10" aria-label="More">+</button>`).join('')}</div>
    <div class="section">Parking <small>spaces a home</small></div>
    <label class="dz-num wide"><span>Cars</span><b class="dz-car">${v.car.toFixed(1)}</b></label>
    <input type="range" class="dz-range" data-park="car" min="0" max="1.5" step="0.1" value="${v.car}" aria-label="Car spaces a home">
    <label class="dz-num wide"><span>Bikes</span><b class="dz-bike">${v.bike.toFixed(1)}</b></label>
    <input type="range" class="dz-range" data-park="bike" min="0" max="2" step="0.1" value="${v.bike}" aria-label="Bike spaces a home">`}
    <div class="dz-stats">${stats(v)}</div>
    <div class="actions">
      <button data-act="place" class="primary"${v.canAfford && !v.clash && v.parts.length ? '' : ' disabled'}>Build it</button>
      <button data-act="move">Pick another spot</button>
    </div>`;
  panel.hidden = false;
  const q = (sel) => panel.querySelectorAll(sel);
  panel.querySelector('.close').onclick = on.cancel;
  q('[data-face]').forEach((b) => { b.onclick = () => on.face(+b.dataset.face); });
  q('[data-whole]').forEach((b) => { b.onclick = on.whole; });
  q('[data-start]').forEach((b) => { b.onclick = () => on.start(b.dataset.start); });
  q('[data-sel]').forEach((b) => { b.onclick = () => on.select(+b.dataset.sel === v.sel ? null : +b.dataset.sel); });
  q('[data-add]').forEach((b) => { b.onclick = () => on.add(b.dataset.add); });
  q('[data-set]').forEach((el) => { el.onchange = () => on.set(el.dataset.set, +el.value); });
  q('[data-shape]').forEach((b) => { b.onclick = () => on.set('shape', b.dataset.shape); });
  q('[data-mat]').forEach((b) => { b.onclick = () => on.set('mat', b.dataset.mat); });
  q('[data-court]').forEach((b) => { b.onclick = () => on.set('court', b.dataset.court === '1'); });
  q('[data-draw]').forEach((b) => { b.onclick = on.draw; });
  q('[data-retail]').forEach((b) => { b.onclick = () => on.set('retail', b.dataset.retail === '1'); });
  q('[data-clone]').forEach((b) => { b.onclick = on.clone; });
  q('[data-remove]').forEach((b) => { b.onclick = () => on.remove(); });
  q('[data-mix]').forEach((b) => { b.onclick = () => on.mix(b.dataset.mix, +b.dataset.d); });
  q('[data-park]').forEach((el) => {
    el.oninput = () => { panel.querySelector(`.dz-${el.dataset.park}`).textContent = (+el.value).toFixed(1); on.parking(el.dataset.park, +el.value); };
  });
  panel.querySelector('[data-act="place"]').onclick = on.place;
  panel.querySelector('[data-act="move"]').onclick = on.move;
  return (w) => {
    panel.querySelector('.dz-stats').innerHTML = stats(w);
    panel.querySelector('[data-act="place"]').disabled = !(w.canAfford && !w.clash && w.parts.length);
  };
}

// A bus or streetcar stop: its name and the routes (and rail lines) serving it. served: [{id, chip, name}].
export function showStop(panel, name, kind, served, onPick, onClose) {
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(name)}</h2>
    <div class="kind">${kind}</div>
    <div class="lines">${served.map((l) => `<button data-line="${l.id}" title="${esc(l.name)}">${l.chip}</button>`).join('')}</div>
    ${STOP_LIVE}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelectorAll('.lines button').forEach((b) => { b.onclick = () => onPick(b.dataset.line); });
}

const nameInput = (name) => `<input class="name-edit" value="${esc(name)}" aria-label="Station name" title="Rename this station">`;
export function showStation(panel, station, linesById, onPickLine, onClose, onRename, nameField) {
  const served = station.lines.map((id) => linesById[id]);
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${station.inCity ? nameInput(station.name) : esc(station.name)}</h2>
    <div class="kind">${served.length > 1 ? 'Interchange' : 'Station'}${station.inCity ? '' : ' · outside the city'}</div>
    <div class="lines">${served.map((l) => `<button data-line="${l.id}" title="${esc(l.name)}">${chip(l)}</button>`).join('')}</div>
    ${STOP_LIVE}
    ${station.inCity ? '' : '<div class="note">Outside the City of Toronto: part of the network, but not buildable.</div>'}`;
  panel.hidden = false;
  if (station.inCity) nameField(panel.querySelector('.name-edit'), onRename);
  panel.querySelector('.close').onclick = onClose;
  panel.querySelectorAll('.lines button').forEach((b) => { b.onclick = () => onPickLine(b.dataset.line); });
}

// A vehicle (clicked on the map): what it is doing, kept up to date each second (updateVehicle).
const VEHICLE_KIND = { subway: 'Train', lrt: 'Train', rail: 'Train', streetcar: 'Streetcar', bus: 'Bus' };
export function showVehicle(panel, id, line, onPickLine, onClose) {
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${VEHICLE_KIND[line.mode] ?? 'Vehicle'} #${id}</h2>
    <div class="kind" data-v="toward">${esc(line.name)}</div>
    <div class="lines"><button data-line="${line.id}" title="${esc(line.name)}">${chip(line)}</button></div>
    <div class="section">Now</div>
    <dl>
      <dt>Doing</dt><dd data-v="doing">…</dd>
      <dt>On board</dt><dd data-v="riders">…</dd>
      <dt>Timetable</dt><dd data-v="late">…</dd>
      <dt>Ahead</dt><dd data-v="ahead">…</dd>
      <dt>Behind</dt><dd data-v="behind">…</dd>
      <dt>Out since</dt><dd data-v="since">…</dd>
    </dl>
    <div class="section">Its line now</div>
    <dl>
      <dt>Vehicles out</dt><dd data-v="out">…</dd>
    </dl>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('.lines button').onclick = () => onPickLine(line.id);
}

// The vehicle's panel from the simulation's answer (sim/worker.js vehicleInfo), at game minute now. onPick(id): a
// vehicle either side was clicked.
export function updateVehicle(panel, m, now, onPick) {
  const set = (k, html) => { const el = panel.querySelector(`[data-v="${k}"]`); if (el) el.innerHTML = html; };
  const hm = (t) => { const x = Math.floor(((t % 1440) + 1440) % 1440); return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  const ago = (t) => `${Math.max(0, Math.round(now - t))} min`;
  if (m.gone) {
    set('doing', 'Gone back to the depot');
    for (const k of ['riders', 'late', 'ahead', 'behind', 'since', 'out']) set(k, '–');
    return;
  }
  const at = esc(m.at ?? '');
  set('toward', `${m.express ? 'Express to' : 'To'} ${esc(m.toward)}`);
  set('doing', m.state === 'waiting'
    ? `Waiting at the end of the line${/end of the line/i.test(m.at) ? '' : ` (${at})`}: ${m.place} of ${m.queue} in line, for ${ago(m.idleSince)}${m.readyAt > now ? ` (ready ${hm(m.readyAt)})` : ''}`
    : m.state === 'leaving' ? `Leaving ${at} at ${hm(m.leaves)}`
      : m.state === 'stopped' ? `At ${at}, leaving ${hm(m.leaves)}`
        : `On to ${esc(m.next)}, due ${hm(m.due)}`);
  set('riders', `${fmt(Math.round(m.riders))} of ${fmt(m.cap)}`);
  const late = m.late === null ? null : Math.round(m.late);
  set('late', late === null ? (m.state === 'waiting' ? '–' : 'Keeps to it') : late > 0 ? `${late} min late` : late < 0 ? `${-late} min early` : 'On time');
  const near = (n) => (n ? `<a href="#" data-veh="${n.id}">#${n.id}</a>, ${fmt(Math.round(n.m))} m` : 'None on this run');
  set('ahead', m.state === 'waiting' ? '–' : near(m.ahead));
  set('behind', m.state === 'waiting' ? '–' : near(m.behind));
  set('since', `${hm(m.since)}, ${m.runs} run${m.runs === 1 ? '' : 's'}`);
  const o = m.onLine;
  set('out', `${o.running} ${m.express ? 'expresses ' : ''}running, ${o.waiting} waiting at the ends${o.every ? ` · every ${Math.round(o.every)} min` : ' · no service now'}${o.fleet ? `, needs ${o.fleet}` : ''}`);
  panel.querySelectorAll('[data-veh]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); onPick(Number(a.dataset.veh)); }; });
}

// A station the player added (a new line's, an extension's or an infill station): its name, which can be changed,
// its line, and live numbers as for the city's stations.
// A station you built: its lines (more than one once joined as an interchange), its name (its
// interchange's) and the interchange choices, joins: [{label, on}].
export function showNewStation(panel, name, lines, { onRename, onPickLine, onClose, joined, joins }, nameField) {
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${nameInput(name)}</h2>
    <div class="kind">${joined ? 'Interchange' : 'New station'}</div>
    <div class="lines">${lines.map((l) => `<button data-line="${l.id}" title="${esc(l.name)}">${chip(l)}</button>`).join('')}</div>
    ${joins.length ? `<div class="note">${joined ? 'Joined as one station: riders change lines here without a walk.'
      : 'Another line\'s station is close by: riders walk between them. Joined, they are one station.'}</div>
    <div class="actions">${joins.map((j, k) => `<button data-join="${k}">${esc(j.label)}</button>`).join('')}</div>` : ''}
    ${STOP_LIVE}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelectorAll('.lines button').forEach((b) => { b.onclick = () => onPickLine(b.dataset.line); });
  panel.querySelectorAll('[data-join]').forEach((b) => { b.onclick = () => joins[Number(b.dataset.join)].on(); });
  nameField(panel.querySelector('.name-edit'), onRename);
}

export function hidePanel(panel) {
  panel.hidden = true;
  panel.innerHTML = '';
}

const JOB_LABELS = {
  office: ['Office', '#3c8f86'],
  institutional: ['Institutional', '#7f6bb3'],
  service: ['Service', '#e0a03c'],
  retail: ['Retail', '#d9723a'],
  manufacturing: ['Manufacturing & warehousing', '#8a7a66'],
  community: ['Community & entertainment', '#c0587a'],
};
const HEX_KM2 = (Math.sqrt(3) / 2) * 0.25; // a hexagon 0.5 km across the flats: 0.217 km²

const MODE_SHARE = {
  drive: ['Drive', '#8a7a66'], passenger: ['Car passenger', '#b8aa94'], transit: ['Transit', '#da291c'],
  walk: ['Walk', '#3c8f86'], bike: ['Bike', '#e0a03c'], other: ['Other', '#c9bfae'],
};
// The simulation's own trips to work (travel.js MODES order), from the last weekday measured.
const SIM_MODES = {
  car: ['Drive', '#8a7a66'], transit: ['Transit', '#da291c'], walk: ['Walk', '#3c8f86'], bike: ['Bike', '#e0a03c'],
  lift: ['A lift (no other way)', '#c9bfae'],
};
const SIM_ORDER = ['walk', 'bike', 'car', 'lift', 'transit'];
const PURPOSE_LABEL = {
  shopping: 'Shopping', errands: 'Errands', healthcare: 'Healthcare', leisure: 'Leisure', worship: 'Worship',
};

function stack(entries, labels) {
  const parts = entries.filter(([, n]) => n > 0);
  return `<div class="stack">${parts.map(([k, n]) => `<span style="flex:${n};background:${labels[k][1]}" title="${labels[k][0]}"></span>`).join('')}</div>`;
}
function legend(entries, labels, fmtValue) {
  return `<dl class="jobs">${entries.filter(([, n]) => n > 0).map(([k, n]) =>
    `<dt><i style="background:${labels[k][1]}"></i>${labels[k][0]}</dt><dd>${fmtValue(n)}</dd>`).join('')}</dl>`;
}
const pct = (perMille) => `${Math.round(perMille / 10)}%`;

export function showZone(panel, zones, i, subtitle, cityTotals, onClose) {
  const P = zones.people;
  const jobs = Object.keys(JOB_LABELS).map((cat) => [cat, zones.jobs[cat][i]]).sort((a, b) => b[1] - a[1]);
  const total = zones.jobsTotal[i];
  const density = (n) => fmt(Math.round(n / HEX_KM2 / 100) * 100);
  const modes = Object.keys(MODE_SHARE).map((m) => [m, P[m][i]]);
  // Now: the last weekday's trips to work from here (feedback after M6), else the 2016 census before one is measured.
  const W = zones.workModes;
  const simAll = W ? SIM_ORDER.reduce((a, _, k) => a + W[i * 5 + k], 0) : 0;
  const simModes = simAll ? ['car', 'transit', 'walk', 'bike', 'lift'].map((m) => [m, (1000 * W[i * 5 + SIM_ORDER.indexOf(m)]) / simAll]) : null;
  const draws = Object.keys(PURPOSE_LABEL).map((p) => [p, zones.attract[p][i] / cityTotals[p]])
    .filter(([, s]) => s >= 0.0005).sort((a, b) => b[1] - a[1]);
  const seats = [['School seats', zones.attract.school[i]], ['Campus seats', zones.attract.campus[i]]].filter(([, n]) => n >= 10);
  const res = zones.residents[i];
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(zones.neighbourhoods[zones.neighbourhood[i]])}</h2>
    <div class="kind">${esc(subtitle)} · ${fmt(zones.buildings[i])} occupied buildings</div>
    <dl>
      <dt>Residents</dt><dd>${fmt(res)}</dd>
      <dt>Homes</dt><dd>${fmt(zones.dwellings[i])}</dd>
      <dt>Jobs</dt><dd>${fmt(total)}</dd>
      ${zones.presentNow ? `<dt>Here right now</dt><dd>${fmt(zones.presentNow[i])}</dd>` : ''}
      ${zones.stranded?.[i] ? `<dt>Stranded trips a day</dt><dd>${fmt(zones.stranded[i])}</dd>` : ''}
      <dt>People per km²</dt><dd>${density(res)}</dd>
      <dt>Jobs per km²</dt><dd>${density(total)}</dd>
    </dl>
    ${res ? `<div class="section">Who lives here</div>
    <dl>
      <dt>Under 15</dt><dd>${pct(P.under5[i] + P.school[i])}</dd>
      <dt>15 to 24</dt><dd>${pct(P.age15_19[i] + P.age20_24[i])}</dd>
      <dt>65 and over</dt><dd>${pct(P.seniors[i])}</dd>
      <dt>Low income</dt><dd>${pct(P.lowIncome[i])}</dd>
      <dt>Employed (15+)</dt><dd>${pct(P.employed[i])}</dd>
    </dl>
    ${simModes ? `<div class="section">How residents get to work <span class="soft">(last weekday, ${fmt(Math.round(simAll / 10) * 10)} trips)</span></div>
    ${stack(simModes, SIM_MODES)}${legend(simModes, SIM_MODES, pct)}`
    : `<div class="section">How residents get to work <span class="soft">(2016 census, until a weekday is measured)</span></div>
    ${stack(modes, MODE_SHARE)}${legend(modes, MODE_SHARE, pct)}`}` : ''}
    ${total ? `<div class="section">Jobs by type</div>${stack(jobs, JOB_LABELS)}${legend(jobs, JOB_LABELS, fmt)}` : ''}
    ${draws.length || seats.length ? `<div class="section">Draws visitors for <span class="soft">(share of the city)</span></div>
    <dl class="jobs">${draws.map(([p, s]) => `<dt>${PURPOSE_LABEL[p]}</dt><dd>${s >= 0.01 ? (s * 100).toFixed(1) : (s * 100).toFixed(2)}%</dd>`).join('')}
    ${seats.map(([label, n]) => `<dt>${label}</dt><dd>${fmt(n)}</dd>`).join('')}</dl>` : ''}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
}
