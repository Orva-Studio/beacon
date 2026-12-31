import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { jobSignal } from "@beacon/media";
import { clipEnd, defineAction, ticksToSeconds, type ActionStep, type Asset, type Project } from "@beacon/model";
import { trackIndex } from "../broll";
import { nearestAspect } from "../broll/models";
import { mediaInfo } from "../media";
import { call, needCredential, type Credential } from "./auth";

const SHAPES = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
const KINDS = {
  image: { noun: "image", label: "Add Made Image", ext: ".png", media: "image" },
  broll: { noun: "clip", label: "Add Made Clip", ext: ".mp4", media: "video" },
  sound: { noun: "sound effect", label: "Add Made Sound Effect", ext: ".wav", media: "audio" },
} as const;
type Kind = keyof typeof KINDS;

const POLL = () => Number(process.env.BEACON_CLOUD_POLL_MS ?? 4000);
/** Beacon Cloud gives up on one, and gives its credits back, after an hour. */
const LONGEST = 65 * 60_000;
/** Answers missed in a row before giving up: the network dropping for a moment loses nothing. */
const MISSES = 10;

const free = (project: Project, name: string, from: number, to: number) =>
  project.tracks.find((t) => t.name === name && !t.locked && t.clips.every((c) => ticksToSeconds(clipEnd(c)) <= from + 1e-6 || ticksToSeconds(c.start) >= to - 1e-6))?.id;

async function pause(ms: number) {
  await Bun.sleep(ms);
  jobSignal()?.throwIfAborted();
}

/** Until it is made; throws when it couldn't be. */
async function made(c: Credential, id: string, noun: string, tell: (seconds: number) => void) {
  const from = Date.now();
  for (let missed = 0; Date.now() - from < LONGEST; ) {
    await pause(POLL());
    try {
      const { state } = await call<{ state: "making" | "done" | "failed" }>(c, `/make/${id}`);
      missed = 0;
      if (state === "done") return;
      if (state === "failed") throw new Failed(`the ${noun} couldn't be made: describe it another way. No credits were used`);
    } catch (e) {
      jobSignal()?.throwIfAborted();
      if (e instanceof Failed || ++missed === MISSES) throw e;
    }
    tell(Math.round((Date.now() - from) / 1000));
  }
  throw new Error(`the ${noun} took too long to make`);
}
class Failed extends Error {}

async function download(c: Credential, id: string, path: string) {
  const signal = jobSignal();
  const r = await fetch(`${c.base}/make/${id}/file`, { headers: { Authorization: `Bearer ${c.token}` }, ...(signal ? { signal } : {}) });
  if (!r.ok) throw new Error(`Beacon Cloud: what it made couldn't be downloaded (${r.status})`);
  await Bun.write(path, r);
}

export const cloudMake = defineAction({
  id: "cloud.make",
  description:
    "Make an image, a video clip or a sound effect from a description with Beacon Cloud, on the user's credits, and put it on the timeline at `time` (default the playhead): an image or clip on a B-roll track above the talk, a sound on an SFX track; the file is kept in the project's media folder. Costs 2 credits an image, 2 a second of clip (4 to 15 seconds), 1 for every 10 seconds of sound (30 at most); one that fails costs nothing, but cancelling once it has started may still cost its credits. Beacon Cloud picks the model. Needs the user signed in to Beacon Cloud (Settings › AI). Runs as a job (job_status). Only when the user asks: say what it costs first",
  args: z.strictObject({
    kind: z.enum(["image", "broll", "sound"]).describe("broll: a video clip"),
    prompt: z.string().trim().min(1).max(2000).describe("What it shows, or sounds like"),
    time: z.number().nonnegative().optional(),
    seconds: z.number().min(0.5).max(60).default(5).describe("How long: a clip 4 to 15, a sound up to 30; an image is shown for this long"),
    shape: z.enum(SHAPES).optional().describe("Image or clip; default the nearest to the canvas"),
  }),
  resolve: ({ kind, prompt, time, seconds, shape }, ctx) => {
    if (kind === "broll" && (seconds < 4 || seconds > 15)) throw new Error("a clip is 4 to 15 seconds long");
    if (kind === "sound" && seconds > 30) throw new Error("a sound effect is 30 seconds long at most");
    const { noun, label, ext, media } = KINDS[kind as Kind];
    const at = time ?? ctx.session.playhead;
    const { width, height } = ctx.project.settings;
    const body = { kind, prompt, ...(kind === "sound" ? {} : { shape: shape ?? nearestAspect({ aspects: [...SHAPES] }, width, height) }), ...(kind === "image" ? {} : { seconds: kind === "broll" ? Math.ceil(seconds) : seconds }) };
    return {
      label,
      task: {
        label: `Make ${kind === "image" ? "an image" : `a ${noun}`} with Beacon Cloud`,
        run: async (env) => {
          const c = await needCredential(env);
          if (!c.signedIn) throw new Error("sign in to Beacon Cloud in Settings › AI for this (an access token can't use it)");
          const { id, credits } = await call<{ id: string; credits: number }>(c, "/make", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
          env.progress(0.05, `Making the ${noun}`);
          await made(c, id, noun, (s) => env.progress(Math.min(0.85, 0.05 + s / 150), `Making the ${noun} · ${s} s`));
          env.progress(0.9, "Downloading");
          const dir = join(env.mediaDir, "Made");
          mkdirSync(dir, { recursive: true });
          const name = prompt.replace(/[/\\:*?"<>|\s]+/g, " ").slice(0, 40).trim();
          const path = join(dir, `${name} ${id.slice(5, 13)}${ext}`);
          let asset: Omit<Asset, "id">;
          try {
            await download(c, id, path);
            asset = { ...(await env.asset(path, media)), name };
          } catch (e) {
            rmSync(path, { force: true });
            throw e;
          }
          return (now) => {
            const length = kind === "image" ? seconds : mediaInfo(asset as Asset).duration;
            const row = kind === "sound" ? "SFX" : "B-roll";
            const track = free(now.project, row, at, at + length);
            const steps: ActionStep[] = [{ command: "asset.add", args: asset }];
            if (!track) steps.push({ command: "track.add", args: { name: row, ...(kind === "sound" ? {} : { index: trackIndex(now.project, now.registry, at, at + length) }) } });
            steps.push({ command: "asset.place", args: (r: unknown[]) => ({ asset: r[0], time: at, track: track ?? r[1], ...(kind === "image" ? { duration: seconds } : {}) }) });
            return { label, steps, after: (r) => [{ command: "selection.set", args: { clips: r.at(-1) as string[], linked: false } }], note: `Made with Beacon Cloud: ${credits} credit${credits === 1 ? "" : "s"}` };
          };
        },
      },
    };
  },
});
