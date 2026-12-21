import { memo, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { Project, Session } from "@beacon/model";
import type { Host } from "./app";
import { pressItem } from "./drop";
import { AI_TOOLS, annotations, audioEffects, inUseOrder, toolItem, transitions, visualEffects, type Item } from "./panel-items";
import { TransitionPreview, useYours } from "./transition";
import type { Init, RecordSheet } from "./rpc";
import { Button, Check, DeviceSelect, Icon, ItemTile, LevelMeter, RailButton, Toggle, type IconName } from "./controls";
import { TRANSITION_RECIPES, YOURS_PREF, type YoursEntry } from "@beacon/features/ui";
import { HEADPHONES, useCountdown, useNarrationSpan, useRecordLevels } from "./record";
import { MediaBin } from "./media-bin";
import { CaptionsWaiting } from "./captions";
import { replica, useView } from "./store";
import { useOnline } from "./online";
import { useQuery } from "./query";

/** The tool panels, in order, with an icon each. */
export const TOOLS: { id: string; label: string; icon: IconName }[] = [
  { id: "media", label: "Media", icon: "film-strip" },
  { id: "annotations", label: "Annotations", icon: "chat-centered-text" },
  { id: "visualEffects", label: "Visual Effects", icon: "magic-wand" },
  { id: "transitions", label: "Transitions", icon: "intersect" },
  { id: "audioEffects", label: "Audio Effects", icon: "waveform" },
  { id: "narration", label: "Narration", icon: "microphone" },
  { id: "ai", label: "AI", icon: "sparkle" },
];

export function ToolRail({ session, host }: { session?: Session; host: Host }) {
  return (
    <div className="panel-card flex w-14 shrink-0 flex-col items-center gap-1 overflow-hidden py-2 select-none">
      {TOOLS.map((t) => {
        const on = session?.panels.tool === t.id;
        return (
          <RailButton key={t.id} active={on} title={t.label} aria-label={t.label} onClick={() => host.run("panel.show", { tool: on ? null : t.id })}>
            <Icon name={t.icon} size={22} filled={on} />
          </RailButton>
        );
      })}
      {/* At the foot of the rail, apart from the panels: it opens a dialog. */}
      <div className="mt-auto">
        <RailButton active={false} title="Send Feedback" aria-label="Send Feedback" onClick={() => host.app("app.feedback")} data-feedback-open>
          <Icon name="smiley" size={22} />
        </RailButton>
      </div>
    </div>
  );
}

/** Memoised: it doesn't show the session, so playback ticks don't re-render it. */
export const ToolPanel = memo(function ToolPanel({
  tool,
  project,
  init,
  thumbs,
  waveforms,
  host,
}: {
  tool: string;
  project: Project;
  init?: Init;
  thumbs: Record<string, string>;
  waveforms: Record<string, Record<number, number[]>>;
  host: Host;
}) {
  const label = TOOLS.find((t) => t.id === tool)?.label ?? tool;
  if (tool === "media") return <MediaBin project={project} thumbs={thumbs} waveforms={waveforms} host={host} />;
  if (tool === "ai") return <AiPanel host={host} />;
  if (tool === "narration") return <NarrationPanel host={host} />;
  const effects = visualEffects(init);
  const items: Record<string, Item[]> = { annotations: annotations(init), visualEffects: effects, transitions: transitions(init), audioEffects: audioEffects(init) };
  if (tool === "transitions") return <ItemsPanel key={tool} title={label} items={items[tool]!} host={host} short={project.settings.height > project.settings.width} />;
  if (items[tool]) return <ItemsPanel key={tool} title={label} items={items[tool]} host={host} />;
  return (
    <Panel title={label}>
      <div className="mt-6 text-center text-body text-text-faint">Not in Beacon yet</div>
    </Panel>
  );
});

/**
 * Annotations or effects, as Camtasia's panels have them: dragged onto media (on the timeline or the canvas); a
 * click selects one; a double-click applies it to the selected clips. Each use is counted for ⌘K's order.
 */
function ItemsPanel({ title, items: all, host, short }: { title: string; items: Item[]; host: Host; short?: boolean }) {
  const [selected, setSelected] = useState<string>();
  const cut = all.some((it) => it.command === "edit.addTransition");
  // Transitions in tabs, opening on the one for the format; each A–Z.
  const [tab, setTab] = useState<"simple" | "stylised" | "yours">(short ? "stylised" : "simple");
  const yours = useYours();
  const tabOf = (it: Item) => TRANSITION_RECIPES[it.art as keyof typeof TRANSITION_RECIPES]?.tab ?? "stylised";
  // The user's overlay videos are Stylised transitions, at the end of that tab; Yours is what agents designed.
  // An overlay's own tile, not an agent's design built on it.
  const overlay = (y: YoursEntry) => !!y.recipe.overlay?.library && y.kind === `yours-overlay-${y.recipe.overlay.library}`;
  const mine = yours.filter(overlay);
  const az = (a: Item, b: Item) => a.label.localeCompare(b.label);
  const items = !cut ? all : (tab === "yours" ? yours.filter((y) => !overlay(y)).map(yoursItem) : all.filter((it) => tabOf(it) === tab)).sort(az);
  const saved = (kind: string) => yours.find((y) => y.kind === kind);
  const forget = (kind: string) => {
    const y = saved(kind);
    const library = y && overlay(y) ? y.recipe.overlay!.library : undefined;
    void (library ? host.removeOverlay(library) : host.setPreference(YOURS_PREF, JSON.stringify(yours.filter((y) => y.kind !== kind))));
  };
  const [adding, setAdding] = useState(false);
  const [overlayError, setOverlayError] = useState<string>();
  // An overlay video (a light leak, film burn, ink) of the user's: Beacon reads how to lay it on and makes its transition.
  const addOverlay = async () => {
    const path = await host.chooseFile(["mp4", "mov", "m4v", "webm"]);
    if (!path) return;
    setAdding(true);
    const r = await host.addOverlay(path).finally(() => setAdding(false));
    setOverlayError(r.ok ? undefined : (r.error ?? `${path.split("/").pop()} couldn't be read`));
  };
  const hint = cut ? "Drag onto a clip's edge, or double-click for the whole picture at the nearest cut" : "Drag onto a clip, or double-click";
  const use = (it: Item, command: string, args: unknown) => {
    host.run(command, args);
    host.itemUsed(it.item);
  };
  const tile = (it: Item) => (
    <ItemTile
      key={it.item}
      art={cut ? undefined : it.art}
      picture={cut ? saved(it.art!) ? <YoursPreview entry={saved(it.art!)!} forget={() => forget(it.art!)} /> : <TransitionPreview kind={it.art!} /> : undefined}
      title={cut ? undefined : `${it.title}. ${hint}`}
      data-item={it.item}
      selected={selected === it.item}
      onPointerDown={(e) => pressItem(e, it, (command, args) => use(it, command, args), { click: () => setSelected(it.item) })}
      onDoubleClick={() => use(it, it.command, it.args)}
      onContextMenu={(e) => {
        e.preventDefault();
        host.tileMenu({ item: it.item, add: it.command === "edit.addAnnotation" ? "Add at Playhead" : cut ? "Add at Nearest Cut" : "Add to Selected Media", command: it.command, args: it.args });
      }}
    >
      {it.label}
    </ItemTile>
  );
  return (
    <Panel title={title}>
      {cut && (
        <Toggle
          className="mb-3"
          value={tab}
          options={[
            { value: "simple", label: "Simple", title: "Quiet transitions for any video" },
            { value: "stylised", label: "Stylised", title: "Energetic transitions, made for Shorts" },
            { value: "yours", label: "Yours", title: "Transitions an agent designed for you, kept for every project" },
          ]}
          onChange={setTab}
          data-transition-tabs
        />
      )}
      {tab === "yours" && cut && !items.length ? (
        <div className="mt-4 px-2 text-center text-label text-text-faint" data-yours-empty>
          Ask an agent connected to Beacon (Claude Code, Codex…) to design a transition: it appears here, for every project.
        </div>
      ) : (
        <div className="mb-3 text-center text-label text-text-faint">{hint}</div>
      )}
      <div className="grid grid-cols-2 gap-2">
        {items.map(tile)}
      </div>
      {cut && tab === "stylised" && (
        <>
          <div className="mt-4 mb-2 text-label text-text-muted" data-your-overlays>
            Your overlays
          </div>
          <div className="grid grid-cols-2 gap-2">
            {mine.map(yoursItem).sort(az).map(tile)}
            <ItemTile
              className="cursor-default"
              picture={<span className="flex aspect-[3/2] w-full items-center justify-center rounded-md border border-dashed border-text-faint/40 text-title text-text-muted">{adding ? "…" : "+"}</span>}
              title="Add a video of yours to lay over cuts: a light leak or film burn on black, an ink or paper reveal, or one with transparency. Beacon reads how to lay it on"
              disabled={adding}
              onClick={() => void addOverlay()}
              data-add-overlay
            >
              {adding ? "Reading…" : "Add Overlay…"}
            </ItemTile>
          </div>
          {overlayError && (
            <div className="mt-2 text-center text-label text-danger" data-overlay-error>
              {overlayError}
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

/** A saved transition as a panel item, placed like a built-in one by its kind. */
const yoursItem = (y: YoursEntry): Item => ({
  label: y.recipe.name,
  title: y.recipe.title || y.recipe.name,
  art: y.kind,
  item: `transition:${y.kind}`,
  command: "edit.addTransition",
  args: { kind: y.kind },
  traits: ["visual"],
  cut: { seconds: y.recipe.seconds },
});

/** A saved transition's tile picture: its strip, rendered when saved (15 frames a second), and a button deleting it from Yours. */
function YoursPreview({ entry, forget }: { entry: YoursEntry; forget: () => void }) {
  const n = entry.frames ?? 1;
  const style = { backgroundImage: entry.preview ? `url(${entry.preview})` : undefined, "--tr-n": n, "--tr-mid": `${n > 1 ? ((entry.still ?? 0) / (n - 1)) * 100 : 0}%`, "--tr-frame": "67ms" } as CSSProperties;
  return (
    <span className="group/yours relative block">
      <span className="tr-sprite relative block aspect-[3/2] w-full overflow-hidden rounded-md bg-black" style={style} data-transition-preview={entry.kind} />
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- inside the tile, a button, which can't hold another */}
      <span
        role="button"
        title="Delete from Yours (transitions already placed keep it)"
        aria-label={`Delete ${entry.recipe.name} from Yours`}
        className="absolute top-1 right-1 hidden size-5 cursor-default items-center justify-center rounded-full bg-black/70 text-text-strong group-hover/yours:flex hover:bg-black"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          forget();
        }}
        data-yours-delete={entry.kind}
      >
        <Icon name="x" size={12} />
      </span>
    </span>
  );
}

/**
 * Voice narration, as Camtasia's Narration tab has it: pick the microphone (its level shown), whether the timeline
 * is heard, then Start: a countdown, and the timeline plays while it records. The Record dialog does the same.
 */
function NarrationPanel({ host }: { host: Host }) {
  const span = useNarrationSpan();
  const narrating = useView((v) => !!v.narrating);
  const dialog = useView((v) => !!v.recordSheet);
  const [devices, setDevices] = useState<RecordSheet>();
  const [microphone, setMicrophone] = useState<string>();
  const [hear, setHear] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void host.narrationDevices().then((d) => {
      setDevices(d);
      setMicrophone(d.microphones.some((m) => m.id === d.sources.microphone?.id) ? d.sources.microphone!.id : d.microphones[0]?.id);
      setHear(!!d.hear);
    });
  }, [host]);
  // Asked for as soon as one is chosen, not at Narrate: the answer brings its level.
  const unasked = !!microphone && devices?.permissions.microphone === "not asked";
  useEffect(() => {
    if (unasked && !dialog)
      void host.recordAccess({ microphone: { id: microphone } }).then((r) => {
        setDevices((d) => d && { ...d, permissions: r.permissions });
        if (r.error) setError(r.error);
      });
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- on [unasked, dialog] alone
  }, [unasked, dialog]);
  // Its level: previewed while idle; while it records, the take sends it. The Record dialog has the microphone while open.
  const granted = devices?.permissions.microphone === "granted";
  const preview = granted && !!microphone && !narrating && !dialog;
  const level = useRecordLevels(host, preview ? { microphone: { id: microphone } } : undefined, [granted, microphone, narrating, dialog]).microphone;
  const countdown = useCountdown(() => {
    void host.startNarration({ id: microphone }, hear && !span.still).then((r) => {
      countdown.cancel();
      setError(r.ok ? undefined : r.error);
    });
  });
  const counting = countdown.counting;
  const start = () => {
    setError(undefined);
    countdown.start();
  };
  return (
    <Panel title="Narration">
      <div className="flex flex-col gap-3 text-body" data-narration-panel>
        <DeviceSelect devices={devices?.microphones ?? []} value={microphone} disabled={narrating || counting !== undefined} onChange={setMicrophone} aria-label="Microphone" />
        <div className="flex">
          <LevelMeter label="Microphone level" db={level?.db} peak={level?.peak} />
        </div>
        {devices && !granted && devices.permissions.microphone !== "not asked" && (
          <span className="text-caption text-warning">Allow Beacon in System Settings › Privacy › Microphone</span>
        )}
        {!span.still && (
          <Check label="Hear the timeline while recording" checked={hear} disabled={narrating} onChange={setHear} data-narration-hear />
        )}
        {hear && !span.still && <span className="text-caption text-warning">{HEADPHONES}</span>}
        {narrating ? (
          <Button look="danger" onClick={() => host.stopNarration()} data-narration-stop-panel>
            Stop Recording
          </Button>
        ) : counting !== undefined ? (
          <Button onClick={countdown.cancel} data-narration-countdown>
            Starting in {Math.max(counting, 1)}… (Cancel)
          </Button>
        ) : (
          <Button look="primary" disabled={!microphone} onClick={start} data-narration-start>
            Start Voice Recording
          </Button>
        )}
        {error && <span className="text-caption text-danger">{error}</span>}
      </div>
    </Panel>
  );
}

/**
 * The AI tools read transcripts: offline, with a transcriber that needs the internet and media that has none yet,
 * they can't work. Returns that transcriber's name then.
 */
function useOffline(host: Host): string | undefined {
  const online = useOnline();
  const project = useView((v) => v.project);
  const transcriber = useView((v) => v.preferences.find((p) => p.id === "transcriber"));
  const chosen = transcriber?.options.find((o) => o.id === transcriber.value);
  const needs = !online && !!chosen?.online;
  // Asked only then: it works out the whole silence plan just to say which media has no transcript.
  const silences = useQuery<{ waiting: string[] }>(host, needs ? "transcript.silences" : "", {}, project);
  return needs && silences?.waiting.length ? chosen!.title : undefined;
}

/** Edits that read the media (its transcript, its recording's cursor) and change the whole timeline: each opens its review in the properties panel. */
function AiPanel({ host }: { host: Host }) {
  const offline = useOffline(host);
  const online = useOnline();
  // What the user uses most first, as ⌘K has it; set when the panel opens, so no tile moves as it is clicked.
  const [tools] = useState(() => inUseOrder(AI_TOOLS.map((t) => ({ ...t, item: toolItem(t) })), replica.get().usedItems));
  return (
    <Panel title="AI">
      <div className="mb-3 text-center text-label text-text-faint">Review on the timeline, then apply</div>
      {offline && (
        <div className="mb-3 rounded-md bg-chip px-3 py-2 text-caption text-warning" data-ai-offline>
          You're offline and {offline} needs the internet. Apple's transcriber works offline (Settings › Transcripts).
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        {tools.map((t) => (
          <ItemTile
            key={t.id}
            art={t.art}
            title={t.online && !online ? "You're offline" : offline && t.transcript !== false ? `${offline} needs the internet` : t.title}
            disabled={(!!offline && t.transcript !== false) || (!!t.online && !online)}
            onClick={() => (t.start(host), host.itemUsed(t.item))}
            data-ai={t.id}
          >
            {t.label}
          </ItemTile>
        ))}
      </div>
      <CaptionsWaiting />
    </Panel>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="panel-card flex w-[290px] shrink-0 flex-col scroll-y">
      <div className="py-3 text-center text-heading font-semibold text-text-strong">{title}</div>
      <div className="px-3">{children}</div>
    </div>
  );
}
