// The street tool (SPEC §6.7, M7 stage 1): draw a street as a plan, then build it from its panel like a rail line.
// Click the map to add a point (a point within 30 m of a junction joins it); drag a point to move it, right-click
// to remove it, click the street to add a point there. A street must join another at one end at least, and crossing a
// street needs a point where they meet (a junction). Widen (M7 stage 1 part 2): two points on one road pick the stretch
// that gets a lane more each way. Ramp: one-way from its first point; one point where a highway crosses a road, then
// Diamond or Parclo, lays out a whole interchange's ramps as plans. Grade separation: one point at a signalled
// junction, and the road to take over or under it. Bus lane, transit-only street and signal priority (M7 stage 2): two
// points on one road pick the stretch, as for a widening; a bus lane also takes which way, which lane and when.
// Bike lane and car-free street (M7 stage 3): a stretch the same way; bike parking: one point (a station, or a place).
// One-way, speed limit and traffic calming (M7 stage 4): a stretch, and which way or how slow.
// Remove (M7 stage 7): a stretch of any street, yours too, and what its land becomes.

import { BIKE_PARK, evaluateStreetPlan, GRADE, interchangeRamps, LANE_WORK, LIMITS, MAX_LANES, STREET_KINDS, SNAP_M, STRETCH_TYPES, WIDEN } from '../game/streets.js';
import { setStreetDraft, STREET_DRAFT_LINE } from '../map/streets.js';
import { inTheWay } from '../game/demolish.js';
import { drawPicks } from '../map/demolish.js';
import { money } from '../game/finance.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const HISTORY = 50;
const days = (d) => (Math.round(d) <= 1 ? '1 day' : `${Math.round(d)} days`);
const NAMES = { widen: 'Widening', grade: 'Grade separation', buslane: 'Bus lane', transit: 'Transit-only street', priority: 'Signal priority',
  bikelane: 'Bike lane', carfree: 'Car-free street', bikepark: 'Bike parking',
  oneway: 'One-way street', speed: 'Speed limit', calm: 'Traffic calming', remove: 'Street removal' };
export const streetName = (p) => p.name || `${p.type === 'buslane' && p.lane === 'middle' ? 'Streetcar lane' : NAMES[p.type] ?? 'New street'} ${p.ref}`;
const WIDEN_KIND = { label: 'Widen a road', note: 'A lane more each way along the stretch (one more on each carriageway of a divided road): more cars an hour get through, so drivers there are held up less. Lanes close near the work while it is built.' };
const GRADE_KIND = { label: 'Grade separation', note: 'The through road goes under the junction (or over it): its cars, buses and streetcars no longer stop at the signal there; the crossing road keeps its signal. Lanes close near the work while it is built.' };
const BUSLANE_KIND = { label: 'Transit lane', note: 'A lane free of traffic while it is in force. Curb lane: for buses; cars lose that lane. Parking lane: for buses; the parking goes. Middle lane: for streetcars; cars lose that lane and wait behind open doors, and all day, off-peak parking goes from the lane left.' };
const TRANSIT_KIND = { label: 'Transit-only', note: 'Cars may cross the street and drive a block of it only to reach a place there (as on King Street): through traffic goes elsewhere, and buses and streetcars run free both ways all day. Drivers & freight take it badly; the community likes it.' };
const PRIORITY_KIND = { label: 'Signal priority', note: 'The lights change for buses and streetcars as they come: green is held for them, or comes early. Traffic on the crossing roads waits longer, more where transit runs often.' };
const BIKELANE_KIND = { label: 'Bike lane', note: 'Cycling along the stretch feels safer, so more people ride it. Painted lines fit in without taking a lane. A protected lane (curbs or posts) is better still, and takes a traffic lane (a road diet: cars lose it) or the parking. Drivers & freight dislike losing a lane; the community likes bike lanes.' };
const CARFREE_KIND = { label: 'Car-free street', note: 'Closed to cars, which drive a block of it only to reach a place there (through traffic goes elsewhere). A pedestrian street is for walking: cyclists walk their bikes through. A cycling street is for riding, and walking. Buses and streetcars keep running on it, free of traffic. Drivers & freight take it badly; the community likes it.' };
const BIKEPARK_KIND = { label: 'Bike parking', note: `At a station (rail, LRT, GO or a streetcar stop): a bike station of ${BIKE_PARK.station.spaces} spaces, so people within a few kilometres can cycle there and take transit on (bike and ride). Anywhere else: racks that make cycling there a little more attractive.` };
const ONEWAY_KIND = { label: 'One-way', note: 'All the street’s lanes run one way (more cars an hour that way, none the other), or it goes back to two-way. Where buses or streetcars run the other way, a contraflow lane (streetcars: their half of the street) is laid for them, free of traffic, so they keep running. Cars must have a way back from its far end. Drivers & freight like one-way streets a little; the community would rather have them two-way.' };
const SPEED_KIND = { label: 'Speed limit', note: 'Cars, buses and streetcars in traffic go no faster than the new limit (streetcars and LRT in their own lane aren’t held to it), and cycling and walking along it feel better. It can be raised again later, up to the limit the city had. The community likes lower limits; drivers & freight don’t.' };
const CALM_KIND = { label: 'Traffic calming', note: 'Humps, narrower lanes and built-out corners on a collector or a local street: cars and buses go at 30 km/h and fewer get through (15% less), so drivers use other roads, and cycling and walking there feel better. The community likes it; drivers & freight don’t.' };
const REMOVE_KIND = { label: 'Remove', note: 'The street goes. Traffic and buses find another way.' };
const KINDS = { remove: REMOVE_KIND, widen: WIDEN_KIND, grade: GRADE_KIND, buslane: BUSLANE_KIND, transit: TRANSIT_KIND, priority: PRIORITY_KIND,
  bikelane: BIKELANE_KIND, carfree: CARFREE_KIND, bikepark: BIKEPARK_KIND,
  oneway: ONEWAY_KIND, speed: SPEED_KIND, calm: CALM_KIND };
// The kinds by what they are for: the panel shows one group's at a time.
const GROUPS = [['New street', ['local', 'collector', 'arterial', 'path', 'ramp']], ['Roads', ['widen', 'grade', 'remove']], ['Transit', ['buslane', 'transit', 'priority']],
  ['Walking & cycling', ['bikelane', 'carfree', 'bikepark']], ['Traffic rules', ['oneway', 'speed', 'calm']]];
const POINT_TYPES = new Set(['grade', 'bikepark']); // one point
const kindOf = (t) => KINDS[t] ?? STREET_KINDS[t];
const WAYS = [['both', 'Both ways'], ['with', 'Towards the 2nd point'], ['against', 'Towards the 1st point']];
const LANES = [['curb', 'Curb lane'], ['middle', 'Middle lane'], ['parking', 'Parking lane']];
const HOURS = [['all', 'All day'], ['rush', 'Rush hours']];
const BIKES = [['painted', 'Painted'], ['protected', 'Protected']];
const TAKES = [['traffic', 'A traffic lane'], ['parking', 'The parking']];
const DIRS = [['with', 'Towards the 2nd point'], ['against', 'Towards the 1st point'], ['two', 'Two-way again']];
const KMH = LIMITS.map((v) => [v, `${v} km/h`]);
const LANDS = [['green', 'Green strip'], ['clear', 'Cleared land']];
const BUSES = [['', 'Buses run through'], ['yes', 'No buses']];
const WHO = [['walk', 'Pedestrian street'], ['bike', 'Cycling street']];
const CLASS_LABEL = { motorway: 'highway', trunk: 'expressway', primary: 'major arterial', secondary: 'arterial', tertiary: 'collector' };
export const streetChip = () => '<span class="chip street-chip" aria-hidden="true"></span>';

// What a street plan costs, as rows.
export function streetRows(p, ev) {
  if (p.type === 'remove') {
    const also = [ev.ramps && `${ev.ramps} pieces of ramp and highway left leading nowhere`, ev.twoway?.length && 'one-way side streets become two-way'].filter(Boolean);
    return [
      ['Street', ev.name ? esc(ev.name) : '—'],
      ['Stretch', `${ev.lengthKm.toFixed(2)} km`],
      ['Land', p.land === 'clear' ? 'cleared: developments can build on it' : 'a green strip to walk and cycle along'],
      ...(also.length ? [['Also', also.join('; ')]] : []),
      ...(ev.buses?.length ? [['Buses to move', esc(ev.buses.join(', '))]] : []),
      ['Cost', `<b>${money(ev.cost)}</b>`],
      ...(p.opened ? [] : [['Time', `about ${days(ev.days)}`]]),
    ];
  }
  if (p.type === 'buslane') {
    return [
      ['Street', ev.name ? esc(ev.name) : '—'],
      ['Stretch', `${ev.lengthKm.toFixed(2)} km`],
      ['Lane', `${(WAYS.find((w) => w[0] === (p.way ?? 'both')) ?? WAYS[0])[1].replace('Towards', 'one way, towards')}, the ${{ parking: 'parking lane', middle: 'middle lane' }[p.lane] ?? 'curb lane'}, ${p.hours === 'rush' ? 'weekday rush hours (7–10, 3–7)' : 'all day'}`],
      ['Lane-km', ev.laneKm.toFixed(2) + (ev.skipped?.length ? ` (left out: ${esc(ev.skipped.join(', '))})` : '')],
      ['Cost', `<b>${money(ev.cost)}</b> (${money(LANE_WORK.buslane.perKm)} a km each way)`],
      ['Build time', days(ev.days)],
    ];
  }
  if (p.type === 'bikelane') {
    const work = LANE_WORK.bikelane[p.bike === 'protected' ? 'protected' : 'painted'];
    return [
      ['Street', ev.name ? esc(ev.name) : '—'],
      ['Stretch', `${ev.lengthKm.toFixed(2)} km`],
      ['Lane', `${(WAYS.find((w) => w[0] === (p.way ?? 'both')) ?? WAYS[0])[1].replace('Towards', 'one way, towards')}, ${p.bike === 'protected' ? `protected, in ${p.take === 'parking' ? 'the parking lane' : 'a traffic lane'}` : 'painted'}`],
      ['Lane-km', ev.laneKm.toFixed(2) + (ev.skipped?.length ? ` (left out: ${esc(ev.skipped.join(', '))})` : '')],
      ['Cost', `<b>${money(ev.cost)}</b> (${money(work.perKm)} a km each way)`],
      ['Build time', days(ev.days)],
    ];
  }
  if (p.type === 'bikepark') {
    return [
      ['Where', ev.station ? `${esc(ev.name)} station: bike and ride` : 'a place: racks'],
      ['Spaces', ev.more ? `${ev.spaces}, with the ${ev.more} there already: ${ev.spaces + ev.more}` : String(ev.spaces)],
      ...(p.opened ? [['Bikes parked', `<span data-park-use="${p.id}">—</span>`]] : []),
      ['Cost', `<b>${money(ev.cost)}</b>`],
      ['Build time', days(ev.days)],
    ];
  }
  if (p.type === 'transit' || p.type === 'priority' || p.type === 'carfree') {
    return [
      ['Street', ev.name ? esc(ev.name) : '—'],
      ['Stretch', `${ev.lengthKm.toFixed(2)} km`],
      ...(p.type === 'priority' ? [['Signals', String(ev.signals ?? 0)]] : []),
      ...(p.type === 'carfree' ? [['Street for', p.who === 'bike' ? 'cycling and walking' : 'walking (bikes walked)'], ...(p.closed ? [['Buses', 'go another way']] : [])] : []),
      ['Cost', `<b>${money(ev.cost)}</b> (${p.type === 'priority' ? `${money(LANE_WORK.priority.perSignal)} a signal` : `${money(LANE_WORK[p.type].perKm)} a km`})`],
      ['Build time', days(ev.days)],
    ];
  }
  if (p.type === 'oneway' || p.type === 'speed' || p.type === 'calm') {
    const W = LANE_WORK[p.type];
    return [
      ['Street', ev.name ? esc(ev.name) : '—'],
      ['Stretch', `${ev.lengthKm.toFixed(2)} km${ev.skipped?.length ? ` (left out: ${esc(ev.skipped.join(', '))})` : ''}`],
      ...(p.type === 'oneway' ? [['Traffic', { with: 'one way, towards the 2nd point', against: 'one way, towards the 1st point', two: 'two-way' }[p.dir ?? 'with']],
        ...(ev.contraKm ? [['Contraflow lane', `${ev.contraKm.toFixed(2)} km, for ${esc(ev.lines.join(', '))}`]] : [])] : []),
      ...(p.type === 'speed' ? [['Limit', ev.was?.length ? `${ev.was.length > 1 ? `${ev.was[0]}–${ev.was.at(-1)}` : ev.was[0]} → ${p.kmh ?? LIMITS[0]} km/h` : `${p.kmh ?? LIMITS[0]} km/h`]] : []),
      ['Cost', `<b>${money(ev.cost)}</b> (${money(W.perKm)} a km${ev.contraKm ? `, ${money(W.contraKm)} a km of contraflow lane` : ''})`],
      ['Build time', days(ev.days)],
    ];
  }
  if (p.type === 'grade') {
    return [
      ['Junction', ev.roads.length ? ev.roads.map(esc).join(' and ') : '—'],
      ['Through road', ev.through ? `${esc(ev.through)} (over or under ${ev.cross.map(esc).join(' and ')})` : '—'],
      ['Cost', `<b>${money(ev.cost)}</b>`],
      ['Build time', `about ${days(ev.days)}`],
    ];
  }
  if (p.type === 'widen') {
    return [
      ['Road', ev.name ? `${esc(ev.name)} (${CLASS_LABEL[ev.cls] ?? 'road'})` : '—'],
      ['Stretch', `${ev.lengthKm.toFixed(2)} km`],
      ['Lanes each way', ev.lanes ? `${ev.lanes} → ${Math.min(MAX_LANES, ev.lanes + 1)}` : '—'],
      ['Cost', `<b>${money(ev.cost)}</b> (${ev.laneKm.toFixed(2)} lane-km${ev.cls ? `, ${money(WIDEN[ev.cls].perLaneKm)} a lane-km` : ''})`],
      ['Build time', `about ${days(ev.days)}`],
    ];
  }
  const K = STREET_KINDS[p.type];
  return [
    ['Kind', K.label],
    ['Length', `${ev.lengthKm.toFixed(2)} km`],
    ['Joins', `${ev.joined} of ${ev.ll.length} points at a junction`],
    ...(ev.takes?.n ? [['Demolishes', inTheWay(ev.takes)]] : []),
    ['Cost', `<b>${money(ev.cost)}</b> (${money(K.perKm)} a km${ev.takes?.n ? `, ${money(ev.takes.cost)} for the buildings` : ''})`],
    ['Build time', `about ${days(ev.days)}`],
  ];
}

export class StreetEditor {
  // hooks: {opened() → your open streets (plans), onSave(plan), onDelete(id), onClose(), team(cost, days) → html,
  //   onInterchange([{name, points}]): ramps laid out at once}
  constructor(map, palette, hooks) {
    Object.assign(this, { map, palette, hooks });
    this.draft = null;
    this.markers = [];
    this.history = [];
  }

  get active() { return this.draft !== null; }

  open(plan, isNew) {
    this.close();
    this.isNew = isNew;
    this.draft = structuredClone(plan);
    this.history = [];
    this.map.getCanvas().style.cursor = 'crosshair';
    this.renderPanel();
    this.renderMarkers();
    this.update();
  }

  close() {
    for (const m of this.markers) m.remove();
    this.markers = [];
    this.draft = null;
    this.palette.hidden = true;
    this.palette.innerHTML = '';
    setStreetDraft(this.map, null);
    drawPicks(this.map, []);
    this.map.getCanvas().style.cursor = '';
  }

  snapshot() {
    this.history.push(JSON.stringify(this.draft.points));
    if (this.history.length > HISTORY) this.history.shift();
  }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    this.draft.points = JSON.parse(last);
    this.renderMarkers();
    this.update();
  }

  update() {
    this.ev = evaluateStreetPlan(this.draft, this.hooks.opened());
    const d = this.draft;
    setStreetDraft(this.map, this.ev, STRETCH_TYPES.has(d.type) ? d.points : POINT_TYPES.has(d.type) ? (this.ev.at ? [this.ev.at] : []) : null);
    this.refresh();
  }

  renderMarkers() {
    for (const m of this.markers) m.remove();
    const d = this.draft;
    this.markers = d.points.map(([lon, lat], i) => {
      const el = document.createElement('div');
      el.className = 'waypoint street-point';
      el.title = 'Drag to move · right-click to remove';
      const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([lon, lat]).addTo(this.map);
      mk.on('dragstart', () => this.snapshot());
      mk.on('drag', () => { const p = mk.getLngLat(); d.points[i] = [+p.lng.toFixed(6), +p.lat.toFixed(6)]; this.update(); });
      // Let go near a junction: the point moves onto it.
      mk.on('dragend', () => { if (POINT_TYPES.has(d.type)) { if (this.ev.at) mk.setLngLat(this.ev.at); } else if (!STRETCH_TYPES.has(d.type)) mk.setLngLat(this.ev.ll[i]); });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.snapshot();
        d.points.splice(i, 1);
        this.renderMarkers();
        this.update();
      });
      el.addEventListener('click', (e) => e.stopPropagation());
      return mk;
    });
  }

  click(e) {
    const d = this.draft;
    const p = [+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)];
    this.snapshot();
    // On the street: a point between the two it falls between; else one more at the end.
    const box = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
    const onLine = d.points.length >= 2 && this.map.queryRenderedFeatures(box, { layers: [STREET_DRAFT_LINE] }).length;
    if (STRETCH_TYPES.has(d.type)) d.points = d.points.length >= 2 ? [d.points[0], p] : [...d.points, p]; // (a third click moves the far end)
    else if (POINT_TYPES.has(d.type)) { d.points = [p]; delete d.through; }
    else if (onLine) {
      let best = 0;
      let bd = Infinity;
      for (let i = 1; i < d.points.length; i++) {
        const dd = distToSeg(p, d.points[i - 1], d.points[i]);
        if (dd < bd) { bd = dd; best = i; }
      }
      d.points.splice(best, 0, p);
    } else d.points.push(p);
    this.renderMarkers();
    this.update();
  }

  hover() { this.map.getCanvas().style.cursor = 'crosshair'; }

  renderPanel() {
    const d = this.draft;
    const pal = this.palette;
    pal.innerHTML = `
      <div class="pal-row">
        <input class="route-name" value="${esc(d.name)}" placeholder="${esc(streetName(d))}" aria-label="Street name">
        <button class="pal-btn" data-act="details" aria-expanded="false">Details</button>
      </div>
      <div class="pal-row">
        <div class="seg plain" role="group" aria-label="What to do">${GROUPS.map(([label], i) => `<button data-group="${i}">${label}</button>`).join('')}</div>
      </div>
      <div class="pal-row">
        <div class="seg plain kinds" role="group" aria-label="Kind of street">${GROUPS.flatMap(([, ks]) => ks).map((k) =>
          `<button data-type="${k}">${kindOf(k).label}</button>`).join('')}</div>
      </div>
      <div class="pal-row">
        <div class="pal-stats" data-stats></div>
        <div class="actions">
          <button data-act="diamond" hidden title="The ramps of a diamond interchange here">Diamond</button>
          <button data-act="parclo" hidden title="The ramps of a parclo interchange (loop on-ramps) here">Parclo</button>
          ${this.isNew ? '' : '<button data-act="delete" class="danger">Delete</button>'}
          <button data-act="undo" title="Undo (Ctrl+Z)">Undo</button>
          <button data-act="cancel">Cancel</button>
          <button data-act="save" class="primary">Save plan</button>
        </div>
      </div>
      <div class="pal-row" data-through hidden></div>
      <div class="pal-row" data-lane hidden></div>
      <div class="pal-hint"><span class="error" data-error hidden></span><span data-hint>Click the map to lay the street.
        A point within ${SNAP_M} m of a junction joins it (filled). Drag a point to move it, right-click to remove it,
        click the street to add one there.</span></div>
      <div class="popover" data-details hidden><dl class="plan-rows" data-rows></dl>
        <div class="pal-note" data-note></div></div>`;
    pal.hidden = false;
    const q = (sel) => pal.querySelector(sel);
    q('.route-name').oninput = (e) => { d.name = e.target.value.trim(); };
    q('.route-name').onkeydown = (e) => e.stopPropagation();
    pal.querySelectorAll('[data-type]').forEach((b) => {
      b.onclick = () => {
        const was = d.type;
        d.type = b.dataset.type;
        const group = (t) => (STRETCH_TYPES.has(t) ? 'stretch' : POINT_TYPES.has(t) ? 'point' : 'street');
        if (group(was) !== group(d.type)) { this.snapshot(); d.points = STRETCH_TYPES.has(d.type) ? d.points.slice(0, 2) : POINT_TYPES.has(d.type) ? d.points.slice(0, 1) : []; this.renderMarkers(); }
        showKinds();
        this.update();
      };
    });
    const showKinds = () => {
      const g = GROUPS.findIndex(([, ks]) => ks.includes(d.type));
      pal.querySelectorAll('[data-group]').forEach((x) => x.classList.toggle('on', Number(x.dataset.group) === g));
      pal.querySelectorAll('[data-type]').forEach((x) => { x.hidden = !GROUPS[g][1].includes(x.dataset.type); x.classList.toggle('on', x.dataset.type === d.type); });
    };
    pal.querySelectorAll('[data-group]').forEach((b) => { b.onclick = () => { if (!b.classList.contains('on')) q(`[data-type="${GROUPS[b.dataset.group][1][0]}"]`).click(); }; });
    showKinds();
    const details = (open) => {
      q('[data-details]').hidden = !open;
      q('[data-act="details"]').setAttribute('aria-expanded', String(open));
    };
    pal.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = () => ({ save: () => this.save(), cancel: () => this.cancel(), undo: () => this.undo(),
        delete: () => this.remove(), details: () => details(q('[data-details]').hidden),
        diamond: () => this.interchange('diamond'), parclo: () => this.interchange('parclo') })[b.dataset.act]();
    });
  }

  refresh() {
    const d = this.draft;
    if (!d) return;
    const ev = this.ev;
    const q = (sel) => this.palette.querySelector(sel);
    q('.route-name').placeholder = streetName(d);
    const widen = STRETCH_TYPES.has(d.type);
    const oneClick = d.type === 'ramp' && this.isNew && d.points.length === 1;
    q('[data-act="diamond"]').hidden = !oneClick;
    q('[data-act="parclo"]').hidden = !oneClick;
    // A grade separation: which road goes through.
    const thr = q('[data-through]');
    thr.hidden = !(d.type === 'grade' && ev.roads?.length >= 2);
    if (!thr.hidden) {
      thr.innerHTML = `<span class="soft">Through road:</span> <div class="seg plain" role="group" aria-label="Through road">${ev.roads.map((r) =>
        `<button data-road="${esc(r)}"${r === ev.through ? ' class="on"' : ''}>${esc(r)}</button>`).join('')}</div>`;
      thr.querySelectorAll('[data-road]').forEach((b) => { b.onclick = () => { d.through = b.dataset.road; this.update(); }; });
    }
    // A bus lane: which way, which lane, when. A bike lane: which way, painted or protected, which lane it takes. A
    // car-free street: for whom.
    const ln = q('[data-lane]');
    const opts = d.type === 'buslane' ? [['way', WAYS, 'Which way'], ['lane', LANES, 'Which lane'], ['hours', HOURS, 'When']]
      : d.type === 'bikelane' ? [['way', WAYS, 'Which way'], ['bike', BIKES, 'Kind of lane'], ...(d.bike === 'protected' ? [['take', TAKES, 'Lane it takes']] : [])]
        : d.type === 'remove' ? [['land', LANDS, 'What the land becomes']]
        : d.type === 'carfree' ? [['who', WHO, 'Street for'], ['closed', BUSES, 'Buses']] : d.type === 'oneway' ? [['dir', DIRS, 'Which way traffic runs']]
          : d.type === 'speed' ? [['kmh', KMH, 'Speed limit']] : [];
    ln.hidden = !opts.length;
    if (!ln.hidden) {
      const seg = (key, choices, label) => `<div class="seg plain" role="group" aria-label="${label}">${choices.map(([v, t]) =>
        `<button data-${key}="${v}"${(d[key] ?? choices[0][0]) === v ? ' class="on"' : ''}>${t}</button>`).join('')}</div>`;
      ln.innerHTML = opts.map(([key, choices, label]) => seg(key, choices, label)).join(' ');
      for (const [key] of opts) {
        ln.querySelectorAll(`[data-${key}]`).forEach((b) => { b.onclick = () => { d[key] = key === 'kmh' ? Number(b.dataset[key]) : b.dataset[key]; this.update(); }; });
      }
    }
    q('[data-hint]').textContent = d.type === 'bikepark' ? `Click a station (within ${BIKE_PARK.stationM} m) for a bike station riders can leave their bikes at, or anywhere else for racks.`
      : d.type === 'grade' ? 'Click a junction with traffic signals, then choose the road that goes under it (or over): its traffic no longer stops there.'
      : d.type === 'ramp' ? `Lay the ramp from where its traffic comes from to where it goes: it may join a highway partway along (within ${SNAP_M} m), running the way the highway's traffic does. Or click once where a highway crosses a road and choose Diamond or Parclo for a whole interchange.`
      : d.type === 'remove' ? 'Click two points on one street: the stretch between them goes.'
      : widen ? `Click two points on one road (within ${SNAP_M} m of it): ${{ widen: 'the stretch between them gets a lane more each way', buslane: `the stretch between them gets a ${d.lane === 'middle' ? 'streetcar' : 'bus'} lane`, transit: 'the stretch between them becomes transit-only', priority: 'the signals between them give buses and streetcars priority', bikelane: 'the stretch between them gets a bike lane', carfree: 'the stretch between them is closed to cars', oneway: 'the stretch between them runs one way (or two-way again)', speed: 'the stretch between them gets the speed limit you choose', calm: 'the stretch between them gets humps and narrower lanes' }[d.type]}. A third click moves the far end; drag a point to move it.`
      : `Click the map to lay the street. A point within ${SNAP_M} m of a junction joins it (filled). Drag a point to move it, right-click to remove it, click the street to add one there.`;
    drawPicks(this.map, ev.takes?.shapes ?? []);
    q('[data-stats]').innerHTML = d.type === 'bikepark' ? (ev.at ? `<b>${ev.station ? `${esc(ev.name)} station` : 'Racks'}</b> · ${ev.spaces}${ev.more ? ' more' : ''} spaces · <b>${money(ev.cost)}</b> · <b>${days(ev.days)}</b> to build${this.hooks.team?.(ev.cost, ev.days) ?? ''}` : 'Click a station, or a place.')
      : d.type === 'grade' ? (ev.through ? `<b>${esc(ev.through)}</b> through · <b>${money(ev.cost)}</b> · about <b>${days(ev.days)}</b> to build${this.hooks.team?.(ev.cost, ev.days) ?? ''}` : 'Click a signalled junction.')
      : ev.ll.length >= 2 && (!widen || ev.edges.length || ev.own?.length)
      ? `${widen ? `<b>${esc(ev.name)}</b> · ` : ''}<b>${ev.lengthKm.toFixed(2)} km</b> · <b>${money(ev.cost)}</b> · about <b>${days(ev.days)}</b>${d.type === 'remove' ? '' : ' to build'}${this.hooks.team?.(ev.cost, ev.days, ev.takes?.cost) ?? ''}${ev.takes?.n ? `<br>Demolishes ${inTheWay(ev.takes)}` : ''}${d.type === 'remove' && ev.buses.length ? `<br><span class="soft">Buses to move: ${esc(ev.buses.join(', '))}</span>` : ''}`
      : widen ? (d.points.length ? 'Click the same road where the stretch ends.' : 'Click a road where the stretch starts.') : 'Click the map to start the street.';
    q('[data-rows]').innerHTML = ev.ll.length >= 2 || (d.type === 'bikepark' && ev.at) ? streetRows(d, ev).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('') : '';
    q('[data-note]').textContent = kindOf(d.type).note;
    const err = q('[data-error]');
    const problems = ev.ll.length >= 2 || POINT_TYPES.has(d.type) ? ev.problems : [];
    err.hidden = !problems.length;
    err.textContent = problems.join(' · ');
    q('[data-act="save"]').disabled = d.type === 'grade' ? !ev.through : d.type === 'bikepark' ? !ev.at || ev.problems.length > 0
      : ev.ll.length < 2 || (widen && !ev.edges.length && !ev.own?.length) || (d.type === 'oneway' && !ev.ways.length) || ((d.type === 'buslane' || d.type === 'bikelane') && !ev.ways.length);
    q('[data-act="undo"]').disabled = !this.history.length;
  }

  // A whole interchange where the one point is: its ramps saved as plans (the error shown instead, if none).
  interchange(style) {
    const out = interchangeRamps(this.draft.points[0], style);
    if (out.error) {
      const err = this.palette.querySelector('[data-error]');
      err.hidden = false;
      err.textContent = out.error;
      return;
    }
    this.close();
    this.hooks.onInterchange(out);
  }

  save() {
    const d = this.draft;
    if (d.type === 'grade') { d.points = [this.ev.at.map((x) => +x.toFixed(6))]; d.through = this.ev.through; } // (on the junction)
    else if (d.type === 'bikepark') d.points = [this.ev.at.map((x) => +x.toFixed(6))]; // (on the station)
    else if (!STRETCH_TYPES.has(d.type)) d.points = this.ev.ll.map((p) => [+p[0].toFixed(6), +p[1].toFixed(6)]); // snapped onto their junctions
    this.close();
    this.hooks.onSave(d);
  }

  cancel() {
    this.close();
    this.hooks.onClose();
  }

  remove() {
    const d = this.draft;
    if (!confirm(`Delete the plan for ${streetName(d)}?`)) return;
    this.close();
    this.hooks.onDelete(d.id);
  }
}

function distToSeg(p, a, b) {
  const k = 1.4;
  const [px, py, ax, ay, bx, by] = [p[0], p[1] * k, a[0], a[1] * k, b[0], b[1] * k];
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1e-12)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// The panel for a saved street plan (or a street being built, or open: main adds the Construction section).
export function showStreet(panel, p, ev, { onEdit, onClose, onRename }) {
  const open = !!p.opened;
  panel.innerHTML = `
    <button class="close back">Back</button>
    <h2>${streetChip()} <input class="name-edit" value="${esc(streetName(p))}" aria-label="Street name"></h2>
    <div class="kind">${NAMES[p.type] ?? kindOf(p.type).label} · ${open ? (p.type === 'remove' ? 'done' : 'open') : 'plan, not built'}</div>
    <dl>${streetRows(p, ev).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    <div class="note">${esc(kindOf(p.type).note)}${open && !NAMES[p.type] && p.type !== 'path' ? ' Draw a bus route along it in Build → Bus route.' : ''}</div>
    ${!open && ev.problems.length ? `<div class="note warn">To fix before building: ${esc(ev.problems.join('; '))}.</div>` : ''}
    <div class="actions">${open ? '' : '<button data-act="edit" class="primary">Edit plan</button>'}</div>`;
  panel.hidden = false;
  panel.querySelector('.close').onclick = onClose;
  panel.querySelector('[data-act="edit"]')?.addEventListener('click', onEdit);
  const name = panel.querySelector('.name-edit');
  name.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') name.blur(); };
  name.onchange = () => { const v = name.value.trim(); if (v) onRename(v); };
}
