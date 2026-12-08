// Two-input transitions ported from GL Transitions (gl-transitions.com, MIT; Page Curl BSD 3-Clause, HP), each over
// the picture going out (`orig`) with the one coming in as `other` (`PassUse.with`). The glue below gives them GL
// Transitions' spec: `progress`, `ratio`, uv with y up, straight colours in and out.
// params: p (0–1), strength, direction x, direction y, colour r, g, b, a (straight), envelope, jump, seed, then each
// transition's own settings from 11 (0: its default).

const GL_PI = 3.141592653589793;
const GL_TAU = 6.283185307179586;

fn gl_progress() -> f32 {
  return clamp(param(0u), 0.0, 1.0);
}

fn gl_ratio() -> f32 {
  let s = target_size();
  return s.x / s.y;
}

// A transition's own setting `i`, `d` when unset.
fn gl_param(i: u32, d: f32) -> f32 {
  let x = param(11u + i);
  return select(x, d, x == 0.0);
}

fn gl_color() -> vec4<f32> {
  return vec4(param(4u), param(5u), param(6u), param(7u));
}

fn gl_straight(c: vec4<f32>) -> vec4<f32> {
  return select(vec4(0.0), vec4(c.rgb / c.a, c.a), c.a > 0.0);
}

fn gl_from(g: vec2<f32>) -> vec4<f32> {
  return gl_straight(textureSampleLevel(orig, samp, vec2(g.x, 1.0 - g.y), 0.0));
}

fn gl_to(g: vec2<f32>) -> vec4<f32> {
  return gl_straight(textureSampleLevel(other, samp, vec2(g.x, 1.0 - g.y), 0.0));
}

fn gl_uv(v: VOut) -> vec2<f32> {
  return vec2(v.uv.x, 1.0 - v.uv.y);
}

fn gl_out(c: vec4<f32>) -> vec4<f32> {
  let a = clamp(c.a, 0.0, 1.0);
  return vec4(clamp(c.rgb, vec3(0.0), vec3(1.0)) * a, a);
}

// GLSL's mod: the remainder with the sign of y.
fn gl_mod(x: f32, y: f32) -> f32 {
  return x - y * floor(x / y);
}

fn gl_mod2(x: vec2<f32>, y: f32) -> vec2<f32> {
  return x - y * floor(x / y);
}

fn gl_premul(c: vec4<f32>) -> vec4<f32> {
  return vec4(c.rgb * c.a, c.a);
}

// ---- Cube (gre): the two pictures are faces of a box turning a quarter turn, over a reflective floor.
// params: perspective (0.7), pull back (0.3), reflection (0.4), float above the floor (3), shading (0.5)

fn cube_hit(eye: vec3<f32>, dir: vec3<f32>, w: f32, c: f32, s: f32) -> vec4<f32> {
  let pivot = vec2(0.5 * w);
  let e = eye.xz - pivot;
  let o = vec2(e.x * c + e.y * s, -e.x * s + e.y * c) + pivot;
  let d = vec2(dir.x * c + dir.z * s, -dir.x * s + dir.z * c);
  let inv = 1.0 / vec2(select(max(d.x, 1e-6), min(d.x, -1e-6), d.x < 0.0), select(max(d.y, 1e-6), min(d.y, -1e-6), d.y < 0.0));
  let t0 = (vec2(0.0) - o) * inv;
  let t1 = (vec2(w) - o) * inv;
  let tn = min(t0, t1);
  let tf = max(t0, t1);
  let tin = max(tn.x, tn.y);
  if (tin <= 0.0 || tin > min(tf.x, tf.y)) {
    return vec4(-1.0);
  }
  let hit = o + tin * d;
  let y = eye.y + tin * dir.y;
  if (y < 0.0 || y > 1.0) {
    return vec4(-1.0);
  }
  if (tn.y >= tn.x) {
    if (d.y <= 0.0) {
      return vec4(-1.0);
    }
    return vec4(tin, hit.x / w, y, 0.0);
  }
  if (d.x <= 0.0) {
    return vec4(-1.0);
  }
  return vec4(tin, 1.0 - hit.y / w, y, 1.0);
}

fn gl_cube(uv: vec2<f32>) -> vec4<f32> {
  let persp = gl_param(0u, 0.7);
  let unzoom = gl_param(1u, 0.3);
  let reflection = gl_param(2u, 0.4);
  let floating = gl_param(3u, 3.0);
  let shading = gl_param(4u, 0.5);
  let progress = gl_progress();
  let w = gl_ratio();
  let turn = progress * progress * (3.0 - 2.0 * progress);
  let a = 0.5 * GL_PI * turn;
  var c = cos(a);
  var s = sin(a);
  if (progress >= 1.0) {
    c = 0.0;
    s = 1.0;
  }
  let motion = sin(GL_PI * progress);
  let zoom = 1.0 + max(unzoom, 0.0) * motion;
  let dist = 0.8 * max(w, 1.0) / clamp(persp, 0.01, 1.0);
  let eye = vec3(0.5 * w, 0.5, -dist);
  let sp = (uv - 0.5) * zoom + 0.5;
  let dir = vec3(sp.x * w, sp.y, 0.0) - eye;
  let px = 0.002 * zoom * min(10.0 * motion, 1.0);
  let shade0 = 1.0 - shading * (1.0 - c);
  let shade1 = 1.0 - shading * (1.0 - s);

  var front = vec4(0.0);
  let b = cube_hit(eye, dir, w, c, s);
  if (b.x > 0.0) {
    let img = select(gl_to(vec2(b.y, b.z)), gl_from(vec2(b.y, b.z)), b.w < 0.5);
    let shade = select(shade1, shade0, b.w < 0.5);
    var m = 1.0;
    if (px > 0.0) {
      let e = px * b.x;
      let n = select(vec3(-c, 0.0, -s), vec3(s, 0.0, -c), b.w < 0.5);
      let fore = max(abs(dot(n, normalize(dir))), 0.05);
      let edge = select(b.y, 1.0 - b.y, b.w < 0.5);
      m = clamp(min(b.z, 1.0 - b.z) / e, 0.0, 1.0) * clamp(edge * w * fore / e, 0.0, 1.0);
    }
    if (m >= 1.0 && img.a >= 1.0) {
      return vec4(img.rgb * shade, img.a);
    }
    front = vec4(img.rgb * shade * img.a, img.a) * m;
  }

  var ground = vec4(0.0);
  let h = 0.005 * max(floating, 0.0);
  if (dir.y < 0.0 && motion > 0.0) {
    let tf = -(eye.y + h) / dir.y;
    let f = eye + tf * dir;
    let meye = vec3(eye.x, -2.0 * h - eye.y, eye.z);
    let mdir = vec3(dir.x, -dir.y, dir.z);
    let r = cube_hit(meye, mdir, w, c, s);
    if (r.x > 0.0) {
      let img = select(gl_to(vec2(r.y, r.z)), gl_from(vec2(r.y, r.z)), r.w < 0.5);
      let k = clamp(reflection, 0.0, 1.0) * (1.0 - r.z) * (1.0 - r.z);
      ground = vec4(img.rgb * select(shade1, shade0, r.w < 0.5) * img.a, img.a) * k;
    }
    let q = f.xz - vec2(0.5 * w);
    let l = vec2(q.x * c + q.y * s, -q.x * s + q.y * c);
    let soft = 0.03 + 1.5 * h;
    var sh = shading * 0.7 * exp(-length(max(abs(l) - vec2(0.5 * w), vec2(0.0))) / soft);
    let bl = l + vec2(0.5 * w);
    sh *= select(gl_to(vec2(clamp(1.0 - bl.y / w, 0.0, 1.0), 0.0)).a, gl_from(vec2(clamp(bl.x / w, 0.0, 1.0), 0.0)).a, l.y < l.x);
    ground = ground * (1.0 - sh) + vec4(0.0, 0.0, 0.0, sh);
    ground *= min(6.0 * motion, 1.0);
  }
  let color = front + ground * (1.0 - front.a);
  return gl_straight(color);
}

@fragment
fn fs_gl_cube(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_cube(gl_uv(v)));
}

// ---- Inside Cube (gre): the camera inside a cube turns from the wall in front to the next one.
// Direction: the side the next shot comes from. Colour: the cube's other faces.
// params: field of view in degrees (90), shading (0.6)

fn inside_corner(dist: f32, size: f32) -> f32 {
  let k = 1.0 - smoothstep(0.0, size, dist);
  return k * k;
}

fn inside_wall(l: vec2<f32>, incoming: bool, vertical: bool, s: f32) -> vec4<f32> {
  let h = vec2(l.x * s, l.y);
  let p = select(h, h.yx, vertical);
  let st = clamp(p / vec2(gl_ratio(), 1.0) + 0.5, vec2(0.0), vec2(1.0));
  return gl_premul(select(gl_from(st), gl_to(st), incoming));
}

fn gl_inside_cube(uv: vec2<f32>) -> vec4<f32> {
  let fov = gl_param(0u, 90.0);
  let shading = gl_param(1u, 0.6);
  let ratio = gl_ratio();
  // Beacon's direction is where the picture moves (y down); the turn goes the other way, GL's y up.
  let direction = vec2(-param(2u), param(3u));
  let vertical = abs(direction.y) > abs(direction.x);
  let s = select(1.0, -1.0, select(direction.x, direction.y, vertical) < 0.0);
  let p = (uv - 0.5) * vec2(ratio, 1.0);
  var q = select(p, p.yx, vertical);
  q.x *= s;
  let A = select(0.5 * ratio, 0.5, vertical);
  let B = select(0.5, 0.5 * ratio, vertical);
  let F = A / tan(radians(clamp(fov, 55.0, 170.0)) * 0.5);
  let e = smoothstep(0.0, 1.0, gl_progress());
  let th = 0.5 * GL_PI * e;
  let c = cos(th);
  let sn = sin(th);
  let amount = max(sin(GL_PI * e), 0.0);
  let aa = 0.002 * min(1.0, 40.0 * amount) + 1e-6;
  let shadow = shading * min(1.0, 4.0 * amount);
  let cam = (A - F) * e * vec2(1.0, -1.0);
  let d = vec2(q.x * c + F * sn, F * c - q.x * sn);
  let P = vec2(A, F) - cam;
  let sc = F * (P.x * c - P.y * sn) / max(P.x * sn + P.y * c, 1e-6);
  let tf = select(1e6, (F - cam.y) / d.y, d.y > 1e-6);
  let af = cam.x + tf * d.x;
  let lf = vec2(af, q.y * tf);
  let ti = select(1e6, (A - cam.x) / d.x, d.x > 1e-6);
  let ai = (F - A) - (cam.y + ti * d.y);
  let li = vec2(ai, q.y * ti);
  let size = 0.8 * min(A, B);
  let edgeF = inside_corner(A - af, size) + 0.5 * inside_corner(B - abs(lf.y), size);
  let edgeI = inside_corner(ai + A, size) + 0.5 * inside_corner(B - abs(li.y), size);
  let shadeF = (1.0 - shading * 0.8 * (1.0 - c)) * (1.0 - 0.7 * shadow * min(edgeF, 1.0));
  let shadeI = (1.0 - shading * 0.8 * (1.0 - sn)) * (1.0 - 0.7 * shadow * min(edgeI, 1.0));
  let wF = clamp(0.5 + (sc - q.x) / aa, 0.0, 1.0);
  let covF = wF * clamp(0.5 + (B / tf - abs(q.y)) / aa, 0.0, 1.0) * clamp(0.5 + (af + A) * d.y / (tf * F * aa), 0.0, 1.0);
  let covI = (1.0 - wF) * clamp(0.5 + (B / ti - abs(q.y)) / aa, 0.0, 1.0) * clamp(0.5 + (A - ai) * d.x / (ti * F * aa), 0.0, 1.0);
  var colF = select(vec4(0.0), inside_wall(lf, false, vertical, s), covF > 0.0);
  var colI = select(vec4(0.0), inside_wall(li, true, vertical, s), covI > 0.0);
  colF = vec4(colF.rgb * shadeF, colF.a);
  colI = vec4(colI.rgb * shadeI, colI.a);
  var bg = gl_premul(gl_color());
  let cov = covF + covI;
  if (cov < 1.0) {
    let tb = min(B / max(abs(q.y), 1e-6), min(tf, ti));
    let fl = cam + tb * d;
    let edgeB = inside_corner(F - fl.y, size) + inside_corner(A - fl.x, size);
    bg = vec4(bg.rgb * (1.0 - 0.5 * shadow * min(edgeB, 1.0)), bg.a);
  }
  return gl_straight(colF * covF + colI * covI + bg * (1.0 - cov));
}

@fragment
fn fs_gl_inside_cube(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_inside_cube(gl_uv(v)));
}

// ---- Page Curl: InvertedPageCurl, Copyright (c) 2010 Hewlett-Packard Development Company, L.P. All rights
// reserved. Redistribution and use in source and binary forms, with or without modification, are permitted provided
// that the following conditions are met: redistributions of source code must retain the above copyright notice, this
// list of conditions and the following disclaimer; redistributions in binary form must reproduce the above copyright
// notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided
// with the distribution; neither the name of Hewlett-Packard nor the names of its contributors may be used to endorse
// or promote products derived from this software without specific prior written permission. THIS SOFTWARE IS
// PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
// LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO
// EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY,
// OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
// DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
// STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
// EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

const CURL_SCALE = 512.0;
const CURL_SHARPNESS = 3.0;
const CURL_RADIUS = 0.15915494309189535;
var<private> curl_amount: f32;
var<private> curl_angle: f32;

fn curl_hit(hit_angle: f32, point: vec3<f32>, rr: mat3x3<f32>) -> vec3<f32> {
  var p = point;
  p.y = hit_angle / (2.0 * GL_PI);
  return rr * p;
}

fn curl_aa(color1: vec4<f32>, color2: vec4<f32>, dist: f32) -> vec4<f32> {
  let d = dist * CURL_SCALE;
  if (d < 0.0) {
    return color2;
  }
  if (d > 2.0) {
    return color1;
  }
  let dd = pow(1.0 - d / 2.0, CURL_SHARPNESS);
  return (color2 - color1) * dd + color1;
}

fn curl_edge(point: vec3<f32>) -> f32 {
  var dx = abs(select(point.x, 1.0 - point.x, point.x > 0.5));
  var dy = abs(select(point.y, 1.0 - point.y, point.y > 0.5));
  if (point.x < 0.0) { dx = -point.x; }
  if (point.x > 1.0) { dx = point.x - 1.0; }
  if (point.y < 0.0) { dy = -point.y; }
  if (point.y > 1.0) { dy = point.y - 1.0; }
  if ((point.x < 0.0 || point.x > 1.0) && (point.y < 0.0 || point.y > 1.0)) {
    return sqrt(dx * dx + dy * dy);
  }
  return min(dx, dy);
}

fn curl_see_through(yc: f32, p: vec2<f32>, rot: mat3x3<f32>, rr: mat3x3<f32>) -> vec4<f32> {
  let hit_angle = GL_PI - (acos(clamp(yc / CURL_RADIUS, -1.0, 1.0)) - curl_angle);
  let point = curl_hit(hit_angle, rot * vec3(p, 1.0), rr);
  if (yc <= 0.0 && (point.x < 0.0 || point.y < 0.0 || point.x > 1.0 || point.y > 1.0)) {
    return gl_to(p);
  }
  if (yc > 0.0) {
    return gl_from(p);
  }
  return curl_aa(gl_from(point.xy), vec4(0.0), curl_edge(point));
}

fn curl_see_through_shadow(yc: f32, p: vec2<f32>, point: vec3<f32>, rot: mat3x3<f32>, rr: mat3x3<f32>) -> vec4<f32> {
  var shadow = (1.0 - curl_edge(point) * 30.0) / 3.0;
  shadow = select(shadow * curl_amount, 0.0, shadow < 0.0);
  let c = curl_see_through(yc, p, rot, rr);
  return vec4(c.rgb - shadow, c.a);
}

fn curl_backside(yc: f32, point: vec3<f32>) -> vec4<f32> {
  let color = gl_from(point.xy);
  var gray = (color.r + color.b + color.g) / 15.0;
  gray += 0.8 * (pow(max(0.0, 1.0 - abs(yc / CURL_RADIUS)), 0.2) / 2.0 + 0.5);
  return vec4(vec3(gray), color.a);
}

fn curl_behind(p: vec2<f32>, yc0: f32, point0: vec3<f32>, rr: mat3x3<f32>) -> vec4<f32> {
  let yc = -CURL_RADIUS - CURL_RADIUS - yc0;
  let hit_angle = (acos(clamp(yc / CURL_RADIUS, -1.0, 1.0)) + curl_angle) - GL_PI;
  let point = curl_hit(hit_angle, point0, rr);
  var shado = 0.0;
  if (yc < 0.0 && point.x >= 0.0 && point.y >= 0.0 && point.x <= 1.0 && point.y <= 1.0 && (hit_angle < GL_PI || curl_amount > 0.5)) {
    let dx = point.x - 0.5;
    let dy = point.y - 0.5;
    shado = 1.0 - sqrt(dx * dx + dy * dy) / 0.71;
    let nyc = -yc / CURL_RADIUS;
    shado *= nyc * nyc * nyc * 0.5;
  }
  let to = gl_to(p);
  return vec4(to.rgb - shado, to.a);
}

fn gl_page_curl(p: vec2<f32>) -> vec4<f32> {
  curl_amount = gl_progress() * 1.9 - 0.4;
  curl_angle = 2.0 * GL_PI * curl_amount;
  let angle = 100.0 * GL_PI / 180.0;
  var c = cos(-angle);
  var s = sin(-angle);
  let rot = mat3x3<f32>(c, s, 0.0, -s, c, 0.0, -0.801, 0.89, 1.0);
  c = cos(angle);
  s = sin(angle);
  let rr = mat3x3<f32>(c, s, 0.0, -s, c, 0.0, 0.985, 0.985, 1.0);
  var point = rot * vec3(p, 1.0);
  let yc = point.y - curl_amount;
  if (yc < -CURL_RADIUS) {
    return curl_behind(p, yc, point, rr);
  }
  if (yc > CURL_RADIUS) {
    return gl_from(p);
  }
  let hit_angle = (acos(clamp(yc / CURL_RADIUS, -1.0, 1.0)) + curl_angle) - GL_PI;
  let hit_mod = gl_mod(hit_angle, 2.0 * GL_PI);
  if ((hit_mod > GL_PI && curl_amount < 0.5) || (hit_mod > GL_PI / 2.0 && curl_amount < 0.0)) {
    return curl_see_through(yc, p, rot, rr);
  }
  point = curl_hit(hit_angle, point, rr);
  if (point.x < 0.0 || point.y < 0.0 || point.x > 1.0 || point.y > 1.0) {
    return curl_see_through_shadow(yc, p, point, rot, rr);
  }
  var color = curl_backside(yc, point);
  var other_color: vec4<f32>;
  if (yc < 0.0) {
    let dx2 = point.x - 0.5;
    let dy2 = point.y - 0.5;
    var shado = 1.0 - sqrt(dx2 * dx2 + dy2 * dy2) / 0.71;
    let nyc2 = -yc / CURL_RADIUS;
    shado *= nyc2 * nyc2 * nyc2 * 0.5;
    other_color = vec4(0.0, 0.0, 0.0, shado * gl_to(p).a);
  } else {
    other_color = gl_from(p);
  }
  color = curl_aa(color, other_color, CURL_RADIUS - abs(yc));
  let cl = curl_see_through_shadow(yc, p, point, rot, rr);
  return curl_aa(color, cl, curl_edge(point));
}

@fragment
fn fs_gl_page_curl(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_page_curl(gl_uv(v)));
}

// ---- Doorway (gre): the picture opens like double doors toward the viewer, the next coming forward behind them.
// params: reflection (0.4), perspective (0.4), depth (3)

fn door_leaf(x: f32, w: f32, eye: f32, a: f32) -> vec2<f32> {
  let c = cos(a);
  let s = sin(a);
  let t = (eye * c - 0.5 * w * s) / (s * (x - 0.5 * w) + eye * c);
  let hit = vec2(0.5 * w + t * (x - 0.5 * w), eye * (t - 1.0));
  return vec2(t, hit.x * c - hit.y * s);
}

fn door_project(p: vec2<f32>, w: f32, eye: f32) -> f32 {
  return 0.5 * w + (p.x - 0.5 * w) * eye / (eye + p.y);
}

fn door_ease(t: f32) -> f32 {
  return select(1.0 - 4.0 * (1.0 - t) * (1.0 - t) * (1.0 - t), 4.0 * t * t * t, t < 0.5);
}

fn door_room(uv: vec2<f32>, x: f32, edgeL: f32, edgeR: f32, close: f32, dolly: f32) -> vec4<f32> {
  let reflection = gl_param(0u, 0.4);
  let size = mix(max(gl_param(2u, 3.0), 1.0), 1.0, dolly);
  let p = (uv - 0.5) * size + 0.5;
  let soft = 0.004 * (size - 1.0) + 1e-6;
  let m = smoothstep(vec2(-soft), vec2(soft), p) * smoothstep(vec2(-soft), vec2(soft), 1.0 - p);
  var c = gl_to(clamp(p, vec2(0.0), vec2(1.0))) * (m.x * m.y);
  if (p.y < 0.0) {
    let r = vec2(p.x, -1.2 * p.y - 0.02);
    let f = reflection * (1.0 - r.y) * m.x * smoothstep(0.0, 0.01, r.y);
    c += gl_to(clamp(r, vec2(0.0), vec2(1.0))) * f * (1.0 - m.y);
  }
  let wl = 0.03 + 0.12 * close;
  let shadow = (1.0 - smoothstep(0.0, wl, x - edgeL)) + (1.0 - smoothstep(0.0, wl, edgeR - x));
  let light = (1.0 + 0.6 * close * close) * (1.0 - 0.7 * close * min(shadow, 1.0));
  return vec4(min(c.rgb * light, vec3(c.a)), c.a);
}

fn gl_doorway(uv: vec2<f32>) -> vec4<f32> {
  let perspective = gl_param(1u, 0.4);
  let progress = gl_progress();
  let w = gl_ratio();
  let x = uv.x * w;
  let eye = max(w, 1.0) * (0.5 + 0.2 / max(perspective, 0.01));
  let swing = progress * progress * (3.0 - 2.0 * progress);
  let a = min(atan(2.0 * eye / w) + 0.1, 0.5 * GL_PI) * swing;
  let dolly = mix(door_ease(progress), progress, 0.3);
  let hw = 0.5 * w;
  let front = hw * vec2(cos(a), -sin(a));
  let thick = 0.02 * w * (1.0 - smoothstep(0.8, 1.0, swing));
  let edgeL = door_project(front, w, eye);
  let backL = door_project(front + thick * vec2(sin(a), cos(a)), w, eye);
  let close = 1.0 - swing;
  let back = door_room(uv, x, backL, w - backL, close, dolly);
  let left = x < hw;
  let lx = select(w - x, x, left);
  let hit = door_leaf(lx, w, eye, a);
  let s = clamp(hit.y, 0.0, hw);
  let vv = 0.5 + (uv.y - 0.5) * hit.x;
  var leaf = gl_from(clamp(vec2(select(1.0 - s / w, s / w, left), vv), vec2(0.0), vec2(1.0)));
  leaf = vec4(leaf.rgb * (1.0 - 0.5 * (1.0 - cos(a)) - 0.25 * sin(a) * (s / hw)), leaf.a);
  var side = gl_from(clamp(vec2(select(0.501, 0.499, left), vv), vec2(0.0), vec2(1.0)));
  side = vec4(min(side.rgb * 1.5, vec3(side.a)), side.a);
  let aa = 0.003 * min(1.0, 20.0 * min(a, close)) + 1e-6;
  let c = mix(back, side, smoothstep(-aa, aa, backL - lx));
  return mix(c, leaf, smoothstep(-aa, aa, edgeL - lx));
}

@fragment
fn fs_gl_doorway(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_doorway(gl_uv(v)));
}

// ---- Swap (gre): the two pictures swap places in 3D over a reflective floor.
// params: reflection (0.4), perspective (0.2), depth (3)

fn swap_in(p: vec2<f32>) -> bool {
  return all(vec2(0.0) < p) && all(p < vec2(1.0));
}

fn swap_project(p: vec2<f32>) -> vec2<f32> {
  return p * vec2(1.0, -1.2) + vec2(0.0, -0.02);
}

fn gl_swap(p: vec2<f32>) -> vec4<f32> {
  let reflection = gl_param(0u, 0.4);
  let perspective = gl_param(1u, 0.2);
  let depth = gl_param(2u, 3.0);
  let progress = gl_progress();
  var size = mix(1.0, depth, progress);
  var persp = perspective * progress;
  let pfr = (p + vec2(0.0, -0.5)) * vec2(size / (1.0 - perspective * progress), size / (1.0 - size * persp * p.x)) + vec2(0.0, 0.5);
  size = mix(1.0, depth, 1.0 - progress);
  persp = perspective * (1.0 - progress);
  let pto = (p + vec2(-1.0, -0.5)) * vec2(size / (1.0 - perspective * (1.0 - progress)), size / (1.0 - size * persp * (0.5 - p.x))) + vec2(1.0, 0.5);
  if (progress < 0.5) {
    if (swap_in(pfr)) {
      return gl_from(pfr);
    }
    if (swap_in(pto)) {
      return gl_to(pto);
    }
  }
  if (swap_in(pto)) {
    return gl_to(pto);
  }
  if (swap_in(pfr)) {
    return gl_from(pfr);
  }
  var c = vec4(0.0);
  let rf = swap_project(pfr);
  if (swap_in(rf)) {
    c += gl_from(rf) * reflection * (1.0 - rf.y);
  }
  let rt = swap_project(pto);
  if (swap_in(rt)) {
    c += gl_to(rt) * reflection * (1.0 - rt.y);
  }
  return c;
}

@fragment
fn fs_gl_swap(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_swap(gl_uv(v)));
}

// ---- Ripple (gre): ripples spread from the middle while crossfading. params: frequency (100), speed (50)

fn gl_ripple(uv: vec2<f32>) -> vec4<f32> {
  let amplitude = gl_param(0u, 100.0);
  let speed = gl_param(1u, 50.0);
  let progress = gl_progress();
  let dir = uv - vec2(0.5);
  let dist = length(dir);
  let offset = dir * (sin(progress * dist * amplitude - progress * speed) + 0.5) / 30.0 * progress;
  return mix(gl_from(uv + offset), gl_to(uv), smoothstep(0.2, 1.0, progress));
}

@fragment
fn fs_gl_ripple(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_ripple(gl_uv(v)));
}

// ---- Water Drop (Paweł Płóciennik): a drop falls into the picture like still water, the next one inside the ripple.
// params: frequency (30), speed (30), where across (0.5), where up (0.5), bend (0.015), glints (0.5)

fn drop_mirror(v: vec2<f32>) -> vec2<f32> {
  return 1.0 - abs(1.0 - gl_mod2(v, 2.0));
}

fn drop_wave(s: f32, k: f32, lambda: f32, t: f32, speed: f32) -> f32 {
  let env = smoothstep(-0.3 * lambda, 0.6 * lambda, s) * exp(-s / (3.5 * lambda));
  return env * sin(k * s + speed * t);
}

fn gl_water_drop(uv: vec2<f32>) -> vec4<f32> {
  let amplitude = gl_param(0u, 30.0);
  let speed = gl_param(1u, 30.0);
  let center = vec2(gl_param(2u, 0.5), gl_param(3u, 0.5));
  let refraction = gl_param(4u, 0.015);
  let highlight = gl_param(5u, 0.5);
  let ratio = gl_ratio();
  let k = 2.0 * max(amplitude, 1.0);
  let lambda = GL_TAU / k;
  let q = (uv - center) * vec2(ratio, 1.0);
  let r = length(q);
  let dir = select(vec2(0.0), q / r, r > 0.0);
  let far = max(center, 1.0 - center) * vec2(ratio, 1.0);
  let R = length(far);
  let edge = 0.35 * lambda;
  let soft = 0.1 * lambda;
  let t = gl_progress();
  let e = mix(t, 1.0 - (1.0 - t) * (1.0 - t), 0.4);
  let front = mix(-0.3 * lambda, R + edge + soft + 0.01, e);
  let s = front - r;
  var calm = 1.0 - smoothstep(0.55, 1.0, t);
  calm *= calm;
  let d = 0.02 * lambda;
  let r0 = max(r - d, 0.0);
  let slope = calm * (drop_wave(front - r - d, k, lambda, t, speed) - drop_wave(front - r0, k, lambda, t, speed)) / ((r + d - r0) * k);
  let offset = dir * slope * refraction / vec2(ratio, 1.0);
  let ca = gl_from(drop_mirror(uv - offset));
  let cb = gl_to(drop_mirror(uv - offset));
  let m = smoothstep(edge - soft, edge + soft, s);
  var c = mix(gl_premul(ca), gl_premul(cb), m);
  let h = calm * drop_wave(s, k, lambda, t, speed);
  let lit = -dot(dir, normalize(vec2(-0.6, 0.8))) * slope;
  let glint = highlight * (0.2 * h + 0.6 * smoothstep(0.2, 0.9, lit) - 0.3 * smoothstep(0.2, 0.9, -lit));
  c = vec4(clamp(c.rgb + glint * c.a, vec3(0.0), vec3(c.a)), c.a);
  return gl_straight(c);
}

@fragment
fn fs_gl_water_drop(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_water_drop(gl_uv(v)));
}

// ---- Swirl (Sergey Kosarevsky): the picture twists into a swirl, dissolving into the next at its peak.
// params: turns (1; negative clockwise), radius in frame heights (0.9), where across (0.5), where up (0.5)

fn gl_swirl(uv: vec2<f32>) -> vec4<f32> {
  let strength = gl_param(0u, 1.0);
  let radius = gl_param(1u, 0.9);
  let center = vec2(gl_param(2u, 0.5), gl_param(3u, 0.5));
  let progress = gl_progress();
  let s = sin(GL_PI * progress);
  let amount = s * s;
  let speed = GL_PI * sin(GL_TAU * progress);
  let reveal = smoothstep(0.3, 0.7, progress);
  let aspect = vec2(gl_ratio(), 1.0);
  var d = (uv - center) * aspect;
  let x = clamp(length(d) / max(radius, 1e-3), 0.0, 1.0);
  let falloff = (1.0 - x) * (1.0 - x);
  let twist = strength * GL_TAU * falloff;
  let angle = twist * amount;
  let spread = clamp(twist * speed * 0.05, -1.2, 1.2);
  d *= 1.0 - 0.12 * amount * falloff;
  var col = vec4(0.0);
  var total = 0.0;
  for (var i = 0; i < 12; i++) {
    let k = f32(i) / 11.0 - 0.5;
    let w = 1.0 - abs(k);
    let a = angle + spread * k;
    let c = cos(a);
    let sn = sin(a);
    let q = drop_mirror(center + vec2(c * d.x - sn * d.y, sn * d.x + c * d.y) / aspect);
    col += mix(gl_from(q), gl_to(q), reveal) * w;
    total += w;
  }
  return col / total;
}

@fragment
fn fs_gl_swirl(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_swirl(gl_uv(v)));
}

// ---- Directional Warp (pschroen): a wipe along the direction with a warped, smeared edge. params: softness (0.1)

fn gl_directional_warp(uv: vec2<f32>) -> vec4<f32> {
  let smoothness = gl_param(0u, 0.1);
  // Beacon's direction (as a wipe's edge moves, y down) in GL's terms (y up); diagonal when none.
  var direction = vec2(-param(2u), param(3u));
  if (all(direction == vec2(0.0))) {
    direction = vec2(-1.0, 1.0);
  }
  var v = normalize(direction);
  v /= abs(v.x) + abs(v.y);
  let d = v.x * 0.5 + v.y * 0.5;
  let m = 1.0 - smoothstep(-smoothness, 0.0, v.x * uv.x + v.y * uv.y - (d - 0.5 + gl_progress() * (1.0 + smoothness)));
  return mix(gl_from((uv - 0.5) * (1.0 - m) + 0.5), gl_to((uv - 0.5) * m + 0.5), m);
}

@fragment
fn fs_gl_directional_warp(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_directional_warp(gl_uv(v)));
}

// ---- Cross Warp (Eke Péter): the picture zooms in while the next zooms out into place, sweeping across.

fn gl_cross_warp(p: vec2<f32>) -> vec4<f32> {
  let x = smoothstep(0.0, 1.0, gl_progress() * 2.0 + p.x - 1.0);
  return mix(gl_from((p - 0.5) * (1.0 - x) + 0.5), gl_to((p - 0.5) * x + 0.5), x);
}

@fragment
fn fs_gl_cross_warp(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_cross_warp(gl_uv(v)));
}

// ---- Morph (paniq): a crossfade in which each picture is pushed about by the other's colours. params: strength (0.1)

fn gl_morph(p: vec2<f32>) -> vec4<f32> {
  let strength = gl_param(0u, 0.1);
  let progress = gl_progress();
  let ca = gl_from(p);
  let cb = gl_to(p);
  let oa = ((ca.rg + ca.b) * 0.5) * 2.0 - 1.0;
  let ob = ((cb.rg + cb.b) * 0.5) * 2.0 - 1.0;
  let oc = mix(oa, ob, 0.5) * strength;
  return mix(gl_from(p + oc * progress), gl_to(p - oc * (1.0 - progress)), progress);
}

@fragment
fn fs_gl_morph(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_morph(gl_uv(v)));
}

// ---- Dreamy (mikolalysenko): a crossfade with a gentle wave.

fn dreamy_offset(progress: f32, x: f32) -> vec2<f32> {
  return vec2(0.0, 0.03 * progress * cos(10.0 * (progress + x)));
}

fn gl_dreamy(p: vec2<f32>) -> vec4<f32> {
  let progress = gl_progress();
  return mix(gl_from(p + dreamy_offset(progress, p.x)), gl_to(p + dreamy_offset(1.0 - progress, p.x)), progress);
}

@fragment
fn fs_gl_dreamy(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_dreamy(gl_uv(v)));
}

// ---- Pixelize (gre): both pictures break into squares, crossfade, then sharpen. params: squares across (20), steps (50)

fn gl_pixelize(uv: vec2<f32>) -> vec4<f32> {
  let squares = gl_param(0u, 20.0);
  let steps = gl_param(1u, 50.0);
  let progress = gl_progress();
  let d = min(progress, 1.0 - progress);
  let dist = select(d, ceil(d * steps) / steps, steps > 0.0);
  let square = 2.0 * dist / vec2(squares);
  let p = select(uv, (floor(uv / square) + 0.5) * square, dist > 0.0);
  return mix(gl_from(p), gl_to(p), progress);
}

@fragment
fn fs_gl_pixelize(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_pixelize(gl_uv(v)));
}

// ---- Mosaic (Xaychru): the view pans over a mosaic of turned tiles of both pictures and settles on the next.

fn mosaic_rand(v: vec2<f32>) -> f32 {
  return fract(sin(dot(v, vec2(12.9898, 78.233))) * 43758.5453);
}

fn mosaic_rotate(v: vec2<f32>, a: f32) -> vec2<f32> {
  // GLSL's mat2(cos, -sin, sin, cos) * v, column-major.
  return vec2(cos(a) * v.x + sin(a) * v.y, -sin(a) * v.x + cos(a) * v.y);
}

fn gl_mosaic(uv: vec2<f32>) -> vec4<f32> {
  let progress = gl_progress();
  let endx = 2.0;
  let endy = -1.0;
  let p = uv - 0.5;
  let rpr = progress * 2.0 - 1.0;
  let z = -(rpr * rpr * 2.0) + 3.0;
  var rp = p * abs(z);
  let ci = -cos(progress * GL_PI) / 2.0 + 0.5;
  rp += mix(vec2(0.5), vec2(endx + 0.5, endy + 0.5), ci * ci);
  var mrp = gl_mod2(rp, 1.0);
  let cell = floor(rp);
  let on_end = cell.x == endx && cell.y == endy;
  if (!on_end) {
    let ang = floor(mosaic_rand(cell) * 4.0) * 0.5 * GL_PI;
    mrp = vec2(0.5) + mosaic_rotate(mrp - vec2(0.5), ang);
  }
  if (on_end || mosaic_rand(cell) > 0.5) {
    return gl_to(mrp);
  }
  return gl_from(mrp);
}

@fragment
fn fs_gl_mosaic(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_mosaic(gl_uv(v)));
}

// ---- Hexagonalize (Fernando Kuteken; hexagon maths from redblobgames.com): both pictures turn into hexagons,
// crossfade, then sharpen. params: steps (50), hexagons across (20)

fn hex_round(h: vec3<f32>) -> vec3<f32> {
  var q = floor(h.x + 0.5);
  var r = floor(h.y + 0.5);
  var s = floor(h.z + 0.5);
  let dq = abs(q - h.x);
  let dr = abs(r - h.y);
  let ds = abs(s - h.z);
  if (dq > dr && dq > ds) {
    q = -r - s;
  } else if (dr > ds) {
    r = -q - s;
  } else {
    s = -q - r;
  }
  return vec3(q, r, -q - r);
}

fn gl_hexagonalize(uv: vec2<f32>) -> vec4<f32> {
  let steps = gl_param(0u, 50.0);
  let across = gl_param(1u, 20.0);
  let progress = gl_progress();
  let ratio = gl_ratio();
  var dist = 2.0 * min(progress, 1.0 - progress);
  dist = select(dist, ceil(dist * steps) / steps, steps > 0.0);
  let size = (sqrt(3.0) / 3.0) * dist / across;
  var point = uv;
  if (dist > 0.0) {
    var pt = vec2(uv.x, uv.y / ratio);
    pt = (pt - 0.5) / size;
    let q = (sqrt(3.0) / 3.0) * pt.x - pt.y / 3.0;
    let r = 2.0 / 3.0 * pt.y;
    let hex = hex_round(vec3(q, r, -q - r));
    let x = (sqrt(3.0) * hex.x + (sqrt(3.0) / 2.0) * hex.y) * size + 0.5;
    let y = (1.5 * hex.y) * size + 0.5;
    point = vec2(x, y * ratio);
  }
  return mix(gl_from(point), gl_to(point), progress);
}

@fragment
fn fs_gl_hexagonalize(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_hexagonalize(gl_uv(v)));
}

// ---- Cross Zoom (rectalogic, after glfx.js's zoom blur): a crossfade through a strong zoom blur. params: blur (0.4)

fn zoom_expo(time: f32) -> f32 {
  if (time == 0.0) {
    return 0.0;
  }
  if (time == 1.0) {
    return 1.0;
  }
  let t = time * 2.0;
  if (t < 1.0) {
    return 0.5 * pow(2.0, 10.0 * (t - 1.0));
  }
  return 0.5 * (-pow(2.0, -10.0 * (t - 1.0)) + 2.0);
}

fn gl_cross_zoom(uv: vec2<f32>) -> vec4<f32> {
  let blur = gl_param(0u, 0.4);
  let progress = gl_progress();
  let center = vec2(0.25 + 0.5 * progress, 0.5);
  let dissolve = zoom_expo(progress);
  let strength = -blur / 2.0 * (cos(GL_PI * progress / 0.5) - 1.0);
  var color = vec4(0.0);
  var total = 0.0;
  let to_center = center - uv;
  let offset = fract(sin(dot(uv, vec2(12.9898, 78.233))) * 43758.5453);
  for (var t = 0.0; t <= 40.0; t += 1.0) {
    let percent = (t + offset) / 40.0;
    let weight = 4.0 * (percent - percent * percent);
    let q = uv + to_center * percent * strength;
    color += mix(gl_from(q), gl_to(q), dissolve) * weight;
    total += weight;
  }
  return color / total;
}

@fragment
fn fs_gl_cross_zoom(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_cross_zoom(gl_uv(v)));
}

// ---- Zoom In Circles (dycm8009): rings of the picture zoom at different speeds before the next shows.

fn circles_zoom(uv: vec2<f32>, amount: f32) -> vec2<f32> {
  return 0.5 + (uv - 0.5) * amount;
}

fn gl_zoom_in_circles(uv0: vec2<f32>) -> vec4<f32> {
  var uv = uv0;
  let progress = gl_progress();
  let r = 2.0 * ((uv - 0.5) * vec2(1.0, 1.0 / gl_ratio()));
  let pro = progress / 0.8;
  var z = pro * 0.2;
  var t = 0.0;
  if (pro > 1.0) {
    z = 0.2 + (pro - 1.0) * 5.0;
    t = clamp((progress - 0.8) / 0.07, 0.0, 1.0);
  }
  let l = length(r);
  if (l < 0.5 + z) {
  } else if (l < 0.8 + z * 1.5) {
    uv = circles_zoom(uv, 1.0 - 0.15 * pro);
    t = t * 0.5;
  } else if (l < 1.2 + z * 2.5) {
    uv = circles_zoom(uv, 1.0 - 0.2 * pro);
    t = t * 0.2;
  } else {
    uv = circles_zoom(uv, 1.0 - 0.25 * pro);
  }
  return mix(gl_from(uv), gl_to(uv), t);
}

@fragment
fn fs_gl_zoom_in_circles(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_zoom_in_circles(gl_uv(v)));
}

// ---- Grid Flip (TimDonselaar): the picture splits into cards that lift and turn over one after another, the next
// shot on their backs. Colour: behind the cards.
// params: columns (4), rows (4), gap open and close time (0.1), gap width (0.05), shuffle (0.1)

fn grid_hash(v: vec2<f32>) -> f32 {
  var v3 = fract(vec3(v.x, v.y, v.x) * 0.1031);
  v3 += dot(v3, v3.yzx + 33.33);
  return fract((v3.x + v3.y) * v3.z);
}

fn grid_ease(t: f32) -> f32 {
  return mix(t, t * t * (3.0 - 2.0 * t), 0.7);
}

fn grid_aa(d: f32, e: f32) -> f32 {
  return clamp(d / max(2.0 * e, 1e-6) + 0.5, 0.0, 1.0);
}

fn grid_shadow(p: vec2<f32>, half_size: vec2<f32>, blur: f32) -> f32 {
  let d = abs(p) - half_size;
  let dist = length(max(d, vec2(0.0))) + min(max(d.x, d.y), 0.0);
  return 1.0 - smoothstep(-blur, blur, dist);
}

fn gl_grid_flip(uv: vec2<f32>) -> vec4<f32> {
  let grid = max(vec2(gl_param(0u, 4.0), gl_param(1u, 4.0)), vec2(1.0));
  let pp0 = clamp(gl_param(2u, 0.1), 0.05, 0.4);
  let divider = gl_param(3u, 0.05);
  let randomness = gl_param(4u, 0.1);
  let light_dir = vec2(-0.45, 0.3);
  let edge = 0.0012;
  let progress = gl_progress();
  let frame = vec2(gl_ratio(), 1.0);
  let tile = frame / grid;
  let cell = clamp(floor(uv * grid), vec2(0.0), grid - 1.0);
  let pos = uv * frame;
  let gap_open = smoothstep(0.0, pp0, progress) * (1.0 - smoothstep(1.0 - pp0, 1.0, progress));
  let min_side = min(tile.x, tile.y);
  let gap = clamp(divider, 0.0, 0.4) * min_side * gap_open;
  let half_tile = 0.5 * tile - gap;
  let eye = 2.2 * max(tile.x, tile.y);
  let pp = 0.6 * pp0;
  let q = clamp((progress - pp) / (1.0 - 2.0 * pp), 0.0, 1.0);
  let stagger = select(0.0, 0.55, grid.x * grid.y > 1.5);
  var c1 = vec4(0.0);
  var c2 = vec4(0.0);
  var m1 = 0.0;
  var m2 = 0.0;
  var z1 = 1e9;
  var z2 = 1e9;
  var rest1 = true;
  var rest2 = true;
  var shadow_bg = 0.0;
  var shadow_flip = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let nc = cell + vec2(f32(i), f32(j));
      if (nc.x < 0.0 || nc.y < 0.0 || nc.x > grid.x - 1.0 || nc.y > grid.y - 1.0) {
        continue;
      }
      let wave = (nc.x + (grid.y - 1.0 - nc.y)) / max(grid.x + grid.y - 2.0, 1.0);
      let order = mix(wave, grid_hash(nc + 7.31), clamp(randomness, 0.0, 1.0));
      let t = grid_ease(clamp((q - order * stagger) / (1.0 - stagger), 0.0, 1.0));
      let rest = t <= 0.0 || t >= 1.0;
      var ca = cos(GL_PI * t);
      var sa = sin(GL_PI * t);
      if (rest) {
        ca = select(-1.0, 1.0, t <= 0.0);
        sa = 0.0;
      }
      let center = (nc + 0.5) * tile;
      let lq = pos - center;
      let lift = 0.05 * gap_open * min_side + 0.35 * half_tile.x * sa;
      let sh_offset = -light_dir * lift;
      let sh_half = vec2(half_tile.x * abs(ca) + 0.5 * lift, half_tile.y);
      let sh = grid_shadow(lq - sh_offset, sh_half, 0.01 * min_side + 0.5 * lift);
      shadow_bg = 1.0 - (1.0 - shadow_bg) * (1.0 - 0.45 * gap_open * sh);
      shadow_flip = max(shadow_flip, 0.45 * sa * sa * sh);
      let den = eye * ca - lq.x * sa;
      if (abs(den) < 1e-6) {
        continue;
      }
      let s = eye * ca / den;
      if (s <= 0.0) {
        continue;
      }
      let hit = vec3(s * lq.x, s * lq.y, eye * (1.0 - s));
      let u = hit.x * ca - hit.z * sa;
      let xa = half_tile.x * ca * eye / (eye + half_tile.x * sa);
      let xb = -half_tile.x * ca * eye / (eye - half_tile.x * sa);
      let dx = min(lq.x - min(xa, xb), max(xa, xb) - lq.x);
      let dy = (half_tile.y - abs(hit.y)) / s;
      let e = max(min(edge, gap), edge * min(8.0 * sa, 1.0));
      let m = grid_aa(min(dx, dy), e);
      if (m <= 0.0) {
        continue;
      }
      let front = ca > 0.0;
      let src_uv = (center + vec2(select(-u, u, front), hit.y)) / frame;
      var col = select(gl_to(src_uv), gl_from(src_uv), front);
      if (!rest) {
        let nx = select(-sa, sa, front);
        let lit = abs(ca) + nx * light_dir.x;
        col = vec4(col.rgb * (mix(0.35, 1.0, clamp(lit, 0.0, 1.0)) + 0.25 * max(lit - 1.0, 0.0)), col.a);
        col = vec4(col.rgb + 0.12 * sa * (1.0 - smoothstep(0.0, 3.0 * edge, min(dx, dy))), col.a);
      }
      if (s < z1) {
        c2 = c1;
        m2 = m1;
        z2 = z1;
        rest2 = rest1;
        c1 = col;
        m1 = m;
        z1 = s;
        rest1 = rest;
      } else if (s < z2) {
        c2 = col;
        m2 = m;
        z2 = s;
        rest2 = rest;
      }
    }
  }
  var color = gl_color();
  color = vec4(color.rgb * (1.0 - clamp(max(shadow_bg, shadow_flip), 0.0, 1.0)), color.a);
  if (rest2) {
    c2 = vec4(c2.rgb * (1.0 - shadow_flip), c2.a);
  }
  if (rest1) {
    c1 = vec4(c1.rgb * (1.0 - shadow_flip), c1.a);
  }
  color = mix(color, c2, m2);
  return mix(color, c1, m1);
}

@fragment
fn fs_gl_grid_flip(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_grid_flip(gl_uv(v)));
}

// ---- Window Slices (gre): the next shot shows through slices that widen. params: slices (10), softness (0.5)

fn gl_window_slices(p: vec2<f32>) -> vec4<f32> {
  let count = gl_param(0u, 10.0);
  let smoothness = gl_param(1u, 0.5);
  let pr = smoothstep(-smoothness, 0.0, p.x - gl_progress() * (1.0 + smoothness));
  let s = step(pr, fract(count * p.x));
  return mix(gl_from(p), gl_to(p), s);
}

@fragment
fn fs_gl_window_slices(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_window_slices(gl_uv(v)));
}

// ---- Polka Dots (bobylito): the next shot shows through growing dots. params: dots across (20), from across (0),
// from up (0)

fn gl_polka_dots(uv: vec2<f32>) -> vec4<f32> {
  let dots = gl_param(0u, 20.0);
  let center = vec2(param(12u), param(13u));
  let next = distance(fract(uv * dots), vec2(0.5)) < gl_progress() / distance(uv, center);
  return select(gl_from(uv), gl_to(uv), next);
}

@fragment
fn fs_gl_polka_dots(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_polka_dots(gl_uv(v)));
}

// ---- Circle Open (gre): a soft circle opens from the middle on the next shot (or closes on it).
// params: softness (0.3), close instead (1)

fn gl_circle_open(uv: vec2<f32>) -> vec4<f32> {
  let smoothness = gl_param(0u, 0.3);
  let opening = param(12u) <= 0.0;
  let x = select(1.0 - gl_progress(), gl_progress(), opening);
  let m = smoothstep(-smoothness, 0.0, 1.414213562373 * distance(vec2(0.5), uv) - x * (1.0 + smoothness));
  return mix(gl_from(uv), gl_to(uv), select(m, 1.0 - m, opening));
}

@fragment
fn fs_gl_circle_open(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_circle_open(gl_uv(v)));
}

// ---- TV Off (gre): the picture collapses into a glowing line and a dot like an old TV, the next powering on from
// the dot. Colour: the switched-off screen. params: glow (1)

fn tv_screen(uv: vec2<f32>, t: f32, is_from: bool) -> vec4<f32> {
  let glow = gl_param(0u, 1.0);
  let ratio = gl_ratio();
  let collapse = smoothstep(0.0, 0.4, t);
  let shrink = smoothstep(0.3, 0.65, t);
  let fade = 0.4 * smoothstep(0.75, 1.0, t);
  let radius = 0.01 * (1.0 - fade);
  let size = vec2(mix(0.5 * ratio, radius, shrink), mix(0.5, radius, collapse));
  let p = (uv - 0.5) * vec2(ratio, 1.0);
  let q = clamp(0.5 + 0.5 * p / size, vec2(0.0), vec2(1.0));
  let c = select(gl_to(q), gl_from(q), is_from);
  let white = smoothstep(0.4, 1.0, collapse);
  let light = vec4(mix(min(c.rgb * (1.0 + 2.0 * collapse), vec3(1.0)), vec3(1.0), white), c.a);
  let d = abs(p) - size;
  let dist = length(max(d, vec2(0.0))) + min(max(d.x, d.y), 0.0);
  let inside = clamp(1.0 - dist / 0.004, 0.0, 1.0);
  let mid = select(gl_to(vec2(0.5)), gl_from(vec2(0.5)), is_from);
  let halo = vec4(mix(mix(mid.rgb, vec3(1.0), 0.7), vec3(1.0, 0.92, 0.8), shrink), mid.a);
  let h = 1.0 - exp(-2.0 * glow * white * exp(-max(dist, 0.0) / (0.02 + 0.04 * shrink)));
  let col = mix(gl_color(), halo, h * (1.0 - fade));
  return mix(col, light, inside * (1.0 - fade));
}

fn gl_tv_off(uv: vec2<f32>) -> vec4<f32> {
  let progress = gl_progress();
  if (progress < 0.5) {
    return tv_screen(uv, 2.0 * progress, true);
  }
  return tv_screen(uv, 2.0 - 2.0 * progress, false);
}

@fragment
fn fs_gl_tv_off(v: VOut) -> @location(0) vec4<f32> {
  return gl_out(gl_tv_off(gl_uv(v)));
}
