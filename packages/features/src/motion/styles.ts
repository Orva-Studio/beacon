import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import blueGlass from "./builtin/blue-glass.md" with { type: "text" };
import pop from "./builtin/2d-pop.md" with { type: "text" };
import diorama from "./builtin/3d-diorama.md" with { type: "text" };
import voxels from "./builtin/voxel-burst.md" with { type: "text" };
import previews from "./builtin/previews.json";

/**
 * The styles that come with Beacon, written from the user's own motion graphics skills (their design and rules only),
 * their previews made once (`scripts/style-previews.ts`) and shipped, so they play with no Make.
 */
export const BUILT_IN = [
  { id: "beacon-blue-glass", name: "Blue Glass", text: blueGlass },
  { id: "beacon-2d-pop", name: "2D Pop", text: pop },
  { id: "beacon-3d-diorama", name: "3D Diorama", text: diorama },
  { id: "beacon-voxel-burst", name: "Voxel Burst", text: voxels },
];

type Shipped = { version: string; html: string; video?: string };
const shipped = (id: string, shape: Shape): Shipped | undefined => {
  const k = BUILT_IN.find((b) => b.id === id);
  const kept = (previews as Record<string, Partial<Record<Shape, Shipped>>>)[id]?.[shape];
  return k && kept?.version === previewKey(id, k.text) ? kept : undefined;
};

/** A built-in style's shipped preview, made from its text as it is now (an older one isn't shown). */
export const builtInPreview = (id: string, shape: Shape): string | undefined => shipped(id, shape)?.html;

/** Where the editor's page finds a built-in's preview recorded from that page (`packages/ui/src/style-previews`). */
export function builtInVideo(id: string, shape: Shape): string | undefined {
  const kept = shipped(id, shape);
  return kept?.video && kept.video === kept.version ? `style-previews/${id}-${shape}.mp4` : undefined;
}

/** A preview's recorded size: the card's longer side at twice its points, for a Retina screen. */
export const VIDEO_SIZE = { wide: { width: 640, height: 360 }, tall: { width: 360, height: 640 } } as const;

/** A style's preview: a sample graphic made in it once per shape, its composition kept and played live. */
export const SHAPES = {
  wide: { width: 1920, height: 1080, label: "16:9" },
  tall: { width: 1080, height: 1920, label: "9:16" },
} as const;
export type Shape = keyof typeof SHAPES;

export const PREVIEW_SECONDS = 5;

/** The same brief in every style, so the previews differ only by style; nothing said, so it plays all at once. */
export const SAMPLE =
  "A five-second sample of this style, as its graphics usually look: the title \"Ship faster\" lands, then a stat card counts up to 10x, then three app icons slide in, all on the style's own background. Little text, lots of motion.";

/** What the sample's narrator says, word by word, so a preview shows its words landing as they are said. */
export const SAMPLE_SAID = {
  words: [
    ["Ship", 0.3, 0.6],
    ["faster.", 0.6, 1.1],
    ["Ten", 1.6, 1.9],
    ["times", 1.9, 2.2],
    ["quicker,", 2.2, 2.7],
    ["with", 3.1, 3.3],
    ["the", 3.3, 3.4],
    ["tools", 3.4, 3.8],
    ["you", 3.8, 4.0],
    ["use.", 4.0, 4.4],
  ].map(([text, start, end]) => ({ text: text as string, start: start as number, end: end as number })),
  before: "",
  after: "",
};

/** Kept in Beacon's cache (BEACON_CACHE_DIR in tests), as B-roll's model list is: a cleared cache only costs a Make again. */
const dir = () => join(process.env.BEACON_CACHE_DIR ?? join(homedir(), "Library/Caches/Beacon"), "style-previews");

/**
 * A preview's name: the skill's id and what it says now (a Cloud skill's last change), so an edited skill's preview
 * isn't the one shown, though the old one stays until the cache is cleared.
 */
/** Raised when how a preview is asked for changes (the sample, a style's instructions): every preview is made again. */
const RECIPE = "2";

/** An id as the start of a file name: word characters, at most 80 of them. */
const safeId = (id: string) => id.replace(/[^\w-]/g, "_").slice(0, 80);

// An id changed to fit a file name ("brand/a", "brand.a", a long one) hashed too, so two don't share one; others keep
// the keys already made under them.
export const previewKey = (id: string, version: string) => {
  const safe = safeId(id);
  return `${safe}-${createHash("sha256").update(`${RECIPE}\n${safe === id ? "" : `${id}\n`}${version}`).digest("hex").slice(0, 12)}`;
};

/** The key in a listed `previewId` (`<key>-<shape>`), if it is one of this style's: read without listing the styles. */
export function keyOfPreview(id: string, shape: Shape, previewId: string) {
  const m = new RegExp(`^(${safeId(id).replace(/[^\w]/g, "\\$&")}-[0-9a-f]{12})-${shape}$`).exec(previewId);
  return m?.[1];
}

const file = (key: string, shape: Shape) => join(dir(), `${key}-${shape}.html`);
/** A made preview recorded once, played as a video: a live page holds its libraries, slow to start. */
export const videoFile = (key: string, shape: Shape) => join(dir(), `${key}-${shape}.mp4`);
export const hasVideo = (key: string, shape: Shape) => existsSync(videoFile(key, shape));
/** Made, without reading it: the list asks for every style's at once. */
export const hasPreview = (key: string, shape: Shape) => existsSync(file(key, shape));

export const readPreview = (key: string, shape: Shape): string | undefined => (existsSync(file(key, shape)) ? readFileSync(file(key, shape), "utf8") : undefined);

export function writePreview(key: string, shape: Shape, html: string) {
  mkdirSync(dir(), { recursive: true });
  const path = file(key, shape);
  writeFileSync(`${path}.tmp`, html);
  renameSync(`${path}.tmp`, path);
}
