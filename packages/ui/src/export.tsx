import { useState } from "react";
import { autoBitrate, fittedSize, isAudioFormat, isImageFormat, MAX_BITRATE } from "@beacon/model";
import { Button, Check, Icon, Modal, Progress, Select, SettingsRow as Row, SliderTrack, TextInput, Toast } from "./controls";
import { DEFAULT_EXPORT } from "./export-defaults";
import type { ExportJob, ExportSettings, ExportSheet } from "./rpc";
import { replica, useView } from "./store";
import { clock } from "./time";

export interface ExportHost {
  chooseFolder(start: string): Promise<string | null>;
  startExport(params: { name: string; folder: string; settings: ExportSettings; range?: { in: number; out: number }; clips?: string[]; overwrite?: boolean }): Promise<{ ok: boolean; error?: string }>;
  cancelExport(id: string): void;
  showFile(path: string, open?: boolean): void;
}

/** The File format menu: the video formats, with Audio only ticked the audio ones, for selected stills the picture ones. */
const FORMATS: [ExportSettings["format"], string][] = [
  ["mp4", "Export to MP4 (.mp4)"],
  ["mov", "Export to QuickTime Movie (.mov)"],
  ["gif", "Export to Animated GIF (.gif)"],
  ["webm", "Export to WebM (.webm)"],
  ["wav", "Export to WAV (.wav)"],
  ["m4a", "Export to AAC (.m4a)"],
  ["mp3", "Export to MP3 (.mp3)"],
  ["png", "Export to PNG Image (.png)"],
  ["jpg", "Export to JPEG Image (.jpg)"],
  ["webp", "Export to WebP Image (.webp)"],
];
const kind = (f: ExportSettings["format"]) => (isImageFormat(f) ? "image" : isAudioFormat(f) ? "audio" : "video");

const FRAME_RATES = [10, 15, 24, 25, 30, 50, 60];
const SIZES = [
  [3840, 2160],
  [2560, 1440],
  [1920, 1080],
  [1280, 720],
  [854, 480],
] as const;

const SPEEDS = [0.5, 0.75, 1, 1.1, 1.2, 1.25, 1.5, 2];
const [SLOWEST, FASTEST] = [0.25, 3];

/** The whole file played slower or faster (1.2× for Shorts): the offered speeds, or any from 0.25× to 3× in 0.05 steps on the slider, and the length it comes out at. */
function SpeedRow({ speed, length, onChange }: { speed: number; length: number; onChange: (speed: number) => void }) {
  return (
    <Row label="Speed">
      <div className="w-28 shrink-0">
        <Select value={SPEEDS.includes(speed) ? String(speed) : "custom"} onChange={(e) => e.target.value !== "custom" && onChange(Number(e.target.value))} data-export-speed>
          {SPEEDS.map((x) => (
            <option key={x} value={String(x)}>
              {x === 1 ? "Normal (1×)" : `${x}×`}
            </option>
          ))}
          {!SPEEDS.includes(speed) && <option value="custom">{`${speed}×`}</option>}
        </Select>
      </div>
      <div className="flex min-w-24 flex-1" data-export-speed-slider>
        <SliderTrack value={speed} min={SLOWEST} max={FASTEST} step={0.05} name="export-speed" onChange={(v) => onChange(Math.round(v * 20) / 20)} />
      </div>
      <span className="shrink-0 text-text-dim" data-export-length>
        {speed === 1 ? clock(length, { tenths: true }) : `${clock(length, { tenths: true })} → ${clock(length / speed, { tenths: true })}`}
      </span>
    </Row>
  );
}

/** Automatic or a custom rate on a slider, as the Data rate rows. */
function DataRate({ value, min, max, auto, autoLabel = "Automatic", onChange }: { value: number | null; min: number; max: number; auto: number; autoLabel?: string; onChange: (v: number | null) => void }) {
  const shown = value ?? auto;
  return (
    <>
      <label className="flex items-center gap-1">
        <input type="radio" checked={value === null} onChange={() => onChange(null)} /> {autoLabel}
      </label>
      <label className="flex items-center gap-1">
        <input type="radio" checked={value !== null} onChange={() => onChange(shown)} /> Custom
      </label>
      <div className={`flex w-40 ${value === null ? "opacity-40" : ""}`}>
        <SliderTrack value={shown} min={min} max={max} name="export-rate" onChange={value === null ? undefined : (v) => onChange(Math.round(v))} />
      </div>
      <TextInput
        type="number"
        className="w-24 text-right"
        min={min}
        max={max}
        value={shown}
        disabled={value === null}
        data-rate
        onChange={(e) => onChange(Math.min(max, Math.max(min, Number(e.target.value) || min)))}
      />
      <span className="text-text-dim">kbits/sec</span>
    </>
  );
}

/** File > Export…: name, folder, format and advanced options, in the window (Electrobun has no save panel). */
function ExportDialog({ sheet, host, muted = [], unmute }: { sheet: ExportSheet; host: ExportHost; muted?: string[]; unmute?: () => void }) {
  const [name, setName] = useState(sheet.name);
  const [folder, setFolder] = useState(sheet.folder);
  const [s, setS] = useState(sheet.settings);
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState<string>();
  const [exists, setExists] = useState(false);
  // The selected clips, else a range on the timeline, are what gets exported unless unticked.
  const [selectionOnly, setSelectionOnly] = useState(!!(sheet.clips ?? sheet.range));
  const span = sheet.clips ?? sheet.range;
  // Only pictures are being exported: there is nothing to hear.
  const silent = !!sheet.clips?.silent && selectionOnly;
  // The format last picked on the other side of Audio only, to come back to.
  const [other, setOther] = useState<ExportSettings["format"]>(isAudioFormat(sheet.settings.format) ? DEFAULT_EXPORT.format : "wav");
  const set = (patch: Partial<ExportSettings>) => setS((x) => ({ ...x, ...patch }));
  const pick = (format: ExportSettings["format"]) => set({ format, ...(format !== "mov" && s.codec === "prores" ? { codec: "h264" } : {}), ...(isAudioFormat(format) ? { audio: true } : {}) });
  const close = () => replica.exportSheet(undefined);
  const start = async (overwrite = false) => {
    const only = selectionOnly ? (sheet.clips ? { clips: sheet.clips.ids } : sheet.range ? { range: sheet.range } : {}) : {};
    const r = await host.startExport({ name: name.trim(), folder, settings: s, ...only, overwrite });
    if (r.ok) return close();
    setExists(!!r.error?.includes("already exists"));
    setError(r.error);
  };
  const choose = (on: boolean) => {
    if (on === selectionOnly) return;
    setSelectionOnly(on);
    // The format and sound picked for the clips (audio only, no audio track) aren't the whole project's.
    const usual = sheet.clips?.usual;
    if (!usual) return;
    const next = on ? { format: sheet.settings.format, audio: sheet.settings.audio } : usual;
    // Crossing between audio and video formats, Audio only's way back is the one left.
    if (isAudioFormat(next.format) !== isAudioFormat(s.format)) setOther(s.format);
    set(next);
  };
  const video = s.format === "mp4" || s.format === "mov";
  const audioOnly = isAudioFormat(s.format);
  // Selected images, text or held frames: one picture, so nothing about time or sound applies.
  const picture = isImageFormat(s.format);
  const sizeKey = s.size ? `${s.size.width}x${s.size.height}` : "";
  const fitted = fittedSize(sheet.canvas, s.size);
  const autoRate = autoBitrate(fitted.width, fitted.height, s.fps ?? sheet.canvas.fps);
  return (
    <Modal title={span && selectionOnly ? "Export Selection" : "Export"} width={680} onClose={close} onEnter={() => void start()}>
      {span && (
        <div className="mb-4 grid grid-cols-2 gap-2" role="radiogroup" aria-label="What to export" data-export-scope>
          <ScopeOption
            on={!selectionOnly}
            title="Whole Video"
            detail={clock(sheet.duration, { tenths: true })}
            onClick={() => choose(false)}
            data-export-whole
          />
          <ScopeOption
            on={selectionOnly}
            title={sheet.clips ? `Selected ${sheet.clips.ids.length === 1 ? "Clip" : "Clips"}` : "Selection"}
            detail={`${sheet.clips ? `${sheet.clips.ids.length === 1 ? "1 clip" : `${sheet.clips.ids.length} clips`} · ` : ""}${clock(span.in, { tenths: true })}–${clock(span.out, { tenths: true })}`}
            onClick={() => choose(true)}
            data-export-only
          />
        </div>
      )}
      <div className="flex flex-col gap-3">
        <Row label="Export As">
          <TextInput
            autoFocus
            className="flex-1"
            value={name}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => (setName(e.target.value), setError(undefined))}
          />
          <span className="text-text-dim">.{s.format}</span>
        </Row>
        <Row label="Where">
          <span className="min-w-0 flex-1 truncate text-text-strong" title={folder}>
            {folder.replace(/^\/Users\/[^/]+/, "~")}
          </span>
          <Button onClick={async () => (await host.chooseFolder(folder).then((f) => f && setFolder(f)), setError(undefined))}>Choose…</Button>
        </Row>
        <Row label="File format">
          <div className="w-72">
            <Select value={s.format} onChange={(e) => pick(e.target.value as ExportSettings["format"])} data-export-format>
              {FORMATS.filter(([f]) => kind(f) === kind(s.format)).map(([f, label]) => (
                <option key={f} value={f}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          {!picture && <Button onClick={() => setAdvanced((a) => !a)}>{advanced ? "Hide Options" : "Options…"}</Button>}
        </Row>
        {picture ? (
          <>
            {s.format !== "png" && (
              <Row label="Quality">
                <SliderTrack value={s.quality} min={1} max={100} step={1} name="export-quality" onChange={(v) => set({ quality: Math.round(v) })} />
                <span className="w-8 text-right tabular-nums text-text-dim">{s.quality}</span>
              </Row>
            )}
            <Row label="">
              <span className="text-text-dim" data-export-picture>
                The selected {sheet.clips!.ids.length === 1 ? "clip" : "clips"} at {clock((span!.in + span!.out) / 2, { tenths: true })}, cut to {sheet.clips!.ids.length === 1 ? "its" : "their"} edges{s.format === "jpg" ? "" : ", transparent around"}.
              </span>
            </Row>
          </>
        ) : (
          <Row label="">
            <Check label="Audio only" checked={audioOnly} disabled={silent} title={silent ? "The selected clips have no sound" : undefined} onChange={() => (setOther(s.format), pick(other))} />
          </Row>
        )}
        {!audioOnly &&
          !picture &&
          sheet.files.map((f) => (
            <Row key={f.id} label="">
              <Check label={f.title} checked={s.files.includes(f.id)} onChange={(on) => set({ files: on ? [...s.files, f.id] : s.files.filter((x) => x !== f.id) })} data-export-file={f.id} />
            </Row>
          ))}
        {!picture && <SpeedRow speed={s.speed} length={span && selectionOnly ? span.out - span.in : sheet.duration} onChange={(speed) => set({ speed })} />}
      </div>
      {advanced && !picture && (
        <div className="mt-4 flex flex-col gap-3 rounded-md bg-well/60 p-4">
          {!audioOnly && (
            <>
              <div className="text-text-strong">Video</div>
              <Row label="Frame rate">
                <div className="w-40">
                  <Select value={s.fps ?? ""} onChange={(e) => set({ fps: e.target.value ? Number(e.target.value) : null })}>
                    <option value="">Automatic ({sheet.canvas.fps})</option>
                    {FRAME_RATES.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </Select>
                </div>
              </Row>
              <Row label="Dimensions">
                <div className="w-56">
                  <Select
                    value={sizeKey}
                    onChange={(e) => {
                      const [w, h] = e.target.value.split("x").map(Number);
                      set({ size: w && h ? { width: w, height: h } : null });
                    }}
                  >
                    <option value="">
                      Current ({sheet.canvas.width}×{sheet.canvas.height})
                    </option>
                    {SIZES.map(([w, h]) => (
                      <option key={w} value={`${w}x${h}`}>
                        Fit within {w}×{h}
                      </option>
                    ))}
                  </Select>
                </div>
              </Row>
              {s.format !== "gif" && !(video && s.codec === "prores") && (
                <Row label="Data rate">
                  <DataRate value={s.bitrate} min={64} max={MAX_BITRATE} auto={autoRate} autoLabel={s.format === "webm" ? "Automatic (constant quality)" : "Automatic"} onChange={(bitrate) => set({ bitrate })} />
                </Row>
              )}
              {video && (
                <Row label="Compression type">
                  <div className="w-40">
                    <Select value={s.codec} onChange={(e) => set({ codec: e.target.value as ExportSettings["codec"] })}>
                      <option value="h264">H.264</option>
                      <option value="hevc">HEVC (H.265)</option>
                      {s.format === "mov" && <option value="prores">ProRes 422 HQ</option>}
                    </Select>
                  </div>
                </Row>
              )}
              {s.format !== "gif" && s.codec !== "prores" && (
                <Row label="Keyframe every">
                  <TextInput type="number" min={1} className="w-20 text-right" value={s.keyframe} onChange={(e) => set({ keyframe: Math.max(1, Number(e.target.value) || 1) })} />
                  <span className="text-text-dim">frames</span>
                </Row>
              )}
              {video && s.codec === "h264" && (
                <Row label="Profile">
                  <div className="w-72">
                    <Select value={s.profile} onChange={(e) => set({ profile: e.target.value as ExportSettings["profile"] })}>
                      <option value="baseline">Baseline (largest, plays everywhere)</option>
                      <option value="main">Main</option>
                      <option value="high">High (smallest, newer devices)</option>
                    </Select>
                  </div>
                </Row>
              )}
            </>
          )}
          {s.format !== "gif" && (
            <>
              <div className="mt-1 text-text-strong">Audio</div>
              {!audioOnly && (
                <Row label="">
                  <Check label="Encode audio" checked={s.audio} disabled={silent} title={silent ? "The selected clips have no sound" : undefined} onChange={(audio) => set({ audio })} />
                </Row>
              )}
              {s.audio && s.format !== "wav" && (
                <Row label="Data rate">
                  <DataRate value={s.audioBitrate} min={64} max={320} auto={256} onChange={(audioBitrate) => set({ audioBitrate })} />
                </Row>
              )}
            </>
          )}
          <div>
            <Button onClick={() => setS({ ...DEFAULT_EXPORT, format: s.format, files: s.files, speed: s.speed })}>Restore Defaults</Button>
          </div>
        </div>
      )}
      {muted.length > 0 && s.audio && s.format !== "gif" && !picture && (
        <div className="mt-4 flex items-center gap-3 rounded-lg border border-warning/50 bg-warning/12 px-3 py-2 text-text-strong" data-export-muted>
          <Icon name="speaker-slash" size={18} filled className="shrink-0 text-warning" />
          <span className="flex-1">
            <span className="font-semibold">{muted.join(", ")}</span> {muted.length === 1 ? "is muted: its audio won't be exported." : "are muted: their audio won't be exported."}
          </span>
          {unmute && <Button onClick={unmute}>Unmute</Button>}
        </div>
      )}
      {error && (
        <div className="mt-4 flex items-center gap-2 text-danger">
          <span className="flex-1">{error}</span>
          {exists && <Button onClick={() => void start(true)}>Replace</Button>}
        </div>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={close}>Cancel</Button>
        <Button look="primary" disabled={!name.trim()} onClick={() => void start()} data-export-go>
          {span && selectionOnly ? "Export Selection" : "Export"}
        </Button>
      </div>
    </Modal>
  );
}

/** One side of the export dialog's header: the whole video or only the selection, so a selection is never exported by mistake. */
function ScopeOption({ on, title, detail, onClick, ...data }: { on: boolean; title: string; detail: string; onClick: () => void; [data: `data-${string}`]: unknown }) {
  return (
    <button type="button"
      {...data}
      role="radio"
      aria-checked={on}
      aria-label={title}
      onClick={onClick}
      onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
      className={`flex flex-col items-start gap-0.5 rounded-lg px-4 py-3 text-left ${on ? "bg-accent-wash ring-2 ring-accent" : "bg-well/60 ring-1 ring-divider hover:ring-text-faint"}`}
    >
      <span className={`text-body font-semibold ${on ? "text-accent" : "text-text-strong"}`}>{title}</span>
      <span className="text-label text-text-muted tabular-nums">{detail}</span>
    </button>
  );
}

/** The running export's progress, then Show in Finder / Open when it is done; a failure stays until dismissed. */
function ExportProgress({ job, host }: { job: ExportJob; host: ExportHost }) {
  const file = job.output.split("/").at(-1);
  return (
    <Toast
      title={job.state === "running" ? `Exporting ${file}` : job.state === "done" ? `Exported ${file}` : `Export failed: ${file}`}
      hint={job.output}
      done={job.state === "done"}
      onDismiss={job.state === "running" ? undefined : () => replica.exportJob(undefined)}
    >
      {job.state === "running" && job.stage && (
        <div className="mb-1 text-label text-text-muted" data-export-stage>
          {job.stage}
        </div>
      )}
      {job.state === "running" && (
        <div className="flex items-center gap-2">
          <Progress value={job.progress} className="flex-1" />
          <span className="w-9 text-right font-mono text-label tabular-nums">{Math.round(job.progress * 100)}%</span>
          <Button onClick={() => host.cancelExport(job.id)}>Cancel</Button>
        </div>
      )}
      {job.state === "done" && (
        <div className="flex justify-end gap-2">
          <Button onClick={() => host.showFile(job.output)}>Show in Finder</Button>
          <Button onClick={() => host.showFile(job.output, true)}>Open</Button>
        </div>
      )}
      {job.state === "failed" && <div className="text-danger">{job.error}</div>}
    </Toast>
  );
}

/** A saved Snapshot, with Show in Finder / Open. */
export function SnapshotSaved({ host }: { host: ExportHost }) {
  const path = useView((v) => v.snapshot);
  if (!path) return null;
  return (
    <Toast title={`Saved ${path.split("/").at(-1)}`} hint={path} done onDismiss={() => replica.snapshot(undefined)}>
      <div className="flex justify-end gap-2">
        <Button onClick={() => host.showFile(path)}>Show in Finder</Button>
        <Button onClick={() => host.showFile(path, true)}>Open</Button>
      </div>
    </Toast>
  );
}

/** The Export dialog, from the view store. */
export function ExportUi({ host, muted, unmute }: { host: ExportHost; muted?: string[]; unmute?: () => void }) {
  const sheet = useView((v) => v.exportSheet);
  return sheet ? <ExportDialog key={sheet.name + sheet.folder} sheet={sheet} host={host} muted={muted} unmute={unmute} /> : null;
}

/** The running export's toast, from the view store. */
export function ExportToast({ host }: { host: ExportHost }) {
  const job = useView((v) => v.exportJob);
  return job ? <ExportProgress job={job} host={host} /> : null;
}
