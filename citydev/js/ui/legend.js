// The legend (bottom left, one card): the overlays that are on (main.js fills those parts), then the map key:
// what the moving dots and vehicles mean. Built from the colours the map draws with, so the two stay in step.
// Collapsing the key is remembered between visits.

import { LATE_STROKE, LOAD_STOPS, MODE_STYLE } from '../map/movers.js';

const KEY = 'citydev.legend.open';
const VEHICLE = '#6f665b'; // vehicles are drawn in their line's colour; the key shows them in a neutral one

export function setUpLegend(el, k) { // el: the map key's part of the legend
  const dot = (colour, cls = '') => `<i class="sw ${cls}" style="background:${colour}"></i>`;
  const row = (sw, label) => `<div class="legend-row"><span class="legend-swatch">${sw}</span><span>${label}</span></div>`;
  const load = LOAD_STOPS.map(([f, c]) => `${c} ${Math.round(f * 100)}%`).join(', ');
  el.innerHTML = `
    <button class="legend-toggle" aria-expanded="true">Map key <span class="chev" aria-hidden="true"></span></button>
    <div class="legend-body">
      <div class="legend-sub">People <span>· each dot is ${k}</span></div>
      ${row(dot(MODE_STYLE.walk[1], 'person'), 'Walking')}
      ${row(dot(MODE_STYLE.bike[1], 'person'), 'Cycling')}
      ${row(dot(MODE_STYLE.transit[1], 'person'), 'Waiting for transit')}
      <div class="legend-note">Riders are inside their vehicle.</div>
      <div class="legend-sub">Vehicles <span>· in their line's colour</span></div>
      ${row(dot(VEHICLE, 'train'), 'Train')}
      ${row(dot(VEHICLE, 'car'), 'Streetcar')}
      ${row(dot(VEHICLE, 'bus'), 'Bus')}
      <div class="legend-load" style="background:linear-gradient(to right, ${load})"></div>
      <div class="legend-ends"><span>Outline: empty</span><span>full</span></div>
      ${row('<i class="ov-cars"></i>', 'Cars: as busy as the road is')}
      ${row(`<i class="sw bus late" style="background:${VEHICLE};border-color:${LATE_STROKE}"></i>`, 'Bus or streetcar 5+ min late')}
      <div class="legend-sub">Traffic signals <span>· zoom in</span></div>
      ${row(`${dot('#2ea84f', 'sig')}${dot('#d6293a', 'sig')}`, 'A light for each road')}
      <div class="legend-sub">Your rail plans</div>
      ${row('<i class="grade-sw tunnel" style="width:20px"></i>', 'Planned line, not built')}
      <div id="key-express" hidden>${row('<i class="sw skip"></i>', 'Expresses pass this station')}</div>
    </div>`;
  const btn = el.querySelector('.legend-toggle');
  const set = (open) => {
    el.classList.toggle('collapsed', !open);
    btn.setAttribute('aria-expanded', String(open));
    try { localStorage.setItem(KEY, open ? '1' : '0'); } catch { /* storage off: not remembered */ }
  };
  btn.onclick = () => set(el.classList.contains('collapsed'));
  set(localStorage.getItem(KEY) !== '0');
  el.closest('#legend').hidden = false;
}
