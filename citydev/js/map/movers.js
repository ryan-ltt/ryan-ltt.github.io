// People and trains on the move (SPEC §5.4, §11), drawn by a small WebGL overlay instead of map sources.
//
// Why: a GeoJSON source re-cuts every dot into tiles on each update (≈40 ms of map worker time for 12k dots)
// and makes an object per dot. Here the worker's typed arrays go straight to the GPU. Each frame from the worker
// holds where every person is now and where they will be one frame later, and every train's distance along its
// track now and one frame later; the vertex shader moves people in a straight line between the two and trains
// along their track (each service's path is a row of a float texture, sent once), so trains keep to their lines
// at any speed. Motion is smooth with only 2 updates a second, and only this canvas redraws for it (the map
// redraws only when the camera moves). An empty custom layer in the map's style hands over the camera matrix on each map
// render, so the overlay draws in step with panning and zooming.
//
// People are coloured by how they travel (riders waiting for a train stand at their stop; riders on board are
// inside the train). Trains are drawn in their line's colour, outlined from white to red as they fill; trains are
// large dots, streetcars small ones, buses small rounded squares.

export const MODE_STYLE = {
  walk: ['Walking', '#9a7650'],
  bike: ['Cycling', '#3f9b5a'],
  car: ['Driving', '#8a93a0'],
  lift: ['Lift or taxi', '#bcc2ca'],
  transit: ['Transit', '#7f5fc4'],
};
const PEOPLE_ALPHA = 0.85;
const PEOPLE_STROKE = [255, 255, 255, 180];
export const LOAD_STOPS = [[0, '#ffffff'], [0.6, '#ffffff'], [0.85, '#f2a541'], [1, '#d7263d']];
// Radius and outline in CSS px by zoom: [zoom, px] stops.
const SIZE = {
  person: [[9, 0.9], [12, 1.8], [15, 3.2], [17, 4.5]],
  personStroke: [[11, 0], [14, 0.8]],
  train: [[9, 2.6], [13, 5], [16, 8]],
  streetcar: [[9, 1.6], [13, 3.5], [16, 6]],
  bus: [[9, 1.6], [13, 3.8], [16, 6.5]],
  trainStroke: [[9, 1], [14, 2]],
};

const VERT = `#version 300 es
in vec4 a_pos;
in vec4 a_fill;
in vec4 a_stroke;
in float a_kind;
uniform mat4 u_matrix;
uniform float u_f;
uniform vec4 u_radius; // by kind: person, train, streetcar, bus
uniform vec4 u_strokeW;
uniform bool u_onPath;
uniform highp sampler2D u_paths;
uniform float u_step;
out vec4 v_fill;
out vec4 v_stroke;
out float v_r;
out float v_sw;
out float v_square;
void main() {
  vec2 p;
  if (u_onPath) {
    // a_pos: path row, metres now, metres one frame later.
    float m = mix(a_pos.y, a_pos.z, u_f) / u_step;
    int w = textureSize(u_paths, 0).x;
    int i = clamp(int(floor(m)), 0, w - 2);
    int row = int(a_pos.x + 0.5);
    vec2 a = texelFetch(u_paths, ivec2(i, row), 0).rg;
    vec2 b = texelFetch(u_paths, ivec2(i + 1, row), 0).rg;
    p = mix(a, b, clamp(m - float(i), 0.0, 1.0));
  } else {
    p = mix(a_pos.xy, a_pos.zw, u_f);
  }
  gl_Position = u_matrix * vec4(p, 0.0, 1.0);
  int k = int(a_kind + 0.5);
  float r = u_radius[k];
  float sw = u_strokeW[k];
  v_square = k == 3 ? 1.0 : 0.0;
  v_r = r + sw;
  v_sw = sw;
  gl_PointSize = 2.0 * v_r + 2.0;
  v_fill = a_fill;
  v_stroke = a_stroke;
}`;
const FRAG = `#version 300 es
precision mediump float;
in vec4 v_fill;
in vec4 v_stroke;
in float v_r;
in float v_sw;
in float v_square;
out vec4 colour;
void main() {
  vec2 q = (gl_PointCoord - 0.5) * (2.0 * v_r + 2.0);
  // A circle, or for buses a square with rounded corners (corner radius 0.4 r).
  float corner = 0.4 * v_r;
  float d = v_square > 0.5 ? length(max(abs(q) - (v_r - corner), 0.0)) + (v_r - corner) : length(q);
  float outer = 1.0 - smoothstep(v_r - 0.5, v_r + 0.5, d);
  if (outer <= 0.0) discard;
  float inner = v_sw > 0.01 ? 1.0 - smoothstep(v_r - v_sw - 0.5, v_r - v_sw + 0.5, d) : 1.0;
  vec4 c = mix(v_stroke, v_fill, inner);
  colour = vec4(c.rgb * c.a * outer, c.a * outer);
}`;

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const ramp = (stops, x) => {
  if (x <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const [x0, y0] = stops[i - 1];
      const [x1, y1] = stops[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return stops[stops.length - 1][1];
};

export class Movers {
  constructor(map, ready, beforeId) {
    this.map = map;
    this.anchor = ready.anchor;
    this.modeRGB = ready.modes.map((m) => hex(MODE_STYLE[m][1]));
    this.setLines(ready.lines);
    // Load ramp for train outlines, 0..255.
    this.loadRGBA = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      let j = 1;
      while (j < LOAD_STOPS.length - 1 && x > LOAD_STOPS[j][0]) j++;
      const [x0, c0] = LOAD_STOPS[j - 1];
      const [x1, c1] = LOAD_STOPS[j];
      const f = Math.min(1, Math.max(0, (x - x0) / (x1 - x0)));
      const a = hex(c0);
      const b = hex(c1);
      for (let c = 0; c < 3; c++) this.loadRGBA[4 * i + c] = Math.round(a[c] + (b[c] - a[c]) * f);
      this.loadRGBA[4 * i + 3] = 255;
    }
    this.sets = { people: null, trains: null };
    this.matrix = null;
    this.frameAt = 0;
    this.frameMs = 500;
    this.moving = false;
    this.lastDraw = 0;
    this.speed = 1;

    const container = map.getContainer();
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'movers';
    container.insertBefore(this.canvas, container.querySelector('.maplibregl-control-container'));
    const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false, alpha: true });
    this.gl = gl;
    this.program = program(gl, VERT, FRAG);
    this.loc = {
      pos: gl.getAttribLocation(this.program, 'a_pos'),
      fill: gl.getAttribLocation(this.program, 'a_fill'),
      stroke: gl.getAttribLocation(this.program, 'a_stroke'),
      kind: gl.getAttribLocation(this.program, 'a_kind'),
      matrix: gl.getUniformLocation(this.program, 'u_matrix'),
      f: gl.getUniformLocation(this.program, 'u_f'),
      radius: gl.getUniformLocation(this.program, 'u_radius'),
      strokeW: gl.getUniformLocation(this.program, 'u_strokeW'),
      onPath: gl.getUniformLocation(this.program, 'u_onPath'),
      paths: gl.getUniformLocation(this.program, 'u_paths'),
      step: gl.getUniformLocation(this.program, 'u_step'),
    };
    // Service paths, one row each: points every `pathStep` metres.
    this.pathStep = ready.pathStep;
    this.pathWidth = ready.pathWidth;
    this.pathData = ready.paths; // kept to grow the texture when lines are added
    this.pathTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.pathTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, ready.pathWidth, ready.pathRows, 0, gl.RG, gl.FLOAT, ready.paths);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    for (const k of ['people', 'trains']) {
      this.sets[k] = { n: 0, pos: gl.createBuffer(), colour: gl.createBuffer(), kind: gl.createBuffer() };
    }
    this.resize();
    map.on('resize', () => { this.resize(); this.draw(); });

    // The camera: an empty custom layer whose render call carries the map's matrix.
    map.addLayer({
      id: 'movers-camera',
      type: 'custom',
      renderingMode: '2d',
      render: (_gl, args) => {
        this.matrix = args?.defaultProjectionData?.mainMatrix ?? args?.modelViewProjectionMatrix ?? args;
        this.draw();
      },
    }, beforeId);
    // While the game runs, redraw on every frame the browser paints (the display's refresh rate).
    const loop = () => {
      requestAnimationFrame(loop);
      if (this.moving) this.draw();
    };
    requestAnimationFrame(loop);
  }

  resize() {
    const c = this.map.getCanvas();
    this.canvas.width = c.width;
    this.canvas.height = c.height;
  }

  setLines(lines) {
    this.lineRGB = lines.map((l) => hex(l.colour));
    this.lineKind = Uint8Array.from(lines, (l) => (l.mode === 'bus' ? 3 : l.mode === 'streetcar' ? 2 : 1));
  }

  // Lines were added or changed: new colours, and the new services' path rows.
  setNetwork(m) {
    this.setLines(m.lines);
    const w = 2 * this.pathWidth;
    const data = new Float32Array(w * m.pathRows);
    data.set(this.pathData.subarray(0, Math.min(this.pathData.length, data.length)));
    m.rows.forEach((row, i) => data.set(m.paths.subarray(i * w, (i + 1) * w), row * w));
    this.pathData = data;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.pathTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, this.pathWidth, m.pathRows, 0, gl.RG, gl.FLOAT, data);
    this.draw();
  }

  setSpeed(speed) {
    this.speed = speed;
  }

  // A frame from the worker.
  update(m) {
    const gl = this.gl;
    const people = m.people;
    const pc = new Uint8Array(8 * people.n);
    const pk = new Uint8Array(people.n);
    const a = Math.round(255 * PEOPLE_ALPHA);
    for (let i = 0; i < people.n; i++) {
      const rgb = this.modeRGB[people.modes[i]];
      pc[8 * i] = rgb[0]; pc[8 * i + 1] = rgb[1]; pc[8 * i + 2] = rgb[2]; pc[8 * i + 3] = a;
      pc.set(PEOPLE_STROKE, 8 * i + 4);
    }
    this.upload('people', people.n, people.pos, pc, pk);
    const t = m.trains;
    const tc = new Uint8Array(8 * t.n);
    const tk = new Uint8Array(t.n);
    for (let i = 0; i < t.n; i++) {
      const rgb = this.lineRGB[t.lines[i]];
      tc[8 * i] = rgb[0]; tc[8 * i + 1] = rgb[1]; tc[8 * i + 2] = rgb[2]; tc[8 * i + 3] = 255;
      tc.set(this.loadRGBA.subarray(4 * t.loads[i], 4 * t.loads[i] + 4), 8 * i + 4);
      tk[i] = this.lineKind[t.lines[i]];
    }
    this.upload('trains', t.n, t.pos, tc, tk);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.frameAt = performance.now();
    this.frameMs = m.frameMs;
    this.moving = m.span > 0;
    this.draw();
  }

  upload(key, n, pos, colour, kind) {
    const gl = this.gl;
    const s = this.sets[key];
    s.n = n;
    gl.bindBuffer(gl.ARRAY_BUFFER, s.pos);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.colour);
    gl.bufferData(gl.ARRAY_BUFFER, colour, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.kind);
    gl.bufferData(gl.ARRAY_BUFFER, kind, gl.DYNAMIC_DRAW);
  }

  draw() {
    const gl = this.gl;
    this.lastDraw = performance.now();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.matrix) return;
    // The map's matrix, moved to our anchor in double precision so the shader works on small numbers.
    const M = this.matrix;
    const [ax, ay] = this.anchor;
    const u = new Float32Array(16);
    for (let i = 0; i < 16; i++) u[i] = M[i];
    for (let r = 0; r < 4; r++) u[12 + r] = M[r] * ax + M[4 + r] * ay + M[12 + r];
    const z = this.map.getZoom();
    const dpr = this.canvas.width / (this.map.getCanvas().clientWidth || 1);
    const f = this.moving ? Math.min(1, (performance.now() - this.frameAt) / this.frameMs) : 1;
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.loc.matrix, false, u);
    gl.uniform1f(this.loc.f, f);
    gl.uniform4f(this.loc.radius, ramp(SIZE.person, z) * dpr, ramp(SIZE.train, z) * dpr, ramp(SIZE.streetcar, z) * dpr,
      ramp(SIZE.bus, z) * dpr);
    const ts = ramp(SIZE.trainStroke, z) * dpr;
    gl.uniform4f(this.loc.strokeW, ramp(SIZE.personStroke, z) * dpr, ts, ts, ts);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.pathTex);
    gl.uniform1i(this.loc.paths, 0);
    gl.uniform1f(this.loc.step, this.pathStep);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const key of ['people', 'trains']) {
      const s = this.sets[key];
      if (!s.n) continue;
      gl.uniform1i(this.loc.onPath, key === 'trains' ? 1 : 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, s.pos);
      gl.enableVertexAttribArray(this.loc.pos);
      gl.vertexAttribPointer(this.loc.pos, 4, gl.FLOAT, false, 16, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, s.colour);
      gl.enableVertexAttribArray(this.loc.fill);
      gl.vertexAttribPointer(this.loc.fill, 4, gl.UNSIGNED_BYTE, true, 8, 0);
      gl.enableVertexAttribArray(this.loc.stroke);
      gl.vertexAttribPointer(this.loc.stroke, 4, gl.UNSIGNED_BYTE, true, 8, 4);
      gl.bindBuffer(gl.ARRAY_BUFFER, s.kind);
      gl.enableVertexAttribArray(this.loc.kind);
      gl.vertexAttribPointer(this.loc.kind, 1, gl.UNSIGNED_BYTE, false, 1, 0);
      gl.drawArrays(gl.POINTS, 0, s.n);
    }
  }
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    gl.attachShader(p, sh);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
