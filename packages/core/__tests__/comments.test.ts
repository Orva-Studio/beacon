import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { probeMedia, runTool, tool } from "@beacon/media";
import { ticksToSeconds } from "@beacon/model";
import { asAuthor, LocalCore } from "../src";

const IMAGE = join(process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures"), "image.png");
const dir = mkdtempSync(join(tmpdir(), "beacon-comments-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("comments over a stretch or at a moment: overlapping each other and sections, edited, moved by ripple edits and space, listed by describe, jumped to, undone exactly", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache") });
  const h = await core.create({ path: join(dir, "p.beproj") });
  await core.run(h, "edit.addAnnotation", { preset: "text", time: 0, duration: 20 });
  const shown = () => core.doc(h).comments.map((c) => [c.text, ticksToSeconds(c.start), c.end === undefined ? null : ticksToSeconds(c.end)]);
  const empty = JSON.stringify(core.doc(h));
  await core.run(h, "section.add", { start: 0, end: 12, name: "Demo" });
  const zoom = (await core.run(h, "comment.add", { start: 2, end: 8, text: "zoom in" })).results[0] as string;
  await core.run(h, "comment.add", { start: 4, end: 10, text: "add a caption" });
  const pin = (await core.run(h, "comment.add", { start: 9, text: "check the audio" })).results[0] as string;
  expect(shown()).toEqual([["zoom in", 2, 8], ["add a caption", 4, 10], ["check the audio", 9, null]]);
  await expect(core.run(h, "comment.add", { start: 5, end: 5, text: "x" })).rejects.toThrow("ends after it starts");
  expect(await core.query(h, "project.describe", {})).toContain(`${pin} 9s "check the audio"`);

  // Edited, moved, and made a moment.
  await core.run(h, "comment.set", { comment: zoom, text: "zoom in on the button", start: 1 });
  await core.run(h, "comment.set", { comment: zoom, end: null });
  expect(shown()[0]).toEqual(["zoom in on the button", 1, null]);
  await core.undo(h);
  await core.undo(h);

  // ⇧M's action adds one at the playhead; the playhead jumps between them.
  await core.run(h, "playhead.set", { time: 0 });
  await core.run(h, "playhead.jump", { to: "nextComment" });
  expect((await core.session(h)).playhead).toBe(2);
  await core.run(h, "playhead.jump", { to: "nextComment" });
  expect((await core.session(h)).playhead).toBe(4);

  // Ripple: cutting 3–5 s shrinks the stretches; one at a moment inside a cut goes, with space closed it stays.
  const before = JSON.stringify(core.doc(h));
  await core.run(h, "timeline.rippleDelete", { ranges: [{ start: 3, end: 5 }] });
  expect(shown()).toEqual([["zoom in", 2, 6], ["add a caption", 3, 8], ["check the audio", 7, null]]);
  await core.undo(h);
  await core.run(h, "timeline.rippleDelete", { ranges: [{ start: 8.5, end: 9.5 }] });
  expect(shown()).toEqual([["zoom in", 2, 8], ["add a caption", 4, 9]]);
  await core.undo(h);
  await core.run(h, "timeline.insertSpace", { at: 3, duration: 2 });
  expect(shown()).toEqual([["zoom in", 2, 10], ["add a caption", 6, 12], ["check the audio", 11, null]]);
  await core.undo(h);
  expect(JSON.stringify(core.doc(h))).toBe(before);

  await core.run(h, "comment.remove", { comment: pin });
  expect(shown()).toHaveLength(2);
  while (JSON.stringify(core.doc(h)) !== empty && (await core.history(h)).undo.length > 1) await core.undo(h);
  expect(JSON.stringify(core.doc(h))).toBe(empty);
  await core.close(h);
});

test("a comment marked done goes to the history with who did it, when and its note; undone exactly", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache") });
  const h = await core.create({ path: join(dir, "done.beproj") });
  await core.run(h, "edit.addAnnotation", { preset: "text", time: 0, duration: 20 });
  const zoom = (await core.run(h, "comment.add", { start: 2, end: 8, text: "zoom in" })).results[0] as string;
  const pin = (await core.run(h, "comment.add", { start: 9, text: "check the audio" })).results[0] as string;
  const before = JSON.stringify(core.doc(h));

  await asAuthor("claude-code", () => core.run(h, "comment.done", { comment: zoom, note: "Zoomed to 150% on the button" }));
  await core.run(h, "comment.done", { comment: pin });
  expect(core.doc(h).comments).toHaveLength(0);
  const [a, b] = core.doc(h).doneComments!;
  expect([a!.text, ticksToSeconds(a!.start), ticksToSeconds(a!.end!), a!.by, a!.note]).toEqual(["zoom in", 2, 8, "claude-code", "Zoomed to 150% on the button"]);
  expect([b!.text, b!.by, b!.end]).toEqual(["check the audio", undefined, undefined]);
  expect(Date.now() - Date.parse(a!.at)).toBeLessThan(60_000);
  await expect(core.run(h, "comment.done", { comment: zoom })).rejects.toThrow("no comment");

  await core.undo(h);
  await asAuthor("claude-code", () => core.undo(h));
  expect(JSON.stringify(core.doc(h))).toBe(before);
  await core.close(h);
});

test.skipIf(!existsSync(IMAGE))("files attached to a comment: text and images only, copied into the project once each, read back with the comment waiting or done (a big image shrunk), carried by Save As; nothing outside the project is read", async () => {
  const core = new LocalCore({ cacheDir: join(dir, "cache") });
  const h = await core.create({ path: join(dir, "files.beproj") });
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  const script = await core.attachFile(h, { name: "My script.md", data: b64("# Hook\nSay this") });
  expect(script).toEqual({ name: "My script.md", file: expect.stringMatching(/^[0-9a-f]{16}\.md$/) });
  const big = join(dir, "shot.png");
  await runTool([tool("ffmpeg"), "-v", "error", "-i", IMAGE, "-vf", "scale=3000:1500", "-frames:v", "1", big]);
  const shot = await core.attachFile(h, { path: big });
  // Twice is once.
  await core.attachFile(h, { name: "again.md", data: b64("# Hook\nSay this") });
  expect(readdirSync(join(dir, "files.beproj", "attachments")).sort()).toEqual([script.file, shot.file].sort());

  for (const [name, data, why] of [
    ["talk.mp4", "x", "Media Bin"],
    ["run.sh", "x", "attach a .md or .txt file"],
    ["shot.png", "not a picture", "isn't a PNG image"],
    ["notes.txt", "a\0b", "isn't text"],
    ["notes.txt", "", "is empty"],
    ["notes.txt", "x".repeat(600 * 1024), "too big: 500 KB at most"],
  ] as const) await expect(core.attachFile(h, { name, data: b64(data) })).rejects.toThrow(why);
  // Never a path.
  await expect(core.run(h, "comment.add", { start: 0, text: "x", files: [{ name: "a", file: "../project.json" }] })).rejects.toThrow();

  const c = (await core.run(h, "comment.add", { start: 0, text: "cut to this", files: [script, shot] })).results[0] as string;
  expect(await core.query(h, "project.describe", {})).toContain('"cut to this" (2 attached: comment_files reads them)');
  const check = async (at: string, path: string) => {
    const [text, image] = await core.commentFiles(at, c);
    expect(text).toEqual({ name: "My script.md", path: join(path, "attachments", script.file), text: "# Hook\nSay this" });
    if (!image || !("image" in image)) throw new Error("no image");
    writeFileSync(join(dir, "read.png"), image.image);
    expect((await probeMedia(join(dir, "read.png")) as { streams: object[] }).streams[0]).toMatchObject({ width: 1568, height: 784 });
  };
  await check(h, join(dir, "files.beproj"));
  await core.run(h, "comment.done", { comment: c });
  expect(core.doc(h).doneComments![0]!.files).toEqual([script, shot]);
  await check(h, join(dir, "files.beproj"));

  const copy = await core.saveAs(h, join(dir, "copy.beproj"));
  await core.close(h);
  const h2 = await core.open(copy);
  await check(h2, copy);
  // A project from someone else, its attachment a link to a file of the user's.
  writeFileSync(join(dir, "secret.txt"), "secret");
  const link = join(copy, "attachments", script.file);
  rmSync(link);
  symlinkSync(join(dir, "secret.txt"), link);
  await expect(core.commentFiles(h2, c)).rejects.toThrow("outside the project");
  rmSync(link);
  expect(existsSync(link)).toBe(false);
  await expect(core.commentFiles(h2, c)).rejects.toThrow("isn't in the project any more");
  await core.close(h2);
}, 30_000);
