import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, sep } from "node:path";
import { probeMedia, runTool, tool } from "@beacon/media";
import { COMMENT_FILES_FOLDER, type AttachedFile, type CommentFile, type Project } from "@beacon/model";
import { realPath } from "./media-copy";

/**
 * Files the user attaches to a comment (Ask AI's prompt): text and images only, copied into the project's
 * `attachments` folder, named by what is in them, so one attached twice is kept once. Never removed with the comment:
 * undoing brings it back.
 */
const TEXT = new Set([".md", ".markdown", ".txt"]);
const IMAGES: Record<string, (b: Uint8Array) => boolean> = {
  ".png": (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  ".jpg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  ".webp": (b) => Buffer.from(b.subarray(0, 4)).toString("latin1") === "RIFF" && Buffer.from(b.subarray(8, 12)).toString("latin1") === "WEBP",
};
const MEDIA = /^\.(mp4|mov|m4v|webm|mkv|avi|mp3|m4a|wav|aac|flac|aiff?|brec|trec)$/;
const MB = 1024 * 1024;
const MOST_TEXT = 0.5 * MB;
const MOST_IMAGE = 20 * MB;
/** What a model reads an image at: a longer one is shrunk to it, and further while its file is over `MOST_SENT`. */
const EDGES = [1568, 1024, 768];
const MOST_SENT = 1.6 * MB;

const kindOf = (ext: string) => (ext === ".jpeg" ? ".jpg" : ext === ".markdown" ? ".md" : ext);

/** Keeps a file (at `path`, or its bytes as base64) with the project, for a comment's `files`; throws what is wrong with it, for the user. */
export function attach(project: string, file: { name?: string; path?: string; data?: string }): CommentFile {
  const name = basename(file.name ?? file.path ?? "").slice(0, 200);
  const ext = kindOf(extname(name).toLowerCase());
  if (MEDIA.test(ext)) throw new Error(`${name}: videos and audio go in the Media Bin, where the AI can use them`);
  if (!TEXT.has(ext) && !IMAGES[ext]) throw new Error(`${name || "that"}: attach a .md or .txt file, or a PNG, JPEG or WebP image`);
  const most = TEXT.has(ext) ? MOST_TEXT : MOST_IMAGE;
  const tooBig = `${name} is too big: ${TEXT.has(ext) ? "500 KB" : "20 MB"} at most`;
  if (file.data !== undefined ? file.data.length > most * 1.4 : statSync(file.path!).size > most) throw new Error(tooBig);
  const bytes = file.data !== undefined ? Buffer.from(file.data, "base64") : readFileSync(file.path!);
  if (bytes.length > most) throw new Error(tooBig);
  if (!bytes.length) throw new Error(`${name} is empty`);
  if (TEXT.has(ext)) {
    try {
      if (new TextDecoder("utf-8", { fatal: true }).decode(bytes).includes("\0")) throw new Error("binary");
    } catch {
      throw new Error(`${name} isn't text`);
    }
  } else if (!IMAGES[ext]!(bytes)) throw new Error(`${name} isn't a ${ext.slice(1).toUpperCase()} image`);
  const dir = join(project, COMMENT_FILES_FOLDER);
  mkdirSync(dir, { recursive: true });
  const kept = `${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}${ext}`;
  // A project from someone else may have links there: written only as a new file, inside the project.
  if (!inside(project, dir)) throw new Error("the project's attachments folder is outside the project");
  const to = join(dir, kept);
  if (!existsSync(to)) writeFileSync(to, bytes, { flag: "wx" });
  return { name, file: kept };
}

const inside = (project: string, path: string) => realPath(path).startsWith(realPath(project) + sep);

/** What a comment's files hold, waiting or done: text as it is, images as a model takes them. Only these: never a path from the document. */
export async function attached(project: string, doc: Project, comment: string): Promise<AttachedFile[]> {
  const c = doc.comments.find((x) => x.id === comment) ?? doc.doneComments?.find((x) => x.id === comment);
  if (!c) throw new Error(`no comment "${comment}"; project_describe lists them`);
  return Promise.all(
    (c.files ?? []).map(async ({ name, file }): Promise<AttachedFile> => {
      const path = join(project, COMMENT_FILES_FOLDER, file);
      if (!existsSync(path)) throw new Error(`${name} isn't in the project any more`);
      if (!inside(project, path)) throw new Error(`${name} is outside the project`);
      if (TEXT.has(extname(file))) return { name, path, text: readFileSync(path, "utf8") };
      return { name, path, ...(await shrunk(path)) };
    }),
  );
}

async function shrunk(path: string): Promise<{ image: Uint8Array; mime: string }> {
  const image = readFileSync(path);
  const { streams } = (await probeMedia(path)) as { streams: { width?: number; height?: number }[] };
  const edge = Math.max(0, ...streams.flatMap((s) => [s.width ?? 0, s.height ?? 0]));
  if (edge <= EDGES[0]! && image.length <= MOST_SENT) return { image, mime: extname(path) === ".jpg" ? "image/jpeg" : `image/${extname(path).slice(1)}` };
  const dir = mkdtempSync(join(tmpdir(), "beacon-attached-"));
  try {
    const to = join(dir, "image.png");
    let out = new Uint8Array();
    for (const e of EDGES) {
      await runTool([tool("ffmpeg"), "-v", "error", "-y", "-i", path, "-vf", `scale=w='min(${e},iw)':h='min(${e},ih)':force_original_aspect_ratio=decrease`, "-frames:v", "1", to]);
      out = new Uint8Array(readFileSync(to));
      if (out.length <= MOST_SENT) break;
    }
    return { image: out, mime: "image/png" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
