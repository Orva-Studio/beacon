import { z } from "zod";
import {
  clipEnd,
  defineAction,
  defineQuery,
  defineFeature,
  eachRawClip,
  IDENTITY,
  parseColor,
  RgbaSchema,
  secondsToTicks,
  timelineTimeAt,
  TICKS_PER_SECOND,
  ticksToSeconds,
  type ActionContext,
  type ActionPlan,
  type ActionStep,
  type Affine,
  type BackdropLayer,
  type Clip,
  type ClipEval,
  type EvalContext,
  type Layer,
  type PassUse,
  type Project,
  type RGBA,
  type Track,
  type VisualLayer,
} from "@beacon/model";
import { mediaInfo, sourceOf, streamOf } from "../media";
import { cuts, nearestCut, sharedCuts } from "./cuts";
import { PACK, PACK_MEDIA, PACK_RESOURCES, packResource } from "./pack";
import { across, CLIP_TRANSITIONS, transitionEdge, transitionPartner } from "./label";
import { BUILTIN, isYours, OVERLAYS_PREF, overlaysOf, OverlaysSchema, PRIMITIVE_INFO, PRIMITIVES, ramped, RecipeSchema, recipePasses, SHADER_INFO, SHADERS, shaderPass, styled, YOURS_PREF, yoursOf, YoursSchema, type BuiltinKind, type Combine, type Overlay, type PassInput, type Recipe } from "./recipe";
import glWgsl from "./gl.wgsl" with { type: "text" };
import wgsl from "./transitions.wgsl" with { type: "text" };

export { cuts, nearestCut, sharedCuts, CLIP_TRANSITIONS };
export { packResource, type PackOverlay } from "./pack";
export * from "./recipe";

export const TRANSITION_KINDS = Object.keys(BUILTIN) as [BuiltinKind, ...BuiltinKind[]];
/** A built-in kind, or a saved recipe's (`yours-…`), whose recipe the transition carries. */
export type TransitionKind = string;
const isBuiltin = (kind: string): kind is BuiltinKind => Object.hasOwn(BUILTIN, kind);

/** A kind's recipe: the built-in's, else the copy the transition carries; a crossfade when it has neither. */
const recipeOf = (kind: TransitionKind, own?: Recipe): Recipe => (isBuiltin(kind) ? BUILTIN[kind] : (own ?? BUILTIN.crossfade));
/** A transition's recipe as its style, with its own controls' settings. */
export const recipeFor = (p: { kind: TransitionKind; style?: string; knobs?: Record<string, number>; recipe?: Recipe }): Recipe => styled(recipeOf(p.kind, p.recipe), p.style, p.knobs);
/** Its name and the length it starts with. */
const infoOf = (kind: TransitionKind, own?: Recipe) => recipeOf(kind, own);
const describeKind = (k: TransitionKind) => {
  const r = recipeOf(k);
  const styles = r.styles ? `; styles: ${Object.keys(r.styles).join(", ")}` : "";
  const knobs = r.knobs ? `; knobs: ${r.knobs.map((x) => `${x.id} ${x.min}–${x.max}`).join(", ")}` : "";
  return `${k} (${r.title.toLowerCase()}${styles}${knobs})`;
};
const twoSided = (r: Recipe) => r.combine !== "cut" || !!r.time;
/** The kinds where `test` holds for the kind or one of its styles. */
const kindsWhere = (test: (r: Recipe) => boolean): string[] => TRANSITION_KINDS.filter((k) => [undefined, ...Object.keys(recipeOf(k).styles ?? {})].some((st) => test(styled(recipeOf(k), st))));

/**
 * The kinds drawn as layers of their own rather than passes over what is there: both sides of the cut at once, or a
 * side on its own clock (a speed ramp).
 */
export const TWO_SIDED: readonly TransitionKind[] = kindsWhere((r) => r.combine !== "cut" || !!r.time);
/** The kinds with a direction: where a whip throws the picture, or where a slide, push or wipe moves. */
export const DIRECTED: readonly TransitionKind[] = kindsWhere((r) => r.controls.includes("direction"));
/** The kinds with a colour (a flash's, a dip's, the paper's, the screen switched off). */
export const COLORED: readonly TransitionKind[] = kindsWhere((r) => r.controls.includes("color"));
/** The kinds with a strength (how far, how hard, how bright). */
export const STRENGTHENED: readonly TransitionKind[] = kindsWhere((r) => r.controls.includes("strength"));

/** The panel's tiles: name, tooltip, and the length it starts with (short-form ones short, Dip slower). */
export const TRANSITION_INFO = Object.fromEntries(TRANSITION_KINDS.map((k) => [k, { name: BUILTIN[k].name, title: BUILTIN[k].title, seconds: BUILTIN[k].seconds }])) as Record<
  BuiltinKind,
  { name: string; title: string; seconds: number }
>;

const DIRECTIONS = { left: [1, 0], right: [-1, 0], up: [0, 1], down: [0, -1] } as const;
/** Where a slide, push or wipe moves on the canvas (y down). */
const MOVES = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] } as const;

const WHITE: RGBA = [1, 1, 1, 1];

/**
 * A built-in kind, or a saved recipe's with the recipe beside it. Its JSON Schema lists the built-ins, for the menus;
 * a saved one is checked where it is used (`recipeOf`).
 */
const KindSchema = z.string().regex(/^[a-z][a-z0-9-]*$/).meta({ enum: [...TRANSITION_KINDS] });

const transitionSchema = z.strictObject({
  kind: KindSchema,
  /** 0–1: how far it zooms, how hard it shakes, how bright the flash. */
  strength: z.number().min(0).max(1),
  /** Where a whip throws the picture, or where a slide, push or wipe moves. */
  direction: z.enum(["left", "right", "up", "down"]),
  /** A flash's or a dip's colour. */
  color: RgbaSchema,
  /** Which of its kind's styles (none: the first). */
  style: z.string().max(40).optional(),
  /** Its kind's own controls' settings, by id. */
  knobs: z.record(z.string(), z.number()).optional(),
  /** A saved recipe's kind (`yours-…`): its recipe, copied in when placed so the project draws it anywhere. */
  recipe: RecipeSchema.optional(),
  /** A built-in overlay transition's video in the Media Bin, added when placed. */
  assetId: z.string().optional(),
});
export type TransitionProps = z.infer<typeof transitionSchema>;

export const TRACK = "Transitions";


const clipTransitionSchema = z.strictObject({
  kind: KindSchema,
  /** Seconds from the clip's edge: its start for one coming in, its end for one going out. */
  duration: z.number().positive().max(10).meta({ slider: { min: 0.1, max: 2 } }),
  strength: z.number().min(0).max(1).meta({ percent: true, when: { kind: [...STRENGTHENED] } }),
  direction: z.enum(["left", "right", "up", "down"]).meta({ when: { kind: [...DIRECTED] } }),
  color: RgbaSchema.meta({ when: { kind: [...COLORED] } }),
  style: z.string().max(40).optional(),
  knobs: z.record(z.string(), z.number()).optional(),
  recipe: RecipeSchema.optional(),
});
type ClipTransition = z.infer<typeof clipTransitionSchema>;

/**
 * The clip transition's passes at this frame, none outside it: the "in" half of the cut's over the clip's first
 * `duration` seconds, the "out" half over its last.
 */
function clipTransition(edge: "start" | "end", e: { clip: Clip; time: number }, p: ClipTransition) {
  const into = clipProgress(edge, e, p);
  if (into === undefined) return [];
  const [dx, dy] = DIRECTIONS[p.direction];
  const seconds = (edge === "start" ? p.duration : 0) + into * p.duration;
  return recipePasses(recipeFor(p), { p: edge === "start" ? 0.5 + into / 2 : into / 2, seconds, strength: p.strength, dx, dy, color: p.color });
}

/** How far (0–1) into its `duration` from the clip's edge a clip transition is at this frame; none outside it. */
function clipProgress(edge: "start" | "end", e: { clip: Clip; time: number }, p: ClipTransition): number | undefined {
  const length = Math.min(secondsToTicks(p.duration), e.clip.duration);
  const t = e.time - e.clip.start;
  const into = edge === "start" ? t / length : (t - (e.clip.duration - length)) / length;
  return length <= 0 || into < 0 || into >= 1 ? undefined : into;
}

const smooth = (x: number) => x * x * (3 - 2 * x);
const shifted = (k: number, [mx, my]: readonly [number, number], w: number, h: number): Affine => [1, 0, 0, 1, mx * k * w, my * k * h];

/**
 * The picture going (`from`) and the one coming (`to`) at `p` (0–1 across the transition), each drawn as one
 * canvas-sized group over `background`: a crossfade, a slide in over it, a push out of the frame, or a wipe.
 * Either side may be empty (a clip with nothing across its cut fades, slides or wipes to nothing).
 */
export function between(
  kind: Combine,
  p: number,
  direction: keyof typeof MOVES,
  from: Layer[],
  to: Layer[],
  canvas: { width: number; height: number },
  background: RGBA,
  leaving: PassUse[] = [],
  shader?: PassUse,
): Layer[] {
  const [w, h] = [canvas.width, canvas.height];
  const group = (layers: Layer[], extra: Partial<VisualLayer> = {}): VisualLayer => ({ kind: "visual", content: { type: "group", background, layers }, size: [w, h], transform: IDENTITY, ...extra });
  const sides = (a: Partial<VisualLayer> | undefined, b: Partial<VisualLayer> | undefined) => [...(from.length && a ? [group(from, a)] : []), ...(to.length && b ? [group(to, b)] : [])];
  const move = MOVES[direction];
  const q = smooth(Math.min(1, Math.max(0, p)));
  switch (kind) {
    case "cut":
      return sides(p < 0.5 ? {} : undefined, p < 0.5 ? undefined : {});
    case "shader": {
      // One pass over the side going out reading the side coming in; where it draws neither (a cube's floor), the
      // background, not the tracks under the transition.
      if (!shader) return sides(p < 0.5 ? {} : undefined, p < 0.5 ? undefined : {});
      const under: Layer[] = background[3] > 0 ? [{ kind: "visual", content: { type: "solid", color: background }, size: [w, h], transform: IDENTITY }] : [];
      return [...under, group(from, { passes: [{ ...shader, with: group(to) }] })];
    }
    case "reveal":
      // The one coming in underneath, the one going out over it with its masks.
      return [...(to.length ? [group(to)] : []), ...(from.length ? [group(from, leaving.length ? { passes: leaving } : {})] : [])];
    case "flicker": {
      // Back and forth about fifteen times a second through the middle 40%, each side on its own half otherwise.
      const near = Math.abs(p - 0.5) < 0.2;
      const later = near ? Math.floor(p * 40) % 2 === 1 : p >= 0.5;
      return sides(later ? undefined : {}, later ? {} : undefined);
    }
    case "crossfade":
      return sides({ opacity: to.length ? 1 : 1 - p }, { opacity: p });
    case "slide":
      return sides({}, { transform: shifted(q - 1, move, w, h) });
    case "push":
      return sides({ transform: shifted(q, move, w, h) }, { transform: shifted(q - 1, move, w, h) });
    case "wipe": {
      // The edge moves with `direction`: what it has passed shows `to`, the rest `from`.
      const [mx, my] = move;
      const along = mx !== 0 ? w : h;
      const shown = Math.round(q * along);
      if (shown <= 0) return sides({}, undefined);
      if (shown >= along) return sides(undefined, {});
      const rest = along - shown;
      // crop: left, top, right, bottom; a crop's kept part starts at the layer's origin, so it is moved back in place.
      const part = (crop: [number, number, number, number]): Partial<VisualLayer> => ({ crop, transform: [1, 0, 0, 1, crop[0], crop[1]] });
      const passed = mx > 0 ? part([0, 0, rest, 0]) : mx < 0 ? part([rest, 0, 0, 0]) : my > 0 ? part([0, 0, 0, rest]) : part([0, rest, 0, 0]);
      const ahead = mx > 0 ? part([shown, 0, 0, 0]) : mx < 0 ? part([0, 0, shown, 0]) : my > 0 ? part([0, shown, 0, 0]) : part([0, 0, 0, shown]);
      return sides(ahead, passed);
    }
    default:
      return [...(from.length ? [group(from)] : []), ...(to.length ? [group(to)] : [])];
  }
}

/**
 * A two-sided transition on a clip's edge: its own picture and, at a cut, the clip across it at this same moment
 * (before its in point or past its out point: its media's handles, the edge frame where the file runs out), drawn
 * together. With nothing across the cut it goes to (or comes from) nothing, over its own `duration`.
 */
function clipBetween(edge: "start" | "end", e: ClipEval & { main: VisualLayer }, p: ClipTransition, ctx: EvalContext) {
  const into = clipProgress(edge, e, p);
  if (into === undefined) return;
  const recipe = recipeFor(p);
  const fx = e.clip.effects.find((x) => x.type === CLIP_TRANSITIONS[edge])!;
  const partner = transitionPartner([e.track], e.clip, fx);
  const at = partner || recipe.time ? (edge === "end" ? into / 2 : 0.5 + into / 2) : into;
  const length = Math.min(secondsToTicks(p.duration), e.clip.duration);
  const h0 = edge === "end" ? e.clip.start + e.clip.duration - length : e.clip.start;
  // A ramped side is its own clip on its own clock; a cut needs nothing from across it.
  const own = recipe.time ? rampedLayers(edge, e.time, h0, length, recipe, p.strength, ctx, (t) => ctx.evalClip(e.clip, e.track, inMedia(e.clip, t), { sample: true }).layers) : [...e.layers];
  const other = partner?.fx.enabled && recipe.combine !== "cut" ? ctx.evalClip(partner.clip, e.track, e.time, { sample: e.sample }).layers : [];
  const [dx, dy] = DIRECTIONS[p.direction];
  const input = { p: at, seconds: ticksToSeconds(e.time - h0) + (edge === "start" ? p.duration : 0), strength: p.strength, dx, dy, color: p.color };
  const leaving = recipePasses(recipe, input, "leaving");
  const shader = shaderOf(recipe, input);
  const layers =
    edge === "end"
      ? between(recipe.combine, at, p.direction, own, other, ctx.canvas, [0, 0, 0, 0], leaving, shader)
      : between(recipe.combine, at, p.direction, other, own, ctx.canvas, [0, 0, 0, 0], leaving, shader);
  const passes = recipePasses(recipe, input);
  e.layers.length = 0;
  e.layers.push(...withPasses(layers, passes, ctx.canvas));
}

const shaderOf = (recipe: Recipe, input: PassInput) => (recipe.combine === "shader" && recipe.shader ? shaderPass(recipe.shader, input) : undefined);

/** `t`, or the clip's first moment of media if `t` is before it: a ramp's clock can reach back past the file's start. */
const inMedia = (clip: Clip, t: number) => Math.max(t, Math.ceil(timelineTimeAt(clip, 0)));

/** `layers` as one canvas-sized group running `passes`, or as they are with none. */
function withPasses(layers: Layer[], passes: PassUse[], canvas: { width: number; height: number }): Layer[] {
  if (!passes.length || !layers.length) return layers;
  return [{ kind: "visual", content: { type: "group", background: [0, 0, 0, 0], layers }, size: [canvas.width, canvas.height], transform: IDENTITY, passes }];
}

/**
 * One side of a speed ramp at `time`: what `at` draws on its ramped clock, several moments along the way averaged
 * when it's fast (each a group over the ones before at 1/(i+1), so all weigh the same), for motion blur.
 */
function rampedLayers(edge: "start" | "end", time: number, h0: number, half: number, recipe: Recipe, strength: number, ctx: EvalContext, at: (t: number) => Layer[]): Layer[] {
  const top = 1 + (recipe.time!.speed - 1) * Math.min(2, strength * 2);
  const clock = (t: number) => ramped(edge, t, h0, half, top);
  const n = Math.max(1, Math.min(recipe.time!.blend, Math.ceil(clock(time).speed / 1.5)));
  const frame = secondsToTicks(ctx.frameSeconds);
  // A moment past the end of the media draws nothing: it is left out, not averaged in as empty (which darkens).
  // The same moment twice (clamped at the media's start) is one sample.
  const seen = new Set<string>();
  const samples = Array.from({ length: n }, (_, i) => at(Math.round(clock(time - (frame * i) / n).time))).filter((l) => {
    const key = JSON.stringify(l);
    return l.length && !seen.has(key) && !!seen.add(key);
  });
  if (!samples.length) return at(time);
  return samples.map((layers, i): Layer => ({
    kind: "visual",
    content: { type: "group", background: [0, 0, 0, 0], layers },
    size: [ctx.canvas.width, ctx.canvas.height],
    transform: IDENTITY,
    opacity: 1 / (i + 1),
  }));
}

/**
 * A recipe's overlay video at this frame, covering the canvas: its `at` second on the transition's middle. A light
 * (Screen, alpha) is none before its first frame or past its last; none when its asset has left the Media Bin.
 */
function overlayLayer(recipe: Recipe, e: ClipEval, ctx: EvalContext, assetId?: string): VisualLayer | undefined {
  const o = recipe.overlay;
  const id = o?.assetId ?? assetId;
  const asset = id ? ctx.project.assets[id] : undefined;
  if (!o || !asset?.derived.media) return;
  const info = mediaInfo(asset);
  let time = o.at + (o.speed ?? 1) * ticksToSeconds(e.time - e.clip.start - e.clip.duration / 2);
  if (!info.streams.some((x) => x.kind === "video")) return;
  // A matte holds its first and last frames: without it the reveal combine draws the outgoing shot whole again.
  if (o.mode === "matte") time = Math.min(Math.max(time, 0), Math.max(0, info.duration - 0.05));
  else if (time < 0 || time >= info.duration) return;
  const { width = 1, height = 1 } = streamOf(asset, "video", 0);
  const { width: w, height: h } = ctx.canvas;
  const k = Math.max(w / width, h / height);
  return {
    kind: "visual",
    content: { type: "source", source: ctx.source({ kind: "video", ...sourceOf(asset, "video", 0) }), time },
    size: [width, height],
    transform: [k, 0, 0, k, (w - width * k) / 2, (h - height * k) / 2],
  };
}

/**
 * A two-sided whole-picture transition (the Transitions track's): everything under its track as it is before the cut
 * and as it is after it, both at this moment, the clips on either side drawn past their edges.
 */
function pictureBetween(e: ClipEval, t: TransitionProps, ctx: EvalContext) {
  const index = ctx.project.tracks.indexOf(e.track);
  if (index < 0 || e.clip.duration <= 0) return;
  const cut = nearestCut(ctx.project, e.clip.start + e.clip.duration / 2) ?? e.clip.start + e.clip.duration / 2;
  const below = ctx.project.tracks.slice(0, index).filter((k) => !k.hidden);
  // Each track's own cut: tracks often cut a frame or two apart (a graphic ending just before the camera cuts), and a
  // clip that ends short of the one cut chosen would otherwise be on neither side.
  const near = e.clip.duration / 2;
  const cutOn = new Map(
    below.map((k) => {
      const edges = k.clips.filter((c) => c.type !== "transition").flatMap((c) => [c.start, clipEnd(c)]);
      const best = edges.reduce<number | undefined>((b, x) => (Math.abs(x - cut) <= near && (b === undefined || Math.abs(x - cut) < Math.abs(b - cut)) ? x : b), undefined);
      return [k, best ?? cut] as const;
    }),
  );
  type Live = (c: Clip, at: number) => boolean;
  const pick = (live: Live) => (k: Track) => k.clips.filter((c) => c.type !== "transition" && live(c, cutOn.get(k)!));
  const side = (live: Live) => below.flatMap((k) => pick(live)(k).flatMap((c) => ctx.evalClip(c, k, e.time, { sample: e.sample }).layers));
  const before: Live = (c, at) => c.start < at && clipEnd(c) >= at;
  const after: Live = (c, at) => c.start <= at && clipEnd(c) > at;
  const p = (e.time - e.clip.start) / e.clip.duration;
  const recipe = recipeFor(t);
  const background = parseColor(ctx.project.settings.background);
  let layers: Layer[] | undefined;
  if (recipe.time) {
    // Each side on its own clock, only the one showing: before the cut until the middle, after it from then.
    const half = e.clip.duration / 2;
    const edge = p < 0.5 ? "end" : "start";
    const shown = rampedLayers(edge, e.time, p < 0.5 ? e.clip.start : e.clip.start + half, half, recipe, t.strength, ctx, (at) =>
      below.flatMap((k) => pick(p < 0.5 ? before : after)(k).flatMap((c) => ctx.evalClip(c, k, inMedia(c, at), { sample: true }).layers)),
    );
    layers = between("cut", p, t.direction, p < 0.5 ? shown : [], p < 0.5 ? [] : shown, ctx.canvas, background);
  }
  const [dx, dy] = DIRECTIONS[t.direction];
  const input = { p, seconds: ticksToSeconds(e.time - e.clip.start), strength: t.strength, dx, dy, color: t.color, overlay: overlayLayer(recipe, e, ctx, t.assetId) };
  if (!recipe.time) layers = between(recipe.combine, p, t.direction, side(before), side(after), ctx.canvas, background, recipePasses(recipe, input, "leaving"), shaderOf(recipe, input));
  e.layers.push(...withPasses(layers!, recipePasses(recipe, input), ctx.canvas));
}

/** A transition of `kind` (and `style`), keeping what it replaces' strength and direction, and its style and settings when the same kind. */
const kindProps = (kind: TransitionKind, from?: Partial<TransitionProps>, style?: string, recipe?: Recipe): TransitionProps => {
  const same = kind === from?.kind && (style === undefined || style === from?.style);
  const { style: _s, knobs: _k, recipe: _r, assetId: _a, ...rest } = from ?? {};
  const st = style ?? (same ? from?.style : undefined);
  return {
    strength: 0.5,
    direction: "left",
    ...rest,
    kind,
    color: same && from?.color ? from.color : startColor(kind, st, recipe),
    // Always set, so that replacing another kind's transition (clip.set merges) leaves none of its style behind.
    style: st,
    knobs: same ? from?.knobs : undefined,
    recipe,
    assetId: undefined,
  };
};

const startColor = (kind: TransitionKind, style?: string, recipe?: Recipe): RGBA => [...(recipeFor({ kind, style, recipe }).color ?? WHITE)] as RGBA;

const transitionsOn = (project: Project) => project.tracks.flatMap((t) => t.clips.filter((c) => c.type === "transition").map((clip) => ({ clip, track: t })));

/** The transition already at cut `t`, if one is. */
const at = (project: Project, t: number) => transitionsOn(project).find(({ clip }) => clip.start <= t && clipEnd(clip) >= t);

/** Where a new Transitions track goes: on top, under the captions so the words stay still. */
function trackIndex(project: Project): number {
  let i = project.tracks.length;
  while (i > 0 && project.tracks[i - 1]!.clips.length && project.tracks[i - 1]!.clips.every((c) => c.type === "caption")) i--;
  return i;
}

/**
 * Cuts closer than this are one edit: a graphic ending a frame or two before the camera cuts. Each side of the cut is
 * still drawn from its own track's cut (`pictureBetween`), so a transition runs across both.
 */
const SAME_CUT = TICKS_PER_SECOND / 6;

/**
 * Its length at cut `t`: at most the room to the cuts either side, and not before the start; a whole number of frames
 * each side, as clip edges snap to frames and it must stay centred on the cut.
 */
function fit(project: Project, seconds: number, t: number, all: number[]): number {
  const frame = (TICKS_PER_SECOND * project.settings.fps.den) / project.settings.fps.num;
  const before = t - (all.findLast((x) => x < t - SAME_CUT) ?? 0);
  const after = (all.find((x) => x > t + SAME_CUT) ?? Infinity) - t;
  const half = Math.min(secondsToTicks(seconds) / 2, t, before / 2, after / 2);
  return 2 * Math.max(1, Math.round(half / frame)) * frame;
}

interface Placement {
  t: number;
  props: TransitionProps;
  ticks: number;
  /** A transition already at the cut keeps where it is and how long (another kind picked for it). */
  keep?: boolean;
}

/** The steps putting a transition at each cut: one there already changes, the rest go on the Transitions track. */
function place(ctx: ActionContext, placements: Placement[]): ActionStep[] {
  const steps: ActionStep[] = [];
  const fresh: Placement[] = [];
  for (const p of placements) {
    const there = at(ctx.project, p.t);
    if (!there) {
      fresh.push(p);
      continue;
    }
    steps.push({ command: "clip.set", args: { clip: there.clip.id, props: { transition: p.props } } });
    if (!p.keep) steps.push({ command: "clip.trim", args: { clip: there.clip.id, start: ticksToSeconds(p.t - p.ticks / 2), end: ticksToSeconds(p.t + p.ticks / 2) } });
  }
  if (!fresh.length) return steps;
  const track: Track | undefined = ctx.project.tracks.find((t) => t.name === TRACK && !t.locked);
  const made = steps.length;
  if (!track) steps.push({ command: "track.add", args: { name: TRACK, index: trackIndex(ctx.project) } });
  for (const p of fresh) {
    const args = { type: "transition", props: { transition: p.props }, duration: ticksToSeconds(p.ticks), time: ticksToSeconds(p.t - p.ticks / 2) };
    steps.push({ command: "clip.place", args: track ? { ...args, track: track.id } : (r: unknown[]) => ({ ...args, track: r[made] }) });
  }
  return steps;
}

/**
 * A plan placing a transition whose overlay is a video of the user's (`library`) or of Beacon's (`pack`) adds it to the
 * Media Bin first, unless the project has it, and swaps `target` (the object it places: a copied recipe, or a built-in's
 * props) in its steps for `linked`, which holds the asset (so standalone projects carry it and it relinks). A pack video
 * not yet downloaded is downloaded first, as a job, then `again` plans the placing.
 */
function linkOverlay(plan: ActionPlan, ctx: ActionContext, o: Overlay | undefined, target: object, linked: (assetId: string) => object, again: (c: ActionContext) => ActionPlan): ActionPlan {
  if (!o || o.assetId || (!o.library && !o.pack)) return plan;
  let source: { path: string; fingerprint: string; name: string; media: unknown };
  if (o.pack) {
    const pack = o.pack;
    const path = ctx.resource?.(packResource(pack));
    if (!path) return { label: plan.label, task: { label: `Download ${PACK[pack].name}`, run: async (env) => (await env.fetchResource(packResource(pack)), again) } };
    source = { path, fingerprint: `sha256:${PACK[pack].sha256}`, name: PACK[pack].name, media: PACK_MEDIA };
  } else {
    const entry = overlaysOf(ctx.pref(OVERLAYS_PREF)).find((x) => x.id === o.library);
    if (!entry) throw new Error(`the overlay "${o.library}" is no longer in your overlays (transition_overlays): add it again`);
    source = entry;
  }
  const swap = (v: unknown, to: object): unknown =>
    v === target ? to : Array.isArray(v) ? v.map((x) => swap(x, to)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x, to)])) : v;
  const argsOf = (step: ActionStep, r: unknown[]) => (typeof step.args === "function" ? (step.args as (r: unknown[]) => unknown)(r) : step.args);
  const have = Object.values(ctx.project.assets).find((a) => a.path === source.path);
  if (have) return { ...plan, steps: plan.steps?.map((st) => ({ ...st, args: (r: unknown[]) => swap(argsOf(st, r), linked(have.id)) })) };
  const add: ActionStep = { command: "asset.add", args: { kind: "video", path: source.path, fingerprint: source.fingerprint, name: source.name, derived: { media: source.media } } };
  return {
    ...plan,
    steps: [add, ...(plan.steps ?? []).map((st) => ({ ...st, args: (r: unknown[]) => swap(argsOf(st, r.slice(1)), linked(r[0] as string)) }))],
    ...(plan.after ? { after: (r: unknown[]) => plan.after!(r.slice(1)) } : {}),
  };
}

/** Apply to All from a clip transition: the pair on every other cut between two seen clips on its track. */
function clipsToAll(ctx: ActionContext, id: string | undefined, effect: string) {
  const track = ctx.scope.tracks.find((t) => t.clips.some((c) => c.id === id));
  const clip = track?.clips.find((c) => c.id === id);
  const fx = clip?.effects.find((e) => e.id === effect);
  const edge = fx && transitionEdge(fx.type);
  if (!track || !clip || !fx || !edge) throw new Error("select a clip's transition first");
  const own = edge === "end" ? clipEnd(clip) : clip.start;
  const seen = (c: Clip) => !!ctx.registry.clipTypes.get(c.type)?.traits.includes("visual");
  const pairs = track.clips.filter(seen).flatMap((a) => {
    const b = track.clips.find((c) => c.id !== a.id && seen(c) && c.start === clipEnd(a));
    return b && clipEnd(a) !== own ? [[a, b] as const] : [];
  });
  if (!pairs.length) throw new Error("there are no other cuts between two clips on this track");
  const params = fx.params as ClipTransition;
  const fits = (a: Clip, b: Clip) => ({ ...params, duration: Math.min(params.duration, ticksToSeconds(a.duration), ticksToSeconds(b.duration)) });
  return {
    label: "Apply Transition to All",
    steps: pairs.flatMap(([a, b]) => [
      { command: "effect.add", args: { clip: a.id, type: CLIP_TRANSITIONS.end, params: fits(a, b) } },
      { command: "effect.add", args: { clip: b.id, type: CLIP_TRANSITIONS.start, params: fits(a, b) } },
    ]),
    note: `${infoOf(params.kind, params.recipe).name} on ${pairs.length} more ${pairs.length === 1 ? "cut" : "cuts"}`,
  };
}

const mainOnly = (ctx: ActionContext) => {
  if (ctx.scope.group) throw new Error("close the group (⌃⇧U) to add a transition");
};

/**
 * Transitions at cuts, over the whole picture (Phase 16): a clip on a Transitions track across a cut, processing
 * everything drawn under it, as blur regions do. Zoom, Whip, Flash, Shake, Glitch, Blur and Dip need nothing past
 * either side of the cut: each is an "out" half before it and an "in" half after.
 */
/** v10: Warm Leak, Glitter Burst and Burnt Film were taken out before release; one placed in testing becomes the shader nearest it. */
function droppedOverlays(doc: unknown): unknown {
  const nearest: Record<string, string> = { "warm-leak": "light-leak", "glitter-burst": "burst", "burnt-film": "film-burn" };
  eachRawClip(doc, (c) => {
    const t = c.props?.transition as Record<string, unknown> | undefined;
    const kind = nearest[String(t?.kind)];
    if (t && kind) {
      const { assetId: _a, ...rest } = t;
      c.props.transition = { ...rest, kind };
    }
  });
  return doc;
}

export const transitions = defineFeature({
  id: "transitions",
  // 2: more kinds (Crossfade, Slide, Push, Wipe, then the recipes of primitives; 5, the two-picture shaders), the data
  // otherwise the same; an older Beacon must not open what it can't draw. 6: saved recipes' kinds, their recipe carried.
  version: 11,
  migrations: [
    { version: 2, migrate: (doc) => doc },
    { version: 3, migrate: (doc) => doc },
    { version: 4, migrate: (doc) => doc },
    { version: 5, migrate: (doc) => doc },
    { version: 6, migrate: (doc) => doc },
    { version: 7, migrate: (doc) => doc },
    { version: 8, migrate: (doc) => doc },
    { version: 9, migrate: (doc) => doc },
    { version: 10, migrate: droppedOverlays },
    // An overlay may say its matte is read from its transparency (`channel`); older ones read brightness, as before.
    { version: 11, migrate: (doc) => doc },
  ],
  resources: PACK_RESOURCES,
  preferences: [
    {
      id: YOURS_PREF,
      title: "Your transitions",
      description:
        "Transitions saved for every project (the Transitions panel's Yours tab): each a kind (yours-…), its recipe and its preview. An agent saves one with transition_define; placing one copies its recipe into the project",
      options: [],
      schema: YoursSchema,
      default: "[]",
    },
    {
      id: OVERLAYS_PREF,
      title: "Your overlays",
      description:
        "Overlay videos (light leaks, film burns, ink, paper) kept for every project, each a copy in Beacon's folder with how it is laid on and the second put on the cut; each is also a transition in Yours. Added with transition_addOverlay",
      options: [],
      schema: OverlaysSchema,
      default: "[]",
    },
  ],
  queries: [
    defineQuery({
      id: "transition.recipe",
      description:
        "A transition kind's recipe as JSON (a built-in's or a saved one's): what transition_define takes, to start a new one from. Primitives and two-picture shaders are listed by transition.parts",
      args: z.strictObject({ kind: z.string() }),
      run: ({ kind }, { pref }) => {
        if (isBuiltin(kind)) return BUILTIN[kind];
        const found = yoursOf(pref(YOURS_PREF)).find((y) => y.kind === kind);
        if (!found) throw new Error(`no transition "${kind}": the built-ins are ${TRANSITION_KINDS.join(", ")}`);
        return found.recipe;
      },
    }),
    defineQuery({
      id: "transition.parts",
      description:
        "What a transition recipe is made of: the ways the two sides meet (combine), the primitive shaders passes run (with their own params in order), and the two-picture shaders (combine: shader) ported from GL Transitions",
      args: z.strictObject({}),
      run: () => ({
        combines: ["cut", "crossfade", "slide", "push", "wipe", "reveal", "flicker", "shader"],
        envelopes: ["peak", "into", "after", "rise", "fall", "constant"],
        primitives: PRIMITIVE_INFO,
        shaders: Object.fromEntries(Object.entries(SHADER_INFO).map(([k, v]) => [k, { about: v.about, params: v.params }])),
      }),
    }),
    defineQuery({
      id: "transition.overlays",
      description:
        "The user's overlay videos (kept for every project): each id, name, how it is laid on (mode: screen for light on black, alpha, matte a reveal, done by the cut; invert: the reveal is where it is dark), `at` (its second put on the cut), `seconds` (a length holding its strongest part), `speed` (a long reveal sped up to fit), its length, how much of the frame it covers at its fullest, and its Yours transition's kind. A recipe uses one as `overlay: {library: id, mode, at}` in transition_define, under or over other passes",
      args: z.strictObject({}),
      run: (_, { pref }) => overlaysOf(pref(OVERLAYS_PREF)).map(({ path: _p, fingerprint: _f, media, ...o }) => ({ ...o, duration: media.duration })),
    }),
    defineQuery({
      id: "transition.yours",
      description: "The user's saved transitions (Yours, kept for every project): each kind, name, tab and what it does; edit_addTransition places one by its kind",
      args: z.strictObject({}),
      run: (_, { pref }) => yoursOf(pref(YOURS_PREF)).map((y) => ({ kind: y.kind, name: y.recipe.name, title: y.recipe.title, tab: y.recipe.tab, saved: y.saved })),
    }),
  ],
  panelItems: TRANSITION_KINDS.map((kind) => ({
    id: `transition:${kind}`,
    label: TRANSITION_INFO[kind].name,
    title: TRANSITION_INFO[kind].title,
    command: "edit.addTransition",
    args: { kind },
    traits: ["visual"],
    seconds: TRANSITION_INFO[kind].seconds,
  })),
  clipTypes: [{ id: "transition", description: "A transition at a cut, over everything under it", traits: ["transition"] }],
  props: [
    {
      id: "transition",
      description: "Which transition it is, how strong, a whip's direction and a flash's or dip's colour",
      traits: ["transition"],
      tab: { title: "Transition", icon: "intersect", order: 1 },
      schema: transitionSchema,
      defaults: () => kindProps("zoom"),
    },
  ],
  effects: (["start", "end"] as const).map((edge) => ({
    id: CLIP_TRANSITIONS[edge],
    title: edge === "start" ? "Transition In" : "Transition Out",
    description: `A transition on the clip's ${edge}, on its picture only`,
    traits: ["visual"],
    hidden: true,
    params: clipTransitionSchema,
    defaults: () => ({ kind: "zoom", duration: TRANSITION_INFO.zoom.seconds / 2, strength: 0.5, direction: "left", color: WHITE }),
    apply(e: ClipEval & { main: VisualLayer }, p: Record<string, any>, ctx: EvalContext) {
      // A ramp samples its own clip again: those samples are the picture before the transition.
      if (e.sample && recipeFor(p as ClipTransition).time) return;
      if (twoSided(recipeFor(p as ClipTransition))) return clipBetween(edge, e, p as ClipTransition, ctx);
      const use = clipTransition(edge, e, p as ClipTransition);
      if (use.length) (e.main.passes ??= []).push(...use);
    },
    tune: { label: "Apply to All", title: "Put this transition on every other cut between two clips on this track", action: "edit.transitionToAll" },
  })),
  passes: [
    ...PRIMITIVES.filter((k) => k !== "blur").map((k) => ({ id: `transition-${k}`, wgsl, steps: [`fs_${k.replaceAll("-", "_")}`] })),
    { id: "transition-blur", wgsl, steps: ["fs_blur_h", "fs_blur_v"] },
    { id: "transition-overlay", wgsl, steps: ["fs_overlay"] },
    ...SHADERS.map((k) => ({ id: `transition-gl-${k}`, wgsl: glWgsl, steps: [`fs_gl_${k.replaceAll("-", "_")}`] })),
  ],
  actions: [
    defineAction({
      id: "edit.addTransition",
      description:
        `Add a transition, and select it: ${TRANSITION_KINDS.map(describeKind).join("; ")}. A style is set here or later as the transition's \`style\`; its controls (beside strength, direction and colour) as \`knobs\` {id: value} with clip_set (props.transition.knobs) or on a clip's transition-in/out params. Without \`clip\`, at the cut nearest \`time\` (default the playhead) over the whole picture under its track, \`duration\` seconds (default the kind's own) centred on the cut; one already at that cut becomes this one, keeping its place and length unless \`duration\` is given (a cut is where one clip of media ends and the next on its track starts). With \`clip\`, on that clip's picture (not the clips linked to it), at its edge nearest \`time\`: going in at its start or out at its end, \`duration\` seconds from that edge (default half the kind's own); where that edge meets the next or previous clip on its track (a cut), that clip gets the other half, so the transition runs across the cut; one already on an edge becomes this one. A saved transition (transition_yours) goes by its kind, \`yours-…\`: its recipe is copied into the project`,
      args: z.strictObject({
        kind: z.string().describe("A built-in kind, or a saved one's (yours-…)"),
        style: z.string().optional().describe("One of the kind's styles (listed with each kind above); default its first"),
        time: z.number().nonnegative().optional(),
        duration: z.number().positive().max(5).optional(),
        clip: z.string().optional(),
      }),
      resolve: function addTransition(args, ctx): ActionPlan {
        let { kind, style, time, duration, clip: id } = args;
        mainOnly(ctx);
        const saved = isBuiltin(kind) ? undefined : yoursOf(ctx.pref(YOURS_PREF)).find((y) => y.kind === kind)?.recipe;
        if (!isBuiltin(kind) && !saved) throw new Error(`no transition "${kind}": the built-ins are ${TRANSITION_KINDS.join(", ")}${isYours(kind) ? "; transition_yours lists the saved ones" : ""}`);
        const own = recipeOf(kind, saved);
        const info = infoOf(kind, saved);
        const styles = own.styles;
        if (style !== undefined && !styles?.[style]) throw new Error(styles ? `${kind} has the styles ${Object.keys(styles).join(", ")}` : `${kind} has no styles`);
        // A style may last a length of its own (Warm Flash's quick pop, Warm Sweep's crossing).
        const seconds = (style !== undefined ? styles?.[style]?.seconds : undefined) ?? info.seconds;
        if (id && own.overlay) {
          // An overlay plays over the whole picture: dropped on a clip's edge, it goes on the cut there.
          const clip = ctx.scope.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
          if (clip) {
            const want = secondsToTicks(time ?? ctx.session.playhead);
            time = ticksToSeconds(want < clip.start + clip.duration / 2 ? clip.start : clipEnd(clip));
          }
          id = undefined;
        }
        if (id) {
          const clip = ctx.scope.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
          if (!clip) throw new Error(`no clip "${id}" on the timeline`);
          if (!ctx.registry.clipTypes.get(clip.type)?.traits.includes("visual")) throw new Error("a transition goes on a clip that is seen: a video, image, screen or annotation");
          const want = secondsToTicks(time ?? ctx.session.playhead);
          const edge = want < clip.start + clip.duration / 2 ? "start" : "end";
          // At a cut on its track, the clip across it gets the other half: an Out before the cut and an In after.
          const next = across(ctx.scope.tracks, clip, edge);
          const other = next && ctx.registry.clipTypes.get(next.type)?.traits.includes("visual") ? next : undefined;
          const halves: { clip: Clip; edge: "start" | "end" }[] = [{ clip, edge }, ...(other ? [{ clip: other, edge: edge === "start" ? ("end" as const) : ("start" as const) }] : [])];
          const was = clip.effects.find((e) => e.type === CLIP_TRANSITIONS[edge])?.params as ClipTransition | undefined;
          const room = Math.min(...halves.map((h) => ticksToSeconds(h.clip.duration)));
          const params: ClipTransition = {
            kind,
            duration: Math.min(duration ?? was?.duration ?? seconds / 2, room),
            strength: was?.strength ?? 0.5,
            direction: was?.direction ?? "left",
            color: was?.kind === kind && (style === undefined || style === was.style) ? was.color : startColor(kind, style ?? (was?.kind === kind ? was.style : undefined), saved),
            ...((style ?? (was?.kind === kind ? was.style : undefined)) ? { style: style ?? was!.style } : {}),
            ...(was?.kind === kind && (style === undefined || style === was.style) && was.knobs ? { knobs: was.knobs } : {}),
            ...(saved ? { recipe: saved } : {}),
          };
          return {
            label: `Add ${info.name} Transition`,
            steps: halves.map((h) => ({ command: "effect.add", args: { clip: h.clip.id, type: CLIP_TRANSITIONS[h.edge], params } })),
            after: (r) => [
              { command: "selection.set", args: { clips: [clip.id], linked: false } },
              { command: "effect.select", args: { effects: halves.map((h, i) => ({ clip: h.clip.id, id: r[i] as string })) } },
              { command: "inspector.tab", args: { tab: "effects" } },
            ],
          };
        }
        const all = cuts(ctx.project);
        if (!all.length) throw new Error("there is no cut to put a transition on: a transition goes where one clip ends and the next starts");
        const t = nearestCut(ctx.project, secondsToTicks(time ?? ctx.session.playhead))!;
        const there = at(ctx.project, t);
        const props = kindProps(kind, there?.clip.props.transition as TransitionProps | undefined, style, saved);
        const ticks = fit(ctx.project, duration ?? seconds, t, all);
        const plan: ActionPlan = {
          label: `Add ${info.name} Transition`,
          steps: place(ctx, [{ t, props, ticks, keep: duration === undefined }]),
          after: (r) => {
            const id = there?.clip.id ?? (r.at(-1) as string);
            return [{ command: "selection.set", args: { clips: [id], linked: false } }, { command: "inspector.tab", args: { tab: "transition" } }];
          },
        };
        // A copied recipe gets the asset in its overlay; a built-in's is on the transition.
        const target: object = saved ?? props;
        const linked = (assetId: string) => (saved ? { ...saved, overlay: { ...saved.overlay!, assetId } } : { ...props, assetId });
        // Once downloaded, placed where it was asked for, whatever the playhead has done since.
        const again = (c: ActionContext) => addTransition({ ...args, kind, style, duration, clip: undefined, time: ticksToSeconds(t) }, c);
        return linkOverlay(plan, ctx, own.overlay, target, linked, again);
      },
    }),
    defineAction({
      id: "edit.transitionToAll",
      description:
        "Apply to All: put a transition like `clip` (default the selected one), its kind, settings and length, on every cut where all tracks cut together (as Remove Silences leaves them), replacing the transitions there; cuts on only one track are left. With `effect` (a clip's transition-in or transition-out on `clip`), the same on every other cut between two clips on that clip's track instead: an out on the clip before and an in on the clip after",
      args: z.strictObject({ clip: z.string().optional(), effect: z.string().optional() }),
      resolve: ({ clip, effect }, ctx) => {
        mainOnly(ctx);
        if (effect) return clipsToAll(ctx, clip, effect);
        const id = clip ?? ctx.session.selection[0];
        const source = transitionsOn(ctx.project).find((x) => x.clip.id === id)?.clip;
        if (!source) throw new Error("select a transition first");
        const props = source.props.transition as TransitionProps;
        const all = sharedCuts(ctx.project);
        const anyCut = cuts(ctx.project);
        const targets = all.filter((t) => !(source.start <= t && clipEnd(source) >= t));
        if (!targets.length) throw new Error("there are no other cuts where every track cuts together");
        const placements = targets.map((t) => ({ t, props, ticks: fit(ctx.project, ticksToSeconds(source.duration), t, anyCut) }));
        return {
          label: "Apply Transition to All",
          steps: place(ctx, placements),
          note: `${infoOf(props.kind, props.recipe).name} on ${placements.length} more ${placements.length === 1 ? "cut" : "cuts"}`,
        };
      },
    }),
  ],
  evaluate: {
    clip(e, ctx) {
      const t = e.props.transition as TransitionProps | undefined;
      if (e.clip.type !== "transition" || !t || e.clip.duration <= 0) return;
      if (twoSided(recipeFor(t))) return pictureBetween(e, t, ctx);
      const p = (e.time - e.clip.start) / e.clip.duration;
      const [dx, dy] = DIRECTIONS[t.direction];
      const layer: BackdropLayer = {
        kind: "backdrop",
        size: [ctx.canvas.width, ctx.canvas.height],
        transform: IDENTITY,
        radius: [0, 0, 0, 0],
        invert: false,
        passes: recipePasses(recipeFor(t), { p, seconds: ticksToSeconds(e.time - e.clip.start), strength: t.strength, dx, dy, color: t.color, overlay: overlayLayer(recipeFor(t), e, ctx, t.assetId) }),
      };
      e.layers.push(layer);
      e.main = layer;
    },
  },
});
