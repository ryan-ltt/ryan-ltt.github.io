// The Contracts tab (SPEC §7.4, §9.1): the board of offers, the contracts you hold and the finished ones, as
// cards with a now-vs-target meter; your standing with each issuer; and a contract's details (in the dock's
// details panel) with its terms, negotiation and Take or Abandon.

import { FAMILIES, ISSUERS, MOTION, NEGOTIATE, STANDING, TUNING } from '../game/contractdata.js';
import { money } from '../game/finance.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dots = (n) => `<span class="dots" title="Difficulty ${n} of 5">${'●'.repeat(n)}<i>${'●'.repeat(5 - n)}</i></span>`;
const checks = (n) => `${n} week${n === 1 ? '' : 's'}`;

const STATUS = {
  offered: (c) => (c.guided ? `${checks(c.deadline)} once taken` : `Expires in ${checks(c.expiresIn)}`),
  active: (c) => `${checks(c.checksLeft)} to reach the target`,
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
  if (c.mandate) t.push('<span class="ct-tag mandate">Council motion · no slot</span>');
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
    <div class="ct-top"><span>${ISSUERS[c.issuer].label} · ${FAMILIES[c.family].label}</span>${dots(c.difficulty)}</div>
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
    ${sub === 'board' ? `<p class="fin-note">Results are judged once a week, at Saturday midnight, on the average of
      that week's weekdays. Contracts are judged on outcomes: any service that delivers counts.</p>` : ''}`;
  if (html !== el.drawnHtml) {
    el.innerHTML = html;
    el.drawnHtml = html;
  }
}

// A contract's details, in the dock's details panel.
export function showContract(panel, C, c, { onTake, onAbandon, onNegotiate, onClose }) {
  const p = c.pay;
  const rival = c.status === 'offered' && C.board.find((o) => o.id === c.conflictWith);
  const left = NEGOTIATE.counters - (c.counters ?? 0);
  const said = { accept: 'Agreed', half: 'Met you halfway', decline: 'Declined' };
  const negotiable = c.status === 'offered' && !c.mandate && !c.guided;
  panel.innerHTML = `
    <button class="close back">Back</button>
    <div class="ct-top"><span>${ISSUERS[c.issuer].label} · ${FAMILIES[c.family].label}</span>${dots(c.difficulty)}</div>
    <h2>${esc(c.title)}</h2>
    <div class="kind">${STATUS[c.status](c)}</div>
    ${tags(C, c)}
    ${c.mandate ? `<p class="note">Council passed this motion. It takes no slot and can't be refused or abandoned;
      failing it costs City standing ${MOTION.fail.city} and Community ${MOTION.fail.community}.</p>` : ''}
    ${rival ? `<p class="note">Taking this withdraws "${esc(rival.title)}" from ${ISSUERS[rival.issuer].label}, and costs
      ${-STANDING.conflictLost} standing with them.</p>` : ''}
    <div class="section">Target</div>
    <p class="ct-target">${esc(C.targetText(c))}.</p>
    ${meter(C, c)}
    <dl>
      <dt>When the offer came</dt><dd>${C.valueText(c, c.start)}</dd>
      ${c.family === 'commute' ? `<dt>Commuters on that trip</dt><dd>${Math.round(c.commuters).toLocaleString('en-CA')}</dd>` : ''}
      ${c.family === 'share' ? `<dt>Weekday trips there</dt><dd>${Math.round(c.trips).toLocaleString('en-CA')}</dd>` : ''}
      ${c.history?.length ? `<dt>Weekly results</dt><dd>${c.history.map((x) => C.valueText(c, x)).join(' · ')}</dd>` : ''}
    </dl>
    <div class="section">Terms</div>
    <dl>
      <dt>Reach the target within</dt><dd>${checks(c.deadline)}</dd>
      <dt>Then keep it for</dt><dd>${checks(c.sustain)}</dd>
      <dt>Advance, on taking</dt><dd>${money(p.advance)}</dd>
      <dt>On reaching the target</dt><dd>${money(p.onTarget)}</dd>
      <dt>Each week sustained</dt><dd>${money(p.perSeason)}<small> + up to 50% for beating the target</small></dd>
      <dt class="total">In all</dt><dd class="total">${money(p.total)}</dd>
      <dt>If it fails</dt><dd class="neg">${Math.round(TUNING.clawback * 100)}% of what was paid back</dd>
      ${c.paid ? `<dt>Paid so far</dt><dd>${money(c.paid)}</dd>` : ''}
      ${c.clawback ? `<dt>Clawed back</dt><dd class="neg">${money(-c.clawback)}</dd>` : ''}
    </dl>
    <p class="note" title="Pay = gap × unit value × issuer weight (SPEC §7.10)">Pay: ${Math.round(c.gap).toLocaleString('en-CA')}
      ${c.family === 'coverage' ? 'residents' : c.family === 'share' ? 'trips a day' : 'people'} to gain ×
      ${money(FAMILIES[c.family].unit)} × ${(c.issuerWeight ?? ISSUERS[c.issuer].weight).toFixed(2)} (${ISSUERS[c.issuer].label},
      with your standing)${c.mandate ? ` × ${MOTION.payShare}` : ''}.</p>
    ${negotiable ? `<div class="section">Negotiate <small>${left} of ${NEGOTIATE.counters} counters left · standing ${Math.round(C.standing[c.issuer])}</small></div>
      ${c.answer ? `<p class="note ct-answer ${c.answer.answer}">${ISSUERS[c.issuer].label}: ${said[c.answer.answer]} on
        "${NEGOTIATE.levers[c.answer.lever].label.toLowerCase()}".</p>` : ''}
      <div class="ct-levers">${Object.entries(NEGOTIATE.levers).map(([k, L]) => `<button data-lever="${k}"${left > 0 ? '' : ' disabled'}
        title="${L.detail}"><b>${L.label}</b><small>${L.detail}</small></button>`).join('')}</div>` : ''}
    <div class="actions">
      ${c.status === 'offered' ? `<button data-act="take" class="primary"${C.slotsFree > 0 ? '' : ' disabled title="All your contract slots are in use"'}>Take · ${money(p.advance)} now</button>` : ''}
      ${(c.status === 'active' || c.status === 'sustaining') && !c.mandate ? '<button data-act="abandon" class="danger">Abandon</button>' : ''}
    </div>
    ${c.status === 'offered' && C.slotsFree <= 0 ? `<p class="note">All ${C.slots} contract slots are in use.</p>` : ''}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="take"]')?.addEventListener('click', onTake);
  panel.querySelectorAll('[data-lever]').forEach((b) => { b.onclick = () => onNegotiate(b.dataset.lever); });
  panel.querySelector('[data-act="abandon"]')?.addEventListener('click', () => {
    if (confirm(`Abandon "${c.title}"? It counts as a failure: ${Math.round(TUNING.clawback * 100)}% of the ${money(c.paid ?? 0)} paid goes back, and ${ISSUERS[c.issuer].label} standing drops ${-STANDING.fail(c.difficulty)}.`)) onAbandon();
  });
}
