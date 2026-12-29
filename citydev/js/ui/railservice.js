// Rail service in the UI (SPEC §12.3 stage 3): a subway or LRT line's timetable (in its panel) and the trains
// of every line (Finance → Fleet).

import { money } from '../game/finance.js';
import { KINDS, MODELS, RAIL_HEADWAYS, TRAINS } from '../game/railservice.js';
import { SERVICE_PERIODS } from '../sim/transit.js';

const KIND_LABEL = { weekday: 'Weekday', saturday: 'Sat', sunday: 'Sun' };

// The Timetable section, appended to a line's panel. info: {headways (as shown), custom (set by the player),
// cap (trains an hour the track allows), need ({by, max, runMin}), owned, onOrder, scale (or null); a streetcar
// line: pool ({lines, need, owned, onOrder}) in place of owned and onOrder; switching, street, x (main.js expressInfo: its express
// trains, where it has a station they could skip)};
// on: {set(headways), reset() (city lines), finance(), choices (main.js modelChoices), switchTo(code), available() → dollars}.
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
  const x = info.x;
  const xOn = !!x?.on; // the express timetable open, not the locals'
  const fits = (h, k, p) => 60 / h <= x.room[k][p] + 1e-9;
  const opts = (sel, k, p) => RAIL_HEADWAYS.filter((h) => !h || h === sel || (xOn ? fits(h, k, p) : h >= minH - 1e-9))
    .map((h) => `<option value="${h}"${h === sel ? ' selected' : ''}>${h ? `${h} min` : info.go && !xOn ? goOwn(k, p) : '—'}</option>`).join('');
  const more = info.quad?.length ? '' : '. Four tracks let expresses pass, and double the trains an hour when they go the whole way (Build → Change)';
  const shown = xOn ? x.headways : info.headways;
  const full = xOn && KINDS.some((k) => x.room[k].some((r) => r < 60 / RAIL_HEADWAYS.at(-1))); // (not even the fewest expresses)
  const tight = xOn && KINDS.some((k) => x.headways[k].some((h, p) => h && !fits(h, k, p)));
  // The station they turn back at, each end: those before (after) the other.
  const ends = (i) => {
    const [a, b] = [x.turns.find((t) => t.from), x.turns.find((t) => t.to)];
    return `<select data-end aria-label="${i ? 'To' : 'From'}">${x.turns.filter((t) => (i ? t.m > a.m : t.m < b.m)).map((t) => `<option value="${t.id}"${t === (i ? b : a) ? ' selected' : ''}>${t.name}</option>`).join('')}</select>`;
  };
  const fleet = info.pool ?? info; // a streetcar line draws on the pool its lines share
  const short = fleet.owned < fleet.need.max;
  const shared = info.pool?.lines.length > 1;
  el.innerHTML = `<div class="section">Timetable</div>
    ${x ? `<div class="seg plain" role="group" aria-label="Trains" data-tt><button${xOn ? '' : ' class="on"'} data-x="">Local</button><button${xOn ? ' class="on"' : ''} data-x="1">Express</button></div>` : ''}
    <table class="headways"><thead><tr><th></th>${KINDS.map((k) => `<th>${KIND_LABEL[k]}</th>`).join('')}</tr></thead><tbody>
      ${SERVICE_PERIODS.map((P, p) => `<tr><th>${P.label}</th>${KINDS.map((k) => `<td><select data-kind="${k}" data-p="${p}"
        aria-label="${KIND_LABEL[k]} ${P.label}">${opts(shown[k][p], k, p)}</select></td>`).join('')}</tr>`).join('')}
    </tbody></table>
    ${xOn ? `<div class="exp-ends" title="They can turn back at the line's ends and at stations with four tracks">${x.turns.length > 2 ? `${ends(0)}<span>to</span>${ends(1)}` : ''}</div>
    <div class="exp-stops" role="group" aria-label="Express stops">${x.stops.map((s) => `<button data-stop="${s.id}" aria-pressed="${!s.skip}"${s.can ? '' : ' disabled'}
      title="${s.can ? 'Click to stop here or skip it' : 'Always stops here'}${s.riders ? ` · ${s.riders.toLocaleString('en-CA')} get on a day` : ''}">${s.name}</button>`).join('')}</div>
    <div class="note${tight || full || !x.runMin ? ' warn' : ''}">${!x.runMin ? 'Click the stations to skip.' : `End to end ${Math.round(x.runMin)} min, locals ${Math.round(x.localMin)}.`}
      ${tight || full ? `${tight ? 'Not all expresses fit' : 'Locals fill the track at some hours'}: run fewer locals${info.whole ? '' : ', or turn back where the four tracks end'}.` : x.own ? `Their own tracks take ${info.cap} trains an hour.` : `The track takes ${info.cap} trains an hour, locals included.`}</div>` : ''}
    ${info.go && !xOn ? `<div class="note" title="Its busiest in that period (“No ${info.go}”: none run then). The track is shared with freight${more}">“${info.go}” is Metrolinx's own timetable; where it runs more often than yours, it stays. The track takes ${info.cap} trains an hour (every ${+minH.toFixed(1)} min).</div>` : ''}
    ${info.go ? `${info.own ? `<div class="note${short ? ' warn' : ''}">Trains: needs ${info.need.max} at the busiest time, owns ${info.owned}${info.onOrder ? `, ${info.onOrder} on order` : ''}.
      ${short ? 'Short of trains, it runs less often.' : ''}</div>` : ''}
    <div class="note">${info.own ? 'You' : 'Metrolinx supplies the trains; you'} pay for each train-hour inside the city (a run is about ${Math.round(info.cityMin)} min of it).${info.extraTrips ? ` Yours: ${Math.round(info.extraTrips)} more trips a weekday, about ${money(info.weekdayCost)} a weekday in the books.` : ''}</div>
    <div class="actions">${info.custom && on.reset && !xOn ? '<button data-act="reset">Metrolinx’s timetable</button>' : ''}
      ${info.own ? `<button data-act="trains"${short ? ' class="primary"' : ''}>Order trains</button>` : ''}</div>
    ${modelsHtml(info, on)}`
    : `<div class="note"${xOn ? ' hidden' : ''}${more && !info.surface ? ` title="${more.slice(2)}"` : ''}>Minutes between ${info.surface ? 'vehicles' : 'trains'}. ${info.surface ? `On the street it can run ${info.cap} an hour (every ${+minH.toFixed(1)} min)`
      : `The track allows ${info.cap} trains an hour (every ${minH < 1 ? minH.toFixed(1) : +minH.toFixed(1)} min)${info.street ? `, held by ${info.street.km.toFixed(1)} km at street level${info.street.at ? ` (${info.street.at})` : ''}` : ''}`}.
      ${info.custom ? '' : 'This is today’s service.'} End to end about ${Math.round(info.need.runMin)} min.</div>
    <div class="note${short ? ' warn' : ''}">${shared
      ? `Streetcars: this line needs ${info.need.max} at the busiest time. ${info.pool.lines.length > 1 ? `The ${info.pool.lines.length} lines with cars this long share them: together they need ${fleet.need.max}, you` : 'You'} own ${fleet.owned}${fleet.onOrder ? `, ${fleet.onOrder} on order` : ''}.
      ${short ? 'Short of streetcars, every streetcar line runs the same share of its timetable.' : ''}`
      : `${info.surface ? 'Vehicles' : 'Trains'}: needs ${info.need.max} at the busiest time, owns ${fleet.owned}${fleet.onOrder ? `, ${fleet.onOrder} on order` : ''}.
      ${short ? 'Short of vehicles, it runs less often than this timetable.' : ''}`}</div>
        <div class="actions">${info.custom && on.reset && !xOn ? '<button data-act="reset">Today’s service</button>' : ''}
      <button data-act="trains"${short ? ' class="primary"' : ''}>Order ${info.surface ? 'vehicles' : 'trains'}</button></div>
    ${modelsHtml(info, on)}`}`;
  const pair = [...el.querySelectorAll('[data-end]')];
  pair.forEach((s) => { s.onchange = () => x.turn(pair.map((q) => q.value)); });
  el.querySelectorAll('select[data-kind]').forEach((s) => {
    s.onchange = () => {
      const h = structuredClone(shown);
      h[s.dataset.kind][+s.dataset.p] = +s.value;
      (xOn ? x : on).set(h);
    };
  });
  el.querySelectorAll('[data-x]').forEach((b) => { b.onclick = () => x.show(!!b.dataset.x); });
  el.querySelectorAll('[data-stop]').forEach((b) => {
    b.onclick = () => {
      b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
      x.pick([...el.querySelectorAll('[data-stop][aria-pressed="false"]')].map((s) => s.dataset.stop));
    };
  });
  el.querySelector('[data-act="reset"]')?.addEventListener('click', on.reset);
  el.querySelector('[data-act="trains"]')?.addEventListener('click', on.finance);
  el.querySelectorAll('[data-switch]').forEach((b) => { b.onclick = () => on.switchTo(b.dataset.switch); });
  const actions = panel.querySelector(':scope > .actions');
  panel.insertBefore(el, actions);
}

const every = (cap) => `every ${+(60 / cap).toFixed(1)} min`;
// The other trains a line could run: what they are, what they cost, or what they wait for.
function modelsHtml({ switching: w, cap, surface }, on) {
  const head = `<div class="section">Change ${surface ? 'streetcars' : 'trains'}</div>`;
  const M = w && (MODELS[w.code] ?? TRAINS[w.code]);
  if (w) return `${head}<div class="note">${M.name} arrive in ${w.days} day${w.days > 1 ? 's' : ''}: ${M.capacity.toLocaleString('en-CA')} riders each.</div>`;
  if (!on.choices?.length) return '';
  return `${head}${on.choices.map((c) => `<div class="fleet-row">
    <div><b>${c.m.name}</b><span class="soft">${c.m.capacity.toLocaleString('en-CA')} riders${c.cap !== cap ? ` · up to ${every(c.cap)}` : ''}${c.m.quick ? ` · ${Math.round((1 - c.m.quick) * 100)}% quicker` : ''} · $${c.m.hourly.toLocaleString('en-CA')}/h each</span></div>
    <div class="fleet-buy"><button data-switch="${c.code}"${c.wait || c.cost > on.available() ? ' disabled' : ''}
      title="${c.title ?? (c.up ? `More cars for all ${c.n} trains` : `${c.n} trains${c.stored ? `, ${c.stored} from storage` : ''}; the old ones go into storage`)}. ${c.days} days">${c.cost ? money(c.cost) : c.back ? 'Switch back' : 'Move here'}</button></div>
    ${c.wait ? `<div class="soft wait">${c.wait}</div>` : ''}</div>`).join('')}`;
}

// Finance → Fleet: each subway and LRT line's trains, with orders. rows: [{id, chip, name, mode, owned, onOrder,
// need, train (its model, else TRAINS'), cost(n) → dollars (storage first), models ([code, name, chosen]: to pick from), later (being
// built: needed once it opens)}]; stored: {model: trains}.
export function trainsHtml(rows, available, stored = {}) {
  return `<div class="section">Trains</div>
    ${rows.map((r) => {
      const t = r.train ?? TRAINS[r.mode];
      const cost = r.cost ?? ((n) => n * t.price);
      const short = Math.max(0, r.need - r.owned - r.onOrder);
      const plus = (n) => `<button data-train="${r.id}" data-mode="${r.mode}" data-n="${n}"${cost(n) > available ? ' disabled' : ''} title="${cost(n) ? money(cost(n)) : 'From storage'}">+${n}</button>`;
      return `<div class="fleet-row">
        <div>${r.chip} <b>${r.name}</b>${r.models ? ` <select data-model="${r.id}" aria-label="Trains">${r.models.map(([k, n, on]) => `<option value="${k}"${on ? ' selected' : ''}>${n}</option>`).join('')}</select>` : ''}<span class="soft">${t.label} · ${t.capacity.toLocaleString('en-CA')} riders · ${money(t.price)} each</span></div>
        <div class="fleet-count ${r.need > r.owned && !r.later ? 'neg' : ''}">own ${r.owned}${r.onOrder ? ` (+${r.onOrder})` : ''} · need ${r.need}${r.later ? ' once open' : ''}</div>
        <div class="fleet-buy">
          ${short ? `<button data-train="${r.id}" data-mode="${r.mode}" data-n="${short}" class="primary"${cost(short) > available ? ' disabled' : ''}>${cost(short) ? `Order ${short} · ${money(cost(short))}` : `Move ${short} from storage`}</button>` : ''}
          ${plus(1)}${plus(5)}
        </div>
      </div>`;
    }).join('')}
    ${Object.keys(stored).length ? `<div class="section">In storage</div>${Object.entries(stored).map(([k, n]) => `<div class="fleet-row" title="Orders take these first, at no cost. To move them to a line with other trains, open the line">
      <div><b>${MODELS[k].label[0].toUpperCase()}${MODELS[k].label.slice(1)}</b><span class="soft">${MODELS[k].capacity.toLocaleString('en-CA')} riders</span></div><div class="fleet-count">${n}</div></div>`).join('')}` : ''}
    <p class="fin-note">Trains are paid when ordered and arrive after ${TRAINS.leadDays} days (about two seasons). A line
      short of trains runs less often. The city's lines came with the trains they need for today's service. Lines being
      built are listed too, so their trains can arrive by the time they open. Streetcar
      lines share their streetcars: a fleet of each length.</p>`;
}
