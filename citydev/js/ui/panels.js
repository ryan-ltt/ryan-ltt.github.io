// The Lines dock and the info panel (SPEC §9.1).

const MODE_LABEL = {
  subway: 'Subway',
  lrt: 'LRT',
  streetcar: 'Streetcar',
  regional: 'Regional rail',
};

const GROUPS = [
  ['Subway & LRT', (l) => l.mode === 'subway' || l.mode === 'lrt'],
  ['Streetcars', (l) => l.mode === 'streetcar'],
  ['GO & UP Express', (l) => l.mode === 'regional'],
];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function isLight(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 170;
}

export function chip(line) {
  const label = line.mode === 'regional' ? line.ref : line.ref.replace(/^(\d)$/, '$1');
  return `<span class="chip${isLight(line.colour) ? ' light' : ''}" style="background:${line.colour}">${esc(label)}</span>`;
}

export function renderLineList(el, rail, onPick) {
  el.innerHTML = GROUPS.map(([title, test]) => {
    const rows = rail.lines.filter(test).map((l) =>
      `<button class="line-row" data-line="${l.id}">${chip(l)}<span>${esc(l.name.replace(/^GO /, ''))}</span></button>`);
    return `<div class="group-title">${title}</div>${rows.join('')}`;
  }).join('');
  el.addEventListener('click', (e) => {
    const row = e.target.closest('.line-row');
    if (row) onPick(row.dataset.line);
  });
}

export function markSelected(el, lineId) {
  el.querySelectorAll('.line-row').forEach((r) => r.classList.toggle('selected', r.dataset.line === lineId));
}

function hourChart(values, colour) {
  const max = Math.max(...values, 1);
  const w = 100 / values.length;
  const bars = values.map((v, h) => {
    const height = (v / max) * 48;
    return `<rect x="${h * w + 0.4}" y="${50 - height}" width="${w - 0.8}" height="${height}" rx="0.8" fill="${colour}"><title>${h}:00 · ${v} trips</title></rect>`;
  }).join('');
  return `<svg viewBox="0 0 100 56" preserveAspectRatio="none">${bars}
    <line x1="0" y1="50.5" x2="100" y2="50.5" stroke="#e2d8c8" stroke-width="0.6"/></svg>`;
}

const fmt = (n) => n.toLocaleString('en-CA');

export function showLine(panel, line, stationCount, onClose) {
  const trips = line.weekdayTripsPerHour;
  const amPeak = Math.max(...trips.slice(6, 10));
  const headway = amPeak ? 60 / amPeak : null;
  const peakCap = Math.max(...line.weekdayCapacityPerHour.slice(6, 10));
  panel.innerHTML = `
    <button class="close" aria-label="Close">×</button>
    <h2>${chip(line)} ${esc(line.name)}</h2>
    <div class="kind">${MODE_LABEL[line.mode]} · inherited</div>
    <dl>
      <dt>Vehicle</dt><dd>${esc(line.vehicle.label)}</dd>
      <dt>Capacity</dt><dd>${line.vehicle.capacity ? fmt(line.vehicle.capacity) + ' riders' : '—'}</dd>
      <dt>AM peak</dt><dd>${amPeak ? `${amPeak} trips/h · every ${headway < 10 ? headway.toFixed(1) : Math.round(headway)} min` : 'no service'}</dd>
      <dt>Peak capacity</dt><dd>${fmt(peakCap)} riders/h</dd>
      ${stationCount ? `<dt>Stations in service</dt><dd>${stationCount}</dd>` : ''}
    </dl>
    <div class="chart-label">Weekday trips per hour, one direction</div>
    ${hourChart(trips, line.colour)}
    ${line.mode === 'streetcar' ? '<div class="note">Streetcar stops are added in a later milestone.</div>' : ''}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
}

export function showStation(panel, station, linesById, onPickLine, onClose) {
  const served = station.lines.map((id) => linesById[id]);
  panel.innerHTML = `
    <button class="close" aria-label="Close">×</button>
    <h2>${esc(station.name)}</h2>
    <div class="kind">${served.length > 1 ? 'Interchange' : 'Station'}${station.inCity ? '' : ' · outside the city'}</div>
    <div class="lines">${served.map((l) => `<button data-line="${l.id}" title="${esc(l.name)}">${chip(l)}</button>`).join('')}</div>
    ${station.inCity ? '' : '<div class="note">Outside the City of Toronto: part of the network, but not buildable.</div>'}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelectorAll('.lines button').forEach((b) => { b.onclick = () => onPickLine(b.dataset.line); });
}

export function hidePanel(panel) {
  panel.hidden = true;
  panel.innerHTML = '';
}

const JOB_LABELS = {
  office: ['Office', '#3c8f86'],
  institutional: ['Institutional', '#7f6bb3'],
  service: ['Service', '#e0a03c'],
  retail: ['Retail', '#d9723a'],
  manufacturing: ['Manufacturing & warehousing', '#8a7a66'],
  community: ['Community & entertainment', '#c0587a'],
};
const HEX_KM2 = (3 * Math.sqrt(3)) / 8 * 0.25; // a hexagon 0.5 km across

export function showZone(panel, zones, i, placeName, onClose) {
  const jobs = Object.keys(JOB_LABELS).map((cat) => [cat, zones.jobs[cat][i]]).filter(([, n]) => n > 0);
  const total = zones.jobsTotal[i];
  const density = (n) => fmt(Math.round(n / HEX_KM2 / 100) * 100);
  const bar = total
    ? `<div class="stack">${jobs.map(([cat, n]) => `<span style="flex:${n};background:${JOB_LABELS[cat][1]}" title="${JOB_LABELS[cat][0]}: ${fmt(n)}"></span>`).join('')}</div>
       <dl class="jobs">${jobs.sort((a, b) => b[1] - a[1]).map(([cat, n]) =>
         `<dt><i style="background:${JOB_LABELS[cat][1]}"></i>${JOB_LABELS[cat][0]}</dt><dd>${fmt(n)}</dd>`).join('')}</dl>`
    : '';
  panel.innerHTML = `
    <button class="close" aria-label="Close">×</button>
    <h2>${esc(placeName)}</h2>
    <div class="kind">Zone ${i} · 500 m across · ${fmt(zones.buildings[i])} occupied buildings</div>
    <dl>
      <dt>Residents</dt><dd>${fmt(zones.residents[i])}</dd>
      <dt>Homes</dt><dd>${fmt(zones.dwellings[i])}</dd>
      <dt>Jobs</dt><dd>${fmt(total)}</dd>
      <dt>People per km²</dt><dd>${density(zones.residents[i])}</dd>
      <dt>Jobs per km²</dt><dd>${density(total)}</dd>
    </dl>
    ${bar}`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
}
