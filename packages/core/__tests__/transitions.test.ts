import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tool } from "@beacon/media";
import { renderProject } from "@beacon/render";
import { secondsToTicks, ticksToSeconds, type Clip } from "@beacon/model";
import { LocalCore } from "../src";
import { BUILTIN, ramped, type Recipe } from "@beacon/features";

const dir = mkdtempSync(join(tmpdir(), "beacon-transitions-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function solid(name: string, rgb: [number, number, number], [w, h] = [320, 180]): Promise<string> {
  const path = join(dir, `${name}.png`);
  const px = new Uint8Array(w * h * 3).map((_, i) => rgb[i % 3]!);
  const p = Bun.spawn([tool("ffmpeg"), "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${w}x${h}`, "-i", "-", "-frames:v", "1", path], { stdin: px });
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
  // A style with a length of its own lasts that long: Flash's Warm Sweep, 0.5 s on the cut at 4 s.
  await core.run(h, "edit.addTransition", { kind: "flash", style: "sweep", time: 4 });
  const sweep = all().find((c) => c.type === "transition" && c.start > secondsToTicks(3))!;
  // Centred on the cut, it rounds to an even count of frames.
  expect(Math.abs(ticksToSeconds(sweep.duration) - 0.5)).toBeLessThan(0.04);
  await core.undo(h);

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

  // Every kind's passes compile and draw something at its cut, the recipes of primitives too.
  for (const kind of ["zoom", "whip", "shake", "glitch", "blur", "glitch-blocks", "vhs", "rgb-split", "speed-ramp", "light-leak"]) {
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

test("two-sided transitions show both clips at once, from media past the cut: Crossfade mixes them, Slide, Push and Wipe split the frame; on a clip, over the whole picture, alone, and Apply to All on a track", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache-two") });
  const h = await core.create({ path: join(dir, "two.beproj") });
  const [red, blue] = [await solid("red3", [255, 0, 0], [1920, 1080]), await solid("blue3", [0, 0, 255], [1920, 1080])];
  const a = await core.import(h, [red, blue, red]);
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  await core.run(h, "clip.remove", { clips: all().filter((c) => c.assetId).map((c) => c.id) });
  const track = (await core.run(h, "track.add", { name: "Main", index: 0 })).results[0];
  const ids: string[] = [];
  // Red 0–2 s, blue 2–4 s, red 4–6 s: cuts at 2 s and 4 s.
  for (const [i, asset] of (a.assets as string[]).entries()) ids.push((await core.run(h, "clip.add", { track, type: "image", assetId: asset, start: i * 2, duration: 2 })).results[0] as string);
  const [r1, b1, r2] = ids as [string, string, string];
  const clip = (id: string) => all().find((c) => c.id === id)!;

  const { width, height, fps } = core.doc(h).settings;
  let n = 0;
  /** The pixels a quarter and three quarters across the middle row. */
  const at = async (sec: number) => {
    const name = `two${n++}`;
    const f = Math.round((sec * fps.num) / fps.den);
    await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir: join(dir, name) }, frames: [f], cacheDir: core.cacheDir });
    const px = await rgba(join(dir, name, `f${String(f).padStart(6, "0")}.png`));
    const get = (x: number) => [...px.subarray(((height / 2) * width + x) * 4, ((height / 2) * width + x) * 4 + 3)];
    return { left: get(Math.round(width / 4)), right: get(Math.round((width * 3) / 4)) };
  };
  const near = (got: number[], want: number[], by = 16) => expect(got.every((v, i) => Math.abs(v - want[i]!) <= by), `${got} ≈ ${want}`).toBe(true);
  const [RED, BLUE, PURPLE] = [[255, 0, 0], [0, 0, 255], [128, 0, 128]];

  // Crossfade on the red clip's end: half each side of the cut, an even mix at the cut, whole clips outside it.
  await core.run(h, "edit.addTransition", { kind: "crossfade", clip: r1, time: 1.9 });
  expect(clip(r1).effects).toMatchObject([{ type: "transition-out", params: { kind: "crossfade", duration: 0.25 } }]);
  expect(clip(b1).effects).toMatchObject([{ type: "transition-in", params: { kind: "crossfade", duration: 0.25 } }]);
  near((await at(2)).left, PURPLE, 24);
  near((await at(1.5)).left, RED);
  near((await at(2.5)).left, BLUE);

  // Slide, Push and Wipe to the left at the cut: the next shot in the right half, the last in the left.
  for (const kind of ["slide", "push", "wipe"]) {
    await core.run(h, "edit.addTransition", { kind, clip: r1, time: 1.9 });
    const { left, right } = await at(2);
    near(left, RED, 24);
    near(right, BLUE, 24);
  }

  // Apply to All from the clip's transition: the same pair at 4 s, one undo step.
  const out = clip(r1).effects[0]!;
  await core.run(h, "edit.transitionToAll", { clip: r1, effect: out.id });
  expect(clip(b1).effects.map((e) => e.type).sort()).toEqual(["transition-in", "transition-out"]);
  expect(clip(r2).effects).toMatchObject([{ type: "transition-in", params: { kind: "wipe" } }]);
  await core.undo(h);
  expect(clip(r2).effects).toEqual([]);

  // Alone (no clip across the edge): the last red clip fades to nothing over its own length.
  await core.run(h, "edit.addTransition", { kind: "crossfade", clip: r2, time: 5.9, duration: 1 });
  near((await at(5.5)).left, [128, 0, 0], 24);

  // Over the whole picture: everything before the cut mixed with everything after it.
  for (const c of [r1, b1, r2]) for (const fx of clip(c).effects) await core.run(h, "effect.remove", { clip: c, effect: fx.id });
  await core.run(h, "edit.addTransition", { kind: "crossfade", time: 4 });
  expect(all().filter((c) => c.type === "transition")).toHaveLength(1);
  near((await at(4)).left, PURPLE, 24);
  near((await at(3)).left, BLUE);
  await core.close(h);
}, 120_000);

test("a speed ramp's clocks: normal speed where they meet ordinary playback, the top speed at the cut, and the side coming in back on its own time when it ends", () => {
  const out = (t: number) => ramped("end", t, 10, 0.4, 9);
  expect(out(10)).toEqual({ time: 10, speed: 1 });
  expect(out(10.4).speed).toBe(9);
  // Past the out point by a quarter of the extra speed over the half: (9 − 1) × 0.4 / 4.
  expect(out(10.4).time).toBeCloseTo(10.4 + 0.8);
  const into = (t: number) => ramped("start", t, 20, 0.4, 9);
  expect(into(20).speed).toBe(9);
  expect(into(20).time).toBeCloseTo(20 - (8 * 0.4) / 3);
  expect(into(20.4)).toEqual({ time: 20.4, speed: 1 });
  // Always forward: never shows a moment it has passed.
  for (let t = 20; t < 20.4; t += 0.01) expect(into(t + 0.01).time).toBeGreaterThan(into(t).time);
});

test("over the whole picture, each track meets at its own cut: a graphic ending a frame before the cut below still shows going out", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache-own-cut") });
  const h = await core.create({ path: join(dir, "own-cut.beproj") });
  const paths = [await solid("red", [255, 0, 0]), await solid("blue", [0, 0, 255]), await solid("green", [0, 255, 0]), await solid("white", [255, 255, 255])];
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  const [red, blue, green, white] = (await core.import(h, paths)).assets as string[];
  await core.run(h, "clip.remove", { clips: all().filter((c) => c.assetId).map((c) => c.id) });
  const low = (await core.run(h, "track.add", { name: "Camera", index: 0 })).results[0];
  const high = (await core.run(h, "track.add", { name: "Graphics", index: 1 })).results[0];
  const frame = core.doc(h).settings.fps.den / core.doc(h).settings.fps.num;
  // The camera cuts at 2 s; the full-screen graphic over it two frames earlier.
  await core.run(h, "clip.add", { track: low, type: "image", assetId: red, start: 0, duration: 2 });
  await core.run(h, "clip.add", { track: low, type: "image", assetId: blue, start: 2, duration: 2 });
  await core.run(h, "clip.add", { track: high, type: "image", assetId: green, start: 0, duration: 2 - 2 * frame });
  await core.run(h, "clip.add", { track: high, type: "image", assetId: white, start: 2 - 2 * frame, duration: 2 + 2 * frame });
  await core.run(h, "edit.addTransition", { kind: "ink", time: 2 });
  // Lengthened by hand past the graphic's cut, as the two cuts so close leave it a frame each side.
  await core.run(h, "clip.trim", { clip: all().find((c) => c.type === "transition")!.id, start: 1.6, end: 2.4 });

  const { width, height, fps } = core.doc(h).settings;
  // Early on, the ink has only just left the bottom-right corner: the middle is still the graphic going out.
  const f = Math.round((1.7 * fps.num) / fps.den);
  await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir: join(dir, "own-cut") }, frames: [f], cacheDir: core.cacheDir });
  const px = await rgba(join(dir, "own-cut", `f${String(f).padStart(6, "0")}.png`));
  const i = ((height / 2) * width + width / 2) * 4;
  expect([...px.subarray(i, i + 3)]).toEqual([0, 255, 0]);
  await core.close(h);
});

// The user's Riemann project (2026-12-03): Ink lengthened by hand at a cut where a graphic ends a frame before the
// camera, then another kind picked in the tab, shrank back to two frames: seen scrubbing, gone in playback.
test("cuts a frame apart on two tracks are one cut: a transition there gets its own length, and another kind picked for it keeps its place and length", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache-near-cut") });
  const h = await core.create({ path: join(dir, "near-cut.beproj") });
  const paths = [await solid("red", [255, 0, 0]), await solid("blue", [0, 0, 255]), await solid("green", [0, 255, 0]), await solid("white", [255, 255, 255])];
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  const transition = () => all().find((c) => c.type === "transition")!;
  const [red, blue, green, white] = (await core.import(h, paths)).assets as string[];
  await core.run(h, "clip.remove", { clips: all().filter((c) => c.assetId).map((c) => c.id) });
  const low = (await core.run(h, "track.add", { name: "Camera", index: 0 })).results[0];
  const high = (await core.run(h, "track.add", { name: "Graphics", index: 1 })).results[0];
  const frame = core.doc(h).settings.fps.den / core.doc(h).settings.fps.num;
  await core.run(h, "clip.add", { track: low, type: "image", assetId: red, start: 0, duration: 4 });
  await core.run(h, "clip.add", { track: low, type: "image", assetId: blue, start: 4, duration: 4 });
  await core.run(h, "clip.add", { track: high, type: "image", assetId: green, start: 0, duration: 4 - frame });
  await core.run(h, "clip.add", { track: high, type: "image", assetId: white, start: 4 - frame, duration: 4 + frame });

  await core.run(h, "edit.addTransition", { kind: "ink", time: 4 });
  expect(ticksToSeconds(transition().duration)).toBeCloseTo(BUILTIN.ink.seconds, 1);

  await core.run(h, "clip.trim", { clip: transition().id, start: 3.5, end: 4.5 });
  const { id, start, duration } = transition();
  const mid = ticksToSeconds(start + duration / 2);
  // As the Transition tab's kind list runs it.
  await core.run(h, "edit.addTransition", { kind: "ripped-paper", time: mid });
  expect(transition()).toMatchObject({ id, start, duration, props: { transition: { kind: "ripped-paper" } } });
  // Given a length, it takes it.
  await core.run(h, "edit.addTransition", { kind: "dip", time: mid, duration: 0.6 });
  expect(transition().duration).toBe(secondsToTicks(0.6));
  await core.close(h);
});

test("two-picture shaders (GL Transitions ports) read both sides in one pass: Iris opens on the next shot in the middle, the last still at the corners, on a clip pair and over the whole picture; every port and style draws", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache-gl") });
  const h = await core.create({ path: join(dir, "gl.beproj") });
  const [red, blue] = [await solid("red-gl", [255, 0, 0], [1920, 1080]), await solid("blue-gl", [0, 0, 255], [1920, 1080])];
  const a = await core.import(h, [red, blue]);
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  await core.run(h, "clip.remove", { clips: all().filter((c) => c.assetId).map((c) => c.id) });
  const track = (await core.run(h, "track.add", { name: "Main", index: 0 })).results[0];
  const ids: string[] = [];
  for (const [i, asset] of (a.assets as string[]).entries()) ids.push((await core.run(h, "clip.add", { track, type: "image", assetId: asset, start: i * 2, duration: 2 })).results[0] as string);
  const { width, height, fps } = core.doc(h).settings;
  let n = 0;
  const at = async (sec: number) => {
    const name = `gl${n++}`;
    const f = Math.round((sec * fps.num) / fps.den);
    await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir: join(dir, name) }, frames: [f], cacheDir: core.cacheDir });
    const px = await rgba(join(dir, name, `f${String(f).padStart(6, "0")}.png`));
    const get = (x: number, y: number) => [...px.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
    let lit = 0;
    for (let i = 0; i < px.length; i += 4) if (Math.max(px[i]!, px[i + 1]!, px[i + 2]!) > 30) lit++;
    return { middle: get(width / 2, height / 2), corner: get(Math.round(width / 20), Math.round(height / 20)), lit: lit / (width * height) };
  };
  const near = (got: number[], want: number[], by = 16) => expect(got.every((v, i) => Math.abs(v - want[i]!) <= by), `${got} ≈ ${want}`).toBe(true);
  const [RED, BLUE] = [[255, 0, 0], [0, 0, 255]];

  await core.run(h, "edit.addTransition", { kind: "iris", clip: ids[0], time: 1.9, duration: 0.5 });
  let px = await at(2);
  near(px.middle, BLUE);
  near(px.corner, RED);
  for (const id of ids) for (const fx of all().find((c) => c.id === id)!.effects) await core.run(h, "effect.remove", { clip: id, effect: fx.id });

  await core.run(h, "edit.addTransition", { kind: "iris", time: 2, duration: 1 });
  px = await at(2);
  near(px.middle, BLUE);
  near(px.corner, RED);
  // At its first frame a shader shows the side going out as it is.
  await core.run(h, "edit.addTransition", { kind: "cube", time: 2 });
  near((await at(ticksToSeconds(all().find((c) => c.type === "transition")!.start))).middle, RED);

  for (const [kind, r] of Object.entries(BUILTIN).filter(([, r]) => (r as Recipe).combine === "shader")) {
    for (const style of [undefined, ...Object.keys((r as Recipe).styles ?? {})]) {
      await core.run(h, "edit.addTransition", { kind, time: 2, ...(style ? { style } : {}) });
      expect((await at(2.05)).lit, `${kind} ${style ?? ""}`).toBeGreaterThan(0.002);
    }
  }
  await core.close(h);
}, 240_000);

test("a transition an agent designs is saved to Yours with a rendered preview, placed by its kind with its recipe copied in, and still draws after it is deleted from Yours", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache-yours"), configDir: join(dir, "config-yours") });
  const recipe: Recipe = { name: "Centre Iris", title: "A hard circle opens on the next shot", tab: "simple", seconds: 0.5, combine: "shader", shader: { id: "circle-open", params: [0.01] }, passes: [], controls: [] };
  await expect(core.defineTransition({ ...recipe, combine: "melt" })).rejects.toThrow(/not a recipe: combine/);
  const saved = await core.defineTransition(recipe);
  expect(saved).toMatchObject({ kind: "yours-centre-iris", replaced: false });
  const yours = async () => JSON.parse((await core.preferences()).find((p) => p.id === "transitionRecipes")!.value) as { kind: string; recipe: Recipe; preview: string; frames: number }[];
  const [entry] = await yours();
  expect(entry!.recipe).toEqual(recipe);
  // A strip of 120-pixel frames, edge to edge, from the shot before to the one after.
  expect(saved.preview.width).toBe(entry!.frames * 120);
  expect(entry!.preview.length).toBeLessThan(120_000);
  expect((await core.defineTransition({ ...recipe, title: "Again" })).replaced).toBe(true);
  expect(await yours()).toHaveLength(1);
  // A long one is sampled more sparsely, not cut short: its last frame is the shot after, unlike its first.
  const long = (await core.defineTransition({ ...recipe, name: "Slow Iris", seconds: 5 })).preview;
  expect((await yours()).find((y) => y.kind === "yours-slow-iris")!.frames).toBe(40);
  const png = join(dir, "slow.png");
  await Bun.write(png, long.png);
  const strip = await rgba(png);
  // A corner, which the iris reaches last: still the shot before when the strip stopped at the cut.
  const corner = (frame: number) => [...strip.subarray((4 * long.width + frame * 120 + 4) * 4, (4 * long.width + frame * 120 + 4) * 4 + 3)];
  const [first, last] = [corner(0), corner(39)];
  expect(first.some((v, i) => Math.abs(v - last[i]!) > 40)).toBe(true);
  await core.removeTransition("yours-slow-iris");

  const h = await core.create({ path: join(dir, "yours.beproj") });
  const [red, blue] = [await solid("red-yours", [255, 0, 0], [1920, 1080]), await solid("blue-yours", [0, 0, 255], [1920, 1080])];
  const a = await core.import(h, [red, blue]);
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  await core.run(h, "clip.remove", { clips: all().filter((c) => c.assetId).map((c) => c.id) });
  const track = (await core.run(h, "track.add", { name: "Main", index: 0 })).results[0];
  const ids: string[] = [];
  for (const [i, asset] of (a.assets as string[]).entries()) ids.push((await core.run(h, "clip.add", { track, type: "image", assetId: asset, start: i * 2, duration: 2 })).results[0] as string);
  expect(await core.query(h, "transition.yours", {})).toEqual([{ kind: "yours-centre-iris", name: "Centre Iris", title: "Again", tab: "simple", saved: expect.any(String) }]);
  expect(await core.query(h, "transition.recipe", { kind: "iris" })).toEqual(BUILTIN.iris);

  const { width, height, fps } = core.doc(h).settings;
  let n = 0;
  const at = async (sec: number) => {
    const name = `yours${n++}`;
    const f = Math.round((sec * fps.num) / fps.den);
    await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir: join(dir, name) }, frames: [f], cacheDir: core.cacheDir });
    const px = await rgba(join(dir, name, `f${String(f).padStart(6, "0")}.png`));
    const get = (x: number, y: number) => [...px.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
    return { middle: get(width / 2, height / 2), corner: get(Math.round(width / 20), Math.round(height / 20)) };
  };
  const near = (got: number[], want: number[], by = 16) => expect(got.every((v, i) => Math.abs(v - want[i]!) <= by), `${got} ≈ ${want}`).toBe(true);
  const [RED, BLUE] = [[255, 0, 0], [0, 0, 255]];

  await core.run(h, "edit.addTransition", { kind: "yours-centre-iris", time: 2 });
  const t = all().find((c) => c.type === "transition")!;
  expect(t.props.transition).toMatchObject({ kind: "yours-centre-iris", recipe: { ...recipe, title: "Again" } });
  expect(ticksToSeconds(t.duration)).toBeCloseTo(0.5, 1);
  let px = await at(2);
  near(px.middle, BLUE);
  near(px.corner, RED);

  // Deleted from Yours: the project keeps its copy, and draws it the same; it can't be placed again.
  expect(await core.removeTransition("yours-centre-iris")).toBe(true);
  expect(await yours()).toEqual([]);
  px = await at(2);
  near(px.middle, BLUE);
  near(px.corner, RED);
  await expect(core.run(h, "edit.addTransition", { kind: "yours-centre-iris", time: 2 })).rejects.toThrow(/no transition "yours-centre-iris"/);
  await expect(core.run(h, "edit.addTransition", { kind: "melt", time: 2 })).rejects.toThrow(/no transition "melt"/);

  // On a clip's edge at the cut: both halves carry the recipe.
  await core.run(h, "clip.remove", { clips: [t.id] });
  await core.defineTransition(recipe);
  await core.run(h, "edit.addTransition", { kind: "yours-centre-iris", clip: ids[0], time: 1.9 });
  const halves = all().flatMap((c) => c.effects.filter((e) => e.type.startsWith("transition-")));
  expect(halves).toHaveLength(2);
  for (const fx of halves) expect(fx.params).toMatchObject({ kind: "yours-centre-iris", recipe });
  px = await at(2);
  near(px.middle, BLUE);
  near(px.corner, RED);
  await core.close(h);
}, 60_000);

test("a project saved by v0.24 (transitions data version 1) opens unchanged and its transitions still draw: a Dip over the picture, a Whip on two clips' edges", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache-v1") });
  const path = join(dir, "v1.beproj");
  let h = await core.create({ path });
  const [red, blue] = [await solid("red-v1", [255, 0, 0]), await solid("blue-v1", [0, 0, 255])];
  const media = () => core.doc(h).tracks.flatMap((t) => t.clips).filter((c) => c.assetId);
  const a = await core.import(h, [red, blue]);
  await core.run(h, "clip.remove", { clips: media().map((c) => c.id) });
  const track = (await core.run(h, "track.add", { name: "Main", index: 0 })).results[0];
  for (const [i, asset] of (a.assets as string[]).entries()) await core.run(h, "clip.add", { track, type: "image", assetId: asset, start: i * 2, duration: 2 });
  await core.close(h);

  // As v0.24 saved them: no style, knobs or recipe.
  const whip = { kind: "whip", duration: 0.15, strength: 0.5, direction: "left", color: [1, 1, 1, 1] };
  const dip = { strength: 0.5, direction: "left", kind: "dip", color: [0, 0, 0, 1] };
  const file = join(path, "project.json");
  const doc = JSON.parse(readFileSync(file, "utf8"));
  doc.features.transitions = 1;
  const [first, second] = doc.tracks.find((t: { name: string }) => t.name === "Main").clips;
  first.effects.push({ id: "fx-out", type: "transition-out", enabled: true, params: whip });
  second.effects.push({ id: "fx-in", type: "transition-in", enabled: true, params: whip });
  doc.tracks.push({ ...doc.tracks[0], id: "track-tr", name: "Transitions", clips: [{ id: "clip-dip", type: "transition", start: secondsToTicks(1.7), duration: secondsToTicks(0.6), mediaStart: 0, props: { transition: dip }, effects: [], animations: [] }] });
  writeFileSync(file, JSON.stringify(doc));

  h = await core.open(path);
  const clips = core.doc(h).tracks.flatMap((t) => t.clips);
  expect(clips.find((c) => c.id === "clip-dip")!.props.transition).toEqual(dip);
  expect(clips.flatMap((c) => c.effects).filter((e) => e.type.startsWith("transition-")).map((e) => e.params)).toEqual([whip, whip]);
  // Dip black at the cut; just before it the Whip moves the picture, which taking the Whip off shows.
  const frame = async (name: string, f: number) => {
    await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir: join(dir, name) }, frames: [f], cacheDir: core.cacheDir });
    return rgba(join(dir, name, `f${String(f).padStart(6, "0")}.png`));
  };
  const { width, height } = core.doc(h).settings;
  const centre = ((height / 2) * width + width / 2) * 4;
  const atCut = await frame("v1-cut", 60);
  expect(Math.max(...atCut.subarray(centre, centre + 3))).toBeLessThan(20);
  await core.run(h, "clip.remove", { clips: ["clip-dip"] });
  const whipped = await frame("v1-whip", 59);
  const edges = core.doc(h).tracks.flatMap((t) => t.clips.flatMap((c) => c.effects.filter((e) => e.type.startsWith("transition-")).map((e) => ({ clip: c.id, effect: e.id }))));
  for (const e of edges) await core.run(h, "effect.remove", e);
  const plain = await frame("v1-plain", 59);
  expect(whipped.some((v, i) => Math.abs(v - plain[i]!) > 40)).toBe(true);
  await core.close(h);
});

test("an overlay transition plays a video over the cut, its `at` second on the cut: Screen lightens under its light and keeps the picture under its black, alpha lays it on, a matte reveals the next shot where it is bright (or opaque), holding its last frame", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache-overlay") });
  const h = await core.create({ path: join(dir, "overlay.beproj") });
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  // 2 s at 10 fps: black for its first second, then its right half white.
  const [w, hh] = [320, 180];
  const raw = new Uint8Array(w * hh * 20);
  for (let f = 10; f < 20; f++) for (let y = 0; y < hh; y++) raw.fill(255, f * w * hh + y * w + w / 2, f * w * hh + (y + 1) * w);
  const leak = join(dir, "leak.mp4");
  Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w}x${hh}`, "-r", "10", "-i", "-", "-c:v", "h264_videotoolbox", "-b:v", "4M", "-pix_fmt", "yuv420p", leak], { stdin: raw });
  const a = await core.import(h, [await solid("o-red", [255, 0, 0], [1920, 1080]), await solid("o-blue", [0, 0, 255], [1920, 1080]), leak]);
  const [red, blue, overlay] = a.assets as string[];
  await core.run(h, "clip.remove", { clips: all().map((c) => c.id) });
  const track = (await core.run(h, "track.add", { name: "Main", index: 0 })).results[0];
  for (const [i, asset] of [red, blue].entries()) await core.run(h, "clip.add", { track, type: "image", assetId: asset, start: i * 2, duration: 2 });
  await core.run(h, "edit.addTransition", { kind: "crossfade", time: 2, duration: 1 });
  const t = all().find((c) => c.type === "transition")!;
  const use = (overlay: Recipe["overlay"], combine: Recipe["combine"] = "cut") =>
    core.run(h, "clip.set", { clip: t.id, props: { transition: { kind: "yours-leak", recipe: { name: "Leak", title: "", tab: "stylised", seconds: 1, combine, passes: [], controls: [], overlay } } } });

  const { width, height, fps } = core.doc(h).settings;
  let n = 0;
  const sides = async (s: number) => {
    const name = `ov${n++}`;
    const f = Math.round((s * fps.num) / fps.den);
    await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir: join(dir, name) }, frames: [f], cacheDir: core.cacheDir });
    const px = await rgba(join(dir, name, `f${String(f).padStart(6, "0")}.png`));
    const at = (x: number) => [...px.subarray(((height / 2) * width + x) * 4, ((height / 2) * width + x) * 4 + 3)];
    return { left: at(width / 4), right: at((width * 3) / 4) };
  };
  const near = (got: number[], want: number[], by = 24) => expect(got.every((v, i) => Math.abs(v - want[i]!) <= by), `${got} ≈ ${want}`).toBe(true);

  await use({ assetId: overlay!, mode: "screen", at: 1.5 });
  let px = await sides(2.1);
  near(px.left, [0, 0, 255]);
  near(px.right, [255, 255, 255]);
  // At 0.5 s on the cut, the cut shows its black: the picture as it is.
  await use({ assetId: overlay!, mode: "screen", at: 0.5 });
  near((await sides(2.1)).right, [0, 0, 255]);

  await use({ assetId: overlay!, mode: "alpha", at: 1.5 });
  px = await sides(2.1);
  near(px.left, [0, 0, 0]);
  near(px.right, [255, 255, 255]);

  // A matte before the cut: the shot going out cleared where the overlay is white, the next one there.
  await use({ assetId: overlay!, mode: "matte", at: 1.5 }, "reveal");
  px = await sides(1.8);
  near(px.left, [255, 0, 0]);
  near(px.right, [0, 0, 255]);
  await use({ assetId: overlay!, mode: "matte", at: 1.5, invert: true }, "reveal");
  px = await sides(1.8);
  near(px.left, [0, 0, 255]);
  near(px.right, [255, 0, 0]);
  // Its video over before the transition is: its last frame holds, past the cut the next shot only.
  await use({ assetId: overlay!, mode: "matte", at: 1.9 }, "reveal");
  px = await sides(2.3);
  near(px.left, [0, 0, 255]);
  near(px.right, [0, 0, 255]);

  // A matte read from transparency: an opaque black shape clears the shot going out where it is.
  const shape = new Uint8Array(w * hh * 4 * 20);
  for (let f = 0; f < 20; f++) for (let y = 0; y < hh; y++) for (let x = w / 2; x < w; x++) shape.set([0, 0, 0, 255], ((f * hh + y) * w + x) * 4);
  const shapeFile = join(dir, "shape.mov");
  Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${w}x${hh}`, "-r", "10", "-i", "-", "-c:v", "png", shapeFile], { stdin: shape });
  const [shapeAsset] = (await core.import(h, [shapeFile], { place: false })).assets as string[];
  await use({ assetId: shapeAsset!, mode: "matte", at: 1.5, channel: "alpha" }, "reveal");
  px = await sides(1.8);
  near(px.left, [255, 0, 0]);
  near(px.right, [0, 0, 255]);

  // The overlay's medium counts as used, so Remove Unused Media keeps it (and takes the one no longer used).
  await core.run(h, "edit.removeUnusedMedia", {});
  expect(core.doc(h).assets[shapeAsset!]).toBeDefined();
  expect(core.doc(h).assets[overlay!]).toBeUndefined();
  await core.close(h);
}, 120_000);

test("an overlay added to the user's overlays is read for its mode and peak, saved as a transition in Yours, added to a project's Media Bin once when placed (one undo step), and removable", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache-library"), configDir: join(dir, "config-library") });
  // 3 s at 10 fps: black, its right half white from 1.5 s to 2 s, black again.
  const [w, hh] = [320, 180];
  const raw = new Uint8Array(w * hh * 30);
  for (let f = 15; f < 20; f++) for (let y = 0; y < hh; y++) raw.fill(255, f * w * hh + y * w + w / 2, f * w * hh + (y + 1) * w);
  const leak = join(dir, "Warm Leak.mp4");
  Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w}x${hh}`, "-r", "10", "-i", "-", "-c:v", "h264_videotoolbox", "-b:v", "4M", "-pix_fmt", "yuv420p", leak], { stdin: raw });
  const { overlay, preview } = await core.addOverlay(leak);
  expect(overlay).toMatchObject({ id: "warm-leak", name: "Warm Leak", mode: "screen", invert: false, kind: "yours-overlay-warm-leak" });
  expect(Math.abs(overlay.at - 1.7)).toBeLessThanOrEqual(0.1);
  expect(overlay.path.startsWith(join(dir, "config-library", "overlays"))).toBe(true);
  expect(preview.width).toBeGreaterThan(0);
  const h = await core.create({ path: join(dir, "library.beproj") });
  expect(await core.query(h, "transition.overlays", {})).toMatchObject([{ id: "warm-leak", mode: "screen", kind: "yours-overlay-warm-leak" }]);

  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  const a = await core.import(h, [await solid("l-red", [255, 0, 0], [1920, 1080]), await solid("l-blue", [0, 0, 255], [1920, 1080])]);
  const [red, blue] = a.assets as string[];
  await core.run(h, "clip.remove", { clips: all().map((c) => c.id) });
  const track = (await core.run(h, "track.add", { name: "Main", index: 0 })).results[0];
  for (const [i, asset] of [red, blue, red].entries()) await core.run(h, "clip.add", { track, type: "image", assetId: asset, start: i * 2, duration: 2 });
  const assets = () => Object.values(core.doc(h).assets);

  await core.run(h, "edit.addTransition", { kind: "yours-overlay-warm-leak", time: 2 });
  expect(assets().length).toBe(3);
  const added = assets().find((x) => x.path === overlay.path)!;
  expect(added.name).toBe("Warm Leak");
  const t = all().find((c) => c.type === "transition")!;
  expect((t.props.transition as { recipe: Recipe }).recipe.overlay).toMatchObject({ library: "warm-leak", assetId: added.id });
  const { width, height, fps } = core.doc(h).settings;
  const right = async (s: number) => {
    const f = Math.round((s * fps.num) / fps.den);
    const out = join(dir, `lib${f}`);
    await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir: out }, frames: [f], cacheDir: core.cacheDir });
    const px = await rgba(join(out, `f${String(f).padStart(6, "0")}.png`));
    const i = ((height / 2) * width + (width * 3) / 4) * 4;
    return [...px.subarray(i, i + 3)];
  };
  expect((await right(2)).every((v) => v > 230)).toBe(true);

  // At the next cut it uses the same medium; undoing that placing leaves the first.
  await core.run(h, "edit.addTransition", { kind: "yours-overlay-warm-leak", time: 4 });
  expect(assets().length).toBe(3);
  expect(all().filter((c) => c.type === "transition").length).toBe(2);
  await core.undo(h);
  await core.undo(h);
  expect(assets().length).toBe(2);
  expect(all().some((c) => c.type === "transition")).toBe(false);
  await core.redo(h);

  // Removed from the overlays: gone from Yours, still drawn where placed; adding it again doesn't take the old file's name.
  expect(await core.removeOverlay("warm-leak")).toBe(true);
  expect((await right(2)).every((v) => v > 230)).toBe(true);
  expect((await core.addOverlay(leak)).overlay.id).toBe("warm-leak-2");
  expect(await core.removeOverlay("warm-leak-2")).toBe(true);
  expect(await core.query(h, "transition.overlays", {})).toEqual([]);
  expect(await core.query(h, "transition.yours", {})).toEqual([]);
  await expect(core.run(h, "edit.addTransition", { kind: "yours-overlay-warm-leak", time: 4 })).rejects.toThrow(/no transition/);
  await core.close(h);
}, 180_000);

test("reading overlays: light on black is Screen at its brightest, ink spreading on white an inverted matte over its reveal, transparency alpha", async () => {
  const { analyzeOverlay } = await import("@beacon/media");
  // A white square on transparency that grows to the middle of the clip and shrinks again.
  const [w, hh] = [160, 90];
  const raw = new Uint8Array(w * hh * 4 * 20);
  for (let f = 0; f < 20; f++) {
    const r = Math.round((10 - Math.abs(f - 10)) * 4);
    for (let y = 45 - r; y < 45 + r; y++) for (let x = 80 - r; x < 80 + r; x++) raw.set([255, 255, 255, 255], ((f * hh + y) * w + x) * 4);
  }
  const alpha = join(dir, "alpha.mov");
  Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${w}x${hh}`, "-r", "10", "-i", "-", "-c:v", "png", alpha], { stdin: raw });
  const a = await analyzeOverlay(alpha);
  expect(a.mode).toBe("alpha");
  expect(a.at).toBeCloseTo(1, 1);

  const FIXTURES = process.env.BEACON_FIXTURES ?? join(process.env.HOME!, "beacon-fixtures");
  const leak = await analyzeOverlay(join(FIXTURES, "overlays-test/mixkit-46236.mp4"));
  expect(leak).toMatchObject({ mode: "screen", invert: false });
  expect(Math.abs(leak.at - 24)).toBeLessThan(0.5);
  const ink = await analyzeOverlay(join(FIXTURES, "overlays-test/ink-reveal.mp4"));
  expect(ink).toMatchObject({ mode: "matte", invert: true });
  expect(ink.cover).toBeGreaterThan(0.5);
}, 60_000);

test("Beacon's own overlays are Stylised transitions: placing one adds its downloaded video to the Media Bin on the transition, dropped on a clip's edge it goes over the whole picture at that cut, and another kind there drops it", async () => {
  const cacheDir = join(dir, "cache-pack");
  const core = new LocalCore({ cacheDir, configDir: join(dir, "config-pack") });
  expect(BUILTIN["ink-bloom"]).toMatchObject({ tab: "stylised", overlay: { pack: "ink-bloom", mode: "matte", invert: true } });
  // Where the download lands, a stand-in: white (inverted, it keeps the outgoing shot) with its right half dark from
  // 2.5 s, so there the next shot shows.
  const [w, hh] = [320, 180];
  const raw = new Uint8Array(w * hh * 50).fill(255);
  for (let f = 25; f < 50; f++) for (let y = 0; y < hh; y++) raw.fill(0, f * w * hh + y * w + w / 2, f * w * hh + (y + 1) * w);
  mkdirSync(join(cacheDir, "overlays"), { recursive: true });
  const file = join(cacheDir, "overlays", "ink-bloom.mp4");
  Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w}x${hh}`, "-r", "10", "-i", "-", "-c:v", "h264_videotoolbox", "-b:v", "4M", "-pix_fmt", "yuv420p", file], { stdin: raw });

  const h = await core.create({ path: join(dir, "pack.beproj") });
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  const a = await core.import(h, [await solid("k-red", [255, 0, 0], [1920, 1080]), await solid("k-blue", [0, 0, 255], [1920, 1080])]);
  const [red, blue] = a.assets as string[];
  await core.run(h, "clip.remove", { clips: all().map((c) => c.id) });
  const track = (await core.run(h, "track.add", { name: "Main", index: 0 })).results[0];
  for (const [i, asset] of [red, blue].entries()) await core.run(h, "clip.add", { track, type: "image", assetId: asset, start: i * 2, duration: 2 });

  // Dropped on the red clip's end: over the whole picture at the cut, not on the clip.
  const redClip = all().find((c) => c.assetId === red)!;
  await core.run(h, "edit.addTransition", { kind: "ink-bloom", clip: redClip.id, time: 1.9 });
  expect(all().find((c) => c.id === redClip.id)!.effects).toEqual([]);
  const t = all().find((c) => c.type === "transition")!;
  expect(ticksToSeconds(t.start + t.duration / 2)).toBe(2);
  const props = t.props.transition as { kind: string; assetId?: string };
  const asset = core.doc(h).assets[props.assetId!]!;
  expect(asset).toMatchObject({ path: file, name: "Ink Bloom" });

  // 0.4 s before the cut the overlay is at 4.6 − 3.6 × 0.4 = 3.16 s: blue through its dark right half, red left.
  const { width, height, fps } = core.doc(h).settings;
  const f = Math.round((1.6 * fps.num) / fps.den);
  await renderProject(core.doc(h), core.registry, { output: { kind: "png", dir: join(dir, "pack-frame") }, frames: [f], cacheDir });
  const px = await rgba(join(dir, "pack-frame", `f${String(f).padStart(6, "0")}.png`));
  const at = (x: number) => [...px.subarray(((height / 2) * width + x) * 4, ((height / 2) * width + x) * 4 + 3)];
  const near = (got: number[], want: number[]) => expect(got.every((v, i) => Math.abs(v - want[i]!) <= 16), `${got} ≈ ${want}`).toBe(true);
  near(at((width * 3) / 4), [0, 0, 255]);
  near(at(width / 4), [255, 0, 0]);

  // Another kind at the cut: no longer holds the video, so Remove Unused Media can take it.
  await core.run(h, "edit.addTransition", { kind: "crossfade", time: 2 });
  expect((all().find((c) => c.type === "transition")!.props.transition as { assetId?: string }).assetId).toBeUndefined();
  await core.run(h, "edit.removeUnusedMedia", {});
  expect(core.doc(h).assets[props.assetId!]).toBeUndefined();
  await core.close(h);
}, 120_000);

test("Warm Leak, Glitter Burst or Burnt Film placed while they were in testing (data version 9) open as Light Leak, Burst or Film Burn, without their video", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache-v9") });
  const path = join(dir, "v9.beproj");
  let h = await core.create({ path });
  await core.close(h);
  const file = join(path, "project.json");
  const doc = JSON.parse(readFileSync(file, "utf8"));
  doc.features.transitions = 9;
  const leak = { strength: 0.5, direction: "left", kind: "warm-leak", color: [1, 1, 1, 1], assetId: "asset-gone" };
  const glitter = { ...leak, kind: "glitter-burst" };
  const burnt = { ...leak, kind: "burnt-film" };
  const clip = (id: string, at: number, transition: object) => ({ id, type: "transition", start: secondsToTicks(at), duration: secondsToTicks(1.5), mediaStart: 0, props: { transition }, effects: [], animations: [] });
  doc.tracks.push({ ...doc.tracks[0], id: "track-tr", name: "Transitions", clips: [clip("clip-leak", 1, leak), clip("clip-glitter", 4, glitter), clip("clip-burnt", 7, burnt)] });
  writeFileSync(file, JSON.stringify(doc));
  h = await core.open(path);
  const { assetId: _a, ...rest } = leak;
  const now = (id: string) => core.doc(h).tracks.flatMap((t) => t.clips).find((c) => c.id === id)!.props.transition;
  expect(now("clip-leak")).toEqual({ ...rest, kind: "light-leak" });
  expect(now("clip-glitter")).toEqual({ ...rest, kind: "burst" });
  expect(now("clip-burnt")).toEqual({ ...rest, kind: "film-burn" });
  await core.close(h);
});
