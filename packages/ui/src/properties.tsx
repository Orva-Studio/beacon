import { useEffect, useMemo, useRef, useState } from "react";
import type { Clip, EffectInstance, Project, Session, Track } from "@beacon/model";
import { isYours, styled, TRANSITION_RECIPES, transitionEdge, transitionPartner } from "@beacon/features/ui";
import { assetName, clipSpeed, EASINGS, formatColor, inspectorTabs, KeptLooksSchema, rationalToNumber, ticksToSeconds, wordsInWindow } from "@beacon/model";
import type { Host } from "./app";
import { boxGroup, cameraTurn, contentSize, valueAt } from "./canvas-clips";
import type { Init } from "./rpc";
import type { CaptionStyle, Recipe } from "@beacon/features";
import { NO_NESTED, timelineView } from "./timeline-draw";
import { Button, Check, clamp, isTyping, ColorRow, ColorSwatch, Fold, FoldSection, fromHex, ListSelect, NumberBox, Row, Section, Select, Slider, Stepper, Tab, TextArea, TextInput, Toggle, Under, TrashButton, Icon, Modal, type IconName, type RGBA, RotationGizmo, Heading } from "./controls";
import { replica, useView } from "./store";
import { useQuery } from "./query";
import { propsOf } from "./props";
import { copiedIds } from "./clip-ids";
import { BrollTab } from "./broll";
import { AngleTab } from "./angles";
import { MotionTab } from "./motion";
import { StyleControls, TransitionTab, useYours } from "./transition";
import { SIDE_PANEL } from "./side-panel";

/**
 * The properties panel: icon tabs, the clip's name, then the tab's
 * controls, showing values at the playhead. Edits apply to every selected
 * clip at the playhead (`clip.set` with `at`); a slider drag is one undo step.
 */
/** Equal as JSON values are, whatever order their keys were written in. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export function Properties({ project: full, session, host, init }: { project: Project; session: Session; host: Host; init?: Init }) {
  // With a group open, its clips are the ones being edited, shown at main-timeline times.
  const { project } = timelineView(full, session, init?.nested ?? NO_NESTED);
  const all = project.tracks.flatMap((t) => t.clips);
  const selected = session.selection.map((id) => all.find((c) => c.id === id)).filter((c): c is Clip => !!c);
  const clip = selected[0];
  const panel = useRef<HTMLDivElement>(null);
  const rev = useView((s) => s.rev);
  const focus = useView((s) => s.focusInputs);
  // An effect or annotation picked in the palette, or a tab stepped to by : [ and : ]: once it has arrived, the caret goes in its first input.
  useEffect(() => {
    if (!focus || !clip || !panel.current) return;
    if (focus.tab !== undefined ? session.inspector === focus.tab : (rev ?? 0) <= focus.rev) return;
    // Only soon after it was asked, and not from under a dialog: a late one would take the caret from wherever it is.
    if (performance.now() - focus.at > FOCUS_MS || document.querySelector("[data-modal], [data-palette]")) return replica.focusInputs(undefined);
    const scope = focus.effect ? panel.current.querySelector(`[data-effect="${clip.effects.at(-1)?.id}"]`) : panel.current;
    const first = scope && inputsIn(scope)[0];
    if (!first) return;
    first.focus();
    replica.focusInputs(undefined);
  });
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Esc from any control inside gives the keys back to the timeline
    <div
      ref={panel}
      role="region"
      aria-label="Inspector"
      className={`panel-card flex ${SIDE_PANEL} shrink-0 flex-col overflow-x-hidden scroll-y text-body`}
      // Tab and ⇧Tab go through the inputs in order (value boxes, menus, colour wells); Esc gives the keys back to the timeline.
      onKeyDown={(e) => {
        if (e.key === "Escape" && panel.current?.contains(document.activeElement)) {
          e.stopPropagation();
          // A value box's own Escape runs first and cancels what was typed.
          setTimeout(() => (document.activeElement as HTMLElement | null)?.blur());
          return;
        }
        // In an effect's section, ⌘⌫ removes the effect, as ⌫ does on a control that isn't typed in: not the clip (Delete) or a ripple.
        const section = (e.key === "Backspace" || e.key === "Delete") && !e.ctrlKey && !e.altKey && e.target instanceof Element ? e.target.closest("[data-effect]") : null;
        if (section && clip && (e.metaKey || !isTyping(e.target))) {
          e.preventDefault();
          e.stopPropagation();
          const fx = clip.effects.find((f) => f.id === section.getAttribute("data-effect"));
          if (!fx) return;
          (document.activeElement as HTMLElement | null)?.blur();
          host.run("effect.remove", { clip: clip.id, effect: fx.id }, `Remove ${init?.effects.find((d) => d.id === fx.type)?.title ?? "Effect"}`);
          return;
        }
        if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
        const list = inputsIn(panel.current!);
        const i = list.indexOf(document.activeElement as HTMLElement);
        if (i < 0) return;
        e.preventDefault();
        // Not the timeline's Tab too, which runs when the key comes from a control that isn't typed in (a colour well).
        e.stopPropagation();
        list[(i + (e.shiftKey ? -1 : 1) + list.length) % list.length]!.focus();
      }}
    >
      {!clip ? (
        <div className="p-4 text-center text-text-faint">{session.selection.length ? "Selection is not on the timeline" : "Select a clip to see its properties"}</div>
      ) : (
        <ClipProperties project={project} session={session} clip={clip} selected={selected} host={host} init={init} />
      )}
    </div>
  );
}

/** How long after a palette pick its effect's first input may still take the caret. */
const FOCUS_MS = 2000;

/** The properties panel's inputs, in order: value boxes, text, menus, colour wells and checkboxes, not a section's own header. */
function inputsIn(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("[data-input], input, select, textarea, button[role=checkbox]")].filter(
    (e) => !e.closest("[data-fold-head]") && !(e as HTMLInputElement).disabled && e.offsetParent !== null,
  );
}

type Tab = { id: string; title: string; icon: IconName };

/** The tabs every clip with media or effects can have; the rest come from its groups (`Init.tabs`). */
const CLIP_TABS: Record<string, Tab> = {
  speed: { id: "speed", title: "Clip Speed", icon: "gauge" },
  effects: { id: "effects", title: "Effects", icon: "sparkle" },
};

/** Sets fields of a prop group on the selected clips that have it; `key` makes a drag's changes one undo step. */
type Edit = (group: string, fields: Record<string, unknown>, label: string, key?: string) => void;

function ClipProperties({
  project,
  session,
  clip,
  selected,
  host,
  init,
}: {
  project: Project;
  session: Session;
  clip: Clip;
  selected: Clip[];
  host: Host;
  init?: Init;
}) {
  const traits = init?.clipTypes[clip.type] ?? [];
  const own = new Map((init?.tabs[clip.type] ?? []).map((t): [string, Tab] => [t.id, { ...t, icon: t.icon as IconName }]));
  const tabs = inspectorTabs(clip, [...own.keys()], !!init?.retimes.includes(clip.type), session.inspector).map((id) => CLIP_TABS[id] ?? own.get(id)!);
  const tab = tabs.find((t) => t.id === session.inspector) ?? tabs[0];
  const value = (group: string, field: string, fallback = 0) => valueAt(clip, session.playhead, group, field, fallback);
  const edit: Edit = (group, fields, label, key) => {
    const clips = selected.filter((c) => c === clip || c.type === clip.type || c.props[group] !== undefined).map((c) => c.id);
    host.run("clip.set", { clips, props: { [group]: fields }, at: session.playhead }, label, key);
  };

  return (
    <>
      <div className="flex border-b border-divider bg-tabbar">
        {tabs.map((t) => (
          <Tab key={t.id} title={t.title} active={t === tab} onClick={() => host.run("inspector.tab", { tab: t.id })}>
            {t.id === "effects" ? <span className="text-heading leading-none font-bold italic">fx</span> : <Icon name={t.icon} size={22} filled={t === tab} />}
          </Tab>
        ))}
      </div>
      {selected.length > 1 && <div className="border-b border-divider bg-panel py-2 text-center text-label text-text-faint">Editing {selected.length} clips</div>}
      {session.animation?.clip === clip.id && <AnimationSection clip={clip} id={session.animation.id} host={host} />}
      {tab?.id === "transform" && <Visual clip={clip} project={project} value={value} edit={edit} picture={traits.includes("picture")} turn={cameraTurn(clip, init?.effects)} />}
      {tab?.id === "transform" && clip.type === "video" && project.assets[clip.assetId ?? ""]?.kind === "recording" && <CameraDelay key={clip.id} clip={clip} host={host} />}
      {tab?.id === "speed" && (
        <ClipSpeed clip={clip} selected={selected} fps={rationalToNumber(project.settings.fps)} host={host} />
      )}
      {tab?.id === "cursor" && <Cursor value={value} clip={clip} edit={edit} />}
      {tab?.id === "callout" && <CalloutProps clip={clip} edit={edit} host={host} at={session.playhead} />}
      {tab?.id === "region" && <RegionProps clip={clip} value={value} edit={edit} />}
      {tab?.id === "caption" && <CaptionProps key={clip.id} clip={clip} selected={selected} project={project} host={host} />}
      {tab?.id === "broll" && <BrollTab key={clip.id} clip={clip} project={project} session={session} host={host} />}
      {tab?.id === "angle" && <AngleTab key={clip.id} clip={clip} project={project} session={session} host={host} />}
      {tab?.id === "transition" && <TransitionTab key={clip.id} clip={clip} host={host} />}
      {tab?.id === "motion" && <MotionTab key={clip.id} clip={clip} project={project} session={session} host={host} />}
      {tab?.id === "audio" && (
        <Section>
          <Slider
            label="Volume"
            title="Volume at the playhead"
            value={value("audio", "volume", 1) * 100}
            max={100}
            unit="%"
            onChange={(v, key) => edit("audio", { volume: v / 100 }, "Volume", key)}
          />
          <Slider
            label="Boost"
            title="Boost a quiet recording, up to 500%"
            value={value("audio", "gain", 1) * 100}
            max={500}
            unit="%"
            onChange={(v, key) => edit("audio", { gain: v / 100 }, "Boost", key)}
          />
          <Under className="flex flex-col gap-3">
            <Check label="Mute" checked={!!propsOf<{ muted?: boolean }>(clip, "audio").muted} onChange={(on) => edit("audio", { muted: on }, on ? "Mute Clip" : "Unmute Clip")} />
            <Check label="Mix to mono" checked={false} disabled />
            <Check
              label="Auto-normalize loudness"
              checked={propsOf<{ normalize: boolean }>(clip, "audio").normalize}
              onChange={(on) => edit("audio", { normalize: on }, "Auto-normalize Loudness")}
            />
          </Under>
        </Section>
      )}
      {tab?.id === "effects" && clip.effects.map((e) => (
          <Effect key={e.id} clip={clip} effect={e} targets={effectTargets(selected, e, project.tracks)} partner={transitionPartner(project.tracks, clip, e)} host={host} def={init?.effects.find((x) => x.id === e.type)} selected={session.effects.some((x) => x.clip === clip.id && x.id === e.id)} />
        ))}
      <ClipId ids={selected.map((c) => c.id)} host={host} />
    </>
  );
}

/** The clip's id at the foot of its properties, to name it to an agent: a click copies it (all of them, with several selected). */
function ClipId({ ids, host }: { ids: string[]; host: Host }) {
  const text = copiedIds(ids);
  return (
    <div className="mt-auto flex justify-center px-4 pt-6 pb-3">
      <button type="button"
        data-clip-id
        title={ids.length > 1 ? "Copy ids for an agent" : "Copy id for an agent"}
        className="max-w-full truncate rounded-md bg-control px-2 py-0.5 font-mono text-label text-text-faint hover:text-text-muted"
        onClick={() => {
          host.copyText(text);
          replica.status(`Copied ${text}`);
        }}
      >
        {ids.length > 1 ? `${ids[0]} + ${ids.length - 1} more` : ids[0]}
      </button>
    </div>
  );
}

/** A take's camera against its sound, set by hand: every camera clip of the take moves, one undo step. */
function CameraDelay({ clip, host }: { clip: Clip; host: Host }) {
  const delay = (clip.props.media as { delay?: number } | undefined)?.delay ?? 0;
  return (
    <Section>
      <Row label="Camera delay" title="How far the camera lags its sound. Moves every camera clip of the take">
        <div className="flex-1" />
        <div data-camera-delay>
          <NumberBox value={delay} unit=" ms" digits={0} min={-2000} max={2000} onCommit={(ms) => host.run("media.cameraDelay", { clip: clip.id, ms: Math.round(ms) }, "Camera Delay")} />
        </div>
      </Row>
      <Under className="text-caption text-text-faint">Positive if lips move after the sound</Under>
    </Section>
  );
}

function Visual({ clip, project, value, edit, picture, turn }: { clip: Clip; project: Project; value: (g: string, f: string, d?: number) => number; edit: Edit; picture: boolean; turn?: number }) {
  const stored = contentSize(project, clip);
  const box = boxGroup(clip);
  const size: [number, number] | undefined = stored && box ? [value(box, "width", stored[0]), value(box, "height", stored[1])] : stored;
  const crop = (side: string) => value("crop", side);
  const sx = value("transform", "scaleX", 1);
  const sy = value("transform", "scaleY", 1);
  const cw = size ? size[0] - crop("left") - crop("right") : undefined;
  const ch = size ? size[1] - crop("top") - crop("bottom") : undefined;
  const degrees = (value("transform", "rotation") * 180) / Math.PI;
  const border = propsOf<{ thickness: number; color: RGBA }>(clip, "border");
  // Scale keeps the clip's aspect: the slider scales both axes.
  const setScale = (pct: number, key?: string) => edit("transform", { scaleX: pct / 100, scaleY: (pct / 100) * (sy / (sx || 1)) }, "Scale", key);
  return (
    <>
      <Section>
        <Slider label="Scale" value={sx * 100} max={400} unit="%" onChange={(v, key) => setScale(Math.max(1, v), key)} reset={() => setScale(100)} />
        <Slider label="Opacity" value={value("transform", "opacity", 1) * 100} max={100} unit="%" onChange={(v, key) => edit("transform", { opacity: v / 100 }, "Opacity", key)} />
      </Section>
      <Section>
        <div className="flex items-center justify-between">
          <Heading>Rotation</Heading>
          <RotationGizmo
            value={{ x: (value("transform", "rotationX") * 180) / Math.PI, y: (value("transform", "rotationY") * 180) / Math.PI, z: degrees }}
            onChange={(axis, deg, key) => {
              // The camera an effect turns stops at its limit: past it the field would say more than the picture shows.
              const rad = turn && axis !== "z" ? clamp((deg * Math.PI) / 180, -turn, turn) : (deg * Math.PI) / 180;
              edit("transform", { [axis === "z" ? "rotation" : axis === "x" ? "rotationX" : "rotationY"]: rad }, "Rotation", key);
            }}
          />
        </div>
      </Section>
      <Section>
        <div className="flex items-start justify-between">
          <Heading className="mt-1">Position</Heading>
          <div className="flex flex-col gap-2">
            <Stepper axis="X" value={value("transform", "x")} onChange={(v) => edit("transform", { x: v }, "Position")} />
            <Stepper axis="Y" value={value("transform", "y")} onChange={(v) => edit("transform", { y: v }, "Position")} />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between">
          <Heading>Size</Heading>
          <div className="flex flex-col gap-2">
            <Stepper axis="Width" value={cw === undefined ? undefined : cw * sx} onChange={cw ? (v) => edit("transform", { scaleX: Math.max(1, v) / cw }, "Size") : undefined} />
            <Stepper axis="Height" value={ch === undefined ? undefined : ch * sy} onChange={ch ? (v) => edit("transform", { scaleY: Math.max(1, v) / ch }, "Size") : undefined} />
          </div>
        </div>
      </Section>
      {picture && (
        <Section>
          <Slider unit="" label="Border" title="Thickness, 0 for none" value={border.thickness} max={100} onChange={(v, key) => edit("border", { thickness: Math.max(0, v) }, "Border", key)} />
          {/* No opacity of its own: beside the clip's, a second Opacity read as a duplicate that did nothing. */}
          <ColorRow label="Color" color={border.color} opacity={false} onChange={(color, key) => edit("border", { color }, "Border Color", key)} />
        </Section>
      )}
    </>
  );
}

/** The Clip Speed section: the speed, and the duration it gives as minutes, seconds and frames (editing it sets the speed). */
function ClipSpeed({ clip, selected, fps, host }: { clip: Clip; selected: Clip[]; fps: number; host: Host }) {
  const speed = clipSpeed(clip);
  // The selected clips only; a recording's other clips keep their speed unless they are selected too.
  const set = (v: number | null) => host.run("clip.speed", { clips: selected.map((c) => c.id), speed: v === null ? null : clamp(v, 0.1, 10), linked: false }, "Clip Speed");
  const perSecond = Math.round(fps);
  const frames = Math.round(ticksToSeconds(clip.duration) * fps);
  const [m, sec, f] = [Math.floor(frames / (perSecond * 60)), Math.floor(frames / perSecond) % 60, frames % perSecond];
  const media = ticksToSeconds(clip.duration) * speed;
  const setDuration = (mm: number, ss: number, ff: number) => {
    const seconds = mm * 60 + ss + ff / fps;
    if (seconds > 0) set(media / seconds);
  };
  return (
    <Section>
      <Row label="Speed">
        <div className="flex-1" />
        <NumberBox value={speed} unit="x" digits={2} step={0.1} min={0.1} max={10} onCommit={set} />
        <button type="button" title="Reset to 1x" className={`ml-1 text-text-muted hover:text-text-strong ${speed === 1 ? "invisible" : ""}`} onClick={() => set(null)}>
          ↺
        </button>
      </Row>
      <Row label="Duration">
        <div className="flex flex-1 justify-end gap-1.5">
          {(
            [
              ["Minutes", m, (v: number) => setDuration(v, sec, f), 999],
              ["Seconds", sec, (v: number) => setDuration(m, v, f), 59],
              ["Frames", f, (v: number) => setDuration(m, sec, v), perSecond - 1],
            ] as const
          ).map(([name, v, commit, max]) => (
            <label key={name} className="flex flex-col items-center gap-0.5 text-caption text-text-muted">
              <NumberBox value={v} digits={0} min={0} max={max} width={46} onCommit={commit} />
              {name}
            </label>
          ))}
        </div>
        <span className="ml-1 w-3" />
      </Row>
    </Section>
  );
}

/** Font families the user's projects use, listed first, then every installed family. */
const FONTS = ["Suisse Intl", "Montserrat", "SF Pro", "Helvetica Neue", "Menlo"];
const WEIGHTS: [number, string][] = [
  [300, "Light"],
  [400, "Regular"],
  [500, "Medium"],
  [600, "Semibold"],
  [700, "Bold"],
];

/** What the font menus offer: the installed families (Beacon's own and downloaded Google fonts among them) and Google's. */
interface Fonts {
  installed?: string[];
  google?: { featured: string[]; families: string[] };
  /** A Google family's name in its own face (a data URL of just those letters). */
  sample: (family: string) => Promise<string | undefined>;
}

/** The font lists as last read, kept for the session: a menu opens on them while they're read again. */
const fontLists: { installed?: string[]; google?: Fonts["google"]; reading?: Promise<void> } = {};

/** Reads the font lists, and the featured Google fonts' faces, before any menu needs them (when a project opens). */
export function preloadFonts(host: Pick<Host, "query" | "appQuery">): Promise<void> {
  fontLists.reading ??= Promise.all([
    host.query("callout.fonts").then((f) => void (fontLists.installed ??= f as string[]), () => {}),
    host.appQuery("callout.googleFonts").then((g) => {
      const google = g as NonNullable<Fonts["google"]>;
      fontLists.google = google;
      for (const f of google.featured) loadSample(f, (family) => host.appQuery("callout.fontSample", { family }) as Promise<string | undefined>);
    }, () => {}),
  ]).then(() => {
    // Read again next time if either couldn't be (no project open yet).
    if (!fontLists.installed || !fontLists.google) fontLists.reading = undefined;
  });
  return fontLists.reading;
}

function useFonts(host: Host): Fonts {
  const live = useQuery<string[]>(host, "callout.fonts");
  if (live) fontLists.installed = live;
  const [google, setGoogle] = useState(fontLists.google);
  useEffect(() => {
    let mounted = true;
    void preloadFonts(host).then(() => mounted && setGoogle(fontLists.google));
    return () => void (mounted = false);
  }, [host]);
  return { installed: live ?? fontLists.installed, google, sample: (family) => host.appQuery("callout.fontSample", { family }) as Promise<string | undefined> };
}

/** Google families drawn in their own face in the menus, by family: the face's name, null while it loads, "" when it couldn't be. */
const samples = new Map<string, string | null>();
const sampleListeners = new Set<() => void>();

function loadSample(family: string, sample: Fonts["sample"]) {
  if (samples.has(family)) return;
  samples.set(family, null);
  void sample(family)
    .then(async (url) => {
      if (!url) throw new Error("no sample");
      const name = `beacon-sample-${family}`;
      const font = new FontFace(name, `url(${url})`);
      await font.load();
      document.fonts.add(font);
      samples.set(family, name);
    })
    .catch(() => samples.set(family, ""))
    .finally(() => sampleListeners.forEach((l) => l()));
}

/**
 * A font menu with each name in its own face: the families the user's projects use, Google's featured ones, every
 * installed family, then every Google family, narrowed by typing. Moving over a font previews it (`onPreview`, null
 * to go back), a Google one after a moment (it is downloaded to be shown); `none` is a first option with no font.
 */
function FontSelect({ value, fonts, onChange, onPreview, none, ...rest }: { value: string; fonts: Fonts; onChange: (font: string) => void; onPreview: (font: string | null) => void; none?: string } & Record<`data-${string}`, unknown>) {
  const [, loaded] = useState(0);
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(wait.current), []);
  useEffect(() => {
    // Faces landing are drawn a frame at a time, not one render each.
    let frame = 0;
    const redraw = () => void (frame ||= requestAnimationFrame(() => ((frame = 0), loaded((n) => n + 1))));
    sampleListeners.add(redraw);
    return () => void (sampleListeners.delete(redraw), cancelAnimationFrame(frame));
  }, []);
  const installed = fonts.installed ?? [];
  const have = new Set(installed.map((f) => f.toLowerCase()));
  const yours = [...new Set([...(value ? [value] : []), ...FONTS])];
  const google = (fonts.google?.families ?? []).filter((f) => !have.has(f.toLowerCase()));
  const isGoogle = new Set(google);
  const featured = (fonts.google?.featured ?? []).filter((f) => !yours.includes(f));
  // Google's two thousand are drawn by their samples alone: their names aren't each looked up among the Mac's fonts.
  const face = (f: string, group: string) => {
    const sample = isGoogle.has(f) ? samples.get(f) : undefined;
    return { fontFamily: sample ? `"${sample}", system-ui` : group === "Google Fonts" ? "system-ui" : `"${f}", system-ui` };
  };
  const option = (f: string, group: string) => ({ id: f, label: f, group, style: face(f, group), ...(isGoogle.has(f) && samples.get(f) !== "" && !samples.get(f) ? { busy: true } : {}) });
  const seen = (ids: string[]) => {
    for (const f of ids) if (isGoogle.has(f)) loadSample(f, fonts.sample);
  };
  const options = [
    ...(none ? [{ id: "", label: none }] : []),
    ...yours.map((f) => option(f, "Your fonts")),
    ...featured.map((f) => option(f, "Featured")),
    ...installed.filter((f) => !yours.includes(f) && !featured.includes(f)).map((f) => option(f, "All fonts")),
    ...google.filter((f) => !yours.includes(f) && !featured.includes(f)).map((f) => option(f, "Google Fonts")),
  ];
  return (
    <ListSelect
      {...rest}
      value={value}
      options={options}
      search="Search fonts"
      onSeen={seen}
      {...(!fonts.installed || !fonts.google ? { loading: "Loading fonts…" } : {})}
      onPreview={(f) => {
        clearTimeout(wait.current);
        // Each Google font previewed is downloaded: only one the pointer rests on.
        if (f !== null && isGoogle.has(f)) wait.current = setTimeout(() => onPreview(f), 300);
        else onPreview(f);
      }}
      onChange={(f) => {
        clearTimeout(wait.current);
        if (f !== value) onChange(f);
        onPreview(null);
      }}
    />
  );
}

/** A weight menu, each weight in `font` at that weight, previewed on the canvas under the pointer as fonts are. */
function WeightSelect({ value, font, onChange, onPreview, ...rest }: { value: number; font: string; onChange: (weight: number) => void; onPreview: (weight: number | null) => void } & Record<`data-${string}`, unknown>) {
  const weights = WEIGHTS.some(([w]) => w === value) ? WEIGHTS : [...WEIGHTS, [value, String(value)] as [number, string]];
  const face = font ? `"${font}", system-ui` : "system-ui";
  return (
    <ListSelect
      {...rest}
      value={String(value)}
      options={weights.map(([w, name]) => ({ id: String(w), label: name, style: { fontFamily: face, fontWeight: w } }))}
      onPreview={(w) => onPreview(w === null ? null : Number(w))}
      onChange={(w) => {
        if (Number(w) !== value) onChange(Number(w));
        onPreview(null);
      }}
    />
  );
}

/** Font and Weight rows; moving over a font or a weight previews it on the canvas (`preview`, null to go back). */
function FontRows({ font, weight, fonts, set, preview, label }: { font: string; weight: number; fonts: Fonts; set: (fields: { font?: string; weight?: number }, label: string) => void; preview: (fields: { font?: string; weight?: number } | null) => void; label: string }) {
  return (
    <>
      <Row label="Font">
        <FontSelect value={font} fonts={fonts} onChange={(f) => set({ font: f }, label)} onPreview={(f) => preview(f === null ? null : { font: f })} data-font />
      </Row>
      <Row label="Weight">
        <WeightSelect value={weight} font={font} onChange={(w) => set({ weight: w }, label)} onPreview={(w) => preview(w === null ? null : { weight: w })} data-weight />
      </Row>
    </>
  );
}

type Count = { from: number; to: number; seconds: number; decimals: number };
type CalloutProp = { shape: string; cornerRadius: number; count?: Count; fill?: RGBA; stroke?: { color: RGBA; width: number }; text?: { text: string; font: string; weight: number; size: number; color: RGBA; align: string; lineSpacing: number; outline?: { color: RGBA; width: number } } & Record<string, unknown> };

/** Annotation properties, what the user changes: text, font, size, colour; a shape's fill, outline and corners. */
function CalloutProps({ clip, edit, host, at }: { clip: Clip; edit: Edit; host: Host; at: number }) {
  const c = clip.props.callout as CalloutProp | undefined;
  const fonts = useFonts(host);
  const editing = useView((v) => v.editingText);
  if (!c) return null;
  const text = c.text;
  const setText = (fields: Partial<NonNullable<CalloutProp["text"]>>, label: string, key?: string) => edit("callout", { text: { ...text!, ...fields } }, label, key);
  return (
    <>
      {text && (
        <Section>
          <TextArea
            ref={(el) => {
              if (el && editing === clip.id) {
                el.focus();
                el.select();
                replica.editText(undefined);
              }
            }}
            className="mb-3 h-20 w-full"
            value={text.text}
            onChange={(e) => setText({ text: e.target.value }, "Edit Text", `text-${clip.id}`)}
          />
          <FontRows
            font={text.font}
            weight={text.weight}
            fonts={fonts}
            set={setText}
            preview={(fields) => host.previewEffect(fields === null ? null : { command: "clip.set", args: { clips: [clip.id], props: { callout: { text: { ...text, ...fields } } }, at } })}
            label="Font"
          />
          <Slider unit="" label="Size" value={text.size} min={8} max={400} onChange={(v, key) => setText({ size: Math.max(8, v) }, "Font Size", key)} />
          <ColorRow label="Color" color={text.color} onChange={(color, key) => setText({ color }, "Text Color", key)} />
          <Slider unit="" label="Line Spacing" wrap title="Space added between lines, in pixels (below 0 closes them up)" value={text.lineSpacing} min={-100} max={200} onChange={(v, key) => setText({ lineSpacing: v }, "Line Spacing", key)} />
          <ColorRow label="Outline" color={text.outline?.color ?? [0, 0, 0, 0]} onChange={(color, key) => setText({ outline: { width: text.outline?.width ?? 4, color } }, "Text Outline", key)} />
          {text.outline && text.outline.color[3] > 0 && (
            <Slider unit="" label="Thickness" value={text.outline.width} max={40} onChange={(width, key) => setText({ outline: { color: text.outline!.color, width: Math.min(100, Math.max(0, width)) } }, "Text Outline", key)} />
          )}
          <Row label="Align">
            <div className="flex gap-1">
              {(["left", "center", "right"] as const).map((a) => (
                <Button key={a} look={text.align === a ? "solid" : "quiet"} onClick={() => setText({ align: a }, "Alignment")}>
                  {a[0]!.toUpperCase() + a.slice(1)}
                </Button>
              ))}
            </div>
          </Row>
        </Section>
      )}
      {c.count && <CountRows count={c.count} set={(fields, label) => edit("callout", { count: { ...c.count!, ...fields } }, label)} />}
      {c.shape !== "text" && (
        <Section>
          <ColorRow label="Fill" color={c.fill} onChange={(fill, key) => edit("callout", { fill }, "Fill", key)} />
          <ColorRow label="Outline" color={c.stroke?.color} onChange={(color, key) => edit("callout", { stroke: { width: c.stroke?.width ?? 0, color } }, "Outline", key)} />
          <Slider unit="" label="Thickness" value={c.stroke?.width ?? 0} max={40} onChange={(width, key) => edit("callout", { stroke: { color: c.stroke?.color ?? [1, 1, 1, 1], width: Math.max(0, width) } }, "Outline", key)} />
          <Slider unit="" label="Corners" value={c.cornerRadius} max={200} onChange={(v, key) => edit("callout", { cornerRadius: Math.max(0, v) }, "Corner Radius", key)} />
        </Section>
      )}
    </>
  );
}

/** A counter's numbers: `{n}` in the text counts from From to To over Seconds. */
function CountRows({ count, set }: { count: Count; set: (fields: Partial<Count>, label: string) => void }) {
  return (
    <Section>
      <div className="mb-3 font-semibold text-text-strong">Count</div>
      <Row label="From" title="The number shown as the clip starts">
        <div className="flex-1" />
        <NumberBox value={count.from} digits={count.decimals} onCommit={(from) => set({ from }, "Count From")} />
      </Row>
      <Row label="To" title="The number it counts up (or down) to">
        <div className="flex-1" />
        <NumberBox value={count.to} digits={count.decimals} onCommit={(to) => set({ to }, "Count To")} />
      </Row>
      <Row label="Seconds" title="How long the count takes">
        <div className="flex-1" />
        <NumberBox value={count.seconds} unit=" s" digits={2} min={0} onCommit={(seconds) => set({ seconds: Math.max(0, seconds) }, "Count Length")} />
      </Row>
      <Row label="Decimals">
        <div className="flex-1" />
        <NumberBox value={count.decimals} digits={0} min={0} max={4} onCommit={(v) => set({ decimals: Math.round(Math.min(4, Math.max(0, v))) }, "Count Decimals")} />
      </Row>
    </Section>
  );
}

/** Align to page: each button puts the captions against an edge, or in the middle, at the usual distance. */
const ALIGN: { label: string; icon: IconName; fields: (margin: number) => Partial<CaptionStyle> }[] = [
  { label: "Top", icon: "align-top", fields: (m) => ({ anchorY: "top", offsetY: m }) },
  { label: "Left", icon: "align-left", fields: (m) => ({ anchorX: "left", offsetX: m }) },
  { label: "Middle", icon: "align-center-vertical", fields: () => ({ anchorY: "middle", offsetY: 0 }) },
  { label: "Centre", icon: "align-center-horizontal", fields: () => ({ anchorX: "center", offsetX: 0 }) },
  { label: "Bottom", icon: "align-bottom", fields: (m) => ({ anchorY: "bottom", offsetY: m }) },
  { label: "Right", icon: "align-right", fields: (m) => ({ anchorX: "right", offsetX: m }) },
];

/** The caption's words, then how every caption looks: one style for all of them (`captions.style`). */
function CaptionProps({ clip, selected, project, host }: { clip: Clip; selected: Clip[]; project: Project; host: Host }) {
  const fonts = useFonts(host);
  const [draft, setDraft] = useState<string>();
  // One style for all the captions on a track, kept on the track.
  const track = project.tracks.find((t) => t.clips.some((c) => c.id === clip.id));
  const style = track?.props?.captionStyle as CaptionStyle | undefined;
  const presets = useQuery<{ id: string; title: string; description: string; headline: boolean; style: CaptionStyle }[]>(host, "captions.presets");
  // The look the track's style is, until anything is changed from it.
  const look = presets?.find((p) => sameValue(p.style, style))?.id ?? "";
  if (!style || !track) return null;
  const words = wordsInWindow(clip, (clip.props.caption as { words?: { text: string; start: number; end: number; em?: boolean }[] } | undefined)?.words ?? []);
  const text = words.map((w) => w.text).join(" ");
  // Typed into a draft and set on leaving the field or Return: the words are re-timed from the whole text.
  const commit = () => {
    if (draft !== undefined && draft.trim() && draft !== text) host.run("caption.setText", { clip: clip.id, text: draft }, "Edit Caption");
    setDraft(undefined);
  };
  const set = (fields: Partial<Omit<CaptionStyle, "emphasis">> & { emphasis?: Partial<CaptionStyle["emphasis"]> }, label: string, key?: string) => host.run("captions.style", { style: fields, track: track.id }, label, key);
  const em = style.emphasis;
  const setEm = (fields: Partial<CaptionStyle["emphasis"]>, label: string, key?: string) => set({ emphasis: fields }, label, key);
  const own = clip.props.captionPlace as Partial<CaptionStyle> | undefined;
  const place = { ...style, ...own };
  const others = selected.filter((c) => c.type === "caption" && c.id !== clip.id).map((c) => c.id);
  // Align to page moves a caption placed on its own by itself (with the other captions selected), else every caption.
  const align = (fields: Partial<CaptionStyle>) => (own ? host.run("caption.place", { clip: clip.id, clips: others, place: fields }, others.length ? "Align Captions" : "Align Caption") : set(fields, "Align Captions"));
  return (
    <>
      <Section>
        <TextArea
          className="h-16 w-full"
          value={draft ?? text}
          title="Return to set"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              commit();
            }
            if (e.key === "Escape") setDraft(undefined);
          }}
        />
        <div className="mt-2 mb-1 text-caption text-text-faint">Click a word to make it a keyword</div>
        <div className="flex flex-wrap gap-1" data-caption-words>
          {words.map((w, i) => (
            <button type="button"
              // oxlint-disable-next-line react/no-array-index-key -- a caption's words are known by their place (emphasize takes it)
              key={`${w.start}-${i}`}
              data-caption-word={i}
              data-em={w.em ? "" : undefined}
              title={w.em ? "Keyword: click to unmark" : "Click to make a keyword"}
              className={`rounded px-1.5 py-0.5 text-label ${w.em ? "bg-accent font-semibold text-black" : "bg-chip text-text-dim hover:text-text-strong"}`}
              onClick={() => host.run("caption.emphasize", { clip: clip.id, words: [i], on: !w.em }, w.em ? "Plain Word" : "Keyword")}
            >
              {w.text}
            </button>
          ))}
        </div>
      </Section>
      <Section>
        <Row label="Look">
          <ListSelect
            value={look}
            title={presets?.find((p) => p.id === look)?.description}
            options={[...(look ? [] : [{ id: "", label: "Choose a look…" }]), ...(presets ?? []).map((p) => ({ id: p.id, label: p.title, title: p.description, artClass: `art-caption-${p.id}` }))]}
            onPreview={(id) => host.previewEffect(id ? { command: "captions.preset", args: { preset: id, track: track.id } } : null)}
            onChange={(id) => {
              if (id && id !== look) host.run("captions.preset", { preset: id, track: track.id }, "Caption Look");
              host.previewEffect(null);
            }}
            data-caption-preset
          />
        </Row>
        <div className="mb-3 text-label text-text-faint">{style.layout === "headline" ? "Every headline" : "Every caption"}</div>
        <FontRows font={style.font} weight={style.weight} fonts={fonts} set={set} preview={(fields) => host.previewEffect(fields === null ? null : { command: "captions.style", args: { style: fields, track: track.id } })} label="Caption Font" />
        <Slider unit="" label="Size" value={style.size} min={12} max={200} onChange={(v, key) => set({ size: Math.max(12, v) }, "Caption Size", key)} />
        <ColorRow label="Color" color={style.color} onChange={(color, key) => set({ color }, "Caption Color", key)} />
        <Slider unit="" label="Line Spacing" wrap title="Space added between lines, in pixels (below 0 closes them up)" value={style.lineSpacing} min={-100} max={200} onChange={(v, key) => set({ lineSpacing: Math.min(400, Math.max(-200, v)) }, "Caption Line Spacing", key)} />
        <Under className="mt-3">
          <Check label="All capitals" checked={style.uppercase} onChange={(uppercase) => set({ uppercase }, "Caption Capitals")} />
        </Under>
      </Section>
      <Fold id="caption-box" title="Box and Highlight" hint={[style.background[3] > 0 && "Box", style.highlight[3] > 0 && "Highlight"].filter(Boolean).join(", ")}>
          <ColorRow label="Highlight" color={style.highlight} onChange={(highlight, key) => set({ highlight }, "Caption Highlight", key)} />
          <Under className="mb-3 text-caption text-text-faint">The spoken word. Transparent for none</Under>
          <ColorRow label="Box" color={style.background} onChange={(background, key) => set({ background }, "Caption Box", key)} />
          <Slider unit="" label="Corners" value={style.cornerRadius} max={60} onChange={(v, key) => set({ cornerRadius: Math.max(0, v) }, "Caption Corners", key)} />
      </Fold>
      <Fold id="caption-outline" title="Outline" hint={style.outline[3] > 0 ? "On" : ""}>
          <ColorRow label="Outline" color={style.outline} onChange={(outline, key) => set({ outline }, "Caption Outline", key)} />
          {style.outline[3] > 0 && (
            <Slider unit="" label="Thickness" value={style.outlineWidth} max={30} onChange={(v, key) => set({ outlineWidth: Math.min(60, Math.max(0, v)) }, "Caption Outline", key)} />
          )}
      </Fold>
      <Fold id="caption-shadow" title="Shadow" hint={style.shadow[3] > 0 ? "On" : ""}>
          <ColorRow label="Shadow" color={style.shadow} onChange={(shadow, key) => set({ shadow }, "Caption Shadow", key)} />
          {style.shadow[3] > 0 && (
            <>
              <Slider unit="" label="Softness" value={style.shadowBlur} max={60} onChange={(v, key) => set({ shadowBlur: Math.max(0, v) }, "Caption Shadow", key)} />
              <Slider unit="" label="Distance" value={style.shadowDistance} max={100} onChange={(v, key) => set({ shadowDistance: Math.min(200, Math.max(0, v)) }, "Caption Shadow", key)} data-caption-shadow-distance />
              <Slider unit="°" label="Angle" value={Math.round((((style.shadowAngle * 180) / Math.PI) % 360) + 360) % 360} max={359} onChange={(v, key) => set({ shadowAngle: (v * Math.PI) / 180 }, "Caption Shadow", key)} data-caption-shadow-angle />
            </>
          )}
      </Fold>
      <Fold id="caption-words" title="Words" hint={style.reveal === "word" ? "Word by word" : "All at once"}>
        <Row label="Show">
          <Select data-caption-reveal value={style.reveal} onChange={(e) => set({ reveal: e.target.value as CaptionStyle["reveal"] }, "Caption Reveal")}>
            <option value="phrase">All at once</option>
            <option value="word">Word by word</option>
          </Select>
        </Row>
        <Row label="Coming in">
          <Select data-caption-enter value={style.enter} onChange={(e) => set({ enter: e.target.value as CaptionStyle["enter"] }, "Caption Entrance")}>
            <option value="none">Cut</option>
            <option value="pop">Pop</option>
            <option value="fade">Fade</option>
            <option value="rise">Rise</option>
          </Select>
        </Row>
        {style.reveal === "phrase" && <ColorRow label="Not yet said" color={style.upcoming} onChange={(upcoming, key) => set({ upcoming }, "Caption Upcoming", key)} />}
        {style.reveal === "phrase" && <Under className="mb-3 text-caption text-text-faint">Words not yet said. Transparent for the caption colour</Under>}
        <Row label="Layout">
          <Select data-caption-layout value={style.layout} onChange={(e) => set({ layout: e.target.value as CaptionStyle["layout"] }, "Caption Layout")}>
            <option value="line">Line</option>
            <option value="headline">Headline: keywords big on their own lines</option>
          </Select>
        </Row>
        <Row label="Going out">
          <Select data-caption-exit value={style.exit} onChange={(e) => set({ exit: e.target.value as CaptionStyle["exit"] }, "Caption Exit")}>
            <option value="none">Cut</option>
            <option value="fade">Fade</option>
            <option value="blur">Blur</option>
          </Select>
        </Row>
        <Row label="Per line">
          <Select data-caption-line-words value={style.lineWords} onChange={(e) => set({ lineWords: Number(e.target.value) }, "Words per Line")}>
            <option value={0}>As many as fit</option>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? "1 word" : `${n} words`}
              </option>
            ))}
          </Select>
        </Row>
        <Under className="mt-3 flex flex-col gap-2">
          <Check label="Stretch lines to fill the width" checked={style.stretch} onChange={(stretch) => set({ stretch }, "Stretch Caption Lines")} data-caption-stretch />
          <Check label="Count numbers up" checked={style.countUp} onChange={(countUp) => set({ countUp }, "Count Numbers Up")} data-caption-count />
          <Check label="Behind the speaker" title="First use takes about a minute per minute of video" checked={style.behind} onChange={(behind) => set({ behind }, "Captions Behind the Speaker")} data-caption-behind />
        </Under>
      </Fold>
      <Fold id="caption-keywords" title="Keywords">
        <ColorRow label="Color" color={em.color} onChange={(color, key) => setEm({ color }, "Keyword Color", key)} />
        <Slider unit="%" label="Size" value={Math.round(em.scale * 100)} min={50} max={400} onChange={(v, key) => setEm({ scale: Math.min(4, Math.max(0.5, v / 100)) }, "Keyword Size", key)} />
        <Row label="Font">
          <FontSelect
            data-caption-em-font
            value={em.font}
            none="The caption's"
            fonts={fonts}
            onChange={(font) => setEm({ font }, "Keyword Font")}
            onPreview={(font) => host.previewEffect(font === null ? null : { command: "captions.style", args: { style: { emphasis: { font } }, track: track.id } })}
          />
        </Row>
        <Row label="Weight">
          <WeightSelect
            data-caption-em-weight
            value={em.weight}
            font={em.font || style.font}
            onChange={(weight) => setEm({ weight }, "Keyword Weight")}
            onPreview={(weight) => host.previewEffect(weight === null ? null : { command: "captions.style", args: { style: { emphasis: { weight } }, track: track.id } })}
          />
        </Row>
        <ColorRow label="Glow" color={em.glow} onChange={(glow, key) => setEm({ glow }, "Keyword Glow", key)} />
        <Row label="Drawn on">
          <Select data-caption-decoration value={em.decoration} onChange={(e) => setEm({ decoration: e.target.value as CaptionStyle["emphasis"]["decoration"] }, "Keyword Decoration")}>
            <option value="none">Nothing</option>
            <option value="underline">Underline</option>
            <option value="ellipse">Circle</option>
            <option value="box">Box</option>
            <option value="highlighter">Highlighter</option>
          </Select>
        </Row>
        {em.decoration !== "none" && <ColorRow label="Its color" color={em.decorationColor} onChange={(decorationColor, key) => setEm({ decorationColor }, "Keyword Decoration", key)} />}
        <Under className="mt-3">
          <Check label="Italic" checked={em.italic} onChange={(italic) => setEm({ italic }, "Keyword Italic")} />
        </Under>
      </Fold>
      <Section>
        {own && (
          <div className="mb-3 flex items-center justify-between gap-2 rounded-md bg-groove px-3 py-2 text-label text-text" data-caption-own>
            This caption has its own position
            <Button look="quiet" onClick={() => host.run("caption.place", { clip: clip.id, clips: others, place: null }, "Use Shared Position")}>
              Use shared
            </Button>
          </div>
        )}
        <div className="mb-2 text-label text-text-faint">Align to page</div>
        <div className="mb-3 grid grid-cols-2 gap-1.5" data-caption-align>
          {ALIGN.map((a) => {
            const fields = a.fields(Math.round((80 * project.settings.height) / 1080));
            const on = Object.entries(fields).every(([k, v]) => place[k as keyof CaptionStyle] === v);
            return (
              <Button key={a.label} look={on ? "solid" : "quiet"} title={`Align ${a.label.toLowerCase()}`} onClick={() => align(fields)}>
                <span className="flex items-center gap-2">
                  <Icon name={a.icon} size={16} />
                  {a.label}
                </span>
              </Button>
            );
          })}
        </div>
        <div className="mb-3 text-caption text-text-faint">Drag moves all. ⌥ moves this one; ⌥⇧ this and later ones.</div>
        <Slider unit="%" label="Width" value={style.maxWidth * 100} min={20} max={100} onChange={(v, key) => set({ maxWidth: Math.min(1, Math.max(0.2, v / 100)) }, "Caption Width", key)} />
      </Section>
    </>
  );
}

/** Blur and Spotlight show only the intensity. */
function RegionProps({ clip, value, edit }: { clip: Clip; value: (g: string, f: string, d?: number) => number; edit: Edit }) {
  const kind = (clip.props.region as { kind?: string } | undefined)?.kind;
  // Spotlight darkens 0-100%; blur is a radius, shown as 0-100; a highlight's is its opacity.
  const scale = kind === "blur" ? 10 : 100;
  const region = clip.props.region as { invert?: boolean; color?: RGBA } | undefined;
  return (
    <Section>
      {kind === "highlight" && <ColorRow label="Color" color={region?.color} opacity={false} onChange={(c, key) => edit("region", { color: c }, "Highlight Color", key)} />}
      {kind === "highlight" ? (
        <Slider unit="%" label="Opacity" value={value("region", "intensity") * 100} max={100} onChange={(v, key) => edit("region", { intensity: Math.max(0, v) / 100 }, "Highlight Opacity", key)} />
      ) : (
        <Slider unit="" label="Intensity" value={value("region", "intensity") * scale} max={100} onChange={(v, key) => edit("region", { intensity: Math.max(0, v) / scale }, "Intensity", key)} />
      )}
      <Slider unit="" label="Corners" value={value("region", "cornerRadius")} max={200} onChange={(v, key) => edit("region", { cornerRadius: Math.max(0, v) }, "Corner Radius", key)} />
      {kind !== "spotlight" && (
        <Under>
          <Check label="Invert" title={kind === "highlight" ? "Colour everything outside the box instead" : "Work on everything outside the box instead"} checked={!!region?.invert} onChange={(on) => edit("region", { invert: on }, on ? "Invert" : "Don't Invert")} data-region-invert />
        </Under>
      )}
    </Section>
  );
}

function Cursor({ value, clip, edit }: { value: (g: string, f: string, d?: number) => number; clip: Clip; edit: Edit }) {
  const smooth = propsOf<{ smoothAcrossEdits: number }>(clip, "cursor").smoothAcrossEdits;
  return (
    <Section>
      <Slider label="Scale" value={value("cursor", "scale", 1) * 100} max={1000} unit="%" onChange={(v, key) => edit("cursor", { scale: Math.max(1, v) / 100 }, "Cursor Scale", key)} />
      <Slider label="Opacity" value={value("cursor", "opacity", 1) * 100} max={100} unit="%" onChange={(v, key) => edit("cursor", { opacity: v / 100 }, "Cursor Opacity", key)} />
      <div className="mt-3">
        <Check label="Smooth cursor across edits" checked={smooth > 0} onChange={(on) => edit("cursor", { smoothAcrossEdits: on ? 1 : 0 }, "Smooth Cursor Across Edits")} />
      </div>
    </Section>
  );
}

/** Every hue at full saturation, 0° to 360°, as a hue parameter's slider groove. */
const HUES = "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)";

type JsonSchema = {
  type?: string | string[];
  /** A medium of the project of this kind (an image), by asset id; null for none. */
  asset?: string;
  /** For a file asset: the extensions it takes, and a Choose… button that imports one. */
  extensions?: string[];
  /** Shown only while the other params named have these values, or one of a list (Remove Background's blur with background "blur"). */
  when?: Record<string, unknown>;
  slider?: { min?: number; max: number }; percent?: boolean; degrees?: boolean; hue?: boolean; color?: boolean; minimum?: number; maximum?: number; exclusiveMinimum?: number; enum?: unknown[]; properties?: Record<string, JsonSchema>; pattern?: string };

/** The effect of `fx`'s type on each selected clip that has one, the shown clip's first: what a change in its section applies to. */
function effectTargets(selected: Clip[], fx: EffectInstance, tracks: Track[]): { clip: string; effect: string }[] {
  const out = new Map<string, { clip: string; effect: string }>();
  for (const c of selected) {
    const own = c.effects.find((e) => e.type === fx.type);
    if (!own) continue;
    out.set(own.id, { clip: c.id, effect: own.id });
    // A transition across a cut is two halves, set together.
    const partner = transitionPartner(tracks, c, own);
    if (partner) out.set(partner.fx.id, { clip: partner.clip.id, effect: partner.fx.id });
  }
  return [...out.values()];
}

/** An effect's params as controls generated from its schema (PLAN §2.6), with on/off and remove; params change on every clip in `targets`. */
function Effect({ clip, effect, targets, partner, host, def, selected }: { clip: Clip; effect: EffectInstance; targets: { clip: string; effect: string }[]; partner?: { clip: Clip; fx: EffectInstance }; host: Host; def?: Init["effects"][number]; selected: boolean }) {
  const fields = (def?.schema as JsonSchema | undefined)?.properties ?? {};
  const yours = useYours();
  const name = def?.title ?? effect.type;
  const setOn = (params: Record<string, unknown>, label: string, key?: string) => host.run("effect.set", { effects: targets, params }, label, key);
  const set = (params: Record<string, unknown>, key?: string) => setOn(params, name, key);
  /** Why the look file last chosen couldn't be read. */
  const [importError, setImportError] = useState<string>();
  /** Why the file last chosen for a file param (a LUT) couldn't be imported. */
  const [chooseError, setChooseError] = useState<string>();
  // Files imported before (`importFile.keep`), in every project, after the built-ins.
  const keep = def?.importFile?.keep;
  const keptText = useView((s) => (keep ? s.preferences.find((p) => p.id === keep)?.value : undefined));
  const kept = useMemo(() => {
    const parsed = KeptLooksSchema.safeParse((() => { try { return JSON.parse(keptText || "[]"); } catch { return []; } })());
    return parsed.success ? parsed.data : [];
  }, [keptText]);
  const looks = [...(def?.presets ?? []).map((p) => ({ ...p, group: undefined as string | undefined })), ...kept.map((l) => ({ id: l.id, title: l.name, params: l.params, description: undefined as string | undefined, group: "Your looks" }))];
  const preset = looks.find((p) => Object.entries(p.params).every(([k, v]) => effect.params[k] === v));
  const assets = useView((s) => s.project?.assets);
  // What the effect needs of the clip's media (a matte) while it is made, or why it couldn't be.
  const making = useView((s) => (clip.assetId ? def?.needs?.map((n) => s.analyzing[`${n}:${clip.assetId}`]).find((p) => p !== undefined) : undefined));
  const failed = useView((s) => (clip.assetId ? def?.needs?.map((n) => s.analysisFailed[`${n}:${clip.assetId}`]).find(Boolean) : undefined));
  // The sliders as they are, kept as a look of the user's own under the name given in its dialog.
  const [naming, setNaming] = useState<string>();
  const nextName = () => {
    const taken = new Set(kept.map((l) => l.name));
    let n = 1;
    while (taken.has(`My Look ${n}`)) n++;
    return `My Look ${n}`;
  };
  const saveLook = (name: string) => {
    setNaming(undefined);
    if (!name) return;
    // One of the same name gives way, as an import does.
    const look = { id: `look-${Date.now().toString(36)}`, name, params: { ...effect.params } };
    void host.setPreference(keep!, JSON.stringify([...kept.filter((l) => l.name !== name), look])).then((r) => replica.status(r.ok ? `Saved "${name}" to Your looks` : `Couldn't save "${name}": ${r.error}`));
  };
  const importLook = async () => {
    const path = await host.chooseFile(def!.importFile!.extensions);
    if (!path) return;
    try {
      const look = (await host.query(def!.importFile!.query, { path })) as { name: string; params: Record<string, unknown>; notReproduced?: string[] };
      setOn(look.params, `Import ${look.name}`);
      setImportError(undefined);
      if (keep) {
        // Kept for every project; one of the same name gives way.
        const entry = { id: `look-${Date.now().toString(36)}`, name: look.name, params: look.params, ...(look.notReproduced?.length ? { notes: look.notReproduced } : {}) };
        void host.setPreference(keep, JSON.stringify([...kept.filter((l) => l.name !== look.name), entry]));
      }
    } catch (e) {
      setImportError(`${path.split("/").pop()}: ${(e as Error).message}`);
    }
  };
  return (
    <div data-effect={effect.id}>
    {naming !== undefined && <SaveLookDialog name={naming} taken={kept.map((l) => l.name)} onDone={saveLook} />}
    <FoldSection
      title={name}
      foldKey={`${clip.id}/${effect.id}`}
      selected={selected}
      selectHint="Select to copy (⌘C) or delete"
      onSelect={(e) => host.run("effect.select", { effects: [{ clip: clip.id, id: effect.id }], add: e.shiftKey || e.metaKey })}
      action={keep ? { icon: "floppy-disk", label: "Save as a look", run: () => setNaming(nextName()), disabled: preset ? `Already ${preset.title}` : undefined } : undefined}
      remove={{
        label: "Remove Effect",
        run: () => {
          host.run("effect.remove", { clip: clip.id, effect: effect.id }, `Remove ${name}`, `remove-${effect.id}`);
          if (partner) host.run("effect.remove", { clip: partner.clip.id, effect: partner.fx.id }, `Remove ${name}`, `remove-${effect.id}`);
        },
      }}
      enabled={effect.enabled}
      onEnable={(on) => host.run("effect.set", { clip: clip.id, effect: effect.id, enabled: on }, on ? `Enable ${name}` : `Disable ${name}`)}
    >
          {(def?.presets || def?.importFile) && (
            <Row label="Look">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {looks.length > 0 && (
                  <ListSelect
                    value={preset?.id ?? ""}
                    title={preset?.description}
                    options={[{ id: "", label: "Custom" }, ...looks.map((p) => ({ id: p.id, label: p.title, title: p.description, group: p.group }))]}
                    onPreview={(id) => {
                      const p = looks.find((x) => x.id === id);
                      host.previewEffect(p ? { clip: clip.id, effect: effect.id, params: p.params } : null);
                    }}
                    onChange={(id) => {
                      const p = looks.find((x) => x.id === id);
                      if (p) {
                        setOn(p.params, p.title);
                        setImportError(undefined);
                      }
                      host.previewEffect(null);
                    }}
                    data-effect-preset
                  />
                )}
                {def.importFile && (
                  <Button look="quiet" title={`Import a .${def.importFile.extensions[0]} look`} onClick={() => void importLook()} data-effect-import>
                    {def.importFile.label}
                  </Button>
                )}
              </div>
            </Row>
          )}
          {importError && (
            <Under className="mb-2 text-label text-danger" data-effect-import-error>
              {importError}
            </Under>
          )}
          {def?.tune && (
            <Row label="">
              <div className="flex min-w-0 flex-1 items-center" data-effect-tune>
                <Button title={def.tune.title} onClick={() => host.run(def.tune!.action, { clip: clip.id, effect: effect.id })} data-effect-tune-run>
                  {def.tune.label}
                </Button>
              </div>
            </Row>
          )}
          {chooseError && (
            <Under className="mb-2 text-label text-danger" data-effect-choose-error>
              {chooseError}
            </Under>
          )}
          {making !== undefined && (
            <Under className="mb-2 text-label text-text-faint" data-effect-preparing>
              {def?.preparing ?? "Preparing"}… {Math.round(making * 100)}%
            </Under>
          )}
          {failed && making === undefined && (
            <Under className="mb-2 text-label text-danger" data-effect-failed>
              {def?.preparing ?? "Preparing"} failed: {failed}
            </Under>
          )}
          {transitionEdge(effect.type) && (
            <div className="mb-2 flex flex-col gap-3" data-effect-transition-style>
              <StyleControls value={effect.params as Parameters<typeof StyleControls>[0]["value"]} set={(f, label, key) => setOn(f, label, key)} />
            </div>
          )}
          {[...Object.keys(fields).filter((k) => k in effect.params), ...Object.keys(effect.params).filter((k) => !(k in fields))].filter((k) => !(transitionEdge(effect.type) && (k === "style" || k === "knobs" || k === "recipe"))).map((k) => {
            const v = effect.params[k];
            const f = fields[k] ?? {};
            // A saved transition carries its recipe: its own controls say which of these it answers to.
            const own = transitionEdge(effect.type) && isYours(String(effect.params.kind)) ? (effect.params.recipe as Recipe | undefined) : undefined;
            if (own && (k === "strength" || k === "direction" || k === "color")) {
              if (!styled(own, effect.params.style as string | undefined).controls.includes(k)) return null;
            } else if (f.when && Object.entries(f.when).some(([o, want]) => (Array.isArray(want) ? !want.includes(effect.params[o]) : effect.params[o] !== want))) return null;
            const label = k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
            if (typeof v === "boolean") return <Under key={k} className="mb-2"><Check label={label} checked={v} onChange={(on) => set({ [k]: on })} /></Under>;
            if (typeof v === "number") {
              const min = f.slider?.min ?? f.minimum ?? f.exclusiveMinimum ?? 0;
              const max = f.slider?.max ?? f.maximum;
              if (f.degrees) {
                const deg = (((v * 180) / Math.PI) % 360 + 360) % 360;
                return <Slider key={k} label={label} value={Math.round(deg)} max={360} unit="°" onChange={(x, key) => set({ [k]: (x * Math.PI) / 180 }, key)} />;
              }
              if (f.hue) return <Slider key={k} label={label} value={Math.round(v)} max={360} unit="°" digits={0} groove={HUES} onChange={(x, key) => set({ [k]: x }, key)} />;
              if (max !== undefined && f.percent) return <Slider key={k} label={label} value={v * 100} min={min * 100} max={max * 100} unit="%" onChange={(x, key) => set({ [k]: x / 100 }, key)} />;
              if (max !== undefined) {
                const whole = f.type === "integer";
                return <Slider key={k} label={label} value={v} min={min} max={max} unit="" step={whole ? 1 : (max - min) / 200} digits={whole ? 0 : 2} onChange={(x, key) => set({ [k]: x }, key)} />;
              }
              return (
                <Row key={k} label={label}>
                  <div className="flex-1" />
                  <NumberBox value={v} onCommit={(x) => set({ [k]: Math.max(min, x) })} />
                </Row>
              );
            }
            if (f.enum) {
              const names = def?.choices?.[k];
              // Overlays play over the whole picture, not on a clip's edge.
              const edgeKind = transitionEdge(effect.type) && k === "kind";
              const options = f.enum
                .filter((o) => !edgeKind || !(TRANSITION_RECIPES as Record<string, { overlay?: unknown }>)[String(o)]?.overlay)
                .map((o) => ({ id: String(o), label: names?.[String(o)]?.label ?? String(o).replace(/^./, (c) => c.toUpperCase()), art: names?.[String(o)]?.art }));
              if (edgeKind) {
                options.push(...yours.filter((y) => !y.recipe.overlay).map((y) => ({ id: y.kind, label: y.recipe.name, art: undefined })));
                if (own && !options.some((o) => o.id === v)) options.push({ id: String(v), label: own.name, art: undefined });
              }
              // A saved transition's recipe comes with it, copied into the project.
              const choose = (id: string) => {
                const saved = transitionEdge(effect.type) && k === "kind" ? yours.find((y) => y.kind === id) : undefined;
                if (id !== String(v)) set({ [k]: id, ...(saved ? { recipe: saved.recipe } : {}) });
              };
              if (options.some((o) => o.art))
                return (
                  <Row key={k} label={label}>
                    <ListSelect
                      value={String(v)}
                      options={options}
                      onPreview={(id) => host.previewEffect(id === null ? null : { clip: clip.id, effect: effect.id, params: { ...effect.params, [k]: id } })}
                      onChange={(id) => {
                        choose(id);
                        host.previewEffect(null);
                      }}
                      data-effect-param={k}
                    />
                  </Row>
                );
              if (options.length === 2)
                return (
                  <Row key={k} label={label}>
                    <Toggle value={String(v)} options={options.map((o) => ({ value: o.id, label: o.label }))} onChange={choose} data-effect-param={k} />
                  </Row>
                );
              return (
                <Row key={k} label={label}>
                  <Select value={String(v)} onChange={(e) => choose(e.target.value)} data-effect-param={k}>
                    {options.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </Row>
              );
            }
            if (f.asset) {
              const exts = f.extensions;
              const choices = Object.values(assets ?? {}).filter((a) => a.kind === f.asset && (!exts || exts.some((x) => a.path.toLowerCase().endsWith(`.${x}`))));
              const choose = async () => {
                const path = await host.chooseFile(exts!);
                if (!path) return;
                const r = await host.importFile(path);
                if (r.ok && r.result) set({ [k]: r.result });
                setChooseError(r.ok ? undefined : (r.error ?? `${path.split("/").pop()} couldn't be read`));
              };
              return (
                <Row key={k} label={label}>
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Select value={typeof v === "string" ? v : ""} onChange={(e) => set({ [k]: e.target.value || null })} data-effect-param={k}>
                      <option value="">{choices.length ? "None" : exts ? "None chosen" : `No ${f.asset}s in the Media Bin`}</option>
                      {choices.map((a) => (
                        <option key={a.id} value={a.id}>
                          {assetName(a)}
                        </option>
                      ))}
                    </Select>
                    {exts && (
                      <Button look="quiet" title={`Choose a .${exts[0]} file`} onClick={() => void choose()} data-effect-choose={k}>
                        Choose…
                      </Button>
                    )}
                  </div>
                </Row>
              );
            }
            if (typeof v === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v)) {
              return (
                <Row key={k} label={label}>
                  <ColorSwatch color={fromHex(v)!} title={label} onChange={(c, key) => set({ [k]: formatColor(c) }, key)} />
                </Row>
              );
            }
            if (f.color && Array.isArray(v)) {
              return (
                <Row key={k} label={label}>
                  <ColorSwatch color={v as RGBA} title={label} onChange={(c, key) => set({ [k]: c }, key)} />
                </Row>
              );
            }
            return <Row key={k} label={label}><span className="truncate text-text-muted">{JSON.stringify(v)}</span></Row>;
          })}
    </FoldSection>
    </div>
  );
}

/** The selected animation arrow: its easing and length, and removing it. */
function AnimationSection({ clip, id, host }: { clip: Clip; id: string; host: Host }) {
  const anim = clip.animations.find((a) => a.id === id);
  if (!anim) return null;
  const speed = clip.speed ? clip.speed.num / clip.speed.den : 1;
  const seconds = anim.duration / 705_600_000 / speed;
  return (
    <Section>
      <div className="mb-3 flex items-center">
        <span className="flex-1 font-semibold text-text-strong">Animation</span>
        <TrashButton label="Delete the animation (⌫)" onClick={() => host.run("animation.remove", { clip: clip.id, animation: id }, "Delete Animation")} />
      </div>
      <Row label="Easing">
        <Select
          value={anim.easing}
          data-animation-easing
          onChange={(e) => {
            host.run("animation.set", { clip: clip.id, animation: id, easing: e.target.value }, "Animation Easing");
            // New animations take the easing last picked, until another is.
            void host.setPreference("animationEasing", e.target.value);
          }}
        >
          {EASINGS.map((e) => (
            <option key={e.id} value={e.id}>
              {e.title}
            </option>
          ))}
        </Select>
      </Row>
      <Row label="Duration">
        <div className="flex-1" />
        <NumberBox value={seconds} unit=" s" onCommit={(v) => v > 0 && host.run("animation.set", { clip: clip.id, animation: id, duration: v }, "Animation Duration")} />
      </Row>
    </Section>
  );
}

/** As `KeptLookSchema` allows: a longer name would be refused when kept. */
const LOOK_NAME_MAX = 120;

/** Names a look about to be kept: the suggested name selected to type over; Return saves, Esc cancels. */
function SaveLookDialog({ name: suggested, taken, onDone }: { name: string; taken: string[]; onDone: (name: string) => void }) {
  const [name, setName] = useState(suggested);
  const trimmed = name.trim();
  return (
    <Modal title="Save Look" width={380} onClose={() => onDone("")} onEnter={() => trimmed && onDone(trimmed)}>
      <div className="flex flex-col gap-3" data-save-look>
        <TextInput autoFocus maxLength={LOOK_NAME_MAX} value={name} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setName(e.target.value)} data-save-look-name />
        <span className="text-caption text-text-faint">
          {taken.includes(trimmed) ? `Replaces your look "${trimmed}".` : "Shows under Your looks in every project."}
        </span>
        <div className="flex justify-end gap-2">
          <Button look="quiet" onClick={() => onDone("")}>
            Cancel
          </Button>
          <Button look="primary" disabled={!trimmed} onClick={() => onDone(trimmed)} data-save-look-save>
            Save
          </Button>
        </div>
      </div>
    </Modal>
  );
}
