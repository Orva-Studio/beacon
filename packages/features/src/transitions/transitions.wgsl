// Transitions at a cut, over everything composited under them: the clip spans the cut, `p` runs 0 → 1 across it, the
// picture before the cut shows until 0.5 and the one after it from then. Most of them are an "out" half then an "in"
// half, so they need nothing past either side of the cut.
// params: p (0–1), strength (0–1), direction x, direction y, colour r, g, b, a (straight).

fn progress() -> f32 {
  return clamp(param(0u), 0.0, 1.0);
}

fn strength() -> f32 {
  return param(1u);
}

// 0 at the transition's edges, 1 at the cut.
fn peak() -> f32 {
  return 1.0 - abs(progress() * 2.0 - 1.0);
}

fn ease(x: f32) -> f32 {
  return x * x * (3.0 - 2.0 * x);
}

// The picture repeated mirrored past its edges, so a moved or shaken frame never uncovers black.
fn mirrored(uv: vec2<f32>) -> vec2<f32> {
  let t = fract(uv * 0.5) * 2.0;
  return select(t, 2.0 - t, t > vec2(1.0));
}

fn at(uv: vec2<f32>) -> vec4<f32> {
  return textureSampleLevel(src, samp, mirrored(uv), 0.0);
}

fn color() -> vec4<f32> {
  let a = param(7u);
  return vec4(vec3(param(4u), param(5u), param(6u)) * a, a);
}

fn hash(n: f32) -> f32 {
  return fract(sin(n * 127.1) * 43758.5453);
}

// Zoom: punches in to the cut with a radial blur and lands zoomed, settling back.
@fragment
fn fs_zoom(v: VOut) -> @location(0) vec4<f32> {
  let k = ease(peak());
  let scale = 1.0 + strength() * 1.6 * k;
  let blur = strength() * 0.35 * k;
  var acc = vec4(0.0);
  for (var i = 0; i < 16; i++) {
    let s = scale * (1.0 + blur * f32(i) / 15.0);
    acc += at(vec2(0.5) + (v.uv - vec2(0.5)) / s);
  }
  return acc / 16.0;
}

// Whip: the picture slides out along the direction with motion blur, and the next one slides in after it.
@fragment
fn fs_whip(v: VOut) -> @location(0) vec4<f32> {
  let p = progress();
  let dir = vec2(param(2u), param(3u));
  let shift = select(-(1.0 - ease(p * 2.0 - 1.0)), ease(p * 2.0), p < 0.5);
  let smear = dir * strength() * 0.5 * peak();
  var acc = vec4(0.0);
  for (var i = 0; i < 24; i++) {
    let o = f32(i) / 23.0 - 0.5;
    acc += at(v.uv + dir * shift + smear * o);
  }
  return acc / 24.0;
}

// Flash: a burst of colour (white), full at the cut; strength is how long it lingers either side.
@fragment
fn fs_flash(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let k = pow(peak(), mix(6.0, 1.0, strength()));
  return mix(c, color(), k);
}

// Dip: down to a colour (black) and up again, the cut hidden at the bottom.
@fragment
fn fs_dip(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  return mix(c, color(), ease(clamp(peak() * 1.25, 0.0, 1.0)));
}

// Shake: an impact, the frame jolted and turned a little, strongest at the cut.
@fragment
fn fs_shake(v: VOut) -> @location(0) vec4<f32> {
  let p = progress();
  let k = peak() * strength();
  let n = floor(p * 24.0);
  let offset = vec2(hash(n) - 0.5, hash(n + 31.7) - 0.5) * 0.12 * k;
  let angle = (hash(n + 7.3) - 0.5) * 0.12 * k;
  let size = target_size();
  let aspect = size.x / size.y;
  var q = (v.uv - vec2(0.5)) * vec2(aspect, 1.0);
  q = vec2(q.x * cos(angle) - q.y * sin(angle), q.x * sin(angle) + q.y * cos(angle));
  let uv = q / vec2(aspect, 1.0) / (1.0 + 0.08 * k) + vec2(0.5) + offset;
  var acc = vec4(0.0);
  for (var i = 0; i < 6; i++) {
    acc += at(uv + offset * (f32(i) / 5.0 - 0.5) * 0.5);
  }
  return acc / 6.0;
}

// Glitch: bands torn sideways, colour channels split and scan lines, for a few frames either side of the cut.
@fragment
fn fs_glitch(v: VOut) -> @location(0) vec4<f32> {
  let p = progress();
  let k = smoothstep(0.15, 0.85, peak()) * (0.3 + strength() * 0.7);
  let n = floor(p * 18.0);
  let band = floor(v.uv.y * (8.0 + hash(n) * 24.0));
  let tear = hash(band + n * 13.0);
  var uv = v.uv;
  if (tear > 0.72) {
    uv.x += (tear - 0.86) * 0.6 * k;
  }
  let split = 0.025 * k * (hash(n + 5.0) * 2.0 - 0.5);
  let r = at(uv + vec2(split, 0.0));
  let g = at(uv);
  let b = at(uv - vec2(split, 0.0));
  let lines = 1.0 - 0.25 * k * step(0.5, fract(v.uv.y * target_size().y * 0.25));
  return vec4(r.r * lines, g.g * lines, b.b * lines, g.a);
}

// Blur: the picture goes out of focus into the cut and back into focus after it.
@fragment
fn fs_blur_h(v: VOut) -> @location(0) vec4<f32> {
  return gaussian(src, v.uv, vec2(1.0, 0.0), ease(peak()) * strength() * 48.0);
}

@fragment
fn fs_blur_v(v: VOut) -> @location(0) vec4<f32> {
  return gaussian(src, v.uv, vec2(0.0, 1.0), ease(peak()) * strength() * 48.0);
}
