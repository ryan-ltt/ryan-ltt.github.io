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

function hourChart(values, colour) {
  const max = Math.max(...values, 1);
  const w = 100 / values.length;
  const bars = values.map((v, h) => {
    const height = (v / max) * 48;
    return `<rect x="${h * w + 0.4}" y="${50 - height}" width="${w - 0.8}" height="${height}" rx="0.8" fill="${colour}"><title>${h}:00 · ${v} trips</title></rect>`;
  }).join('');
  return `<svg viewBox="0 0 100 56" preserveAspectRatio="none">${bars}
    <line x1="0" y1="50.5" x2="100" y2="50.5" stroke="#e2d8c8" stroke-width="0.6"/></svg>`;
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
      <dt>AM peak</dt><dd>${amPeak ? `${amPeak} trips/h · every ${headway < 10 ? headway.toFixed(1) : Math.round(headway)} min` : 'no service'}</dd>
      <dt>Peak capacity</dt><dd>${fmt(peakCap)} riders/h</dd>
      ${stationCount ? `<dt>Stations in service</dt><dd>${stationCount}</dd>` : ''}
    </dl>
    <div class="chart-label">Weekday trips per hour, one direction</div>
    ${hourChart(trips, line.colour)}
    <div class="section">Today</div>
    <dl class="line-live">
      <dt>Riders so far</dt><dd data-live="boardings">…</dd>
      <dt>On board now</dt><dd data-live="onBoard">…</dd>
      <dt>Left on the platform</dt><dd data-live="leftBehind">…</dd>
      <dt>${line.mode === 'streetcar' ? 'Streetcars' : 'Trains'} running now</dt><dd data-live="vehicles">…</dd>
      ${line.mode === 'streetcar' ? RELIABILITY : ''}
    </dl>
    ${line.mode === 'streetcar' ? '<div class="note">Streetcar stops are placed at cross streets about every 250 m, near where the real ones are.</div>' : ''}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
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
  for (const el of panel.querySelectorAll('[data-live]')) el.textContent = fmt(Math.round(stats[el.dataset.live]));
  for (const el of panel.querySelectorAll('[data-rel]')) {
    const r = stats.reliability;
    el.textContent = r ? `${relShare(r.today, el.dataset.rel)} today · ${relShare(r.week, el.dataset.rel)} this week` : '—';
  }
}

// Live numbers for a stop or station (people): waiting now, boarded today.
const STOP_LIVE = `<div class="section">Today</div>
    <dl>
      <dt>Waiting now</dt><dd data-stop="waiting">…</dd>
      <dt>Boarded so far</dt><dd data-stop="boardings">…</dd>
    </dl>`;

export function updateStopLive(panel, m) {
  for (const el of panel.querySelectorAll('[data-stop]')) el.textContent = fmt(Math.round(m[el.dataset.stop]));
}

// A development (M6 stage 3): what it is, where it is in its construction, and what it holds.
export function showDevelopment(panel, d, { useLabel, formLabel, stage, contract, money, partner, onContract }, onGo, onClose) {
  const storeys = Math.round(d.massing.height / 3.3);
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(d.name)}</h2>
    <div class="kind">${esc(useLabel)}${formLabel === useLabel ? '' : ` · ${esc(formLabel)}`}${d.massing.towers > 1 ? ` (${d.massing.towers} towers)` : ''}</div>
    <dl>
      <dt>Stage</dt><dd>${esc(stage)}</dd>
      ${d.seats ? `<dt>Pupils</dt><dd>${fmt(d.seats)}</dd>` : ''}
      ${d.homes ? `<dt>Homes</dt><dd>${fmt(d.homes)}</dd>` : ''}
      ${d.jobs ? `<dt>Jobs</dt><dd>${fmt(d.jobs)}</dd>` : ''}
      <dt>Height</dt><dd>${storeys} storey${storeys > 1 ? 's' : ''} (${Math.round(d.massing.height)} m)</dd>
      <dt>Floor area</dt><dd>${fmt(Math.round(d.massing.floorM2 / 100) * 100)} m²</dd>
      <dt>Cost</dt><dd>${money(d.cost)}</dd>
      <dt>Contract</dt><dd>${onContract ? `<a href="#" data-act="contract">${esc(contract)}</a>` : esc(contract)}</dd>
      ${partner ? `<dt>Your share</dt><dd>${esc(partner)}</dd>` : ''}
    </dl>
    <div class="actions"><button data-act="go" class="primary">Go to the site</button></div>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="go"]').onclick = onGo;
  panel.querySelector('[data-act="contract"]')?.addEventListener('click', (e) => { e.preventDefault(); onContract(); });
}

// A city building's panel (clicked on the map): what it is, its height, and its people now. v: {name, kind, cats,
// height, residents, jobs, students}; residents etc. null when the simulation has none there.
export function showBuilding(panel, v, onClose) {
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
      : 'No one lives or works here in the simulation.'} Outline and height: City of Toronto 3D Massing.</p>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
}

// A partnership development's design (M6 stage 4): use, form and towers as buttons, the budget as a slider, and
// what that builds. v: {title, note, uses: [[use, label]], use, forms: [[form, label]], form, towers (or null),
// budget, range: [min, max, step], stats: {height, storeys, homes, jobs, cost, share, buildDays, rentYear},
// money, canAfford}. on: {use, form, towers, budget (live), place, move, cancel}. Returns update(v) for the stats.
export function showDesign(panel, v, on) {
  const stats = (v) => {
    const t = v.stats;
    return `<dl>
      <dt>Height</dt><dd>${t.storeys} storey${t.storeys > 1 ? 's' : ''} (${t.height} m)</dd>
      ${t.homes ? `<dt>Homes</dt><dd>${fmt(t.homes)}</dd>` : ''}
      ${t.jobs ? `<dt>Jobs</dt><dd>${fmt(t.jobs)}</dd>` : ''}
      <dt>Cost</dt><dd>${v.money(t.cost)}</dd>
      <dt>Your share</dt><dd><b>${v.money(t.share)}</b> as work starts</dd>
      <dt>Build</dt><dd>${t.buildDays} days</dd>
      <dt>Your rent when full</dt><dd>${v.money(t.rentYear)} a year</dd>
    </dl>${v.canAfford ? '' : '<p class="note neg">Not enough money (with credit) for your share.</p>'}`;
  };
  const opt = (key, val, label, on2) => `<button data-${key}="${val}" aria-pressed="${on2}">${esc(label)}</button>`;
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(v.title)}</h2>
    <div class="kind">${esc(v.note)}</div>
    <div class="section">Use</div>
    <div class="dz-opts">${v.uses.map(([u, l]) => opt('use', u, l, u === v.use)).join('')}</div>
    <div class="section">Form</div>
    <div class="dz-opts">${v.forms.map(([f, l], i) => opt('form', f, `${l}${i === 0 ? ' · suits the site' : ''}`, f === v.form)).join('')}</div>
    ${v.towers ? `<div class="section">Towers</div>
    <div class="dz-opts">${[1, 2, 3, 4].map((n) => opt('towers', n, String(n), n === v.towers)).join('')}</div>` : ''}
    <div class="section">Budget <b class="dz-budget">${v.money(v.budget)}</b></div>
    <input type="range" class="dz-range" min="${v.range[0]}" max="${v.range[1]}" step="${v.range[2]}" value="${v.budget}" aria-label="Budget">
    <div class="dz-stats">${stats(v)}</div>
    <div class="actions">
      <button data-act="place" class="primary"${v.canAfford ? '' : ' disabled'}>Build it</button>
      <button data-act="move">Pick another spot</button>
    </div>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = on.cancel;
  panel.querySelectorAll('[data-use]').forEach((b) => { b.onclick = () => on.use(b.dataset.use); });
  panel.querySelectorAll('[data-form]').forEach((b) => { b.onclick = () => on.form(b.dataset.form); });
  panel.querySelectorAll('[data-towers]').forEach((b) => { b.onclick = () => on.towers(+b.dataset.towers); });
  panel.querySelector('.dz-range').oninput = (e) => on.budget(+e.target.value);
  panel.querySelector('[data-act="place"]').onclick = on.place;
  panel.querySelector('[data-act="move"]').onclick = on.move;
  return (w) => {
    panel.querySelector('.dz-budget').textContent = w.money(w.budget);
    panel.querySelector('.dz-stats').innerHTML = stats(w);
    panel.querySelector('[data-act="place"]').disabled = !w.canAfford;
  };
}

// A bus stop: its name and the routes (and rail lines) serving it. served: [{id, chip, name}].
export function showStop(panel, name, served, onPick, onClose) {
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(name)}</h2>
    <div class="kind">Bus stop</div>
    <div class="lines">${served.map((l) => `<button data-line="${l.id}" title="${esc(l.name)}">${l.chip}</button>`).join('')}</div>
    ${STOP_LIVE}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelectorAll('.lines button').forEach((b) => { b.onclick = () => onPick(b.dataset.line); });
}

export function showStation(panel, station, linesById, onPickLine, onClose) {
  const served = station.lines.map((id) => linesById[id]);
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${esc(station.name)}</h2>
    <div class="kind">${served.length > 1 ? 'Interchange' : 'Station'}${station.inCity ? '' : ' · outside the city'}</div>
    <div class="lines">${served.map((l) => `<button data-line="${l.id}" title="${esc(l.name)}">${chip(l)}</button>`).join('')}</div>
    ${STOP_LIVE}
    ${station.inCity ? '' : '<div class="note">Outside the City of Toronto: part of the network, but not buildable.</div>'}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelectorAll('.lines button').forEach((b) => { b.onclick = () => onPickLine(b.dataset.line); });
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
