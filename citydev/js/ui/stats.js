// The Statistics tab (player's ask 2026-12-19): the city's travel day by day (game/stats.js records), against Day 1,
// the city as inherited (monday.json stats). Four pages: Ridership, Network, City, Roads (M7 stage 1: driving on the
// simulated roads; Day 1 has none, so its numbers are against the first weekday measured). Each number is the latest
// weekday's (weekends travel differently, so they are compared with nothing); each chart runs over every day played,
// weekends shaded, with Day 1 as a dashed line where it compares. Hover a chart for a day's value.
import { BOARD_MODES } from '../game/stats.js';
import { formatClock } from '../sim/calendar.js';
import { MODES } from '../sim/travel.js';
import { PURPOSES } from '../sim/trips.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (n) => Math.round(n).toLocaleString('en-CA');
const big = (n) => (Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : Math.abs(n) >= 1e4 ? `${Math.round(n / 1000)}k` : fmt(n));
const pct = (x, dp = 1) => `${(x * 100).toFixed(dp)}%`;
const dollars = (x) => `$${x.toFixed(2)}`;
const dayLabel = (day) => formatClock(day * 1440).replace(/ \d\d:\d\d$/, '');
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const T = MODES.indexOf('transit');
const CAR = MODES.indexOf('car');
const LIFT = MODES.indexOf('lift');
// Mode colours (a stacked bar's order: transit, car, walk, bike, lift; css --st-m*).
const MODE_ORDER = ['transit', 'car', 'walk', 'bike', 'lift'];
const MODE_LABEL = { transit: 'Transit', car: 'Driving', walk: 'Walking', bike: 'Cycling', lift: 'Getting a lift' };
const PURPOSE_LABEL = { home: 'Going home', work: 'Work', school: 'School', campus: 'College and university', shopping: 'Shopping',
  errands: 'Errands', healthcare: 'Healthcare', leisure: 'Leisure', worship: 'Worship', visiting: 'Visiting' };

const transitOf = (d) => d.modes[T];
const shareOf = (d) => d.modes[T] / (sum(d.modes) || 1);
const boardOf = (d) => sum(Object.values(d.board ?? {}));

// A change against a reference: "+12.3% vs Day 1" (or the points for a share).
function delta(now, then, { points = false, label = 'Day 1' } = {}) {
  if (then == null || now == null) return '';
  if (points) {
    const p = (now - then) * 100;
    return `<span class="st-delta">${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(1)} pts vs ${label}</span>`;
  }
  if (!then) return '';
  const r = now / then - 1;
  return `<span class="st-delta">${r >= 0 ? '+' : '−'}${Math.abs(r * 100).toFixed(1)}% vs ${label}</span>`;
}

// A line chart over every day played: series [{label, value(d), cls}], Day 1 as a dashed line (base), weekends
// shaded. The points ride on the svg for the hover tooltip (wireCharts).
function lineChart(days, series, { base = null, fmtY = big, minZero = true } = {}) {
  if (days.length < 2) return '<div class="st-empty">A chart appears after two days.</div>';
  const W = 300, H = 96, L = 4, R = 4, TOP = 8, B = 16;
  const vals = series.flatMap((s) => days.map((d) => s.value(d))).filter((v) => v != null && isFinite(v));
  if (base != null) vals.push(base);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (minZero) lo = Math.min(0, lo);
  if (hi === lo) hi = lo + 1;
  const pad = (hi - lo) * 0.08;
  hi += pad;
  if (!minZero) lo -= pad;
  const x = (i) => L + (i / (days.length - 1)) * (W - L - R);
  const y = (v) => TOP + (1 - (v - lo) / (hi - lo)) * (H - TOP - B);
  const step = (W - L - R) / (days.length - 1);
  const shade = days.map((d, i) => {
    if (d.kind === 'weekday') return '';
    const a = Math.max(L, x(i) - step / 2);
    const b = Math.min(W - R, x(i) + step / 2);
    return `<rect class="st-weekend" x="${a}" y="${TOP}" width="${b - a}" height="${H - TOP - B}"/>`;
  }).join('');
  const lines = series.map((s) => {
    const pts = days.map((d, i) => [x(i), s.value(d)]).filter(([, v]) => v != null && isFinite(v));
    return `<path class="st-line ${s.cls ?? ''}" d="${pts.map(([px, v], k) => `${k ? 'L' : 'M'}${px.toFixed(1)},${y(v).toFixed(1)}`).join('')}"/>`;
  }).join('');
  const baseLine = base != null ? `<line class="st-base" x1="${L}" x2="${W - R}" y1="${y(base)}" y2="${y(base)}"/><text class="st-axis" x="${W - R}" y="${y(base) - 3}" text-anchor="end">Day 1</text>` : '';
  const axis = `<text class="st-axis" x="${L}" y="${H - 3}">${esc(dayLabel(days[0].day))}</text><text class="st-axis" x="${W - R}" y="${H - 3}" text-anchor="end">${esc(dayLabel(days.at(-1).day))}</text>
    <text class="st-axis" x="${L}" y="${TOP + 2}" dominant-baseline="hanging">${esc(fmtY(hi - pad))}</text>`;
  const tips = days.map((d, i) => ({ x: x(i) / W, t: `${dayLabel(d.day)}${d.kind !== 'weekday' ? ' (weekend)' : ''}`,
    v: series.map((s) => [s.label, s.value(d) == null ? '—' : fmtY(s.value(d))]) }));
  const legend = series.length > 1 ? `<div class="st-legend">${series.map((s) => `<span><i class="st-key ${s.cls ?? ''}"></i>${esc(s.label)}</span>`).join('')}${base != null ? '<span><i class="st-key st-key-base"></i>Day 1</span>' : ''}</div>` : '';
  return `${legend}<div class="st-chart" data-tips='${esc(JSON.stringify(tips))}'><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img"
    aria-label="${esc(series.map((s) => s.label).join(', '))} by day">${shade}${baseLine}${lines}<line class="st-cross" y1="${TOP}" y2="${H - B}" x1="0" x2="0" visibility="hidden"/></svg>${axis ? `<svg class="st-axes" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${axis}</svg>` : ''}<div class="st-tip" hidden></div></div>`;
}

// A headline: the number, its change on Day 1 and on a week before, and a chart.
function headline(title, now, { base, week, fmtV = big, points = false, note = '', chart = '', baseLabel = 'Day 1' }) {
  return `<div class="st-card"><div class="st-title">${esc(title)}</div>
    <div class="st-big">${now == null ? '—' : fmtV(now)}</div>
    <div class="st-deltas">${delta(now, base, { points, label: baseLabel })}${delta(now, week, { points, label: 'a week before' })}</div>
    ${note ? `<p class="st-note">${note}</p>` : ''}${chart}</div>`;
}

// Rows of label, latest value and Day 1's, with a bar for the latest (a tick for Day 1) when shares are shown.
function table(rows, { heads = ['', 'Latest', 'Day 1'], bars = false, fmtV = big } = {}) {
  const max = Math.max(...rows.flatMap((r) => [r[1] ?? 0, r[2] ?? 0]), 1e-9);
  return `<table class="st-table"><thead><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(([label, now, then, key]) => `<tr>
    <td>${key ? `<i class="st-key ${key}"></i>` : ''}${esc(label)}${bars && now != null ? `<span class="st-bar"><b style="width:${(100 * now / max).toFixed(1)}%"></b>${then != null ? `<em style="left:${(100 * then / max).toFixed(1)}%"></em>` : ''}</span>` : ''}</td>
    <td>${now == null ? '—' : fmtV(now)}</td>${heads.length > 2 ? `<td>${then == null ? '—' : fmtV(then)}</td>` : ''}</tr>`).join('')}</tbody></table>`;
}

// Two 100% bars (latest weekday, Day 1) of the trips by mode, with the shares in a table (the lighter colours need
// the labels: dataviz relief rule).
function modeSplit(now, base) {
  const bar = (d, label) => {
    const all = sum(d.modes) || 1;
    return `<div class="st-stack-row"><span>${label}</span><div class="st-stack">${MODE_ORDER.map((m, k) => {
      const v = d.modes[MODES.indexOf(m)] / all;
      return `<b class="st-m${k}" style="width:${(v * 100).toFixed(2)}%" title="${MODE_LABEL[m]}: ${pct(v)}"></b>`;
    }).join('')}</div></div>`;
  };
  const share = (d, m) => d.modes[MODES.indexOf(m)] / (sum(d.modes) || 1);
  return `<div class="st-card"><div class="st-title">How people travel</div>
    ${now ? bar(now, 'Latest') : ''}${base ? bar(base, 'Day 1') : ''}
    ${table(MODE_ORDER.map((m, k) => [MODE_LABEL[m], now ? share(now, m) : null, base ? share(base, m) : null, `st-m${k}`]), { fmtV: (v) => pct(v) })}</div>`;
}

// Transit trips by the hour they started: the latest weekday's bars, Day 1 as a dashed step.
function byHour(now, base) {
  const W = 300, H = 110, TOP = 8, B = 16;
  const src = now ?? base;
  if (!src) return '';
  const hi = Math.max(...src.hTr, ...(base?.hTr ?? [0])) * 1.08 || 1;
  const bw = W / 24;
  const y = (v) => TOP + (1 - v / hi) * (H - TOP - B);
  const bars = now ? now.hTr.map((v, h) => `<rect class="st-hour" x="${h * bw + 1}" y="${y(v)}" width="${bw - 2}" height="${Math.max(0, H - B - y(v))}" rx="1.5"/>`).join('') : '';
  const step = base ? `<path class="st-base" d="${base.hTr.map((v, h) => `${h ? 'L' : 'M'}${h * bw},${y(v)}L${(h + 1) * bw},${y(v)}`).join('')}"/>` : '';
  const ticks = [0, 6, 12, 18].map((h) => `<text class="st-axis" x="${h * bw + 1}" y="${H - 3}">${String(h).padStart(2, '0')}:00</text>`).join('');
  const tips = src.hTr.map((_, h) => ({ x: (h + 0.5) / 24, t: `${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00`,
    v: [...(now ? [['Latest', big(now.hTr[h])]] : []), ...(base ? [['Day 1', big(base.hTr[h])]] : [])] }));
  return `<div class="st-card"><div class="st-title">Transit trips by hour</div>
    <div class="st-legend">${now ? '<span><i class="st-key st-key-hour"></i>Latest weekday</span>' : ''}${base ? '<span><i class="st-key st-key-base"></i>Day 1</span>' : ''}</div>
    <div class="st-chart" data-tips='${esc(JSON.stringify(tips))}'><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Transit trips by hour">${bars}${step}<line class="st-cross" y1="${TOP}" y2="${H - B}" x1="0" x2="0" visibility="hidden"/></svg>
    <svg class="st-axes" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${ticks}</svg><div class="st-tip" hidden></div></div></div>`;
}

// v: {log (StatsLog), base (Day 1's record or null), sub ('ridership' | 'network' | 'city' | 'roads'), name(line id) → text}
export function renderStats(el, v) {
  const days = v.log.days;
  const base = v.base;
  const now = v.log.latest('weekday');
  const week = now && days.find((d) => d.day === now.day - 7);
  const when = now ? `<p class="st-when">Numbers are for the latest weekday, ${esc(dayLabel(now.day))}, against Day 1 (the city as you inherited it). Charts run over every day played; weekends are shaded.</p>`
    : `<p class="st-when">${days.length ? 'No weekday measured yet: numbers come after the next weekday ends.' : 'The first numbers come at midnight, when today is measured.'} Day 1's are shown meanwhile.</p>`;
  let html = when;
  if (v.sub === 'ridership') {
    html += headline('Transit trips a day', now ? transitOf(now) : null, { base: base && transitOf(base), week: week && transitOf(week),
      chart: lineChart(days, [{ label: 'Transit trips', value: transitOf }], { base: base && transitOf(base) }) });
    html += headline('Transit’s share of all trips', now ? shareOf(now) : null, { base: base && shareOf(base), week: week && shareOf(week), fmtV: pct, points: true,
      chart: lineChart(days, [{ label: 'Transit share', value: shareOf }], { base: base && shareOf(base), fmtY: (x) => pct(x, 0), minZero: false }) });
    html += modeSplit(now, base);
    const ps = PURPOSES.map((p, i) => [PURPOSE_LABEL[p] ?? p, now && now.pAll[i] ? now.pTr[i] / now.pAll[i] : null, base && base.pAll[i] ? base.pTr[i] / base.pAll[i] : null]);
    html += `<div class="st-card"><div class="st-title">Transit’s share by trip purpose</div>${table(ps, { bars: true, fmtV: (x) => pct(x) })}
      <p class="st-note">The bar is the latest weekday; the tick, Day 1.</p></div>`;
    html += byHour(now, base);
  } else if (v.sub === 'network') {
    const rows = BOARD_MODES.map(([m, label]) => [label, now?.board?.[m] ?? null, base?.board?.[m] ?? null]);
    html += headline('Boardings a day', now?.board ? boardOf(now) : null, { base: base && boardOf(base), week: week?.board && boardOf(week),
      note: 'Every time someone boards a train, streetcar or bus: a trip with a transfer boards twice.',
      chart: lineChart(days.filter((d) => d.board), [{ label: 'Boardings', value: boardOf }], { base: base && boardOf(base) }) });
    html += `<div class="st-card"><div class="st-title">Boardings by mode</div>${table([...rows, ['Your new lines', now?.mine ?? null, 0]])}
      <p class="st-note">Day 1 had no buses: every bus route is yours. Your new lines are the subway and LRT lines you built (extensions count with their line).</p></div>`;
    if (now?.top?.length) html += `<div class="st-card"><div class="st-title">Busiest lines</div>${table(now.top.map(([id, b]) => [v.name(id), b, base?.lines?.[id] ?? null]))}</div>`;
    // Riders gained since Day 1: developments' people, and everyone else (residents switching, in-commuters).
    if (now && base) {
      const gain = transitOf(now) - transitOf(base);
      const other = gain - now.devTr;
      html += `<div class="st-card"><div class="st-title">Where the new riders come from</div>
        <div class="st-big">${gain >= 0 ? '+' : '−'}${big(Math.abs(gain))}</div><div class="st-deltas"><span class="st-delta">transit trips a day vs Day 1</span></div>
        ${table([['People of new developments', now.devTr, 0], ['Everyone else (switching to or from transit)', other, 0]], { heads: ['', 'Gained'], fmtV: (x) => `${x >= 0 ? '+' : '−'}${big(Math.abs(x))}` })}
        <p class="st-note">Developments’ people: their residents’ trips and their workers’ trips to work, ${pct(now.devAll ? now.devTr / now.devAll : 0)} by transit (the city: ${pct(shareOf(now))}).</p>
        ${lineChart(days, [{ label: 'Developments’ transit trips', value: (d) => d.devTr }])}</div>`;
    }
    const inShare = (d) => d.inTr / ((d.inTr + d.inCar) || 1);
    html += headline('Commuters from outside by transit', now ? inShare(now) : null, { base: base && inShare(base), week: week && inShare(week), fmtV: pct, points: true,
      note: now ? `${big(now.inTr)} came in by transit (GO, UP Express, the subway’s ends) and ${big(now.inCar)} by car on the latest weekday.` : '',
      chart: lineChart(days, [{ label: 'By transit', value: inShare }], { base: base && inShare(base), fmtY: (x) => pct(x, 0), minZero: false }) });
    html += headline('People left behind', now?.left ?? null, { base: base?.left, week: week?.left,
      note: 'People who couldn’t board a full vehicle, once each wait.',
      chart: lineChart(days.filter((d) => d.left != null), [{ label: 'Left behind', value: (d) => d.left }], { base: base?.left }) });
    if (now?.worst?.length) html += `<div class="st-card"><div class="st-title">Most crowded lines</div>${table(now.worst.map(([id, l]) => [v.name(id), l, null]), { heads: ['', 'Left behind'] })}</div>`;
  } else if (v.sub === 'roads') {
    const rd = days.filter((d) => d.roads);
    const latest = [...rd].reverse().find((d) => d.kind === 'weekday') ?? null;
    const first = rd.find((d) => d.kind === 'weekday' && d !== latest) ?? null;
    const wk = latest && rd.find((d) => d.day === latest.day - 7);
    const lost = (d) => d.roads.vh - d.roads.vh0;
    const lostShare = (d) => (d.roads.vh0 ? d.roads.vh / d.roads.vh0 - 1 : 0);
    const speed = (d) => (d.roads.vh ? d.roads.vkm / d.roads.vh : null);
    const label = first ? dayLabel(first.day) : 'the first day';
    if (!latest) html += '<p class="st-when">Road figures come after the first full weekday played since this was added (Day 1 has none).</p>';
    html += headline('Time lost to traffic a day', latest ? lost(latest) : null, { base: first && lost(first), week: wk && lost(wk), baseLabel: label,
      fmtV: (x) => `${big(x)} h`,
      note: latest ? `Vehicle-hours drivers spent beyond free flow on the simulated roads: their driving took ${pct(lostShare(latest))} longer than on empty roads.` : 'Vehicle-hours drivers spend beyond free flow on the simulated roads.',
      chart: lineChart(rd, [{ label: 'Hours lost', value: lost }], { fmtY: (x) => `${big(x)} h` }) });
    html += headline('Average driving speed', latest ? speed(latest) : null, { base: first && speed(first), week: wk && speed(wk), baseLabel: label,
      fmtV: (x) => `${x.toFixed(1)} km/h`, note: 'On the simulated roads (arterials and highways), across the day.',
      chart: lineChart(rd, [{ label: 'Speed', value: speed }], { fmtY: (x) => `${Math.round(x)} km/h`, minZero: false }) });
    html += headline('Driving a day', latest ? latest.roads.vkm : null, { base: first?.roads.vkm, week: wk?.roads.vkm, baseLabel: label,
      fmtV: (x) => `${big(x)} km`, note: 'Vehicle-km driven on the simulated roads (not local streets, trucks or through traffic).',
      chart: lineChart(rd, [{ label: 'Vehicle-km', value: (d) => d.roads.vkm }], { fmtY: (x) => `${big(x)} km` }) });
    if (latest?.roads.jam.length) {
      html += `<div class="st-card"><div class="st-title">Most jammed roads</div>${table(latest.roads.jam.map(([n, h]) => [n, h, null]),
        { heads: ['', 'Hours lost'], fmtV: (x) => `${big(x)} h` })}
        <p class="st-note">${latest.roads.jam.map(([n, , r]) => `${esc(n)} at worst ${r}× its free-flow time`).join('; ')}.</p></div>`;
    }
  } else {
    html += headline('Residents', now?.residents ?? null, { base: base?.residents, week: week?.residents,
      note: now ? `${big(now.devRes ?? 0)} live in new developments (${fmt(now.homes ?? 0)} homes built), and ${big(now.devJobs ?? 0)} work in them. ${fmt(now.displaced ?? 0)} residents and ${fmt(now.displacedJobs ?? 0)} jobs were displaced by building.` : '',
      chart: lineChart(days.filter((d) => d.residents), [{ label: 'Residents', value: (d) => d.residents }], { base: base?.residents, minZero: false }) });
    const fare = (d) => (d.board && boardOf(d) ? d.fares / boardOf(d) : null);
    const op = (d) => (d.board && boardOf(d) ? d.op / boardOf(d) : null);
    html += `<div class="st-card"><div class="st-title">Money per boarding</div>${table([
      ['Fares', now && fare(now), base && fare(base)], ['Running cost', now && op(now), base && op(base)],
      ['Gap (cost less fares)', now && op(now) - fare(now), base && op(base) - fare(base)]], { fmtV: dollars })}
      <p class="st-note">Running cost: the vehicle-hours each mode runs (not stations, buses’ upkeep or your team).</p>
      ${lineChart(days.filter((d) => d.board), [{ label: 'Fares', value: fare, cls: 'st-s2' }, { label: 'Running cost', value: op }], { fmtY: dollars })}</div>`;
    const avg = (d, m) => (d.modes[m] ? d.mins[m] / d.modes[m] : null);
    html += `<div class="st-card"><div class="st-title">Average trip, door to door</div>${table([
      ['By transit', now && avg(now, T), base && avg(base, T)], ['By car', now && avg(now, CAR), base && avg(base, CAR)]], { fmtV: (x) => `${x.toFixed(1)} min` })}
      ${lineChart(days, [{ label: 'Transit', value: (d) => avg(d, T) }, { label: 'Car', value: (d) => avg(d, CAR), cls: 'st-s2' }], { fmtY: (x) => `${Math.round(x)} min` })}</div>`;
    html += headline('Car trips a day', now ? now.modes[CAR] : null, { base: base?.modes[CAR], week: week?.modes[CAR],
      note: now ? `Drivers’ trips; ${big(now.modes[LIFT])} more got a lift (Day 1: ${big(base?.modes[LIFT] ?? 0)}).` : '',
      chart: lineChart(days, [{ label: 'Car trips', value: (d) => d.modes[CAR] }], { base: base?.modes[CAR] }) });
  }
  el.innerHTML = html;
}

// Hover a chart: a crosshair and the day's values (one listener for the tab).
export function wireCharts(el) {
  el.addEventListener('mousemove', (e) => {
    const c = e.target.closest('.st-chart');
    el.querySelectorAll('.st-chart').forEach((o) => { if (o !== c) { o.querySelector('.st-tip').hidden = true; o.querySelector('.st-cross')?.setAttribute('visibility', 'hidden'); } });
    if (!c) return;
    const tips = JSON.parse(c.dataset.tips);
    const r = c.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width;
    const t = tips.reduce((b, p) => (Math.abs(p.x - fx) < Math.abs(b.x - fx) ? p : b));
    const cross = c.querySelector('.st-cross');
    cross.setAttribute('x1', t.x * 300);
    cross.setAttribute('x2', t.x * 300);
    cross.setAttribute('visibility', 'visible');
    const tip = c.querySelector('.st-tip');
    tip.innerHTML = `<b>${esc(t.t)}</b>${t.v.map(([l, val]) => `<div>${esc(l)}: ${esc(val)}</div>`).join('')}`;
    tip.hidden = false;
    tip.style.left = `${Math.min(Math.max(0, t.x * r.width - 60), r.width - 130)}px`;
  });
  el.addEventListener('mouseleave', () => {
    el.querySelectorAll('.st-tip').forEach((t) => { t.hidden = true; });
    el.querySelectorAll('.st-cross').forEach((c) => c.setAttribute('visibility', 'hidden'));
  });
}
