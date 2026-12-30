// Construction in the UI (SPEC §12.3 stage 2): the Construction section of a plan's panel (phases, start,
// progress, pause, cancel) and the projects listed in the Build tab.

import { money } from '../game/finance.js';
import { seasonOf, withTeam } from '../game/projects.js';
import { years } from './railtool.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// What a project is doing, in a few words.
export function projectState(plan, phases) {
  const pr = plan.project;
  if (pr.built) return plan.kind === 'change' ? 'Finished, in service' : 'Open';
  const where = phases.length > 1 ? `phase ${pr.phase + 1} of ${phases.length}` : '';
  if (pr.paused) return `Paused${where ? `, ${where}` : ''}`;
  if (pr.stalled) return `Stopped: not enough money${where ? `, ${where}` : ''}`;
  return `Building${where ? ` ${where}` : ''}`;
}

export const progressOf = (plan, phases) => {
  const pr = plan.project;
  const total = phases.reduce((t, ph) => t + ph.workDays, 0);
  const done = pr.built ? total : phases.slice(0, pr.phase).reduce((t, ph) => t + ph.workDays, 0) + pr.worked * phases[pr.phase].workDays;
  return done / total;
};

// The Construction section, appended to a plan's panel. info: {phases, schedule (projects.js), today, stations
// (where a line plan can be split: [{m, name}]), problems, closes (text) , bus (text or null), cutsOf(ph) (the
// in-house team's cuts now)}; on: {cut(m), start(), pause(), cancel()}.
export function constructionSection(panel, plan, info, on) {
  const pr = plan.project;
  const { phases } = info;
  const team = phases.map((ph) => withTeam(ph, info.cutsOf(ph)));
  const base = phases.reduce((t, ph) => t + ph.cost, 0);
  const baseDays = phases.reduce((t, ph) => t + ph.workDays, 0);
  const total = team.reduce((t, x) => t + x.cost, 0);
  const days = team.reduce((t, x) => t + x.days, 0);
  const pc = (x) => `${Math.round(x * 100)}%`;
  const el = document.createElement('div');
  el.className = 'construction';
  const phaseRows = phases.map((ph, p) => {
    const when = info.schedule[p];
    const state = !pr ? '' : when.done ? 'built' : p === pr.phase ? 'building' : 'waiting';
    return `<tr class="${state}"><td>${phases.length > 1 ? `${p + 1}. ` : ''}${esc(ph.to ? `${ph.from}–${ph.to}` : ph.from)}</td>
      <td>${money(team[p].cost)}</td><td>${when.done ? (plan.kind === 'change' ? 'done' : 'open') : pr ? seasonOf(when.day) : years(team[p].days)}</td></tr>`;
  }).join('');
  if (!pr) {
    const cuts = new Set(plan.cuts ?? []);
    el.innerHTML = `<div class="section">Construction</div>
      ${info.stations.length ? `<div class="note">Split into phases at stations: each phase is built in turn (opening
        as soon as it is built) and needs its own site setup.</div>
        <div class="cut-list">${info.stations.map((s) => `<label class="check"><input type="checkbox" data-cut="${s.m}"${cuts.has(s.m) ? ' checked' : ''}>
          ${esc(s.name)}</label>`).join('')}</div>` : ''}
      <table class="phases"><thead><tr><th>${phases.length > 1 ? 'Phase' : 'Work'}</th><th>Cost</th><th>Time</th></tr></thead>
        <tbody>${phaseRows}</tbody></table>
      <div class="note">${money(total)} over about ${years(days)}: about ${money(total / days)} a day, paid as the work
        goes. Work stops while cash and credit can't cover a day.</div>
      <div class="note">${base - total >= 1e6 ? `Your in-house team saves ${money(base - total)} (${pc(1 - total / base)}) and
        ${pc(1 - days / baseDays)} of the time; without it, consultants would charge ${money(base)} over ${years(baseDays)}.
        The cuts follow the team as it is while the work goes on.`
        : 'With no experienced in-house team, consultants build it at full Toronto prices: a team (the Agency tab) cuts cost by up to half.'}${info.closes ? ` Closes ${esc(info.closes)} while it is built${info.bus ? `; the replacement bus (${esc(info.bus)}) runs meanwhile.` : ', with no replacement bus.'}` : ''}</div>
      ${info.problems.length ? '<div class="note warn">Fix the plan’s problems before building.</div>' : ''}
      <div class="actions"><button data-act="start" class="primary"${info.problems.length ? ' disabled' : ''}>Start construction</button></div>`;
    el.querySelectorAll('[data-cut]').forEach((b) => { b.onchange = () => on.cut(Number(b.dataset.cut)); });
    el.querySelector('[data-act="start"]').onclick = on.start;
  } else {
    const pct = Math.round(progressOf(plan, phases) * 100);
    el.innerHTML = `<div class="section">Construction</div>
      <div class="project-state${pr.stalled ? ' warn' : ''}">${projectState(plan, phases)} · ${pct}%</div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <table class="phases"><thead><tr><th>${phases.length > 1 ? 'Phase' : 'Work'}</th><th>Cost</th><th>Done by</th></tr></thead>
        <tbody>${phaseRows}</tbody></table>
      <div class="note">Spent ${money(pr.spent)}${pr.built ? '' : `; about ${money(team.slice(pr.phase).reduce((t, x, i) => t + x.cost * (i ? 1 : 1 - pr.worked), 0))}
        to go at ${money(team[pr.phase].cost / team[pr.phase].days)} a day while working`}.${pr.saved >= 1e6 ? ` Your team has saved ${money(pr.saved)} on it.` : ''}
        ${pr.built ? (plan.kind === 'change' ? 'The change is in service.' : plan.kind === 'street' ? ({ widen: 'The new lanes are open.', grade: 'Traffic runs through without stopping.', buslane: `${plan.lane === 'middle' ? 'Streetcars' : 'Buses'} have their own lane there.`, transit: 'Through traffic goes elsewhere; transit runs free.', priority: 'Buses and streetcars get priority at its signals.', bikelane: 'Cyclists have their own lane there.', remove: 'The street is gone.', carfree: 'Cars go around; people walk and cycle there.', bikepark: 'Cyclists leave their bikes there.', oneway: 'Traffic runs the new way.', speed: 'The new limit is in force.', calm: 'Traffic goes slower there.', path: 'People walk and cycle along it.' }[plan.type] ?? 'Buses can run on it.') : plan.extend ? `Riders use it; it runs on ${esc(plan.name.replace(/ extension$/, ''))}’s timetable.` : 'Riders use it; its timetable is below.')
          : `Dates assume the money keeps coming.${plan.kind !== 'change' ? ' Each phase opens when it is built.' : ''}`}${info.closes && !pr.built ? ` Closed meanwhile: ${esc(info.closes)}${info.bus ? `, with a replacement bus (${esc(info.bus)})` : ', with no replacement bus'}.` : ''}</div>
      ${pr.built ? '' : `<div class="actions"><button data-act="cancel" class="danger">Cancel project</button>
        <button data-act="pause">${pr.paused ? 'Resume' : 'Pause'}</button></div>`}`;
    el.querySelector('[data-act="pause"]')?.addEventListener('click', on.pause);
    el.querySelector('[data-act="cancel"]')?.addEventListener('click', () => {
      if (confirm(`Cancel ${plan.kind === 'change' ? 'this project' : 'construction'}? The ${money(pr.spent)} spent is lost; the plan stays as a plan.`)) on.cancel();
    });
    panel.querySelector('[data-act="edit"]')?.remove();
    const kind = panel.querySelector('.kind');
    if (kind) kind.textContent = kind.textContent.replace('plan, not built', pr.built ? (plan.kind === 'change' ? 'finished' : 'open')
      : pr.phase > 0 && plan.kind !== 'change' ? 'part open, under construction' : 'under construction');
  }
  const actions = panel.querySelector(':scope > .actions');
  panel.insertBefore(el, actions);
}

// A project in the Build tab's list.
export function projectItem(plan, chip, title, phases) {
  const pr = plan.project;
  const pct = Math.round(progressOf(plan, phases) * 100);
  return `<button class="plan-item project" data-plan="${plan.id}">${chip} <b>${esc(title)}</b>
    <span class="meta${pr.stalled ? ' warn' : ''}">${projectState(plan, phases)} · ${pct}% · ${money(pr.spent)} spent</span>
    <span class="bar"><i style="width:${pct}%"></i></span></button>`;
}
