import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asAuthor, LocalCore } from "../src";
import { UsageCounts } from "../src/usage";

const dir = mkdtempSync(join(tmpdir(), "beacon-usage-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Usage reports (the user, 2026-12-21): what is used, to know what to cut; counts by id only.
test("usage is counted by command id, the user's and agents' apart and agents by app; a drag counts once; transactions count each step; dry runs and turned off count nothing, and turning off deletes what was kept", async () => {
  const configDir = join(dir, "config");
  const core = new LocalCore({ cacheDir: join(dir, "cache"), configDir });
  const h = await core.create({ path: join(dir, "p.beproj") });
  await core.run(h, "comment.add", { start: 1, text: "a note that must never be kept" });
  await core.run(h, "comment.add", { start: 2, text: "another" }, { dryRun: true });
  await asAuthor("claude-code", () => core.run(h, "section.add", { start: 0, end: 2, name: "Intro" }));
  await asAuthor("claude-code", () => core.transaction(h, "Two", [{ command: "comment.add", args: { start: 3, text: "x" } }, { command: "section.add", args: { start: 2, end: 3, name: "B" } }]));
  for (let i = 0; i < 5; i++) await core.run(h, "playhead.set", { time: i }, { coalesce: "drag-1" });
  await core.run(h, "playhead.set", { time: 0 }, { coalesce: "drag-2" });
  core.usage.flush();
  const today = new Date();
  const name = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const [file, ...others] = readdirSync(join(configDir, "usage-reports"));
  expect(file).toStartWith(`${name}.`);
  expect(others).toEqual([]);
  const saved = readFileSync(join(configDir, "usage-reports", file!), "utf8");
  expect(JSON.parse(saved)).toMatchObject({
    clicks: { "comment.add": 1, "playhead.set": 2 },
    agents: { "section.add": 2, "comment.add": 1 },
    apps: { "claude-code": 3 },
  });
  expect(saved).not.toContain("never be kept");
  expect(saved).not.toContain("Intro");
  // Off: nothing counted, and what was kept goes.
  await core.setSettings({ usageReports: false });
  expect(existsSync(join(configDir, "usage-reports"))).toBe(false);
  await core.run(h, "comment.add", { start: 4, text: "y" });
  core.usage.flush();
  expect(existsSync(join(configDir, "usage-reports"))).toBe(false);
  await core.setSettings({ usageReports: true });
});

test("usage: days before today are ready to send, oldest first, and gone once sent; two counters on one folder (the app's and an agent's own core) add up; only ids are kept", () => {
  const folder = join(dir, "days");
  let now = new Date(2026, 11, 20, 23, 59).getTime();
  const a = new UsageCounts(folder, () => true, () => now);
  const b = new UsageCounts(folder, () => true, () => now);
  a.count("clip.split");
  b.count("clip.split", "codex");
  a.count("not an id / with a path");
  a.flush();
  b.flush();
  expect(a.finished()).toEqual([]);
  now = new Date(2026, 11, 21, 9).getTime();
  a.count("clip.split");
  expect(a.finished()).toEqual([{ day: "2026-12-20", clicks: { "clip.split": 1 }, agents: { "clip.split": 1 }, apps: { codex: 1 } }]);
  a.sent("2026-12-20");
  expect(a.finished()).toEqual([]);
  now = new Date(2026, 11, 22, 9).getTime();
  expect(a.finished().map((d) => d.day)).toEqual(["2026-12-21"]);
});

test("usage: turned off in the app, an agent's own core open since before keeps nothing it had counted", async () => {
  const configDir = join(dir, "two-cores");
  const [app, agent] = [1, 2].map((n) => new LocalCore({ cacheDir: join(dir, `cache-${n}`), configDir })) as [LocalCore, LocalCore];
  await app.setSettings({ usageReports: true });
  const h = await agent.create({ path: join(dir, "agent.beproj") });
  await agent.run(h, "comment.add", { start: 1, text: "x" });
  await app.setSettings({ usageReports: false });
  agent.usage.flush();
  expect(existsSync(join(configDir, "usage-reports"))).toBe(false);
  await agent.run(h, "comment.add", { start: 2, text: "y" });
  agent.usage.flush();
  expect(existsSync(join(configDir, "usage-reports"))).toBe(false);
});

test("usage: counters in separate processes writing at once lose nothing; counts written after a day was read are kept for the next time", async () => {
  const folder = join(dir, "at-once");
  const worker = join(dir, "worker.ts");
  writeFileSync(worker, `import { UsageCounts } from ${JSON.stringify(join(import.meta.dir, "../src/usage.ts"))};
const c = new UsageCounts(${JSON.stringify(folder)}, () => true, () => ${new Date(2026, 11, 20, 12).getTime()});
for (let i = 0; i < 150; i++) { c.count("clip.split"); c.flush(); }`);
  const codes = await Promise.all(Array.from({ length: 4 }, () => Bun.spawn([process.execPath, worker]).exited));
  expect(codes).toEqual([0, 0, 0, 0]);
  let now = new Date(2026, 11, 20, 23, 59).getTime();
  const late = new UsageCounts(folder, () => true, () => now);
  late.count("clip.move");
  now = new Date(2026, 11, 21, 0, 1).getTime();
  const app = new UsageCounts(folder, () => true, () => now);
  expect(app.finished()).toEqual([{ day: "2026-12-20", clicks: { "clip.split": 600 }, agents: {}, apps: {} }]);
  late.flush();
  app.sent("2026-12-20");
  expect(app.finished()).toEqual([{ day: "2026-12-20", clicks: { "clip.move": 1 }, agents: {}, apps: {} }]);
});
