import { afterAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { tool } from "@beacon/media";
import { DerivedData } from "@beacon/render";
import { LocalCore } from "../src";

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const AUDIO = join(FIXTURES, "audio.m4a");
const dir = mkdtempSync(join(tmpdir(), "beacon-text-outline-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const RED = [1, 0, 0, 1];

/** Red and white pixels in a PNG, decoded by Beacon's FFmpeg. */
async function count(png: Uint8Array) {
  const path = join(dir, "frame.png");
  writeFileSync(path, png);
  const p = Bun.spawn([tool("ffmpeg"), "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { stdout: "pipe" });
  const data = new Uint8Array(await new Response(p.stdout).arrayBuffer());
  let red = 0;
  let white = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i]! > 180 && data[i + 1]! < 90 && data[i + 2]! < 90) red++;
    if (data[i]! > 200 && data[i + 1]! > 200 && data[i + 2]! > 200) white++;
  }
  return { red, white };
}

test("a text callout's outline rings its letters in its colour without covering them; line spacing moves the next line down", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache"), configDir: join(dir, "config") });
  const h = await core.create({ path: join(dir, "c.beproj") });
  const text = { text: "Beacon", font: "Helvetica Neue", weight: 700, italic: false, size: 160, color: [1, 1, 1, 1], tracking: 0, lineSpacing: 0, align: "center", valign: "center" };
  const id = (await core.run(h, "edit.addAnnotation", { type: "callout", time: 0, duration: 2, props: { callout: { shape: "text", width: 900, height: 300, cornerRadius: 8, text } } })).results[0] as string;
  const at = async () => count((await core.frame(h, 0.5, { width: 960 })).png);
  const plain = await at();
  expect(plain.red).toBe(0);
  expect(plain.white).toBeGreaterThan(1000);

  const set = (fields: object) => core.run(h, "clip.set", { clips: [id], props: { callout: { text: { ...text, ...fields } } } });
  await set({ outline: { color: RED, width: 8 } });
  const ringed = await at();
  expect(ringed.red).toBeGreaterThan(plain.white * 0.3);
  expect(Math.abs(ringed.white - plain.white) / plain.white).toBeLessThan(0.15);
  // A transparent outline draws exactly what no outline does.
  await set({ outline: { color: [1, 0, 0, 0], width: 8 } });
  expect(await at()).toEqual(plain);

  const gap = async (lineSpacing: number) => {
    await set({ text: "Two\nlines", lineSpacing });
    const [a, b] = (await core.query(h, "callout.textLayout", { clip: id })) as { top: number }[];
    return b!.top - a!.top;
  };
  expect((await gap(40)) - (await gap(0))).toBeCloseTo(40, 0);
  await core.close(h);
}, 60_000);

test.skipIf(!existsSync(AUDIO))("captions take an outline, in the classic look and word by word, and line spacing parts their lines", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache2"), configDir: join(dir, "config2") });
  const h = await core.create({ path: join(dir, "p.beproj") });
  copyFileSync(AUDIO, join(dir, "talk.m4a"));
  const r = await core.import(h, [join(dir, "talk.m4a")], { at: 0 });
  for (const j of r.jobs) await core.cancelJob(j).catch(() => {});
  const asset = core.doc(h).assets[r.assets[0]!]!;
  const words = ["Especially", "with", "AI-generated", "content"].map((text, i) => ({ text, start: 0.2 + i * 0.3, end: 0.4 + i * 0.3, p: 1 }));
  mkdirSync(join(core.cacheDir, "derived"), { recursive: true });
  writeFileSync(new DerivedData(core.registry, core.cacheDir, () => ({}) as never).cacheFile(asset, core.registry.jobAnalyzers.get("transcript")!), JSON.stringify({ streams: { 0: { model: "test", language: "en", words, speech: words.map((w) => [w.start, w.end]) } } }));
  const [id] = (await core.run(h, "captions.create", { maxWords: 4 })).results[0] as string[];
  const at = async () => count((await core.frame(h, 1.3, { width: 960 })).png);
  // No box, no highlight: only the letters and their outline.
  await core.run(h, "captions.style", { style: { background: [0, 0, 0, 0], highlight: [0, 0, 0, 0] } });
  const plain = await at();
  expect(plain.red).toBe(0);
  await core.run(h, "captions.style", { style: { outline: RED, outlineWidth: 6 } });
  const classic = await at();
  expect(classic.red).toBeGreaterThan(plain.white * 0.3);
  expect(Math.abs(classic.white - plain.white) / plain.white).toBeLessThan(0.15);

  await core.run(h, "captions.style", { style: { reveal: "word", outline: [0, 0, 0, 0] } });
  const wordPlain = await at();
  await core.run(h, "captions.style", { style: { outline: RED } });
  const wordRinged = await at();
  expect(wordRinged.red).toBeGreaterThan(wordPlain.white * 0.3);
  expect(Math.abs(wordRinged.white - wordPlain.white) / wordPlain.white).toBeLessThan(0.15);

  // Each gap between lines parted by 50 canvas pixels: word by word, and plain.
  const layout = async () => (await core.query(h, "captions.layout", { clip: id })) as { box: { height: number }; lines: unknown[] };
  for (const reveal of ["word", "phrase"]) {
    await core.run(h, "captions.style", { style: { reveal, lineWords: reveal === "word" ? 2 : 0, maxWidth: 0.2, lineSpacing: 0 } });
    const tight = await layout();
    expect(tight.lines.length).toBeGreaterThan(1);
    await core.run(h, "captions.style", { style: { lineSpacing: 50 } });
    expect((await layout()).box.height - tight.box.height).toBeCloseTo(50 * (tight.lines.length - 1), 0);
  }
  await core.close(h);
}, 60_000);
