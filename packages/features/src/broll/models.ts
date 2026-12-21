import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import builtIn from "../../../../data/broll-models.json";

/**
 * The text-to-video models B-roll offers through Replicate: `data/broll-models.json` in Beacon's public repo, read from
 * GitHub at launch (and every few hours) so a model is added, repriced or made the default by editing that file, no
 * release. Kept in the cache for offline launches; the copy built in is the file as it was at release. An entry that
 * doesn't read is skipped, a file that doesn't read at all ignored. `limits` reads the live schema before a
 * generation, which wins. Prices are estimates (Replicate's API doesn't give them).
 */
export interface VideoModel {
  id: string;
  title: string;
  /** `owner/name` on Replicate. */
  slug: string;
  aspects: string[];
  /** Seconds it can make, in order. */
  durations: number[];
  /** The input for each resolution it makes; 1080p falls back to 720p where it has none. */
  resolutions: Partial<Record<Resolution, Record<string, unknown>>>;
  /** Dollars per second of footage, by resolution. */
  perSecond: Partial<Record<Resolution, number>>;
}

export type Resolution = "720p" | "1080p";

const ResolutionSchema = z.enum(["720p", "1080p"]);
/** One model in the file: its durations a list, or a run `{ from, to }` of whole seconds. */
const ModelSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/),
    title: z.string().min(1),
    slug: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    aspects: z.array(z.string().regex(/^\d+:\d+$/)).min(1),
    durations: z.union([z.array(z.number().positive()).min(1), z.object({ from: z.int().positive(), to: z.int().positive() }).refine((r) => r.to >= r.from)]),
    resolutions: z.partialRecord(ResolutionSchema, z.record(z.string(), z.unknown())).refine((r) => !!r["720p"] || !!r["1080p"]),
    perSecond: z.partialRecord(ResolutionSchema, z.number().nonnegative()),
  })
  .transform((m): VideoModel => ({ ...m, durations: Array.isArray(m.durations) ? m.durations.toSorted((a, b) => a - b) : Array.from({ length: m.durations.to - m.durations.from + 1 }, (_, i) => (m.durations as { from: number }).from + i) }));

/** The models in a file that read, and its default, if that is one of them; undefined when nothing usable is there. */
export function readModels(raw: unknown): { models: VideoModel[]; default: string } | undefined {
  const file = z.object({ default: z.string(), models: z.array(z.unknown()) }).safeParse(raw);
  if (!file.success) return undefined;
  const models = file.data.models.flatMap((m) => {
    const r = ModelSchema.safeParse(m);
    return r.success && (r.data.perSecond["720p"] ?? r.data.perSecond["1080p"]) !== undefined ? [r.data] : [];
  });
  const unique = models.filter((m, i) => models.findIndex((x) => x.id === m.id) === i);
  if (!unique.length) return undefined;
  return { models: unique, default: unique.some((m) => m.id === file.data.default) ? file.data.default : unique[0]!.id };
}

const BUILT_IN = readModels(builtIn)!;
/** Where the list is read from; `BEACON_BROLL_MODELS` another address, or "off" (tests) for the one built in. */
const SOURCE = "https://raw.githubusercontent.com/Orva-Studio/beacon/main/data/broll-models.json";
const cacheFile = () => join(process.env.BEACON_CACHE_DIR ?? join(homedir(), "Library/Caches/Beacon"), "broll-models.json");
const REFRESH_MS = 6 * 3600 * 1000;

/** The models as they are now, changed in place when a newer list is read, so every reader sees it. */
export const VIDEO_MODELS: VideoModel[] = [...BUILT_IN.models];
let defaultId = BUILT_IN.default;
export const defaultModel = () => defaultId;
/** A model as built in, for one a list read from GitHub may not have. */
export const builtInModel = (id: string) => BUILT_IN.models.find((m) => m.id === id)!;

function use(list: { models: VideoModel[]; default: string }) {
  VIDEO_MODELS.splice(0, VIDEO_MODELS.length, ...list.models);
  defaultId = list.default;
}

// The last list read, from an earlier launch, before anything is fetched.
if (process.env.BEACON_BROLL_MODELS !== "off") {
  try {
    const cached = readModels(JSON.parse(readFileSync(cacheFile(), "utf8")));
    if (cached) use(cached);
  } catch {}
}

let fetched = 0;
let fetching: Promise<void> | undefined;
/**
 * Reads the list again when it was last read over REFRESH_MS ago (never awaited by what shows the models: they show
 * the list as it is, and the next look shows the new one). Failures keep the list as it was.
 */
export function refreshModels(now = Date.now()): Promise<void> {
  const source = process.env.BEACON_BROLL_MODELS;
  if (source === "off" || fetching || now - fetched < REFRESH_MS) return fetching ?? Promise.resolve();
  fetched = now;
  fetching = (async () => {
    try {
      const r = await fetch(source ?? SOURCE, { signal: AbortSignal.timeout(10_000) });
      const list = r.ok ? readModels(await r.json()) : undefined;
      if (!list) return;
      use(list);
      const file = cacheFile();
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify(list));
      renameSync(`${file}.tmp`, file);
    } catch {
    } finally {
      fetching = undefined;
    }
  })();
  return fetching;
}

/** Tests: the list read again at once. */
export function resetModels() {
  fetched = 0;
  use(BUILT_IN);
}

/** A model by id; one the list no longer has (a project made with it) is the default's. Reads the list again when due. */
export function videoModel(id: string): VideoModel {
  void refreshModels();
  return VIDEO_MODELS.find((m) => m.id === id) ?? VIDEO_MODELS.find((m) => m.id === defaultId) ?? VIDEO_MODELS[0]!;
}

/** The resolution asked for, or the best it has below it. */
export const resolutionOf = (m: VideoModel, asked: string): Resolution => (asked === "1080p" && m.resolutions["1080p"] ? "1080p" : "720p");

export const ratio = (aspect: string) => {
  const [w, h] = aspect.split(":").map(Number) as [number, number];
  return w / h;
};

/**
 * The model's shape nearest the region's, by how far apart their ratios are on a log scale (2:1 is as far from 1:1
 * as 1:2); undefined for a model that picks its own (Seedance 2.5's "adaptive"), whose footage is cropped to fit.
 */
export const nearestAspect = (m: Pick<VideoModel, "aspects">, width: number, height: number) =>
  m.aspects.length ? m.aspects.reduce((best, a) => (Math.abs(Math.log(ratio(a) / (width / height))) < Math.abs(Math.log(ratio(best) / (width / height))) ? a : best)) : undefined;

/** The shortest length it makes that covers `seconds`, else its longest. */
export const lengthFor = (m: Pick<VideoModel, "durations">, seconds: number) => m.durations.find((d) => d >= seconds - 1e-3) ?? m.durations.at(-1)!;

export const shotCost = (m: VideoModel, resolution: Resolution, seconds: number) => (m.perSecond[resolution] ?? m.perSecond["720p"]!) * lengthFor(m, seconds);
