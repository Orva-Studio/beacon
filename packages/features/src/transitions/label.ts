import type { Clip } from "@beacon/model";

const NAMES: Record<string, string> = { zoom: "Zoom", whip: "Whip", flash: "Flash", shake: "Shake", glitch: "Glitch", blur: "Blur", dip: "Dip" };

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
