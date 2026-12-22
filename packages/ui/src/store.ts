import { applyPatches, enablePatches } from "immer";
import { useSyncExternalStore } from "react";
import type { Patch, Project, Session } from "@beacon/model";
import type { PanelItem } from "./drop";
import type { ExportJob, ExportSheet, ImportingFiles, Init, Narrating, Opened, RecordedSheet, RecordSheet, SettingsSheet, TaskJob } from "./rpc";

enablePatches();

export interface ViewState {
  /** The document revision the replica is at. */
  rev?: number;
  /**
   * Something picked in the command palette (at revision `rev`): once what it added arrives, the properties panel puts
   * the caret in its first input. With `tab` (the properties tab stepped from by : [ and : ]), once the tab has changed.
   */
  focusInputs?: { rev: number; effect: boolean; at: number; tab?: string };
  init?: Init;
  opened?: Omit<Opened, "project" | "session" | "rev">;
  /** A replica of the main process's document, updated only by its patches. */
  project?: Project;
  session?: Session;
  status: string;
  waveforms: Record<string, Record<number, number[]>>;
  thumbs: Record<string, string>;
  /** The Media Bin's selected items ("Select in Media Bin" and Snapshot select one). */
  binSelected: string[];
  /** Media about to be deleted with the clips on the timeline that use it, waiting for the user to say yes. */
  deletingMedia?: { assets: string[]; clips: number };
  /** The track whose name is being edited. */
  renaming?: string;
  /** The timeline is to scroll to the selected clips (Reveal in Timeline). */
  reveal?: boolean;
  /** The clip whose name is being edited, on the timeline. */
  renamingClip?: string;
  /** The Media Bin item whose name is being edited. */
  renamingMedia?: string;
  /** The section picked on the timeline's Sections band (⌫ removes it). */
  section?: string;
  /** A section being named: a new one from `start` to `end` (seconds), or `id` renamed. */
  namingSection?: { id?: string; start: number; end: number };
  /** The comment picked in the Comments lane (⌫ removes it). */
  comment?: string;
  /** A comment being written: a new one from `start` (to `end`, seconds; none: at a moment), or `id` edited; `text`: a new one's opening words. */
  editingComment?: { id?: string; start: number; end?: number; text?: string };
  /** False after a save failed, until one succeeds. */
  saved?: boolean;
  /** Assets whose proxy is being made, and its progress 0-1. */
  preparing: Record<string, number>;
  /** Assets whose transcript is being made, and its progress 0-1. */
  transcribing: Record<string, number>;
  /** Assets whose takes OpenAI is judging (Remove Retakes), and its progress 0-1; and why it failed, for those it couldn't. */
  judging: Record<string, number>;
  judgeFailed: Record<string, string>;
  /** Analyses of media running (`<analyzer>:<asset>`, their progress 0–1), and why those that failed did. */
  analyzing: Record<string, number>;
  analysisFailed: Record<string, string>;
  /** Media whose transcript or proxy failed, and why: the import panel says so rather than Ready. */
  jobFailed: Record<string, string>;
  /** Captions asked for before the transcript was there: made when it is. */
  captionsPending?: boolean;
  /** Proxies finished since the current run of them began (the top bar's "N of M"). */
  prepared: number;
  /** Whether each asset has a proxy (a quick-to-seek copy). */
  proxies: Record<string, boolean>;
  /** Media whose file was moved or deleted. */
  missing: string[];
  /** Panel items and AI tools by use, most first (`Init.usedItems`): ⌘K's order. */
  usedItems: string[];
  /** App-wide choices (the transcriber), `Init.preferences`. */
  preferences: import("./transcripts-settings").PreferenceInfo[];
  /** When ⌘S last asked for a save (`app.save`): the title bar says the project is saved already. */
  confirmSaved?: number;
  /** Every action with its keys (`Init.shortcuts`). */
  shortcuts: import("@beacon/model").ShortcutInfo[];
  /** Settings › Memory (`Init.memory`), kept up to date as decisions are recorded. */
  memory?: import("@beacon/model").MemoryState;
  /** The command palette, while open. */
  palette?: boolean;
  /** File › Start Screen over the open project (without one it shows anyway). */
  startScreen?: boolean;
  /** What each agent working on the project said it is doing last, and when (ms): its toast while it works. */
  agentActivity: Record<string, { text: string; at: number }>;
  /** Project Settings, while open. */
  projectSettings?: boolean;
  /** A panel item being dragged onto media, and where the pointer is (client points). */
  dragging?: { item: PanelItem; x: number; y: number };
  /** The Export dialog, while open. */
  exportSheet?: ExportSheet;
  recordSheet?: RecordSheet;
  /** Help › Send Feedback… open. */
  feedback?: boolean;
  recordedSheet?: RecordedSheet;
  /** The narration being recorded, while it is. */
  narrating?: Narrating;
  /** The latest export, running or finished, until dismissed. */
  exportJob?: ExportJob;
  /** Features' background jobs, running or finished, until dismissed. */
  tasks: TaskJob[];
  /** Send to AI's runs started from this window, by job id: the app, the comments sent, and whether Terminal can open it again. */
  aiRuns: Record<string, { id: string; app: string; comments: string[]; resumable: boolean }>;
  /** Send to AI's picker, while open. */
  aiPicker?: boolean;
  /** Who does Ask AI and Send to AI, as just chosen (it is saved as it is read back): the button shows it at once. */
  aiChosen?: string;
  /** The AI panel by the timeline, while open, on its tab. */
  askAi?: "ask" | "history" | "credits";
  /** The keys of a sequence pressed so far (the leader key, :), its next keys shown until one is pressed. */
  leader?: string;
  /** Imports under way or just finished, by id, until their panel is dismissed. */
  imports: Record<string, ImportingFiles>;
  /** Imports whose panel was dismissed while their files were still read: their tiles stay, the panel doesn't come back. */
  importsHidden: string[];
  /** The Settings window, while open, with the app settings it opened with. */
  settings?: SettingsSheet;
  /** The last Snapshot's file, while its toast shows. */
  snapshot?: string;
  /** A notice being shown (what an import left out). */
  notice?: import("./rpc").Notice;
  /** The Media Bin preview, while open. */
  /** `tab`, `time`: Show Transcript opens it on the transcript, where the clip starts. */
  preview?: { asset: string; name: string; info: import("./media-preview").AssetPreviewInfo; tab?: "preview" | "transcript"; time?: number };
  /** Where the preview is playing. */
  previewClock: { time: number; playing: boolean };
  /** The New Project dialog, while open, with the name it offers. */
  newProject?: { name: string; folder: string; standalone: boolean };
  saveAs?: import("./project-name").SaveAsSheet;
  /** The dialog asking to download a resource (the speech model), and its download. */
  resource?: import("./resource").ResourceInfo;
  resourceJob?: import("./resource").ResourceJob;
  /** A callout double-clicked on the canvas: its text box takes focus. */
  editingText?: string;
  /** The colour picker's eyedropper is waiting for a click on the canvas: called with its colour (0-1 RGB), or nothing if it failed. */
  picking?: (rgb?: [number, number, number]) => void;
  /** The Media Bin's Sort by, and whether it is descending. */
  binSort: { by: BinSort; desc: boolean };
  /** The Media Bin's search, kind filter and layout. */
  bin: { query: string; kind: BinKind; view: "grid" | "list" };
}

export type BinSort = "name" | "added" | "created" | "dimensions" | "duration";
export type BinKind = "all" | "video" | "audio" | "image" | "recording";

/** The main dialogs (Export, Record, Settings, Project Settings, New Project, the palette) all closed. */
const NO_DIALOG: Partial<ViewState> = { startScreen: false, feedback: false, settings: undefined, projectSettings: false, exportSheet: undefined, newProject: undefined, recordSheet: undefined, palette: false };

/** One main dialog at a time: one opening (⌘E then ⌘R) takes the place of whichever was open. */
const opening = (opens: boolean, changes: Partial<ViewState>): Partial<ViewState> => (opens ? { ...NO_DIALOG, ...changes } : changes);

const AGENT_FAILURE_MS = 4000;
/** A review (Remove Silences, Retakes, Filler Words), Clean Audio or Music is open in the right column. */
export function reviewOpen(session: Session | undefined): boolean {
  const { auphonic, music, transcript } = (session?.features ?? {}) as { auphonic?: unknown; music?: unknown; transcript?: { silences?: unknown; retakes?: unknown } };
  return !!(auphonic || music || transcript?.silences || transcript?.retakes);
}

let state: ViewState = { status: "", usedItems: [], shortcuts: [], preferences: [], waveforms: {}, thumbs: {}, preparing: {}, transcribing: {}, judging: {}, judgeFailed: {}, analyzing: {}, analysisFailed: {}, jobFailed: {}, prepared: 0, proxies: {}, missing: [], binSelected: [], binSort: { by: "added", desc: false }, bin: { query: "", kind: "all", view: "grid" }, tasks: [], aiRuns: {}, agentActivity: {}, previewClock: { time: 0, playing: false }, imports: {}, importsHidden: [] };
const listeners = new Set<() => void>();
let statusTimer: ReturnType<typeof setTimeout> | undefined;
/** Long enough to read: 5 s, more for a long message, at most 10. */
export const statusSeconds = (text: string) => Math.min(10, Math.max(5, text.length / 12));

function set(next: Partial<ViewState>) {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

/** Asks the main process for a project's pictures; the window's host sets it. */
let askPictures: (path: string) => void = () => {};

export const replica = {
  get: () => state,
  /**
   * Asked only once the window has cleared them: pictures pushed when the project opened could land before the
   * reply to `init` that clears them (a large project's takes longer to come), and nothing would send them again.
   */
  askPicturesWith(fn: (path: string) => void) {
    askPictures = fn;
  },
  init(init: Init) {
    set({ init, usedItems: init.usedItems, shortcuts: init.shortcuts, memory: init.memory, preferences: init.preferences });
    if (init.opened) replica.opened(init.opened);
  },
  opened({ project, session, rev, ...rest }: Opened) {
    // The project shown again (its `opened` message and the reply to `init` both say so): its pictures are still its own.
    if (state.opened?.path === rest.path) return void set({ opened: rest, project, session, rev });
    set({ opened: rest, project, session, rev, palette: false, projectSettings: false, startScreen: false, waveforms: {}, thumbs: {}, preparing: {}, transcribing: {}, judging: {}, judgeFailed: {}, analyzing: {}, analysisFailed: {}, jobFailed: {}, captionsPending: false, prepared: 0, proxies: {}, missing: [], binSelected: [], imports: {}, importsHidden: [] });
    askPictures(rest.path);
  },
  /** Applies the next revision's patches; returns false when the replica can't (a gap, or patches that don't apply), so it must resync. */
  patches(patches: Patch[], rev?: number): boolean {
    if (!state.project) return false;
    // Already in a resynced copy.
    if (rev !== undefined && state.rev !== undefined && rev <= state.rev) return true;
    if (rev !== undefined && state.rev !== undefined && rev !== state.rev + 1) return false;
    try {
      set({ project: applyPatches(state.project, patches), rev: rev ?? state.rev });
      return true;
    } catch {
      return false;
    }
  },
  /** Replaces the document (and session) with the main process's, keeping the panels' pictures. */
  resynced({ project, session, rev }: Opened) {
    set({ project, session, rev });
  },
  /** Merges the session's changed keys; unchanged ones keep their identity, so views keyed on them don't redraw. */
  session(changes: Partial<Session>) {
    // Clips picked (in the preview, by ⌘A, by an agent) take over from a picked section: ⌫ is theirs then.
    const picked = changes.selection?.length && changes.selection !== state.session?.selection;
    if (!state.session) return;
    const session = { ...state.session, ...changes };
    // The AI panel gives the right column back to the properties of what was picked, and to a review as it opens.
    const opened = reviewOpen(session) && !reviewOpen(state.session);
    set({ session, ...(picked ? { section: undefined, comment: undefined } : {}), ...(picked || opened ? { askAi: undefined } : {}) });
  },
  media({ waveforms, thumbs, highlight, preparing, transcribing, judging, judgeFailed, analyzing, analysisFailed, jobFailed, proxies, missing }: { waveforms?: ViewState["waveforms"]; thumbs?: ViewState["thumbs"]; highlight?: string; preparing?: ViewState["preparing"]; transcribing?: ViewState["transcribing"]; judging?: ViewState["judging"]; judgeFailed?: ViewState["judgeFailed"]; analyzing?: ViewState["analyzing"]; analysisFailed?: ViewState["analysisFailed"]; jobFailed?: ViewState["jobFailed"]; proxies?: ViewState["proxies"]; missing?: string[] }) {
    set({
      // Only what came: a new object would redraw the timeline and the Media Bin for a progress message.
      ...(waveforms ? { waveforms: { ...state.waveforms, ...waveforms } } : {}),
      ...(thumbs ? { thumbs: { ...state.thumbs, ...thumbs } } : {}),
      ...(highlight ? { binSelected: [highlight] } : {}),
      ...(preparing ? { preparing, prepared: Object.keys(preparing).length ? state.prepared + Object.keys(state.preparing).filter((id) => !(id in preparing)).length : 0 } : {}),
      ...(transcribing ? { transcribing } : {}),
      ...(judging ? { judging } : {}),
      ...(judgeFailed ? { judgeFailed } : {}),
      ...(analyzing ? { analyzing } : {}),
      ...(analysisFailed ? { analysisFailed } : {}),
      ...(jobFailed ? { jobFailed: { ...state.jobFailed, ...jobFailed } } : {}),
      ...(proxies ? { proxies: { ...state.proxies, ...proxies } } : {}),
      ...(missing ? { missing } : {}),
    });
  },
  rename(track: string | undefined) {
    set({ renaming: track });
  },
  reveal(on: boolean) {
    set({ reveal: on });
  },
  renameClip(clip: string | undefined) {
    set({ renamingClip: clip });
  },
  saved(ok: boolean) {
    if (state.saved !== ok) set({ saved: ok });
  },
  askDeleteMedia(deleting: ViewState["deletingMedia"]) {
    set({ deletingMedia: deleting });
  },
  renameMedia(asset: string | undefined) {
    set({ renamingMedia: asset });
  },
  // A section and a comment are never picked together: ⌫ would take the one the user didn't mean.
  section(section: string | undefined) {
    if (section !== state.section) set({ section, ...(section ? { comment: undefined } : {}) });
  },
  nameSection(naming: ViewState["namingSection"]) {
    set({ namingSection: naming });
  },
  comment(comment: string | undefined) {
    if (comment !== state.comment) set({ comment, ...(comment ? { section: undefined } : {}) });
  },
  editComment(editing: ViewState["editingComment"]) {
    set({ editingComment: editing });
  },
  usedItems(usedItems: string[]) {
    set({ usedItems });
  },
  preferences(preferences: ViewState["preferences"]) {
    set({ preferences });
  },
  memory(memory: ViewState["memory"]) {
    set({ memory });
  },
  shortcuts(shortcuts: ViewState["shortcuts"]) {
    set({ shortcuts });
  },
  confirmSaved() {
    set({ confirmSaved: performance.now() });
  },
  focusInputs(effect: boolean | undefined, tab?: string) {
    set({ focusInputs: effect === undefined ? undefined : { rev: state.rev ?? 0, effect, at: performance.now(), tab } });
  },
  /** Opened only with a project: it lists what can be added to one. */
  palette(palette: boolean) {
    // A focus asked for before (an effect added, then undone at once) mustn't take the caret from the palette.
    set({ palette: palette && !!state.opened, ...(palette ? { focusInputs: undefined } : {}) });
  },
  /** What an agent working from a terminal says it is doing: its toast. */
  agentStatus(agent: string, text: string) {
    set({ agentActivity: { ...state.agentActivity, [agent]: { text, at: Date.now() } } });
  },
  dismissActivity(agent: string) {
    const { [agent]: _, ...rest } = state.agentActivity;
    set({ agentActivity: rest });
  },
  projectSettings(open: boolean) {
    set(opening(open && !!state.opened, { projectSettings: open && !!state.opened }));
  },
  /** Settings changed elsewhere: an open Settings window takes them. */
  appSettings(next: import("./rpc").AppSettings) {
    if (state.settings) set({ settings: { ...state.settings, ...next } });
  },
  /** The dialogs an agent can open (`ui_open`), closed. */
  closeDialogs() {
    set(NO_DIALOG);
  },
  drag(dragging: ViewState["dragging"]) {
    set({ dragging });
  },
  exportSheet(exportSheet: ExportSheet | undefined) {
    set(opening(!!exportSheet && !state.exportSheet, { exportSheet }));
  },
  startScreen(startScreen: boolean) {
    // Without a project it shows anyway: a flag set then would stay over the project opened next.
    if (startScreen && !state.opened) return;
    set(opening(startScreen && !state.startScreen, { startScreen }));
  },
  feedback(feedback: boolean) {
    set(opening(feedback && !state.feedback, { feedback }));
  },
  recordSheet(recordSheet: RecordSheet | undefined) {
    set(opening(!!recordSheet && !state.recordSheet, { recordSheet }));
  },
  recordDevices(devices: Pick<RecordSheet, "permissions" | "displays" | "cameras" | "microphones" | "outputs">) {
    const s = state.recordSheet;
    if (s) set({ recordSheet: { ...s, ...devices } });
  },
  recordedSheet(recordedSheet: RecordedSheet | undefined) {
    set({ recordedSheet });
  },
  narrating(narrating: Narrating | null) {
    set({ narrating: narrating ?? undefined });
  },
  exportJob(exportJob: ExportJob | undefined) {
    set({ exportJob });
  },
  taskJob(job: TaskJob) {
    set({ tasks: [...state.tasks.filter((t) => t.id !== job.id), job] });
  },
  leader(leader: string | undefined) {
    if (leader !== state.leader) set({ leader });
  },
  aiRun(job: string, run: { id: string; app: string; comments: string[]; resumable: boolean }) {
    set({ aiRuns: { ...state.aiRuns, [job]: run } });
  },
  aiChosen(run: string) {
    set({ aiChosen: run });
  },
  aiPicker(open: boolean) {
    set({ aiPicker: open });
  },
  askAi(tab: "ask" | "history" | "credits" | undefined) {
    set({ askAi: tab });
  },
  dismissTask(id: string) {
    set({ tasks: state.tasks.filter((t) => t.id !== id) });
  },
  importing(i: ImportingFiles) {
    if (state.importsHidden.includes(i.id) && i.state !== "reading") {
      const { [i.id]: _, ...imports } = state.imports;
      return set({ imports, importsHidden: state.importsHidden.filter((id) => id !== i.id) });
    }
    set({ imports: { ...state.imports, [i.id]: i } });
    // An agent's failed import is its to retry, not the user's to dismiss: it goes after a moment.
    if (i.agent && i.state === "failed") setTimeout(() => {
      const { [i.id]: _, ...imports } = state.imports;
      if (state.imports[i.id]?.state === "failed") set({ imports });
    }, AGENT_FAILURE_MS);
  },
  importsDismissed() {
    const reading = Object.values(state.imports).filter((i) => i.state === "reading");
    set({ imports: Object.fromEntries(reading.map((i) => [i.id, i])), importsHidden: reading.map((i) => i.id) });
  },
  sortBin(binSort: ViewState["binSort"]) {
    set({ binSort });
  },
  selectBin(binSelected: string[]) {
    set({ binSelected });
  },
  viewBin(bin: Partial<ViewState["bin"]>) {
    set({ bin: { ...state.bin, ...bin } });
  },
  snapshot(snapshot: ViewState["snapshot"]) {
    set({ snapshot });
  },
  notice(notice: ViewState["notice"]) {
    set({ notice });
  },
  preview(preview: ViewState["preview"]) {
    set({ preview, previewClock: { time: preview?.time ?? 0, playing: false } });
  },
  previewClock(previewClock: ViewState["previewClock"]) {
    set({ previewClock });
  },
  recent(recent: import("./rpc").RecentProject[]) {
    if (state.init) set({ init: { ...state.init, recent } });
  },
  newProject(newProject: ViewState["newProject"]) {
    set(opening(!!newProject && !state.newProject, { newProject }));
  },
  saveAs(saveAs: ViewState["saveAs"]) {
    set({ saveAs });
  },
  resource(resource: ViewState["resource"]) {
    // A finished or failed download isn't shown when the dialog opens again; a running one is.
    set({ resource, ...(state.resourceJob?.state === "running" ? {} : { resourceJob: undefined }) });
  },
  /** A download finished: the dialog has done its job. */
  resourceJob(resourceJob: ViewState["resourceJob"]) {
    set(resourceJob?.state === "done" ? { resourceJob: undefined, resource: undefined } : { resourceJob });
  },
  pick(picking: ViewState["picking"]) {
    set({ picking });
  },
  pendCaptions(captionsPending: boolean) {
    set({ captionsPending });
  },
  editText(editingText: string | undefined) {
    set({ editingText });
  },
  settings(settings: SettingsSheet | undefined) {
    set(opening(!!settings && !state.settings, { settings }));
  },
  status(status: string) {
    clearTimeout(statusTimer);
    set({ status });
    if (status) statusTimer = setTimeout(() => set({ status: "" }), statusSeconds(status) * 1000);
  },
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useView<T>(pick: (s: ViewState) => T): T {
  return useSyncExternalStore(replica.subscribe, () => pick(state));
}
