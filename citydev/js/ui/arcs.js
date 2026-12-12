// The Arcs tab (SPEC §7.15, M6 stage 7): where the stories live. Stories: each running arc as a timeline of its
// steps (grades, and links to their contracts), arcs gone quiet, and districts built. Inbox: the characters'
// messages, newest first.

import { ISSUERS } from '../game/contractdata.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
const GRADE = { strong: 'Strong', met: 'Met', poor: 'Poor' };
const OUTCOME = { strong: 'completed, strong', met: 'completed', failed: 'failed', abandoned: 'abandoned', expired: 'not taken', withdrawn: 'withdrawn' };
const ago = (weeks) => (weeks <= 0 ? 'this week' : weeks === 1 ? 'last week' : `${weeks} weeks ago`);

// A step's contract, as a link while the contract can still be opened.
function contractLine(A, e) {
  const C = A.C;
  const live = [...C.board, ...C.held, ...C.done].find((c) => c.id === e.id);
  const state = e.outcome ? OUTCOME[e.outcome] : live?.status === 'offered' ? `on the board, ${live.expiresIn} week${live.expiresIn === 1 ? '' : 's'} left`
    : live?.status === 'sustaining' ? 'yours, on target' : 'yours';
  const title = live ? `<a href="#" data-contract="${e.id}">${esc(e.title)}</a>` : esc(e.title);
  return `<li>${title} <span class="soft">· ${state}</span></li>`;
}

function avatar(p) {
  return `<i class="arc-face ${p.issuer}" aria-hidden="true">${esc(p.initials || '?')}</i>`;
}

// An arc's steps as a timeline: grade chips, and each step's contracts.
function timeline(A, s) {
  return s.history.map((h, i) => {
    const now = h.grade === null;
    const chip = now ? '<b class="arc-grade now">Now</b>' : `<b class="arc-grade ${h.grade}">${GRADE[h.grade]}</b>`;
    return `<li class="${now ? 'now' : ''}"><div class="arc-step">${chip}<span>Step ${i + 1}: ${esc(h.title)}</span></div>
      ${h.contracts.length ? `<ul>${h.contracts.map((e) => contractLine(A, e)).join('')}</ul>`
        : now ? '<p class="soft">Waiting for the right moment: its contracts come when the city is ready.</p>' : ''}</li>`;
  }).join('');
}

function storyCard(A, id) {
  const def = A.defs.get(id);
  const s = A.state[id];
  const last = A.inbox.find((m) => m.arc === id);
  const steps = timeline(A, s);
  const quote = last ? (() => { const p = A.speaker(id, last.who); return `<blockquote class="arc-quote">${avatar(p)}<div>“${esc(last.text)}”<cite>${esc(p.name)}</cite></div></blockquote>`; })() : '';
  return `<article class="arc-card" data-arc="${id}">
    <div class="arc-head"><h3>${esc(def.title)}</h3><span class="soft">${ISSUERS[def.lead].short} · started ${ago(A.C.checks - s.started)}</span></div>
    ${quote}
    <ol class="arc-steps">${steps}</ol>
    <div class="actions"><button data-map="${id}">Show on the map</button></div>
  </article>`;
}

// fresh: how many of the newest messages to highlight as new.
// A finished arc: its landmark, how it finished, its skyline, what it opened, and its story folded away.
function districtCard(A, d) {
  const s = A.state[d.arc];
  const dev = d.dev && A.C.developments.get(d.dev);
  const opens = A.opens(d.arc);
  return `<article class="arc-card district ${d.grade}" data-arc="${d.arc}">
    <div class="arc-head"><h3>${esc(d.landmark)}</h3><b class="arc-grade ${d.grade === 'strong' ? 'strong' : 'met'}">${d.grade === 'strong' ? 'Strong finish' : 'Recovered'}</b></div>
    <p class="soft">Finished ${ago(A.C.checks - d.check)}, in ${s.history.length} steps.${opens.length ? ` Opens the way for ${opens.map(esc).join(', ')}.` : ''}</p>
    ${dev ? `<p>Its skyline: <a href="#" data-dev="${dev.id}">${esc(dev.name)}</a> <span class="soft">· ${dev.massing.towers} towers, ${dev.homes.toLocaleString('en-CA')} homes</span></p>` : ''}
    <details><summary>The story</summary><ol class="arc-steps">${timeline(A, s)}</ol></details>
    <div class="actions"><button data-before="${d.arc}" class="primary">Before / after</button><button data-map="${d.arc}">Show on the map</button></div>
  </article>`;
}

export function renderArcs(el, A, sub, fresh = 0) {
  if (sub === 'inbox') {
    el.innerHTML = A.inbox.length ? `<ul class="arc-inbox">${A.inbox.map((m, i) => {
      const p = A.speaker(m.arc, m.who);
      return `<li class="${i < fresh ? 'unread' : ''}" data-arc="${m.arc}">${avatar(p)}<div>
        <div class="arc-from"><b>${esc(p.name)}</b> <span class="soft">${esc(p.role)}</span></div>
        <p>“${esc(m.text)}”</p>
        <div class="soft">${esc(A.defs.get(m.arc).title)} · ${ago(A.C.checks - m.check)}</div></div></li>`;
    }).join('')}</ul>` : '<p class="note">No messages yet. The people behind each story write when it starts and as it turns.</p>';
    return;
  }
  const ids = [...A.defs.keys()];
  const running = ids.filter((id) => A.state[id].status === 'active');
  const quiet = ids.filter((id) => A.state[id].status === 'dormant');
  const built = A.districts;
  el.innerHTML = `
    ${running.length ? running.map((id) => storyCard(A, id)).join('')
      : `<p class="note">No stories running. An arc starts when the city changes around it: a crowded line, rising land
        values, or standing with the people behind it. Its first offer comes to the Board, tagged with its name.</p>`}
    ${quiet.length ? `<div class="section">Gone quiet</div><dl>${quiet.map((id) => `<dt>${esc(A.defs.get(id).title)}</dt>
      <dd>Its first offer went untaken. It can come back in ${A.state[id].dormantFor} week${A.state[id].dormantFor === 1 ? '' : 's'}.</dd>`).join('')}</dl>` : ''}
    ${built.length ? `<div class="section">Districts built</div>${built.slice().reverse().map((d) => districtCard(A, d)).join('')}` : ''}`;
}
