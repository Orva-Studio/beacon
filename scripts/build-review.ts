/**
 * Builds Beacon's read-only timeline for Beacon Cloud's review page (packages/ui/review) into a folder of static
 * files: index.html, view.js, styles.css and init.json (the editor's start-up info, from a LocalCore of this checkout:
 * clip types, shortcuts). Beacon Cloud's web app serves the folder at /timeline/ and frames it under the video.
 *
 *   bun scripts/build-review.ts <out dir>
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalCore } from "@beacon/core";
import { initPayload } from "@beacon/ui";

const out = process.argv[2];
if (!out) throw new Error("usage: bun scripts/build-review.ts <out dir>");
const root = join(import.meta.dir, "..");
mkdirSync(out, { recursive: true });

const css = Bun.spawnSync(["bun", "run", "--cwd", join(root, "packages/ui"), "css"], { stdout: "ignore", stderr: "pipe" });
if (css.exitCode) throw new Error(css.stderr.toString());
await Bun.write(join(out, "styles.css"), Bun.file(join(root, "packages/ui/dist/styles.css")));

const built = await Bun.build({
  entrypoints: [join(root, "packages/ui/review/view.tsx")],
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});
if (!built.success) throw new AggregateError(built.logs, "review build failed");
await Bun.write(join(out, "view.js"), await built.outputs[0]!.text());

// The user's own settings and Keychain never: a config folder of its own, secrets in memory.
const configDir = mkdtempSync(join(tmpdir(), "beacon-review-"));
try {
  const secrets = new Map<string, string>();
  const core = new LocalCore({ configDir, secrets: { get: async (id) => secrets.get(id), set: async () => {} } });
  const init = { ...(await initPayload(core)), recent: [], projectsFolder: "", socket: "" };
  await Bun.write(join(out, "init.json"), JSON.stringify(init));
} finally {
  rmSync(configDir, { recursive: true, force: true });
}

await Bun.write(
  join(out, "index.html"),
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Beacon timeline</title>
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'" />
    <link rel="stylesheet" href="styles.css" />
    <style>html, body, #root { height: 100%; margin: 0; overflow: hidden; }</style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="view.js"></script>
  </body>
</html>
`,
);
console.log(`review timeline: ${out}`);
