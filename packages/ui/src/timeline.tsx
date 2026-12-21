import { useEffect, useRef, useState } from "react";
import { ticksToSeconds, trackName, type Clip, type Project, type Session } from "@beacon/model";
import { CommentEditor } from "./comment-editor";
import { acceptFiles, addDropTarget, type DropTarget } from "./drop";
import type { DroppedFile } from "./rpc";
import { RenameField } from "./controls";
import { headerWidth, maxTop, rowTop, TRACKS_TOP } from "./timeline-layout";
import { clock } from "./time";
import { SectionNamer } from "./section-namer";
import { replica, useView } from "./store";
import { claimedComments } from "./send-to-ai";
import { clipLabel, drawTimeline, keepImages, timelineView, type Drag, type TimelineMark } from "./timeline-draw";
import { timelineClicks } from "./timeline/clicks";
import type { TimelineContext } from "./timeline/context";
import { timelineDrag } from "./timeline/drag";
import { timelineHits } from "./timeline/hit-test";
import { useTimelineKeys } from "./timeline/use-timeline-keys";

interface Props {
  project: Project;
  session: Session;
  waveforms: Record<string, Record<number, number[]>>;
  thumbs: Record<string, string>;
  clipTypes: Record<string, string[]>;
  /** Clip type → the prop group holding its own tracks. */
  nested: Record<string, string>;
  run: (command: string, args?: unknown, label?: string, coalesce?: string) => void;
  /** The right-click menu for a clip, shown natively by the main process. */
  menu: (clip: string) => void;
  /** A track's menu (Insert Track, Rename…, Lock…), or with null the track options under ⌄. */
  trackMenu: (track: string | null) => void;
  sectionMenu: (section: string) => void;
  commentMenu: (comment: string) => void;
  /** Files dragged in from Finder, dropped at a time (and on a track). */
  dropFiles: (files: DroppedFile[], at: { time: number; track?: string }) => void;
  /** Spans marked across the tracks while something is reviewed (Remove Silences: every one red, the selected outlined). */
  marks?: TimelineMark[];
  /** A click on a mark (not by the playhead): Remove Silences flips it, or with ⌥ goes to it. */
  markClick?: (mark: TimelineMark, alt: boolean, shift: boolean, meta: boolean) => void;
}

export function Timeline({ project: full, session, waveforms, thumbs, clipTypes, nested, run, menu, trackMenu, sectionMenu, commentMenu, dropFiles, marks, markClick }: Props) {
  const { project } = timelineView(full, session, nested);
  const HEADER = headerWidth(project.tracks);
  const label = (clip: Clip) => clipLabel(project, clip, nested, clipTypes[clip.type]);
  const renaming = useView((s) => s.renaming);
  const reveal = useView((s) => s.reveal);
  const renamingClip = useView((s) => s.renamingClip);
  const dragging = useView((s) => s.dragging);
  const pickedSection = useView((s) => s.section);
  const namingSection = useView((s) => s.namingSection);
  const pickedComment = useView((s) => s.comment);
  const claimed = useView(claimedComments);
  const editingComment = useView((s) => s.editingComment);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const size = useRef({ w: 0, h: 0 });
  const dragState = useRef<Drag | null>(null);
  /** The clip clicked last (not ⇧-clicked): a ⇧-click selects the run from it. */
  const anchor = useRef<string | null>(null);
  /**
   * A move or trim just released, drawn as it was dropped until the edit's patch arrives: drawing the document as
   * it still is showed the clip back where it started for a few frames.
   */
  const settling = useRef<{ drag: Drag; timer: ReturnType<typeof setTimeout> } | null>(null);
  /** Where the dragged edge last snapped (seconds), drawn as a line while the drag lasts. */
  const snapLine = useRef<number | undefined>(undefined);
  /** The animation diamond last clicked (drawn red while its animation is selected). */
  const pickedDiamond = useRef<{ anim: string; part: "start" | "end" } | undefined>(undefined);
  // Selecting another animation, or none, from anywhere (Properties, undo) forgets it.
  useEffect(() => {
    if (pickedDiamond.current?.anim !== session.animation?.id) pickedDiamond.current = undefined;
  }, [session.animation?.id]);
  const pending = useRef(0);
  const edge = useRef({ x: 0, raf: 0 });
  const latest = useRef({ project, session, waveforms, thumbs, dragging, marks, section: pickedSection, naming: namingSection, comment: pickedComment, editing: editingComment, claimed });
  useEffect(() => keepImages(full, thumbs), [full, thumbs]);
  const staticLayer = useRef<{ canvas?: HTMLCanvasElement; key: unknown[] }>({ key: [] });
  /** Counts thumbnails decoded, so the cached layer is redrawn with them. */
  const loaded = useRef(0);
  /** When each clip last had an effect added, for its badge's flash. */
  const flashes = useRef(new Map<string, number>());
  const effectCounts = useRef<Map<string, number> | null>(null);
  latest.current = { project, session, waveforms, thumbs, dragging, marks, section: pickedSection, naming: namingSection, comment: pickedComment, editing: editingComment, claimed };

  const tracks = [...project.tracks].reverse();
  const TRACK = session.timeline.trackHeight;
  // Rendered again on a resize, so hit testing reads the same clamped offset as drawing.
  const [, setBoxHeight] = useState(0);
  const TOP = Math.min(session.timeline.top ?? 0, maxTop(tracks.length, TRACK, size.current.h));
  // An offset past the tracks (some removed, the window grown) is let go, so tracks added later don't scroll to it.
  useEffect(() => {
    if (size.current.h && (session.timeline.top ?? 0) > TOP) run("timeline.scroll", { top: TOP });
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- on [session.timeline.top, TOP] alone
  }, [session.timeline.top, TOP]);

  // Reveal in Timeline: the selected clip nearest what is shown comes into sight, if it isn't already; the zoom stays.
  useEffect(() => {
    if (!reveal) return;
    replica.reveal(false);
    const { start, end } = session.timeline;
    const away = (c: Clip) => Math.max(0, ticksToSeconds(c.start) - end, start - ticksToSeconds(c.start + c.duration));
    const [first] = tracks.flatMap((t, row) => t.clips.filter((c) => session.selection.includes(c.id)).map((c) => ({ c, row }))).sort((a, b) => away(a.c) - away(b.c));
    if (!first) return;
    const y = first.row * TRACK;
    const room = size.current.h - TRACKS_TOP;
    const top = y < TOP || y + TRACK > TOP + room ? Math.min(maxTop(tracks.length, TRACK, size.current.h), Math.max(0, y - (room - TRACK) / 2)) : undefined;
    const from = away(first.c) > 0 ? Math.max(0, ticksToSeconds(first.c.start) - (end - start) * 0.1) : undefined;
    if (top !== undefined || from !== undefined) run("timeline.scroll", { ...(from === undefined ? {} : { start: from }), ...(top === undefined ? {} : { top }) });
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, when asked
  }, [reveal]);

  const draw = () =>
    drawTimeline({ canvas, latest, size, staticLayer, dragState, settling, snapLine, pickedDiamond, loaded, flashes, HEADER, nested, clipTypes, label, redraw: () => drawRef.current(), dropHit: hits.dropHit, mediaHit: hits.mediaHit, cutHit: hits.cutHit });

  useEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      size.current = { w: r.width, h: r.height };
      setBoxHeight(r.height);
      const c = canvas.current!;
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      c.style.width = `${r.width}px`;
      c.style.height = `${r.height}px`;
      drawRef.current();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Before the draw below: the document now has the released edit (or another change), so its preview goes.
  useEffect(() => {
    if (!settling.current) return;
    clearTimeout(settling.current.timer);
    settling.current = null;
  }, [project]);
  useEffect(draw);
  // Callbacks registered once (the resize observer, thumbnail loads) must draw with the latest render's data.
  const drawRef = useRef(draw);
  drawRef.current = draw;

  // An effect added to a clip flashes its fx badge, redrawn each frame until it fades.
  useEffect(() => {
    const counts = new Map(project.tracks.flatMap((t) => t.clips.map((c) => [c.id, c.effects.length] as const)));
    const before = effectCounts.current;
    effectCounts.current = counts;
    if (!before) return;
    const grew = [...counts].filter(([id, n]) => n > (before.get(id) ?? 0)).map(([id]) => id);
    if (!grew.length) return;
    for (const id of grew) flashes.current.set(id, performance.now());
    let frame = 0;
    const tick = () => {
      drawRef.current();
      if (flashes.current.size) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [project]);

  useTimelineKeys(dragState, snapLine, drawRef);

  // A press anywhere off the timeline (the canvas, a panel) lets a picked section or comment go, so ⌫ is for what was pressed.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (e.target === canvas.current) return;
      replica.section(undefined);
      replica.comment(undefined);
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, []);

  const context: TimelineContext = { canvas, latest, size, dragState, settling, snapLine, pickedDiamond, anchor, pending, edge, drawRef, HEADER, TRACK, TOP, tracks, clipTypes, run };
  const hits = timelineHits(context);
  const dropRef = useRef<DropTarget>(undefined);
  dropRef.current = (cx, cy, item) => {
    if (item.cut) return ((h) => (h ? { clip: h.clip.id, time: h.time } : hits.cutHit(cx, cy)))(hits.dropHit(cx, cy, item));
    if (item.media) return ((h) => (h && !h.bad ? { time: h.time, ...(h.track ? { track: h.track } : {}) } : undefined))(hits.mediaHit(cx, cy, item.media.seconds));
    return ((h) => h && { clip: h.clip.id, time: h.time })(hits.dropHit(cx, cy, item));
  };
  useEffect(() => addDropTarget((...a) => dropRef.current!(...a)), []);

  const [tip, setTip] = useState<{ id: string; text: string; x: number }>();
  const hoverComment = (m: typeof tip) => setTip((was) => (was?.id === m?.id && was?.x === m?.x && was?.text === m?.text ? was : m));
  const { onPointerDown, onPointerMove, finish } = timelineDrag({ ...context, draw }, hits, { trackMenu, markClick, commentHover: hoverComment });
  const clicks = timelineClicks(context, hits, { menu, trackMenu, sectionMenu, commentMenu, dropFiles });

  return (
    <div ref={box} className="relative min-h-0 flex-1 overflow-hidden">
      <canvas
        ref={canvas}
        data-timeline
        className="absolute inset-0"
        onDragOver={acceptFiles}
        onDrop={clicks.onDrop}
        onPointerDown={(e) => (setTip(undefined), onPointerDown(e))}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setTip(undefined)}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={(e) => dragState.current && finish(e)}
        onDoubleClick={clicks.onDoubleClick}
        onContextMenu={clicks.onContextMenu}
        onWheel={clicks.onWheel}
      />
      {tip && !editingComment && (
        <div
          className="pointer-events-none absolute z-20 max-w-80 rounded-md border border-divider bg-panel px-2 py-1 text-label break-words whitespace-pre-wrap text-text-strong shadow-xl"
          style={{ left: Math.max(4, Math.min(tip.x - 8, size.current.w - 330)), top: TRACKS_TOP + 2 }}
          data-comment-tip
        >
          {tip.text}
        </div>
      )}
      {editingComment &&
        ((c) =>
          (c || !editingComment.id) && (
            <CommentEditor
              key={editingComment.id ?? `${editingComment.start}`}
              value={c?.text ?? ""}
              {...(!c && editingComment.text ? { opening: editingComment.text } : {})}
              where={((a, b) => (b === undefined ? `at ${clock(a)}` : `${clock(a)}–${clock(b)}`))(c ? ticksToSeconds(c.start) : editingComment.start, c ? (c.end === undefined ? undefined : ticksToSeconds(c.end)) : editingComment.end)}
              style={{ left: Math.min(Math.max(HEADER, hits.xOf(editingComment.start) - 8), Math.max(HEADER, size.current.w - 296)), top: TRACKS_TOP + 2, maxHeight: Math.max(120, size.current.h - TRACKS_TOP - 8) }}
              onDone={(text) => {
                replica.editComment(undefined);
                if (text === null) return draw();
                if (!c) return text ? run("comment.add", { start: editingComment.start, ...(editingComment.end !== undefined ? { end: editingComment.end } : {}), text }, "Add Comment") : draw();
                if (!text) return run("comment.remove", { comment: c.id }, "Delete Comment");
                run("comment.set", { comment: c.id, text }, "Edit Comment");
              }}
            />
          ))(editingComment.id ? project.comments.find((x) => x.id === editingComment.id) : undefined)}
      {namingSection && (
        <SectionNamer
          key={namingSection.id ?? `${namingSection.start}`}
          value={project.sections.find((s) => s.id === namingSection.id) ?? { name: "" }}
          style={{ left: Math.min(Math.max(HEADER, hits.xOf(namingSection.start)), Math.max(HEADER, size.current.w - 264)), top: TRACKS_TOP + 2 }}
          onDone={(name) => {
            replica.nameSection(undefined);
            if (name === null || (!namingSection.id && !name)) return draw();
            if (!namingSection.id) return run("section.add", { start: namingSection.start, end: namingSection.end, name }, "Add Section");
            if (!name) return run("section.remove", { section: namingSection.id }, "Remove Section");
            run("section.set", { section: namingSection.id, name }, "Rename Section");
          }}
        />
      )}
      {((row) => {
        const clip = tracks[row]?.clips.find((c) => c.id === renamingClip);
        if (!clip) return null;
        const own = (clip.props.name as { text?: string } | undefined)?.text ?? "";
        // Over the clip's name; kept in sight when the clip starts off screen (Rename… from the canvas).
        const left = Math.max(HEADER + 4, Math.min(hits.xOf(ticksToSeconds(clip.start)) + 4, size.current.w - 204));
        const top = Math.max(TRACKS_TOP + 2, Math.min(rowTop(row, TRACK, TOP) + 4, size.current.h - 26));
        return (
          <div className="absolute z-20" style={{ left, top }} data-rename-clip>
            <RenameField
              key={clip.id}
              value={label(clip)}
              className="text-body"
              style={{ width: 200, height: 22 }}
              onDone={(text) => {
                replica.renameClip(undefined);
                // Left as it was shown, a clip keeps following its media's name.
                if (text !== null && text !== own && text !== label(clip)) run("clip.set", { clip: clip.id, props: { name: { text: text.slice(0, 200) } } }, "Rename Clip");
              }}
            />
          </div>
        );
      })(renamingClip ? tracks.findIndex((t) => t.clips.some((c) => c.id === renamingClip)) : -1)}
      {renaming && tracks.some((t) => t.id === renaming) && (
        <RenameField
          key={renaming}
          value={((i) => trackName(tracks[i]!, tracks.length - 1 - i))(tracks.findIndex((t) => t.id === renaming))}
          className="absolute text-body font-semibold"
          style={{ left: 8, top: rowTop(tracks.findIndex((t) => t.id === renaming), TRACK, TOP) + TRACK / 2 - 11, width: HEADER - 40, height: 22 }}
          onDone={(name) => {
            const t = tracks.find((x) => x.id === renaming);
            if (t && name !== null && name !== t.name && name !== trackName(t, tracks.length - 1 - tracks.indexOf(t))) run("track.set", { track: t.id, name }, "Rename Track");
            replica.rename(undefined);
          }}
        />
      )}
    </div>
  );
}
