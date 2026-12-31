import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { downloadedFaces, fontsDir } from "@beacon/media";
import type { RGBA } from "@beacon/model";
import type { Piece } from "./blocks";
import type { Look } from "./looks";
import map from "./kits/map.js" with { type: "text" };
import countries from "./vendor/countries-50m.json" with { type: "text" };
import gsap from "./vendor/gsap.min.js" with { type: "text" };
import three from "./vendor/three.min.js" with { type: "text" };
import topojson from "./vendor/topojson-client.min.js" with { type: "text" };

export type Timing = "speech" | "together";

export interface PageEnv {
  width: number;
  height: number;
  /** Seconds the clip lasts. */
  length: number;
  look: Look;
  /** The Text annotation's font: a Look's when it names none. */
  fallbackFont: string;
  timing: Timing;
}

export const css = (c: RGBA, alpha = c[3]) => `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${+alpha.toFixed(3)})`;
const font = (f: string, fallback: string) => `"${(f || fallback).replace(/"/g, "")}", "${fallback.replace(/"/g, "")}", "Helvetica Neue", sans-serif`;
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** How a `.w` word or `.in` element comes in, per the Look's entrance. */
function keyframes(look: Look): string {
  const from = {
    rise: "transform: translateY(0.45em); opacity: 0; filter: blur(6px);",
    slide: "transform: translateX(-0.8em); opacity: 0; filter: blur(4px);",
    scale: "transform: scale(0.6); opacity: 0; filter: blur(8px);",
    wipe: "clip-path: inset(0 100% 0 0); opacity: 0.2;",
  }[look.entrance];
  return `@keyframes come { from { ${from} } to { transform: none; opacity: 1; filter: none; clip-path: inset(0 0 0 0); } }`;
}

const EASE: Record<Look["easing"], string> = {
  linear: "linear",
  easeIn: "cubic-bezier(0.55, 0, 1, 0.45)",
  easeOut: "cubic-bezier(0.22, 1, 0.36, 1)",
  easeInOut: "cubic-bezier(0.65, 0, 0.35, 1)",
  backOut: "cubic-bezier(0.34, 1.56, 0.64, 1)",
};

/** Averages pictures of a three.js scene, its lights moved over their area: shadows as soft as a softbox's. In the contract as code to paste. */
export const STUDIO = `const studio = (renderer, scene, camera, lamps, n = 8) => { // lamps: [{ light, width, height }], each a shadow-casting SpotLight at its softbox's middle
  const { width: W, height: H } = renderer.domElement, type = THREE.HalfFloatType, one = new THREE.WebGLRenderTarget(W, H, { type }), sum = new THREE.WebGLRenderTarget(W, H, { type, depthBuffer: false });
  const flat = new THREE.Scene(), eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), tone = renderer.toneMapping;
  const pass = (t, k, end, more) => new THREE.ShaderMaterial({ uniforms: { t: { value: t }, k: { value: k } }, vertexShader: "varying vec2 u; void main() { u = uv; gl_Position = vec4(position.xy, 0., 1.); }", fragmentShader: "uniform sampler2D t; uniform float k; varying vec2 u; void main() { gl_FragColor = texture2D(t, u) * k;" + end + "}", depthTest: false, depthWrite: false, ...more });
  const add = pass(one.texture, 1 / n, "", { transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor }), show = pass(sum.texture, 1, "\\n#include <tonemapping_fragment>\\n#include <colorspace_fragment>\\n", { transparent: true, blending: THREE.NoBlending });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), add), up = new THREE.Vector3(0, 1, 0), at = lamps.map((l) => l.light.position.clone());
  const h = (i, b) => { let f = 1, v = 0; for (; i > 0; i = Math.floor(i / b)) v += (f /= b) * (i % b); return v - 0.5; };
  flat.add(quad); renderer.autoClear = false;
  return () => { // instead of renderer.render(scene, camera)
    renderer.toneMapping = THREE.NoToneMapping; renderer.setRenderTarget(sum); renderer.clear();
    for (let i = 1; i <= n; i++) {
      lamps.forEach(({ light, width, height }, k) => { const d = light.target.position.clone().sub(at[k]).normalize(), x = d.clone().cross(up).normalize(), y = x.clone().cross(d); light.position.copy(at[k]).addScaledVector(x, h(i, k % 2 ? 5 : 2) * width).addScaledVector(y, h(i, k % 2 ? 7 : 3) * height); });
      camera.setViewOffset(W, H, h(i, 2), h(i, 3), W, H);
      renderer.setRenderTarget(one); renderer.clear(); renderer.render(scene, camera);
      quad.material = add; renderer.setRenderTarget(sum); renderer.render(flat, eye);
    }
    renderer.toneMapping = tone; renderer.setRenderTarget(null); renderer.clear(); quad.material = show; renderer.render(flat, eye);
  };
};`;

/**
 * What a composition may use, and what Beacon draws around it: told to the AI that writes one, and kept in step with
 * `page`'s style and runtime.
 */
/** A vendored library's version, from its header, so the contract never names a stale one. */
const version = (source: string, header: RegExp) => header.exec(source.slice(0, 300))?.[1] ?? "";

export const CONTRACT = `The page is exactly the box, its background transparent: the video shows wherever nothing is drawn.
Write only the inside of <body>: HTML, <style> and <script> blocks, inline SVG. Nothing loads from outside the page (no network, no external files, fonts or images): draw with CSS and SVG.
Fonts: the computer's installed ones, Beacon's own by name, always there: Inter (weights 100–900, italic) and Instrument Serif (400, italic), and any Google Fonts family by its name in font-family (Beacon downloads it first).
Design freely with any CSS: gradients, filters and blur, blend modes, masks, clip-path, SVG shapes and strokes. (backdrop-filter does nothing: the video isn't behind the page.)
The Look is the default design, as variables: var(--heading) and var(--body) fonts with var(--heading-weight) and var(--body-weight), var(--text), var(--accent) and var(--card) colours, var(--shadow) for a text-shadow or box-shadow. When the brief asks for other colours, fonts or styles, the brief wins: use your own.
Animate, every way seekable (Beacon seeks the page to each frame's time; there is no real time):
- CSS @keyframes animations, their animation-delay in seconds from the clip's start.
- GSAP ${version(gsap, /GSAP (\d+\.\d+\.\d+)/)} (the global gsap, core only, no plugins): tweens and timelines built when the page loads, positioned in seconds from the clip's start. Optionally register a paused timeline as window.__timelines = { main: tl }.
- window.__frame = (t) => { ... }: called with each frame's time in seconds, for anything drawn from the time: a <canvas> (2D or WebGL), particles, a shader.
No requestAnimationFrame, timers, transitions, Date.now() or Math.random(): they don't follow the seek. Randomness comes from a seeded generator (e.g. mulberry32), and a particle's position is a function of t, not of the frame before.
Libraries, used by naming them (each is there when the page uses it):
- THREE: three.js ${version(three, /three\.js (\d+\.\d+\.\d+)/)} (core, no addons) for 3D: new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true }), its canvas appended to the page, and renderer.render(scene, camera) inside window.__frame(t) after setting the scene for t. Shadows, lights, materials, CanvasTexture for text on meshes.
  An object or device shown as a product shot (a monitor, a phone, a laptop) is lit like one in a studio, unless the brief or style says otherwise:
  - Reflections: scene.environment = new THREE.PMREMGenerator(renderer).fromScene(room, 0, 0.1, 20).texture, where room is a THREE.Scene with a near-black background and 4 glowing planes (MeshBasicMaterial, DoubleSide, the bright ones' colour multiplied by 5 to 12): a warm tall one front left, a cool one back right, a dim wide one above, a faint one (0.3 to 0.8) beside the camera so metal facing it isn't black. A screen's glass gets a second one (its material's envMap) without the plane beside the camera, or a stripe of light covers what it shows.
  - Metal (metalness 1, roughness about 0.3) and dark plastic (clearcoat 0.5); every edge rounded, which is what catches the light: ExtrudeGeometry of a rounded Shape with a small bevel, never a bare BoxGeometry.
  - A backdrop that curves from floor to wall in one mesh, no line where they meet. toneMapping ACESFilmicToneMapping. A screen's picture in emissiveMap with emissive white, sharp: no blur or depth of field over it.
  - Soft shadows: two SpotLights (warm key front left, dimmer cool rim back right) with castShadow, drawn with this helper, pasted as it is:
${STUDIO}
- BeaconMap: real world geography (Natural Earth countries). const m = BeaconMap.create({ width, height, center: [lon, lat], zoom: 1, projection: "mercator" | "equirectangular" }) gives m.land, m.borders, m.country("Japan"), m.graticule(15) as SVG path data in page pixels, m.project([lon, lat]) → [x, y], and m.arc(from, to, bend) a curved route between two [lon, lat] as path data. zoom 1 fits 360° of longitude to the width; centre on the region the story is in (the Pacific for San Francisco → Tokyo: center [-170, 35]). To zoom in during the clip, scale a wrapper around the <svg> with transform-origin at the projected point and vector-effect: non-scaling-stroke on strokes. A non-scaling stroke measures stroke-dasharray and stroke-dashoffset in screen pixels, so a line drawn on with dashes inside a scaled group must multiply them by the scale (or skip non-scaling-stroke on it and divide its stroke-width instead).
Optional helpers Beacon animates in the Look's entrance:
- span.w: one word that comes in when it is said, data-t="<seconds from the clip's start>" (from the word times given). Keep a space between words; in a flex or grid row, give the row a gap.
- .in: any element that comes in at data-t="<seconds>" (a card, a bar, a line not said aloud). An .in without data-t holding .w words comes in with its first word, so a card never shows empty.
- .count: a number counting from data-from to data-to over data-for seconds from data-t (data-decimals, data-prefix, data-suffix); leave it empty.
Nothing fades in or out by itself: the graphic shows as designed from the clip's first frame to its last. Animate an entrance or exit only as the brief asks, or where the design calls for one.
Background: unless the brief asks for alpha (transparent, no background, over the video), fill the whole box with a background you choose for this graphic (a colour, a gradient, soft light) from the first frame; it covers the video. Asked for alpha, leave the page transparent so the video shows, and keep text readable over video (a card, a shadow).
Size cards and bars to their content (width: fit-content, inline-flex), not stretched across the box. Lay out in px within the box, text large enough to read on a phone and inside the box with a margin.`;

/** Libraries a composition may use, each inlined (they are large: GSAP 70 KB, three.js 750 KB, the map 760 KB) only into a page that names it. */
const KITS = [
  {
    used: /\bgsap\b/,
    // Held at 0 before the composition's scripts run, so their tweens start at the clip's start, and kept when done so a seek back finds them.
    scripts: [gsap, "gsap.globalTimeline.pause(0); gsap.globalTimeline.autoRemoveChildren = false;"],
  },
  { used: /\bTHREE\b/, scripts: [three] },
  { used: /\bBeaconMap\b/, scripts: [topojson, `const BEACON_COUNTRIES = ${countries};`, map] },
];

/**
 * Beacon's own fonts (packages/engine/fonts), embedded in a page that names one: WebKit and Chromium draw it in a
 * process of their own, which sees only the fonts installed on the computer.
 */
const BUNDLED = [
  { family: "Inter", used: /\bInter\b/i, faces: [{ file: "Inter.ttf", style: "normal", weight: "100 900" }, { file: "Inter-Italic.ttf", style: "italic", weight: "100 900" }] },
  { family: "Instrument Serif", used: /\bInstrument Serif\b/i, faces: [{ file: "InstrumentSerif-Regular.ttf", style: "normal", weight: "400" }, { file: "InstrumentSerif-Italic.ttf", style: "italic", weight: "400" }] },
];
const encoded = new Map<string, string | undefined>();
function fontData(file: string): string | undefined {
  if (!encoded.has(file)) {
    const path = join(fontsDir(), file);
    encoded.set(file, existsSync(path) ? readFileSync(path).toString("base64") : undefined);
  }
  return encoded.get(file);
}
/**
 * The font families a page's CSS names: `font-family` lists and the family part of `font` shorthands, unquoted.
 * Generic families and variables are left out.
 */
export function cssFamilies(text: string): Set<string> {
  const found = new Set<string>();
  for (const m of text.matchAll(/\bfont(-family)?\s*:\s*([^;}<]+)/gi)) {
    // The shorthand's family list follows its size (`700 80px/1.1 Inter, sans-serif`).
    const list = m[1] ? m[2]! : (/[\d.]+(?:px|pt|em|rem|%|vw|vh)(?:\s*\/\s*[\d.]+\w*%?)?\s+(.+)$/.exec(m[2]!.trim())?.[1] ?? "");
    for (const name of list.split(",")) {
      const n = name.trim().replace(/^["']|["']$/g, "").replace(/\s*!important$/, "").trim();
      if (n && !n.startsWith("var(") && !/^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-\w+|inherit|initial|unset)$/i.test(n)) found.add(n);
    }
  }
  return found;
}

/** @font-face rules for Beacon's fonts and downloaded Google fonts `text` names; an italic face only where it asks for italics. */
function bundledFaces(text: string, named: Set<string>): string {
  const italic = /\bitalic\b|<(em|i)\b/i.test(text);
  const own = BUNDLED.filter((b) => b.used.test(text)).flatMap((b) => b.faces.map((f) => ({ ...f, family: b.family, data: fontData(f.file) })));
  const google = [...named].filter((n) => !BUNDLED.some((b) => b.family.toLowerCase() === n.toLowerCase())).flatMap((n) => downloadedFaces(n).map((f) => ({ family: f.family, style: f.style, weight: f.weight, data: readFileSync(f.path).toString("base64") })));
  return [...own, ...google]
    .filter((f) => f.style === "normal" || italic)
    .filter((f) => f.data)
    .map((f) => `@font-face { font-family: "${f.family}"; font-style: ${f.style}; font-weight: ${f.weight}; src: url(data:font/ttf;base64,${f.data}) format("truetype"); }`)
    .join("\n");
}

/** Whether a brief asks for the video to show through: else a graphic has a background of its own. */
export const wantsAlpha = (brief: string) => /\b(alpha|transparent|transparency|see-through|no background|without (a )?background|over the (video|footage|speaker|talk))\b/i.test(brief);

/** A background filling the box from the first frame: a template's when its brief doesn't ask for alpha. */
export const fill = (background: string) => `<div data-beacon-fill style="position: absolute; inset: 0; background: ${background};"></div>`;

/** The whole page a composition is drawn in: the Look as CSS variables, Beacon's helpers and its seekable runtime. */
export function page(body: string, env: PageEnv): string {
  const { look } = env;
  const k = env.height / 1080;
  const s = look.shadow;
  const shadow = s ? `${(Math.cos(s.angle) * s.offset * k).toFixed(1)}px ${(-Math.sin(s.angle) * s.offset * k).toFixed(1)}px ${(s.blur * k).toFixed(1)}px ${css(s.color, s.opacity)}` : "none";
  const d = (0.6 / look.speed).toFixed(3);
  const libraries = KITS.filter((kit) => kit.used.test(body))
    .map((kit) => kit.scripts.map((js) => `<script>${js}</script>`).join("\n"))
    .join("\n");
  // Its size and length are part of what it is: drawn again, a page that differs only in them is a different drawing.
  return `<!doctype html>
<!-- ${Math.round(env.width)}×${Math.round(env.height)}, ${env.length.toFixed(3)} s -->
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">
<style>
${bundledFaces(`${body}\n${look.heading.font}\n${look.body.font}\n${env.fallbackFont}`, new Set([...cssFamilies(body), look.heading.font, look.body.font, env.fallbackFont].filter(Boolean)))}
:root { --heading: ${font(look.heading.font, env.fallbackFont)}; --body: ${font(look.body.font, env.fallbackFont)}; --heading-weight: ${look.heading.weight}; --body-weight: ${look.body.weight}; --text: ${css(look.text)}; --accent: ${css(look.accent)}; --card: ${css(look.card)}; --shadow: ${shadow}; --come: ${d}s; --ease: ${EASE[look.easing]}; }
html, body { margin: 0; width: ${Math.round(env.width)}px; height: ${Math.round(env.height)}px; overflow: hidden; background: transparent; }
body { position: relative; font-family: var(--body); font-weight: var(--body-weight); color: var(--text); -webkit-font-smoothing: antialiased; }
#beacon-stage { position: absolute; inset: 0; }
.w, .in { display: inline-block; animation: come var(--come) var(--ease) both; }
${keyframes(look)}
/* Backgrounds set before the brief picked them (motion v4) still fade in with it. */
@keyframes fade { from { opacity: 0; } to { opacity: 1; } }
</style>
${libraries}</head>
<body><div id="beacon-stage">
${body}
</div>
<script>
(() => {
  const together = ${env.timing === "together"};
  const words = [...document.querySelectorAll(".w")];
  words.forEach((w, i) => {
    w.style.animationDelay = (together ? i * 0.06 : Number(w.dataset.t) || 0) + "s";
    const next = w.nextSibling;
    // Words written back to back would run together.
    if (next && next.nodeType === 1 && next.classList.contains("w")) w.after(" ");
  });
  for (const row of new Set(words.map((w) => w.parentElement))) {
    const st = row && getComputedStyle(row);
    // A flex or grid row drops the spaces between its words.
    if (st && /flex|grid/.test(st.display) && (st.columnGap === "normal" || st.columnGap === "0px")) row.style.columnGap = "0.28em";
  }
  for (const el of document.querySelectorAll(".in")) {
    const first = el.dataset.t === undefined && el.querySelector(".w");
    const t = first ? first.style.animationDelay : (Number(el.dataset.t) || 0) + "s";
    el.style.animationDelay = t;
  }
  const counts = [...document.querySelectorAll(".count")];
  const fmt = (el, v) => {
    const d = Number(el.dataset.decimals) || 0;
    return (el.dataset.prefix || "") + v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) + (el.dataset.suffix || "");
  };
  window.__seek = (t) => {
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = t * 1000; }
    if (window.gsap) gsap.globalTimeline.time(t, false);
    for (const tl of Object.values(window.__timelines || {})) tl && tl.time && (tl.pause(), tl.time(t, false));
    for (const el of counts) {
      const [from, to, at, span] = [Number(el.dataset.from) || 0, Number(el.dataset.to) || 0, Number(el.dataset.t) || 0, Number(el.dataset.for) || 1.2];
      const k = Math.min(1, Math.max(0, (t - at) / span));
      el.textContent = fmt(el, from + (to - from) * (1 - Math.pow(1 - k, 3)));
    }
    if (typeof window.__frame === "function") window.__frame(t);
    return document.fonts.ready;
  };
})();
</script></body></html>`;
}

/** The words said over a piece, each wrapped to come in when it is said; text not said comes in with the first. */
function said(text: string, start: number, words: { text: string; start: number }[]): string {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  let from = 0;
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word, i) => {
      // The next time this word is said, in order; else just after the word before.
      const k = words.findIndex((w, j) => j >= from && norm(w.text) === norm(word));
      const t = k >= 0 ? words[k]!.start : start + i * 0.08;
      if (k >= 0) from = k + 1;
      return `<span class="w" data-t="${Math.max(start, t).toFixed(2)}">${escape(word)}</span>`;
    })
    .join(" ");
}

const AREA: Record<Piece["area"], string> = {
  full: "inset: 0;",
  top: "left: 0; right: 0; top: 0; height: 33.3%;",
  middle: "left: 0; right: 0; top: 33.3%; height: 33.3%;",
  bottom: "left: 0; right: 0; bottom: 0; height: 33.3%;",
  left: "left: 0; top: 0; bottom: 0; width: 50%;",
  right: "right: 0; top: 0; bottom: 0; width: 50%;",
};

/** A piece as a composition, for when the planner (Apple's on-device model) picks a kind rather than writing HTML. */
export function template(p: Piece, words: { text: string; start: number }[], env: Pick<PageEnv, "width" | "height">): string {
  const u = Math.min(env.width / 1920, env.height / 1080);
  const area = (inner: string, place = "align-items: center; justify-content: center; text-align: center;") =>
    `<div style="position: absolute; ${AREA[p.area]} display: flex; flex-direction: column; ${place} padding: ${Math.round(60 * u)}px; box-sizing: border-box;">${inner}</div>`;
  const heading = (size: number) => `font-family: var(--heading); font-weight: var(--heading-weight); font-size: ${Math.round(size * u)}px; line-height: 1.05; text-shadow: var(--shadow);`;
  const t0 = p.start;
  switch (p.kind) {
    case "title":
      return area(
        `<div style="${heading(150)}">${said(p.text, t0, words)}</div>` +
          (p.detail ? `<div class="in" data-t="${(t0 + 0.4).toFixed(2)}" style="margin-top: ${Math.round(20 * u)}px; font-size: ${Math.round(52 * u)}px; opacity: 0.85; text-shadow: var(--shadow);">${escape(p.detail)}</div>` : ""),
      );
    case "lowerThird":
      return area(
        `<div class="in" data-t="${t0.toFixed(2)}" style="background: var(--card); border-left: ${Math.round(10 * u)}px solid var(--accent); border-radius: ${Math.round(8 * u)}px; padding: ${Math.round(26 * u)}px ${Math.round(40 * u)}px; box-shadow: var(--shadow); text-align: left;">` +
          `<div style="${heading(76)} text-shadow: none;">${said(p.text, t0, words)}</div>` +
          (p.detail ? `<div class="in" data-t="${(t0 + 0.3).toFixed(2)}" style="margin-top: ${Math.round(8 * u)}px; font-size: ${Math.round(40 * u)}px; opacity: 0.8;">${escape(p.detail)}</div>` : "") +
          `</div>`,
        `justify-content: flex-end; align-items: flex-start; padding-bottom: ${Math.round(110 * u)}px;`,
      );
    case "number": {
      const decimals = Number.isInteger(p.value) ? 0 : Math.min(2, (String(p.value).split(".")[1] ?? "").length);
      return area(
        `<div class="in count" data-t="${t0.toFixed(2)}" data-from="0" data-to="${p.value}" data-for="${Math.min(1.6, Math.max(0.4, (p.end - p.start) * 0.45)).toFixed(2)}" data-decimals="${decimals}" data-prefix="${escape(p.prefix)}" data-suffix="${escape(p.suffix)}" style="${heading(260)} color: var(--accent);"></div>` +
          (p.text ? `<div style="margin-top: ${Math.round(12 * u)}px; font-size: ${Math.round(56 * u)}px; text-shadow: var(--shadow);">${said(p.text, t0 + 0.3, words)}</div>` : ""),
      );
    }
    case "list":
      return area(
        `<div style="display: flex; flex-direction: column; gap: ${Math.round(22 * u)}px; text-align: left;">` +
          p.items
            .filter((it) => it.trim())
            .slice(0, 5)
            .map(
              (it, i) =>
                `<div style="display: flex; align-items: center; gap: ${Math.round(24 * u)}px; font-size: ${Math.round(70 * u)}px; text-shadow: var(--shadow);"><span class="in" data-t="${(t0 + i * 0.25).toFixed(2)}" style="width: ${Math.round(22 * u)}px; height: ${Math.round(22 * u)}px; border-radius: 50%; background: var(--accent);"></span><span>${said(it, t0 + i * 0.25, words)}</span></div>`,
            )
            .join("") +
          `</div>`,
      );
    case "text":
      return area(`<div style="font-size: ${Math.round(84 * u)}px; font-weight: 600; text-shadow: var(--shadow);">${said(p.text, t0, words)}</div>`);
  }
}
