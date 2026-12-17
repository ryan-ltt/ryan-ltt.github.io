// Rail service in the UI (SPEC §12.3 stage 3): a subway or LRT line's timetable (in its panel) and the trains
// of every line (Finance → Fleet).

import { money } from '../game/finance.js';
import { KINDS, RAIL_HEADWAYS, TRAINS } from '../game/railservice.js';
import { SERVICE_PERIODS } from '../sim/transit.js';

const KIND_LABEL = { weekday: 'Weekday', saturday: 'Sat', sunday: 'Sun' };

// The Timetable section, appended to a line's panel. info: {headways (as shown), custom (set by the player),
// cap (trains an hour the track allows), need ({by, max, runMin}), owned, onOrder, scale (or null); a streetcar
// line: pool ({lines, need, owned, onOrder}) in place of owned and onOrder};
// on: {set(headways), reset() (city lines), finance()}.
export function timetableSection(panel, info, on) {
  const el = document.createElement('div');
  el.className = 'rail-timetable';
  const minH = 60 / info.cap;
  // A GO line's (or UP Express's) own service in a period (its busiest hour there), for the choice that keeps Metrolinx's.
  const goOwn = (k, p) => {
    const P = SERVICE_PERIODS[p];
    let t = 0;
    for (let hour = P.from; hour < P.to; hour++) t = Math.max(t, info.native?.[k]?.[hour] ?? 0);
    return t ? `${info.go} ${Math.round(60 / t)} min` : `No ${info.go}`;
  };
  const opts = (sel, k, p) => RAIL_HEADWAYS.filter((h) => !h || h >= minH - 1e-9)
    .map((h) => `<option value="${h}"${h === sel ? ' selected' : ''}>${h ? `${h} min` : info.go ? goOwn(k, p) : '—'}</option>`).join('');
  const fleet = info.pool ?? info; // a streetcar line draws on the pool its lines share
  const short = fleet.owned < fleet.need.max;
  const shared = info.pool?.lines.length > 1;
  el.innerHTML = `<div class="section">Timetable</div>
    <table class="headways"><thead><tr><th></th>${KINDS.map((k) => `<th>${KIND_LABEL[k]}</th>`).join('')}</tr></thead><tbody>
      ${SERVICE_PERIODS.map((P, p) => `<tr><th>${P.label}</th>${KINDS.map((k) => `<td><select data-kind="${k}" data-p="${p}"
        aria-label="${KIND_LABEL[k]} ${P.label}">${opts(info.headways[k][p], k, p)}</select></td>`).join('')}</tr>`).join('')}
    </tbody></table>
    ${info.go ? `<div class="note">The fewest minutes between trains you want; “${info.go}” is Metrolinx's own timetable, at its busiest
      in that period (“No ${info.go}”: none run then). Where Metrolinx's runs more often it stays; Metrolinx track, shared with freight, takes ${info.cap} trains an hour (every ${+minH.toFixed(1)} min).</div>
    <div class="note">Metrolinx supplies the trains; you pay for each train-hour inside the city, like the line's others (a run is
      about ${Math.round(info.cityMin)} min of it).${info.extraTrips ? ` Yours: ${Math.round(info.extraTrips)} more trips a weekday, about ${money(info.weekdayCost)} a weekday in the books.` : ''}</div>
    <div class="actions">${info.custom && on.reset ? '<button data-act="reset">Metrolinx’s timetable</button>' : ''}</div>`
    : `<div class="note">Minutes between ${info.surface ? 'vehicles' : 'trains'}. ${info.surface ? `On the street it can run ${info.cap} an hour (every ${+minH.toFixed(1)} min)`
      : `The track allows ${info.cap} trains an hour (every ${minH < 1 ? minH.toFixed(1) : +minH.toFixed(1)} min)${info.cap < 40 ? '; four tracks the whole way allow twice as many' : ''}`}.
      ${info.custom ? '' : 'This is today’s service.'} End to end about ${Math.round(info.need.runMin)} min.</div>
    <div class="note${short ? ' warn' : ''}">${shared
      ? `Streetcars: this line needs ${info.need.max} at the busiest time. All ${info.pool.lines.length} streetcar lines share one fleet: together they need ${fleet.need.max}, you own ${fleet.owned}${fleet.onOrder ? `, ${fleet.onOrder} on order` : ''}.
      ${short ? 'Short of streetcars, every streetcar line runs the same share of its timetable.' : ''}`
      : `${info.surface ? 'Vehicles' : 'Trains'}: needs ${info.need.max} at the busiest time, owns ${fleet.owned}${fleet.onOrder ? `, ${fleet.onOrder} on order` : ''}.
      ${short ? 'Short of vehicles, it runs less often than this timetable.' : ''}`}</div>
    <div class="actions">${info.custom && on.reset ? '<button data-act="reset">Today’s service</button>' : ''}
      <button data-act="trains"${short ? ' class="primary"' : ''}>Order ${info.surface ? 'vehicles' : 'trains'}</button></div>`}`;
  el.querySelectorAll('select').forEach((s) => {
    s.onchange = () => {
      const h = structuredClone(info.headways);
      h[s.dataset.kind][+s.dataset.p] = +s.value;
      on.set(h);
    };
  });
  el.querySelector('[data-act="reset"]')?.addEventListener('click', on.reset);
  el.querySelector('[data-act="trains"]')?.addEventListener('click', on.finance);
  const actions = panel.querySelector(':scope > .actions');
  panel.insertBefore(el, actions);
}

// Finance → Fleet: each subway and LRT line's trains, with orders. rows: [{id, chip, name, mode, owned, onOrder,
// need, later (being built: needed once it opens)}].
export function trainsHtml(rows, available) {
  return `<div class="section">Trains</div>
    ${rows.map((r) => {
      const t = TRAINS[r.mode];
      const short = Math.max(0, r.need - r.owned - r.onOrder);
      return `<div class="fleet-row">
        <div>${r.chip} <b>${r.name}</b><span class="soft">${t.label} · ${t.capacity} riders · ${money(t.price)} each</span></div>
        <div class="fleet-count ${r.need > r.owned && !r.later ? 'neg' : ''}">own ${r.owned}${r.onOrder ? ` (+${r.onOrder})` : ''} · need ${r.need}${r.later ? ' once open' : ''}</div>
        <div class="fleet-buy">
          ${short ? `<button data-train="${r.id}" data-mode="${r.mode}" data-n="${short}" class="primary"${short * t.price > available ? ' disabled' : ''}>Order ${short} · ${money(short * t.price)}</button>` : ''}
          <button data-train="${r.id}" data-mode="${r.mode}" data-n="1"${t.price > available ? ' disabled' : ''}>+1</button>
          <button data-train="${r.id}" data-mode="${r.mode}" data-n="5"${5 * t.price > available ? ' disabled' : ''}>+5</button>
        </div>
      </div>`;
    }).join('')}
    <p class="fin-note">Trains are paid when ordered and arrive after ${TRAINS.leadDays} days (about two seasons). A line
      short of trains runs less often. The city's lines came with the trains they need for today's service. Lines being
      built are listed too, so their trains can arrive by the time they open. Streetcars
      are one fleet: any of them runs on any streetcar line.</p>`;
}
