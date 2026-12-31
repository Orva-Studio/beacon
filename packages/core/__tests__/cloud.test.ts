import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { tool } from "@beacon/media";
import { LocalCore } from "../src";
import { call, credential, setOpenPage } from "../../features/src/cloud/auth";
import { signInStandIn } from "./helpers/cloud-sign-in";

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const TAKE = join(FIXTURES, "take.brec");
const dir = mkdtempSync(join(tmpdir(), "beacon-cloud-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Beacon Cloud's API as the deployed service answers it, with small parts so a file goes up in several. */
function standIn(part: number) {
  const jobs = new Map<string, { title: string; instructions: string; project?: string; files: { name: string; size: number; hash: string }[]; parts: Map<string, Uint8Array>; state: string }>();
  const seen: string[] = [];
  const starts: { keys: Record<string, string>; music: boolean }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push(`${req.method} ${url.pathname}`);
      if (req.headers.get("authorization") !== "Bearer bc_test") return new Response("no", { status: 401 });
      // What the cloud made for a version (a motion graphic), and that file.
      const made = url.pathname.match(/^\/jobs\/([^/]+)\/made(?:\/(.+))?$/);
      if (made) {
        const [, , path] = made;
        if (!path) return Response.json([{ path: "media/Motion graphics/Title.mov", size: 9 }]);
        return decodeURIComponent(path) === "media/Motion graphics/Title.mov" ? new Response("moving!!!") : new Response("no", { status: 404 });
      }
      const m = url.pathname.match(/^\/jobs(?:\/([^/]+))?(?:\/files\/(\d+))?(?:\/(\d+))?(\/start|\/project)?$/);
      if (!m) return new Response("not found", { status: 404 });
      const [, id, n, p, start] = m;
      if (start === "/project") {
        // The project as it was sent, put back together from its parts: what the cloud returns once it has edited it.
        const j = jobs.get(id!)!;
        const k = j.files.findIndex((f) => f.name === `${j.project}/project.json`);
        const doc = JSON.parse(Buffer.concat(Array.from({ length: Math.ceil(j.files[k]!.size / part) }, (_, q) => j.parts.get(`${j.files[k]!.hash}/${q}`)!)).toString()) as { assets: Record<string, unknown> };
        // The cloud's edit added a motion graphic it made.
        doc.assets["asset-made"] = { ...(Object.values(doc.assets)[0] as object), id: "asset-made", path: "media/Motion graphics/Title.mov" };
        return Response.json(doc);
      }
      if (req.method === "POST" && !id) {
        const body = (await req.json()) as { title: string; instructions: string; project?: string; files: { name: string; size: number; hash: string }[] };
        // The same files again: the parts an earlier, interrupted upload sent are still there.
        const parts = jobs.get("job-1")?.parts ?? new Map<string, Uint8Array>();
        jobs.set("job-1", { ...body, parts, state: "uploading" });
        return Response.json({ id: "job-1", title: body.title, state: "uploading", part });
      }
      if (req.method === "GET" && !id) return Response.json([...jobs].map(([k, j]) => ({ id: k, state: j.state })));
      const job = jobs.get(id!);
      if (!job) return new Response("no job", { status: 404 });
      // Parts are kept by the file's content, as the service keeps them: a file sent before is there already.
      const hash = n === undefined ? "" : job.files[Number(n)]!.hash;
      if (req.method === "GET" && n !== undefined) return Response.json({ parts: [...job.parts.keys()].filter((k) => k.startsWith(`${hash}/`)).map((k) => Number(k.split("/")[1])) });
      if (req.method === "PUT") {
        job.parts.set(`${hash}/${p}`, new Uint8Array(await req.arrayBuffer()));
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
    await expect(waitJob(core, noToken.job)).rejects.toThrow(/not signed in to Beacon Cloud: sign in in Settings › AI/);
    secrets.set("beacon-cloud-token", "bc_test");

    const steps = (await core.history(h)).undo.length;
    const sent = (await core.run(h, "cloud.submit", { title: "Take", instructions: "tighten it" })).results.at(-1) as { job: string };
    await waitJob(core, sent.job);
    const job = jobs.get("job-1")!;
    expect(job.title).toBe("Take");
    expect(job.instructions).toBe("tighten it");
    // The folder's files, named inside it, so the cloud can put the recording back together.
    expect(job.files.map((f) => f.name).sort()).toEqual(["camera.mp4", "cursor-0.png", "cursor.jsonl", "microphone.wav", "recording.json", "screen.mp4", "system-audio.wav"].map((f) => `take.brec/${f}`));
    for (const f of job.files) {
      const parts = Math.ceil(f.size / part);
      const joined = Buffer.concat(Array.from({ length: parts }, (_, p) => job.parts.get(`${f.hash}/${p}`)!));
      expect(joined.equals(readFileSync(join(TAKE, f.name.slice("take.brec/".length))))).toBe(true);
      // Kept by content up there: its SHA-256 goes with it.
      expect(f.hash).toBe(new Bun.CryptoHasher("sha256").update(joined).digest("hex"));
    }
    expect(job.project).toBeUndefined();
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

    // Music: the user's Epidemic Sound key goes with the start (Send My Keys with Cloud Edits is on by default)…
    await expect(core.run(h, "cloud.submit", { music: true }).then((x) => waitJob(core, (x.results.at(-1) as { job: string }).job))).rejects.toThrow(/music needs your Epidemic Sound key: add it in Settings › AI/);
    secrets.set("epidemic-sound-api-key", "es_test");
    secrets.set("openai-api-key", "sk_test");
    await waitJob(core, ((await core.run(h, "cloud.submit", { music: true })).results.at(-1) as { job: string }).job);
    expect(starts.at(-1)).toEqual({ keys: { "epidemic-sound-api-key": "es_test", "openai-api-key": "sk_test" }, music: true });
    // …and none leaves this Mac when it's off.
    await core.setPreference("cloudKeys", "off");
    await waitJob(core, ((await core.run(h, "cloud.submit", {})).results.at(-1) as { job: string }).job);
    expect(starts.at(-1)).toEqual({ keys: {}, music: false });
    await expect(core.run(h, "cloud.submit", { music: true }).then((x) => waitJob(core, (x.results.at(-1) as { job: string }).job))).rejects.toThrow(/turn on Send My Keys/);
    // Not standalone: no project of its own to bring an edit back beside.
    await expect(core.run(h, "cloud.download", { id: "job-1" })).rejects.toThrow(/standalone project sent whole/);
    await core.close(h);

    // A standalone project goes up whole, named inside its folder, and its edit comes back beside it as _cloud.
    const sp = join(dir, "Show.beproj");
    const s = await core.create({ path: sp, standalone: true });
    for (const j of (await core.import(s, [TAKE])).jobs) await core.cancelJob(j).catch(() => {});
    await expect(core.run(s, "cloud.submit", { music: true })).rejects.toThrow(/music isn't available yet when a whole project is sent/);
    await waitJob(core, ((await core.run(s, "cloud.submit", {})).results.at(-1) as { job: string }).job);
    const whole = jobs.get("job-1")!;
    expect(whole.project).toBe("Show.beproj");
    expect(whole.title).toBe("Show");
    expect(whole.files.map((f) => f.name)).toContain("Show.beproj/project.json");
    expect(whole.files.every((f) => f.name.startsWith("Show.beproj/"))).toBe(true);
    // Not its lock: the cloud would take the project for one open on this Mac.
    expect(whole.files.map((f) => f.name)).not.toContain("Show.beproj/lock");
    for (const want of ["Show_cloud.beproj", "Show_cloud 2.beproj"]) {
      await waitJob(core, ((await core.run(s, "cloud.download", { id: "job-1" })).results.at(-1) as { job: string }).job);
      const back = JSON.parse(readFileSync(join(dir, want, "project.json"), "utf8")) as { assets: Record<string, { path: string }> };
      // What was sent is read from Show.beproj; what the cloud made is downloaded beside the project.json.
      const { "asset-made": cloudMade, ...sent } = back.assets;
      expect(Object.values(sent).every((a) => a.path.startsWith("../Show.beproj/"))).toBe(true);
      expect(cloudMade?.path).toBe("media/Motion graphics/Title.mov");
      expect(readFileSync(join(dir, want, "media/Motion graphics/Title.mov"), "utf8")).toBe("moving!!!");
    }
    // It opens with its media read from the project it came from, which is untouched.
    const c = await core.open(join(dir, "Show_cloud.beproj"));
    const opened = (await core.query(c, "project.get", { path: "/assets" })) as Record<string, { path: string }>;
    expect(Object.values(opened).every((a) => existsSync(a.path))).toBe(true);
    expect(Object.entries(opened).filter(([id]) => id !== "asset-made").every(([, a]) => a.path.includes(`${sep}Show.beproj${sep}`))).toBe(true);
    expect(opened["asset-made"]!.path).toContain(`${sep}Show_cloud.beproj${sep}`);
    await core.close(c);
    await core.close(s);
  } finally {
    delete process.env.BEACON_CLOUD_URL;
    server.stop(true);
  }
}, 60_000);

test.skipIf(!existsSync(TAKE))("Send to Beacon Cloud finds the footage inside a group", async () => {
  const { server, jobs } = standIn(1024 * 1024);
  process.env.BEACON_CLOUD_URL = `http://localhost:${server.port}`;
  const core = new LocalCore({ cacheDir: join(dir, "cache-group"), configDir: join(dir, "config-group"), secrets: { get: async (id) => (id === "beacon-cloud-token" ? "bc_test" : undefined), set: async () => {} } });
  try {
    const h = await core.create({ path: join(dir, "group.beproj") });
    const r = await core.import(h, [TAKE]);
    for (const j of r.jobs) await core.cancelJob(j).catch(() => {});
    const clips = core.doc(h).tracks.flatMap((t) => t.clips.map((c) => c.id));
    await core.run(h, "clip.group", { clips });
    expect(core.doc(h).tracks.flatMap((t) => t.clips).every((c) => !c.assetId)).toBe(true);
    const sent = (await core.run(h, "cloud.submit", {})).results.at(-1) as { job: string };
    await waitJob(core, sent.job);
    expect(jobs.get("job-1")!.files.map((f) => f.name)).toContain("take.brec/screen.mp4");
    await core.close(h);
  } finally {
    delete process.env.BEACON_CLOUD_URL;
    server.stop(true);
  }
}, 60_000);

test("Sign In to Beacon Cloud, with no project open: the browser's answer comes back to Beacon, which keeps the tokens, shows the account and each edit's latest version, refreshes an expired token, and is signed out when a refresh is refused or on Sign Out", async () => {
  const { server, seen, browse, live, refuse } = signInStandIn();
  process.env.BEACON_CLOUD_AUTH = `http://localhost:${server.port}`;
  setOpenPage((url) => void browse(url));
  const secrets = new Map<string, string>();
  const core = new LocalCore({ cacheDir: join(dir, "cache-sign-in"), configDir: join(dir, "config-sign-in"), secrets: { get: async (id) => secrets.get(id), set: async (id, v) => void (v === null ? secrets.delete(id) : secrets.set(id, v)) } });
  type Account = { signedIn: boolean; email?: string; plan?: string; left?: number; edits: { id: string; title: string; state: string; url: string }[]; error?: string };
  try {
    expect(((await core.appQuery("cloud.account")) as Account).signedIn).toBe(false);
    expect(await core.appQuery("cloud.signIn")).toEqual({ signingIn: true });
    for (let i = 0; i < 200 && !secrets.has("beacon-cloud-sign-in"); i++) await Bun.sleep(25);
    expect(JSON.parse(secrets.get("beacon-cloud-sign-in")!)).toMatchObject({ client: "client-1", access: "at-1", refresh: "rt-1", email: "ada@example.com" });
    // The first token expires within the minute: refreshed before the account is read.
    const a = (await core.appQuery("cloud.account")) as Account;
    expect(a).toMatchObject({ signedIn: true, email: "ada@example.com", plan: "Creator", left: 412 });
    expect(a.edits.map((e) => [e.id, e.state, e.url])).toEqual([
      ["job-c", "running", "https://app.beaconedit.com/?edit=job-a"],
      ["job-b", "done", "https://app.beaconedit.com/?edit=job-b"],
    ]);
    expect(JSON.parse(secrets.get("beacon-cloud-sign-in")!).access).toBe("at-2");
    expect(seen.filter((s) => s === "POST /oauth/token")).toHaveLength(2);
    // The skills kept there: listed, one opened, a file of it read.
    expect(await core.appQuery("cloud.skills")).toMatchObject([{ id: "skl-1", name: "Paper cutout" }]);
    expect(await core.appQuery("cloud.skills", { skill: "skl-1" })).toMatchObject({ text: "Cream torn-paper cards." });
    expect(await core.appQuery("cloud.skills", { skill: "skl-1", file: "notes/type.md" })).toEqual({ text: "Headlines in Caveat." });
    // A token held across a long upload: renewed before it expires, and again when Beacon Cloud refuses it, the same
    // credential carrying on with the new one.
    const kept = { secret: async (id: string) => secrets.get(id), saveSecret: async (id: string, v: string | null) => void (v === null ? secrets.delete(id) : secrets.set(id, v)) };
    const held = (await credential(kept))!;
    // An hour on: the token's time is up.
    held.expires = Date.now();
    secrets.set("beacon-cloud-sign-in", JSON.stringify({ ...JSON.parse(secrets.get("beacon-cloud-sign-in")!), expires: Date.now() }));
    await call(held, "/account");
    expect(held.token).toBe("at-3");
    live.delete("at-3");
    expect(await call(held, "/account")).toMatchObject({ plan: "Creator" });
    expect(held.token).toBe("at-4");
    // Revoked: the refresh is refused and Beacon is signed out, saying so.
    live.clear();
    const s = JSON.parse(secrets.get("beacon-cloud-sign-in")!);
    secrets.set("beacon-cloud-sign-in", JSON.stringify({ ...s, expires: 0 }));
    refuse();
    expect(((await core.appQuery("cloud.account")) as Account).error).toMatch(/signed you out: sign in again/);
    expect(secrets.has("beacon-cloud-sign-in")).toBe(false);
    // Sign Out removes the sign-in.
    secrets.set("beacon-cloud-sign-in", JSON.stringify(s));
    await core.appQuery("cloud.signOut");
    expect(secrets.has("beacon-cloud-sign-in")).toBe(false);
    // Only queries about the app run without a project.
    await expect(core.appQuery("cloud.jobs")).rejects.toThrow(/isn't a query about the app/);
  } finally {
    delete process.env.BEACON_CLOUD_AUTH;
    server.stop(true);
  }
}, 30_000);

test("Beacon Cloud makes an image, a clip and a sound for the timeline: each asked for in the canvas's shape, waited for past a dropped answer, saved in the project and placed at its time as one undo step; one that fails leaves nothing", async () => {
  const { server, browse, make } = signInStandIn();
  process.env.BEACON_CLOUD_AUTH = `http://localhost:${server.port}`;
  process.env.BEACON_CLOUD_POLL_MS = "5";
  setOpenPage((url) => void browse(url));
  const secrets = new Map<string, string>();
  const core = new LocalCore({ cacheDir: join(dir, "cache-make"), configDir: join(dir, "config-make"), secrets: { get: async (id) => secrets.get(id), set: async (id, v) => void (v === null ? secrets.delete(id) : secrets.set(id, v)) } });
  /** A file made from raw pixels or samples: Beacon's FFmpeg has no test sources. */
  const media = (name: string, raw: number, ...args: string[]) => {
    const path = join(dir, name);
    const r = Bun.spawnSync([tool("ffmpeg"), "-y", "-v", "error", ...args, path], { stdin: Buffer.alloc(raw, 90) });
    if (!r.success) throw new Error(r.stderr.toString());
    return path;
  };
  try {
    const h = await core.create({ path: join(dir, "make.beproj") });
    await core.run(h, "project.settings.set", { width: 1080, height: 1920 });
    const ask = async (args: object) => waitJob(core, ((await core.run(h, "cloud.make", args)).results.at(-1) as { job: string }).job);
    await expect(ask({ kind: "image", prompt: "a red fox" })).rejects.toThrow(/sign in/i);
    await core.appQuery("cloud.signIn");
    for (let i = 0; i < 200 && !secrets.has("beacon-cloud-sign-in"); i++) await Bun.sleep(25);

    make.file = media("fox.png", 720 * 1280 * 3, "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "720x1280", "-i", "-", "-frames:v", "1");
    make.states.push("making", 503, "making");
    await ask({ kind: "image", prompt: "a red fox: in snow", time: 2, seconds: 3 });
    expect(make.asked).toEqual([{ kind: "image", prompt: "a red fox: in snow", shape: "9:16" }]);
    make.file = media("waves.mp4", 320 * 180 * 1.5 * 30 * 4, "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", "320x180", "-r", "30", "-i", "-", "-c:v", "h264_videotoolbox");
    await ask({ kind: "broll", prompt: "waves", time: 3, seconds: 4, shape: "16:9" });
    make.file = media("door.wav", 48000 * 2 * 1.5, "-f", "s16le", "-ar", "48000", "-ac", "1", "-i", "-");
    await ask({ kind: "sound", prompt: "a door", time: 2, seconds: 1.5 });
    expect(make.asked.slice(1)).toEqual([{ kind: "broll", prompt: "waves", shape: "16:9", seconds: 4 }, { kind: "sound", prompt: "a door", seconds: 1.5 }]);

    const rows = () => core.doc(h).tracks.filter((t) => t.clips.length).map((t) => [t.name, ...t.clips.map((c) => [c.start / 705_600_000, Math.round((c.duration / 705_600_000) * 10) / 10])]);
    // The clip is over the image's time, so on a row of its own above it.
    expect(rows()).toEqual([["B-roll", [2, 3]], ["B-roll", [3, 4]], ["SFX", [2, 1.5]]]);
    const assets = () => Object.values(core.doc(h).assets);
    expect(assets().map((a) => a.name)).toEqual(["a red fox in snow", "waves", "a door"]);
    expect(assets().every((a) => a.path.includes(`${sep}Made${sep}`) && existsSync(a.path))).toBe(true);

    make.states.push("failed");
    await expect(ask({ kind: "sound", prompt: "a door" })).rejects.toThrow(/couldn't be made.*No credits were used/);
    await expect(ask({ kind: "broll", prompt: "waves", seconds: 30 })).rejects.toThrow(/4 to 15 seconds/);
    expect(assets()).toHaveLength(3);
    await core.undo(h);
    expect(rows()).toHaveLength(2);
    await core.close(h);
  } finally {
    delete process.env.BEACON_CLOUD_AUTH;
    delete process.env.BEACON_CLOUD_POLL_MS;
    server.stop(true);
  }
}, 30_000);
