// Dark mode (Settings → Display → Theme). The page's colours are CSS variables (citydev.css, :root[data-theme]);
// the map's are swapped here: each light colour the map draws that should darken has its dark one below, and the
// whole style (and any layer, paint or sky set later) is passed through the table. Lines keep their own colours,
// and stations, vehicles and developments look the same in both.

const DARK = {
  // the basemap (basemap.js PALETTE and its labels)
  '#fbf7f0': '#1c1a17', // paper, and the halo of every label
  '#f7f2e8': '#211e1a', // residential
  '#dfe8d0': '#1f2a1d', // park
  '#e4ebd8': '#1d271b', // wood
  '#c4e0de': '#172b30', // water
  '#6f9c99': '#5e918d', // water names
  '#ebe2d4': '#2f2b25', // main roads
  '#f1eadf': '#28241f', // other roads
  '#dccfb2': '#5b523f', // walking paths (paths.js)
  '#f0e9dc': '#2a2621', // buildings, flat
  '#e5dccc': '#36312a', // their edges
  '#f3ede2': '#24211d', // airport
  '#e9e1d3': '#302c26', // runways
  '#8b8174': '#8f8578', // place names
  '#5f564b': '#bdb3a5', // city names
  '#d6cbb8': '#4a433a', // borders
  '#a99f91': '#71695e', // neighbourhood names
  '#a69c8e': '#6e665a', // street names
  // our own layers
  '#ece5d8': '#0e0d0b', // outside the city (layers.js)
  '#b8ab96': '#6e6559', // the city's edge
  '#f2ebdf': '#3a352f', '#ebe2d3': '#423c35', '#e0d5c3': '#4b443c', '#d6cab6': '#564e44', // buildings in 3D, by height
  '#3c352d': '#e3dacd', // station and plan names
  '#b5302a': '#f08a7e', // a closed station's name
  '#6b5530': '#d8c29a', // district and crane names
  '#8a5a00': '#e8bb55', // a district done well
  '#fffaf0': '#1c1a18', // their halo (each dark colour its own, so light comes back right)
  '#3b2f22': '#e8dccb', // a picked zone's outline, a contract's route
  // streets lane by lane, up close (lanes.js)
  '#ece3d4': '#34302a', '#c8bfae': '#3f3a33', '#b8af9d': '#4a443c', '#df9286': '#7c3f37', '#8cc091': '#3e6a44',
  '#fbf9f4': '#8e8578', '#dcc49c': '#66583f', '#e2b43c': '#b38c2c', '#bfb6a5': '#433d36',
  '#e0c48e': '#6d5a34', '#3b2f23': '#efe4d2', '#fffaf1': '#1d1a17',
  '#bdb4a3': '#4c463e', '#aaa294': '#38332d', '#8a8377': '#9a9184', '#e6ddcc': '#57514a', '#e8c14a': '#b8902e',
  '#ddd3c1': '#5c554b', '#a39a8b': '#a3998b', '#6b6051': '#080706', // (an elevated line's deck and shadow)
  // bike share stations, by how busy (bikeshare.js): brighter, not darker, and their rims
  '#b7cbb9': '#31493a', '#7fb08a': '#4a7f5c', '#3f8f5b': '#62b57f', '#1d6b3f': '#a2ecb9', '#fffaf3': '#161412',
  // the sky in 3D (main.js)
  '#cfe0ea': '#161d27',
  '#f4efe6': '#26221e',
};
/** A light colour as the theme now draws it on the map (legends). */
export const themed = (c) => (isDark() ? DARK[c] ?? c : c);
const LIGHT = Object.fromEntries(Object.entries(DARK).map(([l, d]) => [d, l]));

let dark = false;

/** Whether the theme is dark now (index.html sets it before anything draws). */
export const isDark = () => document.documentElement.dataset.theme === 'dark';

// A paint value, sky or whole paint object with its colours looked up in `table`.
const swap = (v, table) => JSON.parse(JSON.stringify(v).replace(/#[0-9a-f]{6}\b/gi, (c) => table[c.toLowerCase()] ?? c));

/** The basemap style for a new map, in the theme now. */
export function themeStyle(style) {
  dark = isDark();
  if (dark) for (const l of style.layers) if (l.paint) l.paint = swap(l.paint, DARK);
  return style;
}

/** From now on, layers, paint and the sky set on `map` are drawn in the theme now. */
export function themeMap(map) {
  const add = map.addLayer.bind(map);
  const paint = map.setPaintProperty.bind(map);
  const sky = map.setSky.bind(map);
  map.addLayer = (layer, before) => add(dark && layer.paint ? { ...layer, paint: swap(layer.paint, DARK) } : layer, before);
  map.setPaintProperty = (id, prop, v, o) => paint(id, prop, dark && v != null ? swap(v, DARK) : v, o);
  map.setSky = (s) => sky(dark && s ? swap(s, DARK) : s);
  map.retheme = () => {
    if (isDark() === dark) return;
    dark = isDark();
    const table = dark ? DARK : LIGHT;
    for (const l of map.getStyle().layers) {
      for (const [prop, v] of Object.entries(l.paint ?? {})) {
        const s = swap(v, table);
        if (JSON.stringify(s) !== JSON.stringify(v)) paint(l.id, prop, s);
      }
    }
    const s = map.getSky();
    if (s && Object.keys(s).length) sky(swap(s, table));
  };
}

/** Light, dark or as the computer is ('system'): the page at once, the map with it. */
export function setTheme(choice, map) {
  const want = choice === 'dark' || (choice === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  if (want) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  map?.retheme?.();
}
