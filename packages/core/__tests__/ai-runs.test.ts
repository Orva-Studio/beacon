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

test("Send to AI starts an app on the comments with Beacon's tools only, follows it by the comments it removes, lists only sessions that worked on the project, and opens a run again in Terminal", async () => {
  const opened: string[] = [];
  const core = new LocalCore({
    cacheDir: join(dir, "cache"),
    configDir: join(dir, "config"),
    ai: { clis: { claude: standIn("claude"), grok: standIn("grok", 3) }, openInTerminal: (f) => opened.push(f) },
  });
  const h = await core.create({ path: join(dir, "p.beproj") });
  const zoom = (await core.run(h, "comment.add", { start: 2, end: 8, text: "zoom in" })).results[0] as string;
  const logo = (await core.run(h, "comment.add", { start: 9, text: "add the logo" })).results[0] as string;

  // Only apps found are offered; a session shows once it has made a call on this project, a dead one never.
  await core.agentStatus(h, "Removing silences", { pid: process.pid, cwd: "/Users/someone/work" });
  await core.agentStatus(h, "Gone", { pid: 999_999, cwd: "/tmp/gone" });
  await core.agentStatus(h, "No session given");
  const targets = await core.aiTargets(h);
  expect(targets.apps).toEqual([
    { id: "claude", name: "Claude Code", resumable: true },
    { id: "grok", name: "Grok Build", resumable: true },
  ]);
  expect(targets.sessions.map((s) => [s.app, s.cwd, s.text])).toEqual([["agent", "/Users/someone/work", "Removing silences"]]);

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

  // The run's own calls are its progress, told by the run its server names, not a session to offer; another run's aren't.
  await core.run(h, "comment.remove", { comment: zoom });
  await core.agentStatus(h, "Adding a zoom", { pid: process.pid + 1, cwd: run.cwd, run: runId });
  await core.agentStatus(h, "Someone else's", { pid: process.pid + 2, cwd: run.cwd, run: "run-other" });
  expect((await core.job(job.id)).stage).toBe("Adding a zoom");
  expect((await core.job(job.id)).progress).toBe(0.5);
  expect((await core.aiTargets(h)).sessions).toHaveLength(1);

  writeFileSync(join(dir, "claude.go"), "");
  expect(await job.done).toMatchObject({ done: 1, left: [logo], message: "1. zoomed in\n2. couldn't find the logo" });
  expect((await core.job(job.id)).stage).toBe("1 done, 1 left");

  await core.aiResume(job.id);
  expect(readFileSync(opened[0]!, "utf8")).toContain(`--resume' '${flag("--session-id")}'`);

  // Grok has no flag for an MCP server: its own config file in the run's folder. A failed run says why.
  const failed = await core.aiRun(h, "grok", [logo]);
  const grok = await started("grok");
  expect(readFileSync(join(grok.cwd, ".grok/config.toml"), "utf8")).toContain("[mcp_servers.beacon]");
  // Grok trusts a folder by writing it into its own settings: its runs share one, so that happens once.
  expect(grok.cwd).toEndWith(join("ai-runs", "grok"));
  writeFileSync(join(dir, "grok.go"), "");
  // Its reason, not the warning printed before it, and where all it printed is kept.
  const why = await failed.done.then(() => "", (e: Error) => e.message);
  expect(why).toStartWith("Grok Build stopped (exit 3): API Error: 401 sign in again. Everything it printed: ");
  expect(readFileSync(join(grok.cwd, why.split(": ").at(-1)!.split("/").at(-1)!), "utf8")).toContain("Warning: this sign-in ends soon");
  await expect(core.aiRun(h, "codex", [logo])).rejects.toThrow("Codex isn't installed");
  await core.close(h);
});

test("a list from the web can't turn a run's safeguards off", () => {
  const apps = readApps(builtIn)!;
  expect(apps.map((a) => a.id)).toEqual(["claude", "codex", "opencode", "grok"]);
  const unsafe = { ...apps[0]!, id: "x", args: [...apps[0]!.args, "--dangerously-skip-permissions"] };
  const escape = { ...apps[0]!, id: "y", files: { "../evil": "" } };
  expect(readApps({ apps: [unsafe, escape, apps[1]] })!.map((a) => a.id)).toEqual(["codex"]);
});
