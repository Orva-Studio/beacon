import { useMemo } from "react";
import { ticksToSeconds, type Clip } from "@beacon/model";
import type { Recipe, TransitionProps } from "@beacon/features";
import { TRANSITION_RECIPES, knobValue, styled, YOURS_PREF, yoursOf, type YoursEntry } from "@beacon/features/ui";
import { useView } from "./store";
import type { Host } from "./app";
import { Button, ColorRow, ListSelect, Section, Select, Slider, Heading } from "./controls";

/** A kind's recipe: a built-in's, else the saved one the transition carries. */
const recipe = (kind: TransitionProps["kind"], own?: Recipe): Recipe => (TRANSITION_RECIPES as Record<string, Recipe>)[kind] ?? own ?? TRANSITION_RECIPES.crossfade;
const DIRECTIONS: { value: TransitionProps["direction"]; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "up", label: "Up" },
  { value: "down", label: "Down" },
];

/** A transition's (and style's) preview strip class, as scripts/transition-previews.ts names them: the first style is the kind's own. */
export const previewClass = (kind: string, style?: string) => {
  const first = Object.keys(((TRANSITION_RECIPES as Record<string, Recipe>)[kind])?.styles ?? {})[0];
  return `tr-sprite tr-${kind}${style && style !== first ? `--${style}` : ""}`;
};

/** A Transitions panel tile's picture: Beacon's own render of it between two shots, played while the pointer is on it. */
export function TransitionPreview({ kind }: { kind: string }) {
  return <span className={`${previewClass(kind)} relative block aspect-[3/2] w-full overflow-hidden rounded-md bg-black`} data-transition-preview={kind} />;
}

/** The user's saved transitions (Yours), as the preference has them. */
export const useYours = (): YoursEntry[] => {
  const text = useView((v) => v.preferences.find((p) => p.id === YOURS_PREF)?.value);
  return useMemo(() => yoursOf(text), [text]);
};

type Styled = Pick<TransitionProps, "kind" | "style" | "knobs" | "recipe">;

/**
 * A transition's style and its kind's own sliders, for a transition at a cut and one on a clip's edge alike. A new
 * style starts from its own settings (and its colour, if it has one).
 */
export function StyleControls({ value, set }: { value: Styled; set: (fields: Partial<TransitionProps>, label: string, key?: string) => void }) {
  const r = recipe(value.kind, value.recipe);
  const styles = Object.entries(r.styles ?? {});
  return (
    <>
      {styles.length > 0 && (
        <div className="flex flex-col gap-1">
          <Heading>Style</Heading>
          <ListSelect
            value={value.style ?? styles[0]![0]}
            options={styles.map(([id, st]) => ({ id, label: st.name, ...(st.title ? { title: st.title } : {}), artClass: previewClass(value.kind, id) }))}
            onChange={(id) => {
              if (id === (value.style ?? styles[0]![0])) return;
              const color = r.styles![id]!.color ?? r.color;
              set({ style: id, knobs: {}, ...(color ? { color: [...color] as TransitionProps["color"] } : {}) }, "Transition Style");
            }}
            data-transition-style
          />
        </div>
      )}
      {(r.knobs ?? [])
        .filter((k) => !k.primitive || recipeHas(r, value.style, k.primitive))
        .map((k) => {
          const v = knobValue(r, k, value.style, value.knobs);
          const put = (x: number, key?: string) => set({ knobs: { ...value.knobs, [k.id]: x } }, `Transition ${k.label}`, key);
          const { [k.id]: _, ...rest } = value.knobs ?? {};
          const reset = value.knobs?.[k.id] === undefined ? undefined : () => set({ knobs: rest }, `Reset Transition ${k.label}`);
          return (
            <div key={k.id} className="contents" data-transition-knob={k.id}>
              {k.percent ? (
                <Slider label={k.label} unit="%" value={Math.round(v * 100)} min={Math.round(k.min * 100)} max={Math.round(k.max * 100)} onChange={(x, key) => put(x / 100, key)} reset={reset} />
              ) : (
                <Slider label={k.label} unit="" value={Math.round(v * 1000) / 1000} min={k.min} max={k.max} step={(k.max - k.min) / 100} digits={k.max - k.min >= 10 ? 0 : 2} onChange={(x, key) => put(x, key)} reset={reset} />
              )}
            </div>
          );
        })}
    </>
  );
}

/** A control for a primitive the style doesn't run would do nothing: Ink's Drips have no blob to wobble. */
const recipeHas = (r: Recipe, style: string | undefined, primitive: string) => (style && r.styles?.[style]?.passes ? r.styles[style]!.passes! : r.passes).some((p) => p.primitive === primitive);

/**
 * A transition's tab: which one, how long (centred on its cut), how strong, a whip's direction, a flash's or dip's
 * colour, and Apply to All (every cut where all tracks cut together).
 */
export function TransitionTab({ clip, host }: { clip: Clip; host: Host }) {
  const t = clip.props.transition as TransitionProps;
  const set = (fields: Partial<TransitionProps>, label: string, key?: string) => host.run("clip.set", { clip: clip.id, props: { transition: fields } }, label, key);
  const seconds = ticksToSeconds(clip.duration);
  const mid = ticksToSeconds(clip.start + clip.duration / 2);
  const { controls } = styled(recipe(t.kind, t.recipe), t.style);
  const yours = useYours();
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const builtIn = Object.entries(TRANSITION_RECIPES)
    .map(([id, { name }]) => ({ id, name }))
    .sort(byName);
  const saved = [
    ...yours.map((y) => ({ id: y.kind, name: y.recipe.name })),
    // One whose saved recipe was deleted since still draws from its copy.
    ...(t.recipe && !yours.some((y) => y.kind === t.kind) ? [{ id: t.kind, name: t.recipe.name }] : []),
  ].sort(byName);
  const option = ({ id, name }: { id: string; name: string }) => (
    <option key={id} value={id}>
      {name}
    </option>
  );
  return (
    <Section>
      <div className="flex flex-col gap-3 py-1" data-transition-tab>
        <label className="flex flex-col gap-1">
          <Heading>Transition</Heading>
          <Select value={t.kind} onChange={(e) => host.run("edit.addTransition", { kind: e.target.value, time: mid })} data-transition-kind>
            {builtIn.map(option)}
            {saved.length > 0 && <optgroup label="Yours">{saved.map(option)}</optgroup>}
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
        <StyleControls value={t} set={set} />
        {controls.includes("strength") && <Slider label="Strength" unit="%" value={Math.round(t.strength * 100)} max={100} onChange={(v, key) => set({ strength: Math.max(0, Math.min(100, v)) / 100 }, "Transition Strength", key)} />}
        {controls.includes("direction") && (
          <label className="flex flex-col gap-1">
            <Heading>Direction</Heading>
            <Select value={t.direction} onChange={(e) => set({ direction: e.target.value as TransitionProps["direction"] }, "Transition Direction")} data-transition-direction>
              {DIRECTIONS.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </Select>
          </label>
        )}
        {controls.includes("color") && <ColorRow label="Color" color={t.color} opacity={false} onChange={(c, key) => set({ color: c }, "Transition Color", key)} />}
        <Button title="Put this transition on every cut where all tracks cut together" onClick={() => host.run("edit.transitionToAll", { clip: clip.id })} data-transition-all>
          Apply to All
        </Button>
        <span className="text-caption text-text-faint">Apply to All puts it on every cut where all tracks cut together. Drag its edges on the timeline to change its length.</span>
      </div>
    </Section>
  );
}
