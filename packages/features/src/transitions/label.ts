import { clipEnd, type Clip, type EffectInstance, type Track } from "@beacon/model";

const NAMES: Record<string, string> = { zoom: "Zoom", whip: "Whip", flash: "Flash", shake: "Shake", glitch: "Glitch", blur: "Blur", dip: "Dip", crossfade: "Crossfade", slide: "Slide", push: "Push", wipe: "Wipe" };

/** The effects that are a transition on a clip's start or end (drawn as a block at that edge on the timeline). */
export const CLIP_TRANSITIONS = { start: "transition-in", end: "transition-out" } as const;

/** Which edge of its clip an effect of this type is a transition on, if it is one. */
export const transitionEdge = (type: string): "start" | "end" | undefined =>
  type === CLIP_TRANSITIONS.start ? "start" : type === CLIP_TRANSITIONS.end ? "end" : undefined;

/** A transition's name on the timeline: its kind. */
export function transitionLabel(clip: Clip): string | undefined {
  if (clip.type !== "transition") return undefined;
  const kind = (clip.props.transition as { kind?: string } | undefined)?.kind;
  return kind ? NAMES[kind] : "Transition";
}

/** The clip across `clip`'s edge on its track: the one starting where it ends, or ending where it starts. */
export function across(tracks: Track[], clip: Clip, edge: "start" | "end"): Clip | undefined {
  const track = tracks.find((t) => t.clips.some((c) => c.id === clip.id));
  return track?.clips.find((c) => c.id !== clip.id && (edge === "end" ? c.start === clipEnd(clip) : clipEnd(c) === clip.start));
}

/**
 * A clip transition's other half, when it has one: the opposite edge's transition on the clip across the cut (an
 * Out at one clip's end and an In at the next one's start are one transition, sized and set together).
 */
export function transitionPartner(tracks: Track[], clip: Clip, fx: EffectInstance): { clip: Clip; fx: EffectInstance } | undefined {
  const edge = transitionEdge(fx.type);
  if (!edge) return undefined;
  const other = across(tracks, clip, edge);
  const twin = other?.effects.find((e) => e.type === CLIP_TRANSITIONS[edge === "start" ? "end" : "start"]);
  return other && twin ? { clip: other, fx: twin } : undefined;
}
