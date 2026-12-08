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

// ---- Primitives (Phase 16c): passes a recipe chains. They read the envelope's value `k` (param 8, already times
// the strength), the jump's number (param 9, -1 for every frame), the seed (param 10) and their own settings from 11.

fn k() -> f32 {
  return param(8u);
}

fn own(i: u32) -> f32 {
  return param(11u + i);
}

// A number that holds still between jumps (glitches jump, they don't glide); every frame without a rate.
fn jump() -> f32 {
  let j = param(9u);
  return select(j, floor(progress() * 1000.0), j < 0.0) + param(10u) * 17.13;
}

fn hash2(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

fn dir() -> vec2<f32> {
  let d = vec2(param(2u), param(3u));
  return select(d, vec2(1.0, 0.0), dot(d, d) < 0.001);
}

// RGB split: red one way, blue the other along the direction. own: 0 width (fraction of the frame, default 0.03).
@fragment
fn fs_rgb_split(v: VOut) -> @location(0) vec4<f32> {
  let w = select(own(0u), 0.03, own(0u) <= 0.0) * k();
  let jitter = 0.6 + 0.8 * hash(jump());
  let o = dir() * w * jitter * vec2(target_size().y / target_size().x, 1.0);
  let r = at(v.uv + o);
  let g = at(v.uv);
  let b = at(v.uv - o);
  return vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a));
}

// Strips: horizontal bands slid sideways by random amounts. own: 0 bands (default 24), 1 how many move (0–1, default 0.4).
@fragment
fn fs_strips(v: VOut) -> @location(0) vec4<f32> {
  let n = jump();
  let bands = select(own(0u), 24.0, own(0u) <= 0.0) * (0.5 + hash(n + 3.1));
  let share = select(own(1u), 0.4, own(1u) <= 0.0);
  let band = floor(v.uv.y * bands);
  let pick = hash(band * 7.7 + n * 13.0);
  var uv = v.uv;
  if (pick < share * k()) {
    uv.x += (hash(band + n * 3.3) - 0.5) * 0.5 * k();
  }
  return at(uv);
}

// Blocks: the picture in big squares, largest at the peak. own: 0 the largest square (fraction of the height, default 0.08).
@fragment
fn fs_blocks(v: VOut) -> @location(0) vec4<f32> {
  let most = select(own(0u), 0.08, own(0u) <= 0.0);
  let size = most * k();
  if (size * target_size().y < 1.5) {
    return at(v.uv);
  }
  let cell = vec2(size * target_size().y / target_size().x, size);
  return at((floor(v.uv / cell) + 0.5) * cell);
}

// Block shift: random squares show the picture from somewhere else, one colour channel stronger.
// own: 0 square size (fraction of the height, default 0.1), 1 how many (0–1, default 0.25).
@fragment
fn fs_block_shift(v: VOut) -> @location(0) vec4<f32> {
  let n = jump();
  let size = select(own(0u), 0.1, own(0u) <= 0.0) * (0.5 + hash(n + 1.7));
  let share = select(own(1u), 0.25, own(1u) <= 0.0) * k();
  let cell = vec2(size * target_size().y / target_size().x, size * (0.3 + hash(n + 9.1)));
  let c = floor(v.uv / cell);
  let pick = hash2(c + vec2(n * 1.3, n * 0.7));
  let base = at(v.uv);
  if (pick >= share) {
    return base;
  }
  let moved = at(v.uv + vec2(hash2(c + 4.0) - 0.5, hash2(c + 8.0) - 0.5) * 0.3);
  let channel = floor(hash2(c + n) * 3.0);
  let tint = select(select(vec3(0.4, 1.2, 1.3), vec3(1.3, 0.5, 0.5), channel < 1.0), vec3(0.6, 1.3, 0.6), channel > 1.5);
  return vec4(min(moved.rgb * tint, vec3(moved.a)), moved.a);
}

// Row waves: each row pushed sideways by a wave, like a chewed tape. own: 0 how far (default 0.04), 1 waves down the frame (default 18).
@fragment
fn fs_row_wave(v: VOut) -> @location(0) vec4<f32> {
  let amp = select(own(0u), 0.04, own(0u) <= 0.0) * k();
  let waves = select(own(1u), 18.0, own(1u) <= 0.0);
  let n = jump();
  let x = sin(v.uv.y * waves * 6.2832 + n * 2.1) + 0.5 * sin(v.uv.y * waves * 15.0 - n * 3.7);
  return at(v.uv + vec2(x * amp, 0.0));
}

// Noise and scan lines. own: 0 grain (default 0.25), 1 scan lines (default 0.3).
@fragment
fn fs_noise(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let px = floor(v.uv * target_size());
  let grain = (hash2(px + vec2(jump() * 37.0, 0.0)) - 0.5) * select(own(0u), 0.25, own(0u) <= 0.0) * k();
  let lines = 1.0 - select(own(1u), 0.3, own(1u) <= 0.0) * k() * step(0.5, fract(px.y * 0.25));
  return vec4(clamp(c.rgb * lines + grain * c.a, vec3(0.0), vec3(c.a)), c.a);
}

// Colour shift: hue turned and colours posterized. own: 0 hue turn (turns, default 0.5), 1 levels (default 4; 0 none).
@fragment
fn fs_color_shift(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  if (c.a <= 0.0) {
    return c;
  }
  var rgb = c.rgb / c.a;
  let a = select(own(0u), 0.5, own(0u) == 0.0) * 6.2832 * k();
  let w = vec3(0.57735);
  rgb = rgb * cos(a) + cross(w, rgb) * sin(a) + w * dot(w, rgb) * (1.0 - cos(a));
  let levels = select(own(1u), 4.0, own(1u) == 0.0);
  if (levels > 1.0) {
    rgb = mix(rgb, floor(clamp(rgb, vec3(0.0), vec3(1.0)) * levels + 0.5) / levels, k());
  }
  return vec4(clamp(rgb, vec3(0.0), vec3(1.0)) * c.a, c.a);
}

// Directional blur: smeared along the direction. own: 0 length (fraction of the width, default 0.12).
@fragment
fn fs_dir_blur(v: VOut) -> @location(0) vec4<f32> {
  let len = select(own(0u), 0.12, own(0u) <= 0.0) * k();
  var acc = vec4(0.0);
  for (var i = 0; i < 24; i++) {
    acc += at(v.uv + dir() * len * (f32(i) / 23.0 - 0.5));
  }
  return acc / 24.0;
}

// Radial blur: streaks out from a point, as when flying forward. own: 0 amount (default 0.25), 1–2 the point (default the centre).
@fragment
fn fs_radial_blur(v: VOut) -> @location(0) vec4<f32> {
  let amount = select(own(0u), 0.25, own(0u) <= 0.0) * k();
  let centre = select(vec2(own(1u), own(2u)), vec2(0.5), own(1u) == 0.0 && own(2u) == 0.0);
  var acc = vec4(0.0);
  for (var i = 0; i < 24; i++) {
    acc += at(centre + (v.uv - centre) * (1.0 - amount * f32(i) / 23.0));
  }
  return acc / 24.0;
}

// Move: scale, turn and shift by the envelope. own: 0 scale added (default 0.3), 1 turn (turns, default 0), 2 shift along the direction (default 0).
@fragment
fn fs_move(v: VOut) -> @location(0) vec4<f32> {
  let s = 1.0 + own(0u) * k();
  let a = own(1u) * 6.2832 * k();
  let aspect = target_size().x / target_size().y;
  var q = (v.uv - vec2(0.5)) * vec2(aspect, 1.0) / s;
  q = vec2(q.x * cos(a) + q.y * sin(a), -q.x * sin(a) + q.y * cos(a));
  return at(q / vec2(aspect, 1.0) + vec2(0.5) - dir() * own(2u) * k());
}

// Exposure: brighter (or darker), in stops. own: 0 stops (default 2).
@fragment
fn fs_exposure(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let stops = select(own(0u), 2.0, own(0u) == 0.0) * k();
  return vec4(min(c.rgb * exp2(stops), vec3(c.a)), c.a);
}

// Light leak: warm light washing across from one side, screened over the picture. Uses the colour.
// own: 0 size (default 0.8), 1 drift (default 0.5).
@fragment
fn fs_light_leak(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let size = select(own(0u), 0.8, own(0u) <= 0.0);
  let drift = select(own(1u), 0.5, own(1u) == 0.0);
  let p = progress();
  let seed = param(10u);
  let aspect = target_size().x / target_size().y;
  var light = vec3(0.0);
  for (var i = 0; i < 3; i++) {
    let f = f32(i);
    let centre = vec2(hash(seed + f * 3.1) * 1.2 - 0.1 + (p - 0.5) * drift * (1.0 + f * 0.4), hash(seed + f * 5.7));
    let d = length((v.uv - centre) * vec2(aspect, 1.0)) / (size * (0.6 + 0.5 * hash(seed + f)));
    // The core of each blob burns toward white; its edge keeps the colour, a deeper red on the second.
    let tone = select(color().rgb, color().rgb * vec3(1.0, 0.45, 0.35), i == 1);
    let fall = exp(-d * d * 2.5);
    light += tone * fall + vec3(1.0, 0.9, 0.75) * pow(fall, 4.0) * 0.6;
  }
  let l = clamp(light * k(), vec3(0.0), vec3(1.0)) * c.a;
  return vec4(c.rgb + l - c.rgb * l, c.a);
}

// ---- Masks and generators (Phase 16c, from the user's second batch of references). Masks run on the picture going
// out, drawn over the one coming in (the `reveal` combine): they cut it away as `p` goes 0 → 1, so they read `p`,
// not the envelope. Generators paint over the picture, strongest at the cut.

fn vnoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), u.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), u.x), u.y);
}

fn fbm(p: vec2<f32>) -> f32 {
  var v = 0.0;
  var a = 0.5;
  var q = p;
  for (var i = 0; i < 5; i++) {
    v += a * vnoise(q);
    q = q * 2.03 + vec2(17.0, 9.0);
    a *= 0.5;
  }
  return v;
}

// Aspect-corrected position: x scaled so circles stay round.
fn square(uv: vec2<f32>) -> vec2<f32> {
  return vec2(uv.x * target_size().x / target_size().y, uv.y);
}

fn eased_p() -> f32 {
  return ease(progress());
}

// Torn holes: the picture going out tears open in ragged holes that grow until it's gone, a band of paper (the colour)
// round each tear. own: 0 hole size (default 2.5), 1 paper edge (default 0.035).
@fragment
fn fs_holes(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let scale = select(own(0u), 2.5, own(0u) <= 0.0);
  let edge = select(own(1u), 0.035, own(1u) <= 0.0);
  let q = square(v.uv) * scale + vec2(param(10u) * 3.7, 0.0);
  let field = fbm(q) * 0.85 + 0.15 * vnoise(q * 18.0);
  // Kept where the field is above the threshold: from below the field's bottom (whole) to above its top (gone).
  let t = mix(0.05, 0.95, eased_p());
  if (field > t + edge) {
    return c;
  }
  if (field > t) {
    let paper = color().rgb;
    return vec4(mix(paper * 0.92, paper, vnoise(q * 60.0)), 1.0);
  }
  // Just inside the tear, a soft shadow of the paper on what is under it.
  return vec4(0.0, 0.0, 0.0, 0.35 * smoothstep(t - 0.04, t, field));
}

// Blob: a wobbly shape grows from a point until the picture going out is gone (ink, liquid). own: 0–1 the point
// (default the bottom right), 2 wobble (default 0.35), 3 softness (default 0.01), 4 a band of the colour leading the
// edge, as a share of the way (0: none), 5 swirl (0: none), 6 droplets ahead of the edge (0: none).
@fragment
fn fs_blob(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let at = select(vec2(own(0u), own(1u)), vec2(1.0, 1.0), own(0u) == 0.0 && own(1u) == 0.0);
  let wobble = select(own(2u), 0.35, own(2u) <= 0.0);
  let soft = select(own(3u), 0.01, own(3u) <= 0.0);
  let band = max(own(4u), 0.0);
  let d = square(v.uv) - square(at);
  let r = length(d);
  let a = atan2(d.y, d.x) + own(5u) * r * 6.0;
  let edge = 1.0 + wobble * (fbm(vec2(a * 2.5, param(10u)) + progress() * 1.5) - 0.5) * 2.0;
  let reach = length(square(vec2(1.0))) * 1.3;
  let e = eased_p();
  let hole = smoothstep(r - soft, r + soft, e * reach * edge);
  // The coloured lead: ahead of the hole by `band` of the way, both reaching the far side together.
  let lead = select(0.0, smoothstep(r - soft, r + soft, min(e * (1.0 + band), 1.0) * reach * edge), band > 0.0);
  var drop = 0.0;
  if (own(6u) > 0.0) {
    let cell = square(v.uv) * 14.0;
    let id = floor(cell);
    let centre = id + 0.2 + 0.6 * vec2(hash2(id + param(10u)), hash2(id + 7.0 + param(10u)));
    let size = 0.12 + 0.3 * hash2(id + 3.0);
    let near = length(centre / 14.0 - square(at));
    let shown = hash2(id + 11.0) < own(6u) * 0.5 && near < e * reach * 1.25 && near > e * reach * 0.8;
    drop = select(0.0, 1.0 - smoothstep(size * 0.8, size, length(cell - centre)), shown);
  }
  let gone = max(hole, drop);
  let painted = mix(c, color(), lead * (1.0 - gone));
  return painted * (1.0 - gone);
}

// Drips: the colour runs down from the top in drips, the picture going out gone behind it. own: 0 drips across
// (default 9), 1 a band of the colour leading (0: none).
@fragment
fn fs_drips(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let n = select(own(0u), 9.0, own(0u) <= 0.0);
  let band = max(own(1u), 0.0);
  let x = v.uv.x * n;
  // Smooth columns of different lengths with round ends.
  let len = 0.55 + 0.9 * vnoise(vec2(x, param(10u) * 3.1)) + 0.15 * abs(sin(x * 3.14159));
  let e = eased_p();
  let soft = 0.004;
  let hole = 1.0 - smoothstep(e * len * 1.6 - soft - 0.6, e * len * 1.6 + soft - 0.6, v.uv.y);
  let lead = select(0.0, 1.0 - smoothstep(min(e * (1.0 + band), 1.0) * len * 1.6 - soft - 0.6, min(e * (1.0 + band), 1.0) * len * 1.6 + soft - 0.6, v.uv.y), band > 0.0);
  return mix(c, color(), lead * (1.0 - hole)) * (1.0 - hole);
}

// Tear: a ragged tear crosses the frame along the direction, paper (the colour) along its edge. own: 0 roughness
// (default 1), 1 paper edge (default 0.03).
@fragment
fn fs_tear(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let rough = select(own(0u), 1.0, own(0u) <= 0.0);
  let paper = select(own(1u), 0.03, own(1u) <= 0.0);
  let axis = normalize(dir());
  let q = v.uv - 0.5;
  let s = dot(q, axis) + 0.5;
  let t = dot(q, vec2(-axis.y, axis.x));
  let ragged = (fbm(vec2(t * 7.0, param(10u))) - 0.5) * 0.18 * rough + (vnoise(vec2(t * 80.0, 3.0)) - 0.5) * 0.01;
  let front = mix(-0.15, 1.2, eased_p());
  let at = s + ragged;
  if (at < front) {
    return vec4(0.0);
  }
  if (at < front + paper) {
    let tint = color().rgb * (0.9 + 0.1 * vnoise(v.uv * 300.0));
    return vec4(tint, 1.0);
  }
  return c;
}

// Spikes: a burst of spikes from a point, growing until the picture going out is gone. own: 0–1 the point (default
// the centre), 2 spikes (default 14).
@fragment
fn fs_spikes(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let at = select(vec2(own(0u), own(1u)), vec2(0.5), own(0u) == 0.0 && own(1u) == 0.0);
  let n = select(own(2u), 14.0, own(2u) <= 0.0);
  let d = square(v.uv) - square(at);
  let a = atan2(d.y, d.x) / 6.2832 + 0.5;
  let jag = abs(fract(a * n + hash(floor(a * n) + param(10u)) * 0.3) - 0.5) * 2.0;
  let spike = 0.45 + 0.55 * (1.0 - jag) * (0.6 + 0.8 * hash(floor(a * n) + 3.0));
  let reach = length(square(vec2(1.0))) * 1.6;
  return select(c, vec4(0.0), length(d) < eased_p() * reach * spike);
}

// Light wipe: a soft band of light in the colour sweeps across, the picture going out gone behind it. own: 0 angle in
// turns (default 0.1), 1 band width (default 0.35).
@fragment
fn fs_light_wipe(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let turn = select(own(0u), 0.1, own(0u) == 0.0) * 6.2832;
  let width = select(own(1u), 0.35, own(1u) <= 0.0);
  let axis = vec2(cos(turn), sin(turn));
  let s = dot(square(v.uv) - square(vec2(0.5)), axis) / length(square(vec2(1.0)));
  // The band's centre goes from past one side to past the other.
  let front = mix(-0.6 - width, 0.6 + width, eased_p());
  let x = (s - front) / width;
  let glow = exp(-x * x * 3.0);
  let kept = smoothstep(-0.15, 0.15, x);
  let light = color().rgb * glow + vec3(1.0) * pow(glow, 6.0);
  let base = c * kept;
  return vec4(min(base.rgb + light * (1.0 - base.rgb * 0.5), vec3(1.0)), max(base.a, glow));
}

// Liquid bands: wavy bands of pure colour flow over the picture, covering it at the cut. own: 0 waviness (default 1),
// 1 how many colours of red, yellow, green, cyan, blue, white (default 6).
@fragment
fn fs_liquid(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let wavy = select(own(0u), 1.0, own(0u) <= 0.0);
  let p = progress();
  let q = square(v.uv);
  let warp = (fbm(q * 2.0 * wavy + vec2(p * 3.0, param(10u))) - 0.5) * 0.6;
  // Bands sweep down from the top through the cut and on out of the bottom.
  let y = v.uv.y + warp - mix(-1.2, 1.2, p);
  let cover = k();
  if (abs(y) > cover * 0.9) {
    return c;
  }
  let palette = array<vec3<f32>, 6>(vec3(1.0, 0.1, 0.15), vec3(1.0, 0.95, 0.1), vec3(0.2, 1.0, 0.25), vec3(0.2, 1.0, 1.0), vec3(0.2, 0.2, 1.0), vec3(1.0, 1.0, 1.0));
  let count = u32(clamp(select(own(1u), 6.0, own(1u) <= 0.0), 2.0, 6.0));
  let i = u32(floor(fract(y * 3.0 + warp * 2.0) * f32(count))) % count;
  let band = palette[i];
  // Near the bands' edges the picture shows through in the band's colour.
  let edge = smoothstep(cover * 0.9, cover * 0.6, abs(y));
  return vec4(mix(c.rgb * band * 1.4, band, edge), 1.0);
}

// Matte: flat shapes in the colour (and a grey under it) cover the picture by the cut and clear after it, the cut
// hidden under them. own: 0 the shapes' scale (default 1.5).
@fragment
fn fs_matte(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let scale = select(own(0u), 1.5, own(0u) <= 0.0);
  let p = progress();
  let q = square(v.uv) * scale;
  let field = fbm(q + vec2(param(10u), (0.5 - p) * 1.2));
  // Whole cover at the cut: the threshold falls below the field's bottom there.
  let cover = smoothstep(0.0, 0.8, 1.0 - abs(p * 2.0 - 1.0));
  let thr = mix(1.0, 0.12, cover);
  let grey = smoothstep(thr - 0.1, thr - 0.09, field);
  let top = smoothstep(thr, thr + 0.01, field);
  let shade = mix(c.rgb, color().rgb * 0.62, grey);
  return vec4(mix(shade, color().rgb, top), max(c.a, max(grey, top)));
}

// Flare: a long streak of light (the colour) crossing the frame with a burst at the cut. own: 0 height of the
// streak (default 0.5), 1 how long (default 1).
@fragment
fn fs_flare(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let y0 = select(own(0u), 0.5, own(0u) <= 0.0);
  let len = select(own(1u), 1.0, own(1u) <= 0.0);
  let p = progress();
  let x0 = mix(1.3, -0.3, p);
  let d = square(v.uv) - square(vec2(x0, y0));
  let streak = exp(-abs(d.y) * 40.0) * exp(-abs(d.x) / (0.35 * len));
  let burst = exp(-dot(d, d) * 6.0) * pow(1.0 - abs(p * 2.0 - 1.0), 2.0);
  let light = (color().rgb * streak * 1.2 + vec3(1.0, 0.95, 0.85) * (pow(streak, 3.0) + burst * 1.4)) * k();
  let l = clamp(light, vec3(0.0), vec3(1.0)) * c.a;
  return vec4(c.rgb + l - c.rgb * l, c.a);
}

// A recipe's overlay video (`other`, drawn as it covers the canvas). own: 0 its mode (0 Screen, 1 over by its alpha,
// 2 a matte clearing the picture where the overlay is bright), 1 inverts the matte. Screen and alpha fade in and out
// over the transition's first and last tenth, so a clip not yet black there doesn't pop in.
@fragment
fn fs_overlay(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, v.uv, 0.0);
  let o = textureSampleLevel(other, samp, v.uv, 0.0);
  let mode = own(0u);
  if (mode > 1.5) {
    let s = select(vec3(0.0), o.rgb / o.a, o.a > 0.0);
    let m = select(dot(s, vec3(0.2126, 0.7152, 0.0722)) * o.a, o.a, own(2u) > 0.5);
    // Done by the cut: what it hasn't covered by then fades in just before it, so the next shot doesn't pop in.
    let cover = clamp(select(m, 1.0 - m, own(1u) > 0.5) * strength(), 0.0, 1.0);
    return c * (1.0 - mix(cover, 1.0, smoothstep(0.3, 0.5, progress())));
  }
  let p = progress();
  let b = o * clamp(smoothstep(0.0, 0.1, p) * (1.0 - smoothstep(0.9, 1.0, p)) * strength(), 0.0, 1.0);
  if (mode > 0.5) {
    return b + c * (1.0 - b.a);
  }
  let l = clamp(b.rgb, vec3(0.0), vec3(1.0)) * c.a;
  return vec4(c.rgb + l - c.rgb * l, c.a);
}
