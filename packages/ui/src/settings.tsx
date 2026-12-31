import { CommentPresets } from "./comment-presets";
import { useEffect, useState } from "react";
import { KeptLooksSchema, type KeptLook } from "@beacon/model";
import { Button, Check, DeviceSelect, Modal, NumberBox, RenameField, Select, SettingsRow as Row } from "./controls";
import { AiSettings, type WaitingChoice } from "./ai-settings";
import { ERROR_REPORTS_TEXT, USAGE_REPORTS_TEXT } from "./error-reports";
import { syncKey, withPatch, type AppSettings, type CameraSync, type RecordDevices, type SettingsPatch, type SettingsSheet, type SettingsTab } from "./rpc";
import { CameraSyncControl, type SyncCheckHost } from "./sync-check";
import { replica, useView } from "./store";
import { TranscriptsSettings, type TranscriptsHost } from "./transcripts-settings";
import { ShortcutsSettings, type ShortcutsHost } from "./shortcuts-settings";
import type { Host } from "./app";
import { MemorySettings, type MemoryHost } from "./memory-settings";

export interface SettingsHost extends SyncCheckHost, TranscriptsHost, ShortcutsHost, MemoryHost {
  run(command: string, args?: unknown, label?: string): void;
  appQuery(name: string, args?: unknown): Promise<unknown>;
  setAppSettings(patch: SettingsPatch): void;
  aiTargets: Host["aiTargets"];
  proxySpace(): Promise<number>;
  deleteAllProxies(): Promise<number>;
  chooseFolder(start: string): Promise<string | null>;
  /** Opens a web page in the user's browser (Beacon Cloud's page). */
  openUrl(url: string): void;
}

const space = (bytes: number) =>
  bytes === 0 ? "No proxy videos" : `${bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`} used`;


/** The app settings in a Settings sheet, without what it opened with (tab, devices…). */
const pick = ({ tab: _, devices: __, resources: ___, preferences: ____, secrets: _____, ...app }: SettingsSheet): AppSettings => app;

/** Settings' sections, down its sidebar. */
const SECTIONS: { id: SettingsTab; title: string }[] = [
  { id: "general", title: "General" },
  { id: "recording", title: "Recording" },
  { id: "transcripts", title: "Transcripts" },
  { id: "ai", title: "AI" },
  { id: "memory", title: "Memory" },
  { id: "shortcuts", title: "Shortcuts" },
];

/** Settings' height: the same for every section, which scrolls inside it, so switching never resizes the window. */
const HEIGHT = 500;

/**
 * Beacon > Settings… (⌘,): app-wide, in sections down a sidebar as System Settings has them. The project's own
 * settings are Project Settings (`project-settings.tsx`).
 */
function SettingsWindow({ app: { tab: opening, devices, resources, preferences, secrets, ...app }, host }: { app: SettingsSheet; host: SettingsHost }) {
  const [tab, setTab] = useState<SettingsTab>(opening ?? "general");
  const [settings, setSettings] = useState<AppSettings>(app);
  // Changed elsewhere while open (an agent, Check Sync): shown here.
  const sheet = useView((v) => v.settings);
  useEffect(() => {
    if (sheet) setSettings(({ ...mine }) => ({ ...mine, ...pick(sheet) }));
  }, [sheet]);
  const [proxySpace, setProxySpace] = useState<number | "deleting">();
  useEffect(() => void host.proxySpace().then(setProxySpace), [host]);
  // Only what changed is sent, so a change made elsewhere meanwhile (an agent) isn't written back over.
  const update = (patch: SettingsPatch) => {
    setSettings((mine) => withPatch(mine, patch));
    host.setAppSettings(patch);
  };
  const close = () => replica.settings(undefined);
  // Agents' proposed habits, waiting for the user to accept or dismiss them.
  const proposed = useView((v) => v.memory?.proposals.length ?? 0);
  const [prefs, setPrefs] = useState(preferences);
  const transcriber = prefs?.find((p) => p.id === "transcriber");
  const judge = prefs?.find((p) => p.id === "retake-judge");
  const [waiting, setWaiting] = useState<WaitingChoice>();
  const [keys, setKeys] = useState(secrets);
  // A choice whose key isn't set: the key is added in AI, which then makes the choice and comes back here.
  const askKey = (from: SettingsTab) => (pref: string, value: string) => {
    const secret = prefs?.find((p) => p.id === pref)?.options.find((o) => o.id === value)?.secret?.id;
    if (!secret) return;
    setWaiting({ pref, value, secret, back: () => (setWaiting(undefined), setTab(from)) });
    setTab("ai");
  };
  return (
    <Modal title="Settings" width={880} onClose={close}>
      <div className="flex gap-4" style={{ height: HEIGHT }} data-settings-window>
        <nav className="flex w-36 shrink-0 flex-col gap-0.5 border-r border-divider pr-3" data-settings-nav>
          {SECTIONS.map((x) => (
            <button type="button" key={x.id} className={`flex items-center justify-between rounded-md px-3 py-1.5 text-left ${tab === x.id ? "bg-control text-text-strong" : "text-text-muted hover:bg-item-hover hover:text-text-strong"}`} onClick={() => setTab(x.id)} data-section={x.id}>
              {x.title}
              {x.id === "memory" && proposed > 0 && (
                <span className="rounded-full bg-accent-wash px-2 py-0.5 text-caption font-medium text-accent" title="Proposed by agents: accept or dismiss" data-memory-new>
                  {proposed} new
                </span>
              )}
            </button>
          ))}
        </nav>
        <div className={`min-w-0 flex-1 pr-1 ${tab === "shortcuts" ? "flex flex-col" : "scroll-y"}`} data-settings-section={tab}>
          {tab === "general" && (
            <div className="flex flex-col gap-3">
              <Row label="Export Color Space" hint="BT.709 is standard. sRGB matches the editor in QuickTime.">
                <div className="w-56">
                  <Select value={settings.exportColorSpace} onChange={(e) => update({ exportColorSpace: e.target.value as AppSettings["exportColorSpace"] })}>
                    <option value="bt709">BT.709</option>
                    <option value="srgb">sRGB</option>
                  </Select>
                </div>
              </Row>
              <Row label="Save Snapshots To" hint="Where Snapshot saves its PNGs.">
                <div className="flex min-w-0 items-center gap-2" data-snapshot-folder>
                  <span className="min-w-0 flex-1 truncate text-text" title={settings.snapshotFolder ?? "The project's media folder"}>
                    {settings.snapshotFolder ? settings.snapshotFolder.replace(/^\/Users\/[^/]+/, "~") : "The project's media folder"}
                  </span>
                  <Button onClick={async () => {
                    const folder = await host.chooseFolder(settings.snapshotFolder ?? "~/Pictures");
                    if (folder) update({ snapshotFolder: folder });
                  }}>
                    Choose…
                  </Button>
                  {settings.snapshotFolder && (
                    <Button look="quiet" title="Save snapshots in the project folder" onClick={() => update({ snapshotFolder: null })}>
                      Use Project
                    </Button>
                  )}
                </div>
              </Row>
              <Row label="Error Reports" hint={ERROR_REPORTS_TEXT}>
                <Check label="Send error reports" checked={settings.errorReports !== false} onChange={(on) => update({ errorReports: on, errorReportsNoticed: true })} data-error-reports />
              </Row>
              <Row label="Usage Reports" hint={USAGE_REPORTS_TEXT}>
                <Check label="Send usage reports" checked={settings.usageReports !== false} onChange={(on) => update({ usageReports: on, usageReportsNoticed: true })} data-usage-reports />
              </Row>
              <Row label="Make Proxies For" hint="Faster scrubbing. Off: Media › Proxy Video.">
                <div className="flex flex-col gap-1.5" data-auto-proxy>
                  {(
                    [
                      ["recording", "Screen recordings"],
                      ["video", "Video files"],
                    ] as const
                  ).map(([kind, label]) => (
                    <Check key={kind} label={label} checked={settings.autoProxy[kind]} onChange={(on) => update({ autoProxy: { ...settings.autoProxy, [kind]: on } })} />
                  ))}
                </div>
              </Row>
              <Row label="Build Proxies" hint="Quietly keeps the fans off. Fast makes two at once.">
                <div className="w-56">
                  <Select data-proxy-mode value={settings.proxyMode} onChange={(e) => update({ proxyMode: e.target.value as AppSettings["proxyMode"] })}>
                    <option value="quiet">Quietly</option>
                    <option value="fast">Fast</option>
                  </Select>
                </div>
              </Row>
              <Row label="Proxy Videos" hint="For every project. Open projects remake theirs.">
                <div className="flex items-center gap-3" data-proxy-space>
                  <Button
                    disabled={proxySpace === "deleting" || !proxySpace}
                    onClick={() => {
                      setProxySpace("deleting");
                      void host.deleteAllProxies().then(setProxySpace);
                    }}
                  >
                    Delete All Proxy Videos
                  </Button>
                  <span className="text-text-muted">{proxySpace === undefined ? "" : proxySpace === "deleting" ? "Deleting…" : space(proxySpace)}</span>
                </div>
              </Row>
              {prefs?.some((p) => p.id === "filmLookLooks") && (
                <KeptLooks
                  value={prefs.find((p) => p.id === "filmLookLooks")!.value}
                  save={async (value) => {
                    const r = await host.setPreference("filmLookLooks", value);
                    if (r.ok && r.result) setPrefs(r.result);
                  }}
                />
              )}
              {prefs?.some((p) => p.id === "commentPresets") && (
                <CommentPresets
                  value={prefs.find((p) => p.id === "commentPresets")!.value}
                  save={async (value) => {
                    const r = await host.setPreference("commentPresets", value);
                    if (r.ok && r.result) setPrefs(r.result);
                  }}
                />
              )}
            </div>
          )}
          {tab === "recording" && <RecordingSettings devices={devices} settings={settings} update={update} host={host} />}
          {tab === "transcripts" && (
            <div className="flex flex-col gap-3">
              {transcriber && (
                <TranscriptsSettings
                  pref={transcriber}
                  label="Transcriber"
                  offline="Apple's and Whisper on this Mac work offline."
                  model={resources?.find((r) => r.id === "whisper-model")}
                  close={close}
                  host={host}
                  changed={setPrefs}
                  askKey={askKey("transcripts")}
                />
              )}
              {judge && <TranscriptsSettings pref={judge} label="Best Take" sends="The repeated lines' words go to OpenAI (not the audio)" offline="Beacon's own scoring works offline." close={close} host={host} changed={setPrefs} askKey={askKey("transcripts")} />}
            </div>
          )}
          {tab === "ai" && prefs && keys && (
            <AiSettings
              prefs={prefs}
              secrets={keys}
              host={host}
              changed={setPrefs}
              keySet={(id, set) => setKeys((all) => all?.map((k) => (k.id === id ? { ...k, set } : k)))}
              waiting={waiting}
              askWith={(run) => (update({ sendToAi: { run } }), replica.aiChosen(run))}
              // Opened straight to AI (a missing key's Open Settings…, an agent): Your Keys; browsed to: Beacon Cloud.
              start={opening === "ai" ? "keys" : "cloud"}
              chrome={resources?.find((r) => r.id === "chrome-renderer")}
              close={close}
            />
          )}
          {tab === "memory" && <MemorySettings host={host} />}
          {tab === "shortcuts" && <ShortcutsSettings host={host} />}
        </div>
      </div>
      <div className="mt-5 flex justify-end">
        <Button look="primary" onClick={close}>
          Done
        </Button>
      </div>
    </Modal>
  );
}

export function SettingsUi({ host }: { host: SettingsHost }) {
  const app = useView((v) => v.settings);
  return app ? <SettingsWindow app={app} host={host} /> : null;
}

/**
 * Settings › Recording: a camera and microphone pair's delay, typed or measured by Check Sync, saved for the pair.
 * It replaces delaying the microphone live: moving the camera earlier keeps the voice in step with the screen too.
 */
function RecordingSettings({ devices, settings, update, host }: { devices?: RecordDevices; settings: AppSettings; update: (patch: SettingsPatch) => void; host: SyncCheckHost }) {
  const [camera, setCamera] = useState(devices?.camera ?? devices?.cameras[0]?.id);
  const [microphone, setMicrophone] = useState(devices?.microphone ?? devices?.microphones[0]?.id);
  const takes = (
    <>
      <Row label="Place New Recordings" hint="Where a take goes when you stop.">
        <div className="w-56">
          <Select data-recording-place value={settings.recordingPlace ?? "end"} onChange={(e) => update({ recordingPlace: e.target.value as NonNullable<AppSettings["recordingPlace"]> })}>
            <option value="end">At the end of the timeline</option>
            <option value="playhead">At the playhead</option>
            <option value="bin">In the Media Bin only</option>
          </Select>
        </div>
      </Row>
      <Row label="Cursor Size" hint="For new imports. Placed clips keep theirs.">
        <div className="flex items-center gap-2" data-cursor-scale>
          <NumberBox value={(settings.cursorScale ?? 1) * 100} unit="%" min={25} max={1000} step={25} width={70} onCommit={(v) => update({ cursorScale: v / 100 })} />
        </div>
      </Row>
    </>
  );
  if (!devices?.cameras.length || !devices.microphones.length)
    return (
      <div className="flex flex-col gap-3" data-recording-settings>
        {takes}
        <div className="text-text-faint">Connect a camera and a microphone to sync them.</div>
      </div>
    );
  const key = syncKey(camera, microphone);
  const save = (sync: CameraSync) => update({ cameraSync: { ...settings.cameraSync, [key]: sync } });
  return (
    <div className="flex flex-col gap-3" data-recording-settings>
      {takes}
      <Row label="Camera">
        <DeviceSelect devices={devices.cameras} value={camera} onChange={setCamera} />
      </Row>
      <Row label="Microphone">
        <DeviceSelect devices={devices.microphones} value={microphone} onChange={setMicrophone} />
      </Row>
      <Row label="Sync" hint="Capture cards show the picture late. New takes move the camera earlier by this much.">
        <div className="min-w-0 flex-1">
          <CameraSyncControl
            key={key}
            sync={settings.cameraSync?.[key]}
            onChange={save}
            host={host}
            devices={{
              camera: devices.cameras.find((c) => c.id === camera) ?? { id: camera!, name: camera! },
              microphone: devices.microphones.find((m) => m.id === microphone) ?? { id: microphone!, name: microphone! },
              displays: devices.displays,
              display: devices.display,
              outputs: devices.outputs,
            }}
          />
        </div>
      </Row>
    </div>
  );
}

/** The looks imported into Film Look (.hlook) or saved from it, kept for every project's Look menu: renamed or deleted here. */
function KeptLooks({ value, save }: { value: string; save: (value: string) => void }) {
  const looks = (() => {
    const parsed = KeptLooksSchema.safeParse((() => { try { return JSON.parse(value || "[]"); } catch { return []; } })());
    return parsed.success ? parsed.data : [];
  })();
  const [renaming, setRenaming] = useState<string>();
  const put = (next: KeptLook[]) => save(JSON.stringify(next));
  return (
    <Row label="Your Film Looks" hint="Looks you saved or imported in Film Look, for every project.">
      <div className="flex min-w-0 flex-col gap-1.5" data-kept-looks>
        {!looks.length && <span className="text-text-muted">None yet. Save or import one in Film Look.</span>}
        {looks.map((l) => (
          <div key={l.id} className="flex min-w-0 items-center gap-2" data-kept-look={l.id}>
            {renaming === l.id ? (
              <RenameField
                value={l.name}
                className="min-w-0 flex-1"
                onDone={(name) => {
                  setRenaming(undefined);
                  // Names are what an import replaces by: one taken by another look stays as it was.
                  if (name && name !== l.name && !looks.some((x) => x.name === name)) put(looks.map((x) => (x.id === l.id ? { ...x, name } : x)));
                }}
              />
            ) : (
              <span className="min-w-0 flex-1 truncate text-text">{l.name}</span>
            )}
            <Button look="quiet" onClick={() => setRenaming(l.id)} data-kept-look-rename>
              Rename
            </Button>
            <Button look="quiet" onClick={() => put(looks.filter((x) => x.id !== l.id))} data-kept-look-delete>
              Delete
            </Button>
          </div>
        ))}
      </div>
    </Row>
  );
}
