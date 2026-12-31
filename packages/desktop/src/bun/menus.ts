import { existsSync } from "node:fs";
import { basename, dirname, extname } from "node:path";
import { ApplicationMenu, ContextMenu, Utils } from "electrobun/main";
import { agentName, chordOf, keyOfCode, keysLabel, locateTrack, menuKey, MODIFIERS, SECTION_COLORS, walkClips, type HistorySteps, type Keys, type ShortcutInfo } from "@beacon/core";
import { LABEL_COLORS, previewTime } from "@beacon/features";
import { ticksToSeconds } from "@beacon/model";
import { copiedIds, tileChoice, tileMenuItems, type TileMenu } from "@beacon/ui";
import { errorText, type App } from "./app";

export interface MenusApp extends App {
  /** Every action with its keys, the user's over the defaults. */
  shortcuts(): ShortcutInfo[];
  /** Open Recent's projects, newest first. */
  recent(): { path: string }[];
  openRecent(path: string): void;
  clearRecent(): void;
  /** The start screen's right-click: off the list, or to the Trash after asking. */
  removeRecent(path: string): void;
  trashProject(path: string): Promise<void>;
  /** The app's own actions ("app.export"), from menus, the palette or keys. */
  appAction(id: string): void;
  /** Opens the medium's preview on its transcript, at `time` (its seconds). */
  showTranscript(asset: string, time: number): void;
  /** ⌘Q: close everything before Electrobun exits. */
  quit(): void;
}

type Item = { label: string; action?: string; accelerator?: string; enabled?: boolean; checked?: boolean; submenu?: MenuEntry[] };
type MenuEntry = Item | { type: "separator" } | { role: string; accelerator?: string };

const SEPARATOR = { type: "separator" as const };

/** A shortcut as a menu key equivalent ("shift+command+t"), for keys Electrobun's menus understand. */
function accelerator(keys: Keys): string | undefined {
  const chord = chordOf(keys);
  if (!chord) return undefined;
  // Electrobun's names for keys that aren't a character; ⇥ has none.
  const NAMES: Record<string, string> = { Backspace: "backspace", Delete: "delete", Enter: "enter", Escape: "escape", Space: "space", ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
  const typed = keyOfCode(chord.code);
  const key = NAMES[chord.code] ?? (typed?.length === 1 ? typed : undefined);
  if (!key) return undefined;
  const mods = chord.mods.split("+");
  return [...MODIFIERS.filter((m) => mods.includes(m)), key].join("+");
}

const capitalised = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** The Edit menu's Undo, Redo and agents' undo, naming the step and who (the user, 2026-11-05): "Undo Split", "Undo Claude Code's Change: Split". */
function undoLabels(steps: HistorySteps | undefined): [string, string, string] {
  const mine = steps?.undo.findLast((s) => s.author === undefined);
  const again = steps?.redo.find((s) => s.author === undefined);
  const theirs = steps?.undo.findLast((s) => s.author !== undefined);
  return [
    mine ? `Undo ${mine.label}` : "Undo",
    again ? `Redo ${again.label}` : "Redo",
    theirs ? `Undo ${agentName(theirs.author!)}'s Change: ${theirs.label}` : "Undo Agents' Last Change",
  ];
}

/** The application menu and the context menus (clip, canvas, Media Bin, track), and what their items do. */
export function createMenus(app: MenusApp) {
  const { core, message, status } = app;
  const fail = (err: unknown) => status(errorText(err));

  /**
   * A menu item for an action, showing its first key. With ⌘ or ⌃ the key is the item's key equivalent: the app's
   * own actions run here; commands hand the key back to the window, whose keymap runs them (so a text field that
   * has focus keeps its keys). Other keys would type into text fields, so they are written after the name instead.
   * A context menu's item runs its action whatever the key, on the selection it was opened for.
   */
  function item(id: string, opts: { label?: string; enabled?: boolean; context?: boolean } = {}): Item {
    const s = app.shortcuts().find((x) => x.id === id);
    const label = opts.label ?? s?.name ?? id;
    const keys = s?.keys[0];
    const accel = keys && menuKey(keys) ? accelerator(keys) : undefined;
    const chord = keys && chordOf(keys);
    const enabled = opts.enabled === undefined ? {} : { enabled: opts.enabled };
    if (accel && chord) return { label, accelerator: accel, action: id.startsWith("app.") || opts.context ? `act:${id}` : `key:${chord.mods}|${chord.code}`, ...enabled };
    return { label: keys ? `${label}  (${keysLabel(keys)})` : label, action: `act:${id}`, ...enabled };
  }
  const action = (id: string, opts: { label?: string; enabled?: boolean } = {}) => item(id, { ...opts, context: true });

  /** An action from a menu item: the app's own, or a command on the open project. */
  function runAction(id: string) {
    if (id.startsWith("app.")) return app.appAction(id);
    const current = app.current();
    if (!current) return;
    const h = current.path;
    const s = app.shortcuts().find((x) => x.id === id);
    // The window opens the comment's editor at the playhead: its text is typed before it is added.
    if (id === "edit.addComment") return message("commentAction", { op: "new" });
    // On the selection (the clicked clip, from the clip menu); its text, too, is typed before it's added.
    if (id === "edit.commentOnClip")
      return void core.session(h).then((s) => (s.selection[0] ? message("commentAction", { comment: s.selection[0], op: "clip" }) : status("Select a clip to comment on")), fail);
    if (id === "project.undo") core.undo(h).catch(fail);
    else if (id === "project.redo") core.redo(h).catch(fail);
    else if (id === "project.undoAgents") core.undoAgents(h).catch(fail);
    else if (s) core.run(h, s.command, s.args ?? {}).catch(fail);
  }

  let shown = "";
  /** The menu bar, for the focused project: the safe areas it shows and its undo steps are read first. */
  function setMenu() {
    const current = app.current();
    if (!current) return buildMenu(undefined, undefined);
    Promise.all([core.session(current.path), core.history(current.path)]).then(
      ([s, history]) => buildMenu((s.features["safe-areas"] as { layout?: string } | undefined)?.layout, history.steps),
      () => buildMenu(undefined, undefined),
    );
  }

  /** After an edit, undo or redo: the Edit menu's names follow the steps, rebuilt only when they change. */
  function historyChanged() {
    const current = app.current();
    if (!current) return;
    core.history(current.path).then((history) => {
      if (undoLabels(history.steps).join("|") !== shown) setMenu();
    }, () => {});
  }

  function buildMenu(safeArea: string | undefined, steps: HistorySteps | undefined) {
    const [undoLabel, redoLabel, agentsLabel] = undoLabels(steps);
    shown = [undoLabel, redoLabel, agentsLabel].join("|");
    const agentStep = steps?.undo.findLast((s) => s.author !== undefined);
    const open = !!app.current();
    const recent = app.recent();
    ApplicationMenu.setApplicationMenu([
      {
        submenu: [
          { role: "about" },
          item("app.checkUpdates"),
          SEPARATOR,
          item("app.settings"),
          item("app.shortcuts"),
          SEPARATOR,
          { role: "hide" },
          { role: "hideOthers" },
          SEPARATOR,
          { label: "Quit Beacon", action: "quit", accelerator: "command+q" },
        ],
      },
      {
        label: "File",
        submenu: [
          item("app.new"),
          item("app.open"),
          {
            label: "Open Recent",
            submenu: [
              ...recent.map(({ path }) => ({ label: basename(path, ".beproj"), action: `recent:${path}` })),
              ...(recent.length ? [SEPARATOR] : []),
              { label: "Clear Menu", action: "recentClear", enabled: recent.length > 0 },
            ],
          },
          item("app.startScreen"),
          SEPARATOR,
          item("app.saveAs", { enabled: open }),
          item("app.reveal", { enabled: open }),
          SEPARATOR,
          item("app.import"),
          item("app.record"),
          SEPARATOR,
          item("app.export"),
          item("app.exportSelection"),
        ],
      },
      {
        label: "Edit",
        submenu: [
          item("project.undo", { label: undoLabel }),
          item("project.redo", { label: redoLabel }),
          item("project.undoAgents", { label: agentsLabel, enabled: !!agentStep }),
          SEPARATOR,
          // Cut, copy and paste stay roles: they reach the webview as clipboard events, which run the edit actions there and keep text fields working.
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          item("edit.delete"),
          item("edit.rippleCut"),
          // WKWebView swallows ⌘⌫ before the page sees it: the menu owns the key and hands it back to the window's keymap, as for every command.
          item("edit.rippleDelete"),
          item("edit.duplicate"),
          SEPARATOR,
          item("edit.silenceAudio"),
          item("edit.restoreAudio"),
          item("edit.addAudioPoint"),
          SEPARATOR,
          item("edit.split"),
          item("edit.splitAll"),
          item("edit.unlink"),
          SEPARATOR,
          item("edit.lockTrack"),
          item("edit.muteTrack"),
          SEPARATOR,
          { label: "Select", submenu: [item("selection.all"), item("selection.side:left", { label: "All Timeline to Left" }), item("selection.side:right", { label: "All Timeline to Right" })] },
          item("selection.clear"),
          { label: "Playhead", submenu: [item("edit.trimToPlayhead:start"), item("edit.trimToPlayhead:end")] },
          SEPARATOR,
          item("edit.addComment"),
          item("edit.commentOnClip"),
          SEPARATOR,
          item("app.projectSettings", { enabled: open }),
        ],
      },
      {
        label: "View",
        submenu: [
          item("timeline.snapping", { label: "Enable Timeline Snapping" }),
          item("canvas.snapping", { label: "Enable Canvas Snapping" }),
          SEPARATOR,
          {
            label: "Safe Areas",
            submenu: [
              { ...item("safeAreas.show:none", { label: "None", enabled: open }), checked: open && !safeArea },
              SEPARATOR,
              ...(
                [
                  ["tiktok", "TikTok"],
                  ["reels", "Instagram Reels"],
                  ["shorts", "YouTube Shorts"],
                ] as const
              ).map(([id, label]) => ({ ...item(`safeAreas.show:${id}`, { label, enabled: open }), checked: safeArea === id })),
            ],
          },
          SEPARATOR,
          item("timeline.zoom:in"),
          item("timeline.zoom:out"),
          item("timeline.zoom:fit"),
        ],
      },
      { label: "Tools", submenu: [item("app.palette"), SEPARATOR, item("app.narration", { enabled: open })] },
      {
        label: "Window",
        submenu: [
          { role: "minimize", accelerator: "command+m" },
          { role: "zoom" },
          // Beacon's own, keyless by default: ⌘W pressed out of habit mid-edit closed the project.
          item("app.closeWindow"),
          SEPARATOR,
          { role: "toggleFullScreen", accelerator: "control+command+f" },
          { role: "bringAllToFront" },
        ],
      },
      { label: "Help", submenu: [item("app.feedback", { label: "Send Feedback…" }), item("app.diagnostics")] },
    ]);
  }

  ApplicationMenu.on("application-menu-clicked", (e) => {
    const action = (e as { data?: { action?: string } }).data?.action;
    if (action === "recentClear") return app.clearRecent();
    // Its own item rather than the Quit role, which ⌘Q did not reach (2026-10-12): close everything, then let Electrobun exit.
    if (action === "quit") {
      app.quit();
      return void Utils.quit();
    }
    if (action?.startsWith("key:")) {
      const [mods, code] = action.slice(4).split("|") as [string, string];
      const has = (m: string) => mods.split("+").includes(m);
      return message("key", { code, meta: has("command"), shift: has("shift"), alt: has("option"), ctrl: has("control") });
    }
    if (action?.startsWith("recent:")) {
      message("startScreen", { open: false });
      return app.openRecent(action.slice(7));
    }
    if (action?.startsWith("act:")) runAction(action.slice(4));
  });

  /** Whether a command or action would do anything now (the clicked clip is selected): the features decide, not a list of clip types. */
  const applies = (h: string, command: string, args: unknown = {}) => core.run(h, command, args, { dryRun: true }).then(() => true, () => false);

  /** Right-click on the canvas away from any clip. */
  async function canvasMenu() {
    const current = app.current();
    if (!current) return;
    const clipboard = !!(await core.session(current.path)).clipboard;
    ContextMenu.showContextMenu([action("app.projectSettings"), SEPARATOR, action("edit.paste", { enabled: clipboard }), action("canvas.zoom:fit", { label: "Zoom to Fit" })]);
  }

  /** The clip menu, acting on the selection (the clicked clip is selected first). */
  async function clipMenu({ clip, canvas }: { clip: string; canvas?: boolean }) {
    const current = app.current();
    if (!current) return;
    const h = current.path;
    const own = (label: string, op: string) => ({ label, action: `clip:${op}:${clip}` });
    // Inside an opened group the clicked clip is one of its own.
    const target = [...walkClips(core.doc(h).tracks, core.registry)].find((l) => l.clip.id === clip)?.clip;
    const labelled = (target?.props.label as { color?: string | null } | undefined)?.color ?? null;
    const colors = [...LABEL_COLORS, null].map((color) => ({ ...own(color ? capitalised(color) : "Default", `label=${color ?? "none"}`), checked: labelled === color }));
    const [presets, open, ungroup, group, unstitch, stitch, angle] = await Promise.all([
      commentPresets(),
      applies(h, "group.open", { clip }),
      applies(h, "edit.ungroup"),
      applies(h, "edit.group"),
      applies(h, "edit.unstitch"),
      applies(h, "edit.stitch"),
      applies(h, "angles.add", { camera: clip }),
    ]);
    const visual = !!target && core.registry.hasTrait(target.type, "visual");
    const source = target?.assetId ? core.doc(h).assets[target.assetId] : undefined;
    const said = !!source && !!core.registry.jobAnalyzers.get("transcript")?.applies(source);
    const grouping = [...(open ? [action("group.open")] : []), ...(ungroup ? [action("edit.ungroup")] : group ? [action("edit.group")] : []), ...(unstitch ? [action("edit.unstitch")] : stitch ? [action("edit.stitch")] : [])];
    // The user's own order (2026-10-21): what they reach for first, the rest under More.
    ContextMenu.showContextMenu([
      { label: "Add Color Label", submenu: colors },
      ...(target && core.registry.group(target.type, "name") ? [own("Rename…", "rename")] : []),
      SEPARATOR,
      action("edit.cut"),
      action("edit.copy"),
      own("Copy ID", "copyId"),
      action("edit.commentOnClip"),
      // The user's own comments, a click away (the user, 2026-12-22).
      { label: "Comment Presets", submenu: [...presets.map((text, i) => own(text, `preset=${i}`)), ...(presets.length ? [SEPARATOR] : []), own("Edit Presets…", "presets")] },
      ...(said ? [own("Show Transcript", "transcript")] : []),
      SEPARATOR,
      action("edit.delete"),
      ...(target?.linkId ? [SEPARATOR, action("edit.unlink")] : []),
      ...(angle ? [SEPARATOR, own("New Angle Here", "angle")] : []),
      SEPARATOR,
      action("edit.copyProperties"),
      action("edit.pasteProperties"),
      SEPARATOR,
      {
        label: "More",
        submenu: [
          action("edit.rippleCut"),
          action("edit.rippleDelete"),
          ...(target?.linkId ? [SEPARATOR, action("edit.deleteAudio"), action("edit.deleteVideo")] : []),
          ...(visual ? [SEPARATOR, action("edit.addAnimationAcross")] : []),
          ...(grouping.length ? [SEPARATOR, ...grouping] : []),
        ],
      },
      // From the canvas, where media usually covers it all, the canvas's own items too.
      ...(canvas ? [SEPARATOR, action("app.projectSettings"), action("canvas.zoom:fit", { label: "Zoom to Fit" })] : []),
    ]);
  }

  function binMenu({ asset, assets }: { asset?: string; assets?: string[] }) {
    const current = app.current();
    if (!current) return;
    const unused = { label: "Remove Unused Media", action: "media:removeUnused:" };
    if (!asset) return void ContextMenu.showContextMenu([action("app.import"), SEPARATOR, unused]);
    const used = [...walkClips(core.doc(current.path).tracks, core.registry)].some((l) => l.clip.assetId === asset);
    const own = (label: string, op: string, enabled = true) => ({ label, action: `media:${op}:${asset}`, enabled });
    // One of several selected: Add and Delete act on all of them.
    const all = (label: string, op: string) => ({ label: assets ? `${label} (${assets.length})` : label, action: `media:${op}:${(assets ?? [asset]).join(",")}`, enabled: true });
    const a = core.doc(current.path).assets[asset];
    const proxyable = !!a && !!core.registry.jobAnalyzers.get("proxy")?.applies(a);
    const hasProxy = core.derived(current.path, asset, "proxy") !== undefined;
    const making = asset in current.bridge.proxies.queued || asset in current.bridge.proxies.jobs;
    const missing = !!a && !existsSync(a.path);
    ContextMenu.showContextMenu([
      ...(missing ? [own("Locate Media…", "locate"), SEPARATOR] : []),
      all("Add to Timeline at Playhead", "add"),
      all("Add to End of Timeline", "addEnd"),
      ...(proxyable ? [{ label: "Proxy Video", submenu: [own("Create Proxy Video", "proxyCreate", !hasProxy && !making), own("Delete Proxy Video", "proxyDelete", hasProxy || making)] }] : []),
      SEPARATOR,
      all("Delete", "delete"),
      unused,
      own("Rename…", "rename"),
      // Only what was imported from elsewhere: a recording's streams are clips of their own.
      ...(a && a.kind !== "recording" ? [own("Replace Media…", "replace")] : []),
      SEPARATOR,
      own("Reveal in Finder", "reveal"),
      own("Reveal in Timeline", "select", used),
    ]);
  }

  async function removeUnused(h: string) {
    const before = Object.keys(core.doc(h).assets).length;
    await core.run(h, "edit.removeUnusedMedia", {});
    const n = before - Object.keys(core.doc(h).assets).length;
    status(`Removed ${n} unused ${n === 1 ? "medium" : "media"} from the Media Bin (the files stay on disk)`);
  }

  /** A track on the timeline or inside a group, and whether it is a timeline one. */
  function trackAt(h: string, id: string) {
    const doc = core.doc(h);
    try {
      const { track, list } = locateTrack(doc, id, core.registry);
      return { track, top: list === doc.tracks, index: list.indexOf(track) };
    } catch {
      return undefined;
    }
  }

  function trackMenu({ track }: { track: string | null }) {
    const current = app.current();
    if (!current) return;
    if (track === null) {
      ContextMenu.showContextMenu([
        { label: "Insert Track", action: "track:insertTop:" },
        { label: "Remove All Empty Tracks", action: "track:removeEmpty:" },
        { label: "Tidy Rows", action: "track:tidy:" },
        SEPARATOR,
        action("edit.lockTrack"),
        action("edit.muteTrack"),
        SEPARATOR,
        action("timeline.snapping", { label: "Enable Timeline Snapping" }),
      ]);
      return;
    }
    const found = trackAt(current.path, track);
    if (!found) return;
    const { track: t, top } = found;
    const own = (label: string, op: string) => ({ label, action: `track:${op}:${track}` });
    ContextMenu.showContextMenu([
      // A group's own tracks come with it; tracks are added on the main timeline.
      ...(top ? [own("Insert Track Above", "insertAbove"), own("Insert Track Below", "insertBelow"), SEPARATOR] : []),
      own("Rename…", "rename"),
      own(t.locked ? "Unlock Track" : "Lock Track", "lock"),
      own(t.magnetic ? "Disable Magnetic Track" : "Enable Magnetic Track", "magnetic"),
      own(t.hidden ? "Enable Track" : "Disable Track", "hidden"),
      SEPARATOR,
      own("Remove Track", "remove"),
      own("Remove All Empty Tracks", "removeEmpty"),
      own("Tidy Rows", "tidy"),
    ]);
  }

  function sectionMenu({ section }: { section: string }) {
    if (!app.current()) return;
    const own = (label: string, op: string) => ({ label, action: `section:${op}:${section}` });
    const chosen = core.doc(app.current()!.path).sections.find((s) => s.id === section)?.color;
    const colours = [
      { label: "Automatic", action: `section:color-auto:${section}`, checked: !chosen },
      SEPARATOR,
      ...SECTION_COLORS.map((c) => ({ label: c[0]!.toUpperCase() + c.slice(1), action: `section:color-${c}:${section}`, checked: chosen === c })),
    ];
    ContextMenu.showContextMenu([own("Rename…", "rename"), { label: "Colour", submenu: colours }, SEPARATOR, own("Delete Section", "remove")]);
  }

  function commentMenu({ comment }: { comment: string }) {
    if (!app.current()) return;
    const own = (label: string, op: string) => ({ label, action: `comment:${op}:${comment}` });
    const c = core.doc(app.current()!.path).comments.find((x) => x.id === comment);
    ContextMenu.showContextMenu([own("Edit…", "edit"), own(c?.end === undefined ? "Make a Stretch" : "Make a Moment", "span"), SEPARATOR, own("Delete Comment", "remove")]);
  }

  /** Track menu items, as track commands. */
  function trackAction(h: string, op: string, track: string) {
    const found = track ? trackAt(h, track) : undefined;
    const t = found?.track;
    const index = found?.index ?? -1;
    const name = "";
    if (op === "insertTop") void core.run(h, "track.add", { name }, { label: "Insert Track" }).catch(fail);
    else if (op === "removeEmpty") void core.run(h, "track.removeEmpty", {}, { label: "Remove All Empty Tracks" }).catch(fail);
    else if (op === "tidy") void core.run(h, "track.tidy", {}, { label: "Tidy Rows" }).catch(fail);
    else if (!t) return;
    else if ((op === "insertAbove" || op === "insertBelow") && !found?.top) return;
    else if (op === "insertAbove") void core.run(h, "track.add", { name, index: index + 1 }, { label: "Insert Track" }).catch(fail);
    else if (op === "insertBelow") void core.run(h, "track.add", { name, index }, { label: "Insert Track" }).catch(fail);
    else if (op === "rename") message("rename", { track });
    else if (op === "lock") void core.run(h, "track.set", { track, locked: !t.locked }, { label: t.locked ? "Unlock Track" : "Lock Track" }).catch(fail);
    else if (op === "magnetic") void core.run(h, "track.set", { track, magnetic: !t.magnetic }, { label: "Magnetic Track" }).catch(fail);
    else if (op === "hidden") void core.run(h, "track.set", { track, hidden: !t.hidden }, { label: t.hidden ? "Enable Track" : "Disable Track" }).catch(fail);
    else if (op === "remove") void core.run(h, "track.remove", { track }, { label: "Remove Track" }).catch(fail);
  }

  /** A file picked in Finder for the asset, starting where its file is (or was). */
  async function pickFor(path: string, types: string): Promise<string | undefined> {
    let start = dirname(path);
    while (!existsSync(start) && start !== "/") start = dirname(start);
    const [file] = await Utils.openFileDialog({ canChooseFiles: true, canChooseDirectory: false, allowsMultipleSelection: false, startingFolder: start, allowedFileTypes: types });
    return file || undefined;
  }

  /** Locate Media…: the moved file. */
  async function locateMedia(h: string, asset: string) {
    const a = core.doc(h).assets[asset];
    const file = a && (await pickFor(a.path, extname(a.path).slice(1)));
    if (!file) return;
    await core.relink(h, asset, file);
    status(`Found ${basename(file)}`);
  }

  /** Replace Media…: another file of the same kind. */
  async function replaceMedia(h: string, asset: string) {
    const a = core.doc(h).assets[asset];
    if (!a) return;
    const types = [...core.registry.importers.values()].filter((i) => i.kind === a.kind).flatMap((i) => i.extensions.map((e) => e.slice(1)));
    const file = await pickFor(a.path, types.join(","));
    if (!file) return;
    await core.replace(h, asset, file);
    status(`Replaced with ${basename(file)}`);
  }

  /** Media Bin menu items. */
  function mediaAction(h: string, op: string, asset: string) {
    if (op === "removeUnused") return void removeUnused(h).catch(fail);
    const ids = asset.split(",");
    if (op === "add") return void core.run(h, "edit.addMedia", { asset: ids }).catch(fail);
    if (op === "addEnd") return void core.run(h, "edit.addMedia", { asset: ids, end: true }).catch(fail);
    if (op === "delete") return message("deleteMedia", { assets: ids });
    const a = core.doc(h).assets[asset];
    if (!a) return;
    if (op === "rename") message("renameMedia", { asset });
    else if (op === "reveal") Utils.showItemInFolder(a.path);
    else if (op === "select") void core.run(h, "edit.selectMedia", { asset }).then(() => message("revealSelection", {})).catch(fail);
    else if (op === "proxyCreate") void core.analyze(h, "proxy", asset).catch(fail);
    else if (op === "proxyDelete") void core.forget(h, "proxy", asset).catch(fail);
    else if (op === "locate") void locateMedia(h, asset).catch(fail);
    else if (op === "replace") void replaceMedia(h, asset).catch(fail);
  }

  /** The comment presets (Settings › General), as the clip menu lists them. */
  async function commentPresets(): Promise<string[]> {
    const value = (await core.preferences()).find((p) => p.id === "commentPresets")?.value;
    try {
      const list: unknown = JSON.parse(value ?? "[]");
      return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : [];
    } catch {
      return [];
    }
  }

  /**
   * A comment preset on the clicked clip, or the selection it is in, as Comment on Clip's: over them, its text after
   * their ids. Added at once; one ending in … opens the comment box with its text to finish instead.
   */
  async function presetComment(h: string, clip: string, i: number) {
    const text = (await commentPresets())[i];
    if (!text) return;
    if (text.endsWith("…")) return message("commentAction", { comment: clip, op: "preset", text: text.slice(0, -1) });
    const s = await core.session(h);
    if (s.group) return status("Close the group (⌃⇧U) to add a comment");
    const ids = copiedIds(s.selection, clip).split(", ");
    const on = core.doc(h).tracks.flatMap((t) => t.clips).filter((c) => ids.includes(c.id));
    if (!on.length) return;
    const start = ticksToSeconds(Math.min(...on.map((c) => c.start)));
    const end = ticksToSeconds(Math.max(...on.map((c) => c.start + c.duration)));
    await core.run(h, "comment.add", { start, end, text: `[${on.map((c) => c.id).join(", ")}] ${text}` }, { label: "Add Comment" });
  }

  /** The clip menu's own items, on the clicked clip. */
  function clipAction(h: string, op: string, clip: string) {
    if (op.startsWith("preset=")) return void presetComment(h, clip, Number(op.slice(7))).catch(fail);
    if (op === "presets") return app.appAction("app.settings:general");
    const run = (command: string, args: unknown = {}) => void core.run(h, command, args).catch(fail);
    if (op.startsWith("label=")) run("edit.label", { color: op === "label=none" ? null : op.slice(6) });
    if (op === "rename") message("renameClip", { clip });
    if (op === "angle") run("angles.add", { camera: clip });
    if (op === "transcript") {
      const c = [...walkClips(core.doc(h).tracks, core.registry)].find((l) => l.clip.id === clip)?.clip;
      if (c?.assetId) app.showTranscript(c.assetId, previewTime(core.doc(h).assets[c.assetId]!, c));
    }
    if (op === "copyId")
      void core.session(h).then((s) => {
        const ids = copiedIds(s.selection, clip);
        Utils.clipboardWriteText(ids);
        status(`Copied ${ids}`);
      });
  }

  /** The tile whose menu is shown: its item ids have colons, so the click names only the choice. */
  let tile: TileMenu | undefined;

  /** A tool panel tile's menu: add it as its double-click does, or star it. */
  async function tileMenu(t: TileMenu) {
    const current = app.current();
    if (!current) return;
    tile = t;
    const adds = await applies(current.path, t.command, t.args);
    ContextMenu.showContextMenu(tileMenuItems(t).map(([label, choice]) => ({ label, action: `tile:${choice}`, enabled: choice !== "add" || adds })));
  }

  /** The recent project whose menu is shown, kept here as a path may have colons. */
  let recentShown: string | undefined;

  /** A recent project's menu on the start screen. */
  function recentMenu(path: string) {
    recentShown = path;
    ContextMenu.showContextMenu([
      { label: "Open", action: "recent-menu:open" },
      { label: "Show in Finder", action: "recent-menu:reveal" },
      SEPARATOR,
      { label: "Remove from Recent Projects", action: "recent-menu:remove" },
      { label: "Move to Trash…", action: "recent-menu:trash" },
    ]);
  }

  ContextMenu.on("context-menu-clicked", (e) => {
    const chosen = String((e as { data?: { action?: string } }).data?.action ?? "");
    if (chosen.startsWith("act:")) return runAction(chosen.slice(4));
    if (chosen.startsWith("recent-menu:") && recentShown) {
      const path = recentShown;
      const op = chosen.slice(12);
      if (op === "open") {
        // Shown over a project (File › Start Screen), it goes back to it, as a click on the project does.
        message("startScreen", { open: false });
        return app.openRecent(path);
      }
      if (op === "reveal") return Utils.showItemInFolder(path);
      if (op === "remove") return app.removeRecent(path);
      if (op === "trash") return void app.trashProject(path).catch(fail);
      return;
    }
    const current = app.current();
    if (!current) return;
    if (chosen.startsWith("tile:") && tile) return void tileChoice(core, current.path, tile, chosen.slice(5)).catch(fail);
    const [kind, op, id] = chosen.split(":") as [string, string, string];
    if (kind === "track") trackAction(current.path, op, id);
    else if (kind === "media") mediaAction(current.path, op, id);
    else if (kind === "clip") clipAction(current.path, op, id);
    else if (kind === "section") {
      if (op === "remove") void core.run(current.path, "section.remove", { section: id }, { label: "Delete Section" }).catch(fail);
      else if (op.startsWith("color-")) {
        const color = op.slice(6);
        void core.run(current.path, "section.set", { section: id, color: color === "auto" ? null : color }, { label: "Section Colour" }).catch(fail);
      } else message("sectionAction", { section: id, op: "rename" });
    } else if (kind === "comment") {
      if (op === "remove") void core.run(current.path, "comment.remove", { comment: id }, { label: "Delete Comment" }).catch(fail);
      else if (op === "span") void core.run(current.path, "comment.span", { comment: id }).catch(fail);
      else message("commentAction", { comment: id, op: "edit" });
    }
  });

  return { setMenu, historyChanged, canvasMenu, clipMenu, binMenu, trackMenu, sectionMenu, commentMenu, tileMenu, recentMenu };
}
