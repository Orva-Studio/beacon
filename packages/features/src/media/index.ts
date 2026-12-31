import { existsSync, rmSync } from "node:fs";
import { z } from "zod";
import {
  animationRamps,
  defineCommand,
  defineFeature,
  eachRawClip,
  original,
  walkClips,
  ticksPerFrame,
  defineQuery,
  IDENTITY,
  clipSpeed,
  ticksToSeconds,
  type Asset,
  type AudioSegment,
  type CamtasiaObject,
  secondsToTicks,
  type Clip,
  type ClipEval,
  type ImportClipSpec,
  type Project,
  type VisualLayer,
  type FeatureRegistry,
} from "@beacon/model";
import { basename, join } from "node:path";
import { isScreenCodec, makeAudioProxy, makeProxies, streamSource, waveformPeaks, type MediaInfo, type Proxy, type StreamInfo } from "@beacon/media";

/** `waveform` job data: peak level per 10 ms, 0–255, by audio stream index. */
export interface WaveformData {
  streams: Record<number, number[]>;
}

/** `proxy` job data: a seek-friendly copy of each video stream and a quick-to-open copy of each audio stream, by stream index. */
export interface ProxyData {
  streams: Record<number, Proxy>;
  audio?: Record<number, string>;
}

/** `Asset.derived.loudness`: integrated loudness (LUFS) of each audio stream, by audio stream index. */
export type Loudness = Record<number, number>;

/** `Asset.derived.media` is written when the asset is imported. */
export function mediaInfo(asset: Asset): MediaInfo {
  const info = asset.derived.media as MediaInfo | undefined;
  if (!info) throw new Error(`asset ${asset.id} has no media info; import it through @beacon/media`);
  return info;
}

interface AudioProps {
  gain: number;
  volume: number;
  normalize: boolean;
  /** Out of the mix, its volume and points kept: a clip set aside (the originals of a cleaned recording). */
  muted: boolean;
}

/** Where to read an asset's `n`th stream of a kind: a `.brec` keeps each stream in its own file. */
export function sourceOf(asset: Asset, kind: "video" | "audio", n: number): { path: string; stream: number } {
  return streamSource(asset.path, mediaInfo(asset), kind, n);
}

/** An audio clip's segment of the mix: its volume envelope, scaled by its gain and the levelling to the project's target. */
const AUDIO_DEFAULTS: AudioProps = { gain: 1, volume: 1, normalize: false, muted: false };
/**
 * The most Auto-normalize raises a clip, in dB: a microphone recorded at -52.6 LUFS was raised 35 dB to the -18 target,
 * its room noise with it (the mix's limiter keeps the peaks from clipping). Quieter than this plays under the target.
 */
const MAX_BOOST = 20;

function audioSegment(project: Project, clip: Clip, asset: Asset, stream: number): AudioSegment {
  const a: AudioProps = { ...AUDIO_DEFAULTS, ...(clip.props.audio as Partial<AudioProps> | undefined) };
  const target = project.settings.loudnessTarget;
  const measured = (asset.derived.loudness as Loudness | undefined)?.[stream];
  const level = a.normalize && target !== undefined && measured !== undefined ? Math.min(MAX_BOOST, target - measured) : 0;
  const k = a.gain * 10 ** (level / 20);
  return {
    ...sourceOf(asset, "audio", stream),
    start: ticksToSeconds(clip.start),
    duration: ticksToSeconds(clip.duration),
    mediaStart: ticksToSeconds(clip.mediaStart ?? 0),
    speed: clipSpeed(clip),
    gain: { base: a.volume * k, ramps: animationRamps(clip.animations, "audio.volume").map((r) => ({ ...r, to: r.to * k })) },
  };
}

/** The `n`th stream of a kind, as ffmpeg's `v:n` / `a:n` selectors count them. */
export function streamOf(asset: Asset, kind: "video" | "audio", n: number): StreamInfo {
  const s = mediaInfo(asset).streams.filter((x) => x.kind === kind)[n];
  if (!s) throw new Error(`asset ${asset.id} has no ${kind} stream ${n}`);
  return s;
}

function videoStreams(asset: Asset) {
  return mediaInfo(asset).streams.filter((s) => s.kind === "video");
}

/** A recording's screen: a `.trec`'s by its codec, a `.brec`'s by its role. */
function isScreen(s: StreamInfo): boolean {
  return s.role === "screen" || isScreenCodec(s.codec);
}

/** Index of the stream a media clip uses among its asset's streams of that kind. */
export function clipStream(clip: Clip): number {
  return (clip.props.media as { stream?: number } | undefined)?.stream ?? 0;
}

/** Pixel size of what a visual clip shows: its own canvas (a group, stitched media) or its video stream; undefined for audio or missing info. */
export function visualSize(project: Project, registry: FeatureRegistry, clip: Clip): [number, number] | undefined {
  for (const g of registry.groupsFor(clip.type)) if (g.size && clip.props[g.id]) return g.size(clip.props[g.id]);
  const asset = clip.assetId ? project.assets[clip.assetId] : undefined;
  if (!asset?.derived.media || clip.type === "audio") return undefined;
  const s = mediaInfo(asset).streams.filter((x) => x.kind === "video")[clipStream(clip)];
  return s?.width && s.height ? [s.width, s.height] : undefined;
}

/** A recording's screen stream: TechSmith's screen codec. */
function screenStream(asset: Asset): number {
  return Math.max(0, videoStreams(asset).findIndex((s) => isScreenCodec(s.codec)));
}

/** A `.cmproj` `trackNumber` counts all of a source's tracks; ffmpeg's `a:n` counts audio streams (`type` 2) only. */
function audioStream(source: CamtasiaObject, trackNumber: number): number {
  const tracks: CamtasiaObject[] = source.sourceTracks ?? [];
  if (tracks[trackNumber]?.type !== 2) throw new Error(`track ${trackNumber} of source ${source.id} is not audio`);
  return tracks.slice(0, trackNumber).filter((t) => t.type === 2).length;
}

/** The first non-screen video stream (a recording's camera, or a plain video). */
function cameraStream(asset: Asset): number {
  return Math.max(0, videoStreams(asset).findIndex((s) => !isScreenCodec(s.codec)));
}

/** Media dropped on the canvas: scaled to fit, centred. */
function fitted(project: Project, width: number, height: number): Clip["props"]["transform"] {
  const k = Math.min(project.settings.width / width, project.settings.height / height);
  return { x: 0, y: 0, scaleX: k, scaleY: k, rotation: 0, rotationX: 0, rotationY: 0, opacity: 1 };
}

/** An audio stream's name: its track's, as imported. */
export const audioName = (audio: StreamInfo[], i: number): string => (audio[i]?.role && AUDIO_TRACKS[audio[i].role]) ?? (audio.length > 1 ? `Audio ${i + 1}` : "Audio");

/**
 * Seconds into its file a stream starts when its media is placed whole. A `.brec`'s files start at slightly different
 * moments of the take (and a measured device delay moves a stream too): each starts that far in from the latest start,
 * so all show the same moment.
 */
export const intoStream = (info: MediaInfo, s: StreamInfo): number => Math.max(0, ...info.streams.map((x) => x.start ?? 0)) - (s.start ?? 0);

/** Where a clip starts in its medium as the Media Bin's preview plays it, in seconds. */
export function previewTime(asset: Asset, clip: Clip): number {
  const info = mediaInfo(asset);
  const s = info.streams.filter((x) => x.kind === (clip.type === "audio" ? "audio" : "video"))[clipStream(clip)];
  return Math.max(0, ticksToSeconds(clip.mediaStart ?? 0) - (s ? intoStream(info, s) : 0));
}

const AUDIO_TRACKS: Partial<Record<NonNullable<StreamInfo["role"]>, string>> = { microphone: "Microphone", systemAudio: "System Audio" };

/** Separate linked clips per stream, as you nearly always use recordings. */
function importClips(asset: Asset, project: Project): ImportClipSpec[] {
  const info = mediaInfo(asset);
  const duration = secondsToTicks(info.duration);
  const specs: ImportClipSpec[] = [];
  const video = videoStreams(asset);
  if (asset.kind === "image") {
    const s = video[0]!;
    return [{ track: "Image", type: "image", duration: secondsToTicks(5), props: { media: { stream: 0 }, transform: fitted(project, s.width!, s.height!) } }];
  }
  // A recording's audio is linked to its camera (or, with no camera, its screen); the screen and camera are placed and cut apart.
  const camera = video.some((s) => !isScreen(s));
  const latest = Math.max(0, ...info.streams.map((s) => s.start ?? 0));
  const into = (s: StreamInfo) => secondsToTicks(intoStream(info, s));
  for (const [i, s] of video.entries()) {
    const screen = isScreen(s);
    specs.push({
      track: screen ? "Screen" : asset.kind === "recording" ? "Camera" : "Video",
      type: screen ? "screen" : "video",
      duration: secondsToTicks(s.duration || info.duration) - into(s),
      mediaStart: into(s),
      props: { media: { stream: i }, transform: fitted(project, s.width!, s.height!) },
      link: screen && camera ? undefined : "picture",
    });
  }
  const audio = info.streams.filter((s) => s.kind === "audio");
  for (const [i, s] of audio.entries()) {
    const track = audioName(audio, i);
    specs.push({ track, type: "audio", duration: secondsToTicks(s.duration || info.duration) - into(s), mediaStart: into(s), props: { media: { stream: i }, audio: { ...AUDIO_DEFAULTS, normalize: true } }, link: "picture" });
  }
  // Streams of one recording differ by a few ms; linked clips share the shortest length.
  const shortest = Math.min(duration - secondsToTicks(latest), ...specs.map((x) => x.duration));
  return specs.map((x) => ({ ...x, duration: shortest }));
}

const mediaGroup = z.strictObject({
  /** Index among the asset's video streams (visual clips) or audio streams (audio clips). */
  stream: z.int().nonnegative(),
  /** A take's camera: milliseconds its picture was moved against the take's sound by hand (`media.cameraDelay`). */
  delay: z.number().optional(),
});

/** A take's camera clip: a recording's video that isn't its screen. */
const isTakeCamera = (project: Project, clip: Clip) => clip.type === "video" && project.assets[clip.assetId ?? ""]?.kind === "recording";

/**
 * Moves a take's camera picture against its sound: every camera clip of `asset` (stream `stream`), in groups too,
 * shows its media `delay` ms later than with none, each from the delay it has (one placed later has none), in place,
 * its animations and effect spans with it. Pieces at the ends of the media lose what would run past them, in whole frames.
 */
function slipCamera(doc: Project, registry: FeatureRegistry, asset: Asset, stream: number, delay: number) {
  const frame = ticksPerFrame(doc.settings.fps);
  const seconds = streamOf(asset, "video", stream).duration || mediaInfo(asset).duration;
  const length = secondsToTicks(seconds);
  for (const { clip } of walkClips(doc.tracks, registry)) {
    if (clip.assetId !== asset.id || clip.type !== "video" || clipStream(clip) !== stream) continue;
    const shift = secondsToTicks((delay - ((clip.props.media as { delay?: number } | undefined)?.delay ?? 0)) / 1000);
    if (!shift) continue;
    const speed = clipSpeed(clip);
    let from = (clip.mediaStart ?? 0) + shift;
    let { start, duration } = clip;
    if (from < 0) {
      const cut = Math.ceil(-from / speed / frame) * frame;
      [start, duration, from] = [start + cut, duration - cut, from + Math.round(cut * speed)];
    }
    const over = from + Math.round(duration * speed) - length;
    if (over > 0) duration -= Math.ceil(over / speed / frame) * frame;
    if (duration <= 0) throw new Error(`a ${delay} ms camera delay leaves nothing of the camera clip at ${ticksToSeconds(clip.start)} s`);
    Object.assign(clip, { start, duration, mediaStart: from });
    for (const a of clip.animations) a.end += shift;
    for (const e of clip.effects) if (e.span) e.span = { start: e.span.start + shift, end: e.span.end + shift };
    clip.props.media = { ...(clip.props.media as object), delay };
  }
}

function visual(e: ClipEval, layer: Omit<VisualLayer, "kind" | "transform">) {
  const main: VisualLayer = { kind: "visual", transform: IDENTITY, ...layer };
  e.layers.push(main);
  e.main = main;
}

function proxyOf(data: ProxyData | undefined, stream: number): { proxy?: Proxy } {
  const proxy = data?.streams[stream];
  return proxy ? { proxy } : {};
}

/**
 * Clips that show or play an asset: screen recordings (with cursor data),
 * camera and other video, images, held frames, and audio.
 */
/** v2: a clip's audio can be muted on its own. */
function addMuted(doc: unknown): unknown {
  eachRawClip(doc, (c) => {
    const audio = (c.props as Record<string, unknown> | undefined)?.audio as Record<string, unknown> | undefined;
    if (audio && audio.muted === undefined) audio.muted = false;
  });
  return doc;
}

export const media = defineFeature({
  id: "media",
  version: 2,
  migrations: [{ version: 2, migrate: addMuted }],
  clipTypes: [
    { id: "screen", description: "Screen recording stream of a .trec, drawn with its cursor", traits: ["visual", "picture", "media", "video", "cursor"] },
    { id: "video", description: "A video stream (camera, mp4, mov)", traits: ["visual", "picture", "media", "video"] },
    { id: "image", description: "A still image file", traits: ["visual", "picture", "media", "still"] },
    {
      id: "still",
      description: "One frame of a video held for the clip's duration (an extended frame); mediaStart picks the frame",
      traits: ["visual", "picture", "media", "cursor", "hold", "still"],
    },
    { id: "audio", description: "An audio stream", traits: ["audio", "media"] },
  ],
  jobAnalyzers: [
    {
      id: "proxy",
      description:
        "Copies of media with video for scrubbing and playback in the app: video as short-GOP HEVC (half size above 1920 wide), their audio streams copied out of the container",
      version: 3,
      when: "preview",
      folder: "proxies",
      // Audio files are read as they are: a copy would open no faster.
      applies: (asset) => asset.kind !== "image" && !!asset.derived.media && mediaInfo(asset).streams.some((s) => s.kind === "video"),
      async analyze(asset, progress, { cacheDir, quiet }) {
        const video = mediaInfo(asset).streams.filter((s) => s.kind === "video" && asset.kind !== "image");
        const sound = mediaInfo(asset).streams.filter((s) => s.kind === "audio");
        const key = new Bun.CryptoHasher("sha256").update(`${asset.path}\0${asset.fingerprint}`).digest("hex").slice(0, 16);
        const audio: NonNullable<ProxyData["audio"]> = {};
        for (const i of sound.keys()) {
          const src = sourceOf(asset, "audio", i);
          audio[i] = await makeAudioProxy(src.path, src.stream, join(cacheDir, "proxies", `${key}-a${i}.mka`));
        }
        // Version 2's H.264 copies, left behind by the version bump.
        for (const i of video.keys()) rmSync(join(cacheDir, "proxies", `${key}-v${i}.mp4`), { force: true });
        // One ffmpeg run per file: a `.trec`'s streams together, a `.brec`'s each from its own file.
        const byFile = new Map<string, { i: number; stream: number }[]>();
        for (const i of video.keys()) {
          const src = sourceOf(asset, "video", i);
          byFile.set(src.path, [...(byFile.get(src.path) ?? []), { i, stream: src.stream }]);
        }
        const streams: ProxyData["streams"] = {};
        let done = 0;
        for (const [path, items] of byFile) {
          const built = await makeProxies(
            path,
            items.map(({ i, stream }) => ({ stream, codec: video[i]!.codec, width: video[i]!.width ?? 0, height: video[i]!.height ?? 0, out: join(cacheDir, "proxies", `${key}-v${i}.hevc.mp4`) })),
            byFile.size > 1 ? video[items[0]!.i]!.duration : mediaInfo(asset).duration,
            { quiet, onProgress: (f) => progress((done + f * items.length) / video.length) },
          );
          for (const [k, { i }] of items.entries()) streams[i] = built[k]!;
          done += items.length;
        }
        return { streams, audio } satisfies ProxyData;
      },
      discard(result) {
        const data = result as ProxyData;
        for (const s of Object.values(data.streams ?? {})) rmSync(s.path, { force: true });
        for (const a of Object.values(data.audio ?? {})) rmSync(a, { force: true });
      },
      revive(result, { cacheDir }) {
        const data = result as ProxyData;
        const find = (path: string) => {
          if (existsSync(path)) return path;
          const moved = join(cacheDir, "proxies", basename(path));
          return existsSync(moved) ? moved : undefined;
        };
        const streams: ProxyData["streams"] = {};
        for (const [i, s] of Object.entries(data.streams ?? {})) {
          const path = find(s.path);
          if (!path) return undefined;
          streams[Number(i)] = { ...s, path };
        }
        const audio: NonNullable<ProxyData["audio"]> = {};
        for (const [i, a] of Object.entries(data.audio ?? {})) {
          const path = find(a);
          if (!path) return undefined;
          audio[Number(i)] = path;
        }
        const moved = Object.entries(streams).some(([i, s]) => s.path !== data.streams[Number(i)]!.path) || Object.entries(audio).some(([i, a]) => a !== data.audio![Number(i)]);
        return moved ? ({ streams, audio } satisfies ProxyData) : result;
      },
    },
    {
      id: "waveform",
      description: "Peak level per 10 ms of each audio stream (0-255), for timeline waveforms",
      version: 1,
      when: "preview",
      applies: (asset) => !!asset.derived.media && mediaInfo(asset).streams.some((s) => s.kind === "audio"),
      async analyze(asset) {
        const sound = mediaInfo(asset).streams.filter((s) => s.kind === "audio");
        const streams: WaveformData["streams"] = {};
        for (const i of sound.keys()) {
          const src = sourceOf(asset, "audio", i);
          streams[i] = await waveformPeaks(src.path, src.stream);
        }
        return { streams } satisfies WaveformData;
      },
    },
  ],
  queries: [
    defineQuery({
      id: "asset.clips",
      description: "The clips putting media on the timeline makes (asset.place), bottom track first: what each is (Screen, Camera, Audio…), its type and length in seconds",
      args: z.strictObject({ asset: z.string().min(1) }),
      run({ asset }, { project, registry }) {
        const a = project.assets[asset];
        if (!a) throw new Error(`no asset "${asset}"`);
        const importer = registry.importerFor(a.path.slice(a.path.lastIndexOf(".")));
        if (!importer) throw new Error(`no feature places ${a.path}`);
        return importer.clips(a, project).map((c) => ({ track: c.track, type: c.type, seconds: ticksToSeconds(c.duration) }));
      },
    }),
  ],
  commands: [
    defineCommand({
      id: "media.cameraDelay",
      description:
        "Line up a take's camera with its sound by hand: `ms` the camera is late (its picture shown that much earlier; negative: early), for every camera clip of the take, kept where they are; replaces the delay set before (0 undoes it). The take's sound and screen don't move. One undo step. For a take recorded before the camera's delay was measured (Settings › Recording › Check Sync), or one still out",
      args: z.strictObject({ clip: z.string().describe("A camera clip of the take"), ms: z.number().min(-2000).max(2000) }),
      apply(doc, { clip: id, ms }, { registry }) {
        const clip = [...walkClips(original(doc)!.tracks, registry)].find((l) => l.clip.id === id)?.clip;
        if (!clip || !isTakeCamera(doc, clip)) throw new Error(`clip "${id}" is not a take's camera`);
        slipCamera(doc, registry, doc.assets[clip.assetId!]!, clipStream(clip), Math.round(ms));
      },
    }),
  ],
  importers: [
    { id: "recording", extensions: [".trec", ".brec"], kind: "recording", clips: importClips },
    { id: "video", extensions: [".mp4", ".mov", ".m4v"], kind: "video", clips: importClips },
    { id: "image", extensions: [".png", ".jpg", ".jpeg", ".gif", ".heic", ".webp", ".tif", ".tiff", ".bmp"], kind: "image", clips: importClips },
    { id: "audio", extensions: [".mp3", ".m4a", ".wav", ".aac", ".aif", ".aiff", ".flac"], kind: "audio", clips: importClips },
  ],
  props: [
    { id: "media", description: "Which stream of the asset the clip uses", traits: ["media"], schema: mediaGroup, defaults: () => ({ stream: 0 }), identity: true },
    {
      id: "audio",
      description: "Linear gain, a volume envelope (fades, ducking) on top of it, whether the clip is levelled to the project's loudness target, and whether it is muted (out of the mix, the rest kept)",
      traits: ["audio"],
      tab: { title: "Audio Properties", icon: "speaker-high", order: 6 },
      schema: z.strictObject({ gain: z.number().nonnegative(), volume: z.number().nonnegative(), normalize: z.boolean(), muted: z.boolean() }),
      defaults: () => ({ ...AUDIO_DEFAULTS }),
      animatable: ["volume"],
    },
  ],
  camtasia: {
    clipTypes: {
      ScreenVMFile: (m, ctx) => ({ type: "screen", props: { media: { stream: screenStream(ctx.asset(m.src)) } } }),
      ScreenIMFile: (m, ctx) => ({ type: "still", props: { media: { stream: screenStream(ctx.asset(m.src)) } } }),
      VMFile: (m, ctx) => ({ type: "video", props: { media: { stream: cameraStream(ctx.asset(m.src)) } } }),
      IMFile: () => ({ type: "image", props: { media: { stream: 0 } } }),
      AMFile: (m, ctx) => ({ type: "audio", props: { media: { stream: audioStream(ctx.source(m.src), Number(m.trackNumber ?? 0)) } } }),
    },
    params(media, clip, ctx) {
      if (clip.type !== "audio") return;
      clip.props.audio = { ...AUDIO_DEFAULTS, gain: Number(media.attributes?.gain ?? 1), normalize: Boolean(media.attributes?.loudnessNormalization) };
      ctx.points(media, "volume", "audio.volume");
    },
  },
  evaluate: {
    audio(clip, ctx) {
      if (clip.type !== "audio" || !clip.assetId || (clip.props.audio as Partial<AudioProps> | undefined)?.muted) return [];
      const stream = clipStream(clip);
      return [audioSegment(ctx.project, clip, ctx.project.assets[clip.assetId]!, stream)];
    },
    clip(e, ctx) {
      const { clip } = e;
      if (!clip.assetId || !ctx.registry.hasTrait(clip.type, "visual") || !ctx.registry.hasTrait(clip.type, "media")) return;
      const asset = ctx.project.assets[clip.assetId]!;
      const stream: number = e.props.media!.stream;
      if (clip.type === "image") {
        const s = streamOf(asset, "video", 0);
        visual(e, { content: { type: "source", source: ctx.source({ kind: "image", path: asset.path }) }, size: [s.width!, s.height!] });
        return;
      }
      const s = streamOf(asset, "video", stream);
      const time = clip.type === "still" ? ticksToSeconds(clip.mediaStart ?? 0) : ticksToSeconds(e.mediaTime);
      visual(e, {
        content: { type: "source", source: ctx.source({ kind: "video", ...sourceOf(asset, "video", stream), ...proxyOf(ctx.data<ProxyData>(asset.id, "proxy"), stream) }), time },
        size: [s.width!, s.height!],
      });
    },
  },
});
