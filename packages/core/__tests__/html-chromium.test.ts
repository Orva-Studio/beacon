import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromeOnMac, chromium } from "@beacon/media/src/html-chromium";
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
