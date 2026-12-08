import { secondsToTicks, snapOffset, snapTargets, ticksToSeconds, type Clip, type Track } from "@beacon/model";
import { nearestCut, transitionEdge, transitionPartner } from "@beacon/features/ui";
import { takes, type PanelItem } from "../drop";
import { arrowHalfHeight, clipBox, shownSpan, EDGE, headerIcons, rowAt, RULER, COMMENTS_TOP, SECTION_EDGE, SNAP, TRACKS_TOP, volumeY } from "../timeline-layout";
import { arrows, stretched, transitionSpan, volumeAt, volumePoints } from "../timeline-draw";
import type { TimelineContext } from "./context";

export type TimelineHits = ReturnType<typeof timelineHits>;

/** Where things are on the timeline canvas for this render: times and points, and what is under the pointer. */
export function timelineHits({ canvas, latest, size, snapLine, HEADER, TRACK, TOP, tracks, clipTypes }: TimelineContext) {
  /** The time under `clientX`; `before0` lets it go before the timeline's start (a frame held before a clip at 0, room made for it). */
  const timeAt = (clientX: number, before0 = false) => {
    const r = canvas.current!.getBoundingClientRect();
    const { start, end } = latest.current.session.timeline;
    const t = start + ((clientX - r.left - HEADER) / Math.max(1, r.width - HEADER)) * (end - start);
    return before0 ? t : Math.max(0, t);
  };

  /** Empty time just before `at` (seconds) on the tracks a Shift-drag moves: `track`, or every unlocked one. */
  const roomBefore = (at: number, track?: string) => {
    let last = 0;
    for (const t of latest.current.project.tracks) {
      if (track ? t.id !== track : t.locked) continue;
      for (const c of t.clips) if (ticksToSeconds(c.start) < at) last = Math.max(last, Math.min(at, ticksToSeconds(c.start + c.duration)));
    }
    return Math.max(0, at - last);
  };

  /**
   * Where the next clips start after `at` (on every unlocked track, or `track`), when nothing is going at `at` itself:
   * the gap a ⇧-drag left from there closes when there is no room before it. Undefined with no gap.
   */
  const gapEnd = (at: number, track?: string) => {
    // The playhead is kept to the millisecond, a clip's edge isn't: a few milliseconds either way are the same place.
    const near = 0.005;
    let next = Infinity;
    for (const t of latest.current.project.tracks) {
      if (track ? t.id !== track : t.locked) continue;
      for (const c of t.clips) {
        const [a, b] = [ticksToSeconds(c.start), ticksToSeconds(c.start + c.duration)];
        if (a < at - near && b > at + near) return undefined;
        if (a >= at - near) next = Math.min(next, a);
      }
    }
    return Number.isFinite(next) && next - at > near ? next : undefined;
  };

  /** Seconds per screen point. */
  const spp = () => {
    const { start, end } = latest.current.session.timeline;
    return (end - start) / Math.max(1, size.current.w - HEADER);
  };

  const xOf = (t: number) => {
    const { start } = latest.current.session.timeline;
    return HEADER + (t - start) / spp();
  };

  /** Where `clip` on `t` is drawn, in seconds: at least `MIN_CLIP` wide where there is room. */
  const shown = (t: Track, clip: Clip) =>
    shownSpan(ticksToSeconds(clip.start), ticksToSeconds(clip.start + clip.duration), t.clips.filter((c) => c !== clip).map((c) => [ticksToSeconds(c.start), ticksToSeconds(c.start + c.duration)] as const), spp());

  const clipAt = (clientX: number, clientY: number): Clip | undefined => {
    const r = canvas.current!.getBoundingClientRect();
    const i = rowAt(clientY - r.top, TRACK, tracks.length, TOP);
    const t = i === undefined ? undefined : tracks[i];
    // A locked track's clips can't be picked, moved, trimmed or opened: the pointer sees empty time there.
    if (!t || t.locked) return undefined;
    const time = timeAt(clientX);
    return t.clips.find((c) => {
      const [a, b] = shown(t, c);
      return a <= time && time < b;
    });
  };

  /** The clip a panel item dropped at a point would go on: one that takes it, on an unlocked track. */
  const dropHit = (clientX: number, clientY: number, item: PanelItem) => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r || clientX < r.left + HEADER || clientX > r.right || clientY > r.bottom) return undefined;
    const row = rowUnder(clientY - r.top);
    const clip = row === undefined || tracks[row]!.locked ? undefined : clipAt(clientX, clientY);
    return clip && takes(item, clipTypes[clip.type]) ? { clip, row: row!, time: timeAt(clientX) } : undefined;
  };
  /** Where Media Bin media dropped at a point would go: its start at the pointer on that track (none: new tracks), refused over other media. */
  const mediaHit = (clientX: number, clientY: number, seconds: number) => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r || latest.current.session.group || clientX < r.left + HEADER || clientX > r.right || clientY < r.top + RULER || clientY > r.bottom) return undefined;
    const row = rowUnder(clientY - r.top);
    const time = timeAt(clientX);
    const t = row === undefined ? undefined : tracks[row]!;
    const [a, b] = [secondsToTicks(time), secondsToTicks(time + seconds)];
    const bad = !!t && (t.locked || (!t.magnetic && t.clips.some((c) => c.start < b && c.start + c.duration > a)));
    return { row, track: t?.id, time, bad };
  };

  /** For a transition dragged over the timeline: the cut nearest the pointer, in seconds. */
  const cutHit = (clientX: number, clientY: number) => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r || latest.current.session.group || clientX < r.left + HEADER || clientX > r.right || clientY < r.top || clientY > r.bottom) return undefined;
    const t = nearestCut(latest.current.project, secondsToTicks(timeAt(clientX)));
    return t === undefined ? undefined : { time: ticksToSeconds(t) };
  };

  /** The track row under a point (display order: top first), if any. */
  const rowUnder = (y: number) => rowAt(y, TRACK, tracks.length, TOP);

  /** The header icon under a point: mute, lock and eye, and on tall tracks the magnet (see the drawing). */
  const headerIcon = (x: number, y: number, i: number): "eye" | "magnet" | "lock" | "mute" | undefined => {
    const icons = headerIcons(i, TRACK, HEADER, TOP);
    const near = ([ix, iy]: [number, number]) => Math.abs(x - ix) <= 9 && Math.abs(y - iy) <= 8;
    if (near(icons.eye)) return "eye";
    if (near(icons.lock)) return "lock";
    if (near(icons.mute)) return "mute";
    if (icons.magnet && near(icons.magnet)) return "magnet";
    return undefined;
  };

  /** An animation arrow under the pointer (anywhere across its head's height), and which part: its start or end (to change its length) or its body (to move it). */
  const arrowAt = (clientX: number, clientY: number) => {
    const r = canvas.current!.getBoundingClientRect();
    const [px, py] = [clientX - r.left, clientY - r.top];
    const i = rowUnder(py);
    if (i === undefined || tracks[i]!.locked) return undefined;
    const box = clipBox(i, TRACK, TOP);
    const ay = box.y + box.h / 2;
    for (const clip of tracks[i]!.clips) {
      // Only the part of an arrow inside its clip is drawn, so only that part is grabbed.
      const [cx0, cx1] = [xOf(ticksToSeconds(clip.start)), xOf(ticksToSeconds(clip.start + clip.duration))];
      if (px < cx0 || px > cx1) continue;
      for (const { anim, a, b } of arrows(clip)) {
        const [xa, xb] = [xOf(a), xOf(b)];
        if (px < xa - 6 || px > xb + 6) continue;
        if (Math.abs(py - ay) > Math.max(6, arrowHalfHeight(xa, xb, px, TRACK - 6) + 2)) continue;
        const grab = Math.max(6, arrowHalfHeight(xa, xb, px, TRACK - 6));
        const part: "start" | "end" | "body" = Math.abs(px - xa) <= grab ? "start" : Math.abs(px - xb) <= grab ? "end" : "body";
        return { clip, anim, a, b, part };
      }
    }
    return undefined;
  };

  /** On a selected audio clip: the volume point under the pointer (its index), or the line itself. */
  const volumeHit = (clip: Clip, clientX: number, clientY: number): { index: number | null } | undefined => {
    const { session } = latest.current;
    if (!session.selection.includes(clip.id) || !clipTypes[clip.type]?.includes("audio")) return undefined;
    const r = canvas.current!.getBoundingClientRect();
    const [px, py] = [clientX - r.left, clientY - r.top];
    const i = rowUnder(py)!;
    const vy = (v: number) => volumeY(i, TRACK, v, TOP);
    // Points beyond the clip's edges aren't drawn, so they aren't grabbed either.
    const [cs, ce] = [ticksToSeconds(clip.start), ticksToSeconds(clip.start + clip.duration)];
    // Where the drawing puts them: stretched across the clip as drawn.
    const track = tracks[i]!;
    const [sa, sb] = shown(track, clip);
    const pts = volumePoints(clip);
    const index = pts.findIndex((p) => p.time >= cs && p.time <= ce && Math.hypot(xOf(stretched(p.time, cs, ce, sa, sb)) - px, vy(p.value) - py) <= 6);
    if (index >= 0) return { index };
    const at = stretched(timeAt(clientX), sa, sb, cs, ce);
    return Math.abs(vy(volumeAt(clip, at)) - py) <= 4 ? { index: null } : undefined;
  };

  /** The edge of `clip` under the pointer, if it is wide enough to have grabbable edges. */
  const edgeAt = (clip: Clip, clientX: number): "start" | "end" | undefined => {
    const r = canvas.current!.getBoundingClientRect();
    const px = clientX - r.left;
    const a = xOf(ticksToSeconds(clip.start));
    const b = xOf(ticksToSeconds(clip.start + clip.duration));
    if (b - a < 3 * EDGE) return undefined;
    if (px - a <= EDGE) return "start";
    if (b - px <= EDGE) return "end";
    return undefined;
  };

  /**
   * A clip transition's block under the pointer, and which part: its inner edge (dragged for its length) or its body.
   * The clip's own outer edge stays the clip's, for trimming.
   */
  const transitionAt = (clientX: number, clientY: number) => {
    const r = canvas.current!.getBoundingClientRect();
    const [px, py] = [clientX - r.left, clientY - r.top];
    const i = rowUnder(py);
    if (i === undefined || tracks[i]!.locked) return undefined;
    for (const clip of tracks[i]!.clips) {
      if (edgeAt(clip, clientX)) continue;
      const [cs, ce] = [ticksToSeconds(clip.start), ticksToSeconds(clip.start + clip.duration)];
      const [sa, sb] = shown(tracks[i]!, clip);
      for (const fx of clip.effects) {
        const span = transitionSpan(clip, fx);
        if (!span) continue;
        const edge = transitionEdge(fx.type)!;
        const [xa, xb] = span.map((t) => xOf(stretched(t, cs, ce, sa, sb))) as [number, number];
        // Drawn at least 10 points wide, from its edge.
        const [lo, hi] = xb - xa < 10 ? (edge === "start" ? [xa, xa + 10] : [xb - 10, xb]) : [xa, xb];
        if (px < lo - 3 || px > hi + 3) continue;
        const inner = edge === "start" ? hi : lo;
        const partner = transitionPartner(tracks, clip, fx);
        const max = Math.min(ce - cs, partner ? ticksToSeconds(partner.clip.duration) : Infinity);
        return { clip, fx, partner, edge, part: Math.abs(px - inner) <= 5 ? ("edge" as const) : ("body" as const), seconds: span[1] - span[0], max };
      }
    }
    return undefined;
  };

  /**
   * The section under `x` on the band, and which part: an edge within `SECTION_EDGE` points, else its body. The one
   * the pointer is over comes first, so where two touch, each side of the join is its own section's edge (a press just
   * right of it took the left one's end).
   */
  const sectionAt = (x: number) => {
    const spans = latest.current.project.sections.map((s) => ({ s, a: xOf(ticksToSeconds(s.start)), b: xOf(ticksToSeconds(s.end)) }));
    const hit = spans.find(({ a, b }) => x >= a && x < b) ?? spans.find(({ a, b }) => x >= a - SECTION_EDGE && x <= b + SECTION_EDGE);
    if (!hit) return undefined;
    const { s, a, b } = hit;
    const part: "start" | "end" | "body" = Math.abs(x - a) <= SECTION_EDGE && b - a > SECTION_EDGE * 2 ? "start" : Math.abs(x - b) <= SECTION_EDGE ? "end" : x < a ? "start" : "body";
    return { section: s, part };
  };

  /**
   * The comment under (`x`, `y`) in the Comments lane, and which part: a pin at a moment first (drawn over the bars),
   * then the shortest bar under the pointer, by an edge within `SECTION_EDGE` points or its body.
   */
  const commentAt = (x: number, y: number) => {
    if (x <= HEADER - 6 || y < COMMENTS_TOP || y >= TRACKS_TOP) return undefined;
    const all = latest.current.project.comments;
    const pin = all.filter((c) => c.end === undefined).find((c) => Math.abs(xOf(ticksToSeconds(c.start)) - x) <= 6);
    if (pin) return { comment: pin, part: "body" as const };
    const bars = (pad: number) =>
      all.filter((c) => c.end !== undefined && x >= xOf(ticksToSeconds(c.start)) - pad && x < xOf(ticksToSeconds(c.end)) + pad).sort((p, q) => p.end! - p.start - (q.end! - q.start));
    // Under the pointer first, as with sections: where two touch, each side of the join is its own bar's edge.
    const bar = bars(0)[0] ?? bars(SECTION_EDGE)[0];
    if (!bar) return undefined;
    const [a, b] = [xOf(ticksToSeconds(bar.start)), xOf(ticksToSeconds(bar.end!))];
    const part: "start" | "end" | "body" = Math.abs(x - a) <= SECTION_EDGE && b - a > SECTION_EDGE * 2 ? "start" : Math.abs(x - b) <= SECTION_EDGE ? "end" : x < a ? "start" : "body";
    return { comment: bar, part };
  };

  /** Snaps `edges` (seconds) by the smallest shift onto a snap target, unless snapping is off or Control is held. */
  const snapped = (edges: number[], exclude: Set<string>, ctrl: boolean): number => {
    const { project, session } = latest.current;
    snapLine.current = undefined;
    if (!session.snapping || ctrl) return 0;
    const targets = snapTargets(project, {
      playhead: secondsToTicks(session.playhead),
      range: session.range ? [secondsToTicks(session.range.in), secondsToTicks(session.range.out)] : undefined,
      exclude,
    }).map(ticksToSeconds);
    const by = snapOffset(edges, targets, SNAP * spp());
    if (by !== undefined) snapLine.current = targets.find((t) => edges.some((e) => Math.abs(e + by - t) < 1e-9));
    return by ?? 0;
  };

  const pointer = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  return { timeAt, roomBefore, gapEnd, spp, xOf, shown, clipAt, dropHit, mediaHit, cutHit, rowUnder, headerIcon, arrowAt, volumeHit, edgeAt, transitionAt, sectionAt, commentAt, snapped, pointer };
}
