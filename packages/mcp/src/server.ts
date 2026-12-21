import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { asAuthor, formatIssues, fpsRational, jsonSchemaOf, KeysSchema, SETTINGS_TABS, SettingsPatchSchema, UI_DIALOGS, VideoEncodingSchema, type CommandInfo, type CommandResult, type Image, type BeaconCore, type ProjectHandle } from "@beacon/core";
import { DOCS, INSTRUCTIONS, WORKFLOWS, type Workflow } from "./docs";
import { RecipeSchema, YOURS_PREF, yoursOf } from "@beacon/features";

type Content = CallToolResult["content"];

interface ToolDef {
  description: string;
  schema: z.ZodType;
  run: (args: any) => Promise<Content | unknown>;
}

/** Claude's API allows only `[a-zA-Z0-9_-]` in tool names. */
const toolName = (id: string) => id.replaceAll(".", "_");

/** Replies made as MCP content: anything else a tool returns is data, sent as JSON (a list of clips has `type` too). */
const made = new WeakSet<object>();
const content = (c: Content): Content => (made.add(c), c);
const text = (t: string): Content => content([{ type: "text", text: t }]);

function image(img: Image, caption: string): Content {
  return content([
    { type: "image", data: Buffer.from(img.png).toString("base64"), mimeType: "image/png" },
    { type: "text", text: caption },
  ]);
}

/** Characters of an attached text given at once: under what an agent takes from one call. */
const FILE_PART = 40_000;
const MAX_DIFF = 40;
const MAX_IDS = 20;

/** A command making many clips (captions, a split of every track) needn't list every id: timeline_clips does. */
function capIds(v: unknown): unknown {
  if (!Array.isArray(v) || v.length <= MAX_IDS || !v.every((x) => typeof x === "string")) return v;
  return [...v.slice(0, MAX_IDS), `... ${v.length - MAX_IDS} more: timeline_clips lists them`];
}

function commandReply(r: CommandResult): string {
  const diff = r.diff.length > MAX_DIFF ? [...r.diff.slice(0, MAX_DIFF), `... ${r.diff.length - MAX_DIFF} more changes`] : r.diff;
  const result = capIds(r.results.length === 1 ? r.results[0] : r.results);
  return JSON.stringify({
    ...(result === undefined ? {} : { result }),
    [r.dryRun ? "wouldChange" : "changed"]: diff.length ? diff : "nothing",
    ...(r.dryRun ? { dryRun: true } : { undo: r.label }),
  });
}

/** Loaded with the server instead of found through tool search: what nearly every task starts with. */
const CORE_TOOLS = new Set([
  "project_open", "project_describe", "timeline_clips", "transcript_get", "transaction", "script", "status",
  "frame_at", "frames_sheet", "timeline_rippleDelete", "transcript_cut", "asset_place", "memory_list", "track_tidy",
]);

/**
 * Replies read whole, not saved to a file the agent must read back (Claude Code's default past 50,000 characters): a
 * long video's transcript, its clips.
 */
const LARGE_RESULTS = new Set(["transcript_get", "timeline_clips", "project_describe", "project_open", "script"]);
const LARGE_CHARS = 200_000;

/** The few names closest to a mistyped one, for an error that offers them. */
function nearest(name: string, names: Iterable<string>, n = 3): string[] {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      row = next;
    }
    return row[b.length]!;
  };
  const lower = name.toLowerCase();
  return [...names]
    .map((x) => ({ x, d: distance(lower, x.toLowerCase()) - (x.toLowerCase().includes(lower) || lower.includes(x.toLowerCase()) ? 3 : 0) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .map((c) => c.x);
}

/** Tools that say nothing in the app's window: the status line itself, and waiting. */
const QUIET = new Set(["status", "project_open", "project_create", "job_status"]);

/** What a call is doing, for the app's window: its own words where the tool has some, else the start of its description. */
const DOING: Record<string, string> = {
  transcript_get: "Reading the transcript",
  timeline_clips: "Reading the timeline",
  project_describe: "Reading the project",
  frame_at: "Looking at a frame",
  frames_sheet: "Looking at frames",
  ui_snapshot: "Looking at the editor",
  memory_list: "Reading your editing habits",
  transaction: "Editing",
  script: "Editing",
  export_start: "Starting an export",
  transition_define: "Designing a transition",
};
function doing(name: string, description: string): string {
  if (DOING[name]) return DOING[name];
  const first = description.split(/[.:;(]|, (?:or|and|else|with)\b/)[0]!.trim();
  return first.length > 60 ? `${first.slice(0, 57).trimEnd()}…` : first;
}

const Seconds = z.number().nonnegative();
const RunFlags = { dryRun: z.boolean().optional().describe("Return the change without applying it"), label: z.string().optional().describe("Undo history label") };

export interface ServerOptions {
  /** The open app's core for a project it holds, so edits go live; local otherwise. */
  appCore?: (project: string) => Promise<BeaconCore | undefined>;
  /** The projects open in running Beacon apps (`project_open` without a path). */
  appProjects?: () => Promise<string[]>;
  /** The Send to AI run this server was started for (`mcp --ai-run <id>`): its calls are that run's progress. */
  aiRun?: string;
}

/**
 * The `beacon-mcp` server (PLAN §7): every registered command and query
 * becomes a tool, beside project, media, frame, export and job tools.
 */
export function createServer(local: BeaconCore, version: string, opts: ServerOptions = {}): Server & { letGo(path: string): Promise<void> } {
  const session = { pid: process.pid, cwd: process.cwd(), ...(opts.aiRun ? { run: opts.aiRun } : {}) };
  /** The core holding the session's project: local, or the open app's. */
  let core = local;
  let current: ProjectHandle | undefined;
  /** The project let go for the app (`letGo`), which the next tool call joins there. */
  let handedOver: string | undefined;
  const project = () => {
    if (!current) throw new Error("no project open: call project_open (with no path, it connects to the project open in the Beacon app) or project_create first");
    return current;
  };

  // The new project is open before the old one closes, so a failed open leaves the session as it was.
  const switchTo = async (h: ProjectHandle, next: BeaconCore) => {
    if (current && (current !== h || next !== core)) {
      // A closed app can't detach us; that must not block opening something else.
      await core.close(current).catch((e: unknown) => {
        if (core === local) throw e;
      });
    }
    // Each project_open on an app project connects anew; the old connection is done with.
    if (core !== local && core !== next) (core as { disconnect?: () => void }).disconnect?.();
    current = h;
    core = next;
    // Another project chosen since letting one go: the next call mustn't join the one let go.
    handedOver = undefined;
  };
  const save = async (path: string, data: Uint8Array, overwrite: boolean) => {
    const p = expandHome(path);
    await core.checkOutput(project(), p, { overwrite });
    mkdirSync(dirname(p), { recursive: true });
    await Bun.write(p, data);
    return p;
  };
  const Save = {
    save: z.string().optional().describe("Also write the PNG to this path"),
    overwrite: z.boolean().default(false).describe("Replace an existing file at `save`"),
  };

  const commands = local.commands().filter((c) => !c.duplicates);
  /** Editor keys that only run a command on the selection: the agent is pointed at that command. */
  const duplicates = new Map(local.commands().flatMap((c) => (c.duplicates ? [[toolName(c.id), toolName(c.duplicates)] as const] : [])));
  const commandIds = new Set(commands.map((c) => c.id));
  const commandOfTool = new Map(commands.map((c) => [toolName(c.id), c.id]));
  const tools = new Map<string, ToolDef>();
  const add = (name: string, def: ToolDef) => tools.set(name, def);

  add("project_create", {
    description: "Create a new Beacon project (a .beproj folder) and make it the session's project. Optionally start from a Camtasia .cmproj (read only)",
    schema: z.strictObject({
      path: z.string().describe("New folder ending in .beproj"),
      cmproj: z.string().optional(),
      width: z.int().positive().optional(),
      height: z.int().positive().optional(),
      fps: z.int().positive().optional(),
      standalone: z.boolean().optional().describe("Copy media into the project's media folder as it is imported (a .cmproj's media too), so the project can be moved or shared whole"),
    }),
    async run({ path, cmproj, width, height, fps, standalone }) {
      const settings = { ...(width ? { width } : {}), ...(height ? { height } : {}), ...(fps ? { fps: fpsRational(fps) } : {}) };
      const h = await local.create({ path: expandHome(path), cmproj: cmproj && expandHome(cmproj), settings, ...(standalone ? { standalone } : {}) });
      await switchTo(h, local);
      return text(`created ${h}\n\n${await core.summary(h)}`);
    },
  });
  /** The project in the app's frontmost window (listed first), and the others open. */
  const appProject = async () => {
    const [first, ...others] = (await opts.appProjects?.()) ?? [];
    if (!first) throw new Error("the Beacon app isn't running or has no project open: give project_open a path");
    return { path: first, others };
  };
  /** The user's editing habits in their words, read before editing for them: given at open, saving a call. */
  const habits = async () => {
    try {
      const m = (await core.memory()) as { sentences?: { text: string; format?: string }[] };
      const lines = (m.sentences ?? []).map((x) => `- ${x.text}${x.format ? ` (${x.format === "short" ? "Shorts" : "long videos"})` : ""}`);
      return lines.length ? `\n\nHow the user edits (memory; edit their way):\n${lines.join("\n")}` : "";
    } catch {
      return "";
    }
  };
  add("project_open", {
    description:
      "Open an existing .beproj project as the session's project. If the Beacon app has it open, the session connects to the app: edits appear on its timeline live and share its undo history. Without `path`, the project in the app's front window. Replies with the project's summary and the user's editing habits (memory), so neither needs a call of its own",
    schema: z.strictObject({ path: z.string().optional().describe("A .beproj folder; omitted: the one open in the Beacon app") }),
    async run({ path }) {
      const chosen = path ? { path: expandHome(path), others: [] } : await appProject();
      const app = await opts.appCore?.(chosen.path);
      const next = app ?? local;
      const h = await next.open(chosen.path);
      await switchTo(h, next);
      const others = chosen.others.length ? `the project in the app's front window; also open: ${chosen.others.join(", ")} (project_open with its path for one of those)\n` : "";
      return text(`${others}${app ? "connected to the open Beacon app; changes show there live\n\n" : ""}${await core.summary(h)}${await habits()}`);
    },
  });
  add("project_save", {
    description: "Save the project now (changes are also saved after every command)",
    schema: z.strictObject({}),
    run: async () => (await core.save(project()), text("saved")),
  });
  add("project_saveAs", {
    description:
      "Save As: copy the project as it is now to a new .beproj folder, with its recordings and the media kept inside it, and make the copy the session's project (opened by this session; an app showing the original keeps showing it). `standalone` (default: as the project is) also copies media from elsewhere into the copy's media folder, so it can be moved or shared whole",
    schema: z.strictObject({ path: z.string().describe("New folder ending in .beproj"), standalone: z.boolean().optional() }),
    async run({ path, standalone }) {
      const to = await core.saveAs(project(), expandHome(path), standalone === undefined ? {} : { standalone });
      // Opened here, not in the app: its window stays on the original, which the user is looking at.
      const h = await local.open(to);
      await switchTo(h, local);
      return text(`saved as ${h}\n\n${await core.summary(h)}`);
    },
  });
  add("project_reveal", {
    description: "Show the project's folder in Finder (on the user's screen)",
    schema: z.strictObject({}),
    run: async () => (await core.reveal(project()), text("shown in Finder")),
  });
  add("project_undo", {
    description: "Undo your own last change (a command or transaction): never the user's or another agent's, which the user undoes with ⌘Z and Edit › Undo Agents' Last Change. Refused, saying whose, when someone else changed the same clip since",
    schema: z.strictObject({}),
    run: async () => {
      const label = await core.undo(project());
      return text(label ? `undid "${label}"` : "nothing to undo");
    },
  });
  add("project_redo", {
    description: "Redo your own change undone last",
    schema: z.strictObject({}),
    run: async () => {
      const label = await core.redo(project());
      return text(label ? `redid "${label}"` : "nothing to redo");
    },
  });
  add("project_history", {
    description: "Undo and redo history labels, oldest first; `steps` says who made each (`author`: an agent's name, yours among them; none: the user)",
    schema: z.strictObject({}),
    run: async () => core.history(project()),
  });
  add("media_import", {
    description:
      "Import media files (.trec recordings, video, images, audio) onto the timeline, at the end or at `at` seconds; with `track`, onto that track as a drop does (the rest of a recording on the tracks above; refused over other media). Several files go one after another. An image lasts 5 s unless `duration` says (images only): set it when images follow each other closely on one track, or the next is refused. A .trec becomes linked Screen, Camera and Audio clips. Starts background transcript jobs for speech; see job_status",
    schema: z.strictObject({ files: z.array(z.string()).min(1), at: Seconds.optional(), track: z.string().min(1).optional(), duration: Seconds.optional().describe("Each image's seconds on the timeline") }),
    run: async ({ files, at, track, duration }) => core.import(project(), files.map(expandHome), { at, ...(track ? { track } : {}), ...(duration !== undefined ? { duration } : {}) }),
  });
  add("media_missing", {
    description: "Media whose file is no longer where the project says (moved, renamed or deleted): their asset ids",
    schema: z.strictObject({}),
    run: async () => core.missing(project()),
  });
  add("media_relink", {
    description: "Point missing media at its file's new place; refused unless it is the same media (kind, streams, length). One undo step",
    schema: z.strictObject({ asset: z.string(), path: z.string() }),
    run: async ({ asset, path }) => core.relink(project(), asset, expandHome(path)),
  });
  add("media_replace", {
    description:
      "Replace an imported video, image or audio file with another of the same kind; its clips keep their places and settings, shortened where the new file ends sooner. Not for recordings. One undo step; returns the new file's analysis jobs",
    schema: z.strictObject({ asset: z.string(), path: z.string() }),
    run: async ({ asset, path }) => core.replace(project(), asset, expandHome(path)),
  });
  const device = z.strictObject({ id: z.string().optional().describe("A device id from recorder_devices; omitted: the default device") });
  add("recorder_devices", {
    description: "What can be recorded: the Screen Recording, Camera and Microphone permissions, and the displays, cameras and microphones with their ids",
    schema: z.strictObject({}),
    run: async () => core.recorderDevices(),
  });
  add("recorder_access", {
    description: "Ask macOS for the camera or microphone permission (it shows its prompt the first time, to the user); returns the status after",
    schema: z.strictObject({ kind: z.enum(["camera", "microphone"]) }),
    run: async ({ kind }) => core.recorderAccess(kind),
  });
  add("recorder_start", {
    description:
      "Start recording a take (a .brec folder in the project's recordings). Only with the project open in the Beacon app, which asks the user first (Record / Don't Record): refused if they don't. The screen without its cursor (Beacon draws its own), the system audio, a camera and a microphone, each optional. Default: the main display, the default microphone and the system audio. Returns once every source is delivering; recorder_stop ends it and imports it. " +
      "`narrate`: voice narration, with only a `microphone`: the app plays the timeline from the playhead (or through the in/out range) while it records, silently unless `hear`; it ends at recorder_stop, the end of the range or a pause (with nothing after the playhead, nothing plays and it records there until recorder_stop), and goes on a new Narration track where it began, lined up with what played, transcribed like an import (recorder_status's `last` says what an ending by itself imported). Needs the project open in the app",
    schema: z.strictObject({
      screen: z.strictObject({ display: z.int().optional().describe("A display id; omitted: the main display"), fps: z.int().min(1).max(60).optional() }).optional(),
      systemAudio: z.boolean().optional(),
      camera: device.optional(),
      microphone: device.optional(),
      name: z.string().min(1).optional().describe("The take's name; omitted: the date and time"),
      narrate: z.boolean().optional().describe("Voice narration over the timeline: record only the microphone while the app plays it"),
      hear: z.boolean().optional().describe("With `narrate`: play the timeline's sound too (only with headphones, or it bleeds into the take)"),
    }),
    run: async ({ name, narrate, hear, ...sources }) =>
      core.recordStart(project(), { ...(Object.keys(sources).length ? { sources } : {}), ...(name ? { name } : {}), ...(narrate ? { narrate: { hear: !!hear } } : {}) }),
  });
  add("recorder_status", {
    description: "Whether a take is being recorded, its folder and the seconds recorded",
    schema: z.strictObject({}),
    run: async () => core.recordStatus(),
  });
  add("recorder_stop", {
    description:
      "Stop the take and import it into the project it was started for: linked Screen, Camera and audio clips at `at`, else where the user's Settings › Recording says (the end of the timeline by default, the playhead, or the Media Bin only), the cursor drawn from its log at their Cursor Size; a narration on its own track where it began. `discard`: throw the take away instead. One undo step",
    schema: z.strictObject({ at: Seconds.optional(), discard: z.boolean().optional() }),
    run: async ({ at, discard }) => core.recordStop({ ...(at === undefined ? {} : { at }), ...(discard ? { discard } : {}) }),
  });
  add("transaction", {
    description:
      "Run several commands as one undo step, all or nothing: prefer it to a call per command. `commands` is a list of {command, args}, by tool name (\"clip_set\") or command id (\"clip.set\"): commands, actions (motion_add, edit_addAnnotation…) and editor commands (selection, playhead), each made on what the ones before it left. Results come back in order, with what changed per clip. For loops, or steps that need an earlier result, use `script`",
    schema: z.strictObject({
      label: z.string(),
      commands: z.array(z.strictObject({ command: z.string(), args: z.record(z.string(), z.unknown()).default({}) })).min(1),
      dryRun: z.boolean().optional(),
    }),
    async run({ label, commands, dryRun }) {
      const steps = (commands as { command: string; args: unknown }[]).map((c) => ({ command: commandOfTool.get(c.command) ?? c.command, args: c.args }));
      const r = await core.transaction(project(), label, steps, { dryRun });
      return text(commandReply(r));
    },
  });
  add("script", {
    description:
      "Run JavaScript against the project in one call, as one undo step (all or nothing; a throw keeps nothing): loops, filters and maths over many clips or words instead of a call each. " +
      "`beacon.query(name, args)` reads (timeline_clips, transcript_get, project_get…), `beacon.run(name, args)` edits (any command, action or editor command; returns its result, e.g. a new clip's id) and sees what earlier runs made, `beacon.log(...)` notes a line. Names as tool names or ids; args as the tool's. `return` a value (JSON) for the reply. " +
      "Synchronous, no await; no files, network or Node APIs; stopped after `seconds` (10, at most 30). " +
      'Example: `const { tracks } = beacon.query("timeline_clips", { type: "camera" }); for (const t of tracks) for (const c of t.clips) beacon.run("effect_add", { clip: c.id, type: "filmLook" }); return tracks.length`',
    schema: z.strictObject({
      code: z.string().min(1).describe("A function body: statements, ending in `return` for a reply"),
      label: z.string().optional().describe("Undo history label"),
      dryRun: z.boolean().optional().describe("Run it, report what it would change and keep nothing"),
      seconds: z.number().positive().max(30).optional(),
    }),
    async run({ code, label, dryRun, seconds }) {
      const r = await core.script(project(), code, { ...(label ? { label } : {}), ...(dryRun ? { dryRun } : {}), ...(seconds ? { seconds } : {}) });
      const diff = r.diff.length > MAX_DIFF ? [...r.diff.slice(0, MAX_DIFF), `... ${r.diff.length - MAX_DIFF} more changes`] : r.diff;
      return JSON.stringify({
        result: r.value,
        ...(r.logs.length ? { log: r.logs } : {}),
        [r.dryRun ? "wouldChange" : "changed"]: diff.length ? diff : "nothing",
        ...(r.dryRun ? { dryRun: true } : r.changed ? { undo: r.label } : {}),
      });
    },
  });
  add("status", {
    description:
      "Tell the user, in the Beacon app's window, what you are doing outside Beacon's tools (capturing a page, rendering frames, reading files) and how long it may take, in a few plain words: \"Capturing hackertube.org, about a minute\". Beacon's own tools say what they do there by themselves. Only with the project open in the app",
    schema: z.strictObject({ text: z.string().trim().min(1).max(120) }),
    run: async ({ text: t }) => (await core.agentStatus(project(), t, session), "shown"),
  });
  add("comment_files", {
    description:
      "Read what the user attached to a comment, waiting or done (project_describe says which have files): a script or notes as text, a screenshot or reference as a picture. Material for what the comment asks. A long text comes in parts: `from` is the character to go on from. Its path is given too, for media_import when an attached picture is to go in the video",
    schema: z.strictObject({ comment: z.string().min(1), from: z.int().nonnegative().default(0) }),
    async run({ comment, from }) {
      const files = await core.commentFiles(project(), comment);
      if (!files.length) return text("nothing is attached to that comment");
      return content(
        files.flatMap((f): Content => {
          if ("image" in f) return from ? [] : [{ type: "image", data: Buffer.from(f.image).toString("base64"), mimeType: f.mime }, { type: "text", text: `${f.name} (${f.path})` }];
          if (from && from >= f.text.length) return [];
          const part = f.text.slice(from, from + FILE_PART);
          const more = from + FILE_PART < f.text.length ? `\n\n[${f.text.length - from - FILE_PART} characters more: call again with from ${from + FILE_PART}]` : "";
          return [{ type: "text", text: `${f.name} (${f.path}):\n\n${part}${more}` }];
        }),
      );
    },
  });
  add("frame_at", {
    description: "Render the canvas at a timeline time, as the export will look. Returns the image",
    schema: z.strictObject({
      time: Seconds,
      width: z.int().positive().max(3840).default(960).describe("Pixels; above the canvas width the frame is upscaled"),
      ...Save,
    }),
    async run({ time, width, save: to, overwrite }) {
      const img = await core.frame(project(), time, { width });
      const saved = to && (await save(to, img.png, overwrite));
      return image(img, `frame at ${time}s (${img.width}x${img.height})${saved ? `, saved to ${saved}` : ""}`);
    },
  });
  add("frame_capture", {
    description: "Snapshot: save the canvas at a timeline time (default: the playhead) as a PNG in the project's media folder (or `folder`) and add it to the Media Bin. Returns the asset id",
    schema: z.strictObject({ time: Seconds.optional(), folder: z.string().optional().describe("An existing folder to save it in instead (~ allowed)") }),
    async run({ time, folder }) {
      const r = await core.captureFrame(project(), time, folder ? { folder: expandHome(folder) } : {});
      return text(`added ${r.asset} (${r.path}) to the Media Bin`);
    },
  });
  add("frames_sheet", {
    description: "Render a contact sheet: `count` frames evenly spaced from `from` to `to` (timeline seconds), left to right, top to bottom",
    schema: z.strictObject({
      from: Seconds,
      to: Seconds,
      count: z.int().min(1).max(48).default(12),
      columns: z.int().min(1).max(8).optional(),
      width: z.int().min(64).max(960).default(320).describe("Width of each frame"),
      ...Save,
    }),
    async run({ from, to, count, columns, width, save: path, overwrite }) {
      const img = await core.sheet(project(), { from, to, count, columns, width });
      const saved = path && (await save(path, img.png, overwrite));
      return image(img, `frames at ${img.times.join(", ")}s${saved ? `; saved to ${saved}` : ""}`);
    },
  });
  add("export_start", {
    description:
      "Export the project (or `from`-`to` seconds) in the background to a .mp4, .mov, .gif or .webm path (the format), a .wav, .m4a or .mp3 path for the audio alone (no frames rendered), a .png, .jpg or .webp path for one frame as a picture (at `at`, else the middle of the range), or a folder ending in / for PNG frames. With `clips` (ids from timeline_clips), only those clips over their span, as the app's ⌘E exports the selection: only audio clips with an audio path for their sound alone; with a picture path, those clips alone cut to what they draw, transparent around (an image, text or held frame on its own: \"export this image\"). Returns a job id for job_status; job_cancel stops it",
    schema: VideoEncodingSchema.extend({
      output: z.string(),
      from: Seconds.optional(),
      to: Seconds.optional(),
      at: Seconds.optional().describe("A picture's frame, timeline seconds; default the middle of from-to (with clips, of their span)"),
      clips: z.array(z.string()).min(1).optional().describe("Only these clips, the rest left out; `from`/`to` default to their span"),
      overwrite: z.boolean().default(false).describe("Replace an existing file"),
      files: z.array(z.string()).optional().describe('Files written beside a video from the same range, by id: "captions" (an .srt of the captions, when the timeline has any). None unless asked for, as in the app\'s Export sheet'),
      speed: z.number().min(0.25).max(3).optional().describe("The whole video played slower or faster, as the Export sheet's Speed (1.2 for a Short): the timeline sampled faster or slower at the same frame rate, the sound's pitch kept, captions and .srt with it. The project isn't changed; the result's `seconds` is the file's length"),
    }),
    async run({ output, ...rest }) {
      const job = await core.export(project(), { output: expandHome(output), ...rest });
      return core.job(job.id);
    },
  });
  add("analyze", {
    description: "Run a background analyzer for an asset again or for the first time, e.g. key \"transcript\". Returns a job id",
    schema: z.strictObject({ key: z.string(), asset: z.string() }),
    run: async ({ key, asset }) => core.job((await core.analyze(project(), key, asset)).id),
  });
  add("analysis_delete", {
    description: "Delete an asset's background analysis and the files it made, e.g. key \"proxy\" to free a proxy's disk space (the app builds preview analyses again when it next shows the project). Returns whether there was one",
    schema: z.strictObject({ key: z.string(), asset: z.string() }),
    run: async ({ key, asset }) => core.forget(project(), key, asset),
  });
  add("analysis_size", {
    description: "Bytes on disk of a background analyzer's results across every project, e.g. key \"proxy\" for the space all proxy videos use",
    schema: z.strictObject({ key: z.string() }),
    run: async ({ key }) => core.analysisSize(key),
  });
  add("analysis_delete_all", {
    description: "Delete a background analyzer's results for every asset of every project, e.g. key \"proxy\" (the app builds preview analyses again when it next shows a project). Returns the bytes freed",
    schema: z.strictObject({ key: z.string() }),
    run: async ({ key }) => core.forgetAll(key),
  });
  add("job_cancel", {
    description: "Stop a running job (an export, an analysis); it ends as failed with \"cancelled\"",
    schema: z.strictObject({ id: z.string() }),
    run: async ({ id }) => (await core.cancelJob(id), core.job(id)),
  });
  add("resource_list", {
    description: "Files analyses need that don't ship with Beacon (Whisper's speech model, for transcripts): what each is for, its size, and whether it is downloaded",
    schema: z.strictObject({}),
    run: async () => core.resources(),
  });
  add("resource_fetch", {
    description:
      "Download a resource from resource_list as a background job (job_status). It can be large (the speech model is about 575 MB): ask the user first. Analyses that waited for it (transcripts) start when it is done",
    schema: z.strictObject({ id: z.string() }),
    run: async ({ id }) => ({ job: (await core.fetchResource(id)).id }),
  });
  add("preference_list", {
    description:
      "App-wide choices, kept across projects: the transcriber (Whisper on this Mac, needing its speech model; Apple's on-device transcriber, no download; or Whisper through OpenAI's API, which uploads the audio and needs the user's API key). Each option says what it means and whether a key it needs is set. Ones with a `range` and no options are numbers: Remove Silences' and Remove Retakes' settings as the user last left them, which their reviews open with",
    schema: z.strictObject({}),
    // Saved transitions' previews are pictures for the panel: an agent gets their kinds and recipes.
    run: async () =>
      (await core.preferences()).map((p) => (p.id === YOURS_PREF ? { ...p, value: JSON.stringify(yoursOf(p.value).map(({ preview: _p, frames: _f, still: _s, ...y }) => y)) } : p)),
  });
  add("preference_set", {
    description:
      "Change an app-wide choice, e.g. id \"transcriber\", value \"apple\". Transcripts are kept per transcriber: media without one by the new choice is transcribed again (job_status), or waits for Whisper's model as an import does. An option needing an API key is refused until the user adds it in Settings. Choosing OpenAI uploads the user's audio to OpenAI and costs them: only when they ask. A number in its `range` for one that has one, only when the user asks (a review's own settings go to silences_review / retakes_review)",
    schema: z.strictObject({ id: z.string(), value: z.string() }),
    run: async ({ id, value }) => (await core.setPreference(id, value), core.preferences()),
  });
  add("transition_define", {
    description:
      "Save a transition of your own design for every project, into the Transitions panel's Yours tab, where the user places it like any other (edit_addTransition places it by its kind). A recipe: how the shot going out meets the one coming in (`combine`: cut, crossfade, slide, push, wipe, reveal, flicker, or shader with `shader` {id, params}, one of the two-picture shaders), then up to 8 `passes` of primitive shaders over the result, each shaped over the transition by an `envelope`; `controls` are the usual sliders it answers to (strength, direction, colour); `knobs` add sliders of its own; `styles` are variants. transition_parts lists the combines, primitives and shaders with their params; transition_recipe gives any built-in's recipe to start from. Saving one with the same name (or `kind`) replaces it. Its preview is rendered between two sample shots and returned: look at it, and save again until it looks right",
    schema: z.strictObject({
      recipe: RecipeSchema,
      kind: z.string().regex(/^yours-[a-z0-9][a-z0-9-]{0,40}$/).optional().describe("The kind to save it as (default yours- and its name's slug); an existing one's to replace it"),
    }),
    async run({ recipe, kind }) {
      const r = await core.defineTransition(recipe, kind ? { kind } : {});
      return image(r.preview, `${r.replaced ? "replaced" : "saved"} ${r.kind} in Yours: its preview, frame by frame from the shot before to the one after`);
    },
  });
  add("transition_remove", {
    description: "Delete a saved transition from Yours (only when the user asks); transitions already placed in projects keep their copy",
    schema: z.strictObject({ kind: z.string() }),
    run: async ({ kind }) => text((await core.removeTransition(kind)) ? `removed ${kind}` : `no saved transition ${kind}`),
  });
  add("transition_addOverlay", {
    description:
      "Add a video file to the user's overlays (light leaks, film burns, ink or paper reveals, glitter: footage they have the rights to), kept for every project: Beacon copies it, reads how it is laid on (screen for light on black, alpha for transparency, matte for a reveal) and the second to put on the cut, and saves a transition built on it in Yours. Returns what it found and its preview: look at it. Only files the user points to. transition_overlays lists them; a recipe in transition_define uses one as `overlay: {library: id, mode, at}`",
    schema: z.strictObject({ path: z.string().startsWith("/"), name: z.string().max(40).optional() }),
    async run({ path, name }) {
      const { overlay, preview } = await core.addOverlay(path, name ? { name } : {});
      const { path: _p, fingerprint: _f, media, ...o } = overlay;
      return image(preview, `added overlay ${JSON.stringify({ ...o, duration: media.duration })}; its transition in Yours, frame by frame`);
    },
  });
  add("transition_removeOverlay", {
    description: "Take one of the user's overlays and its transition out of Yours (only when the user asks); its file stays for the projects using it",
    schema: z.strictObject({ id: z.string() }),
    run: async ({ id }) => text((await core.removeOverlay(id)) ? `removed overlay ${id}` : `no overlay ${id}`),
  });
  add("settings_get", {
    description:
      "The app's settings (the user's, app-wide; Settings › General and Recording): exportColorSpace (bt709 or srgb, what export_start uses unless told), autoProxy (which media get proxies made on their own: recording, video), proxyMode (quiet: one at a time at background priority; fast: two at once), snapshotFolder (where frame_capture saves; unset, the project's media folder), cameraSync (each camera and microphone's measured delay)",
    schema: z.strictObject({}),
    run: async () => core.settings(),
  });
  add("settings_set", {
    description: "Change some of the app's settings (see settings_get); the rest keep theirs. snapshotFolder must exist; null goes back to the project's media folder. Only when the user asks: the settings are theirs",
    // Camera delays come from Check Sync and declined downloads from the user: not an agent's to set.
    schema: SettingsPatchSchema.pick({ exportColorSpace: true, autoProxy: true, proxyMode: true, snapshotFolder: true }).strict(),
    run: async (patch) => core.setSettings(Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined))),
  });
  add("ui_open", {
    description:
      "Show a dialog in the app's window as its menus do, to see it with ui_snapshot: settings (on `tab`: general, recording, transcripts, ai, memory or shortcuts), projectSettings (the project's canvas, frame rate, background, loudness), export, exportSelection, newProject or record; null closes the open one. Only with the project open in the app. It changes nothing by itself: settings_set, export_start and the like do",
    schema: z.strictObject({ dialog: z.enum(UI_DIALOGS).nullable(), tab: z.enum(SETTINGS_TABS).optional() }),
    run: async ({ dialog, tab }) => (await core.uiOpen(project(), dialog, tab), dialog ? `${dialog} is open` : "closed"),
  });
  add("shortcuts_list", {
    description:
      "Every action of the editor's menus, keys and command palette, with its keyboard shortcuts (the user's, app-wide): id, name, description, the command it runs and its keys. `standard`: still the default keys",
    schema: z.strictObject({}),
    run: async () => core.shortcuts(),
  });
  add("shortcuts_set", {
    description:
      "Give an action (its id from shortcuts_list) these keys, replacing its own; [] removes its shortcut. A key another action has is refused, naming it, unless `replace` moves it here. `app.leader` is the leader key: one key, which every sequence starts with (changing it moves them all). Only when the user asks: the keys are theirs",
    schema: z.strictObject({ action: z.string(), keys: z.array(KeysSchema), replace: z.boolean().default(false) }),
    run: async ({ action, keys, replace }) => (await core.shortcutSet(action, keys, replace)).filter((s) => s.id === action || !s.standard),
  });
  add("shortcuts_reset", {
    description: "Put an action's shortcut back to the default, or every action's (no `action`)",
    schema: z.strictObject({ action: z.string().optional() }),
    run: async ({ action }) => (await core.shortcutReset(action)).filter((s) => !s.standard),
  });
  add("memory_list", {
    description:
      "How the user edits, app-wide (Settings › Memory): `sentences`, habits in their own words, each for Shorts, long videos or both (`format`), kept in `file` (memory.md, which they may edit by hand) — read them before editing for them (a rough cut, B-roll, captions) and edit their way; `habits`, what Beacon learned from their choices in Remove Silences, Filler Words and Retakes per format (the reviews already open with these); `proposals` waiting for them to accept; `learning`, whether it learns. A project is a Short when it is taller than wide",
    schema: z.strictObject({}),
    run: async () => core.memory(),
  });
  add("memory_propose", {
    description:
      "Propose a sentence for the user's memory: a habit of theirs you noticed or they told you (\"Captions at the top in Shorts\"), one line, in their voice. It waits in Settings › Memory until they accept it: never read as memory before. The same sentence isn't proposed twice",
    schema: z.strictObject({ text: z.string().trim().min(1).max(500), format: z.enum(["short", "long"]).optional().describe("Only for Shorts or long videos; omitted: both") }),
    run: async ({ text, format }) => (await core.memoryChange({ propose: { text, ...(format ? { format } : {}) } })).proposals,
  });
  add("job_status", {
    description: "Status of a background job (export, transcript, download), or of all jobs. With `wait`, blocks up to that many seconds for the job to finish",
    schema: z.strictObject({ id: z.string().optional(), wait: z.number().min(0).max(55).default(0) }),
    async run({ id, wait }) {
      if (!id) return core.jobs();
      if (wait > 0) {
        // Watched before asking, so an end in between isn't missed.
        let stop = () => {};
        const ended = new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, wait * 1000);
          const unwatch = core.watchApp((e) => e.kind === "job" && e.job.id === id && e.job.state !== "running" && resolve());
          stop = () => (clearTimeout(timer), unwatch());
        });
        if ((await core.job(id)).state === "running") await ended;
        stop();
      }
      return core.job(id);
    },
  });

  add("ui_snapshot", {
    description:
      "What the editor shows: a screenshot of the app window (when the app has the project open) plus the playhead, selection, in/out range, visible timeline span and open panels",
    schema: z.strictObject({}),
    async run() {
      const snap = await core.snapshot(project());
      return snap.image ? image(snap.image, snap.description) : text(snap.description);
    },
  });

  const commandSchemas = new Map<string, CommandInfo>();
  for (const c of commands) {
    const own = Object.keys((c.args.properties as object | undefined) ?? {}).filter((k) => k in RunFlags);
    if (own.length) throw new Error(`command ${c.id} has its own ${own.join("/")} argument, which clashes with the run flags every command tool takes`);
    commandSchemas.set(toolName(c.id), c);
    add(toolName(c.id), {
      description: c.description,
      schema: z.unknown(),
      async run(args: Record<string, unknown>) {
        const { dryRun, label, ...rest } = args ?? {};
        return text(commandReply(await core.run(project(), c.id, rest, { dryRun: dryRun === true, label: typeof label === "string" ? label : undefined })));
      },
    });
  }
  for (const q of local.queries()) {
    commandSchemas.set(toolName(q.id), q);
    add(toolName(q.id), { description: q.description, schema: z.unknown(), run: (args) => core.query(project(), q.id, args ?? {}) });
  }

  const server = new Server({ name: "beacon", version }, { capabilities: { tools: {}, resources: {}, prompts: {} }, instructions: INSTRUCTIONS });

  const meta = (name: string) => {
    const m = { ...(CORE_TOOLS.has(name) ? { "anthropic/alwaysLoad": true } : {}), ...(LARGE_RESULTS.has(name) ? { "anthropic/maxResultSizeChars": LARGE_CHARS } : {}) };
    return Object.keys(m).length ? { _meta: m } : {};
  };

  /** What an error is missing to be acted on: the ids, tracks or names that would have worked. */
  const hint = async (message: string): Promise<string> => {
    try {
      if (/no clip "/.test(message) && current) {
        const r = (await core.query(current, "timeline.clips", { limit: 20 })) as { tracks: { track: string; clips: { id: string; type: string; start: number; end: number }[] }[]; more?: string };
        const list = r.tracks.flatMap((t) => t.clips.map((c) => `${c.id} ${c.type} ${c.start}-${c.end}s (${t.track})`));
        return list.length ? `\nclips on the timeline: ${list.join(", ")}${r.more ? `; ${r.more}` : ""}` : "\nthe timeline has no clips";
      }
      if (/no track "/.test(message) && current) {
        // The summary lists every track, empty or not; timeline_clips's `limit` would stop at the first clips.
        const described = String(await core.query(current, "project.describe", {}));
        return `\ntracks: ${[...described.matchAll(/^ {2}(\S+) ("[^"]*")/gm)].map((m) => `${m[1]} ${m[2]}`).join(", ")}`;
      }
      const bad = /^([\w.]+): (?:args: )?(?:Unrecognized key|Invalid input|.*expected)/.exec(message)?.[1];
      const info = bad && (commandSchemas.get(toolName(bad)) ?? commandSchemas.get(bad));
      if (info) {
        const props = ((info.args as { properties?: Record<string, { type?: string }> }).properties ?? {});
        const required = new Set((info.args as { required?: string[] }).required ?? []);
        const list = Object.entries(props).map(([k, v]) => `${k}${required.has(k) ? "" : "?"}${v.type ? `: ${v.type}` : ""}`);
        return list.length ? `\n${toolName(info.id)} takes: ${list.join(", ")}` : "";
      }
      const command = /unknown command "([^"]+)"/.exec(message)?.[1];
      if (command) return `\nnearest: ${nearest(toolName(command), [...commandSchemas.keys()].filter((n) => commandIds.has(commandSchemas.get(n)!.id))).join(", ")}`;
    } catch {
      // A hint is extra: the error stands without it.
    }
    return "";
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...tools].map(([name, def]): Tool => {
      const info = commandSchemas.get(name);
      if (info) {
        const isCommand = commandIds.has(info.id);
        const schema = info.args as Tool["inputSchema"];
        const inputSchema = isCommand ? { ...schema, properties: { ...(schema.properties ?? {}), ...jsonProps(RunFlags) } } : schema;
        return { name, description: `${info.description}${isCommand ? ` (command ${info.id})` : ""}`, inputSchema: { ...inputSchema, type: "object" }, ...meta(name) };
      }
      return { name, description: def.description, inputSchema: inputJson(def.schema), ...meta(name) };
    }),
  }));

  /** The project the user opened in the app after this session let it go: joined there, as `project_open` would. */
  const joinApp = async (): Promise<string | undefined> => {
    const p = handedOver!;
    const app = await opts.appCore?.(p);
    if (!app) throw new Error(`the user is opening ${p} in the Beacon app: try again in a moment`);
    await switchTo(await app.open(p), app);
    handedOver = undefined;
    return "the user opened this project in the Beacon app, so this session is now connected to it: changes show there live, sharing its undo history";
  };

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const def = tools.get(req.params.name);
    if (!def) {
      const instead = duplicates.get(req.params.name);
      return {
        isError: true,
        content: text(
          instead
            ? `${req.params.name} is an editor key that runs ${instead} on the selection: call ${instead} with the clip ids instead`
            : `unknown tool ${req.params.name}; nearest: ${nearest(req.params.name, tools.keys()).join(", ")}`,
        ),
      };
    }
    if (core !== local && current && !QUIET.has(req.params.name)) {
      // What the agent is doing, shown in the app's window; it must never hold up or fail the call.
      const said = doing(req.params.name, commandSchemas.get(req.params.name)?.description ?? def.description);
      void asAuthor(server.getClientVersion()?.name ?? "agent", () => core.agentStatus(current!, said, session)).catch(() => {});
    }
    try {
      const args = def.schema instanceof z.ZodUnknown ? (req.params.arguments ?? {}) : def.schema.parse(req.params.arguments ?? {});
      const joined = handedOver && !["project_open", "project_create"].includes(req.params.name) ? await joinApp() : undefined;
      // Each change it makes is its own undo step, apart from the user's (⌘Z skips it; Edit › Undo Agents' Last Change takes it).
      const out = await asAuthor(server.getClientVersion()?.name ?? "agent", () => def.run(args));
      const reply = typeof out === "object" && out !== null && made.has(out) ? (out as Content) : text(typeof out === "string" ? out : JSON.stringify(out ?? null));
      return { content: joined ? [...text(joined), ...reply] : reply };
    } catch (e) {
      const message = e instanceof z.ZodError ? formatIssues(e) : e instanceof Error ? e.message : String(e);
      return { isError: true, content: text(message + (await hint(message))) };
    }
  });

  const resources = [
    ...local.queries().flatMap((q) =>
      q.resource
        ? [{ ...q.resource, read: async () => ((v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 1)))(await core.query(project(), q.id)) }]
        : [],
    ),
    { uri: "beacon://reference/commands", name: "Command and query reference", mimeType: "text/markdown", read: async () => reference(local) },
    ...Object.entries(DOCS).map(([name, body]) => ({ uri: `beacon://docs/${name}`, name: `Reference: ${name}`, mimeType: "text/markdown", read: async () => body })),
    ...Object.entries(WORKFLOWS).map(([name, w]) => ({ uri: `beacon://workflows/${name}`, name: `Workflow: ${w.description}`, mimeType: "text/markdown", read: async () => w.body })),
  ];
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: resources.map(({ read: _, ...r }) => r) }));
  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    const r = resources.find((x) => x.uri === req.params.uri);
    if (!r) throw new Error(`unknown resource ${req.params.uri}`);
    return { contents: [{ uri: r.uri, mimeType: r.mimeType, text: String(await r.read()) }] };
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: Object.entries(WORKFLOWS).map(([name, w]) => ({
      name,
      description: w.description,
      arguments: Object.entries(w.args).map(([arg, description]) => ({ name: arg, description, required: false })),
    })),
  }));
  server.setRequestHandler(GetPromptRequestSchema, async (req) => {
    const w: Workflow | undefined = WORKFLOWS[req.params.name];
    if (!w) throw new Error(`unknown prompt ${req.params.name}`);
    const body = w.body.replace(/\{\{(\w+)\}\}/g, (_, k: string) => req.params.arguments?.[k] ?? `<${k}>`);
    return { description: w.description, messages: [{ role: "user", content: { type: "text", text: body } }] };
  });

  /** Asked by the app over the control socket: the session's project closed so the app can open it; refused while a job runs. */
  const letGo = async (path: string) => {
    const dir = resolve(path);
    if (core !== local || current !== dir) throw new Error(`the agent doesn't have ${dir} open`);
    const busy = (await local.jobs()).find((j) => j.state === "running");
    if (busy) throw new Error(`the agent is busy (${busy.label}, ${Math.round(busy.progress * 100)}%): try again when it's done`);
    await local.close(dir);
    current = undefined;
    handedOver = dir;
  };

  return Object.assign(server, { letGo });
}

function expandHome(p: string): string {
  return resolve(p.startsWith("~/") ? `${homedir()}${p.slice(1)}` : p) + (p.endsWith("/") ? "/" : "");
}

function inputJson(schema: z.ZodType): Tool["inputSchema"] {
  return { ...jsonSchemaOf(schema), type: "object" } as Tool["inputSchema"];
}

function jsonProps(shape: Record<string, z.ZodType>): Record<string, object> {
  return (inputJson(z.object(shape)) as { properties: Record<string, object> }).properties;
}

/** Markdown reference generated from the registry, so new features document themselves. */
function reference(core: BeaconCore): string {
  const section = (title: string, items: CommandInfo[]) => [
    `## ${title}`,
    ...items.map((c) => `### ${toolName(c.id)} (\`${c.id}\`, feature ${c.feature})\n${c.description}\n\n\`\`\`json\n${JSON.stringify(c.args)}\n\`\`\``),
  ];
  const schema = core.schema();
  const json = (v: unknown) => `\`\`\`json\n${JSON.stringify(v)}\n\`\`\``;
  return [
    "# Beacon commands and queries",
    "Every command tool also takes `dryRun` and `label`.",
    ...section("Commands", core.commands()),
    ...section("Queries", core.queries()),
    "## Clip types\nWhich prop groups (`clip_set` props) and effects (`effect_add` type) each clip type takes.",
    ...schema.clipTypes.map((t) => `- \`${t.id}\`: ${t.description}. Props: ${t.props.map((p) => `\`${p}\``).join(", ") || "none"}. Effects: ${t.effects.map((e) => `\`${e}\``).join(", ") || "none"}`),
    "## Prop groups\nSet with `clip_set` (`{props: {<group>: {<field>: value}}}`); animatable fields are targets for `animation_add` as `\"<group>.<field>\"`.",
    ...schema.props.map((g) => `### \`${g.id}\`\n${g.description}.${g.animatable.length ? ` Animatable: ${g.animatable.join(", ")}.` : ""}\n\n${json(g.schema)}`),
    "## Effects\nAdd with `effect_add` (`type` is the id; params default as below).",
    ...schema.effects.map((e) => `### \`${e.id}\`\n${e.description}\n\n${json(e.schema)}`),
  ].join("\n\n");
}
