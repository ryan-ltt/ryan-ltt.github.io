// The guide card (SPEC §7.14, M4 stage 6): at the top of the Contracts tab while the guided first contracts run,
// the open one's steps with checkmarks, and which control to press (it pulses). Nothing floats on the map.
//
// P (probes from main.js): {editorOpen, drafted (the draft route has been routed), tab, selected (line or route
// id shown), financeSeen, lineSeen}.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The steps for guided contract c: [{text, done, pulse (a selector, for the current step)}].
function steps(C, c, P) {
  const taken = c.status !== 'offered';
  const saved = !!c.routes?.length;
  const take = { text: `Take “${c.title}” (it takes no slot, and failing costs nothing)`, done: taken,
    pulse: P.detail === c.id ? '#info [data-act="take"]' : `[data-contract="${c.id}"]` };
  const build = P.tab === 'build' ? '#tool-bus' : '[data-tab="build"]';
  // While drawing: the Buy button when the route is short of buses, else Save.
  const buyOrSave = P.short ? '#palette [data-fleet] button' : '#palette [data-act="save"]';
  const finish = (text) => ({ text, done: c.status === 'completed' });
  if (c.family === 'coverage') {
    const nb = C.nb[c.area].name;
    return [take,
      { text: 'Open Build and choose Bus route (or press B)', done: P.editorOpen || saved, pulse: build },
      { text: `Click the map in ${nb} (purple) to start, through its middle, then at ${c.station} station to finish`,
        done: P.drafted || saved },
      { text: 'Buy the buses it needs (the button by Save: a route short of buses runs less often), keep a bus every 10 min or better on weekday mornings, then Save route',
        done: saved, pulse: buyOrSave },
      finish(`Reach ${c.target}% of residents near frequent service: it counts as soon as the route opens`)];
  }
  if (c.family === 'commute') {
    return [take,
      { text: `Draw a bus route from ${C.nb[c.from].name} (blue) to ${c.station} station. The striped ghost bar on this contract shows the projected result as you draw`,
        done: P.drafted || saved, pulse: P.editorOpen ? null : build },
      { text: 'Make it frequent at rush hour: Timetable → Weekday 6–10 every 5 or 8 min, buy the buses it needs, then Save route',
        done: saved && c.amHeadway <= 8, pulse: P.editorOpen ? (P.short ? buyOrSave : '#palette [data-act="timetable"]') : null },
      finish(`${c.target} commuters there in ${c.maxMin} min or less. Speed up time: guided results come each weekday at midnight`)];
  }
  return [take,
    { text: `Open Lines and pick ${c.title.replace(/^Relieve /, '')}: see where it fills up and how many it leaves behind`,
      done: P.lineSeen || saved, pulse: P.tab === 'lines' ? null : '[data-tab="lines"]' },
    { text: 'Draw a bus route along its busiest stretch, every 5 min at rush hour. Articulated buses carry more', done: saved,
      pulse: P.editorOpen ? buyOrSave : build },
    { text: 'Look at Finance → Overview: every bus costs money for each hour it runs', done: P.financeSeen,
      pulse: P.tab === 'finance' ? null : '[data-tab="finance"]' },
    finish(`At most ${c.target.toLocaleString('en-CA')} left behind on a weekday: results each midnight`)];
}

// {html, pulse}: the card, and the selector to pulse (or null).
export function renderGuide(C, P) {
  const T = C.tutorial;
  if (!T.active) return { html: '', pulse: null };
  const c = [...C.held, ...C.board].find((x) => x.guided);
  if (!c) {
    return { html: `<div class="guide"><div class="guide-head"><b>Getting started</b><span>${T.step + 1} of 3</span></div>
      <p>The next guided contract comes once a weekday has been measured.</p>
      <div class="guide-foot"><button data-guide="skip">Skip the guide</button></div></div>`, pulse: null };
  }
  const list = steps(C, c, P);
  // A later step done means the earlier ones are too.
  for (let i = list.length - 2; i >= 0; i--) if (list[i + 1].done) list[i].done = true;
  const now = list.findIndex((s) => !s.done);
  const html = `<div class="guide">
    <div class="guide-head"><b>Getting started</b><span>${c.guideStep + 1} of 3</span></div>
    <ol>${list.map((s, i) => `<li class="${s.done ? 'done' : i === now ? 'now' : ''}">${esc(s.text)}</li>`).join('')}</ol>
    <div class="guide-foot">${C.guideOnly ? '<span>The full board opens when these are done, or next week.</span>' : '<span></span>'}
      <button data-guide="skip">Skip the guide</button></div>
  </div>`;
  return { html, pulse: now >= 0 ? list[now].pulse ?? null : null };
}
