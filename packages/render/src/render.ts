import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { ffmpegArgs, workerPath, ffmpegInput, ON_MAC, readLines, runTool, spawn, tool, toolsDir } from "@beacon/media";
import { DEFAULT_CACHE_DIR, DerivedData } from "./derived";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import {
  evaluate,
  evaluateAudio,
  projectDuration,
  ticksPerFrame,
  ticksToSeconds,
  TICKS_PER_SECOND,
  type AudioSegment,
  type Easing,
  type FeatureRegistry,
  type Project,
  type EvaluateEnv,
  type Scene,
  type SourceDef,
  type Ticks,
  fpsRational,
  rationalToNumber,
  fittedSize,
  autoBitrate,
  EXPORT_FORMATS,
  isAudioFormat,
  type ExportFormat,
  type VideoEncoding,
} from "@beacon/model";

export type { VideoEncoding };

export type RenderOutput = ({ kind: "video"; path: string } & VideoEncoding) | { kind: "png"; dir: string };

export interface RenderOptions {
  output: RenderOutput;
  /** Timeline range; defaults to the whole project. */
  from?: Ticks;
  to?: Ticks;
  /** Render only these frame numbers (PNG output). */
  frames?: number[];
  /** The whole range played this many times faster (1.2 for a Short), the sound's pitch kept; 1 by default. */
  speed?: number;
  /** Where frame indexes and other derived data are cached. */
  cacheDir?: string;
  onProgress?: (frame: number, total: number) => void;
  /** Derived asset data; defaults to the registered analyzers and the shared cache. */
  data?: <T>(assetId: string, key: string) => T | undefined;
}

/** The worker/renderer job header: canvas, every registered pass, where to cache frame indexes and (for the export worker) what it writes. */
export function renderJob(project: Project, registry: FeatureRegistry, cacheDir?: string, output?: unknown) {
  const passes = Object.fromEntries([...registry.passes.values()].map((p) => [p.id, { wgsl: p.wgsl, steps: p.steps }]));
  return { width: project.settings.width, height: project.settings.height, fps: project.settings.fps, output, sources: {}, passes, cacheDir };
}

/** What a renderer is made for: a new canvas size or frame rate needs a new one. */
export const canvasKey = ({ settings: { width, height, fps } }: Project) => `${width}x${height}@${fps.num}/${fps.den}`;

/**
 * The scene at `t` for a renderer that keeps the sources it was sent: it carries those `sent` doesn't have yet or
 * that changed, and `sent` then has them. Without `sent`, every source the scene draws.
 */
export function sceneAt(project: Project, registry: FeatureRegistry, t: Ticks, data: EvaluateEnv["data"], sent?: Map<string, string>): Scene {
  const sources = new Map<string, SourceDef>();
  const scene = evaluate(project, registry, t, { data, sources });
  const fresh = [...sources].map(([id, def]) => [id, def, JSON.stringify(def)] as const).filter(([id, , json]) => sent?.get(id) !== json);
  if (fresh.length) {
    scene.sources = Object.fromEntries(fresh.map(([id, def]) => [id, def]));
    for (const [id, , json] of fresh) sent?.set(id, json);
  }
  return scene;
}

/** Refuses an encoding the format can't hold: ProRes is only in .mov; the audio alone needs audio. */
export function checkEncoding(format: ExportFormat, o: Pick<VideoEncoding, "codec" | "audio">) {
  if (o.codec === "prores" && format !== "mov") throw new Error(`ProRes exports to .mov, not .${format}`);
  if (isAudioFormat(format) && o.audio === false) throw new Error(`.${format} is the audio alone; it can't be exported without audio`);
}

type Codec = NonNullable<VideoEncoding["codec"]>;
const MAC_ENCODERS: Record<Codec, string[]> = {
  h264: ["-c:v", "h264_videotoolbox", "-pix_fmt", "yuv420p", "-tag:v", "avc1"],
  hevc: ["-c:v", "hevc_videotoolbox", "-pix_fmt", "yuv420p", "-tag:v", "hvc1"],
  prores: ["-c:v", "prores_videotoolbox", "-pix_fmt", "nv12", "-profile:v", "hq"],
};
// Away from a Mac (a server's own FFmpeg, never distributed): x264, x265 and FFmpeg's ProRes.
const CPU_ENCODERS: Record<Codec, string[]> = {
  h264: ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-tag:v", "avc1"],
  hevc: ["-c:v", "libx265", "-preset", "fast", "-pix_fmt", "yuv420p", "-tag:v", "hvc1"],
  prores: ["-c:v", "prores_ks", "-pix_fmt", "yuv422p10le", "-profile:v", "3"],
};
const NVENC: Partial<Record<Codec, string[]>> = {
  h264: ["-c:v", "h264_nvenc", "-preset", "p4", "-pix_fmt", "yuv420p", "-tag:v", "avc1"],
  hevc: ["-c:v", "hevc_nvenc", "-preset", "p4", "-pix_fmt", "yuv420p", "-tag:v", "hvc1"],
};

let nvenc: boolean | undefined;
/** An NVIDIA GPU on a Linux server, and an ffmpeg built with NVENC (`BEACON_ENCODE_CPU=1`: x264/x265 anyway). */
function hasNvenc(): boolean {
  nvenc ??=
    !process.env.BEACON_ENCODE_CPU &&
    existsSync("/dev/nvidiactl") &&
    Bun.spawnSync([tool("ffmpeg"), "-hide_banner", "-encoders"]).stdout.toString().includes("h264_nvenc");
  return nvenc;
}

function encoderFor(codec: Codec): string[] {
  if (ON_MAC) return MAC_ENCODERS[codec];
  return (hasNvenc() && NVENC[codec]) || CPU_ENCODERS[codec];
}

/** RGBA → BT.709 limited range, tagged with the transfer of `space`, as players expect for HD. */
const trc = (space: VideoEncoding["colorSpace"]) => (space === "srgb" ? "iec61966-2-1" : "bt709");
const colorTags = (space: VideoEncoding["colorSpace"]) => ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", trc(space), "-color_range", "tv"];
// setparams: VideoToolbox writes the primaries and transfer from each frame, which the scale leaves unset.
const toYuv = (space: VideoEncoding["colorSpace"]) => `scale=out_color_matrix=bt709:out_range=tv,setparams=color_primaries=bt709:color_trc=${trc(space)}:colorspace=bt709:range=tv`;

/** The data rate in kbit/s: the one asked for, or automatic for the size and rate the video comes out at. */
function bitrateOf(project: Project, o: Extract<RenderOutput, { kind: "video" }>): number {
  if (o.bitrate) return o.bitrate;
  const { width, height } = fittedSize(project.settings, o.size);
  return autoBitrate(width, height, o.fps ?? rationalToNumber(project.settings.fps));
}
/** A keyframe every 30 frames. */
const KEYFRAME = 30;

/** The format of an export, from its extension. */
export function videoFormat(path: string): ExportFormat {
  const ext = extname(path).slice(1).toLowerCase();
  const f = EXPORT_FORMATS.find((x) => x === ext);
  if (!f) throw new Error(`can't export ${ext ? `.${ext}` : "without an extension"}: use ${EXPORT_FORMATS.map((x) => `.${x}`).join(", ")}`);
  return f;
}

/** The ffmpeg output options the worker encodes the frames with. */
function encoderArgs(project: Project, o: Extract<RenderOutput, { kind: "video" }>): string[] {
  const format = videoFormat(o.path);
  const fit = o.size ? `scale=${o.size.width}:${o.size.height}:force_original_aspect_ratio=decrease:force_divisible_by=2,` : "";
  const rate = o.fps ? ["-r", String(o.fps)] : [];
  const keyframe = ["-g", String(o.keyframe ?? KEYFRAME)];
  if (format === "gif") return ["-filter_complex", `${o.fps ? `fps=${o.fps},` : ""}${fit}split[a][b];[a]palettegen[p];[b][p]paletteuse`, "-loop", "0"];
  if (format === "webm") {
    const quality = o.bitrate ? ["-b:v", `${o.bitrate}k`] : ["-b:v", "0", "-crf", "32"];
    return ["-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p", ...quality, ...keyframe, "-row-mt", "1", "-deadline", "good", "-cpu-used", "4", "-vf", `${fit}${toYuv(o.colorSpace)}`, ...colorTags(o.colorSpace), ...rate];
  }
  checkEncoding(format, o);
  const codec = o.codec ?? "h264";
  const quality = codec === "prores" ? [] : ["-b:v", `${bitrateOf(project, o)}k`, ...keyframe];
  const profile = codec === "h264" && o.profile ? ["-profile:v", o.profile] : [];
  return [...encoderFor(codec), ...quality, ...profile, "-vf", `${fit}${toYuv(o.colorSpace)}`, ...colorTags(o.colorSpace), ...rate];
}

/**
 * H.264, HEVC and ProRes in MP4 or MOV are encoded by VideoToolbox straight from the GPU's frames, a few in
 * flight (`BEACON_ENCODE_FFMPEG=1`: piped to ffmpeg instead). GIF and WebM always go through ffmpeg.
 */
function nativeEncode(project: Project, o: Extract<RenderOutput, { kind: "video" }>, path: string) {
  const format = videoFormat(o.path);
  if (!ON_MAC || (format !== "mp4" && format !== "mov") || process.env.BEACON_ENCODE_FFMPEG) return undefined;
  checkEncoding(format, o);
  const codec = o.codec ?? "h264";
  return {
    kind: "encode",
    path,
    codec,
    ...fittedSize(project.settings, o.size),
    fps: o.fps ? fpsRational(o.fps) : project.settings.fps,
    bitrate: bitrateOf(project, o) * 1000,
    keyframe: o.keyframe ?? KEYFRAME,
    ...(codec === "h264" && o.profile ? { profile: o.profile } : {}),
    srgb: o.colorSpace === "srgb",
  };
}

/**
 * Renders a project through the `beacon-worker` sidecar: evaluates each frame,
 * streams scenes to it, and (for video) mixes and muxes the audio clips.
 */
export async function renderProject(project: Project, registry: FeatureRegistry, opts: RenderOptions): Promise<{ frames: number }> {
  const frameTicks = ticksPerFrame(project.settings.fps);
  const from = opts.from ?? 0;
  const to = opts.to ?? projectDuration(project);
  const speed = opts.speed ?? 1;
  if (!(speed > 0)) throw new Error(`can't export at ${speed}× speed`);
  if (opts.output.kind === "video" && isAudioFormat(videoFormat(opts.output.path))) {
    await exportAudio(project, registry, opts.output, ticksToSeconds(from), ticksToSeconds(to - from), speed);
    opts.onProgress?.(1, 1);
    return { frames: 0 };
  }
  const frames = opts.frames ?? Array.from({ length: Math.ceil((to - from) / (frameTicks * speed)) }, (_, i) => Math.round(from / frameTicks) + i);
  const tmp = opts.output.kind === "video" ? mkdtempSync(join(tmpdir(), "beacon-")) : undefined;
  try {
    const format = opts.output.kind === "video" ? videoFormat(opts.output.path) : undefined;
    const videoOnly = tmp ? join(tmp, `video.${format === "mp4" ? "mov" : format}`) : undefined;
    const native = opts.output.kind === "video" ? nativeEncode(project, opts.output, videoOnly!) : undefined;
    const output = native ?? (opts.output.kind === "video" ? { kind: "video", path: videoOnly, args: encoderArgs(project, opts.output) } : { kind: "png", dir: opts.output.dir });
    // Natively encoded at another rate, frames are evaluated at that rate rather than dropped or repeated, each at the
    // tick nearest its time (a rate like 12.5 fps doesn't divide the tick clock).
    const step = native ? (TICKS_PER_SECOND * native.fps.den) / native.fps.num : frameTicks;
    // Sped up, the timeline is sampled `speed` frames' worth apart at the same frame rate.
    const span = step * speed;
    const times =
      opts.frames === undefined && (native || speed !== 1) ? Array.from({ length: Math.ceil((to - from) / span) }, (_, i) => from + Math.round(i * span)) : frames.map((f) => f * frameTicks);

    const job = renderJob(project, registry, opts.cacheDir, output);
    // The audio is mixed while the video renders; the two are muxed after.
    const audio = opts.output.kind === "video" && format !== "gif" ? mixAudio(project, registry, opts.output, tmp!, ticksToSeconds(times[0]!), times.length * ticksToSeconds(span), speed) : undefined;
    audio?.catch(() => {});

    const proc = spawn([workerPath()], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { ...process.env, BEACON_TOOLS_DIR: toolsDir() } });
    let error: string | undefined;
    let done = 0;
    const reader = readLines(proc.stdout, (line) => {
      const msg = JSON.parse(line) as { frame?: number; done?: number; error?: string };
      if (msg.error) error = msg.error;
      if (msg.frame !== undefined) opts.onProgress?.(msg.frame, times.length);
      if (msg.done !== undefined) done = msg.done;
    });

    const data = opts.data ?? new DerivedData(registry, opts.cacheDir ?? DEFAULT_CACHE_DIR, () => project).get;
    const sent = new Map<string, string>();
    let failure: unknown;
    try {
      proc.stdin.write(`${JSON.stringify(job)}\n`);
      for (const [i, time] of times.entries()) {
        if (error) break;
        const scene = sceneAt(project, registry, time, data, sent);
        if (opts.output.kind === "png") scene.name = `f${String(frames[i]).padStart(6, "0")}`;
        proc.stdin.write(`${JSON.stringify(scene)}\n`);
        await proc.stdin.flush();
      }
      await proc.stdin.end();
    } catch (e) {
      failure = e;
      proc.kill();
    }
    const code = await proc.exited;
    await reader;
    // A worker that dies first breaks the pipe; its own message says why.
    if (error || failure || code !== 0) {
      await audio?.catch(() => {});
      throw new Error(`render failed: ${error ?? (failure instanceof Error ? failure.message : failure) ?? `beacon-worker exited with ${code}`}`);
    }

    if (opts.output.kind === "video") {
      if (format === "gif") copyFileSync(videoOnly!, opts.output.path);
      else await mux(videoOnly!, await audio, opts.output);
    }
    return { frames: done };
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

/** `ease` in FFmpeg's expression language. */
function easeExpr(easing: Easing, x: string): string {
  switch (easing) {
    case "linear":
      return x;
    case "easeIn":
      return `pow(${x},3)`;
    case "easeOut":
      return `1-pow(1-${x},3)`;
    case "backOut":
      return `1+2.70158*pow(${x}-1,3)+1.70158*pow(${x}-1,2)`;
    case "easeInOut":
      return `if(lt(${x},0.5),4*pow(${x},3),1-pow(2-2*${x},3)/2)`;
  }
}

/** A segment's gain as an ffmpeg expression of `t`, seconds into its input; `animatedValue`'s rules, with `offset` the media time at `t` = 0. */
function gainExpr({ base, ramps }: AudioSegment["gain"], offset: number): string {
  const m = `(t+${offset.toFixed(6)})`;
  let expr = String(ramps.at(-1)?.to ?? base);
  for (let i = ramps.length - 1; i >= 0; i--) {
    const r = ramps[i]!;
    const from = i === 0 ? base : ramps[i - 1]!.to;
    if (r.end > r.start) expr = `if(lt(${m},${r.end}),${from}+(${r.to - from})*${easeExpr(r.easing, `(${m}-${r.start})/${r.end - r.start}`)},${expr})`;
    expr = `if(lt(${m},${r.start}),${from},${expr})`;
  }
  return expr;
}

/** `atempo` takes 0.5–100, so other speeds are a chain. */
function atempo(speed: number): string {
  const factors: number[] = [];
  let x = speed;
  while (x > 100) (factors.push(100), (x /= 100));
  while (x < 0.5) (factors.push(0.5), (x /= 0.5));
  if (Math.abs(x - 1) > 1e-9) factors.push(x);
  return factors.map((f) => `,atempo=${f}`).join("");
}

/**
 * ffmpeg inputs and a filter graph mixing every audible segment of
 * [start, start + length) into `[aout]`, starting at `firstInput`; the
 * export muxes it under the video, playback streams it to the device.
 */
/**
 * The mix kept under -1 dBFS: levelled clips (Auto-normalize) and several at once went over full scale and clipped. Its
 * look-ahead is taken back out (`latency`), so the sound stays on the picture; below the limit it passes unchanged.
 */
const LIMITER = `alimiter=limit=${(10 ** (-1 / 20)).toFixed(4)}:attack=5:release=50:level=false:latency=1`;

function audioMix(project: Project, registry: FeatureRegistry, start: number, length: number, firstInput = 0, source?: AudioSource): { inputs: string[]; filter?: string } {
  const inputs: string[] = [];
  const filters: string[] = [];
  let n = 0;
  for (const s of evaluateAudio(project, registry)) {
    const from = Math.max(s.start, start);
    const until = Math.min(s.start + s.duration, start + length);
    if (until <= from) continue;
    const media = s.mediaStart + (from - s.start) * s.speed;
    const src = source?.(s) ?? { path: s.path, stream: s.stream };
    const input = firstInput + inputs.filter((x) => x === "-i").length;
    inputs.push("-ss", media.toFixed(6), "-t", ((until - from) * s.speed).toFixed(6), ...ffmpegInput(src.path));
    let at = `[${input}:a:${src.stream}]`;
    // Each effect is a stage of its own: its lead played in first, its delay padded on, both trimmed away after.
    for (const [k, e] of (s.effects ?? []).entries()) {
      const id = `s${n}e${k}`;
      let head = at;
      if (e.lead) {
        const length = (e.lead.end - e.lead.start).toFixed(6);
        const lead = firstInput + inputs.filter((x) => x === "-i").length;
        inputs.push("-ss", e.lead.start.toFixed(6), "-t", length, ...ffmpegInput(src.path));
        // Exactly its length (decoded, it can fall a few samples short), so trimming it takes none of the clip.
        filters.push(`[${lead}:a:${src.stream}]apad=whole_dur=${length},atrim=end=${length},asetpts=PTS-STARTPTS[${id}lead]`);
        head = `[${id}lead]${at}concat=n=2:v=0:a=1,`;
      }
      const cut = (e.lead ? e.lead.end - e.lead.start : 0) + (e.delay ?? 0);
      const pad = e.delay ? `apad=pad_dur=${e.delay.toFixed(6)},` : "";
      const trim = cut ? `,atrim=start=${cut.toFixed(6)},asetpts=PTS-STARTPTS` : "";
      // `{id}` names the effect's filters apart from every other segment's, so commands reach the right one.
      filters.push(`${head}${pad}${e.filter.replaceAll("{id}", id)}${trim}[${id}]`);
      at = `[${id}]`;
    }
    const volume = s.gain.ramps.length ? `volume='${gainExpr(s.gain, media)}':eval=frame` : `volume=${s.gain.base.toFixed(5)}`;
    n++;
    filters.push(`${at}${volume}${atempo(s.speed)},adelay=delays=${((from - start) * 1000).toFixed(4)}:all=1[a${n}]`);
  }
  if (!n) return { inputs };
  return { inputs, filter: `${filters.join(";")};${Array.from({ length: n }, (_, i) => `[a${i + 1}]`).join("")}amix=inputs=${n}:normalize=0:duration=longest,${LIMITER},apad[aout]` };
}

/** Where to read a segment's audio instead of its original file (a proxy with the same timing). */
export type AudioSource = (segment: AudioSegment) => { path: string; stream: number } | undefined;

/** ffmpeg argv streaming the mix from `start` for `length` seconds (output options appended by the caller); empty when silent. */
export function audioPlaybackArgs(project: Project, registry: FeatureRegistry, start: number, length: number, source?: AudioSource, rate = 1): string[] {
  const { inputs, filter } = audioMix(project, registry, start, length, 0, source);
  if (!filter) return [];
  // atempo keeps the pitch; ffmpeg 7 takes 0.5-100 in one stage.
  const sped = rate === 1 ? filter : `${filter};[aout]atempo=${rate}[sped]`;
  return [...ffmpegArgs(), ...inputs, "-filter_complex", sped, "-map", rate === 1 ? "[aout]" : "[sped]", "-t", (length / rate).toFixed(6)];
}

/** A mix's graph played `speed` times faster, its pitch kept: the graph and the label to map. */
function spedUp(filter: string, speed: number) {
  return speed === 1 ? { filter, map: "[aout]" } : { filter: `${filter};[aout]${atempo(speed).slice(1)}[sped]`, map: "[sped]" };
}

/** Timeline seconds the first of a playback's mixes covers: few inputs to open, so the sound starts at once. */
export const PLAYBACK_HEAD_SECONDS = 10;

/**
 * `audioPlaybackArgs` as mixes played one after another: the next `PLAYBACK_HEAD_SECONDS` alone, then the rest.
 * One mix opens every segment to the end before its first sample (126 on a rough-cut talk: ~0.4 s from its start).
 */
export function audioPlaybackChain(project: Project, registry: FeatureRegistry, start: number, length: number, source?: AudioSource, rate = 1): string[][] {
  const head = PLAYBACK_HEAD_SECONDS;
  if (length <= head * 1.5) return [audioPlaybackArgs(project, registry, start, length, source, rate)];
  // Each mix is exactly as long as it says (-t), so the second takes over at the first's last sample; a silent part is silence, not nothing.
  const part = (from: number, len: number) => audioPlaybackArgs(project, registry, from, len, source, rate) as string[];
  // A filter source: Beacon's FFmpeg has no lavfi input.
  const silence = (len: number) => [...ffmpegArgs(), "-filter_complex", "anullsrc=r=48000:cl=stereo[aout]", "-map", "[aout]", "-t", (len / rate).toFixed(6)];
  const parts = [part(start, head), part(start + head, length - head)];
  if (!parts[0]!.length && !parts[1]!.length) return [];
  // After the sound ends the clock runs on by itself.
  if (!parts[1]!.length) return [parts[0]!];
  return [parts[0]!.length ? parts[0]! : silence(head), parts[1]!];
}

/** Mixes every audible segment in the rendered range into a file in `dir` (`length` timeline seconds, played at `speed`); undefined when silent or without audio. */
async function mixAudio(project: Project, registry: FeatureRegistry, o: Extract<RenderOutput, { kind: "video" }>, dir: string, start: number, length: number, speed: number) {
  const mix = o.audio === false ? { inputs: [] } : audioMix(project, registry, start, length);
  if (!mix.filter) return undefined;
  const { inputs } = mix;
  const { filter, map } = spedUp(mix.filter, speed);
  const webm = videoFormat(o.path) === "webm";
  // Opus runs at 48 kHz only.
  const codec = webm ? ["-c:a", "libopus", "-ar", "48000"] : ["-c:a", "aac", "-ar", String(project.settings.sampleRate)];
  const path = join(dir, webm ? "audio.webm" : "audio.mov");
  const args = [...ffmpegArgs(), "-y", ...inputs, "-filter_complex", filter, "-map", map, ...codec, "-b:a", `${o.audioBitrate ?? 256}k`, "-t", (length / speed).toFixed(6), path];
  await runTool(args).catch((e: Error) => {
    throw new Error(`audio mix failed: ${e.message}`);
  });
  return path;
}

const AUDIO_CODECS: Record<string, (o: Extract<RenderOutput, { kind: "video" }>) => string[]> = {
  wav: () => ["-c:a", "pcm_s16le"],
  m4a: (o) => ["-c:a", "aac", "-b:a", `${o.audioBitrate ?? 256}k`],
  // MP3 tops out at 320 kbit/s.
  mp3: (o) => ["-c:a", "libmp3lame", "-b:a", `${Math.min(320, o.audioBitrate ?? 256)}k`],
};

/** The mix of [start, start + length) alone, played at `speed`, written straight to the output (.wav, .m4a, .mp3). */
async function exportAudio(project: Project, registry: FeatureRegistry, o: Extract<RenderOutput, { kind: "video" }>, start: number, length: number, speed: number) {
  const format = videoFormat(o.path);
  // MP3 stops at 48 kHz; a project at 96 kHz is resampled for it.
  const rate = format === "mp3" ? Math.min(48000, project.settings.sampleRate) : project.settings.sampleRate;
  const mix = audioMix(project, registry, start, length);
  // Nothing audible in the range: that much silence, as a range with some sound keeps its quiet parts.
  const { filter, map } = spedUp(mix.filter ?? `anullsrc=r=${rate}:cl=stereo[aout]`, speed);
  const args = [...ffmpegArgs(), "-y", ...mix.inputs, "-filter_complex", filter, "-map", map, ...AUDIO_CODECS[format]!(o), "-ar", String(rate), "-t", (length / speed).toFixed(6), o.path];
  await runTool(args).catch((e: Error) => {
    throw new Error(`audio export failed: ${e.message}`);
  });
}

/** The rendered video with the mixed audio under it, both copied. */
async function mux(video: string, audio: string | undefined, o: Extract<RenderOutput, { kind: "video" }>) {
  const args = [...ffmpegArgs(), "-y", ...ffmpegInput(video)];
  if (audio) args.push(...ffmpegInput(audio), "-map", "0:v", "-map", "1:a", "-c", "copy", "-shortest");
  else args.push("-map", "0:v", "-c:v", "copy");
  if (videoFormat(o.path) !== "webm") args.push("-movflags", "+faststart");
  args.push(o.path);
  await runTool(args).catch((e: Error) => {
    throw new Error(`audio mux failed: ${e.message}`);
  });
}
