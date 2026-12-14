// The Detailed look for developments (development look stage 3; Settings → Display → Buildings). In 3D, our own
// WebGL layer draws each development's parts in the map's 3D pass, sharing its depth with the city's buildings:
// floor lines and windows by material (punched windows in brick, ribbon windows in precast, curtain wall in glass,
// panel joints in metal, shop fronts), louvres on plant rooms, gabled roofs on townhouses, bare slabs and columns
// while rising, and a lattice tower crane. The plain extrusion (developments.js `dev-3d`) stays in the style at no
// opacity, so clicks still find a development and the editor's parts.
//
// Vertices are in metres from an anchor in the city (Web Mercator, double precision before the subtraction), so
// float32 keeps them exact; the map's matrix is moved to the anchor and scaled in double precision each frame.

import { program } from './movers.js';

const ANCHOR = [-79.38, 43.7];
const mercX = (lon) => (lon + 180) / 360;
const mercY = (lat) => (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;
const AX = mercX(ANCHOR[0]);
const AY = mercY(ANCHOR[1]);
const COS = Math.cos((ANCHOR[1] * Math.PI) / 180);
const K = 40075016.686 * COS; // metres a Mercator unit at the anchor (only a scale: it cancels in the matrix)
const SZ = 1 / K; // Mercator units a metre of height

// Material ids, as the fragment shader reads them.
const MAT = { brick: 0, precast: 1, glass: 2, metal: 3, retail: 4, roof: 5, park: 6, crane: 7, rising: 8, shingle: 9, plain: 10 };
const SHINGLE = ['#a89e95', '#9d958f', '#b0a397'];
const CRANE_WEIGHT = '#bdb8ae';
const HOOK = '#5a5550';

const VERT = `#version 300 es
uniform mat4 u_matrix;
in vec3 a_pos;
in vec3 a_n;
in vec3 a_c;
in float a_mat;
in vec4 a_w; // along the wall (m), up the wall (m; across a flat face), the part's base (m), storey height (m; 0: none)
out vec3 v_n;
out vec3 v_c;
flat out int v_mat;
out vec4 v_w;
out float v_z;
void main() {
  v_n = a_n;
  v_c = a_c;
  v_mat = int(a_mat + 0.5);
  v_w = a_w;
  v_z = a_pos.z;
  gl_Position = u_matrix * vec4(a_pos, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec3 v_n;
in vec3 v_c;
flat in int v_mat;
in vec4 v_w;
in float v_z;
out vec4 o;
// 1 where x's fraction lies in [a, b] (x counts periods), smoothed over a pixel.
float stripe(float x, float a, float b) {
  float f = fract(x);
  float aa = fwidth(x);
  return smoothstep(a - aa, a + aa, f) - smoothstep(b - aa, b + aa, f);
}
// 1 within w of a whole period (a line every period).
float edge(float x, float w) {
  float f = fract(x);
  float aa = fwidth(x);
  return 1.0 - smoothstep(w - aa, w + aa, min(f, 1.0 - f));
}
void main() {
  vec3 c = v_c;
  float u = v_w.x;
  float v = v_w.y;
  float hf = v_w.w;
  float px = max(fwidth(u), fwidth(v)); // metres a pixel
  bool wall = abs(v_n.z) < 0.5;
  if (v_mat == 7) { // lattice: chords, struts and diagonals every 2 m; solid once too small to see through
    float a = u / 2.0;
    float b = v / 2.0;
    float bar = max(max(edge(a, 0.07), edge(b, 0.07)), edge(a + b, 0.05));
    if (max(bar, smoothstep(0.15, 0.35, px)) < 0.5) discard;
  } else if (v_mat == 9) { // shingle courses
    c *= 1.0 - 0.08 * edge(v / 0.4, 0.12) * (1.0 - smoothstep(0.1, 0.3, px));
  } else if (wall && hf > 0.0) {
    float k = 1.0 - smoothstep(0.25, 0.6, px); // windows fade out when too small to draw
    float kl = 1.0 - smoothstep(0.5, 1.2, px); // floor lines last a little longer
    float fl = (v - v_w.z) / hf; // storeys up the part
    float fy = fract(fl);
    float win = 0.0;
    float lines = 0.0;
    vec3 glass = mix(vec3(0.44, 0.52, 0.58), vec3(0.62, 0.71, 0.77), fy);
    if (v_mat == 0) { // brick: punched windows
      win = stripe(u / 3.0, 0.3, 0.7) * stripe(fl, 0.28, 0.78);
      lines = 0.5 * edge(fl, 0.03);
    } else if (v_mat == 1) { // precast: ribbon windows
      win = stripe(fl, 0.36, 0.8) * (1.0 - edge(u / 1.6, 0.04));
      lines = edge(fl, 0.035);
    } else if (v_mat == 2) { // glass: curtain wall, darker spandrels at the slabs
      glass = mix(vec3(0.50, 0.61, 0.69), vec3(0.70, 0.79, 0.85), fy);
      win = 1.0 - 0.45 * stripe(fl, 0.0, 0.14);
      lines = max(0.7 * edge(u / 1.5, 0.035), edge(fl, 0.02));
    } else if (v_mat == 3) { // metal panel: window bands, panel joints
      win = stripe(fl, 0.4, 0.76) * stripe(u / 2.0, 0.1, 0.9);
      lines = max(0.6 * edge(u / 3.0, 0.025), 0.6 * edge(fl, 0.03));
    } else if (v_mat == 4) { // shop front: tall glass, a sign band over it
      win = stripe(fl, 0.06, 0.72) * (1.0 - edge(u / 3.0, 0.03));
      c = mix(c, c * 0.8, stripe(fl, 0.78, 0.94) * k);
    } else if (v_mat == 5) { // plant room louvres
      c *= 1.0 - 0.12 * stripe(v / 0.5, 0.0, 0.4) * k;
    } else if (v_mat == 8) { // rising: bare slabs and columns
      lines = max(edge(fl, 0.06), 0.6 * edge(u / 6.0, 0.03));
      c *= 1.0 - 0.3 * lines * kl;
      lines = 0.0;
    }
    c = mix(c, glass, win * k);
    c *= 1.0 - 0.12 * lines * kl;
  }
  vec3 l = normalize(vec3(-0.5, -0.45, 0.75)); // from the north-west, above
  float d = max(dot(normalize(v_n), l), 0.0);
  float shade = wall ? (0.76 + 0.24 * d) * mix(0.9, 1.0, clamp(v_z / 15.0, 0.0, 1.0)) : 0.93 + 0.07 * d;
  o = vec4(c * shade, 1.0);
}`;

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

// Triangles filling a simple polygon (ear clipping; parts have a dozen corners at most). Indices into P.
function triangulate(P) {
  let area = 0;
  for (let i = 0; i < P.length; i++) { const a = P[i]; const b = P[(i + 1) % P.length]; area += a[0] * b[1] - b[0] * a[1]; }
  const idx = [...P.keys()];
  if (area < 0) idx.reverse();
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const tris = [];
  while (idx.length > 3) {
    let cut = false;
    for (let i = 0; i < idx.length && !cut; i++) {
      const ia = idx[(i + idx.length - 1) % idx.length];
      const ib = idx[i];
      const ic = idx[(i + 1) % idx.length];
      const [a, b, c] = [P[ia], P[ib], P[ic]];
      if (cross(a, b, c) <= 1e-9) continue; // a reflex or flat corner
      if (idx.some((j) => j !== ia && j !== ib && j !== ic && cross(a, b, P[j]) >= 0 && cross(b, c, P[j]) >= 0 && cross(c, a, P[j]) >= 0)) continue;
      tris.push(ia, ib, ic);
      idx.splice(i, 1);
      cut = true;
    }
    if (!cut) break;
  }
  if (idx.length === 3) tris.push(...idx);
  return tris;
}

// One development's vertices: 14 floats each (position, normal, colour, material, wall coordinates).
function meshOf(m, colourOf, out) {
  const f = m.frame;
  const at = (x, y, z) => {
    const [lon, lat] = m.place(x, y);
    return [(mercX(lon) - AX) * K, (mercY(lat) - AY) * K, z];
  };
  // A normal in the lot's frame, on the map (y runs south in Mercator).
  const nrm = (nx, ny, nz = 0) => [nx * f.ux + ny * f.vx, -(nx * f.uy + ny * f.vy), nz];
  const tri = (p, n, c, mat, w) => { for (let i = 0; i < 3; i++) out.push(...p[i], ...n, ...c, mat, ...w[i]); };
  const quad = (p, n, c, mat, w) => { tri([p[0], p[1], p[2]], n, c, mat, [w[0], w[1], w[2]]); tri([p[0], p[2], p[3]], n, c, mat, [w[0], w[2], w[3]]); };
  // A prism: walls around poly from base to top, a flat top, and a bottom when it floats (the crane's jibs).
  const prism = (poly, base, top, c, mat, hf, { roofC = c, roofMat = MAT.plain, bottom = false } = {}) => {
    if (top - base < 0.05) return;
    let area = 0;
    for (let i = 0; i < poly.length; i++) { const a = poly[i]; const b = poly[(i + 1) % poly.length]; area += a[0] * b[1] - b[0] * a[1]; }
    const s = area > 0 ? 1 : -1;
    let along = 0;
    for (let i = 0; i < poly.length; i++) {
      const [ax, ay] = poly[i];
      const [bx, by] = poly[(i + 1) % poly.length];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 0.01) continue;
      const n = nrm((s * (by - ay)) / len, (-s * (bx - ax)) / len);
      quad([at(ax, ay, base), at(bx, by, base), at(bx, by, top), at(ax, ay, top)], n, c, mat,
        [[along, base, base, hf], [along + len, base, base, hf], [along + len, top, base, hf], [along, top, base, hf]]);
      along += len;
    }
    const tris = triangulate(poly);
    const flat = (z, n, cc, mm) => {
      for (let i = 0; i < tris.length; i += 3) {
        const q = [tris[i], tris[i + 1], tris[i + 2]].map((j) => poly[j]);
        tri(q.map(([x, y]) => at(x, y, z)), n, cc, mm, q.map(([x, y]) => [x, y, base, 0]));
      }
    };
    flat(top, [0, 0, 1], roofC, roofMat);
    if (bottom) flat(base, [0, 0, -1], c, mat);
  };
  const box = (x0, y0, x1, y1, base, top, c, mat, opts) => prism([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], base, top, c, mat, 0, opts);

  for (const p of m.parts) {
    const c = rgb(colourOf(p.colour, p.mat));
    const mat = p.rising ? MAT.rising : MAT[p.mat] ?? MAT.plain;
    const hf = p.rising ? 3.2 : p.floors > 0 ? (p.fullTop - p.base) / p.floors : p.role === 'front' ? p.fullTop - p.base : p.role === 'plant' ? 1 : 0;
    if (p.mat === 'park') { prism(p.poly, p.base, p.top, c, MAT.park, 0); continue; }
    // A flat roof a little greyer than its walls; a plant room's roof plain.
    const roofC = c.map((x) => x * 0.94 + 0.05);
    if (p.role !== 'unit' || p.rising || p.top < p.fullTop) { prism(p.poly, p.base, p.top, c, mat, hf, { roofC }); continue; }
    // A townhouse: its gable to the street, the ridge running back.
    prism(p.poly, p.base, p.top, c, mat, hf, { roofC });
    const xs = p.poly.map((q) => q[0]);
    const ys = p.poly.map((q) => q[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const xm = (x0 + x1) / 2;
    const r = Math.min(3.2, 0.45 * (x1 - x0));
    const t = p.top;
    const sc = rgb(colourOf(SHINGLE[p.shade % SHINGLE.length], 'roof'));
    const sl = Math.hypot(r, (x1 - x0) / 2);
    quad([at(x0, y0, t), at(xm, y0, t + r), at(xm, y1, t + r), at(x0, y1, t)], nrm(-r / sl, 0, (x1 - x0) / 2 / sl), sc, MAT.shingle,
      [[y0, t, t, 0], [y0, t + r, t, 0], [y1, t + r, t, 0], [y1, t, t, 0]]);
    quad([at(x1, y0, t), at(xm, y0, t + r), at(xm, y1, t + r), at(x1, y1, t)], nrm(r / sl, 0, (x1 - x0) / 2 / sl), sc, MAT.shingle,
      [[y0, t, t, 0], [y0, t + r, t, 0], [y1, t + r, t, 0], [y1, t, t, 0]]);
    for (const [y, ny] of [[y0, -1], [y1, 1]]) {
      tri([at(x0, y, t), at(x1, y, t), at(xm, y, t + r)], nrm(0, ny), c, MAT.plain, [[x0, t, t, 0], [x1, t, t, 0], [xm, t + r, t, 0]]);
    }
  }

  // The tower crane: a lattice mast, a slewing unit with its cab, the jib and counter-jib, the counterweight, a
  // peak over the mast, and the hook hanging from the jib.
  if (m.crane) {
    const { x, y, h } = m.crane;
    const cc = rgb(colourOf(m.crane.colour, 'crane'));
    const lat = MAT.crane;
    box(x + 0.5, y - 1, x + 2.5, y + 1, 0, h - 3.5, cc, lat);
    box(x + 0.2, y - 1.3, x + 2.8, y + 1.3, h - 3.5, h - 2, cc, MAT.plain);
    box(x - 35, y - 0.8, x + 0.2, y + 0.8, h - 2, h - 0.2, cc, lat, { roofMat: lat, bottom: true });
    box(x + 2.8, y - 0.8, x + 12, y + 0.8, h - 1.8, h - 0.6, cc, lat, { roofMat: lat, bottom: true });
    box(x + 9, y - 1.2, x + 12, y + 1.2, h - 3.6, h - 0.6, rgb(colourOf(CRANE_WEIGHT, 'crane')), MAT.plain, { bottom: true });
    box(x + 0.9, y - 0.5, x + 2.1, y + 0.5, h - 0.2, h + 5, cc, lat, { roofMat: lat });
    const hx = x - 22;
    box(hx, y - 0.06, hx + 0.12, y + 0.06, h - 16, h - 2, rgb(HOOK), MAT.plain);
    box(hx - 0.4, y - 0.4, hx + 0.5, y + 0.4, h - 17.2, h - 16, rgb(colourOf(m.crane.colour, 'crane')), MAT.plain, { bottom: true });
  }
}

// ---------------------------------------------------------------- the layer

const state = { on: false, meshes: [], picked: null, growth: null, dirty: true, n: 0, map: null, gl: null };

// Colours as the plain layer has them: the picked development (and the growth overlay) gold, its crane and parks kept.
function colourFor(m) {
  const gold = state.picked === m.dev ? state.pickedColour : state.growth;
  return (c, mat) => (gold && mat !== 'crane' && mat !== 'park' ? gold : c);
}

export function detailLayer() {
  return {
    id: 'dev-detail',
    type: 'custom',
    renderingMode: '3d',
    onAdd(map, gl) {
      state.map = map;
      state.gl = gl;
      state.prog = program(gl, VERT, FRAG);
      state.vao = gl.createVertexArray();
      state.buf = gl.createBuffer();
      gl.bindVertexArray(state.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, state.buf);
      const attr = (name, size, off) => {
        const loc = gl.getAttribLocation(state.prog, name);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 56, off * 4);
      };
      attr('a_pos', 3, 0);
      attr('a_n', 3, 3);
      attr('a_c', 3, 6);
      attr('a_mat', 1, 9);
      attr('a_w', 4, 10);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      state.matrix = gl.getUniformLocation(state.prog, 'u_matrix');
    },
    render(gl, args) {
      if (!state.on) return;
      if (state.dirty) {
        const out = [];
        for (const m of state.meshes) meshOf(m, colourFor(m), out);
        state.n = out.length / 14;
        gl.bindBuffer(gl.ARRAY_BUFFER, state.buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        state.dirty = false;
      }
      if (!state.n) return;
      // The map's matrix, moved to the anchor and scaled to metres, in double precision.
      const M = args?.defaultProjectionData?.mainMatrix ?? args?.modelViewProjectionMatrix ?? args;
      const u = new Float32Array(16);
      for (let r = 0; r < 4; r++) {
        u[r] = M[r] / K;
        u[4 + r] = M[4 + r] / K;
        u[8 + r] = M[8 + r] * SZ;
        u[12 + r] = M[r] * AX + M[4 + r] * AY + M[12 + r];
      }
      gl.useProgram(state.prog);
      gl.uniformMatrix4fv(state.matrix, false, u);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(state.vao);
      gl.drawArrays(gl.TRIANGLES, 0, state.n);
      gl.bindVertexArray(null);
    },
  };
}

const repaint = () => { state.dirty = true; state.map?.triggerRepaint(); };
// The developments to draw: [{dev, frame, place(x, y) → [lon, lat], parts, crane}] (developments.js devGeoJSON).
export function setDetailMeshes(meshes) { state.meshes = meshes; repaint(); }
export function setDetailOn(on) { state.on = on; repaint(); }
export function setDetailPicked(id, colour) { state.picked = id; state.pickedColour = colour; repaint(); }
export function setDetailGrowth(colour) { state.growth = colour; repaint(); }
