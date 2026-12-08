import { readdirSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { z } from "zod";
import { jobSignal } from "@beacon/media";
import { assetName, defineAction, defineFeature, defineQuery } from "@beacon/model";

const TOKEN = "beacon-cloud-token";
/** The user's keys a cloud job can use, sent with it when they say so (`cloudKeys`): music on their own Epidemic Sound account. */
const KEYS = ["epidemic-sound-api-key", "openai-api-key", "openrouter-api-key"];
/** Beacon Cloud's API; `BEACON_CLOUD_URL` points it elsewhere (a test, another deployment). */
const api = () => (process.env.BEACON_CLOUD_URL ?? "https://richardbray89--beacon-cloud-api.us-east.modal.run").replace(/\/$/, "");

/** A job as Beacon Cloud reports it. */
export interface CloudJob {
  id: string;
  title: string;
  state: "uploading" | "queued" | "running" | "done" | "failed";
  step?: string | null;
  steps?: { step: string; seconds: number }[];
  error?: string;
  result?: { bytes: number; url: string; expires: number };
  created: number;
}

async function tokenOf(secret: ((id: string) => Promise<string | undefined>) | undefined): Promise<string> {
  const token = await secret?.(TOKEN);
  if (!token) throw new Error("no Beacon Cloud access token: add it in Settings › AI (Beacon Cloud)");
  return token;
}

async function call<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const signal = jobSignal();
  const r = await fetch(`${api()}${path}`, { ...init, ...(signal ? { signal } : {}), headers: { Authorization: `Bearer ${token}`, ...init.headers } });
  if (r.status === 401) throw new Error("Beacon Cloud refused the access token: check it in Settings › AI");
  if (!r.ok) throw new Error(`Beacon Cloud: ${init.method ?? "GET"} ${path} failed (${r.status}) ${(await r.text()).slice(0, 300)}`);
  return (await r.json()) as T;
}

/** The files under a path: itself, or a folder's (a .brec recording), named relative to the folder's parent. */
function filesOf(path: string): { name: string; path: string; size: number }[] {
  const s = statSync(path);
  if (s.isFile()) return [{ name: basename(path), path, size: s.size }];
  const parent = join(path, "..");
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith("."))
    .map((e) => join(e.parentPath, e.name))
    .map((p) => ({ name: relative(parent, p), path: p, size: statSync(p).size }));
}

const submit = defineAction({
  id: "cloud.submit",
  description:
    "Send this project's media to Beacon Cloud to be edited there (transcribed; rough-cut by Gemini 4 Neon on the user's OpenRouter key, following `instructions`, else retakes removed; silences removed with the user's learned settings; Film Look, with `music` a calm instrumental Epidemic Sound track ducked under the voice on the user's own key, a 1080p export), then emailed to the user with the video and the Beacon project to review it: the media on the timeline is uploaded as a job (job_status; resumes if interrupted), then the cloud job starts and runs without this Mac or agent. When it says the upload is done, the user can close their agent. cloud_jobs follows it. Needs the user's Beacon Cloud access token (Settings › AI). Only when the user asks",
  args: z.strictObject({
    title: z.string().min(1).max(200).optional().describe("What the job and its email are called; the project's name by default"),
    instructions: z.string().max(60000).optional().describe("What the user asked for, in their words, and the video's script if there is one (e.g. its script.md): the cloud's rough cut follows them"),
    music: z.boolean().default(false).describe("Add music: needs the user's Epidemic Sound key and Use My Keys in Beacon Cloud on; downloads count against their subscription"),
  }),
  resolve: ({ title, instructions, music }, ctx) => {
    const used = new Set(ctx.project.tracks.flatMap((t) => t.clips.map((c) => c.assetId)).filter(Boolean));
    const assets = Object.values(ctx.project.assets).filter((a) => used.has(a.id) && (a.kind === "video" || a.kind === "audio" || a.kind === "recording"));
    if (!assets.length) throw new Error("nothing to send: put a recording, video or audio on the timeline first");
    const name = title ?? (assets.length === 1 ? assetName(assets[0]!) : "Beacon Cloud edit");
    return {
      label: "Send to Beacon Cloud",
      task: {
        label: `Send ${name} to Beacon Cloud`,
        run: async (env) => {
          const token = await tokenOf(env.secret);
          // Read before anything goes up, so a missing key stops the job here rather than in the cloud.
          const keys: Record<string, string> = {};
          if (env.pref("cloudKeys") === "on") for (const id of KEYS) {
            const v = await env.secret(id);
            if (v) keys[id] = v;
          }
          if (music && !keys["epidemic-sound-api-key"]) throw new Error(env.pref("cloudKeys") === "on" ? "music needs your Epidemic Sound key: add it in Settings › AI" : "music needs your Epidemic Sound key in the cloud: turn on Use My Keys in Beacon Cloud");
          const files = assets.flatMap((a) => filesOf(a.path));
          const total = files.reduce((n, f) => n + f.size, 0);
          const job = await call<CloudJob & { part: number }>(token, "/jobs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: name, instructions: instructions ?? "", files: files.map(({ name, size }) => ({ name, size })) }),
          });
          let sent = 0;
          for (const [n, f] of files.entries()) {
            const have = new Set((await call<{ parts: number[] }>(token, `/jobs/${job.id}/files/${n}`)).parts);
            const parts = Math.ceil(f.size / job.part);
            for (let p = 0; p < parts; p++) {
              const size = Math.min(job.part, f.size - p * job.part);
              if (!have.has(p)) await call(token, `/jobs/${job.id}/files/${n}/${p}`, { method: "PUT", body: Bun.file(f.path).slice(p * job.part, p * job.part + size) });
              sent += size;
              env.progress(sent / total, `Uploading ${f.name} · ${Math.round(sent / 1e6)} of ${Math.round(total / 1e6)} MB`);
            }
          }
          // The keys go with the start alone: Beacon Cloud hands them to the job's container and keeps none.
          await call(token, `/jobs/${job.id}/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys, music }) });
          return () => ({ label: "Send to Beacon Cloud", note: `Uploaded: Beacon Cloud is editing ${name} as ${job.id} and will email the link. Nothing more is needed here: cloud_jobs follows it.` });
        },
      },
    };
  },
});

/** Editing in Beacon Cloud: a project's media sent up, edited on a GPU there, the result emailed. */
export const cloud = defineFeature({
  id: "cloud",
  version: 1,
  secrets: [
    { id: TOKEN, title: "Beacon Cloud access token" },
    { id: "openrouter-api-key", title: "OpenRouter API key" },
  ],
  preferences: [
    {
      id: "cloudKeys",
      title: "Use My Keys in Beacon Cloud",
      description: "Send your API keys (OpenRouter for the rough cut, OpenAI for retakes, Epidemic Sound for music) with a Beacon Cloud job so it can use them, on your accounts: used for that job alone and never kept there",
      options: [
        { id: "on", title: "On", description: "A cloud job can add music on your Epidemic Sound account" },
        { id: "off", title: "Off", description: "No key leaves this Mac: cloud jobs do without music" },
      ],
      default: "on",
    },
  ],
  actions: [submit],
  queries: [
    defineQuery({
      id: "cloud.jobs",
      description: "The user's Beacon Cloud jobs, newest first: state (uploading, queued, running, done, failed), the step running, each finished step's seconds, and when done the download link (`result.url`, valid 14 days)",
      args: z.strictObject({ id: z.string().optional().describe("One job") }),
      run: async ({ id }, ctx) => {
        const token = await tokenOf(ctx.secret);
        return id ? call<CloudJob>(token, `/jobs/${id}`) : call<CloudJob[]>(token, "/jobs");
      },
    }),
  ],
});
