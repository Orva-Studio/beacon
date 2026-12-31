import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalCore } from "../src";
import { readApps } from "../src/ai-runs";
import builtIn from "../../../data/ai-apps.json";

const dir = mkdtempSync(join(tmpdir(), "beacon-ai-runs-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in AI app: records how it was started, waits for the test to say go, then prints its last message. */
function standIn(name: string, exit = 0) {
  const path = join(dir, name);
  writeFileSync(
    path,
    `#!${process.execPath}
import { existsSync, readdirSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(dir, `${name}.json`))}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), files: readdirSync(".", { recursive: true }) }));
while (!existsSync(${JSON.stringify(join(dir, `${name}.go`))})) await Bun.sleep(20);
if (${exit}) console.error("Warning: this sign-in ends soon");
console.log(${exit} ? "API Error: 401 sign in again" : "1. zoomed in\\n2. couldn't find the logo");
process.exit(${exit});
`,
  );
  chmodSync(path, 0o755);
  return path;
}

const started = async (name: string) => {
  while (!existsSync(join(dir, `${name}.json`))) await Bun.sleep(20);
  return JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as { argv: string[]; cwd: string; files: string[] };
};

test("Send to AI starts an app on the comments with Beacon's tools only, follows it by the comments it removes, offers only Claude and ChatGPT where installed, and opens a run again in Terminal", async () => {
  const opened: string[] = [];
  const core = new LocalCore({ secrets: { get: async () => undefined, set: async () => {} },
    cacheDir: join(dir, "cache"),
    configDir: join(dir, "config"),
    ai: { clis: { claude: standIn("claude"), codex: standIn("codex", 3) }, openInTerminal: (f) => opened.push(f) },
  });
  const h = await core.create({ path: join(dir, "p.beproj") });
  const zoom = (await core.run(h, "comment.add", { start: 2, end: 8, text: "zoom in" })).results[0] as string;
  const logo = (await core.run(h, "comment.add", { start: 9, text: "add the logo" })).results[0] as string;

  // Only apps found are offered.
  expect(await core.aiTargets(h)).toEqual({
    apps: [
      // The picker's brief line of what it runs.
      { id: "claude", name: "Claude Code", resumable: true, command: 'claude -p "[your comments]"' },
      { id: "codex", name: "Codex", resumable: false, command: 'codex exec "[your comments]"' },
    ],
  });

  const job = await core.aiRun(h, "claude", [zoom, logo]);
  const run = await started("claude");
  const flag = (f: string) => run.argv[run.argv.indexOf(f) + 1];
  expect(flag("--allowedTools")).toBe("mcp__beacon");
  expect(run.argv).toContain("--strict-mcp-config");
  expect(flag("--tools")).toBe("");
  const server = JSON.parse(flag("--mcp-config")!).mcpServers.beacon as { command: string; args: string[] };
  const runId = server.args[server.args.indexOf("--ai-run") + 1]!;
  expect(runId).toStartWith("run-");
  expect(flag("-p")).toContain(`[${zoom}] at 0:02–0:08: zoom in`);
  expect(flag("-p")).toContain(join(dir, "p.beproj"));
  expect(run.cwd).toContain(join("config", "ai-runs", "run-"));

  // The run's own calls are its progress, told by the run its server names, another run's aren't.
  await core.run(h, "comment.remove", { comment: zoom });
  await core.agentStatus(h, "Adding a zoom", { pid: process.pid + 1, cwd: run.cwd, run: runId });
  await core.agentStatus(h, "Someone else's", { pid: process.pid + 2, cwd: run.cwd, run: "run-other" });
  expect((await core.job(job.id)).stage).toBe("Adding a zoom");
  expect((await core.job(job.id)).progress).toBe(0.5);

  writeFileSync(join(dir, "claude.go"), "");
  expect(await job.done).toMatchObject({ done: 1, left: [logo], message: "1. zoomed in\n2. couldn't find the logo" });
  expect((await core.job(job.id)).stage).toBe("1 done, 1 left");

  await core.aiResume(job.id);
  expect(readFileSync(opened[0]!, "utf8")).toContain(`--resume' '${flag("--session-id")}'`);

  // A failed run says why: its reason, not the warning printed before it, and where all it printed is kept.
  const failed = await core.aiRun(h, "codex", [logo]);
  const codex = await started("codex");
  expect(codex.argv).toContain("read-only");
  writeFileSync(join(dir, "codex.go"), "");
  const why = await failed.done.then(() => "", (e: Error) => e.message);
  expect(why).toStartWith("Codex stopped (exit 3): API Error: 401 sign in again. Everything it printed: ");
  expect(readFileSync(join(codex.cwd, why.split(": ").at(-1)!.split("/").at(-1)!), "utf8")).toContain("Warning: this sign-in ends soon");
  await expect(core.aiRun(h, "grok", [logo])).rejects.toThrow("Beacon can't start grok");
  await core.close(h);
});

test("a list from the web can't turn a run's safeguards off", () => {
  const apps = readApps(builtIn)!;
  expect(apps.map((a) => a.id)).toEqual(["claude", "codex"]);
  const unsafe = { ...apps[0]!, args: [...apps[0]!.args, "--dangerously-skip-permissions"] };
  // An older list's other apps aren't offered either.
  const other = { ...apps[0]!, id: "grok", name: "Grok Build", bin: "grok" };
  expect(readApps({ apps: [unsafe, other, apps[1]] })!.map((a) => a.id)).toEqual(["codex"]);
});
