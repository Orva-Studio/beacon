import { ticksToSeconds, type Clip } from "@beacon/model";
import type { TransitionProps } from "@beacon/features";
import type { Host } from "./app";
import { Button, ColorRow, Section, Select, Slider } from "./controls";

const KIND_NAMES: Record<TransitionProps["kind"], string> = {
  zoom: "Zoom",
  whip: "Whip",
  flash: "Flash",
  shake: "Shake",
  glitch: "Glitch",
  blur: "Blur",
  dip: "Dip",
  crossfade: "Crossfade",
  slide: "Slide",
  push: "Push",
  wipe: "Wipe",
};
const DIRECTED = new Set<TransitionProps["kind"]>(["whip", "slide", "push", "wipe"]);
const TWO_SIDED = new Set<TransitionProps["kind"]>(["crossfade", "slide", "push", "wipe"]);
const DIRECTIONS: { value: TransitionProps["direction"]; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "up", label: "Up" },
  { value: "down", label: "Down" },
];

/** A Transitions panel tile's picture: two shots, the transition played between them while the pointer is on it. */
export function TransitionPreview({ kind }: { kind: string }) {
  return (
    <span className={`tp tp-${kind} relative block aspect-[3/2] w-full overflow-hidden rounded-md bg-black`} data-transition-preview={kind}>
      <span className="tp-frame absolute inset-0">
        <span className="tp-shot tp-a" />
        <span className="tp-shot tp-b" />
      </span>
      <span className="tp-veil" />
    </span>
  );
}

/**
 * A transition's tab: which one, how long (centred on its cut), how strong, a whip's direction, a flash's or dip's
 * colour, and Apply to All (every cut where all tracks cut together).
 */
export function TransitionTab({ clip, host }: { clip: Clip; host: Host }) {
  const t = clip.props.transition as TransitionProps;
  const set = (fields: Partial<TransitionProps>, label: string, key?: string) => host.run("clip.set", { clip: clip.id, props: { transition: fields } }, label, key);
  const seconds = ticksToSeconds(clip.duration);
  const mid = ticksToSeconds(clip.start + clip.duration / 2);
  return (
    <Section>
      <div className="flex flex-col gap-3 py-1" data-transition-tab>
        <label className="flex flex-col gap-1">
          <span className="text-label font-medium text-text-muted">Transition</span>
          <Select value={t.kind} onChange={(e) => host.run("edit.addTransition", { kind: e.target.value, time: mid, duration: seconds })} data-transition-kind>
            {Object.entries(KIND_NAMES).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </label>
        <Slider
          label="Duration"
          unit="s"
          value={Math.round(seconds * 100) / 100}
          min={0.1}
          max={2}
          step={0.05}
          digits={2}
          onChange={(v, key) => v > 0 && host.run("clip.trim", { clip: clip.id, start: Math.max(0, mid - v / 2), end: mid + v / 2 }, "Transition Duration", key)}
        />
        {!TWO_SIDED.has(t.kind) && <Slider label="Strength" unit="%" value={Math.round(t.strength * 100)} max={100} onChange={(v, key) => set({ strength: Math.max(0, Math.min(100, v)) / 100 }, "Transition Strength", key)} />}
        {DIRECTED.has(t.kind) && (
          <label className="flex flex-col gap-1">
            <span className="text-label font-medium text-text-muted">Direction</span>
            <Select value={t.direction} onChange={(e) => set({ direction: e.target.value as TransitionProps["direction"] }, "Transition Direction")} data-transition-direction>
              {DIRECTIONS.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </Select>
          </label>
        )}
        {(t.kind === "flash" || t.kind === "dip") && <ColorRow label="Color" color={t.color} opacity={false} onChange={(c, key) => set({ color: c }, "Transition Color", key)} />}
        <Button title="Put this transition on every cut where all tracks cut together" onClick={() => host.run("edit.transitionToAll", { clip: clip.id })} data-transition-all>
          Apply to All
        </Button>
        <span className="text-caption text-text-faint">Apply to All puts it on every cut where all tracks cut together. Drag its edges on the timeline to change its length.</span>
      </div>
    </Section>
  );
}
