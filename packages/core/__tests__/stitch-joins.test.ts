import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { secondsToTicks } from "@beacon/model";
import { LocalCore } from "../src";

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const RECORDING = join(FIXTURES, "recording.trec");
const dir = mkdtempSync(join(tmpdir(), "beacon-stitch-joins-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test.skipIf(!existsSync(RECORDING))("stitching pieces whose look differs ramps to each piece's look over the half second before its join; the same look adds nothing; undone exactly", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache") });
  const h = await core.create({ path: join(dir, "p.beproj") });
  const r = await core.import(h, [RECORDING], { at: 0 });
  for (const j of r.jobs) await core.cancelJob(j).catch(() => {});
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  const screen = all().find((c) => c.type === "screen")!;
  await core.run(h, "clip.unlink", { clips: [screen.id] });
  for (const c of all()) if (c.id !== screen.id) await core.run(h, "clip.remove", { clip: c.id }).catch(() => {});
  await core.run(h, "clip.trim", { clip: screen.id, end: 4 });
  const [second] = (await core.run(h, "clip.split", { at: 2, clips: [screen.id], linked: false })).results[0] as string[];
  const scale = (all().find((c) => c.id === screen.id)!.props.transform as { scaleX: number }).scaleX;

  // The same look on both sides: nothing to ramp.
  const before = JSON.stringify(core.doc(h));
  const plain = (await core.run(h, "clip.stitch", { clips: [screen.id, second!] })).results[0] as string;
  expect(all().find((c) => c.id === plain)!.animations).toEqual([]);
  await core.undo(h);
  expect(JSON.stringify(core.doc(h))).toBe(before);

  // The second piece zoomed in: a half-second ease ending at the join takes the stitched clip there.
  await core.run(h, "clip.set", { clip: second!, props: { transform: { scaleX: scale * 1.5, scaleY: scale * 1.5 } } });
  const zoomed = JSON.stringify(core.doc(h));
  const id = (await core.run(h, "clip.stitch", { clips: [screen.id, second!] })).results[0] as string;
  const stitched = all().find((c) => c.id === id)!;
  expect(stitched.animations).toHaveLength(1);
  const [ramp] = stitched.animations;
  expect(ramp!.end).toBe(secondsToTicks(2));
  expect(ramp!.duration).toBe(secondsToTicks(0.5));
  expect(ramp!.easing).toBe("easeInOut");
  expect(ramp!.to).toEqual({ "transform.scaleX": scale * 1.5, "transform.scaleY": scale * 1.5 });
  await core.undo(h);
  expect(JSON.stringify(core.doc(h))).toBe(zoomed);

  // A crop on the second piece only (a recording has no crop of its own): it ramps in too.
  await core.run(h, "clip.set", { clip: second!, props: { transform: { scaleX: scale, scaleY: scale }, crop: { left: 100, top: 0, right: 0, bottom: 0 } } });
  const cropped = (await core.run(h, "clip.stitch", { clips: [screen.id, second!] })).results[0] as string;
  expect(all().find((c) => c.id === cropped)!.animations.map((a) => a.to)).toEqual([{ "crop.left": 100 }]);

  // A zoom made before the split, held across it: both pieces show it, so the stitch adds no ramp back.
  for (let i = 0; i < 4; i++) await core.undo(h);
  await core.run(h, "animation.add", { clip: screen.id, end: 1, duration: 0.5, to: { "transform.scaleX": scale * 1.5, "transform.scaleY": scale * 1.5 } });
  const [late] = (await core.run(h, "clip.split", { at: 2, clips: [screen.id], linked: false })).results[0] as string[];
  const held = (await core.run(h, "clip.stitch", { clips: [screen.id, late!] })).results[0] as string;
  expect(all().find((c) => c.id === held)!.animations).toHaveLength(1);
  await core.close(h);
}, 60_000);

test.skipIf(!existsSync(RECORDING))("Add Animation Across Clip on pieces of one recording stitches them and adds one block across, the first piece's look running on, so a zoom set at the end runs smoothly across the cut; overlapping blocks never jump; one undo step", async () => {
  const { animatedValue, mediaTimeAt } = await import("@beacon/model");
  const core = new LocalCore({ cacheDir: join(dir, "cache-across") });
  const h = await core.create({ path: join(dir, "across.beproj") });
  const r = await core.import(h, [RECORDING], { at: 0 });
  for (const j of r.jobs) await core.cancelJob(j).catch(() => {});
  const all = () => core.doc(h).tracks.flatMap((t) => t.clips);
  const screen = all().find((c) => c.type === "screen")!;
  await core.run(h, "clip.unlink", { clips: [screen.id] });
  for (const c of all()) if (c.id !== screen.id) await core.run(h, "clip.remove", { clip: c.id }).catch(() => {});
  await core.run(h, "clip.trim", { clip: screen.id, end: 4 });
  const [second] = (await core.run(h, "clip.split", { at: 2, clips: [screen.id], linked: false })).results[0] as string[];
  const scale = (all().find((c) => c.id === screen.id)!.props.transform as { scaleX: number }).scaleX;
  // Framed differently, as the user had them: a block each jumped at the cut.
  await core.run(h, "clip.set", { clip: second!, props: { transform: { scaleX: scale * 1.04, scaleY: scale * 1.04, y: -10 } } });
  const before = JSON.stringify(core.doc(h));
  await core.run(h, "selection.set", { clips: [screen.id, second!] });
  const done = await core.run(h, "edit.addAnimation", { whole: true });
  expect(done.label).toBe("Add Animation Across Clip");
  const stitched = all().find((c) => c.type === "stitched")!;
  expect(all()).toHaveLength(1);
  // One block, the whole clip long, holding the first piece's look; no join block.
  expect(stitched.animations).toHaveLength(1);
  expect(stitched.animations[0]!.duration).toBe(stitched.duration);
  expect(stitched.animations[0]!.to["transform.scaleX"]).toBeCloseTo(scale, 9);
  expect(stitched.animations[0]!.to["transform.y"]).toBe(0);
  const s = await core.session(h);
  expect(s.animation).toEqual({ clip: stitched.id, id: stitched.animations[0]!.id });
  // Its end set bigger: the scale rises every frame, the cut's step no bigger than any other.
  await core.run(h, "clip.set", { clip: stitched.id, at: s.playhead, props: { transform: { scaleX: scale * 1.3, scaleY: scale * 1.3 } } });
  const c = all().find((x) => x.id === stitched.id)!;
  const at = (t: number) => Number(animatedValue((c.props.transform as { scaleX: number }).scaleX, "transform.scaleX", c.animations, mediaTimeAt(c, secondsToTicks(t))));
  const frames = Array.from({ length: 120 }, (_, i) => at(i / 30));
  const steps = frames.slice(1).map((v, i) => v - frames[i]!);
  expect(steps.every((d) => d >= 0)).toBe(true);
  const cut = steps[59]!;
  expect(cut).toBeLessThanOrEqual(Math.max(...steps.slice(50, 58), ...steps.slice(61, 70)) * 1.05);
  expect(frames.map((_, i) => Number(animatedValue(0, "transform.y", c.animations, mediaTimeAt(c, secondsToTicks(i / 30)))))).toEqual(frames.map(() => 0));
  // One undo step takes back the stitch and the animation (its end set was its own step).
  await core.undo(h);
  await core.undo(h);
  expect(JSON.stringify(core.doc(h))).toBe(before);

  // Blocks that overlap (a half-second one inside a long one): no jump where the short one ends.
  const blocks = [
    { id: "a", end: secondsToTicks(2), duration: secondsToTicks(0.5), easing: "easeInOut" as const, to: { "transform.scaleX": 1.2 } },
    { id: "b", end: secondsToTicks(4), duration: secondsToTicks(4), easing: "linear" as const, to: { "transform.scaleX": 2 } },
  ];
  const v = (t: number) => Number(animatedValue(1, "transform.scaleX", blocks, secondsToTicks(t)));
  expect(v(2)).toBeCloseTo(1.2, 9);
  expect(v(2 + 1 / 30) - v(2)).toBeLessThan(0.02);
  expect(v(3)).toBeCloseTo(1.6, 9);
  expect(v(4)).toBe(2);
  await core.close(h);
}, 60_000);
