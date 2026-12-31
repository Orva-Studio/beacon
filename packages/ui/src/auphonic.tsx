import { useEffect, useState } from "react";
import { clipEnd, heardAudio, ticksToSeconds, type Project, type Session } from "@beacon/model";
import type { AuphonicPreset, AuphonicReview } from "@beacon/features";
import { LOUDNESS, NOISE, VOICE, type CleanSettings } from "@beacon/features/ui";
import { Button, Check, Progress, RenameField, Row, Select, Slider, Toast, Heading } from "./controls";
import { useShortcutTip } from "./keymap";
import { replica, useView } from "./store";
import type { Host } from "./app";
import type { Init } from "./rpc";
import { clock } from "./time";
import { NO_NESTED, timelineView } from "./timeline-draw";
import { SIDE_PANEL } from "./side-panel";

export const auphonicReviewOf = (s: Session) => s.features.auphonic as AuphonicReview | undefined;

/** tuneup's default preset, picked first when the user has it. */
const USUAL = "Usual-2";

const NOISE_NAMES: Record<CleanSettings["noise"], string> = { off: "Off", light: "Light", medium: "Medium", strong: "Strong", full: "Full" };
const LOUDNESS_NAMES: Record<CleanSettings["loudness"], string> = { youtube: "YouTube (−14 LUFS)", podcast: "Podcast (−16 LUFS)", same: "Leave As Is" };
/** The least a cleaning is billed for, in minutes. */
const LEAST_MINUTES = 3;

/**
 * Clean Audio's settings, in place of the properties panel (the AI panel's Clean Audio tile): Voice with settings of its own or a preset of
 * the user's, Polish on what comes back, and what it costs before anything is uploaded.
 */
export function AuphonicPanel({ project: full, session, host, init }: { project: Project; session: Session; host: Host; init?: Init }) {
  // With a group open, its clips are the ones selected; muted ones are left out, as Clean leaves them.
  const { project } = timelineView(full, session, init?.nested ?? NO_NESTED);
  const [presets, setPresets] = useState<AuphonicPreset[] | { error: string }>();
  // Kept in the session, so Apply (↩) starts it as set here.
  const review = auphonicReviewOf(session)!;
  const { preset, settings, polish, sibilance } = review;
  const set = (changes: Partial<Omit<AuphonicReview, "open">>) => host.run("auphonic.review", changes);
  const setting = (changes: Partial<CleanSettings>) => set({ settings: { ...settings, ...changes } });
  /** Save as Preset…: its name being typed, being saved, or why it wasn't. */
  const [saving, setSaving] = useState<"name" | "busy" | { error: string }>();
  const savePreset = (name: string | null) => {
    if (!name) return setSaving(undefined);
    setSaving("busy");
    host.query("auphonic.savePreset", { name, settings }).then(
      (p) => {
        const made = p as AuphonicPreset;
        setPresets((all) => (Array.isArray(all) ? [...all, made] : [made]));
        setSaving(undefined);
        // Closed meanwhile, it stays closed.
        if (auphonicReviewOf(replica.get().session!)) set({ preset: made.uuid });
      },
      (e: Error) => setSaving({ error: e.message }),
    );
  };
  // Asked again when Settings closes: the key may just have been added there.
  const settingsOpen = useView((v) => !!v.settings);
  useEffect(() => {
    if (settingsOpen) return;
    let live = true;
    host.query("auphonic.presets").then(
      (p) => {
        if (!live) return;
        const list = p as AuphonicPreset[];
        setPresets(list);
        const chosen = auphonicReviewOf(replica.get().session!)?.preset;
        // Voice, with settings of its own, when the account has none.
        if (chosen !== VOICE && !list.some((x) => x.uuid === chosen)) set({ preset: (list.find((x) => x.name === USUAL) ?? list[0])?.uuid ?? VOICE });
      },
      (e: Error) => live && setPresets({ error: e.message }),
    );
    return () => void (live = false);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- on [host, settingsOpen] alone
  }, [host, settingsOpen]);
  const clips = heardAudio(project.tracks, (type) => !!init?.clipTypes[type]?.includes("audio")).filter((c) => session.selection.includes(c.id));
  const seconds = clips.length ? ticksToSeconds(Math.max(...clips.map(clipEnd)) - Math.min(...clips.map((c) => c.start))) : 0;
  const ready = Array.isArray(presets) && !!preset && clips.length > 0;
  const tip = useShortcutTip();
  return (
    <div className={`panel-card flex ${SIDE_PANEL} shrink-0 flex-col overflow-x-hidden scroll-y p-4 text-body`} data-auphonic-review>
      <div className="mb-4 text-title font-semibold text-text-strong">Clean Audio</div>
      {presets === undefined && <div className="mb-4 text-text-muted">Reading your presets…</div>}
      {presets && !Array.isArray(presets) && (
        <div className="mb-4 flex flex-col items-start gap-2" data-auphonic-error>
          <span className="text-danger">{presets.error.charAt(0).toUpperCase() + presets.error.slice(1)}</span>
          {/API key/.test(presets.error) && <Button onClick={() => host.app("app.settings:ai")}>Open Settings…</Button>}
        </div>
      )}
      {Array.isArray(presets) && (
        <label className="mb-3 flex flex-col gap-1">
          <Heading>Preset</Heading>
          <Select value={preset ?? ""} onChange={(e) => set({ preset: e.target.value })} data-auphonic-preset>
            <option value={VOICE}>Voice</option>
            {presets.map((p) => (
              <option key={p.uuid} value={p.uuid}>
                {p.name}
              </option>
            ))}
          </Select>
        </label>
      )}
      {Array.isArray(presets) && preset === VOICE && (
        <div className="mb-3 border-b border-divider pb-3" data-auphonic-voice>
          <Row label="Noise" title="How much background noise is taken out">
            <Select aria-label="Noise removal" value={settings.noise} onChange={(e) => setting({ noise: e.target.value as CleanSettings["noise"] })} data-auphonic-noise>
              {NOISE.map((n) => (
                <option key={n} value={n}>
                  {NOISE_NAMES[n]}
                </option>
              ))}
            </Select>
          </Row>
          <Slider label="Even Out" title="How strongly quiet and loud speech is brought to one level" value={settings.level} unit="%" max={100} step={10} onChange={(v) => setting({ level: Math.round(v / 10) * 10 })} />
          <Row label="Loudness" title="How loud it comes back">
            <Select aria-label="Loudness" value={settings.loudness} onChange={(e) => setting({ loudness: e.target.value as CleanSettings["loudness"] })} data-auphonic-loudness>
              {LOUDNESS.map((l) => (
                <option key={l} value={l}>
                  {LOUDNESS_NAMES[l]}
                </option>
              ))}
            </Select>
          </Row>
          {saving === "name" ? (
            <RenameField value="My Voice" className="w-full text-body" style={{ height: 28 }} onDone={savePreset} />
          ) : (
            <Button disabled={saving === "busy"} onClick={() => setSaving("name")} data-auphonic-save>
              {saving === "busy" ? "Saving…" : "Save as Preset…"}
            </Button>
          )}
          {typeof saving === "object" && <div className="mt-2 text-danger" data-auphonic-save-error>{saving.error.charAt(0).toUpperCase() + saving.error.slice(1)}</div>}
        </div>
      )}
      <div className="mb-2">
        <Check label="Polish what comes back" checked={polish} onChange={(on) => set({ polish: on })} data-auphonic-polish />
      </div>
      {polish && <Slider label="Sibilance" title="How much harsh “s” sounds are softened" value={sibilance * 100} unit="%" max={100} onChange={(v) => set({ sibilance: Math.round(v) / 100 })} />}
      {clips.length ? (
        <div className="mt-2 mb-4 rounded-md bg-groove px-3 py-2 text-text" data-auphonic-summary>
          {clips.length === 1 ? "1 clip" : `${clips.length} clips`}, {clock(seconds)} · about {Math.max(LEAST_MINUTES, Math.ceil(seconds / 60))} min of credit
        </div>
      ) : (
        <div className="mt-2 mb-4 flex flex-col items-start gap-2 rounded-md bg-groove px-3 py-2 text-text" data-auphonic-none>
          <span className="text-warning">Select audio to clean.</span>
          <Button onClick={() => host.run("auphonic.selectAudio")} data-auphonic-select-all>
            Select All Audio
          </Button>
          <span className="text-caption text-text-faint">All audio that isn't muted.</span>
        </div>
      )}
      <div className="mt-auto flex justify-end gap-2">
        <Button onClick={() => host.run("auphonic.close")}>Cancel{tip("reviews.cancel")}</Button>
        <Button look="primary" disabled={!ready} onClick={() => host.run("auphonic.apply")} data-auphonic-start>
          Apply{tip("reviews.apply")}
        </Button>
      </div>
    </div>
  );
}

/** Features' background jobs (Clean Audio): stage and progress with Cancel, then done or why it failed. */
export function TaskToasts({ host }: { host: Pick<Host, "cancelJob" | "aiResume"> }) {
  const tasks = useView((v) => v.tasks);
  const aiRuns = useView((v) => v.aiRuns);
  return tasks.map((t) => (
    <Toast key={t.id} title={t.state === "failed" && t.error === "cancelled" ? `Cancelled: ${t.label}` : t.state === "failed" ? `Failed: ${t.label}` : t.label} done={t.state !== "running"} onDismiss={t.state === "running" ? undefined : () => replica.dismissTask(t.id)}>
      <div data-task={t.id} data-task-state={t.state}>
        {t.state === "running" && (
          <>
            {t.stage && <div className="mb-1.5 text-label text-text-muted">{t.stage}</div>}
            <div className="flex items-center gap-2">
              <Progress value={t.progress} className="flex-1" />
              <Button onClick={() => host.cancelJob(t.id)}>Cancel</Button>
            </div>
          </>
        )}
        {t.state === "done" && t.stage && <div className="text-label text-text-muted" data-task-done>{t.stage}</div>}
        {t.state === "failed" && t.error !== "cancelled" && <div className="text-danger">{t.error}</div>}
        {t.state !== "running" && aiRuns[t.id]?.resumable && (
          <div className="mt-1.5">
            <Button onClick={() => host.aiResume(t.id)} data-ai-resume>
              Open in Terminal
            </Button>
          </div>
        )}
      </div>
    </Toast>
  ));
}
