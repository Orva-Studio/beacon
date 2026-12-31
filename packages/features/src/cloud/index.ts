import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { z } from "zod";
import { jobSignal } from "@beacon/media";
import { assetName, defineAction, defineFeature, defineQuery, walkClips, type QueryContext } from "@beacon/model";

import { call, CLOUD_WEB, credential, needCredential, SESSION, signIn, TOKEN } from "./auth";
import { cloudWorker } from "./edit";
import { cloudMake } from "./make";
import { cloudSkillFile, cloudSkills, openCloudSkill } from "./skills";

/** The user's keys a cloud job can use, sent with it when they say so (`cloudKeys`): music on their own Epidemic Sound account. */
const KEYS = ["epidemic-sound-api-key", "openai-api-key", "openrouter-api-key"];

/** A job as Beacon Cloud reports it. */
export interface CloudJob {
  id: string;
  title: string;
  state: "uploading" | "queued" | "running" | "done" | "failed";
  step?: string | null;
  steps?: { step: string; seconds: number }[];
  error?: string;
  result?: { bytes: number; url: string; expires: number; project?: string };
  created: number;
  /** The first version's id, on a fix round's version. */
  root?: string;
}

/** The account as Settings › AI's Beacon Cloud tab shows it. */
export const CLOUD_QUALITIES = ["fast", "balanced", "best"] as const;
export type CloudQuality = (typeof CLOUD_QUALITIES)[number];

export interface CloudAccount {
  signedIn: boolean;
  /** Through an access token typed in Your Keys, not a sign-in. */
  token?: boolean;
  email?: string;
  plan?: string;
  left?: number;
  used?: number;
  /** A month's credits on a paid plan, or Free's once; with `left`, what the credits ring fills against. */
  allowance?: number;
  /** When a paid plan's credits start again (seconds since the epoch). */
  resets?: number;
  /** This month's credits by action ("edit", "motion"…). */
  byAction?: Record<string, number>;
  unlimited?: boolean;
  /** How good a model its AI uses (Ask AI here, edits there): set on the account, the same on the web. */
  quality?: CloudQuality;
  accountUrl: string;
  /** The latest version of each edit, newest first; `created` in seconds since the epoch. */
  edits: { id: string; title: string; state: CloudJob["state"]; step?: string | null; created: number; url: string }[];
  error?: string;
  /** A sign-in is waiting in the browser. */
  signingIn?: boolean;
}

/** A file's SHA-256, which Beacon Cloud keeps uploads by: a file sent before isn't sent again. Remembered while Beacon runs. */
const hashes = new Map<string, string>();
async function hashOf(path: string, size: number, signal?: AbortSignal): Promise<string> {
  const key = `${path}\0${size}\0${statSync(path).mtimeMs}`;
  const known = hashes.get(key);
  if (known) return known;
  const h = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) {
    if (signal?.aborted) throw new Error("cancelled");
    h.update(chunk);
  }
  const hex = h.digest("hex");
  hashes.set(key, hex);
  return hex;
}

/** The .beproj folder a standalone project's media all sit in, found from their paths (actions don't see the project's own path). */
export function projectFolder(paths: string[]): string | undefined {
  const dirs = new Set(paths.map((p) => p.split(sep).findLastIndex((s) => s.endsWith(".beproj"))).map((i, k) => (i < 0 ? "" : paths[k]!.split(sep).slice(0, i + 1).join(sep))));
  const [only] = dirs;
  return dirs.size === 1 && only && existsSync(join(only, "project.json")) ? only : undefined;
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
    "Send this project's media to Beacon Cloud to be edited there (transcribed; rough-cut by Gemini 4 Neon on the user's OpenRouter key, following `instructions`, else retakes removed; silences removed with the user's learned settings; Film Look, with `music` a calm instrumental Epidemic Sound track ducked under the voice on the user's own key, a 1080p export), then emailed to the user with the video and the Beacon project to review it: the media on the timeline is uploaded as a job (job_status; resumes if interrupted), then the cloud job starts and runs without this Mac or agent. When it says the upload is done, the user can close their agent. cloud_jobs follows it. Needs the user signed in to Beacon Cloud (Settings › AI), or their access token. Only when the user asks",
  args: z.strictObject({
    title: z.string().min(1).max(200).optional().describe("What the job and its email are called; the project's name by default"),
    instructions: z.string().max(60000).optional().describe("What the user asked for, in their words, and the video's script if there is one (e.g. its script.md): the cloud's rough cut follows them"),
    music: z.boolean().default(false).describe("Add music: needs the user's Epidemic Sound key and Send My Keys with Cloud Edits on; downloads count against their subscription"),
  }),
  resolve: ({ title, instructions, music }, ctx) => {
    const used = new Set([...walkClips(ctx.project.tracks, ctx.registry)].map(({ clip }) => clip.assetId).filter(Boolean));
    const assets = Object.values(ctx.project.assets).filter((a) => used.has(a.id) && (a.kind === "video" || a.kind === "audio" || a.kind === "recording"));
    if (!assets.length) throw new Error("nothing to send: put a recording, video or audio on the timeline first");
    // A standalone project goes up whole and is edited as it is; otherwise its media, into a new project there.
    const folder = ctx.project.settings.standalone ? projectFolder(Object.values(ctx.project.assets).map((a) => a.path)) : undefined;
    // Music the cloud downloads would be in its copy of the project only, and missing from the one brought back.
    if (folder && music) throw new Error("music isn't available yet when a whole project is sent: add it here with music_add");
    const name = title ?? (folder ? basename(folder, ".beproj") : assets.length === 1 ? assetName(assets[0]!) : "Beacon Cloud edit");
    return {
      label: "Send to Beacon Cloud",
      task: {
        label: `Send ${name} to Beacon Cloud`,
        run: async (env) => {
          const token = await needCredential(env);
          // Read before anything goes up, so a missing key stops the job here rather than in the cloud.
          const keys: Record<string, string> = {};
          if (env.pref("cloudKeys") === "on") for (const id of KEYS) {
            const v = await env.secret(id);
            if (v) keys[id] = v;
          }
          if (music && !keys["epidemic-sound-api-key"]) throw new Error(env.pref("cloudKeys") === "on" ? "music needs your Epidemic Sound key: add it in Settings › AI" : "music needs your Epidemic Sound key in the cloud: turn on Send My Keys in Settings › AI › Your Keys");
          // Not the project's lock (core's LOCK_FILE): up there it would say this Mac still has the project open.
          const found = folder ? filesOf(folder).filter((f) => !f.name.split(sep).some((s) => s.startsWith(".")) && f.name !== join(basename(folder), "lock")) : assets.flatMap((a) => filesOf(a.path));
          const total = found.reduce((n, f) => n + f.size, 0);
          let read = 0;
          const files = [];
          for (const f of found) {
            env.progress(read / total / 4, `Checking ${f.name}`);
            files.push({ ...f, name: f.name.split(sep).join("/"), hash: await hashOf(f.path, f.size, jobSignal()) });
            read += f.size;
          }
          const job = await call<CloudJob & { part: number }>(token, "/jobs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: name, instructions: instructions ?? "", files: files.map(({ name, size, hash }) => ({ name, size, hash })), ...(folder ? { project: basename(folder) } : {}) }),
          });
          let sent = 0;
          for (const [n, f] of files.entries()) {
            const have = new Set((await call<{ parts: number[] }>(token, `/jobs/${job.id}/files/${n}`)).parts);
            const parts = Math.ceil(f.size / job.part);
            for (let p = 0; p < parts; p++) {
              const size = Math.min(job.part, f.size - p * job.part);
              if (!have.has(p)) await call(token, `/jobs/${job.id}/files/${n}/${p}`, { method: "PUT", body: Bun.file(f.path).slice(p * job.part, p * job.part + size) });
              sent += size;
              env.progress(0.25 + (0.75 * sent) / total, `Uploading ${f.name} · ${Math.round(sent / 1e6)} of ${Math.round(total / 1e6)} MB`);
            }
          }
          // The keys go with the start alone: Beacon Cloud hands them to the job's container and keeps none.
          await call(token, `/jobs/${job.id}/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys, music }) });
          return () => ({ label: "Send to Beacon Cloud", note: `Uploaded: Beacon Cloud is editing ${name} as ${job.id} and will email the link. Nothing more is needed here: cloud_jobs follows it${folder ? ", and cloud_download brings the edited project back beside this one" : ""}.` });
        },
      },
    };
  },
});

const download = defineAction({
  id: "cloud.download",
  description:
    "Bring a finished Beacon Cloud job's edited project back (a standalone project sent whole by cloud_submit): saved beside this project as `<name>_cloud.beproj` (then `_cloud 2`…), only its project.json, its media read from this project's folder (only what the cloud made, such as motion graphics, is downloaded into it), so nothing here is changed or copied. Open it with project_open to review the edit",
  args: z.strictObject({ id: z.string().regex(/^job-[0-9a-f]+$/).describe("The job, from cloud_jobs") }),
  resolve: ({ id }, ctx) => {
    const folder = projectFolder(Object.values(ctx.project.assets).map((a) => a.path));
    if (!folder) throw new Error("cloud_download is for a standalone project sent whole: open that project first");
    return {
      label: "Download from Beacon Cloud",
      task: {
        label: `Download ${id} from Beacon Cloud`,
        run: async (env) => {
          const token = await needCredential(env);
          const doc = await call<{ assets?: Record<string, { path?: unknown }> }>(token, `/jobs/${id}/project`);
          // What the cloud made (motion graphics…) comes down into the _cloud folder; everything else is read from this project.
          const made = await call<{ path: string }[]>(token, `/jobs/${id}/made`);
          const here = new Set(made.map((m) => m.path));
          for (const a of Object.values(doc.assets ?? {})) if (typeof a.path === "string" && !a.path.startsWith("/") && !here.has(a.path)) a.path = join("..", basename(folder), a.path);
          const base = folder.replace(/\.beproj$/, "");
          let to = `${base}_cloud.beproj`;
          for (let n = 2; existsSync(to); n++) to = `${base}_cloud ${n}.beproj`;
          mkdirSync(to);
          for (const [n, m] of made.entries()) {
            env.progress(n / Math.max(1, made.length), `Downloading ${basename(m.path)}`);
            const signal = jobSignal();
            const r = await fetch(`${token.base}/jobs/${id}/made/${m.path.split("/").map(encodeURIComponent).join("/")}`, { headers: { Authorization: `Bearer ${token.token}` }, ...(signal ? { signal } : {}) });
            if (!r.ok) throw new Error(`Beacon Cloud: ${m.path} couldn't be downloaded (${r.status})`);
            mkdirSync(dirname(join(to, m.path)), { recursive: true });
            await Bun.write(join(to, m.path), r);
          }
          writeFileSync(join(to, "project.json"), `${JSON.stringify(doc, null, 2)}\n`);
          return () => ({ label: "Download from Beacon Cloud", note: `Saved ${to} beside ${basename(folder)}: open it with project_open to review the cloud's edit. ${basename(folder)} is unchanged.` });
        },
      },
    };
  },
});

async function account(ctx: QueryContext): Promise<CloudAccount> {
  const accountUrl = `${CLOUD_WEB}/?page=account`;
  const c = await credential(ctx).catch((e: Error) => e);
  if (c instanceof Error) return { signedIn: false, accountUrl, edits: [], error: c.message };
  if (!c) return { signedIn: false, accountUrl, edits: [] };
  const who = { signedIn: true, ...(c.signedIn ? {} : { token: true }), ...(c.email ? { email: c.email } : {}), accountUrl };
  try {
    const [account, jobs] = await Promise.all([
      call<{ plan?: string; left?: number | null; used?: number; allowance?: number | null; resets?: number; byAction?: Record<string, number>; unlimited?: boolean; quality?: string }>(c, "/account"),
      call<CloudJob[]>(c, "/jobs"),
    ]);
    const n = (v: unknown) => (typeof v === "number" ? v : undefined);
    const [left, used, allowance, resets] = [n(account.left), n(account.used), n(account.allowance), n(account.resets)];
    return {
      ...who,
      ...(account.plan ? { plan: account.plan } : {}),
      ...(left !== undefined ? { left } : {}),
      ...(used !== undefined ? { used } : {}),
      ...(allowance !== undefined ? { allowance } : {}),
      ...(resets !== undefined ? { resets } : {}),
      ...(account.byAction ? { byAction: account.byAction } : {}),
      ...(account.unlimited ? { unlimited: true } : {}),
      ...(CLOUD_QUALITIES.includes(account.quality as CloudQuality) ? { quality: account.quality as CloudQuality } : {}),
      edits: latestEdits(jobs),
    };
  } catch (e) {
    return { ...who, edits: [], error: (e as Error).message };
  }
}

/** The sign-in waiting in the browser, if any, and why the last one failed (shown by cloud.account). */
let signing: Promise<void> | undefined;
let signInError: string | undefined;

const signInQuery = defineQuery({
  id: "cloud.signIn",
  description: "Sign in to Beacon Cloud in the user's browser (Settings › AI › Beacon Cloud's Sign In): only the user does this, never an agent. Returns at once; cloud.account says when it lands",
  args: z.strictObject({}),
  app: true,
  changes: true,
  run: (_, ctx) => {
    signing ??= signIn(ctx)
      .then(
        () => void (signInError = undefined),
        (e: Error) => void (signInError = e.message),
      )
      .finally(() => (signing = undefined));
    signInError = undefined;
    return { signingIn: true };
  },
});

const signOutQuery = defineQuery({
  id: "cloud.signOut",
  description: "Sign out of Beacon Cloud on this Mac (Settings › AI): only when the user asks",
  args: z.strictObject({}),
  app: true,
  changes: true,
  run: async (_, ctx) => {
    await ctx.saveSecret?.(SESSION, null);
    return { signedIn: false };
  },
});

/** The latest version of each edit (a fix round's versions share their first's `root`), newest first. */
export function latestEdits(jobs: CloudJob[]): CloudAccount["edits"] {
  const latest = new Map<string, CloudJob>();
  for (const j of jobs) {
    const root = j.root ?? j.id;
    const had = latest.get(root);
    if (!had || j.created > had.created) latest.set(root, j);
  }
  return [...latest.entries()]
    .sort(([, a], [, b]) => b.created - a.created)
    .map(([root, j]) => ({ id: j.id, title: j.title, state: j.state, ...(j.step !== undefined ? { step: j.step } : {}), created: j.created, url: `${CLOUD_WEB}/?edit=${encodeURIComponent(root)}` }));
}

/** Editing in Beacon Cloud: a project's media sent up, edited on a GPU there, the result emailed. */
export const cloud = defineFeature({
  id: "cloud",
  version: 1,
  // The OpenRouter key it sends is motion graphics' (Gemini), declared there.
  secrets: [
    { id: TOKEN, title: "Beacon Cloud access token" },
    { id: SESSION, title: "Beacon Cloud sign-in" },
  ],
  preferences: [
    {
      id: "cloudKeys",
      title: "Send My Keys with Cloud Edits",
      description: "Send your API keys (OpenRouter for the rough cut, OpenAI for retakes, Epidemic Sound for music) with a Beacon Cloud job so it can use them, on your accounts: used for that job alone and never kept there",
      options: [
        { id: "on", title: "On", description: "OpenRouter for the rough cut, OpenAI for retakes, Epidemic Sound for music: billed to your accounts, used for that edit only" },
        { id: "off", title: "Off", description: "No key leaves this Mac: cloud edits do without music" },
      ],
      default: "on",
    },
  ],
  actions: [submit, download, cloudMake],
  aiWorkers: [cloudWorker],
  queries: [
    defineQuery({
      id: "cloud.account",
      description: "Who is signed in to Beacon Cloud on this Mac, their plan and credits left, and their edits (the latest version of each, with its page on app.beaconedit.com)",
      args: z.strictObject({}),
      app: true,
      run: async (_, ctx): Promise<CloudAccount> => ({ ...(await account(ctx)), ...(signing ? { signingIn: true } : {}), ...(signInError && !signing ? { error: signInError } : {}) }),
    }),
    signInQuery,
    signOutQuery,
    defineQuery({
      id: "cloud.setQuality",
      description: "Set how good a model the user's Beacon Cloud AI uses (Settings › AI › Beacon Cloud's Quality; also on the web): fast, balanced or best. Only when the user asks",
      args: z.strictObject({ quality: z.enum(CLOUD_QUALITIES) }),
      app: true,
      changes: true,
      run: async ({ quality }, ctx) => {
        const c = await credential(ctx);
        if (!c) throw new Error("sign in to Beacon Cloud first");
        await call(c, "/account", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quality }) });
        return { quality };
      },
    }),
    defineQuery({
      id: "cloud.jobs",
      description: "The user's Beacon Cloud jobs, newest first: state (uploading, queued, running, done, failed), the step running, each finished step's seconds, and when done the download link (`result.url`, valid 14 days)",
      args: z.strictObject({ id: z.string().optional().describe("One job") }),
      run: async ({ id }, ctx) => {
        const token = await needCredential(ctx);
        return id ? call<CloudJob>(token, `/jobs/${id}`) : call<CloudJob[]>(token, "/jobs");
      },
    }),
    defineQuery({
      id: "cloud.skills",
      description:
        "The user's skills in Beacon Cloud, once signed in: how they want a video cut, captioned and designed. Without `skill`, each one's id, name and description; with it, its SKILL.md (`text`) and files; with `file` too, that file's text. To edit the way one says, read it and the notes it points to first. A motion graphic picks one with motion.style `skill`. Read only: they are changed on app.beaconedit.com or through Beacon Cloud's own MCP",
      args: z.strictObject({ skill: z.string().min(1).optional().describe("Its id"), file: z.string().min(1).optional().describe("A text file in it, as `files` names it") }),
      app: true,
      run: async ({ skill, file }, ctx) => {
        if (file !== undefined && skill === undefined) throw new Error("say which skill the file is in (`skill`)");
        if (skill === undefined) return cloudSkills(ctx);
        return file === undefined ? openCloudSkill(ctx, skill) : { text: await cloudSkillFile(ctx, skill, file) };
      },
    }),
  ],
});
