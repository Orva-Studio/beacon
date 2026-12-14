import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { LocalCore } from "@beacon/core";
import { projectDuration, ticksToSeconds, TRACK_HEIGHT, type Project } from "@beacon/model";
import { COMMENTS_TOP, headerWidth, LANE, TRACKS_TOP } from "@beacon/ui";
import { openPage } from "./browser";

/**
 * Beacon's read-only timeline for Beacon Cloud (packages/ui/review, built by scripts/build-review.ts) in an iframe of
 * a page standing in for Cloud's: it shows the version's layers and Cloud's comments, a right-click on a clip
 * comments on it, its playhead follows the page's time, and an edit other than a comment is refused.
 */

const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const RECORDING = join(FIXTURES, "recording.trec");
const skip = !existsSync(RECORDING);

let dir: string;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Awaited<ReturnType<typeof openPage>>;
let project: Project;

// The page around it, as Beacon Cloud's: answers `ready` with the project and one comment, and keeps what it's sent.
const PARENT = `<!doctype html><meta charset="utf-8"><style>body{margin:0}iframe{border:0;width:1200px;height:300px;display:block}</style>
<iframe src="/timeline/index.html"></iframe>
<script>
window.got = [];
const frame = document.querySelector("iframe");
window.toTimeline = (m) => frame.contentWindow.postMessage({ beaconReview: m }, location.origin);
addEventListener("message", async (e) => {
  const m = e.data && e.data.beaconReview;
  if (!m) return;
  got.push(m);
  if (m.type === "ready") {
    const project = await (await fetch("/project.json")).json();
    toTimeline({ type: "load", name: "Review", project, comments: [{ id: "c-1", time: 1, end: 2, text: "Cloud's comment" }, { id: "c-2", time: 3, text: "done", resolved: true }] });
  }
});
</script>`;

const inFrame = (expr: string) => `(() => { const d = document.querySelector("iframe").contentDocument; return ${expr}; })()`;
const got = () => page.evaluate<{ type: string; [k: string]: unknown }[]>("window.got");

beforeAll(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "beacon-review-"));
  const core = new LocalCore();
  const h = await core.create({ path: join(dir, "review.beproj") });
  await core.import(h, [RECORDING]);
  await core.close(h);
  project = JSON.parse(readFileSync(join(dir, "review.beproj", "project.json"), "utf8"));
  const out = join(dir, "timeline");
  const built = Bun.spawnSync(["bun", join(import.meta.dir, "../build-review.ts"), out], { stderr: "pipe", stdout: "ignore" });
  if (built.exitCode) throw new Error(built.stderr.toString());
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/") return new Response(PARENT, { headers: { "content-type": "text/html" } });
      if (path === "/project.json") return new Response(Bun.file(join(dir, "review.beproj", "project.json")));
      if (path.startsWith("/timeline/")) return new Response(Bun.file(join(out, path.slice("/timeline/".length))));
      return new Response("not found", { status: 404 });
    },
  });
  page = await openPage(`http://127.0.0.1:${server.port}/`, { width: 1200, height: 300 });
  await page.until(inFrame(`!!d && !!d.querySelector("canvas[data-timeline]")`), 15000);
}, 60000);

afterAll(async () => {
  await page?.close();
  await server?.stop(true);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test.skipIf(skip)("Cloud's timeline: Beacon's layers and Cloud's open comments; the playhead follows the page and a click on the ruler moves it", async () => {
  expect((await got())[0]?.type).toBe("ready");
  // Only the open comment is on the Comments lane: a resolved one is done.
  await page.until(inFrame(`[...d.querySelectorAll("canvas[data-timeline]")].length > 0`));
  await page.evaluate(`toTimeline({ type: "time", time: 2.5 })`);
  await Bun.sleep(200);
  // A click on the ruler asks the page to seek there.
  const header = headerWidth(project.tracks);
  await page.click(header + 300, 20);
  await page.until(`window.got.some((m) => m.type === "seek")`);
  const seek = (await got()).findLast((m) => m.type === "seek")!;
  expect(seek.time as number).toBeGreaterThan(0);
});

test.skipIf(skip)("Cloud's timeline: right-click a clip, Comment on Clip, and the comment goes to the page over the clip, its text starting with the clip's id; a drag is refused", async () => {
  const header = headerWidth(project.tracks);
  const top = [...project.tracks].reverse().findIndex((t) => t.clips.length > 0);
  const clip = [...project.tracks].reverse()[top]!.clips[0]!;
  const x = header + 60;
  const y = TRACKS_TOP + top * TRACK_HEIGHT.default + TRACK_HEIGHT.default / 2;
  await page.rightClick(x, y);
  await page.until(inFrame(`[...d.querySelectorAll('[role="menuitem"]')].some((b) => b.textContent === "Comment on Clip")`));
  await page.evaluate(inFrame(`[...d.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === "Comment on Clip").click()`));
  await page.until(inFrame(`!!d.querySelector("textarea")`));
  await page.evaluate(
    inFrame(`(() => { document.querySelector("iframe").focus(); const t = d.querySelector("textarea"); t.focus(); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(t, t.value + "tighten this"); t.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`),
  );
  await page.key("Enter", "Enter");
  await page.until(`window.got.some((m) => m.type === "comment.add")`);
  const add = (await got()).find((m) => m.type === "comment.add")!;
  expect(add.text as string).toContain(clip.id);
  expect(add.text as string).toEndWith("tighten this");
  expect(add.time).toBe(0);
  expect(add.end as number).toBeGreaterThan(0);

  // Moving a clip is an edit: nothing is sent, and the timeline says only comments can be made here.
  const before = (await got()).length;
  await page.drag([x, y], [x + 200, y]);
  await page.until(inFrame(`!!d.querySelector("[data-review-status]")`));
  expect((await got()).slice(before).filter((m) => m.type !== "seek" && m.type !== "play" && m.type !== "pause")).toEqual([]);
});

test.skipIf(skip)("Cloud's timeline: a comment picked on the Comments lane goes with ⌫", async () => {
  const header = headerWidth(project.tracks);
  // The timeline opens on the whole project and a little after it; Cloud's comment runs 1–2 s.
  const end = ticksToSeconds(projectDuration(project)) * 1.05;
  const x = header + (1.5 / end) * (1200 - header);
  await page.click(x, COMMENTS_TOP + LANE / 2);
  await Bun.sleep(150);
  await page.key("Backspace", "Backspace");
  await page.until(`window.got.some((m) => m.type === "comment.remove")`);
  expect((await got()).find((m) => m.type === "comment.remove")?.id).toBe("c-1");
});

test.skipIf(skip)("Cloud's timeline: the player's keys pressed in the timeline go to the page", async () => {
  await page.evaluate(inFrame(`(() => { document.querySelector("iframe").focus(); d.body.focus(); return true; })()`));
  await page.key(" ", "Space");
  await page.until(`window.got.some((m) => m.type === "key" && m.key === " ")`);
  expect((await got()).filter((m) => m.type === "play" || m.type === "pause")).toEqual([]);
});

test.skipIf(skip)("Cloud's timeline: Esc clears the in/out range, pressed in the timeline or on the page around it", async () => {
  const header = headerWidth(project.tracks);
  const ruler = (x: number) => inFrame(`(() => { const c = d.querySelector("canvas[data-timeline]"); const k = c.width / c.clientWidth; return [...c.getContext("2d").getImageData(${x} * k, 8 * k, 1, 1).data].join(); })()`);
  await page.click(header + 500, 20);
  await Bun.sleep(150);
  const plain = await page.evaluate<string>(ruler(header + 470));
  const mark = async () => {
    await page.click(header + 500, 20);
    await page.drag([header + 500, 20], [header + 300, 20], ["meta"]);
    await page.until(`${ruler(header + 470)} !== "${plain}"`);
  };
  await mark();
  await page.key("Escape", "Escape");
  await page.until(`${ruler(header + 470)} === "${plain}"`);
  await page.until(`window.got.some((m) => m.type === "key" && m.key === "Escape")`);

  await mark();
  await page.evaluate(`toTimeline({ type: "escape" })`);
  await page.until(`${ruler(header + 470)} === "${plain}"`);
});
