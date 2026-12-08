#!/usr/bin/env bun
/**
 * Spike (PLAN §16, renders on Linux): drives Beacon's MCP server over stdio as a cloud worker would — a
 * standalone project, a video imported, Film Look on it, an H.264 export — and times each step. Run inside
 * `docker/linux-engine` with `BEACON_WORKER_PATH` set to a Linux build of beacon-worker; it exits non-zero
 * when the export fails, so it is also the check that Linux exports still work.
 *
 *   docker build -t beacon-linux-engine docker/linux-engine
 *   docker run --rm -v "$PWD":/beacon:ro -v beacon-target:/target beacon-linux-engine cargo build --release -p beacon-worker
 *   docker run --rm -v "$PWD":/beacon:ro -v beacon-target:/target -v <clip>:/in/clip.mp4:ro \
 *     -e BEACON_WORKER_PATH=/target/release/beacon-worker -w /beacon beacon-linux-engine \
 *     bun scripts/linux-export-spike.ts /in/clip.mp4 /tmp/out.mp4 [--no-look] [--size 1920x1080]
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [video, out] = process.argv.slice(2).filter((a) => !a.startsWith("--") && !/^\d+x\d+$/.test(a));
if (!video || !out) throw new Error("usage: bun scripts/linux-export-spike.ts <video> <out.mp4> [--no-look] [--size WxH]");
const look = !process.argv.includes("--no-look");
const sizeArg = process.argv[process.argv.indexOf("--size") + 1];
const size = process.argv.includes("--size") && sizeArg ? { width: Number(sizeArg.split("x")[0]), height: Number(sizeArg.split("x")[1]) } : undefined;

const dir = mkdtempSync(join(tmpdir(), "beacon-spike-"));
const client = new Client({ name: "linux-export-spike", version: "0" });
await client.connect(
  new StdioClientTransport({
    command: "bun",
    args: [join(import.meta.dir, "../packages/mcp/src/main.ts")],
    env: { ...(process.env as Record<string, string>), HOME: dir },
    stderr: "inherit",
  }),
);
const ok = async (name: string, args: Record<string, unknown>) => {
  const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 6 * 3600_000 })) as { content: { text?: string }[]; isError?: boolean };
  const text = r.content.map((c) => c.text ?? "").join("\n");
  if (r.isError) throw new Error(`${name}: ${text}`);
  return text;
};
const times: Record<string, number> = {};
const timed = async <T>(what: string, f: () => Promise<T>) => {
  const t = performance.now();
  const r = await f();
  times[what] = (performance.now() - t) / 1000;
  console.log(`ok  ${what} (${times[what]!.toFixed(1)} s)`);
  return r;
};

try {
  await timed("project_create", () => ok("project_create", { path: join(dir, "Spike.beproj"), standalone: true }));
  const imported = JSON.parse(await timed("media_import", () => ok("media_import", { files: [resolve(video)] }))) as { clips: string[] };
  if (process.argv.includes("--transcribe")) {
    // Imports start a transcript job for media with speech; it is timed to its end.
    await timed("transcript", async () => {
      let id: string | undefined;
      for (let tries = 0; !id && tries < 60; tries++) {
        const jobs = JSON.parse(await ok("job_status", {})) as { id: string; kind: string }[];
        id = jobs.find((j) => j.kind.includes("transcript"))?.id;
        if (!id) await Bun.sleep(1000);
      }
      if (!id) throw new Error("no transcript job started");
      for (;;) {
        const s = JSON.parse(await ok("job_status", { id, wait: 55 })) as { state: string };
        if (s.state === "done") return;
        if (s.state !== "queued" && s.state !== "running") throw new Error(`transcript: ${JSON.stringify(s)}`);
      }
    });
    const words = JSON.parse(await ok("transcript_get", { format: "words" })) as unknown[];
    console.log(`transcript: ${words.length} words`);
    if (!words.length) throw new Error("the transcript has no words");
    if (process.argv.includes("--no-export")) process.exit(0);
  }
  if (look) {
    for (const clip of imported.clips) await ok("effect_add", { clip, type: "film-look" }).catch((e: Error) => console.log(`    (${clip}: ${e.message.split("\n")[0]})`));
  }
  console.log(await ok("project_describe", {}));
  const job = JSON.parse(await timed("export_start", () => ok("export_start", { output: resolve(out), overwrite: true, codec: "h264", ...(size ? { size } : {}) }))) as { id: string };
  const done = await timed("export", async () => {
    for (;;) {
      const s = await ok("job_status", { id: job.id, wait: 55 });
      if (!/"state":"(queued|running)"/.test(s)) return s;
    }
  });
  console.log(done);
  const result = (JSON.parse(done) as { state: string; result?: { frames?: number }; error?: string });
  if (result.state !== "done" || !result.result?.frames || !existsSync(resolve(out))) throw new Error(`export didn't finish: ${done}`);
  console.log(JSON.stringify({ look, size, times }));
} finally {
  await client.close();
}
