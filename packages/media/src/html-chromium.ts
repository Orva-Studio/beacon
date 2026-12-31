import { existsSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ON_MAC, ffmpegArgs, jobSignal, spawn } from "./tool";

/** The page to draw, where its frames go, and their size, rate and count. */
export interface FramesRequest {
  page: string;
  out: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
}

/** The page seeked to `t` seconds, as beacon-html does it: its own `window.__seek`, else every animation paused there. */
const SEEK = `async (t) => {
  if (window.__beaconError) throw new Error(window.__beaconError);
  if (window.__seek) await window.__seek(t);
  else for (const a of document.getAnimations()) { a.pause(); a.currentTime = t * 1000; }
  await document.fonts.ready;
  return true;
}`;

/** Keeps the first error the page's scripts throw by themselves (as it loads, say), for the next seek to report: else what they would have drawn is only missing. */
const CATCH = `addEventListener("error", (e) => { if (e.message && !/^ResizeObserver loop/.test(e.message)) window.__beaconError ??= e.message.replace(/^Uncaught /, ""); });`;

const NAMES = ["chrome-headless-shell", "chromium-headless-shell", "chromium", "chromium-browser", "google-chrome"];

/**
 * The Chrome a Mac has for drawing motion graphics: BEACON_CHROMIUM, else the user's Google Chrome (run headless, its
 * own profile, unseen), else `downloaded` (Chrome for Testing's headless shell, a resource); undefined with none.
 */
export function chromeOnMac(downloaded?: string): string | undefined {
  if (process.env.BEACON_HTML === "webkit") return undefined;
  const set = process.env.BEACON_CHROMIUM;
  if (set) return existsSync(set) ? set : undefined;
  return googleChrome() ?? (downloaded && existsSync(downloaded) ? downloaded : undefined);
}

/** The user's Google Chrome, in /Applications or ~/Applications. */
export function googleChrome(): string | undefined {
  const app = "Google Chrome.app/Contents/MacOS/Google Chrome";
  return [join("/Applications", app), join(homedir(), "Applications", app)].find((at) => existsSync(at));
}

/** Chromium for drawing pages off a Mac: BEACON_CHROMIUM, else the first of the usual names on PATH. */
export function chromium(): string {
  const set = process.env.BEACON_CHROMIUM;
  if (set) {
    if (!existsSync(set)) throw new Error(`BEACON_CHROMIUM is ${set}, which isn't there`);
    return set;
  }
  for (const name of NAMES) {
    const found = Bun.which(name);
    if (found) return found;
  }
  throw new Error("motion graphics off a Mac are drawn by Chromium: install chromium-headless-shell, or set BEACON_CHROMIUM");
}

type Pending = { ok: (v: unknown) => void; fail: (e: Error) => void };

/** One page target over the DevTools Protocol: send a command, get its result. */
class Cdp {
  #id = 0;
  #pending = new Map<number, Pending>();
  #onEvent = new Map<string, (params: unknown) => void>();
  #closed = false;
  constructor(private ws: WebSocket) {
    // Chromium gone (it crashed, or was stopped): nothing it was asked will be answered.
    ws.addEventListener("close", () => {
      this.#closed = true;
      for (const p of this.#pending.values()) p.fail(new Error("Chromium stopped while it was drawing"));
      this.#pending.clear();
    });
    ws.addEventListener("message", (m) => {
      const msg = JSON.parse(String(m.data)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown };
      if (msg.id !== undefined) {
        const p = this.#pending.get(msg.id);
        this.#pending.delete(msg.id);
        if (msg.error) p?.fail(new Error(msg.error.message));
        else p?.ok(msg.result);
      } else if (msg.method) this.#onEvent.get(msg.method)?.(msg.params);
    });
  }
  send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.#closed) return Promise.reject(new Error("Chromium stopped while it was drawing"));
    const id = ++this.#id;
    return new Promise<T>((ok, fail) => {
      this.#pending.set(id, { ok: (v) => ok(v as T), fail });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method: string, f: (params: unknown) => void) {
    this.#onEvent.set(method, f);
  }
}

/** Asks Chromium to quit (Browser.close on its browser target), waiting at most two seconds. */
async function closeBrowser(endpoint: string): Promise<void> {
  await new Promise<void>((done) => {
    const ws = new WebSocket(endpoint);
    const end = () => {
      clearTimeout(timer);
      done();
    };
    const timer = setTimeout(() => {
      ws.close();
      end();
    }, 2000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ id: 1, method: "Browser.close" })));
    ws.addEventListener("close", end);
    ws.addEventListener("error", end);
  });
}

const UNSTARTED = "Chromium stopped before it started";

interface Drawer {
  /** The page at `frame`, as a PNG. */
  draw: (frame: number) => Promise<Buffer>;
  close: () => Promise<void>;
}

/** A headless Chromium of its own with the page loaded, ready to be seeked and drawn. `profile` is a folder it makes. */
async function open(r: FramesRequest, browser: string, profile: string, signal?: AbortSignal): Promise<Drawer> {
  signal?.throwIfAborted();
  const proc = Bun.spawn(
    [
      browser,
      "--headless",
      // In the cloud's container (gVisor) the sandbox can't start; the page is still held to its own folder below.
      ...(process.platform === "darwin" ? [] : ["--no-sandbox"]),
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      // WebGL (three.js) needs a GPU or Chromium's software one, which it no longer falls back to unasked.
      "--enable-unsafe-swiftshader",
      ...(ON_MAC ? [] : ["--disable-gpu"]),
      // Else each screenshot waits for the screen's next refreshes: three times as long a frame.
      "--disable-frame-rate-limit",
      // Google Chrome runs from a temporary copy of itself; several starting at once can remove each other's.
      "--disable-features=MacAppCodeSignClone",
      "--mute-audio",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdout: "ignore", stderr: "pipe" },
  );
  const stop = () => proc.kill();
  signal?.addEventListener("abort", stop);
  // Beacon quitting mid-drawing (or a test run ending) takes this Chrome with it, not left running headless.
  process.on("exit", stop);
  const reader = proc.stderr.getReader();
  let endpoint: string | undefined;
  const close = async () => {
    signal?.removeEventListener("abort", stop);
    process.off("exit", stop);
    // Closed through its DevTools, so its helper processes go with it: on Linux they would otherwise keep its stderr
    // open, and this process alive, after it is killed.
    if (endpoint !== undefined) await closeBrowser(endpoint);
    await reader.cancel().catch(() => undefined);
    proc.kill();
    await Promise.race([proc.exited, Bun.sleep(5000)]);
  };
  try {
    // Chromium says where its DevTools listen on stderr.
    let said = "";
    while (endpoint === undefined) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`${UNSTARTED}: ${said.slice(-400)}`);
      said += new TextDecoder().decode(value);
      endpoint = /DevTools listening on (ws:\/\/\S+)/.exec(said)?.[1];
    }
    void (async () => {
      while (!(await reader.read().catch(() => ({ done: true }))).done);
    })();
    const port = new URL(endpoint).port;
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
    const target = targets.find((t) => t.type === "page");
    if (!target) throw new Error("Chromium opened no page");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((ok, fail) => {
      ws.addEventListener("open", () => ok(), { once: true });
      ws.addEventListener("error", () => fail(new Error("couldn't reach Chromium")), { once: true });
    });
    const cdp = new Cdp(ws);

    const page = pathToFileURL(r.page).href;
    const folder = pathToFileURL(join(r.page, "..")).href + "/";
    // Every request passes here: other files and navigations away are refused, the page's own folder and the web aren't.
    cdp.on("Fetch.requestPaused", (p) => {
      const { requestId, request, resourceType } = p as { requestId: string; request: { url: string }; resourceType: string };
      const url = request.url;
      const allowed = resourceType === "Document" ? url === page : url.startsWith("file:") ? url.startsWith(folder) : /^(https?|data|blob):/.test(url);
      cdp.send(allowed ? "Fetch.continueRequest" : "Fetch.failRequest", allowed ? { requestId } : { requestId, errorReason: "AccessDenied" }).catch(() => undefined);
    });
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await cdp.send("Page.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: CATCH });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: r.width, height: r.height, deviceScaleFactor: 1, mobile: false });
    // A transparent page where it sets no background, as WebKit's drawsBackground = false gives.
    await cdp.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    // Animations move only by seeking: one left running until its first seek could be drawn a little late in frame 0.
    await cdp.send("Animation.enable");
    await cdp.send("Animation.setPlaybackRate", { playbackRate: 0 });
    const loaded = new Promise<void>((ok) => cdp.on("Page.loadEventFired", () => ok()));
    const nav = await cdp.send<{ errorText?: string }>("Page.navigate", { url: page });
    if (nav.errorText) throw new Error(`the page didn't load: ${nav.errorText}`);
    await loaded;
    const broke = await cdp.send<{ result: { value?: string } }>("Runtime.evaluate", { expression: "window.__beaconError ?? ''" });
    if (broke.result.value) throw new Error(`the page's script failed as it loaded: ${broke.result.value}`);

    const draw = async (frame: number) => {
      signal?.throwIfAborted();
      const seek = await cdp.send<{ exceptionDetails?: { text: string; exception?: { description?: string } } }>("Runtime.evaluate", { expression: `(${SEEK})(${frame / r.fps})`, awaitPromise: true });
      const wrong = seek.exceptionDetails;
      if (wrong) throw new Error(`the page's script failed at frame ${frame}: ${(wrong.exception?.description ?? wrong.text).split("\n")[0]!.replace(/^Error: /, "")}`);
      const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png", optimizeForSpeed: true, clip: { x: 0, y: 0, width: r.width, height: r.height, scale: 1 } });
      return Buffer.from(shot.data, "base64");
    };
    return { draw, close };
  } catch (e) {
    await close();
    throw e;
  }
}

/**
 * Whether two drawings of a frame are one picture. Chromium rounds what it has cached (blurs, scaled text) a little
 * differently by what it drew before, so a few levels anywhere, or an edge pixel here and there, is still the same.
 */
async function samePicture(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all(
    [a, b].map(async (png) => {
      const proc = spawn([...ffmpegArgs(), "-i", png, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { stdout: "pipe", stderr: "ignore" });
      return new Response(proc.stdout).bytes();
    }),
  );
  if (!x!.length || x!.length !== y!.length) return false;
  let off = 0;
  for (let i = 0; i < x!.length; i++) {
    if (Math.abs(x![i]! - y![i]!) <= 8) continue;
    off++;
    i |= 3;
  }
  return off <= x!.length / 4 / 40_000;
}

/** Fewer frames than this aren't worth another Chromium's start. */
const PART = 24;
/** How many Chromiums share a drawing: a quarter of the Mac's cores, at most 4. One off a Mac, where each draws on the CPU. */
const drawers = (frames: number) => (ON_MAC ? Math.max(1, Math.min(4, Math.floor(availableParallelism() / 4), Math.floor(frames / PART))) : 1);

/**
 * beacon-html's work by headless Chromium: the page's frames with their transparency, `out`/f00000.png…, `progress(n)`
 * as each is drawn. The page may load only itself and what sits in its own folder, so it can't read other files or be
 * navigated away; it can fetch from the web for its fonts and images, as it can in WebKit.
 *
 * Several Chromiums each draw a run of frames. That needs each frame to follow from its time alone, as the contract
 * asks but nothing enforces, so the frame where two runs meet is drawn by both: where they differ (a trail built up
 * frame by frame, Math.random), the earlier one goes on in order to the end.
 */
export async function chromiumFrames(r: FramesRequest, progress?: (frame: number) => void, browser?: string, parts = drawers(r.frames)): Promise<void> {
  const signal = jobSignal();
  const program = browser ?? chromium();
  const starts = Array.from({ length: parts + 1 }, (_, i) => Math.round((i * r.frames) / parts));
  const file = (frame: number) => join(r.out, `f${String(frame).padStart(5, "0")}.png`);
  const opened: Promise<Drawer>[] = [];
  let failed = false;
  let done = 0;
  try {
    const runs = await Promise.all(
      starts.slice(0, -1).map(async (from, i) => {
        const profile = join(r.out, "..", `chromium-profile-${i}`);
        const opening = open(r, program, profile, signal).catch((e: Error) => {
          if (failed || signal?.aborted || !e.message.startsWith(UNSTARTED)) throw e;
          return open(r, program, `${profile}-again`, signal);
        });
        opened.push(opening);
        try {
          const drawer = await opening;
          const end = starts[i + 1]!;
          let first: Buffer | undefined;
          for (let frame = from; frame < end && !failed; frame++) {
            const png = await drawer.draw(frame);
            first ??= png;
            writeFileSync(file(frame), png);
            progress?.(++done);
          }
          return { drawer, first, next: end < r.frames && !failed ? await drawer.draw(end) : undefined };
        } catch (e) {
          failed = true;
          throw e;
        }
      }),
    );
    for (const [i, run] of runs.entries()) {
      const at = starts[i + 1]!;
      if (!run.next || run.next.equals(runs[i + 1]!.first!)) continue;
      const again = join(r.out, "again.png");
      writeFileSync(again, run.next);
      if (await samePicture(file(at), again)) continue;
      writeFileSync(file(at), run.next);
      for (let frame = at + 1; frame < r.frames; frame++) writeFileSync(file(frame), await run.drawer.draw(frame));
      break;
    }
  } finally {
    failed = true;
    await Promise.all(opened.map((o) => o.then((d) => d.close(), () => undefined)));
  }
}
