import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { redactor } from "@beacon/core";
import { createReporter, envelope, errorEvent, feedbackEnvelope, feedbackEvent, inBundle, parseStack, reportNewCrashes, type ErrorInput } from "../src/bun/error-reports";

const ctx = { version: "0.17.3", channel: "stable", macos: "26.1", arch: "arm64", redact: redactor(new Map([["Acme Launch Video", "<project 1>"]])) };
const home = homedir();

test("an error report holds what went wrong and where in Beacon's code, redacted as diagnostics are: no home folder, project or file names, user or hostname", () => {
  const input: ErrorInput = {
    origin: "main",
    mechanism: "onerror",
    type: "TypeError",
    message: `could not read ${home}/Movies/Beacon/Acme Launch Video.beproj/media/acme-secret.mov: no such file`,
    stack: `TypeError: boom\n    at openProject (${home}/beacon/packages/core/src/local.ts:120:7)\n    at <anonymous> (/Applications/Beacon.app/Contents/Resources/app/bun/index.js:88:3)`,
  };
  const event = errorEvent(input, ctx);
  const text = JSON.stringify(envelope(event).body);
  for (const secret of [home, userInfo().username, hostname(), "Acme", "acme-secret"]) expect(text).not.toContain(secret);
  const ex = (event.exception as { values: { type: string; value: string; stacktrace: { frames: { function?: string; filename: string; lineno: number }[] } }[] }).values[0]!;
  expect(ex.type).toBe("TypeError");
  expect(ex.value).toBe("could not read <path>.mov: no such file");
  // Oldest first; files named from inside the app or the repo.
  expect(ex.stacktrace.frames.map((f) => [f.function, f.filename, f.lineno])).toEqual([
    ["<anonymous>", "Resources/app/bun/index.js", 88],
    ["openProject", "packages/core/src/local.ts", 120],
  ]);
  expect(event).toMatchObject({ level: "error", release: "beacon@0.17.3", environment: "stable", platform: "node", tags: { origin: "main" }, sdk: { settings: { infer_ip: "never" } } });
  expect(event).not.toHaveProperty("user");
  expect(event).not.toHaveProperty("server_name");
});

test("a window's stack (WebKit's fn@file:line:col) is read too", () => {
  expect(parseStack("render@views://mainview/index.js:10:4\nviews://mainview/index.js:2:1")).toEqual([
    { filename: "views://mainview/index.js", lineno: 2, colno: 1, in_app: true },
    { function: "render", filename: "views://mainview/index.js", lineno: 10, colno: 4, in_app: true },
  ]);
});

test("the envelope goes to Better Stack's ingest with the DSN's key", () => {
  const { url, headers, body } = envelope(errorEvent({ origin: "window", mechanism: "onunhandledrejection", type: "Error", message: "x" }, ctx));
  expect(url).toBe("https://s2826331.us-west-2a.betterstackdata.com/api/2826331/envelope/");
  expect(headers["X-Sentry-Auth"]).toContain("sentry_key=YyLqHJLBqEL5LRYHHkU4f484");
  const [head, item, event] = body.split("\n").map((l) => JSON.parse(l));
  expect(item).toEqual({ type: "event", content_type: "application/json" });
  expect(head.event_id).toBe(event.event_id);
  expect(event.event_id).toMatch(/^[0-9a-f]{32}$/);
});

test("reports: none while off (asked at each one), the same error once a run, at most 20 a run; each written before it is sent, so one not sent (offline, or the process died) goes on the next run", async () => {
  let on = false;
  const posts: string[] = [];
  let fail = false;
  const pending = mkdtempSync(join(tmpdir(), "beacon-pending-"));
  const send = async (_url: string, init: RequestInit) => {
    if (fail) throw new Error("offline");
    posts.push(String(init.body));
    return { ok: true, status: 200 };
  };
  const reporter = createReporter({ enabled: () => on, context: () => ctx, pending, send });
  const err = (n: number): ErrorInput => ({ origin: "main", mechanism: "onerror", type: "Error", message: `boom ${n}` });
  expect(await reporter.report(err(0))).toBeUndefined();
  expect(posts).toHaveLength(0);
  on = true;
  expect(await reporter.report(err(0))).toMatch(/^[0-9a-f]{32}$/);
  await reporter.report(err(0));
  expect(posts).toHaveLength(1);
  expect(readdirSync(pending)).toEqual([]);
  fail = true;
  expect(await reporter.report(err(1))).toBeUndefined();
  expect(readdirSync(pending)).toHaveLength(1);
  // The next run sends it.
  fail = false;
  const next = createReporter({ enabled: () => true, context: () => ctx, pending, send });
  expect(await next.sendPending()).toBe(1);
  expect(posts.at(-1)).toContain("boom 1");
  expect(readdirSync(pending)).toEqual([]);
  for (let n = 2; n < 40; n++) await reporter.report(err(n));
  expect(posts).toHaveLength(2 + 18);
});

test("pending reports: kept on 429, dropped on other 4xx, sent within the run's 20, stopped by turning off, deleted while off", async () => {
  const pending = mkdtempSync(join(tmpdir(), "beacon-pending-"));
  let status = 429;
  let on = true;
  const posts: string[] = [];
  const send = async (_url: string, init: RequestInit) => (posts.push(String(init.body)), { ok: status === 200, status });
  const err = (n: number): ErrorInput => ({ origin: "main", mechanism: "onerror", type: "Error", message: `boom ${n}` });
  const first = createReporter({ enabled: () => on, context: () => ctx, pending, send });
  for (let n = 0; n < 15; n++) await first.report(err(n));
  expect(readdirSync(pending)).toHaveLength(15);
  status = 400;
  await first.report(err(15));
  expect(readdirSync(pending)).toHaveLength(15);

  status = 200;
  posts.length = 0;
  const next = createReporter({ enabled: () => on, context: () => ctx, pending, send });
  for (let n = 0; n < 10; n++) await next.report(err(100 + n));
  expect(await next.sendPending()).toBe(10);
  expect(posts).toHaveLength(20);
  expect(readdirSync(pending)).toHaveLength(5);
  expect(await next.report(err(200))).toBeUndefined();

  const third = createReporter({ enabled: () => on, context: () => ctx, pending, send: async (url, init) => ((on = false), send(url, init)) });
  expect(await third.sendPending()).toBe(1);
  expect(readdirSync(pending)).toHaveLength(4);
  expect(await third.sendPending()).toBe(0);
  expect(existsSync(pending)).toBe(false);
  on = true;
  status = 503;
  await third.report(err(300));
  expect(readdirSync(pending)).toHaveLength(1);
  third.dropPending();
  expect(existsSync(pending)).toBe(false);
});

test("pending reports stay at most 20 on disk while new ones are written during a slow send", async () => {
  const pending = mkdtempSync(join(tmpdir(), "beacon-pending-"));
  const offline = createReporter({ enabled: () => true, context: () => ctx, pending, send: async () => ({ ok: false, status: 503 }) });
  for (let n = 0; n < 20; n++) await offline.report({ origin: "main", mechanism: "onerror", type: "Error", message: `old ${n}` });
  let release!: () => void;
  const stalled = new Promise<void>((r) => (release = r));
  const next = createReporter({ enabled: () => true, context: () => ctx, pending, send: async () => (await stalled, { ok: false, status: 503 }) });
  const draining = next.sendPending();
  const writing = Array.from({ length: 10 }, (_, n) => next.report({ origin: "main", mechanism: "onerror", type: "Error", message: `new ${n}` }));
  await Bun.sleep(10);
  expect(readdirSync(pending).length).toBeLessThanOrEqual(20);
  release();
  await Promise.all([draining, ...writing]);
  expect(readdirSync(pending).length).toBeLessThanOrEqual(20);
});

test("temporary-folder paths are redacted in reports", () => {
  const event = errorEvent({ origin: "main", mechanism: "onerror", type: "Error", message: "ENOENT: no such file, open /private/var/folders/ab/cd/T/TemporaryItems/Confidential Client.mov" }, ctx);
  expect(JSON.stringify(event)).not.toContain("Confidential");
  expect(JSON.stringify(event)).toContain("open <path>.mov");
});

test("a crash report's path matches this Beacon.app, also as macOS hides a home folder (`/Users/USER/*/`)", () => {
  const home = "/Users/someone";
  expect(inBundle("/Applications/Beacon.app/Contents/MacOS/bun", "/Applications/Beacon.app", home)).toBe(true);
  expect(inBundle("/Users/USER/*/Beacon-dev.app/Contents/MacOS/bun", `${home}/beacon/build/Beacon-dev.app`, home)).toBe(true);
  expect(inBundle("/Users/USER/*/Beacon.app/Contents/MacOS/bun", `${home}/beacon/build/Beacon-dev.app`, home)).toBe(false);
  expect(inBundle("/Users/USER/*/Beacon.app/Contents/MacOS/bun", "/Applications/Beacon.app", home)).toBe(false);
  expect(inBundle("/Users/USER/*/.bun/bin/bun", `${home}/Applications/Beacon.app`, home)).toBe(false);
});

test("crash reports: the first run only notes those there; later, each new one of this Beacon.app's is sent once (tried again while not written) with only the process and how it crashed; another app's bun is not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "beacon-crashes-"));
  const seen = join(dir, "seen.json");
  const bundle = "/Applications/Beacon.app";
  const ips = (name: string, proc: string, inside = bundle) =>
    writeFileSync(join(dir, name), `${JSON.stringify({ app_name: proc })}\n${JSON.stringify({ procName: proc, procPath: `${inside}/Contents/MacOS/${proc}`, exception: { type: "EXC_CRASH", signal: "SIGABRT" }, threads: [{ frames: [{ symbol: `${home}/secret` }] }] })}`);
  ips("bun-2026-11-06-1.ips", "bun");
  const sent: ErrorInput[] = [];
  let full = false;
  let on = true;
  const reporter = {
    enabled: () => on,
    report: async (e: ErrorInput, onWritten?: () => void) => {
      if (full) return undefined;
      onWritten?.();
      return (sent.push(e), "id");
    },
    sendPending: async () => 0,
    dropPending: () => {},
  };
  const write = (f: string, t: string) => writeFileSync(f, t);
  expect(await reportNewCrashes(reporter, ["bun-2026-11-06-1.ips"], seen, dir, bundle, write)).toBe(0);
  ips("beacon-worker-2026-11-06-2.ips", "beacon-worker");
  ips("bun-2026-11-06-3.ips", "bun", "/Users/someone/.bun/bin");
  const all = ["beacon-worker-2026-11-06-2.ips", "bun-2026-11-06-3.ips", "bun-2026-11-06-1.ips"];
  ips("bun-2026-11-06-4.ips", "bun");
  on = false;
  expect(await reportNewCrashes(reporter, ["bun-2026-11-06-4.ips", "bun-2026-11-06-1.ips"], seen, dir, bundle, write)).toBe(0);
  on = true;
  expect(await reportNewCrashes(reporter, ["bun-2026-11-06-4.ips", "bun-2026-11-06-1.ips"], seen, dir, bundle, write)).toBe(0);
  // Not written (the run's 20 used): tried again next launch.
  full = true;
  expect(await reportNewCrashes(reporter, all, seen, dir, bundle, write)).toBe(0);
  full = false;
  expect(await reportNewCrashes(reporter, all, seen, dir, bundle, write)).toBe(1);
  expect(sent).toEqual([{ origin: "native", mechanism: "crash", type: "beacon-worker crashed", message: "EXC_CRASH (SIGABRT)" }]);
  expect(await reportNewCrashes(reporter, all, seen, dir, bundle, write)).toBe(0);
});

test("feedback is an info event tagged feedback with the tester's words and reply email, the diagnostics capped; its screenshot an attachment after the event", () => {
  const event = feedbackEvent({ message: "The export stalled at 80%", email: "tester@example.com", diagnostics: "x".repeat(300_000) }, ctx);
  expect(event).toMatchObject({ level: "info", tags: { kind: "feedback" }, message: { formatted: "The export stalled at 80%" }, user: { email: "tester@example.com" }, release: "beacon@0.17.3" });
  expect((event.extra as { diagnostics: string }).diagnostics.length).toBe(200_000);
  const shot = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const { url, body } = feedbackEnvelope(event, shot);
  expect(url).toContain("/envelope/");
  const text = new TextDecoder().decode(body.subarray(0, body.length - shot.length));
  const lines = text.split("\n");
  expect(JSON.parse(lines[1]!)).toEqual({ type: "event", content_type: "application/json" });
  expect(JSON.parse(lines[2]!).event_id).toBe(event.event_id);
  expect(JSON.parse(lines[3]!)).toEqual({ type: "attachment", length: shot.length, filename: "window.jpg", content_type: "image/jpeg" });
  expect([...body.subarray(body.length - shot.length)]).toEqual([...shot]);
  // Without one, nothing after the event; without an email or diagnostics, neither field.
  const bare = feedbackEvent({ message: "hi" }, ctx);
  expect(bare.user).toBeUndefined();
  expect(bare.extra).toBeUndefined();
  expect(new TextDecoder().decode(feedbackEnvelope(bare).body).split("\n")).toHaveLength(3);
});
