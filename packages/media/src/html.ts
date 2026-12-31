import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromiumFrames } from "./html-chromium";
import { ON_MAC, ffmpegArgs, jobSignal, runTool, tool } from "./tool";

export interface HtmlRender {
  /** The page: a whole HTML document, its animations seekable (CSS, Web Animations, or its own `window.__seek(t)`). */
  html: string;
  width: number;
  height: number;
  fps: number;
  seconds: number;
  /** Where the clip goes: a .mov, ProRes 4444 with its transparency; with `preview`, an .mp4. */
  out: string;
  /** A small opaque loop at this size in its place (a style's preview): H.264, or VP9 where the Mac's encoder isn't. */
  preview?: { width: number; height: number };
  /** 0–1 as frames are drawn. */
  progress?: (fraction: number) => void;
  /** On a Mac, a Chrome to draw it with (`chromeOnMac`): it draws CSS 3D, which WebKit's snapshots flatten. */
  chrome?: string;
}

/** Who draws the page: Chrome on a Mac when there is one, else WebKit (beacon-html); headless Chromium off a Mac. */
const drawer = (chrome?: string) => (ON_MAC && !chrome && process.env.BEACON_HTML !== "chromium" ? "webkit" : "chromium");

/**
 * An HTML page drawn frame by frame (WebKit on a Mac, Chromium off one) and made into a clip with alpha by Beacon's
 * FFmpeg: how motion graphics are rendered. The page is kept in a folder of its own while it is drawn, so it can only read
 * files put beside it.
 */
export async function renderHtml(r: HtmlRender): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "beacon-html-"));
  try {
    const page = join(dir, "page.html");
    writeFileSync(page, r.html);
    const count = Math.max(1, Math.round(r.seconds * r.fps));
    const job = { page, width: Math.round(r.width), height: Math.round(r.height), fps: r.fps, frames: count };
    // ProRes 4444 with its alpha: the Mac's hardware encoder there, FFmpeg's own (prores_ks) elsewhere.
    const prores = ON_MAC ? ["-c:v", "prores_videotoolbox", "-profile:v", "4444", "-pix_fmt", "bgra"] : ["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le"];
    const small = r.preview && [
      "-vf",
      `scale=${r.preview.width}:${r.preview.height}:flags=lanczos,format=yuv420p`,
      ...(ON_MAC ? ["-c:v", "h264_videotoolbox", "-b:v", "1200k", "-tag:v", "avc1"] : ["-c:v", "libvpx-vp9", "-b:v", "1200k"]),
      "-movflags",
      "+faststart",
    ];
    const encode = (input: string[]) => [...ffmpegArgs(), "-y", ...input, ...(small || prores), r.out];
    const drawn = async (draw: () => Promise<unknown>) => {
      try {
        await draw();
      } catch (e) {
        jobSignal()?.throwIfAborted();
        throw new Error((e as Error).message.replace(/^.*? exited with \d+: /, "").replace(/^(frame \d+ \| )+/, "").replace(/^(?!the motion graphic)/, "the motion graphic couldn't be drawn: "));
      }
    };
    if (drawer(r.chrome) === "chromium") {
      const frames = join(dir, "frames");
      mkdirSync(frames);
      await drawn(() => chromiumFrames({ ...job, out: frames }, (n) => r.progress?.(n / count), r.chrome));
      await runTool(encode(["-framerate", String(r.fps), "-i", join(frames, "f%05d.png")]));
    } else {
      const request = join(dir, "request.json");
      const raw = ["-f", "rawvideo", "-pix_fmt", "bgra", "-video_size", `${job.width}x${job.height}`, "-framerate", String(r.fps), "-i", "pipe:0"];
      writeFileSync(request, JSON.stringify({ ...job, encode: encode(raw) }));
      await drawn(() =>
        runTool([tool("beacon-html"), request], {
          onStderr: (chunk) => {
            const n = [...chunk.matchAll(/frame (\d+)/g)].at(-1)?.[1];
            if (n) r.progress?.(Number(n) / count);
          },
        }),
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
