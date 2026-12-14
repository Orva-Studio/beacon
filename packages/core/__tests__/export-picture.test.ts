import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { tool } from "@beacon/media";
import { LocalCore } from "../src";

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const IMAGE = join(FIXTURES, "image.png");
const dir = mkdtempSync(join(tmpdir(), "beacon-export-picture-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A picture's size, and its pixels as straight RGBA. */
function read(path: string) {
  const probe = Bun.spawnSync([tool("ffprobe"), "-v", "error", "-show_entries", "stream=width,height,codec_name", "-of", "json", path]);
  const s = (JSON.parse(probe.stdout.toString()) as { streams: { width: number; height: number; codec_name: string }[] }).streams[0]!;
  const raw = Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { maxBuffer: 64 << 20 }).stdout;
  const at = (x: number, y: number) => [...raw.subarray((y * s.width + x) * 4, (y * s.width + x) * 4 + 4)];
  return { ...s, at };
}

test.skipIf(!existsSync(IMAGE))(
  "a selected image exports as a picture: PNG and WebP cut to what it draws with its shadow, transparent around; JPEG flattened over the background; without clips, the whole frame at `at`",
  async () => {
    const core = new LocalCore({ cacheDir: join(dir, "cache"), configDir: join(dir, "config") });
    const h = await core.create({ path: join(dir, "picture.beproj") });
    await core.run(h, "project.settings.set", { background: "#204060" });
    const clip = (await core.import(h, [IMAGE], { at: 0 })).clips[0]!;
    await core.run(h, "clip.set", { clip, props: { transform: { scaleX: 0.4, scaleY: 0.4 } } });
    const picture = async (name: string, opts: object) => {
      const output = join(dir, name);
      const job = await core.export(h, { output, ...opts });
      expect(await job.done).toMatchObject({ output, frames: 1 });
      return read(output);
    };

    const png = await picture("clip.png", { clips: [clip] });
    // The 2400×1350 image at 0.4 of its pixels, cut to its edges (a pixel of smoothing each side).
    expect(png.codec_name).toBe("png");
    expect(Math.abs(png.width - 962)).toBeLessThanOrEqual(2);
    expect(Math.abs(png.height - 542)).toBeLessThanOrEqual(2);
    expect(png.at(png.width >> 1, png.height >> 1)[3]).toBe(255);

    const webp = await picture("clip.webp", { clips: [clip], quality: 80 });
    expect(webp.codec_name).toBe("webp");
    expect([webp.width, webp.height]).toEqual([png.width, png.height]);

    // A shadow reaches past the image: it is in the picture, see-through, with the image's own colour unchanged.
    await core.run(h, "effect.add", { clip, type: "drop-shadow" });
    const shadowed = await picture("shadow.png", { clips: [clip] });
    expect(shadowed.width).toBeGreaterThan(png.width);
    const edge = shadowed.at(shadowed.width - 1, shadowed.height >> 1);
    expect(edge[3]).toBeLessThan(255);

    const jpg = await picture("clip.jpg", { clips: [clip], quality: 85 });
    expect(jpg.codec_name).toBe("mjpeg");
    expect([jpg.width, jpg.height]).toEqual([shadowed.width, shadowed.height]);
    // Where the shadow fades out the project's background shows, not black.
    const [r, g, b] = jpg.at(jpg.width - 1, 0);
    expect(b! > r! && b! > 40).toBe(true);
    expect(g).toBeGreaterThan(20);

    const frame = await picture("frame.png", { at: 0.5 });
    expect([frame.width, frame.height]).toEqual([1920, 1080]);
    expect(frame.at(2, 2).slice(0, 3)).toEqual([0x20, 0x40, 0x60]);

    // A clip one frame long: its middle is inside its only frame.
    const short = (await core.import(h, [IMAGE], { at: 3 })).clips[0]!;
    await core.run(h, "clip.trim", { clip: short, end: 3 + 1 / 30 });
    expect((await picture("one-frame.png", { clips: [short] })).width).toBeGreaterThan(100);

    await expect(core.export(h, { output: join(dir, "late.png"), at: 9999 })).rejects.toThrow("past the end");
    await core.close(h);
  },
  120_000,
);
