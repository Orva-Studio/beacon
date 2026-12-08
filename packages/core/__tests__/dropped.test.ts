import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { draggedPaths, findDroppedFile, tool } from "@beacon/media";
import { secondsToTicks } from "@beacon/model";
import { findDropped, importDropped, LocalCore } from "../src";

const dir = mkdtempSync(join(tmpdir(), "beacon-dropped-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a file dropped from a drive Spotlight doesn't index is found among the drag's own paths, by name, size and date", () => {
  const clip = join(dir, "CARD", "DCIM", "107_PANA", "P1078391.MP4");
  mkdirSync(join(clip, ".."), { recursive: true });
  writeFileSync(clip, "clip");
  const other = join(dir, "P1078391.MP4");
  writeFileSync(other, "another clip");
  const s = statSync(clip);
  const dropped = { name: "P1078391.MP4", size: s.size, lastModified: s.mtimeMs };
  expect(findDroppedFile(dropped, [other, clip])).toBe(clip);
  expect(findDroppedFile({ ...dropped, size: s.size + 1 }, [clip])).toBeUndefined();
  expect(findDroppedFile(dropped, [])).toBeUndefined();
  // The engine reads macOS's drag pasteboard: always a list, whatever was dragged last.
  expect(Array.isArray(draggedPaths())).toBe(true);
});

test("two dropped files alike in name, size and date are the drag's two paths, not one twice", async () => {
  const [a, b] = ["A", "B"].map((card) => join(dir, card, "take.mov"));
  for (const p of [a!, b!]) {
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, "same");
    utimesSync(p, 1_700_000_000, 1_700_000_000);
  }
  const s = statSync(a!);
  const f = { name: "take.mov", size: s.size, lastModified: s.mtimeMs };
  expect(await findDropped([f, f], { dragged: [a!, b!] })).toEqual([a!, b!]);
  await expect(findDropped([f, f, f], { dragged: [a!, b!] })).rejects.toThrow("couldn't find take.mov");
});

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const IMAGE = join(FIXTURES, "image.png");

test.skipIf(!existsSync(IMAGE))("a screenshot dropped from its thumbnail, or an image pasted, has only its bytes: written into the project's media folder and imported at the time given", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache") });
  const h = await core.create({ path: join(dir, "paste.beproj") });
  const media = join(dir, "paste.beproj", "media");
  const bytes = readFileSync(IMAGE);
  const shot = { name: "Screenshot 2026-10-20 at 16.14.53.png", size: bytes.length + 1, lastModified: 0, data: bytes.toString("base64") };
  // Its temporary file's size and date aren't the webview's: not found among the drag's paths, so its bytes are kept.
  const r = await importDropped(core, h, [shot, shot], { time: 2 }, media);
  expect(r.assets.length).toBe(2);
  expect(readdirSync(media).sort()).toEqual(["Screenshot 2026-10-20 at 16.14.53 2.png", "Screenshot 2026-10-20 at 16.14.53.png"]);
  expect(readFileSync(join(media, "Screenshot 2026-10-20 at 16.14.53.png")).equals(bytes)).toBe(true);
  const placed = core.doc(h).tracks.flatMap((t) => t.clips);
  expect(placed.map((c) => c.type)).toEqual(["image", "image"]);
  expect(placed[0]!.start).toBe(secondsToTicks(2));
  // WebKit names a pasted image "image.png": it is saved by date instead.
  await findDropped([{ ...shot, name: "image.png" }], { dragged: [], folder: media });
  expect(readdirSync(media).filter((n) => /^Pasted \d{4}-\d\d-\d\d at \d\d\.\d\d\.\d\d\.png$/.test(n)).length).toBe(1);
  // Found by its temporary file (a thumbnail's, under TemporaryItems, gone once the drag ends): copied in, not linked.
  // macOS won't let a TemporaryItems folder under /var/folders be removed, so this one is made in /private/tmp.
  const drag = mkdtempSync("/private/tmp/beacon-drag-");
  const temp = join(drag, "TemporaryItems", "NSIRD_screencaptureui_1", "Screenshot 2026-10-21 at 09.00.00.png");
  mkdirSync(join(temp, ".."), { recursive: true });
  writeFileSync(temp, bytes);
  const t = statSync(temp);
  const [kept] = await findDropped([{ name: "Screenshot 2026-10-21 at 09.00.00.png", size: t.size, lastModified: t.mtimeMs }], { dragged: [temp], folder: media });
  rmSync(drag, { recursive: true, force: true });
  expect(kept).toBe(join(media, "Screenshot 2026-10-21 at 09.00.00.png"));
  expect(readFileSync(kept!).equals(bytes)).toBe(true);
  // Without a folder, a file with no path is still lost.
  await expect(findDropped([shot], { dragged: [] })).rejects.toThrow("couldn't find Screenshot");
  await core.close(h);
});

test("images imported onto one track a moment apart: each lasts the duration asked (5 s without, so the next is refused), several one after another", async () => {
  const png = (name: string) => {
    const path = join(dir, `${name}.png`);
    Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "64x36", "-i", "-", "-frames:v", "1", path], { stdin: new Uint8Array(64 * 36) });
    return path;
  };
  const core = new LocalCore({ cacheDir: join(dir, "cache-labels") });
  const h = await core.create({ path: join(dir, "labels.beproj") });
  const track = (await core.run(h, "track.add", { name: "Labels" })).results[0] as string;
  const on = () => core.doc(h).tracks.find((t) => t.id === track)!.clips.map((c) => [c.start, c.duration]);
  await core.import(h, [png("one")], { at: 0, track });
  await expect(core.import(h, [png("two")], { at: 1.5, track })).rejects.toThrow('it would overlap media on "Labels"');
  await core.run(h, "clip.remove", { clips: core.doc(h).tracks.find((t) => t.id === track)!.clips.map((c) => c.id) });
  await core.import(h, [png("one")], { at: 0, track, duration: 1.5 });
  await core.import(h, [png("two"), png("three")], { at: 1.5, track, duration: 1 });
  expect(on()).toEqual([[0, secondsToTicks(1.5)], [secondsToTicks(1.5), secondsToTicks(1)], [secondsToTicks(2.5), secondsToTicks(1)]]);
  // Not a whole number of frames: each still starts where the one before ends.
  await core.import(h, [png("four"), png("five"), png("six")], { at: 10, track, duration: 0.05 });
  const last = core.doc(h).tracks.find((t) => t.id === track)!.clips.slice(-3);
  expect(last.slice(1).every((c, i) => c.start === last[i]!.start + last[i]!.duration)).toBe(true);
  await core.close(h);
});
