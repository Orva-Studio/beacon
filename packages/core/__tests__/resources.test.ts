import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { FEATURES } from "@beacon/features";
import { defineFeature, FeatureRegistry } from "@beacon/model";
import { LocalCore, type CoreEvent } from "../src";

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const VIDEO = join(FIXTURES, "video.mp4");
const IMAGE = join(FIXTURES, "image.png");
const OTHER_VIDEO = join(FIXTURES, "video-3.mp4");
const dir = mkdtempSync(join(tmpdir(), "beacon-resources-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in for the speech model: a fixture served over file://, and an analysis of video that needs it. */
function registry(file: string, sha256: string) {
  const fake = defineFeature({
    id: "needs-a-model",
    version: 1,
    resources: [{ id: "test-model", title: "Test model", description: "For the test", url: `file://${file}`, sha256, bytes: statSync(file).size, folder: "models", file: "test.bin" }],
    jobAnalyzers: [
      {
        id: "uses-model",
        description: "Reads the model",
        version: 1,
        needs: "test-model",
        applies: (a) => a.kind === "video",
        analyze: async (_a, _p, env) => ({ modelBytes: statSync(env.resource("test-model")).size }),
      },
    ],
  });
  return new FeatureRegistry([...FEATURES, fake]);
}

test.skipIf(![VIDEO, IMAGE, OTHER_VIDEO].every(existsSync))("an analysis whose resource isn't downloaded waits, on import and on Replace Media; the download is checked, and what waited starts after", async () => {
  const sha = createHash("sha256").update(readFileSync(IMAGE)).digest("hex");
  const cacheDir = join(dir, "cache");

  // A download whose hash isn't the one pinned is refused, and nothing is kept.
  const wrong = new LocalCore({ cacheDir, registry: registry(IMAGE, "0".repeat(64)) });
  await expect(wrong.fetchResource("test-model").then((j) => j.done)).rejects.toThrow("SHA-256");
  expect(existsSync(join(cacheDir, "models", "test.bin"))).toBe(false);
  expect(existsSync(join(cacheDir, "models", "test.bin.part"))).toBe(false);

  const core = new LocalCore({ cacheDir, registry: registry(IMAGE, sha) });
  expect(await core.resources()).toContainEqual(expect.objectContaining({ id: "test-model", present: false }));
  const h = await core.create({ path: join(dir, "p.beproj") });
  const events: CoreEvent[] = [];
  core.watch(h, (e) => events.push(e));
  const r = await core.import(h, [VIDEO]);
  for (const j of r.jobs) await core.cancelJob(j).catch(() => {});
  expect(r.needs).toContain("test-model");
  expect(events.find((e) => e.kind === "needs")).toMatchObject({ resource: { id: "test-model", present: false } });
  await expect(core.analyze(h, "uses-model", r.assets[0]!)).rejects.toThrow("isn't downloaded");
  // Replacing the media is done, and the analysis waits as an import's does.
  events.length = 0;
  const replaced = await core.replace(h, r.assets[0]!, OTHER_VIDEO);
  for (const j of replaced.jobs) await core.cancelJob(j).catch(() => {});
  expect(replaced.needs).toEqual(["test-model"]);
  expect(core.doc(h).assets[r.assets[0]!]!.path).toBe(OTHER_VIDEO);
  expect(events.find((e) => e.kind === "needs")).toMatchObject({ resource: { id: "test-model" } });

  const job = await core.fetchResource("test-model");
  expect((await core.fetchResource("test-model")).id).toBe(job.id);
  await job.done;
  expect(await core.resources()).toContainEqual(expect.objectContaining({ id: "test-model", present: true }));
  // The analysis that waited has started on its own.
  const started = (await core.jobs()).find((j) => j.kind === "uses-model" && j.asset === r.assets[0]);
  expect(started).toBeDefined();
  await (await core.analyze(h, "uses-model", r.assets[0]!)).done;
  expect(core.derived<{ modelBytes: number }>(h, r.assets[0]!, "uses-model")).toEqual({ modelBytes: statSync(IMAGE).size });
  await core.close(h);
}, 60_000);

test("a zip resource is checked by its hash and unpacked into its folder (an app's symlinks and permissions kept, the zip not); one offered at launch says so, and why it isn't needed", async () => {
  const src = join(dir, "zip-src", "app");
  const { mkdirSync, writeFileSync, symlinkSync, lstatSync } = await import("node:fs");
  mkdirSync(join(src, "bin"), { recursive: true });
  writeFileSync(join(src, "bin", "tool"), "#!/bin/sh\necho hi\n", { mode: 0o755 });
  symlinkSync("bin/tool", join(src, "tool"));
  const zip = join(dir, "app.zip");
  await Bun.spawn(["/usr/bin/ditto", "-c", "-k", "--keepParent", src, zip]).exited;
  const sha256 = createHash("sha256").update(readFileSync(zip)).digest("hex");
  let installed: string | undefined;
  const fake = defineFeature({
    id: "needs-an-app",
    version: 1,
    resources: [
      { id: "test-app", title: "Test app", description: "For the test", url: `file://${zip}`, sha256, bytes: statSync(zip).size, folder: "apps", file: "test-app-1", unzip: true, atLaunch: true, needless: () => installed && `${installed} is installed` },
    ],
  });
  const cacheDir = join(dir, "zip-cache");
  const core = new LocalCore({ cacheDir, registry: new FeatureRegistry([...FEATURES, fake]) });
  expect((await core.resources()).find((r) => r.id === "test-app")).toEqual({ id: "test-app", title: "Test app", description: "For the test", bytes: statSync(zip).size, present: false, atLaunch: true });
  installed = "The real app";
  expect((await core.resources()).find((r) => r.id === "test-app")?.needless).toBe("The real app is installed");
  const path = ((await (await core.fetchResource("test-app")).done) as { path: string }).path;
  expect(path).toBe(join(cacheDir, "apps", "test-app-1"));
  expect(statSync(join(path, "app", "bin", "tool")).mode & 0o777).toBe(0o755);
  expect(lstatSync(join(path, "app", "tool")).isSymbolicLink()).toBe(true);
  expect(existsSync(`${path}.part`) || existsSync(`${path}.unpacking`)).toBe(false);
  expect((await core.resources()).find((r) => r.id === "test-app")?.present).toBe(true);
});
