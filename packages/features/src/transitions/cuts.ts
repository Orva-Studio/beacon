import { clipEnd, type Clip, type Project } from "@beacon/model";

/** A clip drawn from media, which is what a cut is between (a transition, a caption or a callout isn't). */
const isMedia = (c: Clip) => !!c.assetId;

/** Every time (ticks) where a clip of media ends and the next on its track starts there, on any track. */
export function cuts(project: Project): number[] {
  const at = new Set<number>();
  for (const t of project.tracks) {
    const media = t.clips.filter(isMedia);
    const starts = new Set(media.map((c) => c.start));
    for (const c of media) if (starts.has(clipEnd(c)) && clipEnd(c) > 0) at.add(clipEnd(c));
  }
  return [...at].sort((a, b) => a - b);
}

/** The cuts where every track cuts together (as Remove Silences leaves them): no media clip runs across them. */
export function sharedCuts(project: Project): number[] {
  const media = project.tracks.flatMap((t) => t.clips.filter(isMedia));
  return cuts(project).filter((t) => !media.some((c) => c.start < t && clipEnd(c) > t));
}

/** The cut nearest `ticks`, if there is one. */
export const nearestCut = (project: Project, ticks: number): number | undefined =>
  cuts(project).reduce<number | undefined>((a, b) => (a === undefined || Math.abs(b - ticks) < Math.abs(a - ticks) ? b : a), undefined);
