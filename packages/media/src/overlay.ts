import { tool } from "./tool";

/** How an overlay video meets a cut, read from its frames once (when it joins the library). */
export interface OverlayInfo {
  /** Light on black (`screen`), laid on by its transparency (`alpha`), or a reveal (`matte`). */
  mode: "screen" | "alpha" | "matte";
  /** A matte that reveals where the overlay is dark (ink spreading on white) rather than bright. */
  invert: boolean;
  /** A matte read from its transparency rather than its brightness. */
  channel?: "alpha";
  /** The second to put on the cut. */
  at: number;
  /** A length across the cut holding its strongest part (for a matte, twice its reveal: the reveal is its first half), seconds. */
  seconds: number;
  duration: number;
  width: number;
  height: number;
  /** Times its own speed it plays at: a reveal too long for a transition is sped up to fit. */
  speed: number;
  /** How much of the frame it covers at its fullest, 0–1: a matte below 1 leaves the rest to fade in at its end. */
  cover: number;
}

const RATE = 10;
const [W, H] = [64, 36];

/** Reads an overlay video's frames small to tell how it is laid on and where its peak is. */
export async function analyzeOverlay(path: string): Promise<OverlayInfo> {
  const probe = Bun.spawn([tool("ffprobe"), "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,pix_fmt:format=duration", "-of", "json", "-protocol_whitelist", "file", path], { stdout: "pipe", stderr: "pipe" });
  const meta = JSON.parse(await new Response(probe.stdout).text()) as { streams?: { width: number; height: number; pix_fmt?: string }[]; format?: { duration?: string } };
  const stream = meta.streams?.[0];
  if ((await probe.exited) !== 0 || !stream) throw new Error(`${path} has no video`);
  const decode = Bun.spawn([tool("ffmpeg"), "-v", "error", "-protocol_whitelist", "file", "-i", path, "-vf", `fps=${RATE},scale=${W}:${H}`, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { stdout: "pipe", stderr: "pipe" });
  const raw = new Uint8Array(await new Response(decode.stdout).arrayBuffer());
  if ((await decode.exited) !== 0) throw new Error(`could not read ${path}`);
  const n = W * H;
  const frames = Math.floor(raw.length / (n * 4));
  if (!frames) throw new Error(`${path} has no frames`);
  const luma = (f: number, i: number) => {
    const o = (f * n + i) * 4;
    return (0.2126 * raw[o]! + 0.7152 * raw[o + 1]! + 0.0722 * raw[o + 2]!) / 255;
  };
  const per = (fn: (f: number, i: number) => number) => Array.from({ length: frames }, (_, f) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += fn(f, i);
    return s / n;
  });
  const duration = Number(meta.format?.duration) || frames / RATE;
  const base = { duration, width: stream.width, height: stream.height };
  const second = (f: number) => Math.min(duration, f / RATE);
  const argmax = (xs: number[]) => xs.reduce((b, x, i) => (x > xs[b]! ? i : b), 0);

  // A reveal grows until it covers the frame and stays; light on black blooms and fades.
  const reveal = (cover: number[], invert: boolean, channel?: "alpha"): OverlayInfo | undefined => {
    const top = Math.max(...cover);
    const first = cover[0]!;
    const last = cover[frames - 1]!;
    if (top - first < 0.4 || last < top * 0.85) return;
    const rel = (x: number) => (x - first) / (top - first);
    const start = cover.findIndex((x) => rel(x) >= 0.05);
    const full = cover.findIndex((x) => rel(x) >= 0.95);
    // The reveal runs up to the cut, as the built-in reveals do: the shot going out often has nothing past its end.
    const reveal = Math.max(0.2, (full - start) / RATE);
    // Past 10 s a reveal starts partway in rather than play faster than recipes allow.
    return { mode: "matte", invert, ...(channel ? { channel } : {}), at: second(full), seconds: Math.min(5, 2 * reveal), speed: Math.min(4, Math.max(1, reveal / 2.5)), cover: top, ...base };
  };
  const light = (energy: number[], mode: "screen" | "alpha"): OverlayInfo => {
    // The middle of a plateau at the top, not whichever of its frames compression left brightest.
    const top = argmax(energy);
    let [p0, p1] = [top, top];
    while (p0 > 0 && energy[p0 - 1]! >= energy[top]! * 0.98) p0--;
    while (p1 < frames - 1 && energy[p1 + 1]! >= energy[top]! * 0.98) p1++;
    const peak = Math.round((p0 + p1) / 2);
    const half = energy[top]! / 2;
    let [a, b] = [peak, peak];
    while (a > 0 && energy[a - 1]! >= half) a--;
    while (b < frames - 1 && energy[b + 1]! >= half) b++;
    return { mode, invert: false, at: second(peak), seconds: Math.min(3, Math.max(0.4, (b - a + 1) / RATE)), speed: 1, cover: energy[top]!, ...base };
  };

  const alpha = per((f, i) => raw[(f * n + i) * 4 + 3]! / 255);
  if (/a/.test((stream.pix_fmt ?? "").replace(/^(gray|gbr)/, "")) && Math.min(...alpha) < 0.98) return reveal(alpha, false, "alpha") ?? light(alpha, "alpha");
  const mean = per(luma);
  if (mean[0]! > 0.5) {
    const dark = per((f, i) => (luma(f, i) < 0.5 ? 1 : 0));
    const r = reveal(dark, true);
    if (r) return r;
  }
  return reveal(per((f, i) => (luma(f, i) >= 0.5 ? 1 : 0)), false) ?? light(mean, "screen");
}
