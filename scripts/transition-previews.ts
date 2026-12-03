/**
 * The Transitions panel's previews, rendered by Beacon itself: each transition and each of its styles between two
 * sample shots (drawn here, so nothing outside the repo is needed), as a strip of frames.
 *
 *   bun scripts/transition-previews.ts [kind[:style]...]   render every one, or those named, then write the CSS
 *   bun scripts/transition-previews.ts css                 only write the CSS
 *
 * Writes `packages/ui/src/transition-art/<kind>[--<style>].webp` (192×128 frames side by side, 20 a second), their
 * frame counts in `frames.json`, and
 * `transition-art.css`, a class per strip (`tr-<kind>`, `tr-<kind>--<style>`). The strips are files beside the view's
 * styles.css (copied there by the app's build; served by the UI harness), not inlined: only the tiles on screen load
 * theirs. The strip's middle frame is the still; hovering plays it (`.tr-sprite` in styles.css). Run it after
 * changing a recipe.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { renderProject } from "@beacon/render";
import { LocalCore } from "@beacon/core";
import { BUILTIN, type Recipe } from "@beacon/features";

const OUT = join(import.meta.dir, "../packages/ui/src/transition-art");
const [W, H] = [1152, 768];
const FPS = 20;
/** Frames of the shot before and after the transition, so the loop reads as a cut between two shots. */
const [LEAD, TAIL] = [5, 9];

type RGB = [number, number, number];
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const gradient = (stops: [number, RGB][], t: number): RGB => {
  for (let i = 1; i < stops.length; i++) if (t <= stops[i]![0]) return mix(stops[i - 1]![1], stops[i]![1], clamp01((t - stops[i - 1]![0]) / (stops[i]![0] - stops[i - 1]![0])));
  return stops.at(-1)![1];
};

/** A warm sunset over hills. */
function sunset(x: number, y: number): RGB {
  const u = x / W, v = y / H;
  let c = gradient([[0, [0.16, 0.09, 0.33]], [0.35, [0.62, 0.22, 0.48]], [0.55, [0.98, 0.45, 0.38]], [0.66, [1, 0.72, 0.38]]], v);
  const d = Math.hypot((u - 0.62) * (W / H), v - 0.56);
  c = mix(c, [1, 0.93, 0.7], clamp01(Math.exp(-d * d * 60) * 0.8 + (d < 0.085 ? 1 : 0)));
  const far = 0.63 + 0.04 * Math.sin(u * 7 + 1) + 0.02 * Math.sin(u * 19);
  const near = 0.74 + 0.06 * Math.sin(u * 4.5 + 2.5) + 0.015 * Math.sin(u * 23);
  if (v > far) c = mix([0.5, 0.24, 0.42], [0.38, 0.17, 0.36], clamp01((v - far) * 6));
  if (v > near) c = mix([0.2, 0.09, 0.24], [0.1, 0.04, 0.13], clamp01((v - near) * 4));
  return c;
}

/** A cool, bright sea with a sail. */
function sea(x: number, y: number): RGB {
  const u = x / W, v = y / H;
  let c = gradient([[0, [0.16, 0.45, 0.9]], [0.52, [0.7, 0.88, 1]]], v);
  for (const [cx, cy, sx, sy] of [[0.25, 0.2, 0.14, 0.05], [0.35, 0.24, 0.1, 0.04], [0.72, 0.14, 0.16, 0.045], [0.82, 0.18, 0.09, 0.035]] as const) {
    const g = Math.exp(-(((u - cx) / sx) ** 2) - ((v - cy) / sy) ** 2);
    c = mix(c, [1, 1, 1], clamp01(g * 1.4));
  }
  if (v > 0.52) {
    c = gradient([[0.52, [0.12, 0.52, 0.72]], [1, [0.02, 0.2, 0.38]]], v);
    const shimmer = Math.sin(v * 320 + Math.sin(u * 30) * 2) * Math.exp(-(((u - 0.62) / 0.2) ** 2));
    c = mix(c, [0.85, 0.97, 1], clamp01(shimmer * 0.35));
  }
  const island = 0.52 - 0.06 * Math.exp(-(((u - 0.18) / 0.1) ** 2));
  if (v > island && v <= 0.525) c = [0.1, 0.32, 0.26];
  // A sail: a white triangle on a dark hull.
  const [bx, by] = [0.66, 0.6];
  if (v < by && v > by - 0.16 && u > bx && u < bx + (v - (by - 0.16)) * 0.55) c = [0.98, 0.98, 0.96];
  if (v >= by && v < by + 0.02 && u > bx - 0.04 && u < bx + 0.13) c = [0.12, 0.1, 0.12];
  return c;
}

async function picture(name: string, draw: (x: number, y: number) => RGB, dir: string): Promise<string> {
  const px = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const c = draw(x, y);
      const i = (y * W + x) * 3;
      for (let k = 0; k < 3; k++) px[i + k] = Math.round(clamp01(c[k]!) * 255);
    }
  const path = join(dir, `${name}.png`);
  const p = Bun.spawn(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-i", "-", "-frames:v", "1", "-y", path], { stdin: px });
  if ((await p.exited) !== 0) throw new Error(`couldn't write ${path}`);
  return path;
}

/** Each strip's frame count and still, by name. */
const counts = (): Record<string, { n: number; still: number }> => {
  try {
    return JSON.parse(readFileSync(join(OUT, "frames.json"), "utf8"));
  } catch {
    return {};
  }
};

/**
 * The frame that shows the transition best: the furthest from both shots (mid-transition, not after it's done, as an
 * eased one is by its middle), with detail in it (not a dip's black or a flash's white).
 */
async function still(dir: string): Promise<number> {
  const p = Bun.spawn(["ffmpeg", "-v", "error", "-pattern_type", "glob", "-i", join(dir, "*.png"), "-vf", "scale=48:32", "-f", "rawvideo", "-pix_fmt", "gray", "-"], { stdout: "pipe" });
  const px = new Uint8Array(await new Response(p.stdout).arrayBuffer());
  const size = 48 * 32;
  const frames = Array.from({ length: px.length / size }, (_, i) => px.subarray(i * size, (i + 1) * size));
  const diff = (a: Uint8Array, b: Uint8Array) => a.reduce((t, x, i) => t + Math.abs(x - b[i]!), 0) / size / 255;
  const spread = (a: Uint8Array) => {
    const m = a.reduce((t, x) => t + x, 0) / size;
    return Math.sqrt(a.reduce((t, x) => t + (x - m) ** 2, 0) / size) / 255;
  };
  const [a, b] = [frames[0]!, frames.at(-1)!];
  let best = Math.floor(frames.length / 2), score = -1;
  frames.forEach((f, i) => {
    const s = Math.min(diff(f, a), diff(f, b)) * spread(f) ** 1.5;
    if (s > score) [best, score] = [i, s];
  });
  return best;
}

function css() {
  const files = readdirSync(OUT).filter((f) => f.endsWith(".webp")).sort();
  const rules = files.map((f) => {
    const name = basename(f, ".webp");
    const { n, still } = counts()[name]!;
    const mid = still / (n - 1);
    return `.tr-${name} {\n  background-image: url("transition-art/${f}");\n  --tr-n: ${n};\n  --tr-mid: ${(mid * 100).toFixed(2)}%;\n}`;
  });
  writeFileSync(join(OUT, "transition-art.css"), `/* Generated by scripts/transition-previews.ts. */\n${rules.join("\n")}\n`);
  console.log(`transition-art.css: ${files.length} previews`);
}

const wanted = Bun.argv.slice(2);
if (wanted[0] === "css") {
  css();
  process.exit(0);
}
const all = Object.entries(BUILTIN as Record<string, Recipe>).flatMap(([kind, r]) => (r.styles ? Object.keys(r.styles).map((s, i) => (i === 0 ? kind : `${kind}:${s}`)) : [kind]));
const names = wanted.length ? wanted : all;
const unknown = names.filter((n) => !all.includes(n) && !all.includes(n.split(":")[0]!));
if (unknown.length) throw new Error(`no transition ${unknown.join(", ")}`);

mkdirSync(OUT, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "beacon-previews-"));
try {
  const core = new LocalCore({ cacheDir: join(work, "cache") });
  const h = await core.create({ path: join(work, "p.beproj") });
  await core.run(h, "project.settings.set", { width: 576, height: 384, fps: { num: FPS, den: 1 } });
  const [a, b] = (await core.import(h, [await picture("a", sunset, work), await picture("b", sea, work)])).assets as string[];
  const clips = () => core.doc(h).tracks.flatMap((t) => t.clips);
  await core.run(h, "clip.remove", { clips: clips().filter((c) => c.assetId).map((c) => c.id) });
  const track = (await core.run(h, "track.add", { name: "Main", index: 0 })).results[0];
  await core.run(h, "clip.add", { track, type: "image", assetId: a, start: 0, duration: 3 });
  await core.run(h, "clip.add", { track, type: "image", assetId: b, start: 3, duration: 3 });
  for (const name of names) {
    const [kind, style] = name.split(":") as [string, string | undefined];
    await core.run(h, "edit.addTransition", { kind, time: 3, ...(style ? { style } : {}) });
    const t = clips().find((c) => c.type === "transition")!;
    const first = Math.round((t.start / 705_600_000) * FPS) - LEAD;
    const last = Math.round(((t.start + t.duration) / 705_600_000) * FPS) + TAIL;
    const frames = Array.from({ length: last - first }, (_, i) => first + i);
    const dir = join(work, name.replace(":", "--"));
    await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir }, frames, cacheDir: core.cacheDir });
    const file = join(OUT, `${name.replace(":", "--")}.webp`);
    const p = Bun.spawn(["ffmpeg", "-v", "error", "-y", "-pattern_type", "glob", "-i", join(dir, "*.png"), "-vf", `scale=192:128:flags=lanczos,tile=${frames.length}x1`, "-frames:v", "1", "-c:v", "libwebp", "-quality", "74", file]);
    if ((await p.exited) !== 0) throw new Error(`couldn't encode ${name}`);
    writeFileSync(join(OUT, "frames.json"), JSON.stringify({ ...counts(), [name.replace(":", "--")]: { n: frames.length, still: await still(dir) } }) + "\n");
    await core.undo(h);
    console.log(name, frames.length);
  }
  await core.close(h);
} finally {
  rmSync(work, { recursive: true, force: true });
}
css();
