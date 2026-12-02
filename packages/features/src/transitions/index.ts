import { z } from "zod";
import {
  clipEnd,
  defineAction,
  defineFeature,
  IDENTITY,
  RgbaSchema,
  secondsToTicks,
  TICKS_PER_SECOND,
  ticksToSeconds,
  type ActionContext,
  type ActionStep,
  type BackdropLayer,
  type Clip,
  type Project,
  type RGBA,
  type Track,
} from "@beacon/model";
import { cuts, nearestCut, sharedCuts } from "./cuts";
import { across, CLIP_TRANSITIONS } from "./label";
import wgsl from "./transitions.wgsl" with { type: "text" };

export { cuts, nearestCut, sharedCuts, CLIP_TRANSITIONS };

export const TRANSITION_KINDS = ["zoom", "whip", "flash", "shake", "glitch", "blur", "dip"] as const;
export type TransitionKind = (typeof TRANSITION_KINDS)[number];

/** The panel's tiles: name, tooltip, and the length it starts with (short-form ones short, Dip slower). */
export const TRANSITION_INFO: Record<TransitionKind, { name: string; title: string; seconds: number }> = {
  zoom: { name: "Zoom", title: "Punch in to the cut with a radial blur, landing zoomed", seconds: 0.4 },
  whip: { name: "Whip", title: "Slide out with motion blur, the next shot sliding in after it", seconds: 0.3 },
  flash: { name: "Flash", title: "A burst of white at the cut", seconds: 0.3 },
  shake: { name: "Shake", title: "An impact: the frame jolts at the cut", seconds: 0.3 },
  glitch: { name: "Glitch", title: "Torn bands, split colours and scan lines for a few frames", seconds: 0.25 },
  blur: { name: "Blur", title: "Out of focus into the cut, back into focus after it", seconds: 0.4 },
  dip: { name: "Dip", title: "Down to black and up again", seconds: 0.6 },
};

const DIRECTIONS = { left: [1, 0], right: [-1, 0], up: [0, 1], down: [0, -1] } as const;

const WHITE: RGBA = [1, 1, 1, 1];
const BLACK: RGBA = [0, 0, 0, 1];

const transitionSchema = z.strictObject({
  kind: z.enum(TRANSITION_KINDS),
  /** 0–1: how far it zooms, how hard it shakes, how bright the flash. */
  strength: z.number().min(0).max(1),
  /** Where a whip throws the picture. */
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
  strength: z.number().min(0).max(1).meta({ percent: true }),
  direction: z.enum(["left", "right", "up", "down"]).meta({ when: { kind: "whip" } }),
  color: RgbaSchema.meta({ when: { kind: ["flash", "dip"] } }),
});
type ClipTransition = z.infer<typeof clipTransitionSchema>;

/**
 * The clip transition's pass at this frame, or none outside it: the "in" half of the cut's shaders over the clip's
 * first `duration` seconds, the "out" half over its last.
 */
function clipTransition(edge: "start" | "end", e: { clip: Clip; time: number }, p: ClipTransition) {
  const length = Math.min(secondsToTicks(p.duration), e.clip.duration);
  const t = e.time - e.clip.start;
  const into = edge === "start" ? t / length : (t - (e.clip.duration - length)) / length;
  if (length <= 0 || into < 0 || into >= 1) return undefined;
  const [dx, dy] = DIRECTIONS[p.direction];
  return { pass: `transition-${p.kind}`, params: [edge === "start" ? 0.5 + into / 2 : into / 2, p.strength, dx, dy, ...p.color] };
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
    apply(e: { clip: Clip; time: number; main: { passes?: { pass: string; params: number[] }[] } }, p: Record<string, any>) {
      const use = clipTransition(edge, e, p as ClipTransition);
      if (use) (e.main.passes ??= []).push(use);
    },
  })),
  passes: [
    ...TRANSITION_KINDS.filter((k) => k !== "blur").map((k) => ({ id: `transition-${k}`, wgsl, steps: [`fs_${k}`] })),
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
        "Apply to All: put a transition like `clip` (default the selected one), its kind, settings and length, on every cut where all tracks cut together (as Remove Silences leaves them), replacing the transitions there; cuts on only one track are left",
      args: z.strictObject({ clip: z.string().optional() }),
      resolve: ({ clip }, ctx) => {
        mainOnly(ctx);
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
