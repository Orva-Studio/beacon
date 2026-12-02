import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tool } from "@beacon/media";
import { renderProject } from "@beacon/render";
import { secondsToTicks, type Clip } from "@beacon/model";
import { LocalCore } from "../src";

const dir = mkdtempSync(join(tmpdir(), "beacon-transitions-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function solid(name: string, rgb: [number, number, number]): Promise<string> {
  const path = join(dir, `${name}.png`);
  const px = new Uint8Array(320 * 180 * 3).map((_, i) => rgb[i % 3]!);
  const p = Bun.spawn([tool("ffmpeg"), "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "320x180", "-i", "-", "-frames:v", "1", path], { stdin: px });
  expect(await p.exited).toBe(0);
  return path;
}

async function rgba(png: string): Promise<Uint8Array> {
  const p = Bun.spawn([tool("ffmpeg"), "-v", "error", "-i", png, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { stdout: "pipe" });
  return new Uint8Array(await new Response(p.stdout).arrayBuffer());
}

test("a transition at a cut works on the whole picture: Dip is black at the cut, Flash white, and Apply to All covers only cuts every track shares", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache") });
  const h = await core.create({ path: join(dir, "t.beproj") });
  const [red, blue] = [await solid("red", [255, 0, 0]), await solid("blue", [0, 0, 255])];
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  const media = () => all().filter((c) => c.assetId);

  // Red 0–2 s, blue 2–4 s, red 4–6 s on one track: cuts at 2 s and 4 s.
  const a = await core.import(h, [red, blue, red]);
  const [ra, b, rb] = a.assets as string[];
  await core.run(h, "clip.remove", { clips: media().map((c) => c.id) });
  const track = (await core.run(h, "track.add", { name: "Main", index: 0 })).results[0];
  for (const [i, asset] of [ra, b, rb].entries()) await core.run(h, "clip.add", { track, type: "image", assetId: asset, start: i * 2, duration: 2 });
  expect(media().length).toBe(3);

  // No cut near the playhead is still a cut: the nearest one, 2 s, with the Dip's own length centred on it.
  await expect(core.run(h, "edit.addTransition", { kind: "dip" })).resolves.toBeDefined();
  let t = all().find((c) => c.type === "transition")!;
  expect(t.start + t.duration / 2).toBe(secondsToTicks(2));
  expect(t.duration).toBe(secondsToTicks(0.6));
  expect(core.doc(h).tracks.find((x) => x.clips.includes(t))!.name).toBe("Transitions");
  expect((await core.session(h)).selection).toEqual([t.id]);

  const { width, height } = core.doc(h).settings;
  const fps = core.doc(h).settings.fps;
  const frameOf = (s: number) => Math.round((s * fps.num) / fps.den);
  let n = 0;
  const middle = async (s: number) => {
    const name = `f${n++}`;
    const f = frameOf(s);
    await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir: join(dir, name) }, frames: [f], cacheDir: core.cacheDir });
    const px = await rgba(join(dir, name, `f${String(f).padStart(6, "0")}.png`));
    const i = ((height / 2) * width + width / 2) * 4;
    return [...px.subarray(i, i + 3)];
  };
  const near = (got: number[], want: number[], by = 12) => expect(got.every((v, i) => Math.abs(v - want[i]!) <= by), `${got} ≈ ${want}`).toBe(true);

  near(await middle(1), [255, 0, 0]);
  near(await middle(2), [0, 0, 0]);
  near(await middle(3), [0, 0, 255]);

  // Another kind at the same cut replaces it, keeping the clip; Flash is white at the cut.
  await core.run(h, "edit.addTransition", { kind: "flash", time: 2.1 });
  expect(all().filter((c) => c.type === "transition").length).toBe(1);
  t = all().find((c) => c.type === "transition")!;
  expect(t.props.transition).toMatchObject({ kind: "flash", color: [1, 1, 1, 1] });
  near(await middle(2), [255, 255, 255], 40);

  // Every kind's pass compiles and draws something at its cut.
  for (const kind of ["zoom", "whip", "shake", "glitch", "blur"]) {
    await core.run(h, "edit.addTransition", { kind, time: 2 });
    const px = await middle(2.05);
    expect(px.some((v) => v > 30), kind).toBe(true);
  }

  // A second track cut only at 4 s's neighbour: a clip running across 4 s keeps that cut from Apply to All.
  const over = (await core.run(h, "track.add", { name: "Over" })).results[0] as string;
  await core.run(h, "clip.add", { track: over, type: "image", assetId: b, start: 3.5, duration: 1 });
  await core.run(h, "edit.addTransition", { kind: "dip", time: 2 });
  t = all().find((c) => c.type === "transition")!;
  await expect(core.run(h, "edit.transitionToAll", { clip: t.id })).rejects.toThrow("no other cuts where every track cuts together");
  await core.run(h, "clip.remove", { clips: all().filter((c) => c.start === secondsToTicks(3.5)).map((c) => c.id) });
  await core.run(h, "edit.transitionToAll", { clip: t.id });
  const placed = all().filter((c) => c.type === "transition");
  expect(placed.map((c: Clip) => c.start + c.duration / 2).sort((x, y) => x - y)).toEqual([secondsToTicks(2), secondsToTicks(4)]);
  expect(placed.every((c) => (c.props.transition as { kind: string }).kind === "dip" && c.duration === t.duration)).toBe(true);
  near(await middle(4), [0, 0, 0]);

  // One undo takes Apply to All back.
  await core.undo(h);
  expect(all().filter((c) => c.type === "transition").length).toBe(1);
  await core.close(h);
}, 120_000);

test("a transition on a clip's edge: at a cut, out of the clip before and into the one after, the two halves set together; alone, on that clip only", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache-clip") });
  const h = await core.create({ path: join(dir, "clip.beproj") });
  const [red, blue] = [await solid("red2", [255, 0, 0]), await solid("blue2", [0, 0, 255])];
  const a = await core.import(h, [red, blue]);
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  await core.run(h, "clip.remove", { clips: all().filter((c) => c.assetId).map((c) => c.id) });
  const track = (await core.run(h, "track.add", { name: "Main", index: 0 })).results[0];
  const [r, b] = a.assets as string[];
  const ra = (await core.run(h, "clip.add", { track, type: "image", assetId: r, start: 0, duration: 2 })).results[0] as string;
  const bb = (await core.run(h, "clip.add", { track, type: "image", assetId: b, start: 2, duration: 2 })).results[0] as string;
  const clip = (id: string) => all().find((c) => c.id === id)!;

  // Near the red clip's end, at the cut: a Dip going out of red and into blue, half the kind's length each, both
  // selected in red's fx tab; no track made.
  await core.run(h, "edit.addTransition", { kind: "dip", clip: ra, time: 1.8 });
  expect(clip(ra).effects).toMatchObject([{ type: "transition-out", params: { kind: "dip", duration: 0.3, color: [0, 0, 0, 1] } }]);
  expect(clip(bb).effects).toMatchObject([{ type: "transition-in", params: { kind: "dip", duration: 0.3, color: [0, 0, 0, 1] } }]);
  expect(core.doc(h).tracks.some((t) => t.name === "Transitions")).toBe(false);
  const s = await core.session(h);
  expect(s.selection).toEqual([ra, bb]);
  expect(s.effects).toEqual([{ clip: ra, id: clip(ra).effects[0]!.id }, { clip: bb, id: clip(bb).effects[0]!.id }]);
  expect(s.inspector).toBe("effects");

  const { width, height, fps } = core.doc(h).settings;
  let n = 0;
  const middle = async (sec: number) => {
    const name = `c${n++}`;
    const f = Math.round((sec * fps.num) / fps.den);
    await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir: join(dir, name) }, frames: [f], cacheDir: core.cacheDir });
    const px = await rgba(join(dir, name, `f${String(f).padStart(6, "0")}.png`));
    const i = ((height / 2) * width + width / 2) * 4;
    return [...px.subarray(i, i + 3)];
  };
  const near = (got: number[], want: number[], by = 12) => expect(got.every((v, i) => Math.abs(v - want[i]!) <= by), `${got} ≈ ${want}`).toBe(true);
  near(await middle(1.5), [255, 0, 0]);
  near(await middle(1.95), [0, 0, 0], 30);
  near(await middle(2), [0, 0, 0], 30);
  near(await middle(2.5), [0, 0, 255]);

  // From the blue clip's start: a Flash across the same cut, both halves changed, white at the cut.
  await core.run(h, "edit.addTransition", { kind: "flash", clip: bb, time: 2.1, duration: 0.4 });
  expect(clip(bb).effects).toMatchObject([{ type: "transition-in", params: { kind: "flash", duration: 0.4, color: [1, 1, 1, 1] } }]);
  expect(clip(ra).effects).toMatchObject([{ type: "transition-out", params: { kind: "flash", duration: 0.4 } }]);
  near(await middle(2), [255, 255, 255], 20);
  near(await middle(3), [0, 0, 255]);

  // Trimmed, each half stays on its edge.
  await core.run(h, "clip.trim", { clip: ra, end: 1.5 });
  expect((await middle(1.48))[1]).toBeGreaterThan(120);
  near(await middle(1), [255, 0, 0]);

  // With no clip across its edge now, a transition there goes on that clip only, keeping its length.
  await core.run(h, "edit.addTransition", { kind: "zoom", clip: ra, time: 1.4 });
  expect(clip(ra).effects).toMatchObject([{ type: "transition-out", params: { kind: "zoom", duration: 0.4 } }]);
  expect(clip(bb).effects).toMatchObject([{ type: "transition-in", params: { kind: "flash" } }]);
  await core.close(h);
}, 120_000);
