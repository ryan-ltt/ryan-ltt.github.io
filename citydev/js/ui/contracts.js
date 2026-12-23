// The Contracts tab (SPEC §7.4, §9.1): the board of offers, the contracts you hold and the finished ones, as
// cards with a now-vs-target meter; your standing with each issuer; and a contract's details (in the dock's
// details panel) with its terms, negotiation and Take or Abandon.

import { EVENTS, FAMILIES, holdOf, ISSUERS, onMedian, MOTION, NEGOTIATE, RAIL, STANDING, TUNING } from '../game/contractdata.js';
import { money } from '../game/finance.js';
import { whereLeftHtml } from './panels.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dots = (n) => `<span class="dots" title="Difficulty ${n} of 5">${'●'.repeat(n)}<i>${'●'.repeat(5 - n)}</i></span>`;
const checks = (n) => `${n} week${n === 1 ? '' : 's'}`;
const weeksYears = (n) => `${checks(n)}${n >= 8 ? ` (${+(n / 4).toFixed(1)} years)` : ''}`;
const familyLabel = (c) => (c.rail ? `Rapid transit · ${c.family === 'relief' ? 'line relief' : 'commute flow'}` : FAMILIES[c.family].label);

const STATUS = {
  offered: (c) => (c.guided ? `${checks(c.deadline)} once taken` : `Expires in ${checks(c.expiresIn)}`),
  active: (c) => (c.family === 'event' ? `On ${c.when}` : `${checks(c.checksLeft)} to reach the target${c.streak ? ` · on target ${c.streak} of ${onMedian(c) ? 'the last ' : ''}${holdOf(c)} days` : ''}`),
  sustaining: (c) => (c.warned ? 'Below target: one more week to recover' : `Sustaining: ${checks(c.sustainLeft)} left`),
  completed: () => 'Completed',
  failed: (c) => `Failed: ${c.why}`,
};

// Now vs target; with a projection (a route being drawn, SPEC §7.13) where it would land.
const nums = (C, c, v) => {
  const pv = C.projected[c.id];
  return `<span>Now <b>${C.valueText(c, v)}</b>${pv !== undefined ? ` → <b class="proj">${C.valueText(c, pv)}</b> projected` : ''} · target <b>${c.lower ? '≤' : '≥'} ${C.valueText(c, c.target)}</b></span>`;
};

function bar(C, c, v) {
  const pv = C.projected[c.id];
  const ghost = pv !== undefined ? `<i class="ghost${C.meets(c, pv) ? ' ok' : ''}" style="width:${Math.round(C.progress(c, pv) * 100)}%"></i>` : '';
  return `<div class="ct-bar ${C.meets(c, v) ? 'ok' : ''}">${ghost}<i class="now" style="width:${Math.round(C.progress(c, v) * 100)}%"></i></div>`;
}

function meter(C, c) {
  const v = C.measure(c);
  return `<div class="ct-meter">${bar(C, c, v)}<div class="ct-nums">${nums(C, c, v)}</div></div>`;
}

// A card: who and what, the title and pay, the meter, now vs target and where it stands.
function tags(C, c) {
  const t = [];
  if (c.arc) t.push(`<span class="ct-tag arc" title="A step in the ${esc(c.arcTitle)} story">${esc(c.arcTitle)}</span>`);
  if (c.order) t.push('<span class="ct-tag mandate">Provincial order · no slot</span>');
  else if (c.family === 'event') t.push('<span class="ct-tag mandate">City order · no slot</span>');
  else if (c.mandate) t.push(`<span class="ct-tag mandate">${c.arc ? 'Mandate' : 'Council motion'} · no slot</span>`);
  if (c.grant && !c.order) t.push(`<span class="ct-tag rail">${money(c.grant)} capital grant</span>`);
  if (c.attached) t.push(`<span class="ct-tag good">${c.attached.length > 1 ? `${c.attached.length} projects` : 'Project'} attached</span>`);
  if (c.guided) t.push('<span class="ct-tag guided">Guided · no slot · no penalty</span>');
  const rival = c.status === 'offered' && C.board.find((o) => o.id === c.conflictWith);
  if (rival) t.push(`<span class="ct-tag conflict" title="Taking this withdraws &quot;${esc(rival.title)}&quot;">Conflicts with ${ISSUERS[rival.issuer].label}</span>`);
  if (c.grace) t.push('<span class="ct-tag good" title="Good standing gave you a week more">+1 week grace</span>');
  if (c.bonus > 0.005) t.push(`<span class="ct-tag good">+${Math.round(c.bonus * 100)}% bonus</span>`);
  return t.length ? `<div class="ct-tags">${t.join('')}</div>` : '';
}

function card(C, c) {
  const v = C.measure(c);
  return `<button class="ct-card ${c.status}${c.mandate ? ' mandate' : ''}" data-contract="${c.id}">
    <div class="ct-top"><span>${ISSUERS[c.issuer].label} · ${familyLabel(c)}</span>${dots(c.difficulty)}</div>
    ${tags(C, c)}
    <div class="ct-title"><span>${esc(c.title)}</span><b>${money(c.pay.total)}</b></div>
    ${bar(C, c, v)}
    <div class="ct-foot">${nums(C, c, v)}<span class="ct-status">${STATUS[c.status](c)}</span></div>
  </button>`;
}

// Your standing with each issuer (SPEC §7.2): a bar each, what it does, and what moved it.
export function standingBar(C, k) {
  const v = C.standing[k];
  const cls = v >= STANDING.graceFrom ? 'good' : v < STANDING.fewOffersBelow ? 'bad' : '';
  return `<div class="st-row"><span>${ISSUERS[k].label}</span><div class="st-bar ${cls}"><i style="width:${v}%"></i></div>
    <b>${Math.round(v)}</b></div>`;
}

function renderStanding(C) {
  const pct = (x) => { const r = Math.round((x - 1) * 100); return r ? `${r > 0 ? '+' : '−'}${Math.abs(r)}%` : 'unchanged'; };
  const rows = Object.keys(ISSUERS).map((k) => {
    const cool = C.cooldown[k] ? ` · <span class="neg">no offers for ${checks(C.cooldown[k])}</span>` : '';
    return `${standingBar(C, k)}<p class="st-effect">Pay ${pct(C.payWeight(k) / ISSUERS[k].weight)}${
      C.standing[k] >= STANDING.graceFrom ? ' · a week\'s grace' : ''}${C.standing[k] < STANDING.fewOffersBelow ? ' · fewer offers' : ''}${
      k === 'city' ? ` · subsidy per trip ${pct(C.subsidyScale())}` : ''}${cool}</p>`;
  }).join('');
  const log = C.log.slice(0, 20).map((e) => `<li class="${e.tone ?? ''}"${e.id ? ` data-news="${e.id}"` : ''}><i>Wk ${e.check + 1}</i><span>${esc(e.text)}</span>${e.issuer && e.delta
    ? `<b class="${e.delta > 0 ? 'pos' : 'neg'}">${ISSUERS[e.issuer].label} ${e.delta > 0 ? '+' : '−'}${Math.abs(Math.round(e.delta * 10) / 10)}</b>` : ''}</li>`).join('');
  return `<div class="st-list">${rows}</div>
    <p class="fin-note">Standing runs 0–100. Completing contracts raises it; failing, abandoning or turning down one side
      of a conflict lowers it, and fare rises cost Community and City standing. At ${STANDING.graceFrom}+ you get a
      week's grace on deadlines; below ${STANDING.fewOffersBelow}, fewer offers. You have ${C.slots} contract slots
      (one more for every ${STANDING.slotsPer} completed, up to ${STANDING.maxSlots}).</p>
    <div class="section">News</div>
    ${log ? `<ul class="st-log">${log}</ul>` : '<p class="fin-note">Nothing yet.</p>'}`;
}

// sub: 'board', 'held', 'done' or 'standing'.
export function renderContracts(el, C, sub, top = '') {
  const lists = { board: C.board, held: C.held, done: C.done };
  const empty = {
    board: C.days.length || C.lastWeek.length ? 'No offers right now. New ones come each weekday and at the weekly check.'
      : 'The first offers arrive after the first weekday (Monday) has been measured. Speed up time to get there.',
    held: `You hold no contracts. Take up to ${C.slots} from the board.`,
    done: 'Finished contracts are listed here.',
  };
  const items = lists[sub];
  const html = sub === 'standing' ? renderStanding(C) : `${top}${items.length ? items.map((c) => card(C, c)).join('') : `<p class="fin-note">${empty[sub]}</p>`}
    ${sub === 'board' ? `<p class="fin-note">Results are judged at the end of every weekday: a contract is met once it
      holds its target 3 weekdays in a row (2 for coverage and developments; crowding relief and commutes, 2 of any 3
      in a row, as a line's crowding and who goes in to the office swing from day to day), and paid then. Contracts are judged on
      outcomes: any service that delivers counts.</p>` : ''}`;
  if (html !== el.drawnHtml) {
    el.innerHTML = html;
    el.drawnHtml = html;
  }
}

// A rapid-transit contract's grant: what it pays, and (once held) the projects attached to it. rail: {attached:
// [{id, name, pct}], options: [{id, name, ok, why}]}.
function grantSection(c, rail) {
  const held = c.status === 'active' || c.status === 'sustaining';
  const opts = rail?.options ?? [];
  return `<div class="section">Capital grant</div>
    <dl>
      <dt>Grant</dt><dd><b>${money(c.grant)}</b></dd>
      ${c.grantPaid ? `<dt>Paid so far</dt><dd>${money(c.grantPaid)}</dd>` : ''}
      ${(rail?.attached ?? []).map((a, i) => `<dt>${i ? '' : 'Toward'}</dt><dd>${esc(a.name)} · ${a.pct}% built${held
        ? ` <button class="link-btn" data-detach="${a.id}">Detach</button>` : ''}</dd>`).join('')}
    </dl>
    <p class="note">Paid as the attached rapid-transit projects are built, by their share done (each weighed by its
      cost; a line and its extension can share one grant): build them for less (with an in-house team, say) and keep
      the difference; overruns are yours. A project needs a station within
      ${RAIL.servesM / 1000} km of ${c.family === 'relief' ? 'the crowded line, or be a change to that line itself (Build → Change: re-grade it, add tracks, convert it)' : 'the origin area'}; the route is up to you, and
      the target is what counts. The grant stops when the contract ends.</p>
    ${held ? (opts.length ? `<div class="ct-attach"><select data-attach aria-label="Project to attach">
        ${opts.map((o) => `<option value="${o.id}"${o.ok ? (o === opts.find((x) => x.ok) ? ' selected' : '') : ' disabled'}>${esc(o.name)}${o.ok ? '' : ` (${o.why})`}</option>`).join('')}
      </select><button data-act="attach"${opts.some((o) => o.ok) ? '' : ' disabled'}>${rail?.attached?.length ? 'Attach too' : 'Attach'}</button></div>`
      : rail?.attached?.length ? '' : `<p class="note">Plan a line or an extension in Build → Build or Extend${c.family === 'relief' ? ', or a change to the line in Build → Change' : ''}, then attach it here.</p>`) : ''}`;
}

// A contract's details, in the dock's details panel.
// A relief contract: where along the line people were left behind on the last weekday measured (panels.js).
const whereLeft = (C, c) => whereLeftHtml(C.latest?.lines?.[c.line]?.where);

// A commute contract: last weekday's commuters on the trip, those on transit, those within the time limit and just
// over it, and how long the trip takes by transit and by car, so the card says where the gap is: riders, or speed
// (feedback after M6).
function commuteSplit(C, c) {
  const t = C.commuteOn(c, C.latest);
  if (!t.all) return '';
  const fmtN = (n) => Math.round(n).toLocaleString('en-CA');
  const pct = (n) => `${Math.round((100 * n) / t.all)}%`;
  return `<dt>Last weekday</dt><dd>${fmtN(t.all)} commuters</dd>
    <dt>By transit</dt><dd>${fmtN(t.transit)} (${pct(t.transit)})</dd>
    <dt>Within ${c.maxMin} min</dt><dd>${fmtN(t.within)} (${pct(t.within)})</dd>
    <dt>Up to 10 min over</dt><dd>${fmtN(t.over)}</dd>
    <dt>Usual trip</dt><dd>${t.transitMin !== null ? `transit ${Math.round(t.transitMin)} min` : 'no transit'}${t.carMin !== null ? ` · car ${Math.round(t.carMin)} min` : ''}</dd>`;
}

export function showContract(panel, C, c, { onTake, onAbandon, onNegotiate, onClose, rail, onAttach, onDetach, dev, onArc, onPlace }) {
  const p = c.pay;
  const rival = c.status === 'offered' && C.board.find((o) => o.id === c.conflictWith);
  const left = NEGOTIATE.counters - (c.counters ?? 0);
  const said = { accept: 'Agreed', half: 'Met you halfway', decline: 'Declined' };
  const negotiable = c.status === 'offered' && !c.mandate && !c.guided && c.family !== 'link';
  panel.innerHTML = `
    <button class="close back">Back</button>
    <div class="ct-top"><span>${ISSUERS[c.issuer].label} · ${familyLabel(c)}</span>${dots(c.difficulty)}</div>
    <h2>${esc(c.title)}</h2>
    <div class="kind">${STATUS[c.status](c)}</div>
    ${tags(C, c)}
    ${c.arc ? `<p class="note">A step in the <a href="#" data-act="arc">${esc(c.arcTitle)}</a> story: how it goes decides what comes next.</p>` : ''}
    ${c.order ? `<p class="note">${c.project ? `The Province's ${esc(c.project)} proposal: it is judged on the result, so the mode and
      route are yours, and any line that meets the target counts. ` : ''}The Province ordered this project, with its funding attached. It takes no slot and can't be
      refused or abandoned; missing the deadline keeps the money but costs Metrolinx standing ${RAIL.order.fail.metrolinx} and City
      ${RAIL.order.fail.city}.</p>` : ''}
    ${c.family === 'event' ? `<p class="note">The City expects you to carry the crowd. It takes no slot and can't be refused;
      it is judged on the event day (fans' trips home that end after midnight count too), paid in full if met, and
      missing it costs City standing ${EVENTS.fail.city} and Community ${EVENTS.fail.community}.</p>` : ''}
    ${c.mandate && !c.order && c.family !== 'event' ? `<p class="note">Council passed this motion. It takes no slot and can't be refused or abandoned;
      failing it costs City standing ${MOTION.fail.city} and Community ${MOTION.fail.community}.</p>` : ''}
    ${rival ? `<p class="note">Taking this withdraws "${esc(rival.title)}" from ${ISSUERS[rival.issuer].label}, and costs
      ${-STANDING.conflictLost} standing with them.</p>` : ''}
    <div class="section">Target</div>
    <p class="ct-target">${esc(C.targetText(c))}.</p>
    ${meter(C, c)}
    <dl>
      ${c.family === 'event' ? '' : `<dt>${c.family === 'relief' ? 'A usual weekday, when offered' : 'When the offer came'}</dt><dd>${C.valueText(c, c.start)}</dd>`}
      ${c.family === 'commute' ? `<dt>Commuters on that trip, usually</dt><dd>${Math.round(C.usualCommuters(c) ?? c.commuters).toLocaleString('en-CA')}</dd>${commuteSplit(C, c)}` : ''}
      ${c.family === 'share' ? `<dt>Weekday trips there</dt><dd>${Math.round(c.trips).toLocaleString('en-CA')}</dd>` : ''}
      ${c.family === 'weekend' ? `<dt>Weekend trips there a day</dt><dd>${Math.round(c.trips).toLocaleString('en-CA')}</dd>` : ''}
      ${c.history?.length ? `<dt>Daily results</dt><dd>${c.history.slice(-6).map((x) => C.valueText(c, x)).join(' · ')}</dd>` : ''}
    </dl>
    ${c.family === 'relief' ? whereLeft(C, c) : ''}
    ${c.family === 'gateway' ? `<p class="fin-note">Only GO and the subway cross the boundary today. A bus route of yours may run
      past it to a hub marked on the map, where people coming in park or change; and Metrolinx will run more trains on a
      GO line crossing here, paid by the train-hour (the GO line's Timetable, in Lines).</p>` : ''}
    <div class="section">Terms</div>
    ${c.family === 'event' ? `<dl>
      <dt>Event</dt><dd>${esc(c.when)}</dd>
      <dt>Fans</dt><dd>about ${Math.round(c.fans).toLocaleString('en-CA')}${c.fansCounted ? ` (${Math.round(c.fansCounted).toLocaleString('en-CA')} trips counted)` : ''}</dd>
      <dt class="total">Paid if met</dt><dd class="total">${money(p.total)}</dd>
    </dl>` : `<dl>
      <dt>Reach the target within</dt><dd>${weeksYears(c.deadline)}</dd>
      <dt>Hold it for</dt><dd>${onMedian(c) ? `${Math.ceil(holdOf(c) / 2)} of any ${holdOf(c)} weekdays in a row`
        : holdOf(c) === 1 ? 'a weekday (open by then)' : `${holdOf(c)} ${c.family === 'weekend' ? 'weekend days' : 'weekdays'} in a row`}</dd>
      <dt>Advance, on taking</dt><dd>${money(p.advance)}</dd>
      <dt>On holding the target</dt><dd>${money(p.total - p.advance)}${c.family === 'link' ? '' : `<small> + up to ${money(Math.round(p.total * TUNING.split.sustain * 0.5))} for beating it</small>`}</dd>
      <dt class="total">In all</dt><dd class="total">${money(p.total)}</dd>
      <dt>If it fails</dt><dd class="neg">${c.rail ? `missing the deadline keeps the money; failing later${c.order ? '' : ' or abandoning'} gives
        back ${Math.round(TUNING.clawback * 100)}% of these payments (never the grant)` : `${Math.round(TUNING.clawback * 100)}% of what was paid back`}</dd>
      ${c.paid ? `<dt>Paid so far</dt><dd>${money(c.paid)}</dd>` : ''}
      ${c.clawback ? `<dt>Clawed back</dt><dd class="neg">${money(-c.clawback)}</dd>` : ''}
    </dl>
    ${c.family === 'link' ? `<p class="note">Pay: what such a street typically costs (${money(c.gap)}: a collector past the places, with corners) × ${(c.issuerWeight ?? ISSUERS[c.issuer].weight).toFixed(2)} (${ISSUERS[c.issuer].label}, with your standing). Build it for less and keep the difference.</p>` : `<p class="note" title="Pay = gap × unit value × issuer weight (SPEC §7.10)">Pay: ${Math.round(c.gap).toLocaleString('en-CA')}
      ${c.family === 'coverage' ? (c.sites ? 'people' : 'residents') : c.family === 'share' || c.family === 'weekend' ? 'trips a day' : c.family === 'gateway' ? 'people a day fewer driving in' : c.family === 'traffic' ? (c.keep ? 'vehicle-hours of delay kept off each weekday evening peak' : `vehicle-hours of delay cut each weekday evening peak${c.build ? ` (${money(c.build)} of it the widening's typical cost, as hours)` : ''}`) : c.family === 'transitway' ? 'minutes cut from the bus run' : c.family === 'jobs' ? 'residents brought within reach' : c.family === 'partner' ? 'homes' : c.family === 'connect' ? 'people riding at the target' : c.family === 'civic' ? 'pupils\' seats' : 'people'} to gain ×
      ${money(c.unit ?? FAMILIES[c.family].unit)} × ${(c.issuerWeight ?? ISSUERS[c.issuer].weight).toFixed(2)} (${ISSUERS[c.issuer].label},
      with your standing)${c.order ? ` × ${RAIL.order.payShare}` : c.mandate ? ` × ${MOTION.payShare}` : ''}.</p>`}`}
    ${c.grant ? grantSection(c, rail) : ''}
    ${negotiable ? `<div class="section">Negotiate <small>${left} of ${NEGOTIATE.counters} counters left · standing ${Math.round(C.standing[c.issuer])}</small></div>
      ${c.answer ? `<p class="note ct-answer ${c.answer.answer}">${ISSUERS[c.issuer].label}: ${said[c.answer.answer]} on
        "${NEGOTIATE.levers[c.answer.lever].label.toLowerCase()}".</p>` : ''}
      <div class="ct-levers">${Object.entries(NEGOTIATE.levers).map(([k, L]) => `<button data-lever="${k}"${left > 0 ? '' : ' disabled'}
        title="${L.detail}"><b>${L.label}</b><small>${L.detail}</small></button>`).join('')}</div>` : ''}
    <div class="actions">
      ${dev ? `<button data-act="dev"${dev.primary ? ' class="primary"' : ''}>${esc(dev.label)}</button>` : ''}
      ${c.status === 'offered' ? `<button data-act="take" class="primary"${C.slotsFree > 0 ? '' : ' disabled title="All your contract slots are in use"'}>Take · ${money(p.advance)} now</button>` : ''}
      ${(c.status === 'active' || c.status === 'sustaining') && !c.mandate ? '<button data-act="abandon" class="danger">Abandon</button>' : ''}
    </div>
    ${c.status === 'offered' && C.slotsFree <= 0 ? `<p class="note">All ${C.slots} contract slots are in use.</p>` : ''}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="arc"]')?.addEventListener('click', (e) => { e.preventDefault(); onArc?.(); });
  panel.querySelectorAll('[data-place]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); onPlace?.(...a.dataset.place.split(',').map(Number)); }; });
  panel.querySelector('[data-act="take"]')?.addEventListener('click', onTake);
  panel.querySelector('[data-act="dev"]')?.addEventListener('click', () => dev.onClick());
  panel.querySelector('[data-act="attach"]')?.addEventListener('click', () => onAttach(panel.querySelector('[data-attach]').value));
  panel.querySelectorAll('[data-detach]').forEach((b) => { b.onclick = () => onDetach(b.dataset.detach); });
  panel.querySelectorAll('[data-lever]').forEach((b) => { b.onclick = () => onNegotiate(b.dataset.lever); });
  panel.querySelector('[data-act="abandon"]')?.addEventListener('click', () => {
    if (confirm(`Abandon "${c.title}"? It counts as a failure: ${Math.round(TUNING.clawback * 100)}% of the ${money(c.paid ?? 0)} paid goes back, and ${ISSUERS[c.issuer].label} standing drops ${-STANDING.fail(c.difficulty)}.`)) onAbandon();
  });
}
