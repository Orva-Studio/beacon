import type { AppSettings, AttachedFile, CommandResult, EffectPreset, Keys, MemoryChange, MemoryState, PanelItemDef, Patch, Session, SettingsChange, SettingsPatch, ShortcutInfo, UiDialog, VideoEncoding } from "@beacon/model";
import type { RecorderDevices, RecorderLevel, RecorderPreviewEvent, RecorderSources, SyncResult } from "@beacon/media";
import type { OverlayEntry } from "@beacon/features";

export type { CommandResult, Session };

/** An open project; the path of its `.beproj` folder. */
export type ProjectHandle = string;

export interface NewProjectOptions {
  /** The `.beproj` folder to create; must not exist yet. */
  path: string;
  settings?: SettingsChange;
  /** Start from a Camtasia project (read only; never written). */
  cmproj?: string;
  /** A standalone project: media is copied into its `media` folder as it is imported (a Camtasia project's too). */
  standalone?: boolean;
}

export interface FrameOptions {
  /** Output width in pixels; height follows the canvas aspect. Defaults to the canvas width. */
  width?: number;
}

/** What the Media Bin's preview shows: images have no transport. */
export interface AssetPreview {
  kind: "video" | "audio" | "image";
  /** Seconds; 0 for images. */
  duration: number;
  width: number;
  height: number;
  fps: number;
}

export interface Image {
  png: Uint8Array;
  width: number;
  height: number;
}

export interface SheetOptions {
  from: number;
  to: number;
  /** Frames on the sheet, evenly spaced over [from, to]; at most 100. */
  count: number;
  columns?: number;
  /** Width of each cell in pixels. */
  width?: number;
  /** Pixels between cells (4); 0 for a strip played frame by frame. */
  gap?: number;
}

/** Export options: codec, data rates, keyframes, profile, frame rate, size, audio. */
export interface ExportOptions extends VideoEncoding {
  /** A `.mp4`, `.mov`, `.gif` or `.webm` path (`.wav`, `.m4a`, `.mp3`: the sound alone; `.png`, `.jpg`, `.webp`: one frame), or a directory ending in `/` for PNG frames. */
  output: string;
  /** Replace an existing file (or a non-empty frames folder). */
  overwrite?: boolean;
  /** Timeline seconds; defaults to the whole project, or with `clips` their span. */
  from?: number;
  to?: number;
  /** A picture's frame, timeline seconds; default the middle of `from`–`to` (with `clips`, of their span). */
  at?: number;
  /** Only these timeline clips (an export of the selection): the others are left out of the picture and the sound. */
  clips?: string[];
  /** Files features write beside a video from the same range, by id (`captions`: the captions as .srt); none unless named. */
  files?: string[];
  /** The whole video played faster, 1 to 2 (1.2 for a Short): the timeline sampled faster at the same frame rate, the sound's pitch kept. The project isn't changed. */
  speed?: number;
}

export interface ImportOptions {
  /** Timeline seconds to place the media at; defaults to the end of the timeline. */
  at?: number;
  /** A timeline track to put them on, as a drop does (the rest of a recording goes on the tracks above); refused over other media. */
  track?: string;
  /** An image's seconds on the timeline (5 without); refused for other media. */
  duration?: number;
  /** false: into the Media Bin only, no clips placed. */
  place?: boolean;
}

export interface RecordOptions {
  /** What to record; by default the main display, the default microphone and the system audio. */
  sources?: RecorderSources;
  /** The take's name (its `.brec` folder in the project's `recordings`); by default the date and time. */
  name?: string;
  /** Gets the take's camera frames and audio levels while it records, for the app's recording panel. */
  monitor?: (e: RecorderPreviewEvent) => void;
  /**
   * Voice narration: the timeline plays in the app from the playhead (or through the in/out range) while only the
   * microphone records; stopping, or the end of the range, places the take on a new track under what was playing.
   * With nothing after the playhead to play, it records there until stopped.
   * `hear`: play the timeline's sound too (off by default, so speakers don't bleed into the take).
   */
  narrate?: { hear?: boolean };
}

export interface RecordStopOptions extends ImportOptions {
  /** Throw the take away: nothing is imported and its folder is deleted. */
  discard?: boolean;
}

/** What stopping a take imported (nothing, when discarded); a narration's clip is on a track of its own. */
/** `problems`: what the recorder couldn't save ("microphone: …"), as it said when the take stopped. */
export type RecordResult = ImportResult & { take: string; duration: number; discarded?: boolean; problems?: string[] };

export interface RecordStatus {
  recording: boolean;
  /** The take's folder, the project it imports into, and seconds recorded. */
  take?: string;
  project?: ProjectHandle;
  elapsed?: number;
  /** Whether the take is a narration, and the timeline span it plays (seconds). */
  narration?: { from: number; until: number; hear: boolean };
  /** The last narration that ended by itself (its range or the timeline ran out, or playback was paused): what it imported. */
  last?: RecordResult;
}

export type { RecorderDevices, RecorderLevel, RecorderPreviewEvent, RecorderSources, SyncResult };

export interface ImportResult {
  assets: string[];
  clips: string[];
  /** Background analysis started for the new assets (e.g. transcripts). */
  jobs: string[];
  /** Resources an analysis waits for (`resources`), not downloaded yet: ask the user before `fetchResource`. */
  needs?: string[];
}

/** A file an analysis needs that isn't shipped with Beacon (the speech model for transcripts). */
export interface ResourceInfo {
  id: string;
  title: string;
  description: string;
  /** Download size. */
  bytes: number;
  present: boolean;
  /** Its download, while one runs. */
  job?: string;
  /** Offered once when the app opens. */
  atLaunch?: boolean;
  /** Why this computer doesn't need it. */
  needless?: string;
}

/** An app-wide choice (the transcriber), as Settings and agents see it. */
export interface PreferenceInfo {
  id: string;
  title: string;
  description: string;
  value: string;
  options: {
    id: string;
    title: string;
    description: string;
    /** A secret it needs (an API key) and whether it is set: the user sets it in Settings, never an agent. */
    secret?: { id: string; title: string; set: boolean };
    /** It needs the internet. */
    online?: boolean;
  }[];
  /** A number in this range instead of one of `options`. */
  range?: { min: number; max: number };
}

export type JobState = "running" | "done" | "failed";

export interface SecretInfo {
  id: string;
  /** As Settings shows it ("OpenAI API key"). */
  title: string;
  set: boolean;
}

export interface JobInfo {
  id: string;
  kind: string;
  label: string;
  state: JobState;
  /** 0–1. */
  progress: number;
  /** What it is doing now, when it goes through stages ("Uploading", "Downloading"). */
  stage?: string;
  result?: unknown;
  error?: string;
  /** Seconds since the job started. */
  elapsed: number;
  /** The asset an analysis job is for. */
  asset?: string;
}

export interface Job {
  id: string;
  done: Promise<unknown>;
}

/** Who an agent's MCP server is: its process, working folder, and the Send to AI run it was started for. */
export interface AgentSessionInfo {
  pid: number;
  cwd: string;
  run?: string;
}

export interface AiTargets {
  /** The AIs Beacon can start a run of: Beacon Cloud when signed in, then the AI apps installed; `resumable`: a run can be opened again in Terminal. */
  apps: { id: string; name: string; resumable: boolean; command?: string }[];
  /** The one the user set in Settings › AI, or ran comments with last (`sendToAi`). */
  chosen?: AppSettings["sendToAi"];
}

export type { UiDialog } from "@beacon/model";

export interface CommandInfo {
  id: string;
  description: string;
  /** JSON Schema of the args. */
  args: Record<string, unknown>;
  feature: string;
  /** An editor action that only runs this command on the selection (an agent calls the command). */
  duplicates?: string;
}

export interface QueryInfo extends CommandInfo {
  resource?: { uri: string; name: string; mimeType: string };
  summary?: boolean;
}

/** What clips can hold: for agents' reference and generated UI. */
export interface SchemaInfo {
  /** `nested`: the prop group holding the clip type's own tracks (groups, stitched media), if any. */
  clipTypes: {
    id: string;
    description: string;
    traits: string[];
    props: string[];
    effects: string[];
    nested?: string;
    /** Its properties panel tabs, in order (from its groups'). */
    tabs: { id: string; title: string; icon: string }[];
    retimes?: boolean;
  }[];
  /** `defaults`: what a clip without its own values has. */
  props: { id: string; description: string; animatable: string[]; schema: Record<string, unknown>; defaults: Record<string, unknown> }[];
  effects: { id: string; title: string; description: string; traits: string[]; hidden?: boolean; schema: Record<string, unknown>; presets?: EffectPreset[]; importFile?: { label: string; extensions: string[]; query: string; keep?: string }; tune?: { label: string; title: string; action: string }; choices?: Record<string, Record<string, { label: string; art?: string }>>; needs?: string[]; preparing?: string; turnsCamera?: number }[];
  /** The Annotations and Audio Effects panels' items (Visual Effects lists `effects`). */
  panelItems: PanelItemDef[];
}

/** A project's undo steps and who made each: oldest first, and redo's in the order it would redo them. */
export interface HistorySteps {
  undo: { label: string; author?: string }[];
  redo: { label: string; author?: string }[];
}

export interface RunOptions {
  dryRun?: boolean;
  label?: string;
  /** Changes run with the same key in a row are one undo step: the steps of a drag. */
  coalesce?: string;
}

/** One command of a transaction. */
export interface TransactionStep {
  command: string;
  args?: unknown;
}

/** What an agent's script did (`BeaconCore.script`): what it returned, its log, and its changes, one undo step. */
export interface ScriptResult {
  value: unknown;
  logs: string[];
  diff: string[];
  label: string;
  dryRun: boolean;
  /** Whether it changed the project (an undo step was made, unless a dry run). */
  changed: boolean;
}

/** What the editor window shows: a screenshot (when the app is open) and its state. */
export interface Snapshot {
  image?: Image;
  session: Session;
  /** Plain-text description: playhead, selection, visible range, panels. */
  description: string;
}

export type CoreEvent =
  | { kind: "apply" | "undo" | "redo"; label: string; patches: Patch[] }
  | { kind: "job"; job: JobInfo }
  | { kind: "saved"; path: string }
  /** An analysis of new media waits for a resource that isn't downloaded: ask the user. */
  | { kind: "needs"; resource: ResourceInfo }
  /** A panel item was used (app-wide): the items by use, most first. */
  | { kind: "usage"; items: string[] }
  /** The app's settings changed (app-wide), from Settings or an agent. */
  | { kind: "settings"; settings: AppSettings }
  /** Keyboard shortcuts changed (app-wide): every action with its keys. */
  | { kind: "shortcuts"; shortcuts: ShortcutInfo[] }
  | { kind: "memory"; memory: MemoryState }
  /** A preference changed (the transcriber); analyses it decides start again where they have no result for it. */
  | { kind: "preference"; id: string; value: string }
  /** Media being prepared for the editor (proxies, waveforms): each asset's progress 0-1; empty when nothing is left. */
  | { kind: "preparing"; assets: Record<string, number> }
  /** An asset's background analysis was stored or deleted. */
  | { kind: "derived"; asset: string; key: string; present: boolean }
  /** A narration ended (stopped, or it reached the end of its range) and was placed, or was discarded. */
  | { kind: "narrated"; result: RecordResult }
  /** Files being imported: `reading` while they are probed (before their media exist), then `done` with the media made, or `failed`. */
  | { kind: "importing"; id: string; files: string[]; state: "reading" | "done" | "failed"; assets?: string[]; error?: string; agent?: boolean }
  /** What an agent working on the project is doing now, in a few words (each of its calls, or its `status`). */
  | { kind: "agentStatus"; agent: string; text: string }
  /** Something went wrong outside any call, e.g. the save after a drag: show it, the caller has already returned. */
  | { kind: "error"; message: string }
  /** Only the keys that changed (a playback tick sends the playhead, not the clipboard); merge them into the last session. */
  | { kind: "session"; changes: Partial<Session>; changed: (keyof Session)[] };

/** What concerns the whole app, from any project or none: panel items' use, settings, keys, a preference, and every job. */
export type AppEvent = Extract<CoreEvent, { kind: "usage" | "agent" | "settings" | "shortcuts" | "memory" | "preference" | "job" }>;

/** Everything an agent or the app can do (PLAN §7.1). */
export interface BeaconCore {
  open(path: string): Promise<ProjectHandle>;
  create(opts: NewProjectOptions): Promise<ProjectHandle>;
  save(h: ProjectHandle): Promise<void>;
  /**
   * Save As: a copy of the project as it is now at `path` (a new `.beproj` folder), with the recordings and media
   * kept inside it; standalone (by default, as the project is), media from outside is copied into its `media`
   * folder too. The project stays open as it was; returns the copy's path, to `open`.
   */
  saveAs(h: ProjectHandle, path: string, opts?: { standalone?: boolean }): Promise<string>;
  /** Show in Finder: the project's folder, or `path` (a file in it, a motion graphic's page), selected in a Finder window. */
  reveal(h: ProjectHandle, path?: string): Promise<void>;
  close(h: ProjectHandle): Promise<void>;
  run(h: ProjectHandle, command: string, args: unknown, opts?: RunOptions): Promise<CommandResult>;
  transaction(h: ProjectHandle, label: string, steps: TransactionStep[], opts?: { dryRun?: boolean }): Promise<CommandResult>;
  /**
   * Tells the project's window what the calling agent is doing now (a few words); nothing without a window. `session`
   * (its MCP server's process and working folder) lists it among the sessions Send to AI offers.
   */
  agentStatus(h: ProjectHandle, text: string, session?: AgentSessionInfo): Promise<void>;
  /** Send to AI's choices: open sessions that have worked on this project, newest first, and the AI apps Beacon can start a run of. */
  aiTargets(h?: ProjectHandle): Promise<AiTargets>;
  /** What the user attached to a comment: text as it is, images as a model takes them. */
  commentFiles(h: ProjectHandle, comment: string): Promise<AttachedFile[]>;
  /** Starts a run of an AI app (`aiTargets().apps`) on these comments, with Beacon's tools only: a job in the Tasks list. */
  aiRun(h: ProjectHandle, app: string, comments: string[]): Promise<Job>;
  /** Opens a run's session again in Terminal (`aiTargets().apps[].resumable`), to carry on talking to it. */
  aiResume(job: string): Promise<void>;
  /** Runs an agent's JavaScript against the project in a sandbox (`script.ts`): its edits one undo step, all or nothing. */
  script(h: ProjectHandle, code: string, opts?: { label?: string; dryRun?: boolean; seconds?: number }): Promise<ScriptResult>;
  /** Undoes the caller's own last step: the user's, skipping the agents' (refused when someone else's later step changed the same thing), or an agent's own. */
  undo(h: ProjectHandle): Promise<string | undefined>;
  /** Edit › Undo Agents' Last Change: the newest step any agent made. */
  undoAgents(h: ProjectHandle): Promise<string | undefined>;
  redo(h: ProjectHandle): Promise<string | undefined>;
  /** Labels oldest first; `steps` with who made each (`author`, an agent's name; none, the user). */
  history(h: ProjectHandle): Promise<{ undo: string[]; redo: string[]; steps: HistorySteps }>;
  query(h: ProjectHandle, name: string, args?: unknown): Promise<unknown>;
  /** The canvas at a timeline time in seconds. */
  frame(h: ProjectHandle, time: number, opts?: FrameOptions): Promise<Image>;
  /**
   * Snapshot: the canvas at a timeline time (default: the
   * playhead) saved as a PNG in the project's `media` folder (or an existing
   * `folder`, checked as other writes are) and added to the Media Bin, as one undo step.
   */
  captureFrame(h: ProjectHandle, time?: number, opts?: { folder?: string }): Promise<{ asset: string; path: string }>;
  /** A contact sheet of frames across a range; `times` are the frames shown, in timeline seconds. */
  sheet(h: ProjectHandle, opts: SheetOptions): Promise<Image & { times: number[] }>;
  export(h: ProjectHandle, opts: ExportOptions): Promise<Job>;
  import(h: ProjectHandle, files: string[], opts?: ImportOptions): Promise<ImportResult>;
  /** Runs a background analyzer (e.g. "transcript") for an asset, or returns its running job. */
  analyze(h: ProjectHandle, key: string, assetId: string): Promise<Job>;
  /** Deletes an asset's background analysis and the files it made (e.g. a proxy); false if there was none. Preview analyses run again when the project is next shown. */
  forget(h: ProjectHandle, key: string, assetId: string): Promise<boolean>;
  /** Media whose file is no longer where the project says (moved, renamed or deleted): their asset ids. */
  missing(h: ProjectHandle): Promise<string[]>;
  /** Points media at a moved file (Locate…), refused unless it is the same kind of media with the same streams and length; one undo step. */
  relink(h: ProjectHandle, assetId: string, path: string): Promise<void>;
  /** Replace Media…: an imported video, image or audio file swapped for another of the same kind; its clips keep their places, shortened where it ends sooner. Not recordings. One undo step; the new file's analyses start as an import's do. */
  replace(h: ProjectHandle, assetId: string, path: string): Promise<{ jobs: string[]; needs?: string[] }>;
  /** Bytes on disk of a background analyzer's results across every project (e.g. "proxy": every proxy video). */
  analysisSize(key: string): Promise<number>;
  /** Deletes a background analyzer's results for every project; returns the bytes freed. Preview analyses run again when a project is next shown. */
  forgetAll(key: string): Promise<number>;
  /** Resources analyses need (the speech model), and whether each is downloaded. */
  resources(): Promise<ResourceInfo[]>;
  /** App-wide choices (the transcriber), kept across projects and launches. */
  preferences(): Promise<PreferenceInfo[]>;
  /** The API keys features use, and whether each is saved (never their values). */
  secrets(): Promise<SecretInfo[]>;
  /**
   * Changes one for every project. Transcripts are kept per transcriber: open projects' media without one by
   * the new choice gets one (or waits for a resource, as an import does). Refused for an option whose secret
   * (an API key) isn't set.
   */
  setPreference(id: string, value: string): Promise<void>;
  /**
   * Saves a transition recipe for every project (the Transitions panel's Yours tab), as `kind` (default `yours-` and
   * its name's slug), replacing one saved as that kind; its preview is rendered between two sample shots and returned.
   */
  defineTransition(recipe: unknown, opts?: { kind?: string }): Promise<{ kind: string; preview: Image; replaced: boolean }>;
  /** Deletes a saved transition from Yours (projects using it keep their copy); false when there was none. */
  removeTransition(kind: string): Promise<boolean>;
  /** Adds a video to the user's overlays (and its transition to Yours): how it is laid on, its peak, its preview. */
  addOverlay(file: string, opts?: { name?: string }): Promise<{ overlay: OverlayEntry; preview: Image }>;
  removeOverlay(id: string): Promise<boolean>;
  /**
   * Panel items by use, app-wide, most used (and most lately) first: `annotation:<preset>`, `effect:<id>`,
   * `audio:fade-in`, `ai:<tool>`. ⌘K lists them first.
   */
  recentItems(): Promise<string[]>;
  /** Counts a use of a panel item (a tile, the palette). Returns the items by use. */
  itemUsed(item: string): Promise<string[]>;
  /**
   * The app's settings (Settings › General and Recording), app-wide: the export colour space, which media get
   * proxies on their own and how quietly they are built, where Snapshot saves, the cameras' measured delays.
   */
  settings(): Promise<AppSettings>;
  /** Changes some of the app's settings (the others keep theirs; `snapshotFolder: null` unsets it); returns them all. */
  setSettings(patch: SettingsPatch): Promise<AppSettings>;
  /**
   * Shows a dialog in the app's window, as its menus do (Settings on a tab, Export, Export Selection, New Project,
   * Record), or closes the open one (null): for an agent to see what a person would. Only with the app open.
   */
  uiOpen(h: ProjectHandle, dialog: UiDialog | null, tab?: string): Promise<void>;
  /**
   * Every action of the editor's menus, keys and command palette (`keymaps/actions.json`) with its keys: the
   * defaults (`keymaps/default.json`) with the user's changes merged over them, app-wide.
   */
  shortcuts(): Promise<ShortcutInfo[]>;
  /** Gives an action these keys (none: no shortcut). A key another action has is refused unless `replace` moves it here. Returns the list. */
  shortcutSet(action: string, keys: Keys[], replace?: boolean): Promise<ShortcutInfo[]>;
  /** Puts an action's keys back to the defaults, or every action's. Returns the list. */
  shortcutReset(action?: string): Promise<ShortcutInfo[]>;
  /**
   * Settings › Memory, app-wide: the user's habits in their own words (`sentences`; `proposals` an agent made,
   * waiting for them), what Beacon learned from their review decisions per format (`habits`), and whether it learns.
   */
  memory(): Promise<MemoryState>;
  /** Adds, edits or removes a sentence, proposes one (an agent's only change), accepts or dismisses a proposal, turns learning on or off, or forgets a habit's decisions. Returns the memory. */
  memoryChange(change: MemoryChange): Promise<MemoryState>;
  /**
   * Downloads a resource as a job (only once the user has agreed: it can be large); analyses waiting for it
   * start when it is done. Returns the running download if there is one.
   */
  fetchResource(id: string): Promise<Job>;
  job(id: string): Promise<JobInfo>;
  jobs(): Promise<JobInfo[]>;
  /** Stops a running job (an export, an analysis): it fails as "cancelled". */
  cancelJob(id: string): Promise<void>;
  commands(): CommandInfo[];
  queries(): QueryInfo[];
  schema(): SchemaInfo;
  /** Editor state: playhead, selection, range, timeline view, panels. */
  session(h: ProjectHandle): Promise<Session>;
  /** The app window and its state; without the app, the state and no image. */
  snapshot(h: ProjectHandle): Promise<Snapshot>;
  /** The registered summary query's text: what an agent sees on opening a project. */
  summary(h: ProjectHandle): Promise<string>;
  /**
   * Throws unless `path` is safe to write: not one of the project's media
   * files, not inside a `.cmproj` or `.beproj`, and not existing unless `overwrite`.
   */
  checkOutput(h: ProjectHandle, path: string, opts?: { overwrite?: boolean }): Promise<void>;
  /** Permissions, displays, cameras and microphones the recorder can use. */
  recorderDevices(): Promise<RecorderDevices>;
  /** Whether Screen Recording is allowed now, even when it was turned on after Beacon started. */
  recorderScreenAllowed(): Promise<boolean>;
  /** Asks macOS for the camera or microphone permission; the status after. */
  recorderAccess(kind: "camera" | "microphone"): Promise<string>;
  /** The Record dialog's preview of the sources, sent to `fn` until called again; with none, it stops. Only in the app. */
  recorderPreview(sources: RecorderSources, fn?: (e: RecorderPreviewEvent) => void): Promise<void>;
  /** Makes `output` (from `recorderDevices`) the Mac's sound output; the one it replaced. */
  recorderSetOutput(output: string): Promise<string | undefined>;
  /** Starts recording a take into the project's `recordings` folder; one take at a time. Resolves once every source is delivering. */
  recordStart(h: ProjectHandle, opts?: RecordOptions): Promise<{ take: string }>;
  recordStatus(): Promise<RecordStatus>;
  /**
   * A sync check (docs/formats/brec.md): records the screen, system audio, camera and microphone into the cache
   * while `show` flashes the screen white and beeps, then measures how late the camera is behind the microphone.
   * Only in the app, which does the flashing.
   */
  recordSyncCheck(sources: RecorderSources, show: () => Promise<void>): Promise<SyncResult>;
  /**
   * Stops the take and imports it into the project it was started for (at the end, or as `opts` says); a narration
   * goes on a new track where it began, lined up with what was heard. One undo step.
   */
  recordStop(opts?: RecordStopOptions): Promise<RecordResult>;
  /** A project's changes; app-wide ones (panel items' use, settings, keys, preferences, jobs) come through `watchApp`. */
  watch(h: ProjectHandle, fn: (e: CoreEvent) => void): () => void;
  /** App-wide changes and every job's progress, whichever project started it, or none (a download), and after it is closed. */
  watchApp(fn: (e: AppEvent) => void): () => void;
}

