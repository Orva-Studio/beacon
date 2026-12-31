import { afterAll, expect, test } from "bun:test";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { tool } from "@beacon/media";
import { clipEnd, ticksToSeconds } from "@beacon/model";
import { LocalCore } from "../src";

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const TAKE = join(FIXTURES, "take.brec");
const IMAGE = join(FIXTURES, "image.png");
const UHD = join(FIXTURES, "video-2.mp4");
const dir = mkdtempSync(join(tmpdir(), "beacon-angles-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A test video `w`×`h`, `seconds` long, as a model would make it. */
function footage(name: string, w: number, h: number, seconds = 4) {
  const out = join(dir, name);
  // Beacon's FFmpeg has no lavfi or x264: grey frames getting lighter, through VideoToolbox.
  if (!existsSync(out)) {
    const frames = seconds * 4;
    const raw = new Uint8Array(w * h * frames);
    for (let f = 0; f < frames; f++) raw.fill(40 + f * 10, f * w * h, (f + 1) * w * h);
    Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w}x${h}`, "-r", "4", "-i", "-", "-c:v", "h264_videotoolbox", "-pix_fmt", "yuv420p", out], { stdin: raw });
  }
  return out;
}

/** What each model takes, as Replicate's live schemas have it (2026-12-21), the fields that matter here. */
const text = { type: "string" };
const seconds = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum });
const SCHEMAS: Record<string, Record<string, unknown>> = {
  "alibaba/wan-3": { prompt: text, image: text, negative_prompt: text, duration: seconds(2, 30), resolution: { enum: ["480p", "720p", "1080p"] }, aspect_ratio: { enum: ["adaptive", "16:9", "9:16"] } },
  "google/veo-3.1-fast": { prompt: text, image: text, negative_prompt: text, duration: { enum: [4, 6, 8] }, resolution: { enum: ["720p", "1080p"] }, aspect_ratio: { enum: ["16:9", "9:16"] }, generate_audio: { type: "boolean" } },
  "bytedance/seedance-2.0": { prompt: text, image: text, duration: seconds(-1, 15), resolution: { enum: ["480p", "720p"] }, aspect_ratio: { enum: ["16:9", "9:16", "adaptive"] }, generate_audio: { type: "boolean" } },
  "black-forest-labs/flux-3": { prompt: text, images: { type: "array" }, draft: { type: "boolean" }, duration: { enum: ["auto", "5", "6", "7"] }, resolution: { enum: ["720p", "1080p"] }, aspect_ratio: { enum: ["auto", "16:9", "9:16"] }, generate_audio: { type: "boolean" } },
  "kwaivgi/kling-v3-video": { prompt: text, start_image: text, negative_prompt: text, mode: { enum: ["standard", "pro"] }, duration: seconds(3, 15), aspect_ratio: { enum: ["16:9", "9:16", "1:1"] }, generate_audio: { type: "boolean" } },
  "kwaivgi/kling-v4.0": { prompt: text, start_image: text, duration: seconds(3, 30), resolution: { enum: ["720p", "1080p"] }, aspect_ratio: { enum: ["16:9", "9:16", "1:1", "21:9"] } },
  "alibaba/happywan": { prompt: text, first_frame_image: text, duration: seconds(-1, 45), resolution: { enum: ["480p", "720p", "1080p"] }, aspect_ratio: { enum: ["adaptive", "16:9", "9:16"] }, generate_audio: { type: "boolean" } },
};

const uploads: { name: string; type: string }[] = [];
const predictions: { model: string; input: Record<string, unknown> }[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname.slice("/replicate".length);
    if (path.startsWith("/files/") && req.method === "GET") return new Response(Bun.file(join(dir, path.slice("/files/".length))));
    if (req.headers.get("authorization") !== "Bearer replicate-token") return Response.json({ detail: "Invalid token" }, { status: 401 });
    if (path === "/files" && req.method === "POST") {
      const file = (await req.formData()).get("content") as File;
      uploads.push({ name: file.name, type: file.type });
      writeFileSync(join(dir, `up-${file.name}`), new Uint8Array(await file.arrayBuffer()));
      return Response.json({ urls: { get: `${url.origin}/replicate/files/up-${file.name}` } });
    }
    const asked = path.match(/^\/models\/([\w.-]+\/[\w.-]+)$/);
    if (asked) return Response.json({ latest_version: { openapi_schema: { components: { schemas: { Input: { properties: SCHEMAS[asked[1]!] } } } } } });
    const posted = path.match(/^\/models\/([\w.-]+\/[\w.-]+)\/predictions$/);
    if (posted) {
      const { input } = (await req.json()) as { input: Record<string, unknown> };
      predictions.push({ model: posted[1]!, input });
      const id = `pred-${predictions.length}`;
      return Response.json({ id, status: "processing", urls: { get: `${url.origin}/replicate/predictions/${id}` } });
    }
    const m = path.match(/^\/predictions\/pred-(\d+)$/);
    const p = m && predictions[Number(m[1]) - 1];
    if (!p) return new Response("not found", { status: 404 });
    if (String(p.input.prompt ?? "").includes("[e005]")) return Response.json({ id: m![0], status: "failed", error: "E005: The input or output was flagged as sensitive" });
    if (p.model === "wan-video/wan-2.7-image") {
      copyFileSync(IMAGE, join(dir, "still.png"));
      return Response.json({ id: m![0], status: "succeeded", output: [`${url.origin}/replicate/files/still.png`] });
    }
    const out = p.model === "bytedance/video-upscaler" ? footage("1920x1080.mp4", 1920, 1080) : p.model in SCHEMAS || p.model === "sync/lipsync-2-pro" ? footage("1280x720.mp4", 1280, 720, 3) : footage("854x480.mp4", 854, 480);
    return Response.json({ id: m![0], status: "succeeded", output: `${url.origin}/replicate/files/${out.split("/").at(-1)}` });
  },
});
process.env.BEACON_REPLICATE_URL = `${server.url.origin}/replicate`;
process.env.BEACON_REPLICATE_POLL_MS = "10";

async function project(name: string, media: string) {
  const secrets = new Map([["replicate-api-token", "replicate-token"]]);
  const core = new LocalCore({ cacheDir: join(dir, `cache-${name}`), configDir: join(dir, `config-${name}`), secrets: { get: async (id) => secrets.get(id), set: async () => {} } });
  const h = await core.create({ path: join(dir, `${name}.beproj`) });
  const copy = join(dir, `${name}-${media.split("/").at(-1)}`);
  cpSync(media, copy, { recursive: true });
  const r = await core.import(h, [copy], { at: 0 });
  for (const j of r.jobs) await core.cancelJob(j).catch(() => {});
  return { core, h };
}

const clipOf = (core: LocalCore, h: string, id: string) => core.doc(h).tracks.flatMap((t) => t.clips).find((c) => c.id === id)!;

test.skipIf(!existsSync(TAKE) || !existsSync(IMAGE))("a camera angle: added over the camera on an Angles track, priced, then generated from the camera and its own sound with the room photos, Seedance then the upscaler, and shown in its clip in one undo step", async () => {
  const { core, h } = await project("gen", TAKE);
  const camera = core.doc(h).tracks.flatMap((t) => t.clips).find((c) => c.type === "video")!;
  const cameraTrack = core.doc(h).tracks.findIndex((t) => t.clips.includes(camera));
  await core.run(h, "playhead.set", { time: 0.2 });
  await core.run(h, "angles.add", {});
  const angles = core.doc(h).tracks[cameraTrack + 1]!;
  expect(angles.name).toBe("Angles");
  const angle = angles.clips[0]!;
  expect(angle.type).toBe("angle");
  expect((await core.session(h)).selection).toEqual([angle.id]);
  expect((await core.session(h)).inspector).toBe("angle");

  // Seedance's 4 s at its 480p price; no close-up crop from this camera (it is shown bigger than it is).
  expect(await core.query(h, "angle.estimate", { clip: angle.id })).toMatchObject({ seconds: 4, cost: 1.72, crop: false, camera: camera.id });

  // A room photo on the track, a note of the user's own.
  copyFileSync(IMAGE, join(dir, "room.png"));
  const img = await core.import(h, [join(dir, "room.png")]);
  await core.run(h, "angles.room", { track: angles.id, photos: [img.assets[0]] });
  await core.run(h, "clip.set", { clip: angle.id, props: { angle: { view: "three-quarter-right", note: "keep the plant in" } } });

  // Over the limit per generation (shared with B-roll), nothing is sent.
  await core.setPreference("brollLimit", "1");
  await expect(core.run(h, "angle.generate", { clip: angle.id })).rejects.toThrow("over the limit per generation");
  await core.setPreference("brollLimit", "0");
  expect(predictions).toHaveLength(0);

  const steps = (await core.history(h)).undo.length;
  const started = await core.run(h, "angle.generate", { clip: angle.id });
  const job = (started.results[0] as { job: string }).job;
  for (let s = "running"; s === "running"; await Bun.sleep(50)) s = (await core.job(job)).state;
  expect((await core.job(job)).error).toBeUndefined();

  expect(uploads.map((u) => u.type.replace("x-wav", "wav")).sort()).toEqual(["audio/wav", "image/png", "video/mp4"]);
  const [seedance, upscale] = predictions;
  expect(seedance!.model).toBe("bytedance/seedance-2.5");
  expect(seedance!.input).toMatchObject({ duration: -1, aspect_ratio: "adaptive", resolution: "480p", generate_audio: false });
  expect((seedance!.input.reference_videos as string[]).length).toBe(1);
  expect((seedance!.input.reference_audios as string[]).length).toBe(1);
  expect((seedance!.input.reference_images as string[]).length).toBe(1);
  const prompt = String(seedance!.input.prompt);
  for (const said of ["35 degrees to the speaker's right", "lips move exactly to [Audio1]", "[Image1] is a photo of this same room", "Also: keep the plant in", "Handheld"]) expect(prompt).toContain(said);
  expect(upscale!.model).toBe("bytedance/video-upscaler");
  expect(upscale!.input).toMatchObject({ scene: "aigc", target_resolution: "1080p", processing_type: "standard", video: expect.stringContaining("854x480.mp4") });

  const made = clipOf(core, h, angle.id);
  expect(made.assetId).toBeDefined();
  expect((made.props.angle as { takes: unknown[] }).takes).toHaveLength(1);
  expect(made.mediaStart).toBe(0);
  const asset = core.doc(h).assets[made.assetId!]!;
  expect(asset.path).toContain("/media/Angles/");
  expect(asset.derived.angle).toMatchObject({ view: "three-quarter-right", cost: 1.72, seconds: 4 });
  expect(readdirSync(join(dir, "gen.beproj", "media", "Angles")).sort()).toEqual(["Three-quarter, right.json", "Three-quarter, right.mp4"]);
  // Shown where the camera is: 1920 wide footage at the camera's scale for its width.
  const camWidth = (core.doc(h).assets[camera.assetId!]!.derived.media as { streams: { kind: string; width?: number }[] }).streams.filter((x) => x.kind === "video")[(camera.props.media as { stream?: number } | undefined)?.stream ?? 0]!.width!;
  expect((made.props.transform as { scaleX: number }).scaleX).toBeCloseTo(((camera.props.transform as { scaleX: number }).scaleX * camWidth) / 1920, 4);
  expect((await core.history(h)).undo.length).toBe(steps + 1);

  // Settings › AI's Upscaled to: 4K asks the upscaler for 4k. The interview's second camera, three-quarter on.
  await core.setPreference("angleResolution", "4k");
  await core.run(h, "clip.set", { clip: angle.id, props: { angle: { view: "three-quarter-left" } } });
  const again = ((await core.run(h, "angle.generate", { clip: angle.id })).results[0] as { job: string }).job;
  for (let s = "running"; s === "running"; await Bun.sleep(50)) s = (await core.job(again)).state;
  expect(predictions.at(-1)!.input).toMatchObject({ target_resolution: "4k" });
  expect(String(predictions.at(-2)!.input.prompt)).toContain("a second interview camera 35 degrees to the speaker's left");
  await core.setPreference("angleResolution", "1080p");
  await core.close(h);
}, 120_000);

test.skipIf(!existsSync(TAKE))("Seedance refusing a take says so plainly, offering another stretch, a crop or Wan 3.0", async () => {
  const { core, h } = await project("refuse", TAKE);
  await core.run(h, "playhead.set", { time: 0.2 });
  await core.run(h, "angles.add", {});
  const angle = (await core.session(h)).selection[0]!;
  await core.run(h, "clip.set", { clip: angle, props: { angle: { note: "[e005]" } } });
  const started = await core.run(h, "angle.generate", { clip: angle });
  const job = (started.results[0] as { job: string }).job;
  for (let s = "running"; s === "running"; await Bun.sleep(50)) s = (await core.job(job)).state;
  const said = ((await core.session(h)).features.angles as { errors: Record<string, string> }).errors[angle]!;
  expect(said).toContain("Seedance 2.5 declined this take");
  expect(said).toContain("Wan 3.0 (Settings › AI › Camera Angles › Model)");
  expect(clipOf(core, h, angle).assetId).toBeUndefined();
  await core.close(h);
}, 60_000);

test.skipIf(!existsSync(UHD))("a close-up from a 4K camera in a 1080p project is a crop of its own frames: free, nothing sent, in step with the camera", async () => {
  const { core, h } = await project("crop", UHD);
  const sent = predictions.length;
  const camera = core.doc(h).tracks.flatMap((t) => t.clips).find((c) => c.type === "video")!;
  await core.run(h, "playhead.set", { time: 2 });
  await core.run(h, "angles.add", {});
  const angle = (await core.session(h)).selection[0]!;
  expect(await core.query(h, "angle.estimate", { clip: angle })).toMatchObject({ crop: true });
  const before = Buffer.from((await core.frame(h, 2.5, { width: 320 })).png).toString("base64");
  await core.run(h, "angle.crop", { clip: angle });
  const c = clipOf(core, h, angle);
  expect(c.assetId).toBe(camera.assetId);
  expect(c.mediaStart).toBe(camera.start === 0 ? Math.round(2 * 705_600_000) : c.mediaStart);
  expect((c.props.angle as { view: string; crop: boolean })).toMatchObject({ view: "closeup", crop: true });
  expect((c.props.transform as { scaleX: number }).scaleX).toBeCloseTo((camera.props.transform as { scaleX: number }).scaleX * 1.6, 4);
  expect(Buffer.from((await core.frame(h, 2.5, { width: 320 })).png).toString("base64")).not.toBe(before);
  expect(predictions.length).toBe(sent);
  await core.close(h);
}, 60_000);

test.skipIf(!existsSync(TAKE))("New Angle Here on a camera clip makes the angle of that clip: at the playhead when it is on the clip, else from the clip's start; never of a non-camera clip", async () => {
  const { core, h } = await project("here", TAKE);
  const camera = core.doc(h).tracks.flatMap((t) => t.clips).find((c) => c.type === "video")!;
  const start = ticksToSeconds(camera.start);
  const end = ticksToSeconds(clipEnd(camera));
  const angleOf = async () => clipOf(core, h, (await core.session(h)).selection[0]!);
  await core.run(h, "playhead.set", { time: start + 1 });
  await core.run(h, "angles.add", { camera: camera.id });
  let a = await angleOf();
  expect(a.type).toBe("angle");
  expect(ticksToSeconds(a.start)).toBeCloseTo(start + 1, 1);
  expect(ticksToSeconds(a.duration)).toBeCloseTo(Math.min(3, end - start - 1), 1);
  await core.run(h, "playhead.set", { time: end + 5 });
  await core.run(h, "angles.add", { camera: camera.id });
  a = await angleOf();
  expect(ticksToSeconds(a.start)).toBeCloseTo(start, 1);
  const other = core.doc(h).tracks.flatMap((t) => t.clips).find((c) => c.type !== "video" && c.type !== "angle")!;
  await expect(core.run(h, "angles.add", { camera: other.id })).rejects.toThrow("New Angle Here is for a camera clip");
  await core.close(h);
}, 60_000);

test.skipIf(!existsSync(TAKE) || !existsSync(IMAGE))("Camera Angles offers B-roll's models, and each but Seedance 2.5 animates the still by its own inputs: the start picture's name, a length it makes, the still's shape, no sound", async () => {
  const { core, h } = await project("each", TAKE);
  const options = async (id: string) => (await core.preferences()).find((p) => p.id === id)!.options.map((o) => o.title);
  expect(await options("angleModel")).toEqual(await options("brollModel"));
  await core.run(h, "playhead.set", { time: 0.2 });
  await core.run(h, "angles.add", {});
  const angle = (await core.session(h)).selection[0]!;
  await core.run(h, "clip.set", { clip: angle, props: { angle: { view: "three-quarter-left" } } });
  const still = expect.stringContaining("still.png");
  const said = Math.ceil(ticksToSeconds(clipOf(core, h, angle).duration) - 1e-6);
  const least = (n: number) => Math.max(n, said);
  const each: [string, string, Record<string, unknown>][] = [
    ["veo-3.1-fast", "google/veo-3.1-fast", { image: still, duration: 4, resolution: "720p", aspect_ratio: "16:9", generate_audio: false }],
    ["seedance-2.0", "bytedance/seedance-2.0", { image: still, duration: least(4), resolution: "720p", aspect_ratio: "adaptive", generate_audio: false }],
    ["flux-3", "black-forest-labs/flux-3", { images: [still], duration: "5", resolution: "720p", draft: false, aspect_ratio: "auto", generate_audio: false }],
    ["kling-v3", "kwaivgi/kling-v3-video", { start_image: still, duration: least(3), mode: "standard", aspect_ratio: "16:9", generate_audio: false }],
    ["kling-v4", "kwaivgi/kling-v4.0", { start_image: still, duration: least(3), resolution: "720p", aspect_ratio: "16:9" }],
    ["happywan", "alibaba/happywan", { first_frame_image: still, duration: least(3), resolution: "720p", aspect_ratio: "adaptive", generate_audio: false }],
  ];
  for (const [id, slug, input] of each) {
    await core.setPreference("angleModel", id);
    const sent = predictions.length;
    const job = ((await core.run(h, "angle.generate", { clip: angle })).results[0] as { job: string }).job;
    for (let s = "running"; s === "running"; await Bun.sleep(50)) s = (await core.job(job)).state;
    expect((await core.job(job)).error).toBeUndefined();
    expect(predictions.slice(sent).map((p) => p.model)).toEqual(["wan-video/wan-2.7-image", slug, "sync/lipsync-2-pro", "bytedance/video-upscaler"]);
    const got = predictions[sent + 1]!.input;
    expect(got).toMatchObject(input);
    // Nothing it has no field for.
    expect(Object.keys(got).filter((k) => !(k in SCHEMAS[slug]!))).toEqual([]);
  }
  await core.close(h);
}, 120_000);

test.skipIf(!existsSync(TAKE) || !existsSync(IMAGE))("with Wan 3.0 as the Camera Angles model: a frame of the camera (and the room photos) shown from the angle by Wan 2.7 Image, animated by Wan 3.0 at 720p, lip-synced to the take's sound for the angle's length, then upscaled; priced as all three", async () => {
  const { core, h } = await project("wan", TAKE);
  await core.setPreference("angleModel", "wan");
  await core.run(h, "playhead.set", { time: 0.2 });
  await core.run(h, "angles.add", {});
  const angle = (await core.session(h)).selection[0]!;
  // Its own length (2 s at least) at $0.07 for Wan and $0.08325 for the lip sync, and a still at $0.03; Seedance always makes 4 s.
  const length = ticksToSeconds(clipOf(core, h, angle).duration);
  const seconds = Math.max(2, Math.ceil(length - 1e-6));
  const price = Math.round((seconds * (0.07 + 0.08325) + 0.03) * 100) / 100;
  expect(await core.query(h, "angle.estimate", { clip: angle })).toMatchObject({ model: "wan", seconds, cost: price });
  const track = core.doc(h).tracks.find((t) => t.clips.some((c) => c.id === angle))!;
  copyFileSync(IMAGE, join(dir, "wan-room.png"));
  const img = await core.import(h, [join(dir, "wan-room.png")]);
  await core.run(h, "angles.room", { track: track.id, photos: [img.assets[0]] });
  await core.run(h, "clip.set", { clip: angle, props: { angle: { view: "three-quarter-right", note: "keep the plant in" } } });
  const [sentUploads, sent] = [uploads.length, predictions.length];
  const job = ((await core.run(h, "angle.generate", { clip: angle })).results[0] as { job: string }).job;
  for (let s = "running"; s === "running"; await Bun.sleep(50)) s = (await core.job(job)).state;
  expect((await core.job(job)).error).toBeUndefined();
  expect(uploads.slice(sentUploads).map((u) => u.type.replace("x-wav", "wav")).sort()).toEqual(["audio/wav", "image/png", "image/png"]);
  const [still, motion, lipsync, upscale] = predictions.slice(sent);
  expect(still!.model).toBe("wan-video/wan-2.7-image");
  expect((still!.input.images as string[]).length).toBe(2);
  for (const said of ["35 degrees to the speaker's right", "looking where they look in the first image", "photo of this same room", "Also: keep the plant in"]) expect(String(still!.input.prompt)).toContain(said);
  expect(motion!.model).toBe("alibaba/wan-3");
  expect(motion!.input).toMatchObject({ image: expect.stringContaining("still.png"), resolution: "720p", duration: seconds });
  expect(String(motion!.input.prompt)).toContain("the camera stays at this angle");
  // The take's sound, cut to the angle's own length, so the shot ends with it.
  expect(lipsync!.model).toBe("sync/lipsync-2-pro");
  expect(lipsync!.input).toMatchObject({ video: expect.stringContaining("1280x720.mp4"), audio: expect.stringContaining("said.wav"), sync_mode: "cut_off" });
  const sent_wav = join(dir, "up-said.wav");
  const probe = Bun.spawnSync([tool("ffprobe"), "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", sent_wav]);
  expect(Number(probe.stdout.toString())).toBeCloseTo(length, 1);
  expect(upscale!.model).toBe("bytedance/video-upscaler");
  expect(upscale!.input).toMatchObject({ video: expect.stringContaining("1280x720.mp4") });
  const made = clipOf(core, h, angle);
  expect(core.doc(h).assets[made.assetId!]!.derived.angle).toMatchObject({ cost: price, seconds });
  expect(JSON.parse(await Bun.file(core.doc(h).assets[made.assetId!]!.path.replace(/\.mp4$/, ".json")).text()).models).toEqual(["wan-video/wan-2.7-image", "alibaba/wan-3", "sync/lipsync-2-pro", "bytedance/video-upscaler"]);
  await core.setPreference("angleModel", "seedance");
  await core.close(h);
}, 120_000);
