import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import blueGlass from "./builtin/blue-glass.md" with { type: "text" };
import pop from "./builtin/2d-pop.md" with { type: "text" };
import diorama from "./builtin/3d-diorama.md" with { type: "text" };
import previews from "./builtin/previews.json";

/**
 * The styles that come with Beacon, written from the user's own motion graphics skills (their design and rules only),
 * their previews made once (`scripts/style-previews.ts`) and shipped, so they play with no Make.
 */
export const BUILT_IN = [
  { id: "beacon-blue-glass", name: "Blue Glass", text: blueGlass },
  { id: "beacon-2d-pop", name: "2D Pop", text: pop },
  { id: "beacon-3d-diorama", name: "3D Diorama", text: diorama },
];

/** A built-in style's shipped preview, made from its text as it is now (an older one isn't shown). */
export function builtInPreview(id: string, shape: Shape): string | undefined {
  const k = BUILT_IN.find((b) => b.id === id);
  const kept = (previews as Record<string, Partial<Record<Shape, { version: string; html: string }>>>)[id]?.[shape];
  return k && kept?.version === previewKey(id, k.text) ? kept.html : undefined;
}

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

export const previewKey = (id: string, version: string) => `${id.replace(/[^\w-]/g, "_")}-${createHash("sha256").update(`${RECIPE}\n${version}`).digest("hex").slice(0, 12)}`;

const file = (key: string, shape: Shape) => join(dir(), `${key}-${shape}.html`);

export const readPreview = (key: string, shape: Shape): string | undefined => (existsSync(file(key, shape)) ? readFileSync(file(key, shape), "utf8") : undefined);

export function writePreview(key: string, shape: Shape, html: string) {
  mkdirSync(dir(), { recursive: true });
  const path = file(key, shape);
  writeFileSync(`${path}.tmp`, html);
  renameSync(`${path}.tmp`, path);
}
