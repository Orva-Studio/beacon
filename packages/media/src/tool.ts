import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Subprocess } from "bun";

/**
 * The processes a background job has started, found through async context:
 * cancelling the job (its project closed, the app quitting) kills them, so
 * no ffmpeg, whisper or beacon-worker outlives it.
 */
export interface JobProcesses {
  procs: Set<Subprocess>;
  cancelled: boolean;
  /** Aborted when the job is cancelled, for work that isn't a process (uploads to an API). */
  abort?: AbortController;
}
export const jobProcesses = new AsyncLocalStorage<JobProcesses>();

/** The running job's cancellation, if this runs within one: pass it to `fetch` and check it between steps. */
export const jobSignal = (): AbortSignal | undefined => jobProcesses.getStore()?.abort?.signal;

/**
 * `Bun.spawn`, but a process started within a job is the job's to stop; once the job is cancelled
 * nothing more starts, so a fallback that catches the kill (a software re-encode, say) cannot outlive it.
 */
export const spawn = ((...args: Parameters<typeof Bun.spawn>) => {
  const owned = jobProcesses.getStore();
  if (owned?.cancelled) throw new Error("cancelled");
  const proc = Bun.spawn(...args);
  if (owned) {
    owned.procs.add(proc);
    void proc.exited.finally(() => owned.procs.delete(proc));
  }
  return proc;
}) as typeof Bun.spawn;

export type ToolName = "ffmpeg" | "ffprobe" | "whisper-cli" | "beacon-speech" | "beacon-writer" | "beacon-html";

/**
 * Where Beacon's own ffmpeg, ffprobe and whisper-cli are: `BEACON_TOOLS_DIR` (the app sets it), beside a compiled
 * binary (`beacon-mcp` in the app), else the repo's `bun run build:tools`. Never the user's PATH: a Homebrew
 * upgrade, or a Mac with none, must not change what Beacon does.
 */
export function toolsDir(): string {
  if (process.env.BEACON_TOOLS_DIR) return process.env.BEACON_TOOLS_DIR;
  if (import.meta.dir.startsWith("/$bunfs")) return dirname(process.execPath);
  return join(import.meta.dir, "../../engine/third-party/out/bin");
}

/** The fonts Beacon ships: beside its tools in the app (scripts/bundle-tools.ts), else the repo's. */
export function fontsDir(): string {
  const beside = join(toolsDir(), "fonts");
  return existsSync(beside) ? beside : join(import.meta.dir, "../../engine/fonts");
}

/** `beacon` away from a Mac (a cloud agent's server) has no engine: what needs it says where it can be done. */
export const ON_MAC = process.platform === "darwin";
export const needsMac = (what: string) => new Error(`${what} needs Beacon's engine, which runs only in the Beacon app on a Mac: open the project there to do this`);

/**
 * The path of one of Beacon's own tools, for `runTool` and `spawn`. Away from a Mac, ffmpeg, ffprobe and
 * whisper-cli are the machine's own (PATH) unless `BEACON_TOOLS_DIR` says where: Beacon's builds of them are for the Mac.
 */
export function tool(name: ToolName): string {
  if (!ON_MAC) {
    if (name !== "ffmpeg" && name !== "ffprobe" && name !== "whisper-cli") throw needsMac(name === "beacon-speech" ? "Apple's transcriber" : name);
    // Never Beacon's own builds here (beside a checkout or binary): they are the Mac's.
    const dir = process.env.BEACON_TOOLS_DIR;
    const found = dir ? (existsSync(join(dir, name)) ? join(dir, name) : undefined) : Bun.which(name);
    if (found) return found;
    throw new Error(
      name === "whisper-cli"
        ? "whisper-cli isn't installed: build whisper.cpp's whisper-cli, or set BEACON_TOOLS_DIR to the folder with it"
        : `${name} isn't installed: install FFmpeg (apt-get install ffmpeg), or set BEACON_TOOLS_DIR to the folder with ffmpeg and ffprobe`,
    );
  }
  const path = join(toolsDir(), name);
  if (existsSync(path)) return path;
  throw new Error(`Beacon's ${name} isn't at ${path}; run \`bun run build\` (it builds Beacon's own tools)`);
}

/**
 * Runs a command-line tool (ffmpeg, ffprobe, whisper-cli) and returns its
 * stdout; a non-zero exit throws with the end of its stderr.
 */
export async function runTool(args: string[], opts: { onStderr?: (chunk: string) => void } = {}): Promise<string> {
  const proc = spawn(args, { stdout: "pipe", stderr: "pipe" });
  const stdout = new Response(proc.stdout).text();
  let err = "";
  for await (const chunk of proc.stderr.pipeThrough(new TextDecoderStream())) {
    err = (err + chunk).slice(-4000);
    opts.onStderr?.(chunk);
  }
  const [out, code] = await Promise.all([stdout, proc.exited]);
  if (code !== 0) throw new Error(`${args[0]} exited with ${code}: ${err.trim().split("\n").slice(-3).join(" | ")}`);
  return out;
}

/** The start of each ffmpeg command: quiet but for errors, with stdin closed. */
export const ffmpegArgs = (): string[] => [tool("ffmpeg"), "-nostdin", "-v", "error"];

/** An input file, opened as a local file only: never a URL or another protocol a crafted name could ask for. */
export const ffmpegInput = (path: string): string[] => ["-protocol_whitelist", "file", "-i", path];

/** An audio stream (`stream` among the audio streams; the first by default) decoded to mono PCM at `rate`; throws with ffmpeg's error. */
export async function decodeAudio(path: string, opts: { stream?: number; rate: number; format: "s16le" | "f32le" }): Promise<Uint8Array> {
  const map = opts.stream === undefined ? [] : ["-map", `0:a:${opts.stream}`];
  const proc = spawn([...ffmpegArgs(), ...ffmpegInput(path), ...map, "-ac", "1", "-ar", String(opts.rate), "-f", opts.format, "-"], { stdout: "pipe", stderr: "pipe" });
  const [bytes, err, code] = await Promise.all([new Response(proc.stdout).bytes(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`ffmpeg could not read the audio of ${basename(path)}: ${err.trim().split("\n").slice(-2).join(" | ")}`);
  return bytes;
}

/** Splits a byte stream into lines. */
export class LineReader {
  #buf = "";
  readonly #decoder = new TextDecoder();
  constructor(readonly onLine: (line: string) => void) {}
  push(chunk: Uint8Array) {
    this.#buf += this.#decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = this.#buf.indexOf("\n")) >= 0) {
      const line = this.#buf.slice(0, nl);
      this.#buf = this.#buf.slice(nl + 1);
      if (line.trim()) this.onLine(line);
    }
  }
}

/** Each line a stream of text sends (a tool's JSON-lines output), as it arrives. */
export async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const reader = new LineReader(onLine);
  for await (const chunk of stream) reader.push(chunk);
}

/** Size and modification time (of every file, for a folder like a `.brec`): cheap, and what relinking and derived-data caches key on. */
export function fileFingerprint(path: string): string {
  const s = statSync(path);
  if (s.isDirectory()) {
    const files = readdirSync(path)
      .sort()
      .map((f) => {
        const fs = statSync(join(path, f));
        return `${f}:${fs.size}-${Math.round(fs.mtimeMs)}`;
      });
    return Bun.hash(files.join("\n")).toString(16);
  }
  return `${s.size}-${Math.round(s.mtimeMs)}`;
}
