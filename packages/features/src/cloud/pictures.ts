import { ticksToSeconds, type Project } from "@beacon/model";

/**
 * The timeline as Beacon Cloud's zooms and transitions need it: the pictures on it in seconds, where one speaker fills
 * the frame, where it cuts, and the zooms and transitions there already. As beacon-cloud's worker/cloud-timeline.ts.
 */
export interface Span {
  start: number;
  end: number;
}

export const MOVE = 0.4; // seconds a zoom takes to go in, and to come out
export const NEAR = 1.5; // how far from the time asked for a cut still counts as the one meant
const CROWDED = 0.6; // a cut with another one this close has no room for a transition
export const EPS = 0.002;

interface Transform {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation?: number;
}
interface Picture extends Span {
  id: string;
  type: string;
  track: number;
  asset?: string;
  /** Its media's seconds at its start and end. */
  from: number;
  to: number;
  size?: [number, number];
  transform?: Transform;
  /** Moves on its picture; `at` is the timeline time each lands, by this clip. */
  moves: { id: string; end: number; at: number; scale?: number }[];
}
export interface Pictures {
  canvas: { width: number; height: number };
  clips: Picture[];
  length: number;
}

/** The pictures on the timeline in seconds, bottom track first. */
export function pictures(doc: Project): Pictures {
  const length = Math.max(0, ...doc.tracks.flatMap((t) => t.clips.map((c) => ticksToSeconds(c.start + c.duration))));
  const clips = doc.tracks.flatMap((t, track) =>
    t.hidden
      ? []
      : t.clips
          .filter((c) => c.type !== "audio")
          .map((c): Picture => {
            const start = ticksToSeconds(c.start);
            const from = ticksToSeconds(c.mediaStart ?? 0);
            const speed = c.speed ? c.speed.num / c.speed.den : 1;
            const media = c.assetId === undefined ? undefined : (doc.assets[c.assetId]?.derived.media as { streams?: { kind: string; width?: number; height?: number }[] } | undefined);
            const stream = media?.streams?.filter((s) => s.kind === "video")[(c.props.media as { stream?: number } | undefined)?.stream ?? 0];
            const transform = c.props.transform as Transform | undefined;
            return {
              id: c.id,
              type: c.type,
              track,
              start,
              end: ticksToSeconds(c.start + c.duration),
              from,
              to: from + ticksToSeconds(c.duration) * speed,
              ...(c.assetId === undefined ? {} : { asset: c.assetId }),
              ...(stream?.width !== undefined && stream.height !== undefined ? { size: [stream.width, stream.height] as [number, number] } : {}),
              ...(transform ? { transform } : {}),
              moves: c.animations
                .filter((a) => Object.keys(a.to).some((k) => k.startsWith("transform.")))
                .map((a) => ({ id: a.id, end: a.end, at: start + (ticksToSeconds(a.end) - from) / speed, ...(typeof a.to["transform.scaleX"] === "number" ? { scale: a.to["transform.scaleX"] } : {}) })),
            };
          }),
  );
  return { canvas: doc.settings, clips, length };
}

const on = (c: Span, t: number) => c.start <= t + EPS && c.end > t + EPS;
export const overlaps = (a: Span, b: Span) => a.start < b.end - EPS && a.end > b.start + EPS;
/** Drawn over the picture rather than being it. */
const OVER = new Set(["caption", "transition", "motion", "callout", "region"]);
const covers = (span: number, at: number, canvasSpan: number) => span / 2 - Math.abs(at) >= canvasSpan / 2 - 2;

type Speaker = Picture & { size: [number, number]; transform: Transform };

/** The speaker's clip at `t`, when it is all there is to see: upright, filling the canvas, no other picture with it. */
export function speaker({ canvas, clips }: Pictures, t: number): Speaker | undefined {
  const top = clips.findLast((c) => on(c, t) && !OVER.has(c.type));
  if (!top || (top.type !== "video" && top.type !== "camera") || !top.size || !top.transform) return undefined;
  const { x, y, scaleX, scaleY, rotation = 0 } = top.transform;
  if (rotation !== 0 || scaleX <= 0 || Math.abs(scaleX - scaleY) > 1e-6) return undefined;
  return covers(top.size[0] * scaleX, x, canvas.width) && covers(top.size[1] * scaleY, y, canvas.height) ? (top as Speaker) : undefined;
}

/** The speaker's clips from `start` on without a break, as far as `end`: one zoom can hold across them. */
export function stretch(line: Pictures, start: number, end: number): Speaker[] {
  const out: Speaker[] = [];
  for (let t = start; t < end - EPS; ) {
    const clip = speaker(line, t);
    const last = out.at(-1);
    const follows = !last || (clip !== undefined && clip.track === last.track && clip.asset === last.asset && clip.from >= last.to - EPS && clip.transform.scaleX === last.transform.scaleX);
    if (!clip || !follows) break;
    out.push(clip);
    t = clip.end;
  }
  return out;
}

/** Where the picture cuts with room for a transition: no other picture runs across it, and the shots aren't slivers. */
export function cutsOf({ clips }: Pictures): number[] {
  const media = clips.filter((c) => c.asset !== undefined && !OVER.has(c.type));
  const ends = media.filter((c) => media.some((n) => n.track === c.track && Math.abs(n.start - c.end) < EPS)).map((c) => c.end);
  const all = [...new Set(ends.map((t) => Math.round(t * 1000) / 1000))].toSorted((a, b) => a - b);
  return all.filter((t, i) => t - (all[i - 1] ?? -Infinity) >= CROWDED && (all[i + 1] ?? Infinity) - t >= CROWDED && !media.some((c) => c.start < t - EPS && c.end > t + EPS));
}
export const nearest = (cuts: number[], t: number) => cuts.filter((c) => Math.abs(c - t) <= NEAR).toSorted((a, b) => Math.abs(a - t) - Math.abs(b - t))[0];
export const transitionsOn = (line: Pictures) => line.clips.filter((c) => c.type === "transition");

type Zoom = Span & { ids: { clip: string; id: string }[] };
/** The zooms there now: from a move in, to the next move back to the clip's own size. */
export function zoomsOn({ clips }: Pictures): Zoom[] {
  const out: Zoom[] = [];
  const keyed = new Map<string, Picture[]>();
  for (const c of clips) if (c.moves.length > 0) keyed.set(`${c.track} ${c.asset}`, [...(keyed.get(`${c.track} ${c.asset}`) ?? []), c]);
  for (const pieces of keyed.values()) {
    // Pieces a zoom holds across each carry its move in; it is seen on the one it lands in.
    const seen = pieces.flatMap((c) => c.moves.filter((m) => m.at > c.start - EPS && m.at <= c.end + EPS).map((m) => ({ ...m, up: (m.scale ?? 0) > (c.transform?.scaleX ?? 0) * 1.01 }))).toSorted((a, b) => a.at - b.at);
    for (const [i, m] of seen.entries()) {
      if (!m.up) continue;
      const back = seen.slice(i + 1).find((n) => !n.up);
      const ends = new Set([m.end, ...(back ? [back.end] : [])]);
      out.push({ start: m.at - MOVE, end: back?.at ?? Math.max(...pieces.map((c) => c.end)), ids: pieces.flatMap((c) => c.moves.filter((n) => ends.has(n.end)).map((n) => ({ clip: c.id, id: n.id }))) });
    }
  }
  return out.toSorted((a, b) => a.start - b.start);
}
