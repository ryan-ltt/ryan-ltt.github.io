// Traffic overlay (SPEC §5.7): the simulated roads are coloured by how much slower
// than free flow the worker expects them to be this period (the cars drawn on them: cars.js). streets.json is fetched the first time the
// overlay is shown. The colour is a feature state, set only on streets whose band changed.

const BANDS = [ // slowdown (times free-flow travel time) from which each colour applies
  [1, '#5fae6e'],
  [1.3, '#e9c24f'],
  [1.7, '#ee8a3c'],
  [2.3, '#d7263d'],
  [3.5, '#7d1426'],
];
export const TRAFFIC_BANDS = BANDS;
const WIDTH = { motorway: [1.6, 6], trunk: [1.4, 5], primary: [1, 4], secondary: [0.7, 3.2] }; // at zoom 10, 15
const WIDTH_OTHER = [0.4, 2.4];

const bandOf = (r) => {
  let b = 0;
  while (b + 1 < BANDS.length && r >= BANDS[b + 1][0]) b++;
  return b;
};

export class Traffic {
  // playerFrom: the first street edge past the city's own (M7); playerGeom: their lines from there, in order.
  constructor(map, edges, beforeId, playerFrom = Infinity, playerGeom = []) {
    this.map = map;
    this.edges = edges; // street edge ids the worker reports on, in order
    this.playerFrom = playerFrom;
    this.playerGeom = playerGeom;
    this.beforeId = beforeId;
    this.ratios = null;
    this.bands = null;
    this.loading = null;
    this.visible = false;
  }

  async show(on) {
    this.visible = on;
    if (on && !this.loading) this.loading = this.load();
    await this.loading;
    this.map.setLayoutProperty('traffic', 'visibility', this.visible ? 'visible' : 'none');
  }

  async load() {
    this.streets ??= await (await fetch('data/toronto/streets.json')).json();
    this.map.addSource('traffic', { type: 'geojson', data: this.features() });
    const widthAt = (i) => ['match', ['get', 'cls'], ...Object.entries(WIDTH).flatMap(([c, w]) => [c, w[i]]), WIDTH_OTHER[i]];
    this.map.addLayer({
      id: 'traffic',
      type: 'line',
      source: 'traffic',
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' },
      paint: {
        'line-color': ['step', ['coalesce', ['feature-state', 'r'], 1], BANDS[0][1], ...BANDS.slice(1).flat()],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, widthAt(0), 15, widthAt(1)],
        'line-opacity': 0.9,
      },
    }, this.beforeId);
    this.bands = new Int8Array(this.edges.length).fill(0);
    if (this.ratios) this.apply();
  }

  // The streets the worker reports on changed (a street of yours opened): drawn again.
  reset(edges, playerFrom, playerGeom = []) {
    this.edges = edges;
    this.playerFrom = playerFrom;
    this.playerGeom = playerGeom;
    if (!this.bands) return;
    this.map.getSource('traffic').setData(this.features());
    this.bands = new Int8Array(edges.length).fill(0);
    if (this.ratios?.length === edges.length) this.apply();
  }

  features() {
    const s = this.streets;
    const E = s.edges;
    const own = this.playerGeom;
    const features = [];
    for (let i = 0; i < this.edges.length; i++) {
      const k = this.edges[i];
      if (k >= this.playerFrom) { // a street of yours, or a piece of a city street one joins partway along
        const g = own[k - this.playerFrom];
        if (g) features.push({ type: 'Feature', id: i, properties: { cls: 'other' }, geometry: { type: 'LineString', coordinates: g } });
        continue;
      }
      const a = E.a[k];
      let x = s.nodes[2 * a];
      let y = s.nodes[2 * a + 1];
      const line = [[x / 1e5, y / 1e5]];
      const g = s.geom[k];
      for (let j = 0; j < g.length; j += 2) {
        x += g[j];
        y += g[j + 1];
        line.push([x / 1e5, y / 1e5]);
      }
      const b = E.b[k];
      line.push([s.nodes[2 * b] / 1e5, s.nodes[2 * b + 1] / 1e5]);
      features.push({ type: 'Feature', id: i, properties: { cls: s.classes[E.cls[k]] }, geometry: { type: 'LineString', coordinates: line } });
    }
    return { type: 'FeatureCollection', features };
  }

  // ratios: Uint8 per edge, 0..255 = 1×..6× free-flow time.
  update(ratios) {
    this.ratios = ratios;
    if (this.bands) this.apply();
  }

  apply() {
    const r = this.ratios;
    if (r.length !== this.bands.length) return; // (ratios for the streets before yours opened: the next ones fit)
    for (let i = 0; i < r.length; i++) {
      const v = 1 + (5 * r[i]) / 255;
      const b = bandOf(v);
      if (b === this.bands[i]) continue;
      this.bands[i] = b;
      this.map.setFeatureState({ source: 'traffic', id: i }, { r: v });
    }
  }
}
