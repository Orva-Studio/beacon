import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawn, toolsDir } from "@beacon/media";
import { randomId, ticksToSeconds, type AiWorkerDef, type AiWorkerEnv, type Comment } from "@beacon/model";
import { z } from "zod";
import builtIn from "../../../data/ai-apps.json";
import type { AgentSessionInfo, AiTargets, Job } from "./api";
import { asAuthor } from "./author";
import type { CoreParts, OpenProject } from "./project";

/**
 * The AI apps Beacon can start a run of on the user's comments: `data/ai-apps.json` in Beacon's public repo, read from
 * GitHub at launch (and every few hours) as B-roll's models are, so a flag an app renames is fixed there, no release.
 * Claude and ChatGPT only (the user, 2026-12-21: not every harness); any other is given the comments to paste. Each run
 * gets Beacon's MCP server for that run only, through the app's flags, and only Beacon's tools. Placeholders in `args`
 * and `resume`: {prompt}, {session} (a new UUID), {mcpCommandJson}, {mcpArgsJson} and {mcpServersJson}
 * (`{"mcpServers":{"beacon":…}}`).
 */
export interface AiApp {
  id: string;
  name: string;
  /** The command's name, found in the usual places or through the login shell. */
  bin: string;
  args: string[];
  /** Arguments to the same command that open the run's session again, interactively (Open in Terminal). */
  resume?: string[];
}

/** A list from the web must not turn a run's safeguards off. */
const UNSAFE = /danger|bypass|yolo|skip-permissions|always-approve|full-auto|allow-all/i;
const AppSchema = z
  .object({
    // The apps Beacon runs: others in a list from the web (an older one) are skipped.
    id: z.enum(["claude", "codex"]),
    name: z.string().min(1),
    bin: z.string().regex(/^[\w.-]+$/),
    args: z.array(z.string()),
    resume: z.array(z.string()).optional(),
  })
  .refine((a) => ![...a.args, ...(a.resume ?? [])].some((s) => UNSAFE.test(s)));

export function readApps(raw: unknown): AiApp[] | undefined {
  const file = z.object({ apps: z.array(z.unknown()) }).safeParse(raw);
  if (!file.success) return undefined;
  const apps = file.data.apps.flatMap((a) => {
    const r = AppSchema.safeParse(a);
    return r.success ? [r.data] : [];
  });
  const unique = apps.filter((a, i) => apps.findIndex((x) => x.id === a.id) === i);
  return unique.length ? unique : undefined;
}

const BUILT_IN = readApps(builtIn)!;
const SOURCE = "https://raw.githubusercontent.com/Orva-Studio/beacon/main/data/ai-apps.json";
const REFRESH_MS = 6 * 3600 * 1000;
/** Where agent CLIs are usually installed: an app opened from Finder doesn't get the shell's PATH. */
const PLACES = [join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".npm-global/bin"), join(homedir(), ".bun/bin")];
/** Runs' folders older than this are removed when a new run starts. */
const KEEP_RUNS_MS = 7 * 24 * 3600 * 1000;

export const fill = (s: string, vars: Record<string, string>) => s.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);

/** How an AI app starts Beacon's MCP server: the app's compiled beacon-mcp, else the repo's source with this Bun. */
export function mcpCommand(): { command: string; args: string[] } {
  const compiled = join(toolsDir(), "beacon-mcp");
  if (existsSync(compiled)) return { command: compiled, args: [] };
  return { command: process.execPath, args: [join(import.meta.dir, "../../mcp/src/main.ts")] };
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** What a run is told: the project, the comments, and how to work. */
export function runPrompt(project: string, comments: Comment[]): string {
  return [
    "The user left these comments on their video in Beacon, a video editor, and sent them to you to do.",
    "",
    `Project: ${project} (open it with the beacon tool project_open; the Beacon app has it open, so your edits show there live).`,
    "",
    "Comments:",
    ...comments.map((c, i) => `${i + 1}. [${c.id}] at ${clock(ticksToSeconds(c.start))}${c.end !== undefined ? `–${clock(ticksToSeconds(c.end))}` : ""}: ${c.text}${c.files ? ` (attached: ${c.files.map((f) => f.name).join(", ")})` : ""}`),
    ...(comments.some((c) => c.files) ? ["", "Read what is attached to a comment with comment_files before you do it: it is the user's material (a script, a reference picture) for what the comment asks."] : []),
    "",
    "For each comment, do what it asks with the beacon MCP tools, then mark it done with comment_done, with a short note of what you changed. Follow the user's memory that project_open gives, and read beacon://docs resources when you need them. Don't run shell commands or edit files. If you can't do one, leave the comment where it is. Finish with one line per comment saying what you did, or why you couldn't.",
  ].join("\n");
}

interface Run {
  job: string;
  app: AiApp;
  cli: string;
  dir: string;
  session: string;
  project: string;
  comments: string[];
  progress?: (f: number, stage?: string) => void;
}

export interface AiRunsOptions {
  /** Where runs' folders go. */
  dir: string;
  /** The apps' commands by id, instead of finding them (tests). */
  clis?: Record<string, string>;
  /** Opens a `.command` file in Terminal (tests record it). */
  openInTerminal?: (file: string) => void;
}

/** Runs of AI apps on the user's comments. */
export class AiRuns {
  readonly #runs = new Map<string, Run>();
  readonly #found = new Map<string, string | null>();
  #apps: AiApp[] = BUILT_IN;
  #fetched = 0;
  #path: string | undefined;

  constructor(
    readonly parts: CoreParts,
    readonly opts: AiRunsOptions,
    /** What features' own AI workers (`Feature.aiWorkers`) are given. */
    readonly workers: { secret: (id: string) => Promise<string | undefined>; env: (p: OpenProject) => Omit<AiWorkerEnv, "progress"> },
  ) {
    if (process.env.BEACON_AI_APPS !== "off") {
      try {
        this.#apps = readApps(JSON.parse(readFileSync(this.#cacheFile(), "utf8"))) ?? BUILT_IN;
      } catch {}
    }
  }

  #cacheFile = () => join(this.parts.cacheDir, "ai-apps.json");

  #refresh() {
    const source = process.env.BEACON_AI_APPS;
    if (source === "off" || Date.now() - this.#fetched < REFRESH_MS) return;
    this.#fetched = Date.now();
    void (async () => {
      try {
        const r = await fetch(source ?? SOURCE, { signal: AbortSignal.timeout(10_000) });
        const apps = r.ok ? readApps(await r.json()) : undefined;
        if (!apps) return;
        this.#apps = apps;
        const file = this.#cacheFile();
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(`${file}.tmp`, JSON.stringify({ apps }));
        renameSync(`${file}.tmp`, file);
      } catch {}
    })();
  }

  /** The user's PATH from their login shell, once: the CLIs a run starts need what they'd have in a terminal. */
  #shellPath(): string {
    if (this.#path === undefined) {
      const shell = process.env.SHELL || "/bin/zsh";
      const r = Bun.spawnSync([shell, "-lc", "printf %s \"$PATH\""], { stdout: "pipe", stderr: "ignore", timeout: 5000 });
      this.#path = (r.exitCode === 0 && r.stdout.toString().trim()) || process.env.PATH || "/usr/bin:/bin";
    }
    return this.#path;
  }

  #cli(app: AiApp): string | null {
    if (this.opts.clis) return this.opts.clis[app.id] ?? null;
    if (this.#found.has(app.bin)) return this.#found.get(app.bin)!;
    let path: string | undefined = PLACES.map((d) => join(d, app.bin)).find(existsSync);
    if (!path) {
      const shell = process.env.SHELL || "/bin/zsh";
      const r = Bun.spawnSync([shell, "-lc", `command -v ${app.bin}`], { stdout: "pipe", stderr: "ignore", timeout: 5000 });
      const out = r.exitCode === 0 ? r.stdout.toString().trim() : "";
      path = out.startsWith("/") && existsSync(out) ? out : undefined;
    }
    this.#found.set(app.bin, path ?? null);
    return path ?? null;
  }

  /** A call of an agent's that the app sees: true when it is one of Beacon's own runs, whose progress it is. */
  seen(p: OpenProject, text: string, session: AgentSessionInfo | undefined): boolean {
    if (!session) return false;
    if (session.run) {
      const run = this.#runs.get(session.run);
      if (run?.progress && run.project === p.path) {
        const left = run.comments.filter((id) => p.store.doc.comments.some((c) => c.id === id)).length;
        run.progress((run.comments.length - left) / Math.max(1, run.comments.length), text);
      }
      return true;
    }
    return existsSync(this.opts.dir) && session.cwd.startsWith(`${realpathSync(this.opts.dir)}/`);
  }

  async targets(): Promise<AiTargets> {
    this.#refresh();
    const workers = await Promise.all([...this.parts.registry.aiWorkers.values()].map(async (w) => ((await w.ready(this.workers)) ? [{ id: w.id, name: w.name, resumable: false }] : [])));
    return { apps: [...workers.flat(), ...this.#apps.flatMap((a) => (this.#cli(a) ? [{ id: a.id, name: a.name, resumable: !!a.resume && a.args.some((x) => x.includes("{session}")), command: `${a.bin} ${a.args[0]} "[your comments]"` }] : []))] };
  }

  /** Starts an app on the comments given, as a task in the project's Tasks list; the comments it removes are its progress. */
  run(p: OpenProject, appId: string, commentIds: string[]): Job {
    const worker = this.parts.registry.aiWorkers.get(appId);
    if (worker) return this.#work(p, worker, commentIds);
    const app = this.#apps.find((a) => a.id === appId);
    if (!app) throw new Error(`Beacon can't start ${appId}`);
    const cli = this.#cli(app);
    if (!cli) throw new Error(`${app.name} isn't installed`);
    const comments = p.store.doc.comments.filter((c) => commentIds.includes(c.id));
    if (!comments.length) throw new Error("no comments to send");
    this.#clean();
    const id = randomId("run", 8);
    const folder = join(this.opts.dir, id);
    mkdirSync(folder, { recursive: true });
    // As the run's MCP server will report its folder: resolved (/var is /private/var).
    const dir = realpathSync(folder);
    const base = mcpCommand();
    // Its server says which run it serves.
    const mcp = { command: base.command, args: [...base.args, "mcp", "--ai-run", id] };
    const session = crypto.randomUUID();
    const vars = {
      prompt: runPrompt(p.path, comments),
      session,
      mcpCommandJson: JSON.stringify(mcp.command),
      mcpArgsJson: JSON.stringify(mcp.args),
      mcpServersJson: JSON.stringify({ mcpServers: { beacon: { command: mcp.command, args: mcp.args } } }),
    };
    const run: Run = { job: "", app, cli, dir, session: app.args.some((a) => a.includes("{session}")) ? session : "", project: p.path, comments: comments.map((c) => c.id) };
    this.#runs.set(id, run);
    const n = comments.length;
    const job = this.parts.startJob(p, "task", `${app.name}: ${n} comment${n === 1 ? "" : "s"}`, async (progress) => {
      run.progress = progress;
      progress(0, "Starting");
      let out: string, err: string, code: number;
      try {
        const proc = spawn([cli, ...app.args.map((a) => fill(a, vars))], {
          cwd: dir,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, PATH: this.#shellPath() },
        });
        [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      } finally {
        run.progress = undefined;
      }
      const left = run.comments.filter((c) => p.store.doc.comments.some((x) => x.id === c));
      progress(1, left.length ? `${run.comments.length - left.length} done, ${left.length} left` : `${run.comments.length} of ${run.comments.length} done`);
      const log = join(dir, `${id}.log`);
      writeFileSync(log, `${app.name}, exit ${code}\n\n--- output\n${out}\n--- errors\n${err}`);
      if (code !== 0) {
        // Claude Code warns on stderr every run (a sign-in ending soon) and puts its real error on stdout.
        const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter((l) => l && !/^warning\b/i.test(l)).slice(-2);
        const why = [...lines(err), ...lines(out)].join(" | ").slice(0, 300) || "it gave no reason";
        throw new Error(`${app.name} stopped (exit ${code}): ${why}. Everything it printed: ${log.replace(homedir(), "~")}`);
      }
      return { message: out.trim().slice(-2000), done: run.comments.length - left.length, left };
    });
    run.job = job.id;
    return job;
  }

  /** A feature's own AI on the comments, as a task like an app's run; its changes are its own (`author`, its id). */
  #work(p: OpenProject, worker: AiWorkerDef, commentIds: string[]): Job {
    const comments = p.store.doc.comments.filter((c) => commentIds.includes(c.id));
    if (!comments.length) throw new Error("no comments to send");
    const n = comments.length;
    return this.parts.startJob(p, "task", `${worker.name}: ${n} comment${n === 1 ? "" : "s"}`, (progress) =>
      asAuthor(worker.id, async () => {
        const { left: why } = await worker.run(comments, { ...this.workers.env(p), progress });
        const left = comments.filter((c) => p.store.doc.comments.some((x) => x.id === c.id)).map((c) => c.id);
        progress(1, left.length ? `${n - left.length} done, ${left.length} left${why.length ? `: ${why.join("; ")}` : ""}` : `${n} of ${n} done`);
        return { message: why.join("\n"), done: n - left.length, left };
      }),
    );
  }

  /** Opens the run's session again in Terminal, to carry on talking to it. */
  resume(jobId: string): void {
    const run = [...this.#runs.values()].find((r) => r.job === jobId);
    if (!run?.app.resume || !run.session) throw new Error("that run can't be opened again");
    const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
    const file = join(run.dir, "open.command");
    const command = [run.cli, ...run.app.resume.map((a) => fill(a, { session: run.session }))].map(quote).join(" ");
    writeFileSync(file, `#!/bin/sh\ncd ${quote(run.dir)} && exec ${command}\n`, { mode: 0o755 });
    (this.opts.openInTerminal ?? ((f) => void Bun.spawn(["/usr/bin/open", "-a", "Terminal", f])))(file);
  }

  #clean() {
    if (!existsSync(this.opts.dir)) return;
    for (const name of readdirSync(this.opts.dir)) {
      const path = join(this.opts.dir, name);
      try {
        if (Date.now() - statSync(path).mtimeMs > KEEP_RUNS_MS && name.startsWith("run-") && ![...this.#runs.values()].some((r) => r.dir === realpathSync(path))) rmSync(path, { recursive: true, force: true });
      } catch {}
    }
  }
}
