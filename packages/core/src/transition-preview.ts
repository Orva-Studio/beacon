import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tool } from "@beacon/media";

/**
 * Two sample shots a transition preview runs between: a warm sunset and a cool sea, drawn here so nothing outside
 * Beacon is needed (the Transitions panel's built-in strips and the ones made when an agent saves a recipe).
 */
let W = 1152;
let H = 768;
type RGB = [number, number, number];
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const gradient = (stops: [number, RGB][], t: number): RGB => {
  for (let i = 1; i < stops.length; i++) if (t <= stops[i]![0]) return mix(stops[i - 1]![1], stops[i]![1], clamp01((t - stops[i - 1]![0]) / (stops[i]![0] - stops[i - 1]![0])));
  return stops.at(-1)![1];
};

/** A warm sunset over hills. */
export function sunset(x: number, y: number): RGB {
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
export function sea(x: number, y: number): RGB {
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
  const p = Bun.spawn([tool("ffmpeg"), "-nostdin", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-i", "-", "-frames:v", "1", "-y", path], { stdin: px });
  if ((await p.exited) !== 0) throw new Error(`couldn't write ${path}`);
  return path;
}

/** The two sample shots as PNGs `w`×`h` in `dir`: [sunset, sea]. */
export async function samplePictures(dir: string, w: number, h: number): Promise<[string, string]> {
  [W, H] = [w, h];
  mkdirSync(dir, { recursive: true });
  return [await picture("a", sunset, dir), await picture("b", sea, dir)];
}

/** A scratch folder, removed after `run`. */
export async function scratch<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "beacon-preview-"));
  try {
    return await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A PNG cut to a palette of 128 colours: a preview kept in the preferences at about a quarter of the size. */
export async function palettePng(png: Uint8Array): Promise<Uint8Array> {
  const p = Bun.spawn([tool("ffmpeg"), "-nostdin", "-v", "error", "-f", "png_pipe", "-i", "-", "-vf", "split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a", "-f", "image2pipe", "-c:v", "png", "-"], {
    stdin: png,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text()]);
  if ((await p.exited) !== 0 || !out.byteLength) throw new Error(`couldn't make the preview: ${err.trim()}`);
  return new Uint8Array(out);
}
