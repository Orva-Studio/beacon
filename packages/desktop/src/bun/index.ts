import { assetName } from "@beacon/model";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import type { Pointer } from "bun:ffi";
import Electrobun, { BrowserView, BrowserWindow, Updater, Utils } from "electrobun/main";
import type { ProjectWindow } from "./app";
import { patchInfoPlist } from "./info-plist";
import { checkForUpdates, checkForUpdatesSoon } from "./updates";
import { crashReports, log, logTail, startLog } from "./log";
import { createReporter, envelope, feedbackEvent, reportNewCrashes } from "./error-reports";
import { sendUsage } from "./usage-reports";

const appVersion = await Updater.localInfo.version().catch(() => "unknown");
startLog(appVersion);

/**
 * What the window may ask Finder to open: an export it made (a video, sound, picture or captions file that exists).
 * Page script asking `open` for any path could start an app or a script.
 */
const OPENABLE = new Set([".mp4", ".mov", ".m4v", ".webm", ".gif", ".wav", ".m4a", ".mp3", ".aac", ".png", ".jpg", ".jpeg", ".srt", ".vtt"]);
const openable = (path: string) => isAbsolute(path) && OPENABLE.has(extname(path).toLowerCase()) && existsSync(path) && statSync(path).isFile();

// The engine and Beacon's own ffmpeg, ffprobe and whisper-cli ship inside the app; set before anything loads them.
const engineDir = join(import.meta.dir, "../engine");
if (existsSync(join(engineDir, "libbeacon_ffi.dylib"))) {
  process.env.BEACON_FFI_PATH ??= join(engineDir, "libbeacon_ffi.dylib");
  process.env.BEACON_WORKER_PATH ??= join(engineDir, "beacon-worker");
  process.env.BEACON_RECORDER_PATH ??= join(engineDir, "beacon-recorder");
  process.env.BEACON_TOOLS_DIR ??= engineDir;
}

// `electrobun dev` builds and launches in one step, so a dev bundle gets its Info.plist entries here (a built one
// has them from build-hook.ts); Launch Services then learns the `.brec` package type.
const bundle = import.meta.dir.match(/^(.*?\.app)\/Contents\//)?.[1];
if (bundle && patchInfoPlist(join(bundle, "Contents/Info.plist"))) {
  Bun.spawnSync(["/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", "-f", bundle]);
}

const { captureWindow, DEFAULT_SOCKET, focusPage, LocalCore, serveCore, windowNumber } = await import("@beacon/core");
const { initPayload, appBridge, coreRequests, projectBridge, settingsSheet } = await import("@beacon/ui");
const { createRecording } = await import("./recording");
const { askFor } = await import("./permissions");
const { createMenus } = await import("./menus");
const { createProjects } = await import("./projects");
const { createViews } = await import("./views");
const { createWindowMedia } = await import("./window-media");
const { createExports } = await import("./exports");
const { errorText } = await import("./app");
type ShortcutInfo = import("@beacon/core").ShortcutInfo;
type Send = import("@beacon/ui").Send;

const socket = process.env.BEACON_SOCKET ?? DEFAULT_SOCKET;
const keyLog = process.env.BEACON_KEYLOG ? join(homedir(), "Library/Logs/beacon-keys.log") : undefined;
// In each project's lock, so another Beacon that finds one held can say by which.
const channel = await Updater.localInfo.channel().catch(() => "dev");
const ownerName = channel === "dev" ? "Beacon dev" : "Beacon";
const core = new LocalCore({
  socket,
  name: ownerName,
  reveal: (path) => Utils.showItemInFolder(path),
  openUrl: (url) => void Utils.openExternal(url),
  confirmAgentRecording: async (agent, what) => {
    const { response } = await Utils.showMessageBox({
      type: "question",
      title: "Record?",
      message: `${agent} wants to record ${what}.`,
      detail: "Beacon records only once you say so.",
      buttons: ["Record", "Don't Record"],
      defaultId: 1,
      cancelId: 1,
    });
    return response === 0;
  },
});
/** Every action with its keys, the user's over the defaults: the menus show them. */
let shortcuts = await core.shortcuts();

// Error reports: release builds only; BEACON_ERROR_REPORTS=1 sends from a dev build too (to try them), 0 never.
const reportsAvailable = process.env.BEACON_ERROR_REPORTS === "1" || (channel !== "dev" && process.env.BEACON_ERROR_REPORTS !== "0");
const macos = Bun.spawnSync(["sw_vers", "-productVersion"]).stdout.toString().trim() || "unknown";
/** Settings' switch, kept here so a report never waits on it (the process may be dying). */
let reportsOn = (await core.settings()).errorReports !== false;
const reporter = createReporter({
  enabled: () => reportsAvailable && reportsOn,
  pending: join(core.configDir, "error-reports"),
  context: () => ({ version: appVersion, channel, macos, arch: process.arch, redact: (text) => core.redact(text) }),
  log: (text) => log("warn", text),
});
const reportError = (e: unknown, mechanism: "onerror" | "onunhandledrejection") =>
  void reporter.report({ origin: "main", mechanism, type: e instanceof Error ? e.name : typeof e, message: e instanceof Error ? e.message : String(e), ...(e instanceof Error && e.stack ? { stack: e.stack } : {}) });
// Ahead of Electrobun's own handler, which exits at once: the report is written before that (and sent on the next launch).
process.prependListener("uncaughtException", (e) => reportError(e, "onerror"));
process.on("unhandledRejection", (e) => reportError(e, "onunhandledrejection"));
void reporter.sendPending();
// Usage reports: release builds only, as error reports (BEACON_USAGE_REPORTS=1 from a dev build, 0 never); the finished
// days, at launch and every few hours after.
const usageAvailable = process.env.BEACON_USAGE_REPORTS === "1" || (channel !== "dev" && process.env.BEACON_USAGE_REPORTS !== "0");
const sendUsageNow = async () => {
  if (!usageAvailable || (await core.settings()).usageReports === false) return;
  await sendUsage({ days: core.usage.finished(), context: { version: appVersion, channel, macos, arch: process.arch }, sent: (day) => core.usage.sent(day) }).catch((e: unknown) => log("warn", "usage not sent:", e));
};
void sendUsageNow();
setInterval(() => void sendUsageNow(), 6 * 3600_000).unref?.();
if (reportsAvailable && bundle) {
  const crashDir = join(homedir(), "Library/Logs/DiagnosticReports");
  void reportNewCrashes(reporter, crashReports().names, join(core.configDir, "reported-crashes.json"), crashDir, bundle, (file, text) => {
    mkdirSync(core.configDir, { recursive: true });
    writeFileSync(file, text);
  }).catch((e: unknown) => log("warn", "crash reports not read:", e));
}
// To try reports from a dev build: an error nothing catches, in this process or the window, a few seconds in.
if (process.env.BEACON_CRASH_TEST === "main") setTimeout(() => { throw new Error("Beacon crash test (main process)"); }, 4000);
// A native crash: macOS writes its report, sent when Beacon is next opened.
if (process.env.BEACON_CRASH_TEST === "native") setTimeout(() => process.abort(), 4000);

/** One editor window: its project (none on the start screen), native views, Media Bin pictures and exports. */
interface Win extends ProjectWindow {
  win: BrowserWindow;
  /** What the window last said it shows, for `ui_snapshot`. */
  shown?: import("@beacon/ui").Shown;
  views: ReturnType<typeof createViews>;
  media: ReturnType<typeof createWindowMedia>;
  exports: ReturnType<typeof createExports>;
}

/**
 * The editor windows, one per project (macOS's Merge All Windows makes them tabs), and the one menus and keys act
 * on. Each keeps its project, its native canvas and its messages; core holds the projects.
 */
const windows = new Set<Win>();
let focused: Win | undefined;
/** The safe areas each window last showed, so the menu is rebuilt only when they change. */
const safeAreas = new WeakMap<Win, string | undefined>();

const winFor = (h: string) => [...windows].find((w) => w.current?.path === h);
/** Messages for every window: what concerns the app (keys, panel items' use, settings, recent projects). */
const broadcast: Send = (type, data) => {
  for (const w of windows) w.message(type, data);
};
/** The focused window's status line, for what isn't one window's. */
const status = (text: string) => focused?.status(text);
const report = (err: unknown) => {
  log("warn", errorText(err));
  status(errorText(err));
};

async function openedPayload(w: Win, h: string): Promise<import("@beacon/ui").Opened> {
  return { path: h, name: basename(h, ".beproj"), project: core.doc(h), session: await core.session(h), rev: w.current?.path === h ? w.current.bridge.rev() : 0 };
}

/** Set while core saves a window's own change: its "settings" event isn't sent back to that window, over a newer change; the others take it. */
let changedBy: Win | undefined;
/** A change from a Settings window (which shows it already) or Check Sync; core keeps them and applies them. */
function setAppSettings(patch: import("@beacon/ui").SettingsPatch, from?: Win) {
  changedBy = from;
  // Core tells the change before its promise settles, while this is still set.
  core.setSettings(patch).catch((e: unknown) => (from ?? focused)?.status(`could not save settings: ${errorText(e)}`));
  changedBy = undefined;
}

/** Keys rebound (here, by an agent, or in another process's keymap.json): the menus and the windows show them. */
function shortcutsChanged(next: ShortcutInfo[]): ShortcutInfo[] {
  shortcuts = next;
  menus.setMenu();
  broadcast("shortcuts", { shortcuts: next });
  return next;
}

/**
 * An agent's MCP server, with the project not open here, runs its own core and writes the same app-wide files:
 * follow them, so the menus, keys, panel items' use, preferences and settings here don't stay stale (and aren't saved back over it).
 */
function followConfig() {
  // This process's own changes reach the windows as core's events: the files they write aren't told again.
  let told = "";
  core.watchApp((e) => void (e.kind === "memory" && (told = JSON.stringify(e.memory))));
  const memoryChanged = () =>
    void core.memory().then((memory) => {
      const now = JSON.stringify(memory);
      if (now !== told) broadcast("memory", { memory });
      told = now;
    });
  const reload: Record<string, () => void> = {
    "settings.json": () => void core.reloadSettings(),
    "preferences.json": () => core.reloadPreferences(),
    "keymap.json": () => void core.shortcuts().then((next) => Bun.deepEquals(next, shortcuts) || shortcutsChanged(next)),
    "usage.json": () => void core.recentItems().then((items) => broadcast("usage", { items })),
    // An agent's proposal, or its project's decisions, or memory.md edited by hand: Settings › Memory shows them.
    "memory.json": memoryChanged,
    "memory.md": memoryChanged,
    "decisions.json": memoryChanged,
  };
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  try {
    mkdirSync(core.configDir, { recursive: true });
    watch(core.configDir, (_, name) => {
      const file = String(name ?? "").replace(/\.tmp$/, "");
      if (!reload[file]) return;
      clearTimeout(timers.get(file));
      timers.set(file, setTimeout(reload[file]!, 100));
    });
  } catch (e) {
    status(`won't see agents' changes to settings: ${errorText(e)}`);
  }
}
followConfig();
core.watchApp((e) => void (e.kind === "job" && e.job.state === "failed" && log("error", `job failed: ${e.job.label}: ${e.job.error ?? "no reason given"}`)));

/** Resources offered this session: the dialog asks once, not on every import. */
const offered = new Set<string>();
/** An import's analysis waits for a resource (the speech model): ask in `w`, unless the user said Not Now before. */
async function offerResource(w: Win, r: import("@beacon/core").ResourceInfo) {
  if (r.present || r.job || offered.has(r.id)) return;
  offered.add(r.id);
  if ((await core.settings()).declinedResources?.includes(r.id)) return r.atLaunch ? undefined : w.status(`No transcript: the ${r.title} isn't downloaded (Settings › Transcripts)`);
  w.message("resourceSheet", r);
}
/** What is offered when the app opens (Chrome's renderer for motion graphics, on a Mac without Chrome): once, in the first window. */
let launchOffered = false;
function offerAtLaunch(w: Win) {
  if (launchOffered) return;
  launchOffered = true;
  // After the window has drawn, so the question isn't the first thing in its way.
  setTimeout(() => void core.resources().then((all) => all.find((r) => r.atLaunch && !r.needless && !r.present && !r.job) ?? undefined).then((r) => r && offerResource(w, r)), 1500);
}
/** A download's progress, for the resource dialog and the status line. */
function resourceJob(job: import("@beacon/core").JobInfo) {
  broadcast("resourceJob", { id: job.id, state: job.state, progress: job.progress, ...(job.error ? { error: job.error } : {}) });
  if (job.state === "done") status(`${job.label.replace(/^Download /, "")} downloaded${/speech model/.test(job.label) ? ": transcripts are being made" : ""}`);
  else if (job.state === "failed" && job.error !== "cancelled") status(`${job.label}: ${job.error}`);
}

/** Beacon > Settings…, in `w`, with the cameras and microphones Settings › Recording picks from. */
async function openSettings(w: Win, tab?: import("@beacon/ui").SettingsTab) {
  const d = await core.recorderDevices().catch(() => undefined);
  const prefs = recorder.recordPrefs();
  const devices = d && { displays: d.displays, display: prefs.screen?.display, outputs: d.outputs, cameras: d.cameras, microphones: d.microphones, camera: prefs.camera?.id, microphone: prefs.microphone?.id };
  w.message("settingsSheet", await settingsSheet(core, { ...(tab ? { tab } : {}), ...(devices ? { devices } : {}) }));
}

const projects = createProjects({
  core,
  focused: () => focused,
  windows: () => windows,
  newWindow: () => openWindow(),
  openFileDialog: (opts) => Utils.openFileDialog(opts),
  confirmTrash: async (name) => {
    const { response } = await Utils.showMessageBox({
      type: "warning",
      title: "Move to Trash",
      message: `Move “${name}” to the Trash?`,
      detail: "The project folder goes to the Trash with everything inside it: its recordings, snapshots and copied media. Media it only links to stays where it is. Finder's Put Back restores it.",
      buttons: ["Move to Trash", "Cancel"],
      defaultId: 1,
      cancelId: 1,
    });
    return response === 0;
  },
  moveToTrash: (path) => Utils.moveToTrash(path),
  lockedDialog: async ({ project, holder, can, refused }) => {
    const first = can === "show" ? (["Show It", "show"] as const) : can === "letGo" ? (["Ask It to Let Go", "letGo"] as const) : undefined;
    const choices = [...(first ? [first] : []), ["Open a Copy", "copy"], ["Cancel", "cancel"]] as const;
    const { response } = await Utils.showMessageBox({
      type: refused ? "warning" : "info",
      title: "Project Already Open",
      message: refused ? `${holder} didn't let go of “${project}”.` : `“${project}” is open in ${holder}.`,
      detail: [
        refused && `${refused[0]!.toUpperCase()}${refused.slice(1)}.`,
        "Only one can edit a project at a time, or each would overwrite the other's changes.",
        can === "letGo" && "Asked to let go, it closes the project and opens here; the agent then carries on through this window.",
        "Open a Copy opens a copy beside it, the original left as it is.",
      ]
        .filter(Boolean)
        .join(" "),
      buttons: choices.map(([label]) => label),
      defaultId: 0,
      cancelId: choices.length - 1,
    });
    return choices[response]?.[1] ?? "cancel";
  },
  watch: (target, h) => {
    const w = target as Win;
    return projectBridge(core, h, w.message, {
      every: (e) => tally(`event ${e.kind}`),
      changed: () => {
        void w.media.sendThumbs();
        void w.media.sendMissing();
        if (w === focused) menus.historyChanged();
      },
      session: (changes) => {
        if (changes.canvas) w.views.place(changes.canvas);
        // The menu ticks the safe areas shown: rebuilt when they change, not for every review click.
        const safeArea = changes.features && (changes.features["safe-areas"] as { layout?: string } | undefined)?.layout;
        if (changes.features && safeArea !== safeAreas.get(w)) {
          safeAreas.set(w, safeArea);
          if (w === focused) menus.setMenu();
        }
        if (changes.playing) void projects.playing(w);
      },
      other: (e) => {
        if (e.kind === "saved") {
          w.message("saved", { ok: true });
          projects.saveProjectThumbSoon(h);
        } else if (e.kind === "needs") void offerResource(w, e.resource);
        else if (e.kind === "narrated") recorder.narrationEnded(e.result);
        else if (e.kind === "error") {
          if (e.message.startsWith("could not save")) w.message("saved", { ok: false });
          if (e.message.startsWith("narration:")) recorder.narrationEnded();
          w.status(e.message);
        } else if (e.kind === "job" && e.job.kind !== "export") {
          if (e.job.state === "failed" && e.job.error !== "cancelled") w.status(`${e.job.label}: ${e.job.error}`);
          if (e.job.state === "done" && e.job.kind === "proxy") void w.media.sendThumbs();
        }
      },
    });
  },
  leaving: (target) => {
    if (recording === target) recorder.narrationEnded();
  },
  shown: async (target, h, canvas) => {
    const w = target as Win;
    w.win.setTitle(`${basename(h)} — Beacon`);
    w.message("opened", await openedPayload(w, h));
    if (canvas) await w.views.canvasView(canvas.id, canvas.rect, canvas.scale);
    if (w === focused) menus.setMenu();
  },
  recentChanged: () => {
    menus.setMenu();
    broadcast("recent", projects.recentProjects());
  },
});

/** Where the last diagnostics report went: the folder Save Diagnostics… opens on next time (the Desktop at first). */
const diagnosticsFolderFile = () => join(core.configDir, "diagnostics-folder");

/** The diagnostics report: this Mac, Beacon's setup, the permissions, the log's tail and crashes, redacted. */
async function diagnosticsText() {
  const devices = await core.recorderDevices().catch(() => undefined);
  return core.diagnostics({ app: { version: appVersion }, ...(devices ? { permissions: devices.permissions } : {}), log: logTail(), crashes: crashReports() });
}

/** Sends a tester's feedback, even with error reports off: they chose to send it. */
async function sendFeedback({ message, email, diagnostics }: { message: string; email?: string; diagnostics: boolean }) {
  const ctx = { version: appVersion, channel, macos, arch: process.arch, redact: (text: string) => core.redact(text) };
  const event = feedbackEvent({ message, ...(email?.trim() ? { email: email.trim() } : {}), ...(diagnostics ? { diagnostics: await diagnosticsText() } : {}) }, ctx);
  const { url, headers, body } = envelope(event);
  try {
    const r = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return { ok: false, error: `It didn't send (HTTP ${r.status}). Try again in a moment.` };
  } catch {
    return { ok: false, error: "It didn't send: check your internet connection and try again." };
  }
  return { ok: true };
}

/** Help › Save Diagnostics…: the report saved in a folder the user picks, shown in Finder, for them to look over and send. */
async function saveDiagnostics() {
  let start = join(homedir(), "Desktop");
  try {
    const last = readFileSync(diagnosticsFolderFile(), "utf8").trim();
    if (last && existsSync(last)) start = last;
  } catch {
    // None yet: the Desktop.
  }
  const [folder] = await Utils.openFileDialog({ canChooseFiles: false, canChooseDirectory: true, allowsMultipleSelection: false, startingFolder: start });
  if (!folder) return;
  const text = await diagnosticsText();
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", ".");
  const file = join(folder, `Beacon diagnostics ${stamp}.txt`);
  writeFileSync(file, text);
  writeFileSync(diagnosticsFolderFile(), folder);
  Utils.showItemInFolder(file);
  status(`Saved ${basename(file)}: look it over, then attach it to your report`);
}

const PRIVACY: Record<string, string> = { screen: "Privacy_ScreenCapture", camera: "Privacy_Camera", microphone: "Privacy_Microphone" };

/** System Settings › Privacy & Security, on the page for one permission (screen, camera, microphone). */
function openPrivacy(kind: string) {
  const pane = PRIVACY[kind];
  if (!pane) return report(new Error(`no privacy page for "${kind}"`));
  Bun.spawn(["/usr/bin/open", `x-apple.systempreferences:com.apple.preference.security?${pane}`], { stdio: ["ignore", "ignore", "ignore"] });
}

/** Waits for pids $1 and $2 to end, then opens app $3 with the rest (projects); deaf to the quit's signals. */
const RELAUNCH = `trap '' HUP TERM INT; while kill -0 "$1" 2>/dev/null || kill -0 "$2" 2>/dev/null; do sleep 0.2; done; app="$3"; shift 3; exec /usr/bin/open -a "$app" "$@"`;

/**
 * Quits and opens Beacon again with the projects that were open: Screen Recording turned on in System Settings only
 * reaches a Beacon started after it, and macOS's own Quit & Reopen doesn't start Beacon again. A shell left behind
 * waits for both of Beacon's processes (Electrobun's launcher and this one) to go, then opens it.
 */
function relaunch() {
  if (!bundle) return status("Quit Beacon and open it again to use Screen Recording");
  const open = [...windows].map((w) => w.current?.path).filter((p): p is string => !!p);
  Bun.spawn(["/bin/sh", "-c", `(${RELAUNCH}) >/dev/null 2>&1 &`, "relaunch", String(process.pid), String(process.ppid), bundle, ...open], { stdio: ["ignore", "ignore", "ignore"] });
  Utils.quit();
}

/** The app's own actions, from their menu items, the command palette or keys a window matched, in that window. */
function appAction(id: string, w: Win | undefined = focused): void {
  // Over a project, the start screen goes as a project is opened from the menus, as its own buttons take it down.
  if (id === "app.open") return void (w?.message("startScreen", { open: false }), projects.openDialog().catch(report));
  if (id === "app.checkUpdates") return void checkForUpdates({ status, stopped: () => stopped });
  if (id === "app.diagnostics") return void saveDiagnostics().catch(report);
  if (id.startsWith("app.privacy:")) return openPrivacy(id.slice(12));
  if (id === "app.relaunch") return relaunch();
  if (id === "app.closeWindow") return void w?.win.close();
  if (id === "app.feedback") return void (w ?? openWindow()).message("feedback", {});
  // With every window closed (the app stays up while the recorder's are open), one comes back for it.
  const target = w ?? openWindow();
  if (id === "app.new") return void projects.newProject(target);
  if (id === "app.import") return void projects.importMedia(target).catch(report);
  if (id === "app.record") return void openRecord(target);
  if (id === "app.narration") return void openRecord(target, "narration");
  if (id === "app.export") return void target.exports.exportDialog().catch(report);
  if (id === "app.exportSelection") return void target.exports.exportDialog(true).catch(report);
  if (id === "app.saveAs") return void projects.saveAsDialog(target);
  if (id === "app.reveal") return void (target.current && core.reveal(target.current.path).catch(report));
  if (id === "app.settings") return void openSettings(target);
  // A panel sending the user to the section they need (Clean Audio to its key).
  if (id.startsWith("app.settings:")) return void openSettings(target, id.slice(13) as import("@beacon/ui").SettingsTab);
  if (id === "app.shortcuts") return void openSettings(target, "shortcuts");
  if (id === "app.projectSettings") return void target.message("projectSettings", {});
  if (id === "app.palette") return void target.message("palette", {});
  if (id === "app.startScreen") return void target.message("startScreen", {});
}

const menus = createMenus({
  core,
  message: (type, data) => focused?.message(type, data),
  status,
  current: () => focused?.current,
  shortcuts: () => shortcuts,
  recent: projects.recent,
  openRecent: projects.openRecent,
  clearRecent: projects.clearRecent,
  removeRecent: projects.removeRecent,
  trashProject: projects.trashProject,
  appAction: (id) => appAction(id),
  showTranscript: (asset, time) => {
    const w = focused;
    const a = w?.current && core.doc(w.current.path).assets[asset];
    const info = a && w.views.previewOpen(asset, time);
    if (info) w.message("showTranscript", { asset, name: assetName(a), info, time: Math.min(time, info.duration) });
  },
  quit: () => {
    quitLog("⌘Q");
    quit();
  },
});
menus.setMenu();

/** As `reply`, with what `fn` returned. */
const replyWith = async <T,>(fn: () => Promise<T>): Promise<{ ok: boolean; error?: string; result?: T }> => {
  try {
    return { ok: true, result: await fn() };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
};
const reply = async (fn: () => Promise<unknown>) => {
  const r = await replyWith(fn);
  return r.ok ? { ok: true } : { ok: false, error: r.error };
};

/**
 * BEACON_DIAG=1: every 5 s, how late the event loop runs, which window messages and core events arrived and how
 * often, and the running jobs, to `~/Library/Logs/beacon-diag.log` (for a main process that keeps busy).
 */
const diag = process.env.BEACON_DIAG ? join(homedir(), "Library/Logs/beacon-diag.log") : undefined;
const calls = new Map<string, number>();
const tally = (name: string) => diag && calls.set(name, (calls.get(name) ?? 0) + 1);
function counted<T extends Record<string, (...a: never[]) => unknown>>(handlers: T): T {
  if (!diag) return handlers;
  return Object.fromEntries(Object.entries(handlers).map(([k, f]) => [k, (...a: never[]) => (tally(`rpc ${k}`), f(...a))])) as T;
}
if (diag) {
  let expected = performance.now() + 5000;
  setInterval(async () => {
    const lag = Math.round(performance.now() - expected);
    expected = performance.now() + 5000;
    const cpu = process.cpuUsage();
    const jobs = (await core.jobs()).filter((j) => j.state === "running").map((j) => `${j.kind} ${Math.round(j.progress * 100)}%`);
    const playing = [...windows].map((w) => (w.current && core.view(w.current.path)?.playing) ?? "-").join("/");
    appendFileSync(diag, `${new Date().toISOString()} lag ${lag} ms, cpu ${Math.round((cpu.user + cpu.system) / 1000)} ms total, ${JSON.stringify(Object.fromEntries(calls))}, jobs [${jobs.join(", ")}], windows ${windows.size}, playing ${playing}\n`);
    calls.clear();
  }, 5000);
}

/** The window the recorder serves: the Record dialog's or narration's; while a take or narration is under way, it stays theirs. */
let recording: Win | undefined;
function recordFor(w: Win) {
  if (!recorder.busy()) recording = w;
}
function openRecord(w: Win, mode?: import("@beacon/ui").RecordMode) {
  if (recorder.busy()) return w.status("Already recording or narrating: stop it first");
  recording = w;
  void recorder.recordDialog(mode).catch((e: unknown) => w.status(errorText(e)));
}

/** A new editor window, a little down and right of the focused one; it shows the start screen until a project opens in it. */
function openWindow(): Win {
  const at = focused?.win.getFrame();
  const w = {} as Win;
  const rpc = BrowserView.defineRPC<import("@beacon/ui").AppRPC>({
    maxRequestTime: 120_000,
    handlers: {
      requests: counted({
        ...coreRequests(core, () => w.current?.path, (text) => w.status(text)),
        resync: async () => (w.current ? openedPayload(w, w.current.path) : undefined),
        init: async () => {
          const payload = {
            ...(await initPayload(core)),
            opened: w.current ? await openedPayload(w, w.current.path) : undefined,
            recent: projects.recentProjects(),
            projectsFolder: projects.projectsFolder(),
            newStandalone: projects.newStandalone(),
            keyLog: !!keyLog,
            socket,
            errorReportsNotice: reportsAvailable && !(await core.settings()).errorReportsNoticed,
            usageReportsNotice: usageAvailable && !(await core.settings()).usageReportsNoticed,
            ...(process.env.BEACON_CRASH_TEST === "window" ? { crashTest: true } : {}),
          };
          offerAtLaunch(w);
          return payload;
        },
        openDialog: () => reply(projects.openDialog),
        openRecent: ({ path }) => projects.openRecent(path),
        chooseFolder: async ({ start }) => (await Utils.openFileDialog({ canChooseFiles: false, canChooseDirectory: true, allowsMultipleSelection: false, startingFolder: start }))[0] || null,
        importFile: ({ path }) => replyWith(async () => (await projects.importFile(w, path))!),
        chooseFile: async ({ extensions }) => (await Utils.openFileDialog({ canChooseFiles: true, canChooseDirectory: false, allowsMultipleSelection: false, startingFolder: "~/", allowedFileTypes: extensions.join(",") }))[0] || null,
        startExport: (params) => reply(() => w.exports.startExport(params)),
        startRecording: (params) => (recordFor(w), reply(() => recorder.startRecording(params))),
        narrationDevices: async () => ({ ...(await core.recorderDevices()), sources: recorder.recordPrefs(), hear: recorder.narrationHear() }),
        openRecord: ({ mode }) => openRecord(w, mode),
        startNarration: (params) => (recordFor(w), reply(() => recorder.startNarration(params))),
        stopNarration: (params) => reply(() => recorder.stopNarration(params)),
        screenAllowed: () => core.recorderScreenAllowed().catch(() => false),
        feedbackDiagnostics: () => diagnosticsText(),
        sendFeedback: (params) => sendFeedback(params),
        recordAccess: async (sources) => {
          // The permissions are sent whatever happened: one source asked about may have been answered before another failed.
          const error = await askFor(core, sources).then(() => undefined, (e: unknown) => errorText(e));
          const devices = await core.recorderDevices();
          w.message("recordDevices", devices);
          return { permissions: devices.permissions, ...(error ? { error } : {}) };
        },
        recordPreview: (devices) => {
          recorder.clearFrames();
          return reply(() =>
            core.recorderPreview(devices, (e) => {
              if (!("devicesChanged" in e)) return recorder.previewEvent(e, (p) => w.message("recordPreview", p));
              void core.recorderDevices().then((d) => w.message("recordDevices", d), () => {});
            }),
          );
        },
        recordFrames: ({ after }) => recorder.newerFrames(after),
        testBeep: (params) => recorder.testBeep(params),
        checkSync: (params) => replyWith(() => recorder.checkSync(params)),
        setAppSettings: (next) => setAppSettings(next, w),
        newProject: ({ name, settings, standalone, folder }) => reply(() => projects.createProject(name, settings, standalone, folder)),
        saveAs: (params) => reply(() => projects.saveAs(w, params)),
        fetchResource: ({ id }) => replyWith(async () => (await core.fetchResource(id)).id),
        declineResource: async ({ id }) => setAppSettings({ declinedResources: [...new Set([...((await core.settings()).declinedResources ?? []), id])] }, w),
        shortcutSet: ({ action, keys, replace }) => replyWith(() => core.shortcutSet(action, keys, replace)),
        shortcutReset: ({ action }) => replyWith(() => core.shortcutReset(action)),
        memoryChange: (change) => replyWith(() => core.memoryChange(change)),
        appAction: ({ action }) => appAction(action, w),
        previewOpen: ({ asset }) => w.views.previewOpen(asset),
        previewView: ({ id, x, y, width, height, scale }) => w.views.previewView(id, { x, y, width, height }, scale),
        previewControl: ({ op, time }) => w.views.previewControl(op, time),
        renameProject: ({ name }) => reply(() => projects.renameProject(w, name)),
        showFile: ({ path, open }) => {
          if (open && openable(path)) Bun.spawn(["/usr/bin/open", "--", path]);
          else if (!open) Utils.showItemInFolder(path);
        },
        copyText: ({ text }) => Utils.clipboardWriteText(text),
        canvasMenu: () => menus.canvasMenu(),
        clipMenu: (params) => menus.clipMenu(params),
        importMedia: () => void projects.importMedia(w).catch((e: unknown) => w.status(errorText(e))),
        binMenu: (params) => menus.binMenu(params),
        tileMenu: (params) => void menus.tileMenu(params),
        recentMenu: ({ path }) => void menus.recentMenu(path),
        dropFiles: ({ files, time, track, timing }) => reply(() => projects.dropFiles(w, files, { time, track }, timing)),
        trackMenu: (params) => menus.trackMenu(params),
        sectionMenu: (params) => menus.sectionMenu(params),
        commentMenu: (params) => menus.commentMenu(params),
        captureFrame: () =>
          reply(async () => {
            if (!w.current) return;
            // Core saves in Settings' folder, or the project's media folder when it's gone: say which.
            const chosen = (await core.settings()).snapshotFolder;
            if (chosen && !existsSync(chosen)) w.status(`${chosen} is missing: saved in the project's media folder`);
            const r = await core.captureFrame(w.current.path);
            w.message("snapshotSaved", { path: r.path });
            w.message("media", { highlight: r.asset });
            void w.media.sendThumbs();
          }),
        canvasView: async ({ id, x, y, width, height, scale, surround }) => ({ fitPercent: await w.views.canvasView(id, { x, y, width, height }, scale, { surround }) }),
      }),
      messages: counted({
        shown: (s) => void (w.shown = s),
        pictures: ({ path }) => {
          if (w.current?.path !== path) return;
          w.current.bridge.sendWaveforms(true);
          w.media.resend();
        },
        keyLog: ({ line }) => keyLog && appendFileSync(keyLog, `${new Date().toISOString()} ${line}\n`),
        canvasMarks: ({ marks }) => w.views.marks(marks),
        windowError: ({ mechanism, type, message, stack }) => void reporter.report({ origin: "window", mechanism, type, message, ...(stack ? { stack } : {}) }),
      }),
    },
  });
  const win = new BrowserWindow({
    title: "Beacon",
    url: "views://mainview/index.html",
    rpc,
    // BEACON_OFFSCREEN=1 (the app tests): past every display's edge, still drawn and captured, never in the user's way.
    frame: { x: process.env.BEACON_OFFSCREEN === "1" ? -30_000 : (at?.x ?? 50) + 30, y: (at?.y ?? 30) + 30, width: at?.width ?? 1600, height: at?.height ?? 1000 },
    titleBarStyle: "hiddenInset",
    // Agents and tests can start the app without taking focus from the user.
    activate: process.env.BEACON_BACKGROUND !== "1",
  });
  let shut = false;
  // A closed window's project is still saved and closed after it, and tells it so: its page is gone, so that goes nowhere.
  const message: Send = (type, data) => {
    const send = shut ? undefined : win.webview?.rpc?.send;
    if (send) (send[type] as (d: typeof data) => void)(data);
  };
  const part = { core, message, status: (text: string) => message("status", { text }), current: () => w.current };
  Object.assign(w, { win, message, status: part.status, activate: () => win.activate(), views: createViews(part), media: createWindowMedia(part), exports: createExports(part) });
  windows.add(w);
  focused ??= w;
  // Coming back from another app, Electrobun gives the keys to the canvas's native view: shortcuts waited for a click.
  win.on("focus", () => {
    focusPage(win.ptr as Pointer);
    if (focused === w) return;
    focused = w;
    menus.setMenu();
  });
  win.on("close", () => {
    shut = true;
    windows.delete(w);
    if (focused === w) focused = [...windows].at(-1);
    void projects.closeWindow(w).catch(report);
    menus.setMenu();
  });
  return w;
}

openWindow();

// App-wide changes reach every window and the menus whether or not a project is open.
appBridge(core, broadcast, {
  shortcuts: (list) => void shortcutsChanged(list),
  settings: (s) => {
    reportsOn = s.errorReports !== false;
    if (!reportsOn) reporter.dropPending();
    for (const w of windows) if (w !== changedBy) w.message("appSettings", s);
  },
  job: (job) => {
    if (job.kind === "resource") return resourceJob(job);
    if (job.kind !== "export") return;
    // To the window that started it; an agent's to the focused one.
    const w = [...windows].find((x) => x.exports.owns(job.id)) ?? focused;
    w?.exports.exportJob(job);
  },
});
/** The windows a take's recording sent to the Dock, and the one it is recorded in: brought back after it. */
const sentToDock = new Set<Win>();
const recorder = createRecording({
  core,
  message: (type, data) => (recording ?? focused)?.message(type, data),
  status: (text) => (recording ?? focused)?.status(text),
  project: () => (recording ?? focused)?.current?.path,
  // Every window goes to the Dock while a take records, so none is in it unless brought back (to record Beacon
  // itself: hidden, the user had no way to). After, back come the window it was recorded in and those it put there:
  // one the user had in the Dock already stays there.
  window: {
    hide: () => {
      sentToDock.clear();
      const into = recording ?? focused;
      if (into) sentToDock.add(into);
      for (const w of windows) {
        if (w.win.isMinimized()) continue;
        sentToDock.add(w);
        w.win.minimize();
      }
    },
    show: () => {
      for (const w of sentToDock) {
        if (!windows.has(w)) continue;
        w.win.unminimize();
        w.win.show();
      }
      sentToDock.clear();
    },
    activate: () => (recording ?? focused)?.win.activate(),
  },
  setSettings: (patch) => setAppSettings(patch, recording ?? focused),
});

const server = serveCore(core, {
  path: socket,
  canOpen: (p) => !!winFor(resolve(p)),
  // The focused window's first: an agent's project_open without a path takes it.
  projects: () => [...(focused ? [focused] : []), ...[...windows].filter((w) => w !== focused)].flatMap((w) => (w.current ? [w.current.path] : [])),
  // Another Beacon found the project held by this one: its window comes forward.
  show: (p) => {
    const w = winFor(resolve(p));
    if (!w) throw new Error(`${p} isn't open here`);
    w.activate();
  },
});
core.setUiOpener((h, dialog, tab) => {
  const w = winFor(h) ?? focused;
  if (!w) return;
  if (dialog === null) w.message("closeDialogs", {});
  else if (dialog === "settings") void openSettings(w, tab);
  else if (dialog === "projectSettings") w.message("projectSettings", {});
  else if (dialog === "export") void w.exports.exportDialog().catch(report);
  else if (dialog === "exportSelection") void w.exports.exportDialog(true).catch(report);
  else if (dialog === "newProject") projects.newProject(w);
  else if (dialog === "record") openRecord(w);
});
core.setSnapshotter(async (h) => {
  const w = winFor(h) ?? focused;
  if (!w) throw new Error("no window shows the project");
  const png = await captureWindow(windowNumber(w.win.ptr as Pointer));
  const v = w.current?.view;
  // The capture is in pixels; the webview lays out in points from the window's top-left.
  const scale = v?.scale ?? 2;
  const canvas = v && { x: v.rect.x * scale, y: v.rect.y * scale, width: v.rect.width * scale, height: v.rect.height * scale };
  const s = w.shown;
  const text =
    s &&
    `${s.project}: ${s.tracks} tracks, ${s.clips} clips, ${s.comments} comments; playhead ${s.playhead.toFixed(2)} s; ` +
      `selected ${s.selection.length ? s.selection.join(", ") : "nothing"}; timeline ${s.timeline.start.toFixed(2)}–${s.timeline.end.toFixed(2)} s; ` +
      `tool panel ${s.tool ?? "closed"}; properties ${s.properties ?? "closed"}; ${s.waveforms} waveforms, ${s.thumbs} thumbnails`;
  return { png, canvas, scale, shown: text };
});

const initial = process.env.BEACON_PROJECT ?? process.argv.find((a) => a.endsWith(".beproj"));
if (initial) await projects.open(initial).catch((e) => status(String(e)));

let stopped = false;
/** Each quit's steps, timed, appended to ~/Library/Logs/beacon-quit.log: where a quit stalls. */
const quitLog = (step: string) => {
  try {
    appendFileSync(join(homedir(), "Library/Logs/beacon-quit.log"), `${new Date().toISOString()} ${step}\n`);
  } catch {}
};
// Stops decoders and playback, releases the project locks and the socket.
const quit = () => {
  if (stopped) return;
  stopped = true;
  quitLog("closing");
  server.stop();
  core.closeAll();
  quitLog("closed");
};
Electrobun.events.on("before-quit", quit);
// The Dock icon clicked with every window closed: the start screen again.
Electrobun.events.on("reopen", () => {
  if (!windows.size) openWindow();
});
// A project double-clicked in Finder, or dropped on the Dock icon.
Electrobun.events.on("open-url", (e: { data: { url: string } }) => {
  if (!e.data.url.startsWith("file://")) return;
  const path = decodeURIComponent(new URL(e.data.url).pathname).replace(/\/+$/, "");
  if (path.endsWith(".beproj")) projects.open(path).catch((err: unknown) => status(String(err)));
});
checkForUpdatesSoon(status, () => stopped);
process.on("exit", quit);
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
