import type { Host } from "./app";
import { dropTiming } from "./drop";
import { commandQueue } from "./latest";
import { applyReply } from "./messages";
import type { AppRPC } from "./rpc";
import { replica } from "./store";

type Requests = AppRPC["bun"]["requests"];
/** A request to the main process: the app's RPC, or the UI harness's socket. */
export type Request = <K extends keyof Requests>(name: K, params: Requests[K]["params"]) => Promise<Requests[K]["response"]>;

/**
 * The window's `Host`: what the editor asks the main process for, the same for the app and the UI harness, which
 * passes only its transport and stands-ins for what has no window here (`extras`: the native views, Finder).
 */
export function createHost(request: Request, extras: Partial<Host> = {}): Host {
  const report = async (p: Promise<{ ok: boolean; error?: string; note?: string }>) => {
    const r: { ok: boolean; error?: string; note?: string } = await p.catch((e: unknown) => ({ ok: false, error: String(e) }));
    if (!r.ok && r.error) replica.status(r.error);
    else if (r.note) replica.status(r.note);
  };

  const commands = commandQueue(report);

  const shortcuts = applyReply(replica.shortcuts);
  const used = applyReply(replica.usedItems);
  const memory = applyReply(replica.memory);

  return {
    run: (command, args, label, coalesce) => commands.send(() => request("run", { command, args, label, coalesce }), coalesce),
    query: async (name, args) => {
      const r = await request("query", { name, args });
      if (!r.ok) throw new Error(r.error);
      return r.result;
    },
    appQuery: async (name, args) => {
      const r = await request("appQuery", { name, args });
      if (!r.ok) throw new Error(r.error);
      return r.result;
    },
    undo: () => commands.send(() => request("undo", {})),
    redo: () => commands.send(() => request("redo", {})),
    undoAgents: () => commands.send(() => request("undoAgents", {})),
    openDialog: () => commands.send(() => request("openDialog", {})),
    openRecent: (path) => void commands.ordered(() => request("openRecent", { path })),
    canvasView: (id, rect, scale, surround) => void request("canvasView", { id, ...rect, scale, surround }),
    clipMenu: (clip, from) => void request("clipMenu", { clip, ...(from ? { canvas: true } : {}) }),
    canvasMenu: () => void request("canvasMenu", {}),
    trackMenu: (track) => void request("trackMenu", { track }),
    sectionMenu: (section) => void request("sectionMenu", { section }),
    commentMenu: (comment) => void request("commentMenu", { comment }),
    binMenu: (asset, assets) => void request("binMenu", asset ? { asset, ...(assets && assets.length > 1 ? { assets } : {}) } : {}),
    tileMenu: (tile) => void request("tileMenu", tile),
    recentMenu: (path) => void request("recentMenu", { path }),
    importMedia: () => void request("importMedia", {}),
    dropFiles: (files, at) => commands.send(() => request("dropFiles", { files, ...at, timing: dropTiming() })),
    captureFrame: () => commands.send(() => request("captureFrame", {})),
    frameImage: () => request("frameImage", {}),
    // Coalesced: sweeping down a list sends only the newest look once the last one is in.
    previewEffect: (preview) => commands.send(() => request("previewEffect", { preview }), "previewEffect"),
    binFrame: (asset, time) => request("binFrame", { asset, time }),
    reveal: async (path) => ((r) => (r.ok ? undefined : r.error))(await request("reveal", { path })),
    openUrl: (url) => void request("openUrl", { url }),
    analyze: (key, asset) => void request("analyze", { key, asset }),
    itemUsed: (item) => void used(request("itemUsed", { item })),
    aiTargets: async () => {
      const r = await request("aiTargets", {});
      if (!r.ok || !r.result) throw new Error(r.error ?? "no answer");
      return r.result;
    },
    attachFile: async (file) => {
      const r = await request("attachFile", file);
      if (!r.ok || !r.result) throw new Error(r.error ?? "it couldn't be attached");
      return r.result;
    },
    aiRun: async (app, comments) => {
      const r = await request("aiRun", { app, comments });
      if (!r.ok || !r.result) throw new Error(r.error ?? "it didn't start");
      return r.result;
    },
    aiResume: (job) => void report(request("aiResume", { job })),
    shortcutSet: (action, keys, replace) => void shortcuts(request("shortcutSet", { action, keys, ...(replace ? { replace } : {}) })),
    shortcutReset: (action) => void shortcuts(request("shortcutReset", action ? { action } : {})),
    memoryChange: (change) => void memory(request("memoryChange", change)),
    app: (action) => void request("appAction", { action }),
    chooseFolder: (start) => request("chooseFolder", { start }),
    chooseFile: (extensions) => request("chooseFile", { extensions }),
    importFile: (path) => request("importFile", { path }),
    addOverlay: (path) => request("addOverlay", { path }),
    removeOverlay: (id) => request("removeOverlay", { id }),
    startExport: (params) => request("startExport", params),
    startRecording: (sources) => request("startRecording", { sources }),
    narrationDevices: () => request("narrationDevices", {}),
    openRecord: (mode) => void request("openRecord", mode ? { mode } : {}),
    startNarration: (microphone, hear) => request("startNarration", { microphone, hear }),
    stopNarration: (discard) => void report(request("stopNarration", discard ? { discard } : {})),
    recordAccess: (sources) => request("recordAccess", sources),
    screenAllowed: () => request("screenAllowed", {}),
    feedbackDiagnostics: () => request("feedbackDiagnostics", {}),
    sendFeedback: (feedback) => request("sendFeedback", feedback),
    recordPreview: (devices) => void request("recordPreview", devices),
    recordFrames: (after) => request("recordFrames", { after }),
    checkSync: (camera, microphone, display, output) => request("checkSync", { camera, microphone, ...(display !== undefined ? { display } : {}), ...(output ? { output } : {}) }),
    testBeep: (output) => request("testBeep", output ? { output } : {}),
    cancelExport: (id) => void report(request("cancelExport", { id })),
    showFile: (path, open) => void request("showFile", { path, open }),
    copyText: (text) => void request("copyText", { text }),
    setAppSettings: (s) => void request("setAppSettings", s),
    proxySpace: () => request("proxySpace", {}),
    deleteAllProxies: () => request("deleteAllProxies", {}),
    newProject: (name, settings, standalone, folder) => commands.ordered(() => request("newProject", { name, settings, standalone, folder })),
    saveAs: (params) => commands.ordered(() => request("saveAs", params)),
    fetchResource: (id) => request("fetchResource", { id }),
    declineResource: (id) => void request("declineResource", { id }),
    setPreference: (id, value) => request("setPreference", { id, value }),
    setSecret: (id, value) => request("setSecret", { id, value }),
    cancelJob: (id) => void report(request("cancelJob", { id })),
    renameProject: (name) => request("renameProject", { name }),
    previewOpen: (asset) => request("previewOpen", { asset }),
    previewView: (id, rect, scale) => void request("previewView", { id, ...rect, scale }),
    previewPlay: (time) => void request("previewControl", { op: "play", time }),
    previewPause: (time) => void request("previewControl", { op: "pause", time }),
    previewSeek: (time) => void request("previewControl", { op: "seek", time }),
    previewClose: () => void request("previewControl", { op: "close" }),
    ...extras,
  };
}
