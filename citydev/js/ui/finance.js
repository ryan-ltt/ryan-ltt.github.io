// The Finance tab (SPEC §8, §9.1), drawn in sub-tabs: Overview (cash, credit and the books for yesterday, this
// season and this year side by side, and the last 24 hours) and Fleet (buses owned and needed, with buttons to buy).
// Fares are their own sub-tab (fares.js). Each redraws only when its HTML changes, so a click isn't lost.

import { dayLabel, DRIVER_INCOME, ECONOMY, GROUPS, money, recovery } from '../game/finance.js';
import { VEHICLES } from '../game/network.js';

const pct = (x) => `${Math.round(x * 100)}%`;

function draw(el, html) {
  if (html !== el.drawnHtml) {
    el.innerHTML = html;
    el.drawnHtml = html;
  }
}

// The books as a table: a column for each of `cols` ([label, sublabel, book]).
function booksTable(cols) {
  const groups = GROUPS.filter(([g]) => cols.some(([, , b]) => b.costs[g] >= 1));
  const row = (label, f, cls = '') => `<tr class="${cls}"><th>${label}</th>${cols.map(([, , b]) => f(b)).join('')}</tr>`;
  const cell = (x, cls = '') => `<td class="${cls}">${x}</td>`;
  return `<table class="books">
    <thead><tr><th></th>${cols.map(([label, sub]) => `<th>${label}<span>${sub}</span></th>`).join('')}</tr></thead>
    <tbody>
      ${row('Fares', (b) => cell(money(b.fares)))}
      ${row('City subsidy', (b) => cell(money(b.subsidy)))}
      ${row('Bike share rides', (b) => cell(money(b.share)))}
      ${DRIVER_INCOME.filter(([k]) => cols.some(([, , b]) => b[k])).map(([k, label]) => row(label, (b) => cell(b[k] ? money(b[k]) : '—'))).join('')}
      ${groups.map(([g, label]) => row(label, (b) => cell(money(-b.costs[g]), 'neg'))).join('')}
      ${row('Running', (b) => cell(money(b.net, true), b.net < 0 ? 'neg' : 'pos'), 'total')}
      ${cols.some(([, , b]) => b.contracts) ? row('Contracts', (b) => cell(b.contracts ? money(b.contracts, true) : '—', b.contracts < 0 ? 'neg' : 'pos')) : ''}
      ${cols.some(([, , b]) => b.capture) ? row('Value capture', (b) => cell(b.capture ? money(b.capture, true) : '—', 'pos')) : ''}
      ${cols.some(([, , b]) => b.rent) ? row('Development rent', (b) => cell(b.rent ? money(b.rent, true) : '—', 'pos')) : ''}
      ${cols.some(([, , b]) => b.grants) ? row('Capital grants', (b) => cell(b.grants ? money(b.grants, true) : '—', 'pos')) : ''}
      ${cols.some(([, , b]) => b.bought) ? row('Vehicles bought', (b) => cell(b.bought ? money(-b.bought) : '—', 'neg')) : ''}
      ${cols.some(([, , b]) => b.invested) ? row('Developments built', (b) => cell(b.invested ? money(-b.invested) : '—', 'neg')) : ''}
      ${cols.some(([, , b]) => b.built) ? row('Construction', (b) => cell(b.built ? money(-b.built) : '—', 'neg')) : ''}
      ${row('Recovery', (b) => cell(pct(recovery(b))), 'rec')}
    </tbody></table>`;
}

// fin: the Finance; live: the last 24 hours' figures (the worker's stats.money), or null.
export function renderOverview(el, fin, live) {
  const last = fin.days.at(-1);
  const season = fin.totals('season');
  const year = fin.totals('year');
  const creditLeft = Math.min(ECONOMY.credit, fin.available);
  const today = live ? fin.bookOf(live, null) : null;
  const cols = [];
  if (last) cols.push(['Yesterday', dayLabel(last.day), last]);
  if (season && season.days > 1) cols.push([season.label, `${season.days} days`, season]);
  if (year && year.days > (season?.days ?? 0)) cols.push([year.label, `${year.days} days`, year]);
  draw(el, `
    <div class="fin-cards">
      <div><span>Cash</span><b class="${fin.cash < 0 ? 'neg' : ''}">${money(fin.cash)}</b></div>
      <div><span>Credit left</span><b>${money(creditLeft)}</b><small>of ${money(ECONOMY.credit)}</small></div>
      ${today ? `<div><span>Last 24 hours</span><b>${Math.round(today.trips).toLocaleString('en-CA')}</b><small>transit trips</small></div>` : ''}
    </div>
    ${cols.length ? booksTable(cols) : '<p class="fin-note">The first day is booked at midnight.</p>'}
    <div class="fin-switch"><span>Winter clearing: protected bike lanes and trails (${Math.round(fin.clearKm)} km) kept clear of
      snow, so riders keep cycling in winter · ${money(fin.clearKm * ECONOMY.clearKmYear)} a year</span>
      <button data-clear aria-pressed="${fin.winterClearing}">${fin.winterClearing ? 'On' : 'Off'}</button></div>
    ${today ? `<dl class="fin">
        <dt>Last 24 hours: fares and subsidy</dt><dd>${money(today.fares + today.subsidy)}</dd>
        <dt>Last 24 hours: bike share, ${Math.round(live.share ?? 0).toLocaleString('en-CA')} rides</dt><dd>${money(today.share)}</dd>
        <dt>Last 24 hours: vehicles running</dt><dd class="neg">${money(-(today.cost - today.costs.upkeep - today.costs.bikeshare - today.costs.lots - today.costs.pricing))}</dd>
        ${DRIVER_INCOME.filter(([k]) => today[k]).map(([k, label]) => `<dt>Last 24 hours: ${label.toLowerCase()}</dt><dd>${money(today[k])}</dd>`).join('')}
      </dl>` : ''}
    <p class="fin-note">Each day is booked × 365/28 at midnight, so a 28-day year adds up to a real year. Recovery is
      fares, subsidy and bike share rides over running costs: about 85% for the network you inherit, 120–125% for a skilled one.
      What drivers pay you (charges, levies, park-and-ride) is in the net but not in it.
      Running out of credit stops you building; it can't end the game yet.</p>`);
}

// needs: buses the routes need at the busiest time, by vehicle.
export function renderFleet(el, fin, needs) {
  draw(el, `
    ${Object.entries(VEHICLES).map(([v, info]) => {
      const own = fin.fleet[v];
      const need = needs[v] ?? 0;
      const short = Math.max(0, need - own);
      const price = ECONOMY.busPrice[v];
      return `<div class="fleet-row">
        <div><b>${info.label}</b><span class="soft">${info.capacity} riders · ${money(price)} each</span></div>
        <div class="fleet-count ${short ? 'neg' : ''}">own ${own} · need ${need}</div>
        <div class="fleet-buy">
          ${short ? `<button data-buy="${v}" data-n="${short}" class="primary"${short * price > fin.available ? ' disabled' : ''}>Buy ${short} · ${money(short * price)}</button>` : ''}
          <button data-buy="${v}" data-n="1"${price > fin.available ? ' disabled' : ''}>+1</button>
          <button data-buy="${v}" data-n="10"${10 * price > fin.available ? ' disabled' : ''}>+10</button>
        </div>
      </div>`;
    }).join('')}
    <p class="fin-note">Buses arrive at once. When routes need more buses than you own, they share them and run less
      often. Each bus costs ${money(ECONOMY.busYear)} a year to keep, plus its hours on the road.</p>`);
}
