// The Agency tab (SPEC §6.9): the in-house team by discipline, its salaries, and what it cuts and has saved.

import { money } from '../game/finance.js';
import { DISCIPLINES, TEAM } from '../game/team.js';

const pc = (x) => `${Math.round(x * 100)}%`;

// The tab's contents. working: {any, tunnel} (is the team on a project now).
export function agencyHtml(team, working) {
  const fx = team.effects();
  const surface = team.cuts(0);
  const tunnel = team.cuts(1);
  const rows = DISCIPLINES.map((d) => {
    const s = team.staff[d.id];
    const busy = d.tunnel ? working.tunnel : working.any;
    let next = TEAM.idleDays + 1; // the idle day on which the next step leaves
    while (next <= s.idle) next += TEAM.idleDays;
    const idle = s.steps && !busy ? `idle ${s.idle} day${s.idle === 1 ? '' : 's'}: ${TEAM.stepPeople} staff leave in ${next - s.idle} day${next - s.idle === 1 ? '' : 's'}` : '';
    const cut = [d.cost && `−${pc(d.cost * fx[d.id])} cost`, d.time && `−${pc(d.time * fx[d.id])} time`].filter(Boolean).join(' · ');
    return `<div class="team-row">
      <div class="team-head"><b>${d.name}</b><span class="soft">${d.note}</span></div>
      <div class="team-staff">
        <button data-hire="${d.id}" data-d="-1" aria-label="Fewer ${d.name} staff"${s.steps ? '' : ' disabled'}>−</button>
        <span class="pips" title="${s.steps * TEAM.stepPeople} staff">${Array.from({ length: TEAM.maxSteps }, (_, i) => `<i class="${i < s.steps ? 'on' : ''}"></i>`).join('')}</span>
        <button data-hire="${d.id}" data-d="1" aria-label="More ${d.name} staff"${s.steps < TEAM.maxSteps ? '' : ' disabled'}>+</button>
        <span class="soft">${s.steps * TEAM.stepPeople} staff · ${money(s.steps * TEAM.stepYear)} a year</span>
      </div>
      <div class="team-exp"><span class="bar"><i style="width:${pc(s.exp)}"></i></span>
        <span>${pc(s.exp)} experience</span><span class="${idle ? 'warn' : 'soft'}">${idle || (s.steps ? 'working' : '')}</span></div>
      <div class="team-cut">Now: ${cut} <span class="soft">(at most −${pc(d.cost)} cost${d.time ? `, −${pc(d.time)} time` : ''})</span></div>
    </div>`;
  }).join('');
  return `<div class="team-sum">
      <div><span class="soft">Cost cut now</span><b>−${pc(tunnel.cost)}</b><span class="soft">tunnelled · −${pc(surface.cost)} other</span></div>
      <div><span class="soft">Time cut now</span><b>−${pc(surface.time)}</b></div>
      <div><span class="soft">Salaries</span><b>${money(team.salaryYear)}</b><span class="soft">a year</span></div>
      <div><span class="soft">Saved so far</span><b>${money(team.saved)}</b></div>
    </div>
    ${rows}
    <p class="fin-note">Every project without a team goes to consultants at full Toronto prices, and they take what they
      learn with them. Staff gain experience only while a project is being built (two years of steady work to full);
      new hires start with none. A discipline with no work for more than a season loses ${TEAM.stepPeople} staff each
      season, and their experience goes with them. A full, experienced team builds for half the cost in 30% less time.</p>`;
}
