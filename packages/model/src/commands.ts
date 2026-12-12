import { produce } from "immer";
import { z } from "zod";
import { defineCommand, type CommandContext, type CommandDef } from "./feature";
import { assetIds, clipEnd, isFree } from "./edit";
import type { FeatureRegistry } from "./registry";
import { AssetSchema, changedSettings, IdSchema as Id, RationalSchema, SecondsSchema as Seconds, SettingsSchema, trackName, type Clip, type Project, type Track } from "./schema";
import { secondsToTicks, snapSeconds, ticksToSeconds, type Ticks } from "./ticks";

export interface ClipLocation {
  clip: Clip;
  track: Track;
  /** The list the track is in: the timeline's, or a group's. */
  tracks: Track[];
  /**
   * What to take off a main-timeline time to get one on the clip's own
   * track: 0 on the timeline; inside a group, where the group's inner
   * timeline starts on the main one (through every level). Commands take
   * main-timeline seconds and convert with it. (Groups with a speed change
   * aren't accounted for.)
   */
  offset: Ticks;
}

/**
 * Puts clips starting together at `time` on adjacent tracks, bottom to top:
 * from `track`, refused over other media there, with new tracks above where
 * the next are taken; else on the lowest run of tracks free for them (new
 * tracks on top when there is none). Linked by their `link` keys, or all
 * together when they have none.
 */
/** The lowest track free over [start, end) above every track with a clip then; a new one on top if there is none. */
function freeAbove(doc: Project, ctx: { newId: (prefix: string) => string }, start: Ticks, end: Ticks): Track {
  const busy = doc.tracks.findLastIndex((t) => !isFree(t, start, end));
  const free = doc.tracks.slice(busy + 1).find((t) => !t.locked && !t.magnetic && !t.props?.captionStyle);
  if (free) return free;
  const t: Track = { id: ctx.newId("track"), name: "", clips: [] };
  doc.tracks.push(t);
  return t;
}

function withDefaults(ctx: CommandContext, type: string, props: Clip["props"]): Clip["props"] {
  let out = props;
  for (const [group, values] of Object.entries(ctx.clipDefaults?.() ?? {})) {
    const def = ctx.registry.group(type, group);
    if (def) out = { ...out, [group]: { ...def.defaults(), ...values, ...(props[group] as object | undefined) } };
  }
  return out;
}

function placeClips(
  doc: Project,
  ctx: CommandContext,
  specs: { type: string; duration: Ticks; mediaStart?: Ticks; props: Clip["props"]; assetId?: string; link?: string }[],
  time: number,
  track?: string,
): string[] {
  const start = snapSeconds(time, doc.settings.fps);
  // One link per key shared by two or more clips; without keys, one for them all.
  const links = new Map<string | undefined, string>();
  const keys = specs.map((spec) => (specs.some((x) => x.link !== undefined) ? spec.link : ""));
  for (const k of keys) if (k !== undefined && keys.filter((x) => x === k).length > 1 && !links.has(k)) links.set(k, ctx.newId("link"));
  const add = (index: number) => {
    const t: Track = { id: ctx.newId("track"), name: "", clips: [] };
    doc.tracks.splice(index, 0, t);
    return t;
  };
  const durations = specs.map((spec) => snapSeconds(ticksToSeconds(spec.duration), doc.settings.fps));
  if (durations.some((d) => d <= 0)) throw new Error("duration is under one frame");
  const takes = (t: Track | undefined, i: number) => !t || (!t.locked && (t.magnetic || isFree(t, start, start + durations[i]!)));
  const base = track === undefined ? doc.tracks.findIndex((_, b) => specs.every((_, i) => takes(doc.tracks[b + i], i))) : doc.tracks.findIndex((t) => t.id === track);
  if (track !== undefined && base < 0) throw new Error(`no track "${track}" on the timeline`);
  // No run of free tracks: new ones on top.
  const from = base < 0 ? doc.tracks.length : base;
  return specs.map((spec, i) => {
    const at = doc.tracks[from + i];
    if (i === 0 && track !== undefined) {
      if (at!.locked) throw new Error(`track "${trackName(at!, from)}" is locked`);
      if (!takes(at, 0)) throw new Error(`it would overlap media on "${trackName(at!, from)}"`);
    }
    const t = at && takes(at, i) ? at : add(from + i);
    const id = ctx.newId("clip");
    t.clips.push({ id, type: spec.type, start, duration: durations[i]!, mediaStart: spec.mediaStart ?? 0, ...(spec.assetId ? { assetId: spec.assetId } : {}), ...(links.has(keys[i]) ? { linkId: links.get(keys[i]) } : {}), props: withDefaults(ctx, spec.type, spec.props), effects: [], animations: [] });
    return id;
  });
}

/** Every clip, including those inside groups (any prop group with `nested` tracks). */
export function* walkClips(tracks: Track[], registry: FeatureRegistry, offset: Ticks = 0): Generator<ClipLocation> {
  for (const track of tracks) {
    for (const clip of track.clips) {
      yield { clip, track, tracks, offset };
      for (const g of registry.groupsFor(clip.type)) {
        if (g.nested && clip.props[g.id]) yield* walkClips(g.nested(clip.props[g.id]), registry, offset + clip.start - (clip.mediaStart ?? 0));
      }
    }
  }
}


function findTrack(doc: Project, id: string, registry?: FeatureRegistry): Track {
  return locateTrack(doc, id, registry).track;
}

/** A main-timeline time (seconds, snapped to its frames) on the clip's own track. */
export const onTrack = (doc: Project, loc: ClipLocation, seconds: number): Ticks => snapSeconds(seconds, doc.settings.fps) - loc.offset;

const ASSET_FIELDS = new WeakMap<z.ZodType, string[]>();
/** The fields of a prop group's or effect's schema that hold an asset's id (marked `.meta({ asset })`: a LUT, an image). */
function assetFields(schema: z.ZodType): string[] {
  let fields = ASSET_FIELDS.get(schema);
  if (!fields) {
    const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as { properties?: Record<string, { asset?: unknown }> };
    fields = Object.entries(json.properties ?? {}).filter(([, p]) => p.asset).map(([k]) => k);
    ASSET_FIELDS.set(schema, fields);
  }
  return fields;
}

/**
 * Every asset the document's clips use, in groups too: their own media, any `assetId` in their props (takes not
 * shown), and the fields marked as assets in their prop groups and effects.
 */
export function usedAssets(doc: Project, registry: FeatureRegistry): Set<string> {
  const out = new Set<string>();
  const fields = (schema: z.ZodType | undefined, values: unknown) => {
    if (!schema || !values || typeof values !== "object") return;
    for (const k of assetFields(schema)) {
      const v = (values as Record<string, unknown>)[k];
      if (typeof v === "string") out.add(v);
    }
  };
  for (const { clip } of walkClips(doc.tracks, registry)) {
    assetIds(clip, out);
    for (const [g, values] of Object.entries(clip.props)) fields(registry.group(clip.type, g)?.schema, values);
    for (const fx of clip.effects) fields(registry.effects.get(fx.type)?.params, fx.params);
  }
  return out;
}

/** A clip anywhere in the document (inside groups too), with where it is. */
export function findClip(doc: Project, registry: FeatureRegistry, id: string): ClipLocation {
  for (const loc of walkClips(doc.tracks, registry)) if (loc.clip.id === id) return loc;
  throw new Error(`no clip "${id}"`);
}

/** The document with one effect's params laid over, the rest shared: shown without being an edit (a look under the pointer). */
export function withEffectParams(doc: Project, registry: FeatureRegistry, clip: string, effect: string, params: Record<string, unknown>): Project {
  return produce(doc, (d) => {
    const fx = findClip(d as Project, registry, clip).clip.effects.find((e) => e.id === effect);
    if (!fx) throw new Error(`clip "${clip}" has no effect "${effect}"`);
    Object.assign(fx.params, params);
  });
}

/** The clip and every clip linked to it in the same track list. */
export function withLinked(loc: ClipLocation, linked: boolean): ClipLocation[] {
  if (!linked || !loc.clip.linkId) return [loc];
  return loc.tracks.flatMap((track) => track.clips.filter((c) => c.linkId === loc.clip.linkId).map((clip) => ({ clip, track, tracks: loc.tracks, offset: loc.offset })));
}

/** Each clip once, with its linked clips when `linked`. */
export function locate(doc: Project, registry: FeatureRegistry, ids: string[], linked: boolean): ClipLocation[] {
  const out = new Map<string, ClipLocation>();
  for (const id of ids) for (const l of withLinked(findClip(doc, registry, id), linked)) out.set(l.clip.id, l);
  return [...out.values()];
}

/** A track and the list it is in: the timeline's, or with `registry`, a group's or stitched clip's. */
export function locateTrack(doc: Project, id: string, registry?: FeatureRegistry): { track: Track; list: Track[] } {
  const lists = [doc.tracks];
  if (registry) for (const { clip } of walkClips(doc.tracks, registry)) for (const g of registry.groupsFor(clip.type)) if (g.nested && clip.props[g.id]) lists.push(g.nested(clip.props[g.id]));
  for (const list of lists) {
    const track = list.find((t) => t.id === id);
    if (track) return { track, list };
  }
  throw new Error(`no track "${id}"`);
}


/**
 * Commands over the document's own structure (settings, tracks, assets,
 * adding clips), which every registry has; editing behaviour lives in features.
 */
export const CORE_COMMANDS: CommandDef[] = [
  defineCommand({
    id: "project.settings.set",
    description:
      "Change project settings (canvas size, frame rate, background colour, loudness target, standalone); `loudnessTarget: null` turns Auto-normalize loudness off. `standalone: true` copies media from outside the project into its media folder and points the project at the copies (one undo step), and later imports are copied in too; on its own, not in a transaction",
    args: SettingsSchema.partial().extend({ loudnessTarget: z.number().nullable().optional() }),
    apply(doc, args) {
      doc.settings = changedSettings(doc.settings, args);
    },
  }),

  defineCommand({
    id: "track.add",
    description: "Add an empty track. Tracks are ordered bottom to top; `index` defaults to the top. Returns the track id",
    args: z.strictObject({ name: z.string(), index: z.int().nonnegative().optional() }),
    apply(doc, { name, index }, ctx) {
      const id = ctx.newId("track");
      doc.tracks.splice(index ?? doc.tracks.length, 0, { id, name, clips: [] });
      return id;
    },
  }),

  defineCommand({
    id: "track.set",
    description: "Rename, hide, mute or lock a track, or make it magnetic (no gaps: its clips are packed from the start)",
    args: z.strictObject({
      track: Id,
      name: z.string().optional(),
      hidden: z.boolean().optional(),
      muted: z.boolean().optional(),
      locked: z.boolean().optional(),
      magnetic: z.boolean().optional(),
    }),
    apply(doc, { track, ...rest }, ctx) {
      Object.assign(findTrack(doc, track, ctx.registry), rest);
    },
  }),

  defineCommand({
    id: "track.remove",
    description: "Remove a track and its clips",
    args: z.strictObject({ track: Id }),
    apply(doc, { track }, ctx) {
      const { track: t, list } = locateTrack(doc, track, ctx.registry);
      list.splice(list.indexOf(t), 1);
    },
  }),

  defineCommand({
    id: "track.removeEmpty",
    description: "Remove every track with no clips",
    args: z.strictObject({}),
    apply(doc) {
      for (let i = doc.tracks.length - 1; i >= 0; i--) if (!doc.tracks[i]!.clips.length) doc.tracks.splice(i, 1);
    },
  }),

  defineCommand({
    id: "track.tidy",
    description:
      "Tidy Rows: a track whose clips are never on at the same time as any clip on the tracks below it, down to one like it, goes into that one, so nothing changes what draws over what or is heard; then empty tracks go. Tracks locked, hidden, muted, magnetic or with settings of their own (a Captions track) stay as they are, and rows keep to one kind (sound, footage, graphics). Returns the tracks before and after",
    args: z.strictObject({}),
    apply(doc, _, ctx) {
      const before = doc.tracks.length;
      // Rows keep to one kind: sound, footage (recordings and videos) or graphics, so a title never lands on the camera's row.
      const kind = (t: Track) =>
        t.clips.every((c) => ctx.registry.hasTrait(c.type, "audio") && !ctx.registry.hasTrait(c.type, "visual"))
          ? "sound"
          : t.clips.some((c) => ctx.registry.hasTrait(c.type, "video") || ctx.registry.hasTrait(c.type, "screen"))
            ? "footage"
            : "graphics";
      const plain = (t: Track) => !t.locked && !t.hidden && !t.muted && !t.magnetic && !Object.keys(t.props ?? {}).length;
      const meets = (a: Track, b: Track) => a.clips.some((x) => b.clips.some((y) => x.start < clipEnd(y) && y.start < clipEnd(x)));
      for (let j = 1; j < doc.tracks.length; j++) {
        const b = doc.tracks[j]!;
        if (!b.clips.length || !plain(b)) continue;
        // The lowest track it can go into: every track from there up to it is never on when it is.
        let i = j;
        while (i > 0 && !meets(doc.tracks[i - 1]!, b)) i--;
        const into = doc.tracks.slice(i, j).find((a) => plain(a) && (a.clips.length === 0 || kind(a) === kind(b)));
        if (!into) continue;
        into.clips.push(...b.clips);
        into.clips.sort((x, y) => x.start - y.start);
        if (!into.name) into.name = b.name;
        b.clips = [];
      }
      for (let k = doc.tracks.length - 1; k >= 0; k--) if (!doc.tracks[k]!.clips.length) doc.tracks.splice(k, 1);
      return { before, after: doc.tracks.length };
    },
  }),

  defineCommand({
    id: "track.move",
    description: "Move a track to another position (0 is the bottom), changing what covers what",
    args: z.strictObject({ track: Id, index: z.int().nonnegative() }),
    apply(doc, { track, index }, ctx) {
      const { track: t, list } = locateTrack(doc, track, ctx.registry);
      list.splice(list.indexOf(t), 1);
      list.splice(Math.min(index, list.length), 0, t);
    },
  }),

  defineCommand({
    id: "asset.add",
    description: "Add a media asset record. Prefer the import tool, which probes the file and adds clips; returns the asset id",
    args: AssetSchema.omit({ id: true }).extend({ derived: AssetSchema.shape.derived.default({}) }),
    apply(doc, args, ctx) {
      const id = ctx.newId("asset");
      doc.assets[id] = { id, ...args };
      return id;
    },
  }),

  defineCommand({
    id: "asset.remove",
    description: "Remove an asset no clip uses",
    args: z.strictObject({ asset: Id }),
    apply(doc, { asset }, ctx) {
      for (const { clip } of walkClips(doc.tracks, ctx.registry)) if (clip.assetId === asset) throw new Error(`asset "${asset}" is used by clip "${clip.id}"`);
      delete doc.assets[asset];
    },
  }),

  defineCommand({
    id: "asset.rename",
    description: "Rename media in the Media Bin (and on its clips); an empty name goes back to the file's name",
    args: z.strictObject({ asset: Id, name: z.string() }),
    apply(doc, { asset, name }) {
      const a = doc.assets[asset];
      if (!a) throw new Error(`no asset "${asset}"`);
      if (name.trim()) a.name = name.trim();
      else delete a.name;
    },
  }),

  defineCommand({
    id: "asset.relink",
    description: "Point media at its file's new place after it was moved (Locate… on missing media); agents use media_relink, which checks the file is the same media",
    args: z.strictObject({ asset: Id, path: AssetSchema.shape.path, fingerprint: z.string(), derived: AssetSchema.shape.derived.optional().describe("What the new file was read as (a LUT's size and domain), replacing those keys") }),
    apply(doc, { asset, path, fingerprint, derived }) {
      const a = doc.assets[asset];
      if (!a) throw new Error(`no asset "${asset}"`);
      a.path = path;
      a.fingerprint = fingerprint;
      if (derived) Object.assign(a.derived, derived);
    },
  }),

  defineCommand({
    id: "asset.place",
    description:
      "Put media from the Media Bin on the timeline at `time`, as importing it does (a recording's screen, camera and audio on tracks next to each other, its camera and audio linked). With `track`, its first clip goes on that track and the others on the tracks above it (new tracks where those are taken); without, on the lowest tracks free there (new tracks above the top one). Refused over other media on `track`. An image lasts `duration` seconds, 5 without. Returns the clip ids",
    args: z.strictObject({ asset: Id, time: Seconds, track: Id.optional(), duration: Seconds.optional() }),
    apply(doc, { asset, time, track, duration }, ctx) {
      const a = doc.assets[asset];
      if (!a) throw new Error(`no asset "${asset}"`);
      const importer = ctx.registry.importerFor(a.path.slice(a.path.lastIndexOf(".")));
      if (!importer) throw new Error(`no feature places ${a.path}`);
      if (duration !== undefined && importer.kind !== "image") throw new Error(`only an image's length is chosen when placed: ${a.path} lasts as long as its media`);
      return placeClips(doc, ctx, importer.clips(a, doc).map((spec) => ({ ...spec, assetId: asset, ...(duration !== undefined ? { duration: secondsToTicks(duration) } : {}) })), time, track);
    },
  }),

  defineCommand({
    id: "clip.place",
    description:
      "Add a clip at `time` on the lowest track free for it (a new one on top if none), or on `track`, refused over other media there: how the editor adds annotations. `effects` are added with their default params, overridden by `params`. Returns its id",
    args: z.strictObject({
      type: z.string().min(1),
      props: z.record(z.string(), z.unknown()).default({}),
      effects: z.array(z.strictObject({ type: z.string().min(1), params: z.record(z.string(), z.unknown()).default({}) })).default([]),
      duration: Seconds,
      time: Seconds,
      track: Id.optional(),
    }),
    apply(doc, { type, props, effects, duration, time, track }, ctx) {
      const [id] = placeClips(doc, ctx, [{ type, duration: secondsToTicks(duration), props }], time, track);
      const clip = doc.tracks.flatMap((t) => t.clips).find((c) => c.id === id)!;
      clip.effects = effects.map((fx) => ({ id: ctx.newId("fx"), type: fx.type, enabled: true, params: { ...ctx.registry.effect(fx.type).defaults(), ...fx.params } }));
      return id;
    },
  }),

  defineCommand({
    id: "clip.add",
    description:
      "Add a clip to a track. Times in seconds; `mediaStart` is the source position shown at `start`. Without `track`, it goes on the lowest track free then above every track with something on then (so it draws over what is showing), a new track on top only when none is: prefer this to adding a track per clip. Returns the clip id",
    args: z.strictObject({
      track: Id.optional(),
      type: z.string().min(1),
      start: Seconds,
      duration: Seconds,
      mediaStart: z.number().optional(),
      speed: RationalSchema.optional(),
      assetId: Id.optional(),
      linkId: Id.optional(),
      props: z.record(z.string(), z.unknown()).default({}),
    }),
    apply(doc, { track, start, duration, mediaStart, ...rest }, ctx) {
      const id = ctx.newId("clip");
      const clip: Clip = { id, start: snapSeconds(start, doc.settings.fps), duration: snapSeconds(duration, doc.settings.fps), ...rest, props: withDefaults(ctx, rest.type, rest.props), effects: [], animations: [] };
      if (mediaStart !== undefined) clip.mediaStart = secondsToTicks(mediaStart);
      if (clip.duration <= 0) throw new Error("duration is under one frame");
      (track === undefined ? freeAbove(doc, ctx, clip.start, clip.start + clip.duration) : findTrack(doc, track)).clips.push(clip);
      return id;
    },
  }),
];
