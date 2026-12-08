import { readdirSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { z } from "zod";
import { jobSignal } from "@beacon/media";
import { assetName, defineAction, defineFeature, defineQuery } from "@beacon/model";

const TOKEN = "beacon-cloud-token";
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
    "Send this project's media to Beacon Cloud to be edited there (transcribed, silences removed with the user's learned settings, Film Look, a 1080p export), then emailed to the user: the media on the timeline is uploaded as a job (job_status; resumes if interrupted), then the cloud job starts and runs without this Mac or agent. When it says the upload is done, the user can close their agent. cloud_jobs follows it. Needs the user's Beacon Cloud access token (Settings › AI). Only when the user asks",
  args: z.strictObject({
    title: z.string().min(1).max(200).optional().describe("What the job and its email are called; the project's name by default"),
    instructions: z.string().max(10000).optional().describe("What the user asked for, in their words: kept with the job (the cloud agent reads them in a later version)"),
  }),
  resolve: ({ title, instructions }, ctx) => {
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
          await call(token, `/jobs/${job.id}/start`, { method: "POST" });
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
  secrets: [{ id: TOKEN, title: "Beacon Cloud access token" }],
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
