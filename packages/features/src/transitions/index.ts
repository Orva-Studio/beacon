import { z } from "zod";
import {
  clipEnd,
  defineAction,
  defineFeature,
  IDENTITY,
  parseColor,
  RgbaSchema,
  secondsToTicks,
  TICKS_PER_SECOND,
  ticksToSeconds,
  type ActionContext,
  type ActionStep,
  type Affine,
  type BackdropLayer,
  type Clip,
  type ClipEval,
  type EvalContext,
  type Layer,
  type Project,
  type RGBA,
  type Track,
  type VisualLayer,
} from "@beacon/model";
import { cuts, nearestCut, sharedCuts } from "./cuts";
import { across, CLIP_TRANSITIONS, transitionEdge, transitionPartner } from "./label";
import wgsl from "./transitions.wgsl" with { type: "text" };

export { cuts, nearestCut, sharedCuts, CLIP_TRANSITIONS };

export const TRANSITION_KINDS = ["zoom", "whip", "flash", "shake", "glitch", "blur", "dip", "crossfade", "slide", "push", "wipe"] as const;
export type TransitionKind = (typeof TRANSITION_KINDS)[number];

/** The kinds that show both sides of the cut at once: the picture after it drawn over the one before. */
export const TWO_SIDED: readonly TransitionKind[] = ["crossfade", "slide", "push", "wipe"];
/** The kinds with a direction: where a whip throws the picture, or where a slide, push or wipe moves. */
export const DIRECTED: readonly TransitionKind[] = ["whip", "slide", "push", "wipe"];
/** The kinds with a strength (how far, how hard, how bright). */
export const STRENGTHENED: readonly TransitionKind[] = ["zoom", "whip", "flash", "shake", "glitch", "blur", "dip"];

/** The panel's tiles: name, tooltip, and the length it starts with (short-form ones short, Dip slower). */
export const TRANSITION_INFO: Record<TransitionKind, { name: string; title: string; seconds: number }> = {
  zoom: { name: "Zoom", title: "Punch in to the cut with a radial blur, landing zoomed", seconds: 0.4 },
  whip: { name: "Whip", title: "Slide out with motion blur, the next shot sliding in after it", seconds: 0.3 },
  flash: { name: "Flash", title: "A burst of white at the cut", seconds: 0.3 },
  shake: { name: "Shake", title: "An impact: the frame jolts at the cut", seconds: 0.3 },
  glitch: { name: "Glitch", title: "Torn bands, split colours and scan lines for a few frames", seconds: 0.25 },
  blur: { name: "Blur", title: "Out of focus into the cut, back into focus after it", seconds: 0.4 },
  dip: { name: "Dip", title: "Down to black and up again", seconds: 0.6 },
  crossfade: { name: "Crossfade", title: "The next shot fades in over this one", seconds: 0.5 },
  slide: { name: "Slide", title: "The next shot slides in over this one", seconds: 0.4 },
  push: { name: "Push", title: "The next shot pushes this one out of the frame", seconds: 0.4 },
  wipe: { name: "Wipe", title: "An edge sweeps across, the next shot behind it", seconds: 0.5 },
};

const DIRECTIONS = { left: [1, 0], right: [-1, 0], up: [0, 1], down: [0, -1] } as const;
/** Where a slide, push or wipe moves on the canvas (y down). */
const MOVES = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] } as const;

const WHITE: RGBA = [1, 1, 1, 1];
const BLACK: RGBA = [0, 0, 0, 1];

const transitionSchema = z.strictObject({
  kind: z.enum(TRANSITION_KINDS),
  /** 0–1: how far it zooms, how hard it shakes, how bright the flash. */
  strength: z.number().min(0).max(1),
  /** Where a whip throws the picture, or where a slide, push or wipe moves. */
  direction: z.enum(["left", "right", "up", "down"]),
  /** A flash's or a dip's colour. */
  color: RgbaSchema,
});
export type TransitionProps = z.infer<typeof transitionSchema>;

export const TRACK = "Transitions";


const clipTransitionSchema = z.strictObject({
  kind: z.enum(TRANSITION_KINDS),
  /** Seconds from the clip's edge: its start for one coming in, its end for one going out. */
  duration: z.number().positive().max(10).meta({ slider: { min: 0.1, max: 2 } }),
  strength: z.number().min(0).max(1).meta({ percent: true, when: { kind: [...STRENGTHENED] } }),
  direction: z.enum(["left", "right", "up", "down"]).meta({ when: { kind: [...DIRECTED] } }),
  color: RgbaSchema.meta({ when: { kind: ["flash", "dip"] } }),
});
type ClipTransition = z.infer<typeof clipTransitionSchema>;

/**
 * The clip transition's pass at this frame, or none outside it: the "in" half of the cut's shaders over the clip's
 * first `duration` seconds, the "out" half over its last.
 */
function clipTransition(edge: "start" | "end", e: { clip: Clip; time: number }, p: ClipTransition) {
  const into = clipProgress(edge, e, p);
  if (into === undefined) return undefined;
  const [dx, dy] = DIRECTIONS[p.direction];
  return { pass: `transition-${p.kind}`, params: [edge === "start" ? 0.5 + into / 2 : into / 2, p.strength, dx, dy, ...p.color] };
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
export function between(kind: TransitionKind, p: number, direction: keyof typeof MOVES, from: Layer[], to: Layer[], canvas: { width: number; height: number }, background: RGBA): Layer[] {
  const [w, h] = [canvas.width, canvas.height];
  const group = (layers: Layer[], extra: Partial<VisualLayer> = {}): VisualLayer => ({ kind: "visual", content: { type: "group", background, layers }, size: [w, h], transform: IDENTITY, ...extra });
  const sides = (a: Partial<VisualLayer> | undefined, b: Partial<VisualLayer> | undefined) => [...(from.length && a ? [group(from, a)] : []), ...(to.length && b ? [group(to, b)] : [])];
  const move = MOVES[direction];
  const q = smooth(Math.min(1, Math.max(0, p)));
  switch (kind) {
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
  const fx = e.clip.effects.find((x) => x.type === CLIP_TRANSITIONS[edge])!;
  const partner = transitionPartner([e.track], e.clip, fx);
  const other = partner?.fx.enabled ? ctx.evalClip(partner.clip, e.track, e.time, { sample: e.sample }).layers : [];
  const own = [...e.layers];
  const at = partner ? (edge === "end" ? into / 2 : 0.5 + into / 2) : into;
  const layers = edge === "end" ? between(p.kind, at, p.direction, own, other, ctx.canvas, [0, 0, 0, 0]) : between(p.kind, at, p.direction, other, own, ctx.canvas, [0, 0, 0, 0]);
  e.layers.length = 0;
  e.layers.push(...layers);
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
  const side = (live: (c: Clip) => boolean) =>
    below.flatMap((k) => k.clips.filter((c) => c.type !== "transition" && live(c)).flatMap((c) => ctx.evalClip(c, k, e.time, { sample: e.sample }).layers));
  const from = side((c) => c.start < cut && clipEnd(c) >= cut);
  const to = side((c) => c.start <= cut && clipEnd(c) > cut);
  const p = (e.time - e.clip.start) / e.clip.duration;
  e.layers.push(...between(t.kind, p, t.direction, from, to, ctx.canvas, parseColor(ctx.project.settings.background)));
}

const kindProps = (kind: TransitionKind, from?: Partial<TransitionProps>): TransitionProps => ({
  strength: 0.5,
  direction: "left",
  ...from,
  kind,
  color: kind === from?.kind && from.color ? from.color : kind === "dip" ? BLACK : WHITE,
});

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
 * Its length at cut `t`: at most the room to the cuts either side, and not before the start; a whole number of frames
 * each side, as clip edges snap to frames and it must stay centred on the cut.
 */
function fit(project: Project, seconds: number, t: number, all: number[]): number {
  const frame = (TICKS_PER_SECOND * project.settings.fps.den) / project.settings.fps.num;
  const i = all.indexOf(t);
  const before = i > 0 ? t - all[i - 1]! : t;
  const after = i >= 0 && i < all.length - 1 ? all[i + 1]! - t : Infinity;
  const half = Math.min(secondsToTicks(seconds) / 2, t, before / 2, after / 2);
  return 2 * Math.max(1, Math.round(half / frame)) * frame;
}

interface Placement {
  t: number;
  props: TransitionProps;
  ticks: number;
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
    steps.push({ command: "clip.trim", args: { clip: there.clip.id, start: ticksToSeconds(p.t - p.ticks / 2), end: ticksToSeconds(p.t + p.ticks / 2) } });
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
    note: `${TRANSITION_INFO[params.kind].name} on ${pairs.length} more ${pairs.length === 1 ? "cut" : "cuts"}`,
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
export const transitions = defineFeature({
  id: "transitions",
  version: 1,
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
      if (TWO_SIDED.includes(p.kind)) return clipBetween(edge, e, p as ClipTransition, ctx);
      const use = clipTransition(edge, e, p as ClipTransition);
      if (use) (e.main.passes ??= []).push(use);
    },
    tune: { label: "Apply to All", title: "Put this transition on every other cut between two clips on this track", action: "edit.transitionToAll" },
  })),
  passes: [
    ...TRANSITION_KINDS.filter((k) => k !== "blur" && !TWO_SIDED.includes(k)).map((k) => ({ id: `transition-${k}`, wgsl, steps: [`fs_${k}`] })),
    { id: "transition-blur", wgsl, steps: ["fs_blur_h", "fs_blur_v"] },
  ],
  actions: [
    defineAction({
      id: "edit.addTransition",
      description:
        "Add a transition: zoom, whip, flash, shake, glitch, blur or dip, and select it. Without `clip`, at the cut nearest `time` (default the playhead) over the whole picture under its track, `duration` seconds (default the kind's own) centred on the cut; one already at that cut becomes this one (a cut is where one clip of media ends and the next on its track starts). With `clip`, on that clip's picture (not the clips linked to it), at its edge nearest `time`: going in at its start or out at its end, `duration` seconds from that edge (default half the kind's own); where that edge meets the next or previous clip on its track (a cut), that clip gets the other half, so the transition runs across the cut; one already on an edge becomes this one",
      args: z.strictObject({
        kind: z.enum(TRANSITION_KINDS),
        time: z.number().nonnegative().optional(),
        duration: z.number().positive().max(5).optional(),
        clip: z.string().optional(),
      }),
      resolve: ({ kind, time, duration, clip: id }, ctx) => {
        mainOnly(ctx);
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
            duration: Math.min(duration ?? was?.duration ?? TRANSITION_INFO[kind].seconds / 2, room),
            strength: was?.strength ?? 0.5,
            direction: was?.direction ?? "left",
            color: was?.kind === kind ? was.color : kind === "dip" ? BLACK : WHITE,
          };
          return {
            label: `Add ${TRANSITION_INFO[kind].name} Transition`,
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
        const props = kindProps(kind, there?.clip.props.transition as TransitionProps | undefined);
        const ticks = fit(ctx.project, duration ?? TRANSITION_INFO[kind].seconds, t, all);
        return {
          label: `Add ${TRANSITION_INFO[kind].name} Transition`,
          steps: place(ctx, [{ t, props, ticks }]),
          after: (r) => {
            const id = there?.clip.id ?? (r.at(-1) as string);
            return [{ command: "selection.set", args: { clips: [id], linked: false } }, { command: "inspector.tab", args: { tab: "transition" } }];
          },
        };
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
          note: `${TRANSITION_INFO[props.kind].name} on ${placements.length} more ${placements.length === 1 ? "cut" : "cuts"}`,
        };
      },
    }),
  ],
  evaluate: {
    clip(e, ctx) {
      const t = e.props.transition as TransitionProps | undefined;
      if (e.clip.type !== "transition" || !t || e.clip.duration <= 0) return;
      if (TWO_SIDED.includes(t.kind)) return pictureBetween(e, t, ctx);
      const p = (e.time - e.clip.start) / e.clip.duration;
      const [dx, dy] = DIRECTIONS[t.direction];
      const layer: BackdropLayer = {
        kind: "backdrop",
        size: [ctx.canvas.width, ctx.canvas.height],
        transform: IDENTITY,
        radius: [0, 0, 0, 0],
        invert: false,
        passes: [{ pass: `transition-${t.kind}`, params: [p, t.strength, dx, dy, ...t.color] }],
      };
      e.layers.push(layer);
      e.main = layer;
    },
  },
});
