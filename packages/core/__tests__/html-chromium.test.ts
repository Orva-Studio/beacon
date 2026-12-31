import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromeOnMac, chromium, chromiumFrames } from "@beacon/media/src/html-chromium";
import { CONTRACT, STUDIO, page as motionPage } from "@beacon/features/src/motion/html";
import { DEFAULT_LOOK, lookOf } from "@beacon/features/src/motion/looks";
import { renderHtml, runTool, ffmpegArgs } from "@beacon/media";

const dir = mkdtempSync(join(tmpdir(), "beacon-html-chromium-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Chromium as the cloud draws pages (BEACON_CHROMIUM), else this Mac's Chrome.
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
process.env.BEACON_CHROMIUM ??= existsSync(CHROME) ? CHROME : "";
const haveChromium = (() => {
  try {
    return !!chromium();
  } catch {
    return false;
  }
})();

// A box sliding in on a transparent page, its label in a font every system has; a picture it may not read turns it red if it loads.
const PAGE = (secret: string) => `<!doctype html><html><body style="margin:0;background:transparent">
<style>
  .box { position:absolute; left:40px; top:60px; width:160px; height:80px; background:#3ee68d; border-radius:12px;
         font:bold 28px sans-serif; color:#062012; display:flex; align-items:center; justify-content:center;
         animation: slide 1s linear forwards; }
  @keyframes slide { from { transform: translateX(-200px); opacity: 0 } to { transform: translateX(0); opacity: 1 } }
</style>
<div class="box">Beacon</div>
<img src="${secret}" style="display:none" onload="document.querySelector('.box').style.background='red'">
</body></html>`;

/** The clip at 1.1 s (the box slid in) as RGBA, 320x200. */
async function lastFrame(mov: string): Promise<Uint8Array> {
  const out = join(dir, `${Math.random()}.rgba`);
  await runTool([...ffmpegArgs(), "-y", "-ss", "1.1", "-i", mov, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", out]);
  return new Uint8Array(await Bun.file(out).arrayBuffer());
}
const px = (f: Uint8Array, x: number, y: number) => Array.from(f.subarray((y * 320 + x) * 4, (y * 320 + x) * 4 + 4));

test.skipIf(!haveChromium)(
  "motion graphics off a Mac: Chromium draws a page as WebKit does (the animation seeked, the background transparent, the same picture within a few levels), into ProRes 4444 with alpha; the page can't read files outside its folder",
  async () => {
    // A picture beside the test, not beside the page: neither drawer may show it.
    const secret = join(dir, "secret.png");
    writeFileSync(secret, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", "base64"));
    const html = PAGE(`file://${secret}`);
    const frames: Record<string, Uint8Array> = {};
    for (const drawer of ["webkit", "chromium"] as const) {
      process.env.BEACON_HTML = drawer;
      const out = join(dir, `${drawer}.mov`);
      await renderHtml({ html, width: 320, height: 200, fps: 10, seconds: 1.2, out });
      frames[drawer] = await lastFrame(out);
    }
    process.env.BEACON_HTML = "webkit";
    const [webkit, chrome] = [frames.webkit!, frames.chromium!];
    // Transparent where the page draws nothing; the box opaque and green once it has slid in (red: the outside picture loaded).
    for (const f of [webkit, chrome]) {
      expect(px(f, 5, 5)[3]).toBe(0);
      expect(px(f, 300, 190)[3]).toBe(0);
      const [r, g, b, a] = px(f, 60, 70);
      expect(a).toBe(255);
      // Green, not red: ProRes's colour conversion moves the shade a little, a loaded picture would turn it red.
      expect(g! - r!).toBeGreaterThan(100);
      expect(g! - b!).toBeGreaterThan(40);
    }
    // The same picture: mean difference over every channel under 3 levels in 255 (text antialiasing differs a little).
    let sum = 0;
    for (let i = 0; i < webkit.length; i++) sum += Math.abs(webkit[i]! - chrome[i]!);
    expect(sum / webkit.length).toBeLessThan(3);
  },
  60_000,
);

// Three.js pages draw through WebGL: without it the page throws as it loads and every frame comes out empty.
const WEBGL = `<!doctype html><html><body style="margin:0"><canvas id="c" width="320" height="200" style="display:block"></canvas><script>
const gl = document.getElementById("c").getContext("webgl2", { alpha: true, preserveDrawingBuffer: true });
window.__seek = (t) => { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, t < 0.5 ? 0 : 160, 200); gl.clearColor(0, 0, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.disable(gl.SCISSOR_TEST); };
</script></body></html>`;

test.skipIf(!haveChromium)(
  "Chromium draws WebGL (three.js motion graphics): each frame seeked, transparent where nothing is drawn",
  async () => {
    const out = join(dir, "webgl.mov");
    await renderHtml({ html: WEBGL, width: 320, height: 200, fps: 10, seconds: 1.2, out, chrome: chromium() });
    const f = await lastFrame(out);
    const [r, g, b, a] = px(f, 80, 100);
    expect(a).toBe(255);
    expect(b! - r!).toBeGreaterThan(150);
    expect(b! - g!).toBeGreaterThan(150);
    expect(px(f, 240, 100)[3]).toBe(0);
  },
  60_000,
);

// Half-transparent orange, moving from the first instant, so a frame drawn late shows.
const GLASS = `<!doctype html><html><body style="margin:0"><style>div{position:absolute;left:0;top:0;width:100px;height:200px;background:rgba(255,128,0,.5);animation:m 1s linear both}@keyframes m{to{transform:translateX(200px)}}</style><div></div></body></html>`;

test.skipIf(process.platform !== "darwin" || !haveChromium)(
  "both drawers: a half-transparent colour keeps its colour and alpha, the first frame is the page at 0 s every time, and each frame is in its place",
  async () => {
    const saved = process.env.BEACON_HTML;
    process.env.BEACON_HTML = "webkit";
    try {
      const frames = async (name: string, chrome?: string) => {
        const [out, raw] = [join(dir, `${name}.mov`), join(dir, `${name}.rgba`)];
        await renderHtml({ html: GLASS, width: 320, height: 200, fps: 10, seconds: 0.6, out, ...(chrome ? { chrome } : {}) });
        await runTool([...ffmpegArgs(), "-y", "-i", out, "-f", "rawvideo", "-pix_fmt", "rgba", raw]);
        return new Uint8Array(await Bun.file(raw).arrayBuffer());
      };
      const size = 320 * 200 * 4;
      const runs = [await frames("glass-webkit"), ...(await Promise.all([1, 2, 3, 4].map((n) => frames(`glass-chrome-${n}`, chromium()))))];
      for (const all of runs) {
        expect(all.length).toBe(size * 6);
        const [r, g, b, a] = px(all.subarray(0, size), 50, 100);
        expect(Math.abs(a! - 128)).toBeLessThan(4);
        expect(Math.abs(r! - 255)).toBeLessThan(20);
        expect(Math.abs(g! - 128)).toBeLessThan(20);
        expect(b!).toBeLessThan(20);
        // Moved 20 px a frame: its left edge is where the clock says, from exactly 0.
        for (let n = 0; n < 6; n++) {
          const f = all.subarray(n * size, (n + 1) * size);
          if (n) expect(px(f, n * 20 - 4, 100)[3]).toBeLessThan(8);
          expect(px(f, n * 20 + 1, 100)[3]).toBeGreaterThan(110);
          expect(px(f, n * 20 + 98, 100)[3]).toBeGreaterThan(110);
          expect(px(f, n * 20 + 104, 100)[3]).toBeLessThan(8);
        }
      }
      // An encoder that can't write says why, rather than the drawer dying unexplained.
      const nowhere = renderHtml({ html: GLASS, width: 320, height: 200, fps: 10, seconds: 0.6, out: join(dir, "no-such-folder", "x.mov") });
      expect(nowhere).rejects.toThrow(/No such file or directory/);
      await nowhere.catch(() => {});
    } finally {
      if (saved === undefined) delete process.env.BEACON_HTML;
      else process.env.BEACON_HTML = saved;
    }
  },
  60_000,
);

// A box where the clock says, in a page that also counts its own frames: `kept` draws by the time alone, else by the count.
const STEPS = (kept: boolean) => `<!doctype html><html><body style="margin:0"><canvas id="c" width="320" height="200" style="display:block"></canvas><script>
const g = document.getElementById("c").getContext("2d"); let n = 0;
window.__seek = (t) => { const x = ${kept ? "Math.round(t * 60)" : "n++"}; g.clearRect(0, 0, 320, 200); g.fillStyle = "#00f"; g.fillRect(x, 0, 40, 200); };
</script></body></html>`;

test.skipIf(!haveChromium)(
  "a drawing shared between Chromiums has every frame in its place; a page that builds each frame on the one before is drawn as if by one",
  async () => {
    for (const kept of [true, false]) {
      const at = mkdtempSync(join(dir, "parts-"));
      const [page, out] = [join(at, "page.html"), join(at, "frames")];
      mkdirSync(out);
      writeFileSync(page, STEPS(kept));
      let last = 0;
      await chromiumFrames({ page, out, width: 320, height: 200, fps: 60, frames: 100 }, (n) => (last = n), chromium(), 4);
      expect(last).toBe(100);
      const raw = join(at, "all.rgba");
      await runTool([...ffmpegArgs(), "-y", "-i", join(out, "f%05d.png"), "-f", "rawvideo", "-pix_fmt", "rgba", raw]);
      const all = new Uint8Array(await Bun.file(raw).arrayBuffer());
      const size = 320 * 200 * 4;
      expect(all.length).toBe(size * 100);
      for (let n = 0; n < 100; n++) {
        const f = all.subarray(n * size, (n + 1) * size);
        expect([n, px(f, n, 100)[3], px(f, n + 39, 100)[3], px(f, n + 40, 100)[3]]).toEqual([n, 255, 255, 0]);
      }
    }
  },
  60_000,
);

test.skipIf(process.platform !== "darwin" || !haveChromium)(
  "a page whose script fails says so, as it loads or at a frame, in both drawers, rather than leaving an empty clip",
  async () => {
    const saved = process.env.BEACON_HTML;
    process.env.BEACON_HTML = "webkit";
    try {
      const pages = [
        { html: "<!doctype html><body><script>const scene = missingThing.scene; window.__seek = () => {};</script></body>", why: /couldn't be drawn: the page's script failed as it loaded: .*(missingThing|a script stopped as the page loaded)/ },
        { html: "<!doctype html><body><script>window.__seek = (t) => { if (t > 0.25) lateThing(); };</script></body>", why: /couldn't be drawn: the page's script failed at frame 3: .*lateThing/ },
      ];
      for (const { html, why } of pages)
        for (const chrome of [undefined, chromium()]) {
          const drawing = renderHtml({ html, width: 320, height: 200, fps: 10, seconds: 0.6, out: join(dir, "failed.mov"), ...(chrome ? { chrome } : {}) });
          await expect(drawing).rejects.toThrow(why);
        }
    } finally {
      if (saved === undefined) delete process.env.BEACON_HTML;
      else process.env.BEACON_HTML = saved;
    }
  },
  60_000,
);

const STUDIO_PAGE = `<script>${STUDIO}
const renderer = new THREE.WebGLRenderer({ alpha: true, preserveDrawingBuffer: true }); renderer.setSize(320, 200); renderer.shadowMap.enabled = true; document.querySelector("#beacon-stage").appendChild(renderer.domElement); renderer.domElement.style.display = "block";
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1.6, 0.1, 20); camera.position.set(0, 0, 5);
const light = new THREE.SpotLight(0xffffff, 60, 0, 1, 1); light.position.set(-1.5, 1.5, 4); light.castShadow = true; scene.add(light, light.target);
const wall = new THREE.Mesh(new THREE.PlaneGeometry(3, 2.4), new THREE.MeshStandardMaterial({ color: 0xffffff })); wall.receiveShadow = true;
const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.1), new THREE.MeshStandardMaterial({ color: 0xff0000 })); box.position.z = 1; box.castShadow = true; scene.add(wall, box);
const draw = studio(renderer, scene, camera, [{ light, width: 1.2, height: 1.2 }]); window.__frame = () => draw();
</script>`;

test.skipIf(process.platform !== "darwin" || !haveChromium)(
  "the contract's studio helper runs as pasted, in both drawers: the scene lit, transparent around it, its shadow soft",
  async () => {
    expect(CONTRACT).toContain(STUDIO);
    const saved = process.env.BEACON_HTML;
    process.env.BEACON_HTML = "webkit";
    try {
      const html = motionPage(STUDIO_PAGE, { width: 320, height: 200, length: 1.2, look: lookOf(DEFAULT_LOOK), fallbackFont: "Inter", timing: "together" });
      for (const chrome of [undefined, chromium()]) {
        const out = join(dir, "studio.mov");
        await renderHtml({ html, width: 320, height: 200, fps: 10, seconds: 1.2, out, ...(chrome ? { chrome } : {}) });
        const f = await lastFrame(out);
        expect(px(f, 4, 4)[3]).toBe(0);
        const [r, g] = px(f, 160, 100);
        expect(r! - g!).toBeGreaterThan(100);
        // Down and right of the box, lit wall to shadow in many small steps: one hard-edged shadow has only a few shades.
        const shades = new Set(Array.from({ length: 90 }, (_, i) => px(f, 150 + i, 134)[0]!));
        expect(shades.size).toBeGreaterThan(20);
      }
    } finally {
      if (saved === undefined) delete process.env.BEACON_HTML;
      else process.env.BEACON_HTML = saved;
    }
  },
  60_000,
);

// A cube in CSS 3D seen from above: its top face is where WebKit's snapshot, which flattens 3D, draws nothing.
const CUBE = `<!doctype html><html><body style="margin:0;background:#123"><div style="perspective:800px;width:640px;height:360px;display:flex;align-items:center;justify-content:center"><div style="width:200px;height:200px;transform-style:preserve-3d;transform:rotateX(-25deg) rotateY(35deg)">
<div style="position:absolute;width:200px;height:200px;background:#e63;transform:translateZ(100px)"></div>
<div style="position:absolute;width:200px;height:200px;background:#3a6;transform:rotateY(90deg) translateZ(100px)"></div>
<div style="position:absolute;width:200px;height:200px;background:#36e;transform:rotateX(90deg) translateZ(100px)"></div>
</div></div></body></html>`;

test.skipIf(process.platform !== "darwin" || !existsSync(CHROME))(
  "on a Mac with Chrome, motion graphics are drawn by it (headless, unseen): CSS 3D that WebKit flattens is kept; BEACON_HTML=webkit, BEACON_CHROMIUM and a downloaded Chrome choose as they say",
  async () => {
    const saved = { html: process.env.BEACON_HTML, chromium: process.env.BEACON_CHROMIUM };
    try {
      process.env.BEACON_HTML = "webkit";
      expect(chromeOnMac("/no/such/chrome")).toBeUndefined();
      delete process.env.BEACON_HTML;
      delete process.env.BEACON_CHROMIUM;
      expect(chromeOnMac()).toBe(CHROME);
      process.env.BEACON_CHROMIUM = "/no/such/chrome";
      expect(chromeOnMac(CHROME)).toBeUndefined();
      process.env.BEACON_HTML = "webkit";
      const blue = async (chrome?: string) => {
        const out = join(dir, `cube-${chrome ? "chrome" : "webkit"}.mov`);
        await renderHtml({ html: CUBE, width: 640, height: 360, fps: 10, seconds: 0.2, out, ...(chrome ? { chrome } : {}) });
        const raw = join(dir, `${Math.random()}.rgba`);
        await runTool([...ffmpegArgs(), "-y", "-i", out, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", raw]);
        const f = new Uint8Array(await Bun.file(raw).arrayBuffer());
        const [r, g, b] = Array.from(f.subarray((80 * 640 + 300) * 4, (80 * 640 + 300) * 4 + 3));
        return b! - r! > 100 && b! - g! > 60;
      };
      expect(await blue(CHROME)).toBe(true);
      expect(await blue()).toBe(false);
    } finally {
      for (const [k, v] of [["BEACON_HTML", saved.html], ["BEACON_CHROMIUM", saved.chromium]] as const) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  },
  60_000,
);

test.skipIf(process.platform !== "darwin" || !existsSync(CHROME))("on a Mac, Chrome draws with its sandbox on: the pages are an AI's or the user's", async () => {
  const [args, browser, page, out] = ["sandbox-args.txt", "chrome-args", "sandbox.html", "sandbox-frames"].map((f) => join(dir, f)) as [string, string, string, string];
  writeFileSync(browser, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${args}'\nexec '${CHROME}' "$@"\n`, { mode: 0o755 });
  writeFileSync(page, "<!doctype html><html><body>Hi</body></html>");
  mkdirSync(out);
  await chromiumFrames({ page, out, width: 64, height: 64, fps: 30, frames: 3 }, undefined, browser);
  expect(existsSync(join(out, "f00002.png"))).toBe(true);
  expect(readFileSync(args, "utf8")).toContain("--headless");
  expect(readFileSync(args, "utf8")).not.toContain("--no-sandbox");
}, 30_000);
