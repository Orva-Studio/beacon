import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { runTool, tool } from "@beacon/media";
import { ticksToSeconds, type Project } from "@beacon/model";
import { DerivedData } from "@beacon/render";
import { LocalCore } from "../src";

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const VIDEO = join(FIXTURES, "video-3.mp4");
const AUDIO = join(FIXTURES, "audio.m4a");
const dir = mkdtempSync(join(tmpdir(), "beacon-cloud-edit-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Ask = { for: string; messages: { content: string }[] };

test.skipIf(!existsSync(VIDEO) || !existsSync(AUDIO))("Beacon Cloud does the comments on the open project: one undo step beside its motion graphic, each comment done with a note or left with why, the user's selection kept; nothing when the timeline moved meanwhile or credits are short", async () => {
  const asked: Ask[] = [];
  let answer: (a: Ask) => Response | Promise<Response> = () => new Response("?", { status: 500 });
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path !== "/mcp/app/ai" || req.headers.get("authorization") !== "Bearer at-1") return new Response("no", { status: 401 });
      const body = (await req.json()) as Ask;
      asked.push(body);
      return answer(body);
    },
  });
  const says = (o: unknown) => Response.json({ message: { content: JSON.stringify(o) }, credits: 2 });
  process.env.BEACON_CLOUD_AUTH = `http://localhost:${server.port}`;
  let signedIn = false;
  const session = JSON.stringify({ client: "c", access: "at-1", expires: Date.now() + 3600_000 });
  const core = new LocalCore({
    cacheDir: join(dir, "cache"),
    configDir: join(dir, "config"),
    ai: { clis: {} },
    secrets: { get: async (id) => (signedIn && id === "beacon-cloud-sign-in" ? session : undefined), set: async () => {} },
  });
  try {
    const file = join(dir, "talk.mp4");
    await runTool([tool("ffmpeg"), "-v", "error", "-i", VIDEO, "-i", AUDIO, "-map", "0:v", "-map", "1:a", "-c", "copy", "-shortest", file]);
    const h = await core.create({ path: join(dir, "p.beproj") });
    expect((await core.aiTargets(h)).apps).toEqual([]);
    signedIn = true;
    expect((await core.aiTargets(h)).apps).toEqual([{ id: "beacon-cloud", name: "Beacon Cloud", resumable: false }]);

    const got = await core.import(h, [file], { at: 0 });
    for (const j of got.jobs) await core.cancelJob(j).catch(() => {});
    const doc = () => core.doc(h) as Project;
    const asset = doc().assets[got.assets[0]!]!;
    const def = core.registry.jobAnalyzers.get("transcript")!;
    const words = Array.from({ length: 12 }, (_, i) => ({ text: `word${i}`, start: i * 0.5 + 0.05, end: i * 0.5 + 0.45, p: 1 }));
    mkdirSync(join(core.cacheDir, "derived"), { recursive: true });
    writeFileSync(new DerivedData(core.registry, core.cacheDir, () => ({}) as never).cacheFile(asset, def), JSON.stringify({ streams: { 0: { model: "t", language: "en", words, speech: [[0, 6]] } } }));
    const footage = () => doc().tracks.flatMap((t) => t.clips).filter((c) => c.type === "video");
    const first = footage()[0]!;
    await core.run(h, "selection.set", { clips: [first.id] });
    const comment = async (text: string, start: number, end?: number) => (await core.run(h, "comment.add", { start, ...(end ? { end } : {}), text })).results[0] as string;
    const cut = await comment("cut words 4 to 5", 2, 3);
    const style = await comment("warmer, with captions", 0);
    const title = await comment("a title here", 0.5);
    const music = await comment("calm music", 1);
    const before = doc();
    const steps = (await core.history(h)).undo.length;

    answer = (a) =>
      a.for === "motion"
        ? says({ html: "<h1>Hello</h1>", picks: [], ids: [], items: [] })
        : says({
            keep: [[0, 3], [6, 11]],
            look: { comment: style, params: { warmth: 0.4 } },
            captions: { comment: style, style: "word-pop", maxWords: 2 },
            motion: [{ comment: title, time: 0.5, duration: 2, prompt: "Hello" }],
            fixes: { [cut]: { done: true, note: "Cut it" }, [style]: { done: true, note: "Warmer, captions added" }, [title]: { done: true, note: "Added a title" }, [music]: { done: false, note: "Music is in the AI panel" } },
          });
    const job = await core.aiRun(h, "beacon-cloud", [cut, style, title, music]);
    expect(await job.done).toMatchObject({ done: 3, left: [music], message: "Music is in the AI panel" });
    expect((await core.job(job.id)).stage).toBe("3 done, 1 left: Music is in the AI panel");
    // Only words and numbers went: what is said, what was asked, never the file or where it is.
    expect(asked[0]!.messages[0]!.content).toContain("word4");
    expect(asked[0]!.messages[0]!.content).toContain(`${cut} at 2.0-3.0 s: cut words 4 to 5`);
    expect(JSON.stringify(asked)).not.toContain(dir);
    expect(asked.slice(1).every((a) => a.for === "motion")).toBe(true);

    expect(footage().length).toBe(2);
    expect(((await core.query(h, "transcript.get", { format: "words" })) as { text: string }[]).map((w) => w.text)).not.toContain("word4");
    for (const c of footage()) expect(c.effects.find((e) => e.type === "film-look")?.params.warmth).toBe(0.4);
    const types = doc().tracks.flatMap((t) => t.clips.map((c) => c.type));
    expect(types).toContain("caption");
    const graphic = doc().tracks.flatMap((t) => t.clips).find((c) => c.type === "motion")!;
    expect(graphic.props.motion).toMatchObject({ takes: [{ by: "beacon-cloud", html: "<h1>Hello</h1>" }], shown: 0 });
    expect(doc().comments.map((c) => c.id)).toEqual([music]);
    expect(doc().doneComments!.map((c) => [c.id, c.by, c.note])).toEqual([[cut, "beacon-cloud", "Cut it"], [style, "beacon-cloud", "Warmer, captions added"], [title, "beacon-cloud", "Added a title"]]);
    expect((await core.session(h)).selection).toContain(first.id);
    // The edit is one step of its own, under its graphic's: the user's undo passes it by, and undoing it all is as before.
    const made = (await core.history(h)).steps.undo.slice(steps);
    expect(made[0]).toEqual({ label: "Ask AI: 4 comments", author: "beacon-cloud" });
    expect(made.every((s) => s.author === "beacon-cloud")).toBe(true);
    expect(made.length).toBe(3);
    for (const _ of made) await core.undoAgents(h);
    expect(doc().tracks).toEqual(before.tracks);
    expect(doc().comments).toEqual(before.comments);

    // A zoom, a transition on the cut nearest its time, and the pauses; what can't be made is in the note or leaves its comment.
    await core.run(h, "clip.split", { clips: footage().map((c) => c.id), at: 5.5 });
    const [long, length] = [doc(), () => Math.max(...footage().map((c) => ticksToSeconds(c.start + c.duration)))];
    const was = length();
    answer = () =>
      says({
        zooms: [{ comment: cut, time: 0.5, duration: 4 }, { comment: title, time: 60 }],
        transitions: [{ comment: cut, time: 5.9, kind: "crossfade" }, { comment: cut, time: 15 }],
        pauses: { comment: music, min: 1, keep: 0.3 },
        fixes: { [cut]: { done: true, note: "Zoomed in" }, [title]: { done: true, note: "Zoomed in" }, [music]: { done: true, note: "Tightened" } },
      });
    const moved = await core.aiRun(h, "beacon-cloud", [cut, title, music]);
    expect(await moved.done).toMatchObject({ done: 2, left: [title], message: "a zoom needs the speaker filling the picture there" });
    expect(footage()[0]!.animations.length).toBe(2);
    expect(doc().tracks.flatMap((t) => t.clips).filter((c) => c.type === "transition").map((c) => (c.props.transition as { kind: string }).kind)).toEqual(["crossfade"]);
    expect(length()).toBeLessThan(was - 5);
    expect(doc().doneComments!.find((c) => c.id === cut)!.note).toBe("Zoomed in (not all of it: a transition needs a cut, and there isn't one there with room for it)");
    await core.undoAgents(h);
    expect(doc().tracks).toEqual(long.tracks);

    // Cut by the user while it was worked out: its word numbers no longer hold, so nothing is changed.
    answer = async () => {
      await core.run(h, "timeline.rippleDelete", { ranges: [{ start: 0, end: 1 }] });
      return says({ keep: [[0, 3]], fixes: { [cut]: { done: true, note: "x" } } });
    };
    await expect((await core.aiRun(h, "beacon-cloud", [cut])).done).rejects.toThrow("so nothing was changed");
    expect(ticksToSeconds(footage()[0]!.mediaStart ?? 0)).toBeCloseTo(1, 1);
    expect(doc().comments.map((c) => c.id)).toContain(cut);
    // A comment changed, moved or deleted meanwhile: the answer is to what it said before, so nothing is changed.
    for (const change of [{ text: "keep it all" }, { start: 0.2, end: 0.6 }, undefined]) {
      const it = await comment("cut the start", 0.5, 1);
      const tracks = doc().tracks;
      answer = async () => {
        await core.run(h, change ? "comment.set" : "comment.remove", { comment: it, ...change });
        return says({ look: { comment: it, params: { warmth: 0.9 } }, fixes: { [it]: { done: true, note: "x" } } });
      };
      await expect((await core.aiRun(h, "beacon-cloud", [it])).done).rejects.toThrow("a comment was changed or deleted while Beacon Cloud worked out the edit, so nothing was changed");
      expect(doc().tracks).toEqual(tracks);
      expect(doc().doneComments?.some((c) => c.id === it) ?? false).toBe(false);
      if (change) await core.run(h, "comment.remove", { comment: it });
    }
    // Asked for something inside a stretch that is cut: one it couldn't do stays, at the join, not lost and counted done.
    const said = (await core.query(h, "transcript.get", { format: "words" })) as { start: number; end: number }[];
    const inside = await comment("music here", said[3]!.start + 0.05, said[3]!.end - 0.05);
    const moment = await comment("and a sound", said[3]!.start + 0.1);
    const after = await comment("a logo", said[6]!.start, said[6]!.end);
    const rough = await comment("cut that", 0);
    answer = () => says({ keep: [[0, 1], [5, said.length - 1]], fixes: { [rough]: { done: true, note: "Cut" }, ...Object.fromEntries([inside, moment, after].map((id) => [id, { done: false, note: "In the AI panel" }])) } });
    const kept = await core.aiRun(h, "beacon-cloud", [inside, moment, after, rough]);
    expect(await kept.done).toMatchObject({ done: 1 });
    const now = (await core.query(h, "transcript.get", { format: "words" })) as { start: number; end: number }[];
    const at = (id: string) => doc().comments.find((c) => c.id === id)!;
    for (const id of [inside, moment]) {
      expect(at(id).end).toBeUndefined();
      expect(ticksToSeconds(at(id).start)).toBeGreaterThan(now[1]!.end - 0.1);
      expect(ticksToSeconds(at(id).start)).toBeLessThan(now[2]!.start + 0.05);
    }
    expect(ticksToSeconds(at(after).start)).toBeCloseTo(now[3]!.start, 1);
    expect(ticksToSeconds(at(after).end!)).toBeCloseTo(now[3]!.end, 1);
    await core.undoAgents(h);
    for (const id of [inside, moment, after, rough]) await core.run(h, "comment.remove", { comment: id });
    // What is attached goes with the prompt: text as it is, a picture as one.
    const script = await core.attachFile(h, { name: "script.md", data: Buffer.from("# The hook").toString("base64") });
    const shot = await core.attachFile(h, { path: join(FIXTURES, "image.png") });
    const to = (await core.run(h, "comment.add", { start: 0, text: "cut to my script", files: [script, shot] })).results[0] as string;
    answer = () => says({ fixes: { [to]: { done: true, note: "It follows the script" } } });
    await (await core.aiRun(h, "beacon-cloud", [to])).done;
    const sent = asked.at(-1)!.messages[0]!.content as unknown as { type: string; text?: string; image_url?: { url: string } }[];
    expect(sent[0]!.text).toContain("cut to my script (attached: script.md, image.png)");
    expect(sent[1]!.text).toBe(`Attached to ${to}: script.md\n\n# The hook`);
    expect(sent[3]!.image_url!.url).toStartWith("data:image/png;base64,");
    expect(JSON.stringify(sent)).not.toContain(dir);

    answer = () => Response.json({ detail: "this needs about 3 credits and you have 1: add credits, or ask for less" }, { status: 402 });
    await expect((await core.aiRun(h, "beacon-cloud", [cut])).done).rejects.toThrow("Beacon Cloud: this needs about 3 credits and you have 1");
    await core.close(h);
  } finally {
    delete process.env.BEACON_CLOUD_AUTH;
    void server.stop(true);
  }
}, 90_000);

test.skipIf(!existsSync(VIDEO) || !existsSync(AUDIO))("Ask Beacon Cloud with nothing on the timeline: the Media Bin's footage is laid out in the order it was recorded (its music left out), transcribed, then edited; laying it out is its own undo step", async () => {
  let asked = "";
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      asked = ((await req.json()) as { messages: { content: string }[] }).messages[0]!.content;
      const id = /(comment-\w+) on the whole video/.exec(asked)?.[1] ?? "none";
      return Response.json({ message: { content: JSON.stringify({ keep: [[0, 1], [3, 3]], fixes: { [id]: { done: true, note: "Rough cut" } } }) }, credits: 4 });
    },
  });
  process.env.BEACON_CLOUD_AUTH = `http://localhost:${server.port}`;
  const session = JSON.stringify({ client: "c", access: "at-1", expires: Date.now() + 3600_000 });
  const core = new LocalCore({ cacheDir: join(dir, "cache-bin"), configDir: join(dir, "config-bin"), ai: { clis: {} }, secrets: { get: async (id) => (id === "beacon-cloud-sign-in" ? session : undefined), set: async () => {} } });
  try {
    const h = await core.create({ path: join(dir, "bin.beproj") });
    const empty = await core.aiRun(h, "beacon-cloud", [(await core.run(h, "comment.add", { start: 0, text: "rough cut" })).results[0] as string]);
    await expect(empty.done).rejects.toThrow("import your footage first");
    // Recorded second, then first; and a song.
    const [second, first, song] = [join(dir, "b-second.mp4"), join(dir, "a-first.mp4"), join(dir, "song.m4a")];
    for (const f of [second, first]) await runTool([tool("ffmpeg"), "-v", "error", "-i", VIDEO, "-i", AUDIO, "-map", "0:v", "-map", "1:a", "-t", "4", "-c", "copy", f]);
    await runTool([tool("ffmpeg"), "-v", "error", "-i", AUDIO, "-t", "3", "-c", "copy", song]);
    utimesSync(first, new Date(2026, 0, 1), new Date(2026, 0, 1));
    utimesSync(second, new Date(2026, 0, 2), new Date(2026, 0, 2));
    const got = await core.import(h, [second, song, first], { place: false });
    for (const j of got.jobs) await core.cancelJob(j).catch(() => {});
    const [, , a] = got.assets as [string, string, string];
    const def = core.registry.jobAnalyzers.get("transcript")!;
    mkdirSync(join(core.cacheDir, "derived"), { recursive: true });
    // `a` has its transcript already; `b`'s is made now, by a stand-in transcriber.
    const said = (w: string[]) => ({ streams: { 0: { model: "t", language: "en", words: w.map((text, i) => ({ text, start: i + 0.1, end: i + 0.8, p: 1 })), speech: [[0, 4]] } } });
    const cache = (asset: string) => new DerivedData(core.registry, core.cacheDir, () => ({}) as never, (id) => (id === "transcriber" ? "apple" : "")).cacheFile(core.doc(h).assets[asset]!, def);
    const real = def.analyze;
    def.analyze = async (asset) => said(asset.id === a ? ["one", "two", "three", "four"] : ["five", "six", "seven", "eight"]) as never;
    const c = (await core.run(h, "comment.add", { start: 0, text: "rough cut" })).results[0] as string;
    // No Whisper model here: it says where to get one, with the footage laid out.
    await expect((await core.aiRun(h, "beacon-cloud", [c])).done).rejects.toThrow("Transcripts need the Whisper large-v3-turbo speech model: download it in Settings › Transcripts, or choose Apple's transcriber there");
    await core.undoAgents(h);
    expect(core.doc(h).tracks.flatMap((t) => t.clips)).toEqual([]);
    await core.setPreference("transcriber", "apple");
    const steps = (await core.history(h)).undo.length;
    writeFileSync(cache(a), JSON.stringify(said(["one", "two", "three", "four"])));
    const job = await core.aiRun(h, "beacon-cloud", [c]);
    expect(await job.done).toMatchObject({ done: 1, left: [] });
    def.analyze = real;
    expect(asked).toContain(`${c} on the whole video: rough cut`);
    expect(asked).toMatch(/one two three four[^]*five six seven eight/);
    const words = ((await core.query(h, "transcript.get", { format: "words" })) as { text: string }[]).map((w) => w.text);
    expect(words).toEqual(["one", "two", "four"]);
    // The credits it took, in History.
    expect(core.doc(h).doneComments!.at(-1)).toMatchObject({ id: c, credits: 4 });
    expect(core.doc(h).tracks.flatMap((t) => t.clips).some((k) => k.assetId === got.assets[1])).toBe(false);
    expect((await core.history(h)).steps.undo.slice(steps).map((s) => s.label)).toEqual(["Ask AI: the Media Bin on the timeline", "Ask AI: rough cut"]);
    await core.close(h);
  } finally {
    delete process.env.BEACON_CLOUD_AUTH;
    void server.stop(true);
  }
}, 60_000);
