import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { jobSignal } from "./tool";

/** What beacon-html reads: the page, where its frames go, and their size, rate and count. */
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
  if (window.__seek) await window.__seek(t);
  else for (const a of document.getAnimations()) { a.pause(); a.currentTime = t * 1000; }
  await document.fonts.ready;
  return true;
}`;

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
  constructor(private ws: WebSocket) {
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

/**
 * beacon-html's work off a Mac: the page's frames drawn by headless Chromium with their transparency, `out`/f00000.png…,
 * `progress(n)` after each. The page may load only itself and what sits in its own folder, so it can't read other
 * files or be navigated away; it can fetch from the web for its fonts and images, as it can in WebKit.
 */
export async function chromiumFrames(r: FramesRequest, progress?: (frame: number) => void, browser?: string): Promise<void> {
  const signal = jobSignal();
  const proc = Bun.spawn(
    [
      browser ?? chromium(),
      "--headless",
      // In the cloud's container (gVisor) the sandbox can't start; the page is still held to its own folder below.
      "--no-sandbox",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--disable-gpu",
      "--mute-audio",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${join(r.out, "..", "chromium-profile")}`,
      "about:blank",
    ],
    { stdout: "ignore", stderr: "pipe" },
  );
  const stop = () => proc.kill();
  signal?.addEventListener("abort", stop);
  // Beacon quitting mid-drawing (or a test run ending) takes this Chrome with it, not left running headless.
  process.on("exit", stop);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let endpoint: string | undefined;
  try {
    // Chromium says where its DevTools listen on stderr.
    reader = proc.stderr.getReader();
    let said = "";
    while (endpoint === undefined) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`Chromium stopped before it started: ${said.slice(-400)}`);
      said += new TextDecoder().decode(value);
      endpoint = /DevTools listening on (ws:\/\/\S+)/.exec(said)?.[1];
    }
    const draining = reader;
    void (async () => {
      while (!(await draining.read().catch(() => ({ done: true }))).done);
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
      void cdp.send(allowed ? "Fetch.continueRequest" : "Fetch.failRequest", allowed ? { requestId } : { requestId, errorReason: "AccessDenied" });
    });
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: r.width, height: r.height, deviceScaleFactor: 1, mobile: false });
    // A transparent page where it sets no background, as WebKit's drawsBackground = false gives.
    await cdp.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    const loaded = new Promise<void>((ok) => cdp.on("Page.loadEventFired", () => ok()));
    const nav = await cdp.send<{ errorText?: string }>("Page.navigate", { url: page });
    if (nav.errorText) throw new Error(`the page didn't load: ${nav.errorText}`);
    await loaded;

    for (let frame = 0; frame < r.frames; frame++) {
      signal?.throwIfAborted();
      const seek = await cdp.send<{ exceptionDetails?: { text: string } }>("Runtime.evaluate", { expression: `(${SEEK})(${frame / r.fps})`, awaitPromise: true });
      if (seek.exceptionDetails) throw new Error(`the page couldn't be seeked to frame ${frame}: ${seek.exceptionDetails.text}`);
      const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: r.width, height: r.height, scale: 1 } });
      writeFileSync(join(r.out, `f${String(frame).padStart(5, "0")}.png`), Buffer.from(shot.data, "base64"));
      progress?.(frame + 1);
    }
    ws.close();
  } finally {
    signal?.removeEventListener("abort", stop);
    process.off("exit", stop);
    // Closed through its DevTools, so its helper processes go with it: on Linux they would otherwise keep its stderr
    // open, and this process alive, after it is killed.
    if (endpoint !== undefined) await closeBrowser(endpoint);
    await reader?.cancel().catch(() => undefined);
    proc.kill();
    await Promise.race([proc.exited, Bun.sleep(5000)]);
  }
}
