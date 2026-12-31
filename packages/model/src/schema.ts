import { z } from "zod";

/** Core document shape. Bump with a migration in `migrations.ts`. */
export const SCHEMA_VERSION = 10;

const TicksSchema = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const SignedTicksSchema = z.int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);

export const RationalSchema = z.strictObject({
  num: z.int().positive(),
  den: z.int().positive(),
});

export const IdSchema = z.string().min(1);
/** A time or length in seconds, as commands take them. */
export const SecondsSchema = z.number().nonnegative();

/** Straight-alpha RGBA, 0–1; `color` tells the properties panel to show a swatch. */
export const RgbaSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]).meta({ color: true });

export const EasingSchema = z.enum(["linear", "easeInOut", "easeIn", "easeOut", "backOut"]);

const AnimationSchema = z.strictObject({
  id: IdSchema,
  /** Media time (source position), so split pieces share blocks. */
  end: SignedTicksSchema,
  duration: TicksSchema,
  easing: EasingSchema,
  /** Property path → value at the end of the block. */
  to: z.record(z.string(), z.unknown()),
});

export const EffectInstanceSchema = z.strictObject({
  id: IdSchema,
  type: z.string().min(1),
  enabled: z.boolean(),
  params: z.record(z.string(), z.unknown()),
  /** Where on the clip it applies, in media time like animations (split pieces share it); absent: the whole clip. */
  span: z.strictObject({ start: SignedTicksSchema, end: SignedTicksSchema }).optional(),
});

export const ClipSchema = z.strictObject({
  id: IdSchema,
  /** Registered by a feature, e.g. "video". */
  type: z.string().min(1),
  /** Negative only inside groups, whose window can start after a clip begins. */
  start: SignedTicksSchema,
  duration: TicksSchema.positive(),
  mediaStart: SignedTicksSchema.optional(),
  speed: RationalSchema.optional(),
  assetId: IdSchema.optional(),
  /** Clips sharing a link id (e.g. a recording's camera and audio) select, move and cut together. */
  linkId: IdSchema.optional(),
  props: z.record(z.string(), z.unknown()),
  effects: z.array(EffectInstanceSchema),
  animations: z.array(AnimationSchema),
});

export const TrackSchema = z.strictObject({
  id: IdSchema,
  name: z.string(),
  clips: z.array(ClipSchema),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  muted: z.boolean().optional(),
  /** A magnetic track: no gaps; its clips are packed from the start. */
  magnetic: z.boolean().optional(),
  /** Settings its clips share, by prop group (the captions' style on a Captions track). */
  props: z.record(z.string(), z.unknown()).optional(),
});

export const AssetSchema = z.strictObject({
  id: IdSchema,
  /** `file`: not media but a file an effect reads (a LUT), kept with the project and out of the Media Bin. */
  kind: z.enum(["recording", "video", "image", "audio", "file"]),
  /**
   * Absolute: paths reach ffmpeg, so relative paths and URLs are refused. On disk, files inside the
   * project folder are stored relative to it (schema 2), and resolved again when it is read.
   */
  path: z.string().startsWith("/", "must be an absolute file path"),
  /** Content fingerprint for relinking moved files. */
  fingerprint: z.string(),
  /** Shown in the Media Bin and on its clips instead of the file's name (Rename). */
  name: z.string().min(1).optional(),
  /** Derived data by analyzer key (proxy, waveform, thumbnails, cursor, transcript), and `library` for music or a sound effect from a library (not transcribed). */
  derived: z.record(z.string(), z.unknown()),
});

/** A track's name; unnamed tracks are "Track 1", "Track 2"… by position from the bottom. */
export const trackName = (track: { name: string }, index: number) => track.name || `Track ${index + 1}`;

/** What the Media Bin and clips call an asset: its name, else the file's name without its extension. */
export const assetName = (a: { name?: string; path: string }) => a.name ?? a.path.split("/").pop()!.replace(/\.[^.]+$/, "");

/** The project's folder for files attached to comments. */
export const COMMENT_FILES_FOLDER = "attachments";
/** How many files one comment takes. */
export const MOST_COMMENT_FILES = 5;

/** A file the user attached to a comment: its name as they know it, and its copy's in the project's `attachments` folder (a plain name: never a path). */
export const CommentFileSchema = z.strictObject({ name: z.string().min(1).max(200), file: z.string().regex(/^[0-9a-f]{16}\.(md|txt|png|jpg|webp)$/) });
export type CommentFile = z.infer<typeof CommentFileSchema>;
const CommentFilesSchema = z.array(CommentFileSchema).min(1).max(MOST_COMMENT_FILES);

/**
 * A note on the timeline, mostly what the user wants an agent to change there: over a stretch (`end` set) or at one
 * moment. Comments may overlap each other and sections; the agent removes one once it has done it.
 */
const CommentSchema = z.strictObject({
  id: IdSchema,
  start: TicksSchema,
  end: TicksSchema.optional(),
  text: z.string(),
  files: CommentFilesSchema.optional(),
});

/** A comment once done: where it was asked, who did it (an AI app's name as it connects, "beacon-cloud"; none, the user), when, and its note. */
const DoneCommentSchema = z.strictObject({
  id: IdSchema,
  start: TicksSchema,
  end: TicksSchema.optional(),
  text: z.string(),
  files: CommentFilesSchema.optional(),
  by: z.string().optional(),
  at: z.iso.datetime(),
  note: z.string().optional(),
  /** Beacon Cloud's credits for doing it (for a request of several comments, on the first done). */
  credits: z.int().nonnegative().optional(),
});

/** The colours a section can be given; without one, its name picks it. */
export const SECTION_COLORS = ["blue", "purple", "green", "yellow", "orange", "red"] as const;
export type SectionColor = (typeof SECTION_COLORS)[number];

/** A named part of the video (Intro, Demo, Outro): a stretch of the main timeline. Sections never overlap; gaps are allowed. */
const SectionSchema = z.strictObject({
  id: IdSchema,
  start: TicksSchema,
  end: TicksSchema,
  name: z.string(),
  /** Chosen by the user; unset, the section is coloured by its name. */
  color: z.enum(SECTION_COLORS).optional(),
});

/** A comment's first line, shortened for a bar, a menu or a label. */
export function commentLabel(c: { text: string }, max = 40): string {
  const line = c.text.split("\n")[0]!;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export const SettingsSchema = z.strictObject({
  width: z.int().positive(),
  height: z.int().positive(),
  fps: RationalSchema,
  sampleRate: z.int().positive(),
  background: z.string(),
  /** Integrated loudness (LUFS) that clips with `audio.normalize` are levelled to. */
  loudnessTarget: z.number().optional(),
  /** Standalone: imports are copied into the project's `media` folder, so the project carries all its media. */
  standalone: z.boolean().optional(),
});

export const ProjectSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  /** Feature id → data version, drives feature migrations. */
  features: z.record(z.string(), z.int().nonnegative()),
  settings: SettingsSchema,
  assets: z.record(IdSchema, AssetSchema),
  /** Ordered bottom → top. */
  tracks: z.array(TrackSchema),
  /** Sorted by start. */
  sections: z.array(SectionSchema),
  /** Sorted by start. */
  comments: z.array(CommentSchema),
  /** Comments done, oldest first; their times are where the comment was when it was done. */
  doneComments: z.array(DoneCommentSchema).optional(),
});

export type Easing = z.infer<typeof EasingSchema>;
export type Animation = z.infer<typeof AnimationSchema>;
export type EffectInstance = z.infer<typeof EffectInstanceSchema>;
export type Clip = z.infer<typeof ClipSchema>;
export type Track = z.infer<typeof TrackSchema>;
export type Asset = z.infer<typeof AssetSchema>;
export type Comment = z.infer<typeof CommentSchema>;
export type DoneComment = z.infer<typeof DoneCommentSchema>;
export type Section = z.infer<typeof SectionSchema>;
export type Settings = z.infer<typeof SettingsSchema>;

/** Settings changed, as `project.settings.set` and a new project take them: `loudnessTarget: null` turns Auto-normalize off. */
export type SettingsChange = Omit<Partial<Settings>, "loudnessTarget"> & { loudnessTarget?: number | null };

/** `settings` with `change` made. */
export function changedSettings(settings: Settings, { loudnessTarget, ...change }: SettingsChange): Settings {
  const next: Settings = { ...settings, ...change };
  if (loudnessTarget === null) delete next.loudnessTarget;
  else if (loudnessTarget !== undefined) next.loudnessTarget = loudnessTarget;
  return next;
}
export type Project = z.infer<typeof ProjectSchema>;

/** Zod issues as one readable line, e.g. "at: expected number; path: must be absolute". */
export function formatIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "args"}: ${i.message}`).join("; ");
}

/** JSON Schema of what callers may pass (defaults optional), for agent tools and docs. */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  return rest;
}

/** An imported file's params, kept app-wide by name (`importFile.keep`). */
export const KeptLookSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1).max(120), params: z.record(z.string(), z.unknown()), notes: z.array(z.string()).optional() });
export const KeptLooksSchema = z.array(KeptLookSchema).max(500);
export type KeptLook = z.infer<typeof KeptLookSchema>;
