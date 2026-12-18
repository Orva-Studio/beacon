/**
 * The built-in motion graphics styles' previews, made once and shipped: each style's sample (`motion.preview`) in
 * 16:9 and 9:16 by OpenAI, on the key in this Mac's Keychain (6 Makes, about $1), written to
 * `packages/features/src/motion/builtin/previews.json` with the style text they were made from, each recorded as a small
 * loop into `packages/ui/src/style-previews` (what the picker plays). Run it after changing a built-in style's text; one
 * whose text is unchanged keeps its preview, and is only recorded if it hasn't been.
 *
 *   bun scripts/style-previews.ts
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalCore } from "@beacon/core";
import { BUILT_IN, builtInVideo, previewKey, type Shape } from "../packages/features/src/motion/styles";

const OUT = join(import.meta.dir, "../packages/features/src/motion/builtin/previews.json");
const VIDEOS = join(import.meta.dir, "../packages/ui/src/style-previews");
const work = mkdtempSync(join(tmpdir(), "beacon-style-previews-"));
process.env.BEACON_CACHE_DIR = join(work, "cache");
process.env.BEACON_RECORD_BUILT_IN = "1";
// Its own settings (OpenAI makes them), the Keychain's key.
const core = new LocalCore({ configDir: join(work, "config"), cacheDir: join(work, "cache") });
try {
  const h = await core.create({ path: join(work, "previews.beproj") });
  const shipped = JSON.parse(readFileSync(OUT, "utf8")) as Record<string, Partial<Record<Shape, { version: string; html: string; video?: string }>>>;
  for (const style of BUILT_IN)
    for (const shape of ["wide", "tall"] as const) {
      // Makes one not shipped, records one shipped but not recorded, else does nothing.
      if (builtInVideo(style.id, shape) && existsSync(join(VIDEOS, `${style.id}-${shape}.mp4`))) continue;
      console.log(`${style.name} ${shape}…`);
      await core.run(h, "motion.preview", { style: style.id, shape });
    }
  for (let i = 0; i < 3000 && (await core.jobs()).some((j) => j.state === "running"); i++) await Bun.sleep(100);
  for (const j of await core.jobs()) if (j.state === "failed") console.error(`${j.label}: ${j.error}`);
  const made = join(work, "cache", "style-previews");
  for (const style of BUILT_IN)
    for (const shape of ["wide", "tall"] as const) {
      const key = previewKey(style.id, style.text);
      // Only those made now: one already shipped and current is kept as it is, and one that failed leaves nothing.
      const file = join(made, `${key}-${shape}.html`);
      if (existsSync(file)) (shipped[style.id] ??= {})[shape] = { version: key, html: readFileSync(file, "utf8") };
      const video = join(made, `${key}-${shape}.mp4`);
      const kept = shipped[style.id]?.[shape];
      if (existsSync(video) && kept?.version === key) {
        mkdirSync(VIDEOS, { recursive: true });
        copyFileSync(video, join(VIDEOS, `${style.id}-${shape}.mp4`));
        kept.video = key;
      }
    }
  writeFileSync(OUT, `${JSON.stringify(shipped, null, 1)}\n`);
  console.log(`wrote ${OUT}`);
  await core.close(h);
} finally {
  rmSync(work, { recursive: true, force: true });
}
