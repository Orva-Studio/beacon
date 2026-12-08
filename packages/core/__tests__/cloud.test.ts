import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { LocalCore } from "../src";

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const TAKE = join(FIXTURES, "take.brec");
const dir = mkdtempSync(join(tmpdir(), "beacon-cloud-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Beacon Cloud's API as the deployed service answers it, with small parts so a file goes up in several. */
function standIn(part: number) {
  const jobs = new Map<string, { title: string; instructions: string; files: { name: string; size: number }[]; parts: Map<string, Uint8Array>; state: string }>();
  const seen: string[] = [];
  const starts: { keys: Record<string, string>; music: boolean }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push(`${req.method} ${url.pathname}`);
      if (req.headers.get("authorization") !== "Bearer bc_test") return new Response("no", { status: 401 });
      const m = url.pathname.match(/^\/jobs(?:\/([^/]+))?(?:\/files\/(\d+))?(?:\/(\d+))?(\/start)?$/);
      if (!m) return new Response("not found", { status: 404 });
      const [, id, n, p, start] = m;
      if (req.method === "POST" && !id) {
        const body = (await req.json()) as { title: string; instructions: string; files: { name: string; size: number }[] };
        // The same files again: the parts an earlier, interrupted upload sent are still there.
        const parts = jobs.get("job-1")?.parts ?? new Map<string, Uint8Array>();
        jobs.set("job-1", { ...body, parts, state: "uploading" });
        return Response.json({ id: "job-1", title: body.title, state: "uploading", part });
      }
      if (req.method === "GET" && !id) return Response.json([...jobs].map(([k, j]) => ({ id: k, state: j.state })));
      const job = jobs.get(id!);
      if (!job) return new Response("no job", { status: 404 });
      if (req.method === "GET" && n !== undefined) return Response.json({ parts: [...job.parts.keys()].filter((k) => k.startsWith(`${n}/`)).map((k) => Number(k.split("/")[1])) });
      if (req.method === "PUT") {
        job.parts.set(`${n}/${p}`, new Uint8Array(await req.arrayBuffer()));
        return Response.json({ ok: true });
      }
      if (start) {
        starts.push((await req.json()) as { keys: Record<string, string>; music: boolean });
        job.state = "queued";
        return Response.json({ id, state: "queued" });
      }
      if (req.method === "GET") return Response.json({ id, title: job.title, state: job.state });
      return new Response("?", { status: 405 });
    },
  });
  return { server, jobs, seen, starts };
}

async function waitJob(core: LocalCore, id: string) {
  for (;;) {
    const j = await core.job(id);
    if (j.state === "done") return j.result;
    if (j.state === "failed") throw new Error(j.error);
    await Bun.sleep(20);
  }
}

test.skipIf(!existsSync(TAKE))("Send to Beacon Cloud: a recording's folder goes up whole, in parts, skipping the parts already there; the job starts; cloud.jobs lists it; no token says where to add one; the user's Epidemic Sound key goes with a job only when Use My Keys in Beacon Cloud is on", async () => {
  const part = 256 * 1024;
  const { server, jobs, seen, starts } = standIn(part);
  process.env.BEACON_CLOUD_URL = `http://localhost:${server.port}`;
  const secrets = new Map<string, string>();
  const core = new LocalCore({ cacheDir: join(dir, "cache"), configDir: join(dir, "config"), secrets: { get: async (id) => secrets.get(id), set: async (id, v) => void (v === null ? secrets.delete(id) : secrets.set(id, v)) } });
  try {
    const h = await core.create({ path: join(dir, "p.beproj") });
    const r = await core.import(h, [TAKE]);
    for (const j of r.jobs) await core.cancelJob(j).catch(() => {});

    const noToken = (await core.run(h, "cloud.submit", {})).results.at(-1) as { job: string };
    await expect(waitJob(core, noToken.job)).rejects.toThrow(/no Beacon Cloud access token: add it in Settings › AI/);
    secrets.set("beacon-cloud-token", "bc_test");

    const steps = (await core.history(h)).undo.length;
    const sent = (await core.run(h, "cloud.submit", { title: "Take", instructions: "tighten it" })).results.at(-1) as { job: string };
    await waitJob(core, sent.job);
    const job = jobs.get("job-1")!;
    expect(job.title).toBe("Take");
    expect(job.instructions).toBe("tighten it");
    // The folder's files, named inside it, so the cloud can put the recording back together.
    expect(job.files.map((f) => f.name).sort()).toEqual(["camera.mp4", "cursor-0.png", "cursor.jsonl", "microphone.wav", "recording.json", "screen.mp4", "system-audio.wav"].map((f) => `take.brec/${f}`));
    for (const [n, f] of job.files.entries()) {
      const parts = Math.ceil(f.size / part);
      const joined = Buffer.concat(Array.from({ length: parts }, (_, p) => job.parts.get(`${n}/${p}`)!));
      expect(joined.equals(readFileSync(join(TAKE, f.name.slice("take.brec/".length))))).toBe(true);
    }
    expect(job.state).toBe("queued");
    // No Epidemic Sound key set: none goes with it.
    expect(starts.at(-1)).toEqual({ keys: {}, music: false });
    expect(seen.at(-1)).toBe("POST /jobs/job-1/start");
    // Nothing in the project changes.
    expect((await core.history(h)).undo.length - steps).toBeLessThanOrEqual(1);
    expect(await core.query(h, "cloud.jobs", {})).toEqual([{ id: "job-1", state: "queued" }]);

    // Sent again (an upload that stopped part way): the parts already there aren't sent twice.
    seen.length = 0;
    await waitJob(core, ((await core.run(h, "cloud.submit", { title: "Take" })).results.at(-1) as { job: string }).job);
    expect(seen.filter((s) => s.startsWith("PUT"))).toEqual([]);
    expect(seen.at(-1)).toBe("POST /jobs/job-1/start");

    // Music: the user's Epidemic Sound key goes with the start (Use My Keys in Beacon Cloud is on by default)…
    await expect(core.run(h, "cloud.submit", { music: true }).then((x) => waitJob(core, (x.results.at(-1) as { job: string }).job))).rejects.toThrow(/music needs your Epidemic Sound key: add it in Settings › AI/);
    secrets.set("epidemic-sound-api-key", "es_test");
    secrets.set("openai-api-key", "sk_test");
    await waitJob(core, ((await core.run(h, "cloud.submit", { music: true })).results.at(-1) as { job: string }).job);
    expect(starts.at(-1)).toEqual({ keys: { "epidemic-sound-api-key": "es_test", "openai-api-key": "sk_test" }, music: true });
    // …and none leaves this Mac when it's off.
    await core.setPreference("cloudKeys", "off");
    await waitJob(core, ((await core.run(h, "cloud.submit", {})).results.at(-1) as { job: string }).job);
    expect(starts.at(-1)).toEqual({ keys: {}, music: false });
    await expect(core.run(h, "cloud.submit", { music: true }).then((x) => waitJob(core, (x.results.at(-1) as { job: string }).job))).rejects.toThrow(/turn on Use My Keys in Beacon Cloud/);
    await core.close(h);
  } finally {
    delete process.env.BEACON_CLOUD_URL;
    server.stop(true);
  }
}, 60_000);
