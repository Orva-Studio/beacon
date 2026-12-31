import type { z } from "zod";
import type { Draft } from "immer";
import type { Asset, Clip, Comment, Easing, Project, Track } from "./schema";
import type { FeatureRegistry } from "./registry";
import type { Layer, SourceDef, VisualLayer } from "./scene";
import type { Ticks } from "./ticks";
import type { HabitInfo } from "./memory";
import type { Session, SessionCommandDef } from "./session";

export interface ClipTypeDef {
  /** e.g. "screen", "callout"; stored in `Clip.type`. */
  id: string;
  description: string;
  /** Prop groups and effects apply to clip types by trait ("visual", "screen", ...). */
  traits: string[];
  /** Its speed can change though it has no media of its own (stitched pieces): it gets the Clip Speed tab. */
  retimes?: boolean;
  /**
   * How it takes an effect that doesn't apply to it as one (Drop Shadow on a caption: the captions' own shadow):
   * the command to run instead and the inspector tab that shows it, or undefined when it can't.
   */
  effectInstead?: (effect: string, clip: Clip, track: Track) => { command: string; args: unknown; tab?: string; note?: string } | undefined;
}

/**
 * A named group of clip properties (`Clip.props[id]`), contributed by a
 * feature to every clip type with one of `traits`.
 */
export interface PropGroupDef {
  id: string;
  description: string;
  traits: string[];
  /** A tab of its own in the properties panel, by `order` among the clip's (its icon one of the editor's). */
  tab?: { title: string; icon: string; order: number };
  schema: z.ZodType<Record<string, unknown>>;
  defaults: () => Record<string, unknown>;
  /** Fields animation blocks may target; a target is written `"<group>.<field>"`. */
  animatable?: string[];
  /** Tracks nested in this group's value (groups), validated like top-level tracks. */
  nested?: (value: any) => Track[];
  /** The pixel size of what a clip holding this group shows (a group's or stitched clip's own canvas). */
  size?: (value: any) => [number, number];
  /** What the clip is rather than how it looks (which stream it plays): Copy Properties leaves it out. */
  identity?: boolean;
  /**
   * Kept once on the track (`Track.props`) for all its clips with one of `traits`, not on each clip: one style
   * that hundreds of captions share changes in one place.
   */
  track?: boolean;
}

export interface EffectDef {
  /** Stored in `EffectInstance.type`. */
  id: string;
  /** Its name in the editor's panels. */
  title: string;
  description: string;
  traits: string[];
  /** Not in the Visual Effects panel or the palette's effects: added another way (a transition, from its own panel). */
  hidden?: boolean;
  /** Validates `EffectInstance.params`. */
  params: z.ZodType<Record<string, unknown>>;
  defaults: () => Record<string, unknown>;
  /**
   * Draws the effect: runs, where the feature's own `evaluate.clip` would, for a clip with the effect enabled whose
   * content is visual. Effects other features draw (the cursor's) leave it out.
   */
  apply?: (e: ClipEval & { main: VisualLayer }, params: Record<string, any>, ctx: EvalContext) => void;
  /**
   * Job analyzers (`JobAnalyzerDef` ids) the clip's media must have before `apply` can draw the effect (Remove
   * Background's matte): started when a clip has the effect, and awaited by export. Until then `apply` finds no data.
   */
  needs?: string[];
  /** What the inspector says while `needs` are being made, with their progress ("Finding the person"). */
  preparing?: string;
  /** Changes the sound of a clip with the effect enabled (the whole clip; `span` is for visual effects). */
  audio?: (params: Record<string, any>) => AudioEffect;
  /** Named sets of params the inspector offers (Film Look's looks); `notes`: what the preset can't reproduce. */
  presets?: EffectPreset[];
  /**
   * Params read from a file the user picks (a hance `.hlook`): `query` takes `{ path }` and answers
   * `{ name, params, notReproduced }`, which the inspector applies and reports. `keep`: a preference (a list of
   * `KeptLook`) each import joins, offered in every project beside the presets, one of the same name replacing it.
   */
  importFile?: { label: string; extensions: string[]; query: string; keep?: string };
  /** A button on the effect's section running `action` with `{ clip, effect }` (Film Look's Auto Tune). */
  tune?: { label: string; title: string; action: string };
  /**
   * How the inspector shows a choice param's options, by param then option: a name, and a picture (an image URL) that
   * puts them in a list of pictures (the Monitor's shots as blueprints).
   */
  choices?: Record<string, Record<string, EffectChoice>>;
  /**
   * The clip's Rotation X and Y turn a camera filming it (the Monitor's), up to this many radians either way: the
   * canvas outlines the clip's flat box, not a tilted one, and the inspector stops the rotation there.
   */
  turnsCamera?: number;
}

export interface EffectChoice {
  label: string;
  art?: string;
}

export interface EffectPreset {
  id: string;
  title: string;
  description?: string;
  params: Record<string, unknown>;
  notes?: string[];
}

/**
 * An ffmpeg audio filter chain run on each of a clip's segments, before its volume; `{id}` in it becomes a name of
 * its own in the mix (for `afftdn@{id}` and commands sent to it). `lead`: seconds of the clip's own media the chain
 * hears first, trimmed away after it (what a noise filter learns from). `delay`: seconds the chain's output lags its
 * input, padded on and trimmed away so the sound stays in step and whole.
 */
export interface AudioEffect {
  filter: string;
  lead?: { start: number; end: number };
  delay?: number;
}

/** WGSL fragment entry points run in order by the renderer (see beacon-render's prelude.wgsl). */
export interface RenderPassDef {
  id: string;
  wgsl: string;
  steps: string[];
}

/** One clip being evaluated at one moment. Hooks add or change `layers`. */
export interface ClipEval {
  clip: Clip;
  track: Track;
  /** Timeline time being evaluated. */
  time: Ticks;
  /** Position in the clip's media (source) time. */
  mediaTime: Ticks;
  /** Every applicable prop group: defaults, then the clip's values, then animations. */
  props: Record<string, Record<string, any>>;
  /** Everything this clip draws, in content space until the transform feature maps it to the canvas. */
  layers: Layer[];
  /** The clip's own content layer, set by its clip type's hook. */
  main?: Layer;
  /** True while evaluated as a motion-blur sample: hooks must not sample again. */
  sample: boolean;
}

export interface EvalContext {
  project: Project;
  registry: FeatureRegistry;
  /** Derived per-asset data loaded by the caller (e.g. `cursor`). */
  data<T>(assetId: string, key: string): T | undefined;
  /** Registers a source the scene draws and returns its id. */
  source(def: SourceDef): string;
  /** Re-evaluates a clip at another timeline time (motion blur, smoothing). */
  evalClip(clip: Clip, track: Track, time: Ticks, opts?: { sample?: boolean }): ClipEval;
  /** Evaluates nested tracks (groups) at an inner time, on their own canvas; `sample` as in `evalClip`. */
  evalTracks(tracks: Track[], time: Ticks, canvas?: { width: number; height: number }, opts?: { sample?: boolean }): Layer[];
  /** Size of the canvas being drawn: the project's, or a group's. */
  canvas: { width: number; height: number };
  /** Seconds per output frame. */
  frameSeconds: number;
}

/** A stretch of an asset's audio stream in the mix. Times are seconds. */
export interface AudioSegment {
  path: string;
  /** Index among the asset's audio streams. */
  stream: number;
  /** Timeline time it starts playing. */
  start: number;
  /** Timeline time it plays for. */
  duration: number;
  /** Media time at `start`. */
  mediaStart: number;
  /** Media time per timeline time. */
  speed: number;
  /** Linear gain over media time: `base`, then each ramp moves it to `to` between `start` and `end`. */
  gain: { base: number; ramps: { start: number; end: number; to: number; easing: Easing }[] };
  /** The clip's audio effects, in order. */
  effects?: AudioEffect[];
}

export interface AudioContext {
  project: Project;
  registry: FeatureRegistry;
  /** The audible segments of nested tracks (groups), on their inner timeline. */
  tracks(tracks: Track[]): AudioSegment[];
}

export interface EvaluateHook {
  /** Runs for every active clip, in feature registration order. */
  clip?: (e: ClipEval, ctx: EvalContext) => void;
  /** What a clip on an unmuted track contributes to the audio mix. */
  audio?: (clip: Clip, ctx: AudioContext) => AudioSegment[];
}

/** Derives data from an asset, read during evaluation as `EvalContext.data(assetId, key)`. */
export interface AnalyzerDef {
  /** The data key. */
  id: string;
  description: string;
  /** Returns undefined for assets it does not apply to. */
  analyze: (asset: Asset) => unknown;
}

/**
 * Slow derived data (transcripts) produced as a background job and cached on
 * disk by asset fingerprint; read like `AnalyzerDef` data once it exists.
 */
/**
 * A file an analyzer needs that doesn't ship with Beacon (a speech model): downloaded only when the user
 * agrees (`fetchResource`), checked against its hash, into `cacheDir/<folder>/<file>`.
 */
export interface ResourceDef {
  id: string;
  /** What it is, for the dialog that asks: "Whisper large-v3-turbo speech model". */
  title: string;
  /** What it is for and what not having it means, in a sentence or two. */
  description: string;
  url: string;
  sha256: string;
  bytes: number;
  folder: string;
  /** Its name in `folder`: the downloaded file, or with `unzip` the folder it is unpacked into. */
  file: string;
  /** A zip (checked by its hash) unpacked into `file` with its symlinks and permissions (an app), the zip not kept. */
  unzip?: boolean;
  /** Offered once when the app opens (not again once declined), unless it is here or `needless`. */
  atLaunch?: boolean;
  /** Why this computer doesn't need it ("Google Chrome is installed"), or undefined when it does. */
  needless?: () => string | undefined;
}

/**
 * An app-wide choice a feature offers (which transcriber): one of `options`, kept by core across projects
 * and launches, shown in Settings and set by agents (`setPreference`); analyzers read it.
 */
export interface PreferenceDef {
  id: string;
  /** "Transcriber". */
  title: string;
  description: string;
  options: {
    id: string;
    title: string;
    /** What choosing it means, for Settings and agents: "No download; weaker on technical words". */
    description: string;
    /** A secret it can't work without (an API key): until it is set, the option can't be chosen. */
    secret?: string;
    /** It needs the internet (an online service): offline, the editor says so and offers the others. */
    online?: boolean;
  }[];
  default: string;
  /** A number in this range instead of one of `options` (then none), kept as its text: a slider's last setting. */
  range?: { min: number; max: number };
  /**
   * A value of its own shape instead of one of `options` (then none), kept as JSON text and checked against this
   * schema: a list a feature keeps app-wide (motion graphics' skills, Film Look's imported looks).
   */
  schema?: z.ZodType;
}

/** A credential an analyzer needs (an API key): kept in the macOS Keychain, never in a file; set by the user. */
export interface SecretDef {
  id: string;
  /** "OpenAI API key". */
  title: string;
}

/** The current value of each preference, by id. */
export type Preferences = (id: string) => string;

/** How a project is edited: a vertical Short (taller than wide) or a long video; habits are learned for each. */
export type Format = "short" | "long";

export const projectFormat = (settings: { width: number; height: number }): Format => (settings.height > settings.width ? "short" : "long");

/** A choice the user made in a review, kept app-wide on this Mac (never uploaded) to learn their habits from. */
export interface Decision {
  /** What it is about, named by the feature: "filler:um", "silence". */
  rule: string;
  /** What the user chose: "cut", "keep", or the feature's own ("last" take). */
  choice: string;
  /** Whether it differs from what the review proposed. */
  flipped: boolean;
  /** A number describing it: a silence's length in seconds. */
  value?: number;
  format: Format;
  /** Which project, as a hash of its folder: a habit needs more than one. */
  project: string;
  /** When, in Unix milliseconds. */
  at: number;
  /** The undo step that made it: undone, it is no longer the user's choice. */
  step?: string;
}

export type DecisionInput = Pick<Decision, "rule" | "choice" | "flipped" | "value" | "step">;

/** The decisions made so far, and a way to add this project's (its format and project are filled in). */
export interface Memory {
  decisions: () => Decision[];
  record: (decisions: DecisionInput[]) => void;
}

/** No decisions, recording nothing: where there is no project or nothing must be kept (a dry run). */
export const NO_MEMORY: Memory = { decisions: () => [], record: () => {} };

export interface JobAnalyzerDef {
  id: string;
  description: string;
  /** Bump to rebuild cached results. */
  version: number;
  /**
   * A resource it can't run without: until it is downloaded, the analyzer waits instead of starting. A
   * function when that depends on preferences (only local Whisper needs the speech model).
   */
  needs?: string | ((pref: Preferences) => string | undefined);
  /**
   * What else a result depends on (the transcriber): results are cached per variant, so changing it reads,
   * or makes, another; undefined is the plain cache entry.
   */
  variant?: (pref: Preferences) => string | undefined;
  /** Assets it applies to; the job is started for these on import, or when shown (`when`). */
  applies: (asset: Asset) => boolean;
  /**
   * "import" (default): on import, for agents too; "preview": when the app shows the project (e.g. proxies);
   * "asked": only when something asks for it (a review that needs it, an agent's analyze).
   */
  when?: "import" | "preview" | "asked";
  /**
   * Its jobs run one after another, across every project, the rest waiting their turn: for an analysis that takes
   * the whole GPU (Whisper), where two at once finish no sooner and only load the Mac twice as hard.
   */
  oneAtATime?: boolean;
  /**
   * `cacheDir`: where derived files (e.g. proxies) may be written; `quiet`: run tools at background
   * priority, slower but quiet (the app's Quiet setting); `resource`: where a downloaded resource is;
   * `pref`: preferences; `secret`: a secret's value, undefined when it isn't set; `data`: the asset's other
   * derived data (its transcript), undefined while not made.
   */
  analyze: (
    asset: Asset,
    progress: (fraction: number) => void,
    env: { cacheDir: string; quiet?: boolean; resource: (id: string) => string; pref: Preferences; secret: (id: string) => Promise<string | undefined>; data: <T>(key: string) => T | undefined },
  ) => Promise<unknown>;
  /** Removes files a result points at (e.g. proxies) when the result is deleted. */
  discard?: (result: unknown) => void;
  /**
   * Checks a cached result before it is used: returns it, a corrected copy (its files found in
   * `cacheDir` after the cache folder moved), or undefined when its files are gone, so the job runs again.
   */
  revive?: (result: unknown, env: { cacheDir: string }) => unknown;
  /**
   * A folder under `cacheDir` holding only this analyzer's files (e.g. "proxies"): counted in the
   * space its results use, and emptied when every result is deleted (files of older versions too).
   */
  folder?: string;
}

/** A Camtasia `.tscproj` object (media, effect); its shape is Camtasia's. */
export type CamtasiaObject = Record<string, any>;

export interface CamtasiaContext {
  /** A parameter's base value (plain value or `defaultValue`), or undefined if absent. */
  value(media: CamtasiaObject, name: string): any;
  /**
   * Sets `group.field` from a Camtasia parameter: the base value goes into
   * the clip's props, keyframes become animation blocks.
   */
  param(media: CamtasiaObject, name: string, target: string, map?: (v: any) => any): void;
  /** Numeric parameters present on `obj`, by the name each is stored under: `{ radius: "radius" }`. */
  numbers(obj: CamtasiaObject, names: Record<string, string>): Record<string, number>;
  /** The asset for a Camtasia source id. */
  asset(src: number): Asset;
  /** The source bin entry for a Camtasia source id (`sourceTracks`, ...). */
  source(src: number): CamtasiaObject;
  /**
   * Sets `group.field` from Camtasia points (instantaneous keyframes joined by
   * straight lines, e.g. volume): the first point is the base value, each
   * later one a linear block from the point before it.
   */
  points(media: CamtasiaObject, name: string, target: string): void;
  /** Imports nested Camtasia tracks (groups) with every feature's mappers. */
  tracks(csmlTracks: CamtasiaObject[]): Track[];
  report(message: string): void;
}

/** How a feature reads Camtasia projects (PLAN §11). */
export interface CamtasiaMapper {
  /** `_type` → this feature's clip type and any initial props, or null to skip the media. */
  clipTypes?: Record<string, (media: CamtasiaObject, ctx: CamtasiaContext) => { type: string; props?: Clip["props"] } | null>;
  /** Reads parameters into this feature's prop groups (runs for every media). */
  params?: (media: CamtasiaObject, clip: Clip, ctx: CamtasiaContext) => void;
  /** `effectName` → effect instance params (those it has; the effect's defaults fill the rest), or null to drop it. */
  effects?: Record<string, (effect: CamtasiaObject, ctx: CamtasiaContext) => { type: string; params: Record<string, unknown> } | null>;
}

export interface CommandContext {
  registry: FeatureRegistry;
  newId: (prefix: string) => string;
  /** Who is making this change: an AI app by the name it connects with; none, the user. */
  author?: string | undefined;
  /** Derived per-asset data (e.g. a transcript), as in `EvalContext.data`. */
  data<T>(assetId: string, key: string): T | undefined;
  /** The user's decisions, for a command's settings not given to default to their habit as its query's do. */
  memory?: Memory;
  /** The user's values for prop groups (Settings › Recording's cursor size, `{ cursor: { scale } }`), under what a command is given, on each clip it makes. */
  clipDefaults?: () => Record<string, Record<string, unknown>>;
}

export interface CommandDef<A = any, R = unknown> {
  /** Dotted, noun first: "clip.move". */
  id: string;
  /** Used for agent docs, MCP tool docs and the command palette. */
  description: string;
  args: z.ZodType<A>;
  /**
   * Mutates the Immer draft; patches and their inverses are derived from it.
   * Throw to reject; nothing is applied.
   */
  apply: (doc: Draft<Project>, args: A, ctx: CommandContext) => R;
}

/** A clip to create for a newly imported asset. */
export interface ImportClipSpec {
  /** What the clip is (Screen, Camera, Audio…); clips go on adjacent tracks, bottom to top in the order listed. */
  track: string;
  type: string;
  duration: Ticks;
  /** Where in its media the clip starts: lines up streams that begin at different moments (a `.brec`'s files). */
  mediaStart?: Ticks;
  props: Clip["props"];
  /** Clips with the same key are linked (cut, moved and selected together); with no keys at all, every clip is. */
  link?: string;
}

/** File types a feature can bring into a project (PLAN §6). */
export interface MediaImporterDef {
  id: string;
  /** Lower-case, with the dot. */
  extensions: string[];
  kind: Asset["kind"];
  /** The clips for one asset; core adds them linked, starting together. */
  clips: (asset: Asset, project: Project) => ImportClipSpec[];
  /** What is known of a file that isn't media (a LUT's size), checked as it is read; media is probed with ffprobe. */
  probe?: (path: string) => Promise<Asset["derived"]>;
  /** Copied into the project's folder on import, standalone or not: a small file an effect needs to travel with it. */
  copyIn?: boolean;
}

export interface QueryContext {
  project: Project;
  registry: FeatureRegistry;
  /** Derived per-asset data, as in `EvalContext.data`; undefined while a job analyzer has not finished. */
  data<T>(assetId: string, key: string): T | undefined;
  /** The current preferences (who judges retakes). */
  pref: Preferences;
  /** The user's review decisions, to read their habits from. */
  memory?: Memory;
  /** The editor's state, when the query is about an open project (the safe areas shown). */
  session?: Session;
  /** A secret's value (an API key), undefined when it isn't set; only for queries about an open project. */
  secret?: (id: string) => Promise<string | undefined>;
  /** Saves or removes (null) a secret the feature keeps itself, not one the user types (a sign-in's tokens, refreshed). */
  saveSecret?: (id: string, value: string | null) => Promise<void>;
}

/** A read of the document or derived data (PLAN §7), exposed to agents like commands. */
export interface QueryDef<A = any> {
  /** Dotted, noun first: "transcript.get". */
  id: string;
  description: string;
  args: z.ZodType<A>;
  run: (args: A, ctx: QueryContext) => unknown;
  /** Also readable as an agent resource, run with default args. */
  resource?: { uri: string; name: string; mimeType: "text/plain" | "application/json" };
  /** The plain-text overview shown when a project is opened. */
  summary?: boolean;
  /**
   * About the app, not a project (an account): read with or without a project open (`LocalCore.appQuery`), its
   * context's project an empty one. May change only what its feature keeps itself (a sign-in, through saveSecret).
   */
  app?: boolean;
  /** Changes something outside the project (an account), so nothing undoes it: refused in a script, whose dry run or failure keeps nothing. */
  changes?: boolean;
}

/** A file written beside an export (captions as `.srt`), from what the exported range shows. */
export interface ExportFileDef {
  id: string;
  /** With the dot: ".srt". */
  extension: string;
  /** The Export sheet's tick box: "Captions file". */
  title: string;
  description: string;
  /** The file's contents for timeline seconds [from, to), times as the exported file plays them (counted from `from`, divided by `speed`); undefined writes none. */
  write: (range: { from: number; to: number; speed: number }, ctx: QueryContext) => string | undefined;
}

export interface ActionStep {
  command: string;
  /** A function: given the results of the steps before it in the same undo step (an added asset's id, to place it). */
  args?: unknown | ((results: unknown[]) => unknown);
}

/** What an action does, as commands: editor commands before and after, document commands between as one undo step. */
export interface ActionPlan {
  /** Names the undo step ("Ripple Delete"). */
  label: string;
  before?: ActionStep[];
  steps?: ActionStep[];
  /** Given the document commands' return values (e.g. pasted clip ids). */
  after?: (results: unknown[]) => ActionStep[];
  /** Slow work started once the steps are done (audio sent to Auphonic), its edit made when it finishes. */
  task?: ActionTask;
  /** The user's choices this records (`Memory`), once the steps are done. */
  decisions?: DecisionInput[];
  /** Said to the user once it is done, in the status line (Drop Shadow on a caption: it used the caption's own shadow). */
  note?: string;
}

/**
 * An action's background job: with progress and cancel (`jobSignal()` aborts its requests; its tools are killed),
 * then `run`'s answer gives the edit, planned on the document as it is by then and made as one undo step. A `task` in
 * that plan runs next, as its own job (more work the document's change since asked for).
 */
export interface ActionTask {
  /** The job's name ("Clean Audio"). */
  label: string;
  run: (env: TaskEnv) => Promise<(ctx: ActionContext) => ActionPlan>;
  /** Editor steps run when it fails or is cancelled (`error` says which), so state it marked as busy is cleared. */
  failed?: (error: string) => ActionStep[];
}

export interface TaskEnv {
  /** 0–1, with what it is doing ("Uploading"). */
  progress: (fraction: number, stage?: string) => void;
  secret: (id: string) => Promise<string | undefined>;
  /** As `QueryContext.saveSecret`. */
  saveSecret: (id: string, value: string | null) => Promise<void>;
  pref: Preferences;
  /** The project's media folder: files the task makes are kept there, with the project. */
  mediaDir: string;
  /** Writes these clips' audio alone, as heard on the timeline over [from, to) seconds, in the path's format (.wav, .m4a, .mp3). */
  bounceAudio: (clips: string[], range: { from: number; to: number }, path: string) => Promise<void>;
  /** A file the task made, probed, as `asset.add` takes it. */
  asset: (path: string, kind: "audio" | "video" | "image") => Promise<Omit<Asset, "id">>;
  /** The canvas at a timeline time as the export draws it, written to `path` as a PNG `width` pixels wide (0: the canvas's). */
  frame: (time: number, path: string, width?: number) => Promise<void>;
  /** Downloads a feature's resource (checked by its hash) unless it is here; where it is. */
  fetchResource: (id: string) => Promise<string>;
  /** Where a feature's downloaded resource is; undefined until it is downloaded (never downloads it). */
  resource: (id: string) => string | undefined;
}

export interface ActionContext {
  project: Project;
  session: Session;
  registry: FeatureRegistry;
  /**
   * What the editor is editing: the timeline's tracks, or an opened group's,
   * with its clips at main-timeline times (like the playhead, the range and
   * every command's times), so actions never convert.
   */
  scope: { tracks: Track[]; group?: Clip };
  /** Derived per-asset data, as in `QueryContext.data` (a clip's waveform, its transcript). */
  data<T>(assetId: string, key: string): T | undefined;
  pref: Preferences;
  memory: Memory;
  /** Where a feature's downloaded resource is; undefined until it is downloaded (a task's `fetchResource` gets it). */
  resource?: (id: string) => string | undefined;
}

/**
 * An editor action (Cut, Ripple Delete, Paste, Split...): reads
 * the selection, range and playhead and becomes commands, so keys, menus and
 * agents do the same thing. Run like a command; throw when there is nothing to act on.
 */
export interface ActionDef<A = any> {
  /** Dotted: "edit.rippleDelete". */
  id: string;
  description: string;
  args: z.ZodType<A>;
  resolve: (args: A, ctx: ActionContext) => ActionPlan;
  /** The command it runs on the selection, when that is all it does: agents call that command instead, and MCP leaves the action out. */
  duplicates?: string;
}

/**
 * An item of the editor's Annotations or Audio Effects panel (Visual Effects lists `effects`): dropped on the
 * timeline or double-clicked, it runs `command` with `args`, as the command palette does.
 */
export interface PanelItemDef {
  /** What its uses are counted as (⌘K's order): `annotation:text`, `audio:fade-in`. */
  id: string;
  label: string;
  /** Its tooltip. */
  title: string;
  command: string;
  args: Record<string, unknown>;
  /** Clips with any of these traits take it; none: it is added on its own, as an annotation. */
  traits?: string[];
  /** Seconds it lasts, dropped on a track. */
  seconds?: number;
}

/** A clip `edit.addAnnotation` adds by its preset's name: an Annotations panel item's. */
export interface AnnotationDef {
  type: string;
  /** Its undo step. */
  title: string;
  props: Record<string, unknown>;
  effects?: { type: string; params: Record<string, unknown> }[];
}

/** What an AI worker is given: the open project as it is now, and ways to change it live. */
export interface AiWorkerEnv extends Pick<TaskEnv, "progress" | "secret" | "saveSecret"> {
  /** The document now; a new one after each change. */
  project: () => Project;
  /** A query's answer now (one that takes no time). */
  query: (id: string, args?: unknown) => unknown;
  /**
   * What `make` changes with `run` (commands and actions), as one undo step by the worker, all or nothing if it throws.
   * The user's selection and open tabs are left alone: an action's own editor steps aren't run.
   */
  edit: <T>(label: string, make: (run: (command: string, args?: unknown) => unknown) => T) => T;
  /** Makes an analysis of a medium (`transcript`), or waits for the one under way; throws why it can't, for the user. */
  analyze: (key: string, asset: string) => Promise<void>;
  /** What the user attached to a comment. */
  files: (comment: string) => Promise<AttachedFile[]>;
  /** Runs an action that works in the background, and waits for it. */
  finish: (action: string, args: unknown) => Promise<void>;
}

/** A file attached to a comment, as an AI reads it: a text file's text, or an image, shrunk if large; `path` is its copy in the project. */
export type AttachedFile = { name: string; path: string } & ({ text: string } | { image: Uint8Array; mime: string });

/**
 * An AI of the feature's own that does the user's comments on the open project (Ask AI, Send to AI), beside the AI
 * apps core starts. It marks each comment it does done (`comment.done`); its answer says why for those it left.
 */
export interface AiWorkerDef {
  id: string;
  /** As the user reads it. */
  name: string;
  /** Whether it can be used now (someone is signed in). */
  ready: (env: Pick<TaskEnv, "secret">) => Promise<boolean>;
  run: (comments: Comment[], env: AiWorkerEnv) => Promise<{ left: string[] }>;
}

/** `(doc) → doc` for one feature's data, from `version - 1` to `version`. Pure. */
export interface Migration {
  version: number;
  migrate: (doc: unknown) => unknown;
}

/**
 * Everything user-visible is a feature (PLAN §6). Fields for importers,
 * inspector and panels join the contract in the phases that need them.
 */
export interface Feature {
  id: string;
  /** Data version; `Project.features[id]` is migrated up to this. */
  version: number;
  clipTypes?: ClipTypeDef[];
  props?: PropGroupDef[];
  effects?: EffectDef[];
  passes?: RenderPassDef[];
  analyzers?: AnalyzerDef[];
  jobAnalyzers?: JobAnalyzerDef[];
  resources?: ResourceDef[];
  preferences?: PreferenceDef[];
  secrets?: SecretDef[];
  importers?: MediaImporterDef[];
  evaluate?: EvaluateHook;
  camtasia?: CamtasiaMapper;
  commands?: CommandDef[];
  queries?: QueryDef[];
  actions?: ActionDef[];
  exportFiles?: ExportFileDef[];
  aiWorkers?: AiWorkerDef[];
  /** The feature's items in the Annotations and Audio Effects panels. */
  panelItems?: PanelItemDef[];
  /** Annotations by preset name, as the Annotations panel adds them. */
  annotations?: Record<string, AnnotationDef>;
  /** Editor commands keeping the feature's own state in `session.features[<feature id>]`. */
  sessionCommands?: SessionCommandDef[];
  /** What it learned of the user's habits in a format from their decisions (`Memory`), for Settings › Memory and agents. */
  habits?: (decisions: Decision[], format: Format) => HabitInfo[];
  /**
   * Panels of its own with Cancel and Apply (Remove Silences, Clean Audio): whether one is open, the session
   * command its Cancel (⎋) runs, and the actions its Apply (↩) and Apply All (⇧↩) run (`reviews.*`).
   */
  panels?: { open: (s: Session) => boolean; cancel: string; apply: { action: string; args?: object }; applyAll?: { action: string; args?: object } }[];
  /**
   * What of that state is kept with the project (its `editor.json`, never an undo step), restored when it is
   * opened; undefined keeps nothing. The safe areas shown are; a review isn't.
   */
  sessionSaved?: (state: unknown) => unknown;
  migrations?: Migration[];
  /**
   * Runs at the end of every transaction that changed something, before
   * validation, to keep the feature's invariants (magnetic tracks have no
   * gaps); its changes are part of the same undo step.
   */
  normalize?: (doc: Draft<Project>, ctx: CommandContext) => void;
  /**
   * Timeline time (ticks) a cut must not take as a sliver of a clip: the words said there. A short piece a cut
   * would leave that holds one is widened instead, back into the cut beside it.
   */
  keepWhole?: (doc: Project, registry: FeatureRegistry, data: CommandContext["data"]) => [Ticks, Ticks][];
  /**
   * Job analyzers media must have for what the project asks of the feature, beyond effects' `needs` (captions drawn
   * behind the person on camera need its matte): started as those are, after each edit and before an export.
   */
  needs?: (doc: Project) => { asset: string; analyzer: string }[];
}

export function defineFeature(feature: Feature): Feature {
  return feature;
}

export function defineQuery<A>(def: QueryDef<A>): QueryDef<A> {
  return def;
}

export function defineAction<A>(def: ActionDef<A>): ActionDef<A> {
  return def;
}

export function defineCommand<A, R = unknown>(def: CommandDef<A, R>): CommandDef<A, R> {
  return def;
}
