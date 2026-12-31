import { z } from "zod";
import { defineAction, defineCommand, projectDuration, snapSeconds, ticksToSeconds, IdSchema as Id, SecondsSchema as Seconds, CommentFileSchema, MOST_COMMENT_FILES, type Comment, type Project, type Ticks } from "@beacon/model";

function find(doc: Project, id: string): Comment {
  const c = doc.comments.find((x) => x.id === id);
  if (!c) throw new Error(`no comment "${id}"; project_describe lists them`);
  return c;
}

function place(doc: Project, comment: Comment) {
  if (comment.start < 0) throw new Error("a comment starts at 0 s or later");
  if (comment.end !== undefined && comment.end <= comment.start) throw new Error("a comment ends after it starts (leave out `end` for one at a moment)");
  doc.comments = [...doc.comments.filter((c) => c.id !== comment.id), comment].sort((a, b) => a.start - b.start);
}

export const commentCommands = [
  defineCommand({
    id: "comment.add",
    description:
      "Add a comment on the main timeline: what the user wants changed there, or a note. Over a stretch from `start` to `end` (seconds), or at one moment with no `end`. Comments may overlap each other and sections. `files`: what the Beacon app attached (kept in the project already). Returns its id",
    args: z.strictObject({ start: Seconds, end: Seconds.optional(), text: z.string().trim(), files: z.array(CommentFileSchema).min(1).max(MOST_COMMENT_FILES).optional() }),
    apply(doc, { start, end, text, files }, ctx) {
      const fps = doc.settings.fps;
      const id = ctx.newId("comment");
      place(doc, { id, start: snapSeconds(start, fps), ...(end !== undefined ? { end: snapSeconds(end, fps) } : {}), text, ...(files ? { files } : {}) });
      return id;
    },
  }),
  defineCommand({
    id: "comment.set",
    description: "Change a comment's text, or move its start or end (seconds); `end: null` makes it a comment at a moment",
    args: z.strictObject({ comment: Id, text: z.string().trim().optional(), start: Seconds.optional(), end: Seconds.nullable().optional() }),
    apply(doc, { comment, text, start, end }) {
      const c = find(doc, comment);
      const fps = doc.settings.fps;
      const next: Comment = { ...c, ...(text !== undefined ? { text } : {}), ...(start !== undefined ? { start: snapSeconds(start, fps) } : {}) };
      if (end === null) delete next.end;
      else if (end !== undefined) next.end = snapSeconds(end, fps);
      place(doc, next);
    },
  }),
  defineCommand({
    id: "comment.done",
    description:
      "Mark a comment done once you have done what it asks: it leaves the user's list of comments (what is left to do) for their history, which keeps where it was, who did it and `note`, a line on what you changed",
    args: z.strictObject({ comment: Id, note: z.string().trim().max(500).optional(), credits: z.int().nonnegative().optional().describe("Beacon Cloud's own: the credits it took; others leave it out") }),
    apply(doc, { comment, note, credits }, ctx) {
      const c = find(doc, comment);
      doc.comments = doc.comments.filter((x) => x.id !== comment);
      doc.doneComments = [...(doc.doneComments ?? []), { ...c, ...(ctx.author ? { by: ctx.author } : {}), at: new Date().toISOString(), ...(note ? { note } : {}), ...(credits ? { credits } : {}) }];
    },
  }),
  defineCommand({
    id: "comment.remove",
    description: "Delete a comment the user no longer wants. One you have done goes with comment_done instead, so it is kept in their history",
    args: z.strictObject({ comment: Id }),
    apply(doc, { comment }) {
      find(doc, comment);
      doc.comments = doc.comments.filter((c) => c.id !== comment);
    },
  }),
];

/**
 * Comments after [a, b) is cut out of the timeline: those after move back, one across it shrinks, one over a stretch
 * inside it goes. One at a moment inside it goes too, or with `keepMoments`, stays at `a`.
 */
export function cutComments(doc: Project, a: Ticks, b: Ticks, keepMoments = false) {
  const map = (t: Ticks) => (t < a ? t : t < b ? a : t - (b - a));
  doc.comments = doc.comments
    .filter((c) => c.end !== undefined || keepMoments || c.start < a || c.start >= b)
    .map((c) => (c.end === undefined ? { ...c, start: map(c.start) } : { ...c, start: map(c.start), end: map(c.end) }))
    .filter((c) => c.end === undefined || c.end > c.start);
}

/** Comments after `d` ticks of time is opened at `t`: those after move on, one across it grows. */
export function openComments(doc: Project, t: Ticks, d: Ticks) {
  for (const c of doc.comments) {
    if (c.start >= t) c.start += d;
    if (c.end !== undefined && c.end > t) c.end += d;
  }
}

export const commentActions = [
  defineAction({
    id: "comment.span",
    description:
      "Turn a comment at a moment into one over a stretch (`seconds` long, default 3, up to the timeline's end), which then drags and resizes on the Comments lane; one over a stretch back into one at its start. The comment's right-click menu runs it",
    args: z.strictObject({ comment: Id, seconds: z.number().positive().max(600).optional() }),
    resolve: ({ comment, seconds = 3 }, ctx) => {
      const c = find(ctx.project, comment);
      if (c.end !== undefined) return { label: "Make Comment a Moment", steps: [{ command: "comment.set", args: { comment, end: null } }] };
      const start = ticksToSeconds(c.start);
      const end = ticksToSeconds(projectDuration(ctx.project));
      // Past the timeline's end (a note at its last frame) it still gets a stretch to drag back.
      const to = end - start >= 1 ? Math.min(start + seconds, end) : start + seconds;
      return { label: "Make Comment a Stretch", steps: [{ command: "comment.set", args: { comment, end: to } }] };
    },
  }),
];
