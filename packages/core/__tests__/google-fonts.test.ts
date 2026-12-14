import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ensureFonts, fontFamilies, fontSample, fontsGeneration, googleFonts, refreshGoogleFonts, resetGoogleFonts } from "@beacon/media";
import { motionPage } from "@beacon/features";
import { lookOf } from "@beacon/features/src/motion/looks";
import { LocalCore } from "../src";
import released from "../../../data/google-fonts.json";

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
// Pacifico from google/fonts at the list's commit: a Google font no Mac has installed.
const PACIFICO = join(FIXTURES, "google-fonts", "Pacifico-Regular.ttf");
const dir = mkdtempSync(join(tmpdir(), "beacon-google-fonts-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** GitHub (the list, google/fonts' files) and Google's CSS API, as Beacon reads them; the font file held back until `release`. */
function standIn() {
  const seen: string[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  const list = { ...released, featured: ["Pacifico", "Inter"], families: [...released.families, ["Beacon Tampered", "ofl/pacifico", [["Pacifico-Regular.ttf", "normal", "400", "0".repeat(40)]]]] };
  const server = Bun.serve({
    port: 0,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);
      seen.push(url.pathname);
      if (url.pathname === "/list.json") return Response.json(list);
      if (url.pathname === `/files/${released.commit}/ofl/pacifico/Pacifico-Regular.ttf`) {
        await held;
        return new Response(Bun.file(PACIFICO));
      }
      if (url.pathname === "/css2") return new Response(`@font-face { font-family: '${url.searchParams.get("family")}'; src: url(http://${url.host}/sample.woff2) format('woff2'); }`);
      if (url.pathname === "/sample.woff2") return new Response(new Uint8Array([119, 79, 70, 50]));
      return new Response("not found", { status: 404 });
    },
  });
  const env = { list: process.env.BEACON_GOOGLE_FONTS, files: process.env.BEACON_GOOGLE_FONTS_FILES, css: process.env.BEACON_GOOGLE_FONTS_CSS };
  process.env.BEACON_GOOGLE_FONTS = `http://localhost:${server.port}/list.json`;
  process.env.BEACON_GOOGLE_FONTS_FILES = `http://localhost:${server.port}/files`;
  process.env.BEACON_GOOGLE_FONTS_CSS = `http://localhost:${server.port}/css2`;
  resetGoogleFonts();
  const stop = () => {
    for (const [k, v] of [["BEACON_GOOGLE_FONTS", env.list], ["BEACON_GOOGLE_FONTS_FILES", env.files], ["BEACON_GOOGLE_FONTS_CSS", env.css]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetGoogleFonts();
    server.stop(true);
  };
  return { seen, release, stop };
}

const text = (font: string) => ({ text: "Beacon", font, weight: 400, italic: false, size: 96, color: [1, 1, 1, 1], tracking: 0, lineSpacing: 0, align: "center", valign: "center" });
const callout = (font: string) => ({ type: "callout", time: 0, duration: 1, props: { callout: { shape: "text", width: 900, height: 200, cornerRadius: 8, text: text(font) } } });

test.skipIf(!existsSync(PACIFICO))(
  "a Google font a project names is downloaded quietly, checked against google/fonts' hash, drawn in the preview once it lands (a stand-in before), and drawn by an export's worker; one whose file isn't Google's is refused",
  async () => {
    const { seen, release, stop } = standIn();
    const cache = join(dir, "cache");
    const core = new LocalCore({ cacheDir: cache, configDir: join(dir, "config") });
    try {
      const h = await core.create({ path: join(dir, "fonts.beproj") });
      await core.run(h, "edit.addAnnotation", callout("Pacifico"));
      // The file is on its way: drawn in Helvetica Neue meanwhile.
      const png = async () => Buffer.from((await core.frame(h, 0.5, { width: 480 })).png);
      const before = await png();
      expect(fontFamilies()).not.toContain("Pacifico");
      const generation = fontsGeneration();
      release();
      for (let i = 0; i < 200 && !fontFamilies().includes("Pacifico"); i++) await Bun.sleep(25);
      expect(fontFamilies()).toContain("Pacifico");
      // Text laid out in the stand-in (captions' line breaks) is laid out again.
      expect(fontsGeneration()).toBeGreaterThan(generation);
      expect(readdirSync(join(cache, "fonts", "Pacifico"))).toEqual(["Pacifico-Regular.ttf"]);
      expect((await png()).equals(before)).toBe(false);
      expect(seen.filter((p) => p.endsWith("Pacifico-Regular.ttf"))).toHaveLength(1);

      // The export's worker reads the downloaded fonts when it starts.
      const exported = async (font: string, name: string) => {
        const p = await core.create({ path: join(dir, `${name}.beproj`) });
        await core.run(p, "edit.addAnnotation", callout(font));
        const out = join(dir, `${name}/`);
        await (await core.export(p, { output: out, from: 0, to: 1 / 30 })).done;
        await core.close(p);
        return readFileSync(join(out, readdirSync(out)[0]!));
      };
      expect((await exported("Pacifico", "pacifico")).equals(await exported("Helvetica Neue", "helvetica"))).toBe(false);

      // The list read again from GitHub: its featured fonts, kept for the next launch.
      await refreshGoogleFonts();
      expect(googleFonts().featured).toEqual(["Pacifico", "Inter"]);
      expect(existsSync(join(cache, "fonts.json"))).toBe(true);
      // A file that isn't the one google/fonts lists is never kept or used.
      expect(await ensureFonts(["Beacon Tampered"])).toBe(false);
      expect(existsSync(join(cache, "fonts", "Beacon-Tampered", "Pacifico-Regular.ttf"))).toBe(false);
      // The menu's sample: Google's subset, as a data URL.
      expect(await fontSample("Pacifico")).toBe("data:font/woff2;base64,d09GMg==");
      // A motion graphic naming it embeds the downloaded file.
      const env = { width: 400, height: 200, length: 1, look: lookOf("clean"), fallbackFont: "Helvetica Neue", timing: "speech" as const };
      expect(motionPage(`<h1 style="font: 700 80px 'Pacifico', cursive">Hi</h1>`, env)).toContain('font-family: "Pacifico"; font-style: normal');
      await core.close(h);
    } finally {
      stop();
    }
  },
  60_000,
);
