// People and trains on the move (SPEC §5.4, §11), drawn by a small WebGL overlay instead of map sources.
//
// Why: a GeoJSON source re-cuts every dot into tiles on each update (≈40 ms of map worker time for 12k dots)
// and makes an object per dot. Here the worker's typed arrays go straight to the GPU. Each frame from the worker
// holds where every person is now and where they will be one frame later, and every train's distance along its
// track now and one frame later; the vertex shader moves people in a straight line between the two and trains
// along their track (each service's path is a row of a float texture, sent once), so trains keep to their lines
// at any speed. Updates come 20, 10 or 5 times a second (Settings), and only this canvas redraws for it (the map
// redraws only when the camera moves). An empty custom layer in the map's style hands over the camera matrix on each map
// render, so the overlay draws in step with panning and zooming.
//
// People are coloured by how they travel (riders waiting for a train stand at their stop; riders on board are
// inside the train). Trains are drawn in their line's colour, outlined from white to red as they fill; trains are
// large dots, streetcars small ones, buses small rounded squares.

import { Cars } from './cars.js';
import { decksNow } from './decks.js';

export const MODE_STYLE = {
  walk: ['Walking', '#9a7650'],
  bike: ['Cycling', '#3f9b5a'],
  car: ['Driving', '#8a93a0'],
  lift: ['Lift or taxi', '#bcc2ca'],
  transit: ['Transit', '#7f5fc4'],
};
const VEHICLE_FLOATS = 44; // per vehicle in a frame (sim/worker.js)
const MAX_PIECES = 10;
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
// Vehicles: pieces of motion in the frame (sim/worker.js putPieces), up to 10, ended by a from past 1: [from (a
// fraction of the frame), metres along the path (−1 − metres: standing, not at a stop), speed, half the acceleration
// (per frame, frame²)], so where it is at fraction f of the frame is metres + speed d + acceleration d² (d = f −
// from). People: a_s0.xy, the part of the frame they are drawn in (moving from a_pos.xy to a_pos.zw over it), and up
// close where they keep to (the sidewalk, the bike lane): Mercator offsets a_s0.zw at the start, a_s1.xy at the end.
in vec4 a_s0;
in vec4 a_s1;
in vec4 a_s2;
in vec4 a_s3;
in vec4 a_s4;
in vec4 a_s5;
in vec4 a_s6;
in vec4 a_s7;
in vec4 a_s8;
in vec4 a_s9;
in vec4 a_fill;
in vec4 a_stroke;
in float a_kind;
uniform mat4 u_matrix;
uniform float u_f;
uniform vec4 u_radius; // by kind: person, train, streetcar, bus
uniform vec4 u_strokeW;
uniform bool u_onPath;
uniform highp sampler2D u_paths;
uniform highp sampler2D u_sides; // per path point: metres to the right of the path, going out and going back
uniform float u_sideM; // Mercator units a metre, times how far in the sides have faded (up close)
uniform float u_step;
uniform vec2 u_view; // the canvas, px
uniform highp sampler2D u_heights; // per path point: metres up (decks.js); -1 in a tunnel
uniform float u_up; // Mercator units a metre up, in 3D
out vec4 v_fill;
out vec4 v_stroke;
out float v_r;
out float v_sw;
out float v_square;
void main() {
  vec2 p;
  float up = 0.0;
  float side = 0.0; // platforms to the side (a_pos.w: at the frame's start and end, packed; 0: on the line)
  vec2 along = vec2(0.0);
  if (u_onPath) {
    // a_pos: path row, metres at the frame's start and end. The piece of motion under way at u_f places it.
    vec4 sv[10] = vec4[10](a_s0, a_s1, a_s2, a_s3, a_s4, a_s5, a_s6, a_s7, a_s8, a_s9);
    vec4 q = sv[0];
    for (int k = 1; k < 10; k++) {
      if (sv[k].x > 1.0 || u_f < sv[k].x) break;
      q = sv[k];
    }
    float d = u_f - q.x;
    float m = (q.y < 0.0 ? -1.0 - q.y : q.y) + q.z * d + q.w * d * d;
    m /= u_step;
    int w = textureSize(u_paths, 0).x;
    int i = clamp(int(floor(m)), 0, w - 2);
    int row = int(a_pos.x + 0.5);
    vec2 a = texelFetch(u_paths, ivec2(i, row), 0).rg;
    vec2 b = texelFetch(u_paths, ivec2(i + 1, row), 0).rg;
    p = mix(a, b, clamp(m - float(i), 0.0, 1.0));
    up = mix(texelFetch(u_heights, ivec2(i, row), 0).r, texelFetch(u_heights, ivec2(i + 1, row), 0).r, clamp(m - float(i), 0.0, 1.0));
    up = max(up, 0.0);
    // Up close, on its own side: streetcars and LRT on the track on their right, buses on the right of the street.
    if (u_sideM > 0.0 && length(b - a) > 0.0) {
      vec2 sa = texelFetch(u_sides, ivec2(i, row), 0).rg;
      vec2 sb = texelFetch(u_sides, ivec2(i + 1, row), 0).rg;
      vec2 sd = mix(sa, sb, clamp(m - float(i), 0.0, 1.0));
      vec2 u = normalize(b - a);
      p += vec2(-u.y, u.x) * (a_kind > 3.5 ? sd.g : sd.r) * u_sideM; // (Mercator y runs south: this is the right)
    }
    if (a_pos.w > 0.5) {
      float hi = floor(a_pos.w / 4096.0);
      side = mix(hi - 2048.0, a_pos.w - hi * 4096.0 - 2048.0, u_f) / 1000.0;
      along = b - a;
    }
  } else {
    if (u_f < a_s0.x - 1e-4 || u_f > a_s0.y + 1e-4) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    float g = clamp((u_f - a_s0.x) / max(1e-4, a_s0.y - a_s0.x), 0.0, 1.0);
    p = mix(a_pos.xy, a_pos.zw, g) + mix(a_s0.zw, a_s1.xy, g) * u_sideM * 28.99e6;
  }
  gl_Position = u_matrix * vec4(p, up * u_up, 1.0);
  int k = int(a_kind + 0.5) % 4; // (plus 4: a vehicle going back along its path)
  float r = u_radius[k];
  float sw = u_strokeW[k];
  v_square = k == 3 ? 1.0 : 0.0;
  v_r = r + sw;
  v_sw = sw;
  // Beside the line by a dot and a pixel a platform, across its way on screen.
  if (side != 0.0) {
    vec4 q = u_matrix * vec4(p + along, up * u_up, 1.0);
    vec2 d = (q.xy / q.w - gl_Position.xy / gl_Position.w) * u_view;
    float l = length(d);
    if (l > 0.0) gl_Position.xy += vec2(-d.y, d.x) / l * side * (2.0 * v_r + 1.0) * 2.0 / u_view * gl_Position.w;
  }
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

// Up close (from SHAPE_ZOOM), each vehicle at its own length along its path: a strip bent along it, growing from the dot
// to its real size by zoom 17.
const SHAPE_ZOOM = 15;
const SHAPE_SEGS = 12;
// In 3D they stand up between zooms 16 and 17 (flat in tunnels): the same outline, with sides and a roof. Half its width and its
// height, metres:
const BODY = { train: [1.55, 3.7], streetcar: [1.3, 3.7], bus: [1.3, 3.2] };
// Its points: BODY_ROWS across it (4 round each end), each twice for the roof, the left side and the right; then its two ends.
const BODY_ROWS = 19;
const BODY_INDEX = (() => {
  const out = [];
  const quad = (a) => out.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  for (let face = 0; face < 3; face++) for (let k = 0; k + 1 < BODY_ROWS; k++) quad(2 * (face * BODY_ROWS + k));
  quad(6 * BODY_ROWS);
  quad(6 * BODY_ROWS + 4);
  return Uint16Array.from(out);
})();
const SHAPE_VERT = `#version 300 es
in vec4 a_pos;
in vec4 a_s0;
in vec4 a_s1;
in vec4 a_s2;
in vec4 a_s3;
in vec4 a_s4;
in vec4 a_s5;
in vec4 a_s6;
in vec4 a_s7;
in vec4 a_s8;
in vec4 a_s9;
in vec4 a_fill;
in vec4 a_stroke;
in float a_kind;
in float a_len; // metres
uniform mat4 u_matrix;
uniform float u_f;
uniform vec4 u_radius; // px, by kind
uniform float u_mpp; // metres a pixel
uniform vec2 u_grow; // how far to its real length, width
uniform float u_near; // how far onto its own track
uniform highp sampler2D u_paths;
uniform highp sampler2D u_sides;
uniform highp sampler2D u_heights;
uniform float u_step;
uniform float u_m; // Mercator units a metre
uniform float u_up;
uniform vec4 u_wide; // half its width, metres, by kind
uniform vec4 u_tall; // its height
uniform float u_lift; // how far it stands up (0: flat)
out vec4 v_fill;
out vec4 v_stroke;
out vec2 v_q; // metres along and across, from its middle
out vec2 v_half;
out float v_corner;
out vec3 v_wall; // on a side: 1, how far up it, its light
void main() {
  vec4 sv[10] = vec4[10](a_s0, a_s1, a_s2, a_s3, a_s4, a_s5, a_s6, a_s7, a_s8, a_s9);
  vec4 q = sv[0];
  for (int k = 1; k < 10; k++) {
    if (sv[k].x > 1.0 || u_f < sv[k].x) break;
    q = sv[k];
  }
  float d = u_f - q.x;
  float m0 = (q.y < 0.0 ? -1.0 - q.y : q.y) + q.z * d + q.w * d * d;
  int kind = int(a_kind + 0.5) % 4;
  float r = u_radius[kind] * u_mpp;
  v_half = vec2(mix(r, max(r, 0.5 * a_len), u_grow.x), mix(r, max(u_wide[kind], 3.5 * u_mpp), u_grow.y));
  v_half.x = max(v_half.x, v_half.y);
  v_corner = v_half.y * (kind == 3 ? 0.4 : mix(1.0, 0.5, u_grow.y));
  float pad = 1.5 * u_mpp;
  float s = (float(gl_VertexID / 2) / ${SHAPE_SEGS}.0 * 2.0 - 1.0) * (v_half.x + pad);
  float c = (gl_VertexID % 2 == 0 ? -1.0 : 1.0) * (v_half.y + pad);
  float top = 0.0; // how far up it this point is
  vec2 n = vec2(0.0); // the way a side faces: along, across
  v_wall = vec3(0.0);
  if (u_lift > 0.0) {
    int face = gl_VertexID / ${2 * BODY_ROWS};
    int k = (gl_VertexID % ${2 * BODY_ROWS}) / 2;
    float j = float(gl_VertexID % 2);
    if (face < 3) {
      float back = k < ${BODY_ROWS >> 1} ? -1.0 : 1.0;
      int e = min(k, ${BODY_ROWS - 1} - k);
      float turn = float(min(e, 3)) * 0.5235988; // (round the end)
      float x = v_half.x - v_corner;
      s = e < 3 ? back * (x + v_corner * cos(turn)) : x * (float(k - 3) / ${BODY_ROWS - 7}.0 * 2.0 - 1.0);
      float wide = v_half.y - v_corner + v_corner * sin(turn);
      float across = face == 0 ? j * 2.0 - 1.0 : face == 1 ? -1.0 : 1.0;
      c = across * wide;
      top = face == 0 ? 1.0 : j;
      n = vec2(back * cos(turn), across * sin(turn));
    } else {
      int at = gl_VertexID - ${6 * BODY_ROWS};
      n = vec2(at < 4 ? -1.0 : 1.0, 0.0);
      s = n.x * v_half.x;
      c = ((at / 2) % 2 == 0 ? -1.0 : 1.0) * (v_half.y - v_corner);
      top = j;
    }
    v_wall = vec3(face == 0 ? 0.0 : 1.0, top, 0.0);
  }
  v_q = vec2(s, c);
  // Where on its path this part of it is (straight on past the path's ends).
  float m = (m0 + s) / u_step;
  int w = textureSize(u_paths, 0).x;
  int i = clamp(int(floor(m)), 0, w - 2);
  float f = m - float(i);
  int row = int(a_pos.x + 0.5);
  vec2 a = texelFetch(u_paths, ivec2(i, row), 0).rg;
  vec2 b = texelFetch(u_paths, ivec2(i + 1, row), 0).rg;
  vec2 u = length(b - a) > 0.0 ? normalize(b - a) : vec2(1.0, 0.0);
  vec2 sd = mix(texelFetch(u_sides, ivec2(i, row), 0).rg, texelFetch(u_sides, ivec2(i + 1, row), 0).rg, clamp(f, 0.0, 1.0));
  float lat = (a_kind > 3.5 ? sd.g : sd.r) * u_near;
  if (a_pos.w > 0.5) { // (at a terminal: the platform's track, left or right of the line)
    float hi = floor(a_pos.w / 4096.0);
    float side = mix(hi - 2048.0, a_pos.w - hi * 4096.0 - 2048.0, u_f) / 1000.0;
    float at = min(1.0, 2.0 * abs(side));
    lat = mix(lat - side * 2.0 * r, mix(lat, side < 0.0 ? sd.r : sd.g, at), u_near);
  }
  vec2 p = mix(a, b, f) + vec2(-u.y, u.x) * (lat + c) * u_m;
  float up = mix(texelFetch(u_heights, ivec2(i, row), 0).r, texelFetch(u_heights, ivec2(i + 1, row), 0).r, clamp(f, 0.0, 1.0));
  // (about as tall for its width as it really is; into the ground at a tunnel's mouth)
  float tall = u_tall[kind] * min(2.0, v_half.y / u_wide[kind]) * u_lift * clamp(up + 1.0, 0.0, 1.0);
  gl_Position = u_matrix * vec4(p, (max(up, 0.0) + top * tall) * u_up, 1.0);
  gl_Position.z -= float(gl_InstanceID % 32) * 2e-6 * gl_Position.w; // (two in one place, as GO trains at Union: one in front)
  v_wall.z = 0.72 + 0.16 * dot(u * n.x + vec2(-u.y, u.x) * n.y, vec2(-0.6, -0.8)); // (lit from the north-west, as the decks' shadows)
  v_fill = a_fill;
  v_stroke = a_stroke;
}`;
const SHAPE_FRAG = `#version 300 es
precision highp float;
in vec4 v_fill;
in vec4 v_stroke;
in vec2 v_q;
in vec2 v_half;
in float v_corner;
in vec3 v_wall;
uniform float u_sw; // the outline, metres
uniform float u_lift;
out vec4 colour;
void main() {
  if (v_wall.x > 0.5) { // a side, with its windows
    float w = max(1e-3, fwidth(v_wall.y));
    float glass = smoothstep(-0.5 * w, 0.5 * w, v_wall.y - 0.48) * (1.0 - smoothstep(-0.5 * w, 0.5 * w, v_wall.y - 0.8));
    vec3 c = mix(v_fill.rgb * v_wall.z, vec3(0.1, 0.13, 0.16), 0.75 * glass);
    colour = vec4(c * v_fill.a, v_fill.a);
    return;
  }
  vec2 e = abs(v_q) - (v_half - v_corner);
  float d = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0) - v_corner;
  float w = max(1e-3, fwidth(d));
  float outer = u_lift > 0.0 ? 1.0 : 1.0 - smoothstep(-0.5 * w, 0.5 * w, d); // (a roof ends where its sides begin)
  if (outer <= 0.0) discard;
  float inner = 1.0 - smoothstep(-0.5 * w, 0.5 * w, d + u_sw);
  vec4 c = mix(v_stroke, v_fill, inner);
  colour = vec4(c.rgb * c.a * outer, c.a * outer);
}`;

// Traffic signals (SPEC §12.2 M4 stage 7), from zoom SIGNAL_ZOOM: per intersection a light for each road into it,
// set a little way along that road from the middle (up close: at its stop line, on the right of the traffic coming
// in), its colour worked out here from the game time.
const SIGNAL_ZOOM = 15;
const SIGNAL_VERT = `#version 300 es
in vec4 a_pos; // x, y (Mercator from the anchor), the road's direction out of the junction
in vec4 a_time; // cycle, green start, green length (seconds)
in vec2 a_geo; // up close: metres out along the road, metres to its left looking out
uniform mat4 u_matrix;
uniform float u_t; // game seconds, mod 1200 (every cycle divides it)
uniform float u_off; // how far from the middle at least (Mercator units: a few pixels)
uniform float u_m; // Mercator units a metre
uniform float u_side; // how far in the up-close placing has faded, 0..1
uniform float u_r;
out vec3 v_c;
void main() {
  float out_ = max(u_off, mix(u_off, a_geo.x * u_m, u_side));
  vec2 left = vec2(a_pos.w, -a_pos.z); // (Mercator y runs south)
  gl_Position = u_matrix * vec4(a_pos.xy + a_pos.zw * out_ + left * a_geo.y * u_m * u_side, 0.0, 1.0);
  gl_PointSize = 2.0 * u_r + 2.0;
  float into = mod(u_t - a_time.y, a_time.x);
  v_c = into < a_time.z ? vec3(0.18, 0.66, 0.31) : into < a_time.z + 3.0 ? vec3(0.96, 0.67, 0.12) : vec3(0.84, 0.16, 0.2);
}`;
const SIGNAL_FRAG = `#version 300 es
precision highp float;
in vec3 v_c;
uniform float u_r;
out vec4 colour;
void main() {
  float d = length(gl_PointCoord - 0.5) * (2.0 * u_r + 2.0);
  float outer = 1.0 - smoothstep(u_r - 0.5, u_r + 0.5, d);
  if (outer <= 0.0) discard;
  float inner = 1.0 - smoothstep(u_r - 1.5, u_r - 0.5, d);
  vec3 c = mix(vec3(0.15), v_c, inner);
  colour = vec4(c * outer, outer);
}`;
// Stops made: as a bus or streetcar pulls in at a stop (one where people got on or off, or it waited for time), a
// ring in its line's colour spreads from the stop and fades. From PULSE_ZOOM. Worked out from the frames' stop
// lists, which hold only stops really made, so it is in step with the drawn vehicle.
const PULSE_ZOOM = 13;
const PULSE_MS = 900;
const PULSE_VERT = `#version 300 es
in vec2 a_pos;
in float a_start; // ms, from this.epoch
in vec3 a_colour;
uniform mat4 u_matrix;
uniform float u_now;
uniform float u_r0;
uniform float u_grow;
out vec3 v_colour;
out float v_age;
out float v_size;
void main() {
  float age = (u_now - a_start) / ${PULSE_MS}.0;
  v_age = age;
  v_colour = a_colour;
  gl_Position = (age < 0.0 || age > 1.0) ? vec4(2.0, 2.0, 2.0, 1.0) : u_matrix * vec4(a_pos, 0.0, 1.0);
  v_size = u_r0 + u_grow + 2.0;
  gl_PointSize = 2.0 * v_size;
}`;
const PULSE_FRAG = `#version 300 es
precision highp float;
in vec3 v_colour;
in float v_age;
in float v_size;
uniform float u_r0;
uniform float u_grow;
out vec4 colour;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0 * v_size;
  float r = u_r0 + u_grow * sqrt(v_age);
  float ring = 1.0 - smoothstep(0.9, 1.9, abs(d - r));
  float a = ring * (1.0 - v_age) * 0.9;
  if (a <= 0.01) discard;
  colour = vec4(v_colour * a, a);
}`;
export const LATE_STROKE = '#2b2b2b'; // a bus or streetcar 5+ minutes late: a dark outline in place of its load
const PICKED_STROKE = '#1e88e5'; // the vehicle whose panel is open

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
    this.lateRGBA = Uint8Array.from([...hex(LATE_STROKE), 255]);
    this.pickedRGBA = Uint8Array.from([...hex(PICKED_STROKE), 255]);
    this.picked = 0; // the vehicle whose panel is open (its number), 0: none
    this.trains = null; // the last frame's vehicles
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
      stops: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => gl.getAttribLocation(this.program, `a_s${k}`)),
      fill: gl.getAttribLocation(this.program, 'a_fill'),
      stroke: gl.getAttribLocation(this.program, 'a_stroke'),
      kind: gl.getAttribLocation(this.program, 'a_kind'),
      matrix: gl.getUniformLocation(this.program, 'u_matrix'),
      f: gl.getUniformLocation(this.program, 'u_f'),
      radius: gl.getUniformLocation(this.program, 'u_radius'),
      strokeW: gl.getUniformLocation(this.program, 'u_strokeW'),
      onPath: gl.getUniformLocation(this.program, 'u_onPath'),
      paths: gl.getUniformLocation(this.program, 'u_paths'),
      sides: gl.getUniformLocation(this.program, 'u_sides'),
      sideM: gl.getUniformLocation(this.program, 'u_sideM'),
      step: gl.getUniformLocation(this.program, 'u_step'),
      view: gl.getUniformLocation(this.program, 'u_view'),
      heights: gl.getUniformLocation(this.program, 'u_heights'),
      up: gl.getUniformLocation(this.program, 'u_up'),
    };
    this.shapeProgram = program(gl, SHAPE_VERT, SHAPE_FRAG);
    this.vloc = { stops: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => gl.getAttribLocation(this.shapeProgram, `a_s${k}`)) };
    for (const a of ['pos', 'fill', 'stroke', 'kind', 'len']) this.vloc[a] = gl.getAttribLocation(this.shapeProgram, `a_${a}`);
    for (const u of ['matrix', 'f', 'radius', 'mpp', 'grow', 'near', 'paths', 'sides', 'heights', 'step', 'm', 'up', 'sw', 'wide', 'tall', 'lift']) this.vloc[u] = gl.getUniformLocation(this.shapeProgram, `u_${u}`);
    this.lenBuf = gl.createBuffer();
    this.bodyIndex = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bodyIndex);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, BODY_INDEX, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    this.three = false; // 3D: vehicles up on their decks
    // Service paths, one row each: points every `pathStep` metres.
    this.pathStep = ready.pathStep;
    this.pathWidth = ready.pathWidth;
    this.pathData = ready.paths; // kept to grow the texture when lines are added
    this.pathTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.pathTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, ready.pathWidth, ready.pathRows, 0, gl.RG, gl.FLOAT, ready.paths);
    const nearest = () => {
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    };
    nearest();
    this.sideData = ready.sides;
    this.sideTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.sideTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, ready.pathWidth, ready.pathRows, 0, gl.RG, gl.FLOAT, ready.sides);
    nearest();
    this.heightTex = gl.createTexture();
    this.heightRows = ready.pathRows;
    this.clearHeights();
    for (const k of ['people', 'trains']) {
      this.sets[k] = { n: 0, pos: gl.createBuffer(), colour: gl.createBuffer(), kind: gl.createBuffer() };
    }
    this.signalProgram = program(gl, SIGNAL_VERT, SIGNAL_FRAG);
    this.sloc = Object.fromEntries(['a_pos', 'a_time', 'a_geo'].map((a) => [a, gl.getAttribLocation(this.signalProgram, a)]));
    for (const u of ['u_matrix', 'u_t', 'u_off', 'u_m', 'u_side', 'u_r']) this.sloc[u] = gl.getUniformLocation(this.signalProgram, u);
    this.signals = { n: 0, pos: gl.createBuffer(), time: gl.createBuffer(), geo: gl.createBuffer() };
    this.pulseProgram = program(gl, PULSE_VERT, PULSE_FRAG);
    this.ploc = Object.fromEntries(['a_pos', 'a_start', 'a_colour'].map((a) => [a, gl.getAttribLocation(this.pulseProgram, a)]));
    for (const u of ['u_matrix', 'u_now', 'u_r0', 'u_grow']) this.ploc[u] = gl.getUniformLocation(this.pulseProgram, u);
    this.pulses = []; // {x, y, at (ms from epoch), rgb}
    this.pulseBuf = gl.createBuffer();
    this.pulseN = 0;
    this.pulsedLast = new Set(); // stops still in progress at the end of the last frame: "row:metres"
    this.epoch = performance.now();
    this.cars = new Cars(map, gl, program, () => this.askCars?.(), this);
    this.clock = [0, 0]; // game minutes at the frame's start and end, for the signals
    if (ready.signals) this.setSignals(ready.signals);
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
    this.lineIds = lines.map((l) => l.id);
    this.lineLen = Float32Array.from(lines, (l) => l.lengthM);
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
    const sides = new Float32Array(w * m.pathRows);
    sides.set(this.sideData.subarray(0, Math.min(this.sideData.length, sides.length)));
    m.rows.forEach((row, i) => sides.set(m.sides.subarray(i * w, (i + 1) * w), row * w));
    this.sideData = sides;
    this.heightRows = m.pathRows;
    this.clearHeights();
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.pathTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, this.pathWidth, m.pathRows, 0, gl.RG, gl.FLOAT, data);
    gl.bindTexture(gl.TEXTURE_2D, this.sideTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, this.pathWidth, m.pathRows, 0, gl.RG, gl.FLOAT, sides);
    this.draw();
  }

  // How high the lines run (decks.js), looked up the first time a service's vehicles are drawn in 3D.
  clearHeights() {
    this.heights = new Float32Array(this.pathWidth * this.heightRows);
    this.heightsOf = new Set(); // the rows worked out
    this.sendHeights();
  }

  sendHeights() {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, this.pathWidth, this.heightRows, 0, gl.RED, gl.FLOAT, this.heights);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  }

  findHeights() {
    const t = this.trains;
    if (!this.three || !t) return;
    const D = decksNow();
    if (D !== this.decks) { this.decks = D; this.clearHeights(); }
    let more = false;
    for (let i = 0; i < t.n; i++) {
      const row = t.pos[VEHICLE_FLOATS * i];
      if (this.lineKind[t.lines[i]] !== 1 || this.heightsOf.has(row)) continue;
      this.heightsOf.add(row);
      const id = this.lineIds[t.lines[i]];
      const [ax, ay] = this.anchor;
      let off = 0;
      let last = 0;
      for (let k = 0; k < this.pathWidth && off < 3; k++) {
        const o = 2 * (row * this.pathWidth + k);
        const y = ay + this.pathData[o + 1];
        const a = D.at(id, (ax + this.pathData[o]) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI);
        if (a) { off = 0; last = a.grade === 'tunnel' && a.h < 0.3 ? -1 : a.h; } else off++; // (past its end: as at its end)
        this.heights[row * this.pathWidth + k] = last;
        if (last) more = true;
      }
    }
    if (more) this.sendHeights();
  }

  setSpeed(speed) {
    this.speed = speed;
  }

  // The traffic signals, once (worker.js signalsForMap).
  setSignals(m) {
    const gl = this.gl;
    this.signals.n = m.n;
    this.signals.timing = m.timing;
    this.signals.called = [];
    gl.bindBuffer(gl.ARRAY_BUFFER, this.signals.pos);
    gl.bufferData(gl.ARRAY_BUFFER, m.pos, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.signals.time);
    gl.bufferData(gl.ARRAY_BUFFER, m.timing, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.signals.geo);
    gl.bufferData(gl.ARRAY_BUFFER, m.geo, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  // Lights called for by a bus or streetcar with priority (worker.js calledNow): [light, green start, length, …]; the rest
  // as planned.
  callLights(list) {
    const S = this.signals;
    if (!S.timing || (!list.length && !S.called.length)) return;
    if (list.length === S.called.length && list.every((x, i) => x === S.called[i])) return;
    S.called = list;
    const now = S.timing.slice();
    for (let q = 0; q < list.length; q += 3) if (list[q] < S.n) now.set([1200, list[q + 1], list[q + 2]], 4 * list[q]);
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, S.time);
    gl.bufferData(gl.ARRAY_BUFFER, now, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  // A frame from the worker.
  update(m) {
    const gl = this.gl;
    this.callLights(m.called?.lights ?? []);
    this.cars.callLights(m.called?.ways ?? []);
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
    this.trains = t;
    this.uploadTrains();
    // Frames are meant to come every m.frameMs, but a busy worker or browser makes them early or late: draw each over
    // the recent average gap, so the last frame's motion just ends as the next begins (no stall, then a jump).
    const now = performance.now();
    const gap = now - this.frameAt;
    this.frameMs = this.moving && gap > 0.5 * m.frameMs && gap < 3 * m.frameMs ? 0.8 * this.frameMs + 0.2 * gap : m.frameMs;
    this.frameAt = now;
    this.moving = m.span > 0;
    this.clock = [m.from ?? 0, m.later ?? 0];
    if (this.moving) this.addPulses(t);
    this.draw();
  }

  // The vehicles, coloured: their line's colour, outlined by how full (late: dark; picked: blue).
  uploadTrains() {
    const t = this.trains;
    const tc = new Uint8Array(8 * t.n);
    const tk = new Uint8Array(t.n);
    for (let i = 0; i < t.n; i++) {
      const rgb = this.lineRGB[t.lines[i]];
      const fade = t.fade?.[i] ?? 255; // fading in from the depot or out to it
      tc[8 * i] = rgb[0]; tc[8 * i + 1] = rgb[1]; tc[8 * i + 2] = rgb[2]; tc[8 * i + 3] = fade;
      if (this.picked && t.ids[i] === this.picked) tc.set(this.pickedRGBA, 8 * i + 4);
      else if (t.late?.[i]) tc.set(this.lateRGBA, 8 * i + 4);
      else tc.set(this.loadRGBA.subarray(4 * t.loads[i], 4 * t.loads[i] + 4), 8 * i + 4);
      tc[8 * i + 7] = fade;
      tk[i] = this.lineKind[t.lines[i]] + 4 * (t.dirs?.[i] ?? 0);
    }
    this.upload('trains', t.n, t.pos, tc, tk);
    this.hung = new Set();
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.lenBuf);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, Float32Array.from({ length: t.n }, (_, i) => this.lineLen[t.lines[i]]), this.gl.DYNAMIC_DRAW);
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, null);
    this.findHeights();
  }

  // Vehicles hanging back behind the cars drawn (map/amongcars.js lags): their pieces of motion moved back along their paths.
  hangBack() {
    const t = this.trains;
    const { lags } = this.cars.transit;
    if (!t || (!lags.size && !this.hung?.size)) return;
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sets.trains.pos);
    const hung = new Set();
    for (let i = 0; i < t.running; i++) {
      const lag = lags.get(t.ids[i])?.lag ?? 0;
      if (!lag && !this.hung.has(i)) continue;
      const o = VEHICLE_FLOATS * i;
      const rec = t.pos.slice(o, o + VEHICLE_FLOATS);
      const back = t.dirs?.[i] ? -lag : lag;
      for (let k = 0; k < MAX_PIECES && rec[4 + 4 * k] <= 1; k++) {
        const m = rec[5 + 4 * k];
        rec[5 + 4 * k] = m < 0 ? -1 - Math.max(0, -1 - m - back) : Math.max(0, m - back);
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 4 * o, rec);
      if (lag) hung.add(i);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.hung = hung;
  }

  // The vehicle whose panel is open (its number; 0: none), outlined.
  pick(id) {
    this.picked = id;
    if (!this.trains) return;
    this.uploadTrains();
    this.draw();
  }

  // The vehicle drawn nearest a point on screen (within its size and a few pixels), where the last frame left it:
  // its number, or 0.
  vehicleAt(point) {
    const t = this.trains;
    if (!t) return 0;
    const z = this.map.getZoom();
    const W = this.pathWidth;
    const [ax, ay] = this.anchor;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < t.running; i++) {
      if ((t.fade?.[i] ?? 255) < 128) continue; // (not faded in yet)
      const o = VEHICLE_FLOATS * i;
      const row = t.pos[o];
      const m = t.pos[o + 2] - (t.dirs?.[i] ? -1 : 1) * (this.cars.transit.lags.get(t.ids[i])?.lag ?? 0);
      const j = Math.min(W - 2, Math.max(0, Math.floor(m / this.pathStep)));
      const f = Math.min(1, Math.max(0, m / this.pathStep - j));
      const a = 2 * (row * W + j);
      let x = ax + this.pathData[a] + (this.pathData[a + 2] - this.pathData[a]) * f;
      let y = ay + this.pathData[a + 1] + (this.pathData[a + 3] - this.pathData[a + 1]) * f;
      const dx = this.pathData[a + 2] - this.pathData[a];
      const dy = this.pathData[a + 3] - this.pathData[a + 1];
      const dl = Math.hypot(dx, dy);
      const sm = sideFade(z);
      if (sm && dl) { // (on its own side, as drawn)
        const side = this.sideData[a + (t.dirs?.[i] ? 1 : 0)] * sm;
        x += (-dy / dl) * side;
        y += (dx / dl) * side;
      }
      const h = this.heights[row * W + j] + (this.heights[row * W + j + 1] - this.heights[row * W + j]) * f;
      const body = h < 0 ? 0 : 0.5 * BODY.train[1] * ease(z - 16); // (half way up it)
      const up = this.upOf(z) * (Math.max(0, h) + body);
      const p = this.screen(x, y, up);
      const r = ramp(SIZE[['person', 'train', 'streetcar', 'bus'][this.lineKind[t.lines[i]]]], z) + 4;
      let d = Math.hypot(p[0] - point.x, p[1] - point.y);
      if (z > SHAPE_ZOOM && dl && d > r) { // (anywhere along it)
        const half = (0.5 * this.lineLen[t.lines[i]] * ease(z - SHAPE_ZOOM)) / 28.99e6 / dl;
        const e = [-half, half].map((h) => this.screen(x + dx * h, y + dy * h, up));
        const [vx, vy] = [e[1][0] - e[0][0], e[1][1] - e[0][1]];
        const g = Math.min(1, Math.max(0, ((point.x - e[0][0]) * vx + (point.y - e[0][1]) * vy) / (vx * vx + vy * vy || 1)));
        d = Math.hypot(e[0][0] + vx * g - point.x, e[0][1] + vy * g - point.y);
      }
      if (d <= r && d < bestD) { best = t.ids[i]; bestD = d; }
    }
    return best;
  }

  // Where a Mercator point `up` (Mercator units) off the ground is on screen, CSS px.
  screen(x, y, up) {
    const M = this.matrix;
    const at = (r) => M[r] * x + M[4 + r] * y + M[8 + r] * up + M[12 + r];
    const c = this.map.getCanvas();
    const w = at(3);
    return w > 0 ? [((at(0) / w + 1) / 2) * c.clientWidth, ((1 - at(1) / w) / 2) * c.clientHeight] : [-1e6, -1e6];
  }

  // Mercator units a metre up: 0 on the flat map, coming in with the decks in 3D.
  upOf(z) {
    return this.three ? Math.min(1, Math.max(0, z - 13)) / 28.99e6 : 0;
  }

  // The vehicles up close, at their own lengths.
  drawShapes(u, z, dpr, f) {
    const gl = this.gl;
    const L = this.vloc;
    const s = this.sets.trains;
    const mpp = 28.99e6 / (512 * 2 ** z * dpr);
    gl.useProgram(this.shapeProgram);
    gl.uniformMatrix4fv(L.matrix, false, u);
    gl.uniform1f(L.f, f);
    const sw = ramp(SIZE.trainStroke, z) * dpr;
    gl.uniform4f(L.radius, 0, ...['train', 'streetcar', 'bus'].map((k) => ramp(SIZE[k], z) * dpr + sw));
    gl.uniform1f(L.mpp, mpp);
    const wide = ease(z - 16);
    gl.uniform2f(L.grow, ease(z - SHAPE_ZOOM), wide);
    gl.uniform1f(L.near, ease(z - 15.5));
    gl.uniform1f(L.sw, (sw - 0.6 * dpr * wide) * mpp);
    gl.uniform1i(L.paths, 0);
    gl.uniform1i(L.sides, 1);
    gl.uniform1i(L.heights, 2);
    gl.uniform1f(L.step, this.pathStep);
    gl.uniform1f(L.m, 1 / 28.99e6);
    gl.uniform1f(L.up, this.upOf(z));
    for (const [l, k] of [[L.wide, 0], [L.tall, 1]]) gl.uniform4f(l, 1, BODY.train[k], BODY.streetcar[k], BODY.bus[k]);
    const lift = this.three ? wide : 0;
    gl.uniform1f(L.lift, lift);
    const attr = (l, buf, n, type, norm, stride, at) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, n, type, norm, stride, at);
      gl.vertexAttribDivisor(l, 1);
    };
    attr(L.pos, s.pos, 4, gl.FLOAT, false, 4 * VEHICLE_FLOATS, 0);
    L.stops.forEach((l, k) => attr(l, s.pos, 4, gl.FLOAT, false, 4 * VEHICLE_FLOATS, 16 * (k + 1)));
    attr(L.fill, s.colour, 4, gl.UNSIGNED_BYTE, true, 8, 0);
    attr(L.stroke, s.colour, 4, gl.UNSIGNED_BYTE, true, 8, 4);
    attr(L.kind, s.kind, 1, gl.UNSIGNED_BYTE, false, 1, 0);
    attr(L.len, this.lenBuf, 1, gl.FLOAT, false, 4, 0);
    if (lift) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bodyIndex);
      gl.drawElementsInstanced(gl.TRIANGLES, BODY_INDEX.length, gl.UNSIGNED_SHORT, 0, s.n);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
      gl.disable(gl.DEPTH_TEST);
    } else gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (SHAPE_SEGS + 1), s.n);
    for (const l of [L.pos, ...L.stops, L.fill, L.stroke, L.kind, L.len]) { gl.vertexAttribDivisor(l, 0); gl.disableVertexAttribArray(l); }
  }

  // New stops made in this frame by buses and streetcars: a pulse each, timed to when the drawn vehicle pulls in.
  addPulses(t) {
    const now = performance.now() - this.epoch;
    this.pulses = this.pulses.filter((p) => p.at + PULSE_MS > now);
    const seen = new Set();
    const W = this.pathWidth;
    for (let i = 0; i < t.n; i++) {
      if (this.lineKind[t.lines[i]] < 2) continue; // trains keep to the timetable: every stop
      const o = VEHICLE_FLOATS * i;
      const row = t.pos[o];
      for (let s = 0; s < MAX_PIECES; s++) {
        const from = t.pos[o + 4 + 4 * s];
        if (from > 1) break;
        const m = t.pos[o + 5 + 4 * s];
        if (m < 0 || t.pos[o + 6 + 4 * s] || t.pos[o + 7 + 4 * s]) continue; // moving, or standing at a red light
        const next = s + 1 < MAX_PIECES ? t.pos[o + 8 + 4 * s] : 2;
        const to = next > 1 ? 1 : next;
        const key = `${row}:${Math.round(m)}`;
        if (to >= 1) seen.add(key);
        if (from <= 0 && this.pulsedLast.has(key)) continue; // pulled in last frame
        const j = Math.min(W - 2, Math.max(0, Math.floor(m / this.pathStep)));
        const f = Math.min(1, Math.max(0, m / this.pathStep - j));
        const a = 2 * (row * W + j);
        const x = this.pathData[a] + (this.pathData[a + 2] - this.pathData[a]) * f;
        const y = this.pathData[a + 1] + (this.pathData[a + 3] - this.pathData[a + 1]) * f;
        this.pulses.push({ x, y, at: now + from * this.frameMs, rgb: this.lineRGB[t.lines[i]] });
      }
    }
    this.pulsedLast = seen;
    if (this.pulses.length > 4000) this.pulses.splice(0, this.pulses.length - 4000);
    const data = new Float32Array(6 * this.pulses.length);
    this.pulses.forEach((p, k) => data.set([p.x, p.y, p.at, p.rgb[0] / 255, p.rgb[1] / 255, p.rgb[2] / 255], 6 * k));
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pulseBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.pulseN = this.pulses.length;
  }

  drawPulses(u, z, dpr) {
    const gl = this.gl;
    gl.useProgram(this.pulseProgram);
    gl.uniformMatrix4fv(this.ploc.u_matrix, false, u);
    gl.uniform1f(this.ploc.u_now, performance.now() - this.epoch);
    gl.uniform1f(this.ploc.u_r0, ramp([[13, 2], [17, 5]], z) * dpr);
    gl.uniform1f(this.ploc.u_grow, ramp([[13, 7], [17, 16]], z) * dpr);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pulseBuf);
    gl.enableVertexAttribArray(this.ploc.a_pos);
    gl.vertexAttribPointer(this.ploc.a_pos, 2, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(this.ploc.a_start);
    gl.vertexAttribPointer(this.ploc.a_start, 1, gl.FLOAT, false, 24, 8);
    gl.enableVertexAttribArray(this.ploc.a_colour);
    gl.vertexAttribPointer(this.ploc.a_colour, 3, gl.FLOAT, false, 24, 12);
    gl.drawArrays(gl.POINTS, 0, this.pulseN);
    gl.disableVertexAttribArray(this.ploc.a_start);
    gl.disableVertexAttribArray(this.ploc.a_colour);
  }

  drawSignals(u, z, dpr, f) {
    const gl = this.gl;
    const [a, b] = this.clock;
    const secs = (this.cars.lightTime() ?? (a + (b - a) * f) * 60) % 1200; // (the cars stop at the lights shown)
    const px = ramp([[15, 4], [18, 9]], z); // CSS px from the middle at least
    gl.useProgram(this.signalProgram);
    gl.uniformMatrix4fv(this.sloc.u_matrix, false, u);
    gl.uniform1f(this.sloc.u_t, secs);
    gl.uniform1f(this.sloc.u_off, px / (512 * 2 ** z));
    gl.uniform1f(this.sloc.u_m, 1 / 28.99e6); // (Mercator units a metre here)
    gl.uniform1f(this.sloc.u_side, sideFade(z) * 28.99e6);
    gl.uniform1f(this.sloc.u_r, ramp([[15, 2], [18, 4.5]], z) * dpr);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.signals.pos);
    gl.enableVertexAttribArray(this.sloc.a_pos);
    gl.vertexAttribPointer(this.sloc.a_pos, 4, gl.FLOAT, false, 16, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.signals.time);
    gl.enableVertexAttribArray(this.sloc.a_time);
    gl.vertexAttribPointer(this.sloc.a_time, 4, gl.FLOAT, false, 16, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.signals.geo);
    gl.enableVertexAttribArray(this.sloc.a_geo);
    gl.vertexAttribPointer(this.sloc.a_geo, 2, gl.FLOAT, false, 8, 0);
    gl.drawArrays(gl.POINTS, 0, this.signals.n);
    gl.disableVertexAttribArray(this.sloc.a_time);
    gl.disableVertexAttribArray(this.sloc.a_geo);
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
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.sideTex);
    gl.uniform1i(this.loc.sides, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    gl.uniform1i(this.loc.heights, 2);
    gl.uniform1f(this.loc.up, this.upOf(z));
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(this.loc.sideM, sideFade(z));
    gl.uniform1f(this.loc.step, this.pathStep);
    gl.uniform2f(this.loc.view, this.canvas.width, this.canvas.height);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.cars.draw(u, z, dpr, { moving: this.moving, speed: this.speed, clock: this.clock[0] + (this.clock[1] - this.clock[0]) * f, f, up: this.upOf(z), anchor: this.anchor });
    this.hangBack();
    if (this.signals.n && z >= SIGNAL_ZOOM) this.drawSignals(u, z, dpr, f);
    if (this.pulseN && z >= PULSE_ZOOM) this.drawPulses(u, z, dpr);
    gl.useProgram(this.program);
    for (const key of ['people', 'trains']) {
      const s = this.sets[key];
      if (!s.n) continue;
      if (key === 'trains' && z >= SHAPE_ZOOM) { this.drawShapes(u, z, dpr, f); continue; }
      gl.uniform1i(this.loc.onPath, key === 'trains' ? 1 : 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, s.pos);
      gl.enableVertexAttribArray(this.loc.pos);
      if (key === 'trains') { // VEHICLE_FLOATS a vehicle (sim/worker.js): a_pos, then the stops
        gl.vertexAttribPointer(this.loc.pos, 4, gl.FLOAT, false, 4 * VEHICLE_FLOATS, 0);
        this.loc.stops.forEach((l, k) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 4, gl.FLOAT, false, 4 * VEHICLE_FLOATS, 16 * (k + 1)); });
      } else { // 10 floats a person: a_pos, the part of the frame and the offset at its start (a_s0), at its end (a_s1.xy)
        gl.vertexAttribPointer(this.loc.pos, 4, gl.FLOAT, false, 40, 0);
        this.loc.stops.forEach((l, k) => {
          if (k > 1) { gl.disableVertexAttribArray(l); return; }
          gl.enableVertexAttribArray(l);
          gl.vertexAttribPointer(l, k ? 2 : 4, gl.FLOAT, false, 40, k ? 32 : 16);
        });
      }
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

// Vehicles move onto their own side (sides, worker.js servicePaths) as the lanes and tracks come in (lanes.js): Mercator
// units a metre, times how far in.
const ease = (x) => { const f = Math.min(1, Math.max(0, x)); return f * f * (3 - 2 * f); };
const sideFade = (z) => ease(z - 15.5) / 28.99e6;

export function program(gl, vs, fs) {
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
