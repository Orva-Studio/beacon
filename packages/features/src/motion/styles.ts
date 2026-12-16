import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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

/** Kept in Beacon's cache (BEACON_CACHE_DIR in tests), as B-roll's model list is: a cleared cache only costs a Make again. */
const dir = () => join(process.env.BEACON_CACHE_DIR ?? join(homedir(), "Library/Caches/Beacon"), "style-previews");

/**
 * A preview's name: the skill's id and what it says now (a Cloud skill's last change), so an edited skill's preview
 * isn't the one shown, though the old one stays until the cache is cleared.
 */
export const previewKey = (id: string, version: string) => `${id.replace(/[^\w-]/g, "_")}-${createHash("sha256").update(version).digest("hex").slice(0, 12)}`;

const file = (key: string, shape: Shape) => join(dir(), `${key}-${shape}.html`);

export const readPreview = (key: string, shape: Shape): string | undefined => (existsSync(file(key, shape)) ? readFileSync(file(key, shape), "utf8") : undefined);

export function writePreview(key: string, shape: Shape, html: string) {
  mkdirSync(dir(), { recursive: true });
  const path = file(key, shape);
  writeFileSync(`${path}.tmp`, html);
  renameSync(`${path}.tmp`, path);
}
