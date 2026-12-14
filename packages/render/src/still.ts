import { readFileSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
import { tool } from "@beacon/media";

/** A frame the worker wrote (premultiplied RGBA PNG) as `output`'s format (.png, .jpg, .webp). */
export async function writeStill(frame: string, output: string, opts: { crop: boolean; background: [number, number, number, number]; quality?: number }): Promise<{ width: number; height: number }> {
  const png = readFileSync(frame);
  let width = png.readUInt32BE(16);
  let height = png.readUInt32BE(20);
  const decoded = Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-i", frame, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { maxBuffer: width * height * 4 + 1024 });
  if (!decoded.success) throw new Error(`reading the frame: ${decoded.stderr.toString().trim()}`);
  let px = new Uint8Array(decoded.stdout.buffer, decoded.stdout.byteOffset, width * height * 4);
  if (opts.crop) {
    let [x0, y0, x1, y1] = [width, height, -1, -1];
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (px[(y * width + x) * 4 + 3]! > 0) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    if (x1 < 0) throw new Error("the selected clips draw nothing at that time");
    const [w, h] = [x1 - x0 + 1, y1 - y0 + 1];
    const cut = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) cut.set(px.subarray(((y0 + y) * width + x0) * 4, ((y0 + y) * width + x1 + 1) * 4), y * w * 4);
    [px, width, height] = [cut, w, h];
  }
  const jpg = /^\.jpe?g$/i.test(extname(output));
  const bg = opts.background.map((c) => Math.round(c * 255));
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3]!;
    if (a === 255) continue;
    // Premultiplied as drawn: a .jpg is flattened over the project's background, the rest made straight alpha.
    if (jpg) {
      for (let c = 0; c < 3; c++) px[i + c] = Math.min(255, px[i + c]! + Math.round((bg[c]! * (255 - a)) / 255));
      px[i + 3] = 255;
    } else if (a > 0) for (let c = 0; c < 3; c++) px[i + c] = Math.min(255, Math.round((px[i + c]! * 255) / a));
  }
  const encoded = Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-i", "-", "-frames:v", "1", "-c:v", "png", "-f", "image2pipe", "-"], { stdin: px, maxBuffer: width * height * 8 + 1024 });
  if (!encoded.success) throw new Error(`writing the picture: ${encoded.stderr.toString().trim()}`);
  const quality = opts.quality ?? 90;
  const image = new Bun.Image(encoded.stdout);
  const bytes = jpg ? await image.jpeg({ quality }).bytes() : /^\.webp$/i.test(extname(output)) ? await image.webp({ quality }).bytes() : encoded.stdout;
  writeFileSync(output, bytes);
  return { width, height };
}
