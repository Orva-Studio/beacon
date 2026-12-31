import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { asAuthor, LocalCore } from "@beacon/core";
import { DerivedData } from "@beacon/render";
import { assetName, EASINGS, ease, evaluate, keysLabel, mediaBounds, mediaTimeAt, resolveProps, projectDuration, secondsToTicks, ticksToSeconds, trimBounds, type Clip, type SourceDef } from "@beacon/model";
import { openPage } from "./browser";
import { serveUi } from "./serve";
import { setOpenPage } from "../../packages/features/src/cloud/auth";
import { signInStandIn } from "../../packages/core/__tests__/helpers/cloud-sign-in";
import { tool } from "@beacon/media";
import { regionOfClip } from "@beacon/features";
import { BAND, clipBox, COMMENTS_TOP, cornerButtons, DEFAULT_EXPORT, exportFileChoices, exportOptions, headerIcons, headerWidth, LANE, recordingTitle, RULER, TRACKS_TOP } from "@beacon/ui";

/**
 * The editor's flows, driven in headless Chromium against a LocalCore (no window, no screen): what was
 * rehearsed by hand each session, kept so it can't quietly break. A real recording, read only.
 */
const FIXTURES = process.env.BEACON_FIXTURES ?? join(homedir(), "beacon-fixtures");
const RECORDING = join(FIXTURES, "recording.trec");
const skip = ![RECORDING, join(FIXTURES, "video.mp4"), join(FIXTURES, "audio.m4a")].every(existsSync);

let dir = "";
let ui: Awaited<ReturnType<typeof serveUi>>;
let page: Awaited<ReturnType<typeof openPage>>;

const clips = () => ui.core.doc(ui.handle).tracks.flatMap((t) => t.clips);
const clip = (id: string) => clips().find((c) => c.id === id)!;
const run = (command: string, args: unknown = {}) => ui.core.run(ui.handle, command, args);
const session = () => ui.core.session(ui.handle);
const has = (selector: string) => page.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(selector)})`);
const centre = (selector: string) =>
  page.evaluate<[number, number]>(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: "nearest", inline: "nearest" }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
/** Types into the focused field as a person would (React sees it). */
const type = (text: string) => page.evaluate(`(() => { document.activeElement.select?.(); document.execCommand('insertText', false, ${JSON.stringify(text)}); })()`);
const select = async (ids: string[]) => {
  await run("selection.set", { clips: ids, linked: false });
  await Bun.sleep(300);
};
/** The timeline canvas on the page. */
const timelineBox = () => page.evaluate<{ x: number; y: number; w: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; })()`);
/** Where a clip's row is on the timeline canvas (its top and height), and where a time is across it, in canvas points. */
const timelinePlaces = async (clipId: string) => {
  const s = await session();
  const tracks = ui.core.doc(ui.handle).tracks;
  const row = tracks.length - 1 - tracks.findIndex((t) => t.clips.some((k) => k.id === clipId));
  const [box, header] = [await timelineBox(), headerWidth(tracks)];
  return { ...clipBox(row, s.timeline.trackHeight, s.timeline.top ?? 0), xAt: (t: number) => header + ((t - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header), box };
};
/** Where a clip's middle (or its visible part's) is on the page. */
const timelineClipCentre = async (id: string): Promise<[number, number]> => {
  const { box, xAt, y, h } = await timelinePlaces(id);
  const c = clip(id);
  const s = await session();
  const [a, b] = [Math.max(ticksToSeconds(c.start), s.timeline.start), Math.min(ticksToSeconds(c.start + c.duration), s.timeline.end)];
  return [box.x + xAt((a + b) / 2), box.y + y + h / 2];
};
/** Page code reading a timeline canvas pixel's RGB (canvas points) as "r,g,b". */
const timelinePixel = (x: number, y: number) =>
  `(() => { const c = document.querySelector('canvas[data-timeline]'); const k = c.width / c.getBoundingClientRect().width; return [...c.getContext('2d').getImageData(Math.round(${x} * k), Math.round(${y} * k), 1, 1).data].slice(0, 3).join(); })()`;
/** Waits until what the page sends back (a menu, settings) has arrived, rather than for a fixed time. */
/** Until no motion graphic is being written or made (a drawing on its way). */
const motionIdle = async (ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const m = (await session()).features.motion as { making: string[]; writing: string[] } | undefined;
    if (!m?.making.length && !m?.writing.length) return;
    await Bun.sleep(50);
  }
};
const arrived = async (ok: () => boolean | Promise<boolean>, ms = 5000) => {
  for (const end = Date.now() + ms; !(await ok()) && Date.now() < end; ) await Bun.sleep(20);
};
let screen: Clip;
let callout: Clip;
/** Send to AI's stand-in app: counts its runs, and finishes each when the test writes its go file. */
let aiStandIn = "";
const terminals: string[] = [];

beforeAll(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "beacon-e2e-"));
  const core = new LocalCore();
  const h = await core.create({ path: join(dir, "e2e.beproj") });
  await core.import(h, [RECORDING]);
  await core.run(h, "edit.addAnnotation", { preset: "text" });
  await core.captureFrame(h, 1);
  await core.close(h);
  aiStandIn = join(dir, "ai-stand-in");
  writeFileSync(
    aiStandIn,
    `#!${process.execPath}\nimport { appendFileSync, existsSync, rmSync } from "node:fs";\nappendFileSync(${JSON.stringify(join(dir, "ai-runs.txt"))}, process.argv.slice(2).join(" ").slice(0, 60) + "\\n");\nconst go = ${JSON.stringify(join(dir, "ai.go"))};\nwhile (!existsSync(go)) await Bun.sleep(20);\nrmSync(go);\nconsole.log("done");\n`,
    { mode: 0o755 },
  );
  ui = await serveUi(join(dir, "e2e.beproj"), { ai: { clis: { claude: aiStandIn }, openInTerminal: (f) => terminals.push(f) } });
  page = await openPage(ui.url);
  await page.until("document.querySelectorAll('[data-asset]').length >= 2", 15000);
  screen = clips().find((c) => c.type === "screen")!;
  callout = clips().find((c) => c.type === "callout")!;
}, 60000);

// A flow that fails part way can leave a dialog open, and every flow after it would run under it: closed here.
afterEach(async () => {
  if (skip || !page) return;
  for (let i = 0; i < 3 && (await page.evaluate<boolean>("!!document.querySelector('[data-modal]')").catch(() => false)); i++) {
    await page.evaluate("document.querySelector('[data-modal]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await Bun.sleep(100);
  }
  // A finished task's toast waits while hovered, and the page's pointer stays where a flow left it: one that came up
  // under it stayed over the inspector, and the Monitor flow's click on Focus landed on it.
  await page.evaluate("for (const t of window.harness.replica.get().tasks) if (t.state !== 'running') window.harness.replica.dismissTask(t.id)").catch(() => {});
});

afterAll(async () => {
  if (skip) return;
  page.close();
  await ui.close();
  rmSync(dir, { recursive: true, force: true });
});

test.skipIf(skip)("Go to start and Go to end beside the transport move the playhead to the timeline's start and end, and scroll the timeline to it at the same zoom", async () => {
  const end = ticksToSeconds(projectDuration(ui.core.doc(ui.handle)));
  const at = async () => (await session()).playhead;
  const view = async () => (await session()).timeline;
  const shown = (v: { start: number; end: number }, t: number) => t >= v.start && t <= v.end;
  // Zoomed in on the first tenth: the end is off screen.
  await run("timeline.view", { start: 0, end: end / 10 });
  await run("playhead.set", { time: end / 20 });
  const span = (await view()).end - (await view()).start;
  await page.click(...(await centre('[data-transport="end"]')));
  for (let i = 0; i < 50 && Math.abs((await at()) - end) > 0.05; i++) await Bun.sleep(50);
  expect(await at()).toBeCloseTo(end, 1);
  expect(shown(await view(), await at())).toBe(true);
  expect((await view()).end - (await view()).start).toBeCloseTo(span, 3);
  await page.click(...(await centre('[data-transport="start"]')));
  for (let i = 0; i < 50 && (await at()) > 0.01; i++) await Bun.sleep(50);
  expect(await at()).toBe(0);
  expect((await view()).start).toBe(0);
  // Landing on screen already, the view stays put.
  await run("timeline.view", { start: 0, end: end / 2 });
  await run("playhead.set", { time: end / 4 });
  const before = await view();
  await run("playhead.jump", { to: "start" });
  expect(await view()).toEqual(before);
});

test.skipIf(skip)("value boxes clamp: typing past 100% or stepping past it stays at 100%", async () => {
  await select([callout.id]);
  await run("inspector.tab", { tab: "callout" });
  await page.until("[...document.querySelectorAll('span')].some(s => s.textContent === 'Opacity')");
  await page.evaluate(`[...document.querySelectorAll('span')].find(s => s.textContent === 'Opacity').parentElement.querySelector('span.cursor-text').click()`);
  await page.until("document.activeElement?.tagName === 'INPUT'");
  await type("210");
  expect(await page.evaluate<string>("document.activeElement.value")).toBe("100");
  await page.key("ArrowUp", "ArrowUp");
  expect(await page.evaluate<string>("document.activeElement.value")).toBe("100");
  await page.key("Escape", "Escape");
});

test.skipIf(skip)("a text annotation's Line Spacing and Outline: the Line Spacing slider sets it, Thickness shows once the outline has a colour, each change one undo step", async () => {
  await select([callout.id]);
  await run("inspector.tab", { tab: "callout" });
  const text = () => (clip(callout.id).props.callout as { text: { lineSpacing: number; outline?: { color: number[]; width: number } } }).text;
  const label = (name: string) => `[...document.querySelectorAll('span')].some((s) => s.textContent === '${name}')`;
  const farRight = (name: string) =>
    page.evaluate<{ x: number; y: number }>(`(() => { const hit = [...document.querySelectorAll('[data-slider-hit]')].find((h) => { for (let e = h.parentElement; e; e = e.parentElement) if (e.firstElementChild?.tagName === 'SPAN' && e.firstElementChild.textContent === '${name}') return true; return false; }); hit.scrollIntoView({ block: 'center' }); const b = hit.getBoundingClientRect(); return { x: b.x + b.width - 2, y: b.y + b.height / 2 }; })()`);
  await page.until(label("Line Spacing"));
  expect(await page.evaluate<boolean>(label("Thickness"))).toBe(false);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const spacing = await farRight("Line Spacing");
  await page.click(spacing.x, spacing.y);
  await arrived(() => text().lineSpacing > 150);
  await run("clip.set", { clips: [callout.id], props: { callout: { text: { ...text(), outline: { color: [0, 0, 0, 1], width: 4 } } } } });
  await page.until(label("Thickness"));
  const thickness = await farRight("Thickness");
  await page.click(thickness.x, thickness.y);
  await arrived(() => (text().outline?.width ?? 0) > 30);
  expect(text().outline!.color).toEqual([0, 0, 0, 1]);
  expect((await ui.core.history(ui.handle)).undo.length - steps).toBe(3);
  for (let k = 0; k < 3; k++) await ui.core.undo(ui.handle);
  expect(text().lineSpacing).toBe(0);
  expect(text().outline).toBeUndefined();
});

test.skipIf(skip)("Motion Graphics, as B-roll: the tile adds a placeholder at the playhead (nothing drawn); a prompt typed and Made is drawn from HTML into the clip with its transparency, one undo step; Make Again keeps the first as a take to pick; no Look or Words: its style designs it", async () => {
  // Apple's on-device model, standing in for beacon-writer: a name is a lower third, anything else a title. WebKit draws for real.
  const writer = join(dir, "motion-writer");
  writeFileSync(
    writer,
    `#!/bin/sh\nif grep -q '"kind":"idea"' "$1"; then echo '{"prompt":"A title: Hello there","why":"greets"}'; exit 0; fi\nif grep -q Sarah "$1"; then echo '{"kind":"lowerThird","text":"Sarah Chen","detail":"Head of Design","value":0,"prefix":"","suffix":"","items":[]}'; else echo '{"kind":"title","text":"Hello there","detail":"","value":0,"prefix":"","suffix":"","items":[]}'; fi\n`,
    { mode: 0o755 },
  );
  process.env.BEACON_WRITER = writer;
  try {
    await select([]);
    const steps = (await ui.core.history(ui.handle)).undo.length;
    await run("playhead.set", { time: 2 });
    await run("panel.show", { tool: "ai" });
    await page.until("!!document.querySelector('[data-ai=motion]')");
    await page.evaluate("document.querySelector('[data-ai=motion]').click()");
    await arrived(() => clips().some((c) => c.type === "motion"));
    const motion = () => clips().find((c) => c.type === "motion")!;
    const track = ui.core.doc(ui.handle).tracks.find((t) => t.clips.includes(motion()))!;
    expect(track.name).toBe("Motion graphics");
    expect(ticksToSeconds(motion().start)).toBeCloseTo(2, 3);
    expect((await session()).selection).toEqual([motion().id]);
    // Empty, it draws nothing until Made (its code isn't written on the tab).
    expect(motion().assetId).toBeUndefined();
    await page.until("!!document.querySelector('[data-motion-tab]')");
    expect(await page.evaluate<boolean>("!document.querySelector('[data-motion-code]')")).toBe(true);
    expect(await page.evaluate<boolean>("!document.querySelector('[data-motion-revise]') && !document.querySelector('[data-motion-note]')")).toBe(true);
    // Make says no price; who makes it is chosen in Settings › AI, not on the tab.
    await page.until("document.querySelector('[data-motion-make]')?.textContent === 'Make'");
    await page.until("!document.querySelector('[data-motion-planner]')");
    // Apple's model (the stand-in here) makes the rest of this flow.
    await ui.core.setPreference("motionPlanner", "apple");
    await page.until("window.harness.replica.get().preferences.find((p) => p.id === 'motionPlanner')?.value === 'apple'");
    // The tile only adds the clip: no prompt is written (no AI) until Write or Make is pressed.
    await Bun.sleep(300);
    expect(((await session()).features.motion as { writing?: string[] } | undefined)?.writing ?? []).not.toContain(motion().id);
    expect((motion().props as { motion?: { prompt?: string } }).motion?.prompt ?? "").toBe("");
    await page.evaluate(`[...document.querySelectorAll('[data-motion-source] button')].find((b) => b.textContent === 'Manual').click()`);
    await page.until("document.querySelector('[data-motion-prompt]')?.tagName === 'TEXTAREA'");
    // The Style button opens the styles, each a row; Use picks one, No Style takes it off, Esc closes.
    const openStyles = async () => {
      await page.evaluate("document.querySelector('[data-motion-style]').click()");
      await page.until("document.querySelector('[data-style-picker]')?.dataset.styleCount !== undefined");
    };
    const closeStyles = async () => {
      await page.key("Escape", "Escape");
      await page.until("!document.querySelector('[data-style-picker]')");
    };
    const listed = async () => {
      await openStyles();
      const names = await page.evaluate<string>("[...document.querySelectorAll('[data-style-name]')].map((n) => n.textContent).join()");
      await closeStyles();
      return names;
    };
    const listedSoon = async (want: string) => {
      for (let i = 0; i < 50 && (await listed()) !== want; i++) await Bun.sleep(100);
      expect(await listed()).toBe(want);
    };
    const pickStyle = async (id: string | null) => {
      await openStyles();
      await page.evaluate(id ? `document.querySelector('[data-style=${JSON.stringify(JSON.stringify(id)).slice(1, -1)}] [data-style-use]').click()` : "document.querySelector('[data-style-none]').click()");
      await page.until("!document.querySelector('[data-style-picker]')");
    };
    // Signed in to Beacon Cloud in Settings: the skills kept there are styles too, and one is picked.
    const cloud = signInStandIn();
    process.env.BEACON_CLOUD_AUTH = `http://localhost:${cloud.server.port}`;
    try {
      // Beacon's own styles, always there.
      expect(await listed()).toBe("Blue Glass,2D Pop,3D Diorama,Voxel Burst");
      ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", resources: [], preferences: await ui.core.preferences(), secrets: await ui.core.secrets(), tab: "general" });
      await page.until("!!document.querySelector('[data-section=\"ai\"]')");
      cloud.live.add("at-menu");
      await ui.core.setSecret("beacon-cloud-sign-in", JSON.stringify({ client: "c", access: "at-menu", refresh: "r", expires: Date.now() + 3600_000 }));
      await page.key("Escape", "Escape");
      await listedSoon("Blue Glass,2D Pop,3D Diorama,Voxel Burst,Paper cutout");
      await pickStyle("skl-1");
      await arrived(() => (motion().props.motion as { skill?: string }).skill === "skl-1");
      await page.until("document.querySelector('[data-motion-style]').textContent === 'Paper cutout'");
      await pickStyle(null);
      await arrived(() => !(motion().props.motion as { skill?: string }).skill);
      await page.until("document.querySelector('[data-motion-style]').textContent === 'None'");
      // Signed out, they're gone.
      await ui.core.setSecret("beacon-cloud-sign-in", null);
      await listedSoon("Blue Glass,2D Pop,3D Diorama,Voxel Burst");
    } finally {
      await ui.core.setSecret("beacon-cloud-sign-in", null);
      delete process.env.BEACON_CLOUD_AUTH;
      cloud.server.stop(true);
    }
    // Before it's made, a reference image picked in Finder is copied into the project's media and named on the tab; Remove takes it away.
    const png = join(dir, "reference.png");
    writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
    ui.chooseFile(png);
    await page.evaluate("document.querySelector('[data-motion-reference-add]').click()");
    await arrived(() => !!(motion().props.motion as { reference?: string }).reference);
    expect(ui.menus).toContain("chooseFile:png,jpg,jpeg,webp,gif");
    await page.until("(document.querySelector('[data-motion-reference]')?.textContent ?? '') === 'reference.png'");
    await page.evaluate("document.querySelector('[data-motion-reference-remove]').click()");
    await arrived(() => !(motion().props.motion as { reference?: string }).reference);
    // A skill: Import Skill… reads a SKILL.md picked in Finder into the list kept for every project, picks it on the
    // clip and for new ones; None takes it off.
    const skillDir = join(dir, "paper-cutout");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: paper-cutout\n---\n\n# Paper Cutout\n\nCream torn-paper cards on a dark ground.");
    ui.chooseFile(join(skillDir, "SKILL.md"));
    await openStyles();
    await page.evaluate("document.querySelector('[data-style-import]').click()");
    await arrived(() => !!(motion().props.motion as { skill?: string }).skill);
    // Listed in the open dialog, picked, and with no preview yet: Apple's model makes none.
    await page.until("[...document.querySelectorAll('[data-style-name]')].map((n) => n.textContent).join() === 'Blue Glass,2D Pop,3D Diorama,Voxel Burst,paper-cutout'");
    await page.until("!!document.querySelector('[data-style-in-use]') && !document.querySelector('[data-style-make]')");
    await closeStyles();
    expect(ui.menus).toContain("chooseFile:md,markdown,txt");
    const skillId = (motion().props.motion as { skill: string }).skill;
    expect(JSON.parse((await ui.core.preferences()).find((p) => p.id === "motionSkills")!.value)).toEqual([{ id: skillId, name: "paper-cutout", text: "# Paper Cutout\n\nCream torn-paper cards on a dark ground." }]);
    await page.until("document.querySelector('[data-motion-style]').textContent === 'paper-cutout'");
    await arrived(() => ui.menus.includes(`setPreference:motionSkill=${JSON.stringify(skillId)}`));
    await pickStyle(null);
    await arrived(() => !(motion().props.motion as { skill?: string }).skill);
    await page.evaluate("document.querySelector('textarea[data-motion-prompt]').focus()");
    await type("Sarah Chen, head of design");
    const before = (await ui.core.history(ui.handle)).undo.length;
    await page.evaluate("document.querySelector('[data-motion-make]').scrollIntoView({ block: 'center' })");
    await page.click(...(await centre("[data-motion-make]")));
    // While it's made, the tab says the clip can still be edited.
    await page.until("!!document.querySelector('[data-motion-making-note]')", 10_000);
    await page.until("(document.querySelector('[data-motion-make]')?.textContent ?? '') === 'Make Again'", 20_000);
    await page.until("!document.querySelector('[data-motion-making-note]')");
    // Made, the tab edits it: Apple's templates have no Revise, so the prompt and Make Again stay.
    await page.until("document.querySelector('[data-motion-tab]').dataset.motionMode === 'edit'");
    expect(await page.evaluate<boolean>("!document.querySelector('[data-motion-style]') && !document.querySelector('[data-motion-reference-add]') && !document.querySelector('[data-motion-revise]') && !!document.querySelector('[data-motion-make]')")).toBe(true);
    type Takes = { manual: string; takes: { prompt: string; html: string; assetId?: string }[]; shown: number };
    const m = () => motion().props.motion as Takes;
    expect(m().manual).toBe("Sarah Chen, head of design");
    expect(m().takes[0]!.html).toContain("Sarah");
    // Not asked for alpha: a background of its own.
    expect(m().takes[0]!.html).toContain("data-beacon-fill");
    const drawn = () => ui.core.doc(ui.handle).assets[motion().assetId!]!;
    expect(drawn().path).toMatch(/Motion graphics\/Sarah Chen head of design\.mov$/);
    // The typed prompt (kept as it was left) and the make: each its own step.
    expect((await ui.core.history(ui.handle)).undo.length).toBe(before + 2);
    const first = motion().assetId;
    await page.evaluate(`(() => { const t = document.querySelector('textarea[data-motion-prompt]'); t.focus(); t.select(); })()`);
    await type("Hello there, on alpha");
    await page.click(...(await centre("[data-motion-make]")));
    await arrived(() => m().takes.length === 2, 20_000);
    expect(m().shown).toBe(1);
    expect(m().takes[1]!.html).toContain("Hello");
    expect(m().takes[1]!.html).not.toContain("data-beacon-fill");
    await page.until("!!document.querySelector('[data-motion-pick]')");
    await page.evaluate(`(() => { const s = document.querySelector('[data-motion-pick]'); s.value = '0'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await arrived(() => m().shown === 0);
    expect(motion().assetId).toBe(first);
    // No Look or Words to set: its style designs it, its words come in as said.
    expect(await page.evaluate<boolean>("!document.querySelector('[data-motion-look]') && !document.querySelector('[data-motion-timing]')")).toBe(true);
    // Its code isn't on the tab (no Edit Code…, no Show Code in Finder): a made one is changed with Revise, or redrawn.
    await motionIdle();
    expect(await page.evaluate<boolean>("!document.querySelector('[data-motion-code]') && !document.querySelector('[data-motion-reveal]') && !!document.querySelector('[data-motion-render]')")).toBe(true);
    await expect(ui.core.reveal(ui.handle, "/etc/hosts")).rejects.toThrow("only files in the project's folder");
    // With OpenAI, a made graphic is edited by asking: Revise first, no Make Again.
    await ui.core.setPreference("motionPlanner", "openai");
    await page.until("(document.querySelector('[data-motion-revise]')?.textContent ?? '') === 'Revise'");
    expect(await page.evaluate<boolean>("document.querySelector('[data-motion-revise]').disabled && !document.querySelector('[data-motion-make]') && !document.querySelector('[data-motion-look]') && !document.querySelector('[data-motion-prompt]')")).toBe(true);
    await page.evaluate("document.querySelector('[data-motion-note]').focus()");
    await type("slower");
    await page.until("!document.querySelector('[data-motion-revise]').disabled");
    await ui.core.setPreference("motionPlanner", "apple");
    await motionIdle();
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    expect(clips().some((c) => c.type === "motion")).toBe(false);
  } finally {
    delete process.env.BEACON_WRITER;
  }
}, 90_000);

test.skipIf(skip)("Motion Graphics Style: the Style button opens the styles, a row each with its name on a card; their previews made when asked (one Make each), then playing; 16:9 and 9:16 each made apart; Use picks one for the clip", async () => {
  const cache = join(dir, "style-cache");
  const openai = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { text: { format: { name: string } } };
      // One style's preview runs off to another page: it is stopped.
      const leaves = JSON.stringify(body).includes("Runs away.");
      const answer =
        body.text.format.name === "motion_examples"
          ? { names: ["x-post"] }
          : { html: leaves ? '<script>location.href = "about:blank";</script>' : '<div style="font-size:160px;color:#fff">Ship faster</div><script>window.__frame = (t) => { document.body.dataset.t = String(t); };</script>' };
      return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] }], usage: { input_tokens: 100, output_tokens: 10 } });
    },
  });
  process.env.BEACON_OPENAI_URL = openai.url.origin;
  process.env.BEACON_CACHE_DIR = cache;
  const prefs = await ui.core.preferences();
  const was = (id: string) => prefs.find((p) => p.id === id)!.value;
  // Taken back after: its clip covers the canvas, which later flows click on.
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await ui.core.setSecret("openai-api-key", "openai-key");
    await ui.core.setPreference("motionPlanner", "openai");
    await ui.core.setPreference("motionSkills", JSON.stringify([
      { id: "skill-pop", name: "2D Pop", text: "# 2D Pop\n\nFlat colourful starfields." },
      { id: "skill-glass", name: "Blue Glass", text: "# Blue Glass\n\nFrosted cards in depth." },
      { id: "skill-away", name: "Runaway", text: "# Runaway\n\nRuns away." },
    ]));
    await run("motion.add", { time: 0, duration: 2, prompt: "Hi" });
    const clip = (await session()).selection[0]!;
    await page.until("!!document.querySelector('[data-motion-style]')");
    await page.evaluate("document.querySelector('[data-motion-style]').scrollIntoView({ block: 'center' })");
    await page.click(...(await centre("[data-motion-style]")));
    await page.until("document.querySelector('[data-style-picker]')?.dataset.styleCount === '7'");
    expect(await page.evaluate<string>("[...document.querySelectorAll('[data-style-name]')].map((n) => n.textContent).join()")).toBe("Blue Glass,2D Pop,3D Diorama,Voxel Burst,2D Pop,Blue Glass,Runaway");
    // The project is 16:9: its cards are. Beacon's own play at once; the user's aren't made yet, and can be.
    // Recordings and pages load as their cards come near the view: each scrolled to in turn.
    const allPlaying = async (n: number) => {
      await page.until("!!document.querySelector('[data-style-card]')");
      for (let i = 0; i < 8; i++) {
        await page.evaluate(`document.querySelectorAll('[data-style-card]')[${i}]?.scrollIntoView({ block: 'nearest' })`);
        await Bun.sleep(150);
      }
      await page.until(`document.querySelectorAll('[data-style-playing]').length === ${n}`, 15_000);
    };
    await allPlaying(4);
    // As the videos recorded from them, shipped: no page to start.
    expect(await page.evaluate<number>("document.querySelectorAll('[data-style-card] video[data-style-playing]').length")).toBe(4);
    expect(await page.evaluate<number>("document.querySelectorAll('[data-style-card] iframe').length")).toBe(0);
    // 9:16's are loaded too before that tab is opened, so switching shows them at once.
    const fetched = (end: string) => page.evaluate<number>(`performance.getEntriesByType('resource').filter((e) => e.name.includes('/style-previews/') && e.name.endsWith('${end}')).length`);
    await page.until("performance.getEntriesByType('resource').filter((e) => e.name.includes('/style-previews/') && e.name.endsWith('-tall.mp4')).length === 4");
    const card = "(() => { const r = document.querySelector('[data-style-card]').getBoundingClientRect(); return r.width > r.height; })()";
    expect(await page.evaluate<boolean>(card)).toBe(true);
    expect(await page.evaluate<number>("document.querySelectorAll('[data-style-make]').length")).toBe(3);
    expect(await page.evaluate<string>("document.querySelector('[data-style-make-all]').textContent")).toBe("Make 3 Previews");
    await page.click(...(await centre("[data-style-make-all]")));
    await page.until("document.querySelectorAll('[data-style-making]').length === 3");
    // Made, each plays: its page in the frame, told the time on a loop. The one that navigates away is taken down.
    await allPlaying(6);
    await page.until("!!document.querySelector('[data-style=\"skill-away\"] [data-style-left]') && !document.querySelector('[data-style=\"skill-away\"] iframe')", 20_000);
    expect(readdirSync(cache, { recursive: true }).filter((f) => String(f).endsWith("-wide.html"))).toHaveLength(3);
    // Closed and opened again, a made preview isn't offered again.
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-style-picker]')");
    await page.click(...(await centre("[data-motion-style]")));
    await allPlaying(6);
    expect(await page.evaluate<number>("document.querySelectorAll('[data-style-make]').length")).toBe(0);
    // 9:16 is made apart: tall cards, only Beacon's made.
    await page.evaluate(`[...document.querySelectorAll('[data-style-shape] button')].find((b) => b.textContent === '9:16').click()`);
    await page.until(`!${card} && document.querySelectorAll('[data-style-make]').length === 3`, 15_000);
    await allPlaying(4);
    // Switched back and forth, nothing is loaded again: each of Beacon's eight once.
    await page.evaluate(`[...document.querySelectorAll('[data-style-shape] button')].find((b) => b.textContent === '16:9').click()`);
    await page.until(`${card} && document.querySelectorAll('[data-style-card] video').length === 6`);
    await page.evaluate(`[...document.querySelectorAll('[data-style-shape] button')].find((b) => b.textContent === '9:16').click()`);
    await page.until(`!${card} && document.querySelectorAll('[data-style-card] video').length === 4`);
    expect([await fetched("-wide.mp4"), await fetched("-tall.mp4")]).toEqual([4, 4]);
    await page.click(...(await centre('[data-style="skill-glass"] [data-style-make]')));
    await allPlaying(5);
    // Use picks it for the clip (and new ones), and closes.
    await page.click(...(await centre('[data-style="skill-glass"] [data-style-use]')));
    await page.until("!document.querySelector('[data-style-picker]')");
    await arrived(() => (clips().find((c) => c.id === clip)!.props.motion as { skill?: string }).skill === "skill-glass");
    await page.until("document.querySelector('[data-motion-style]').textContent === 'Blue Glass'");
  } finally {
    await page.key("Escape", "Escape");
    // A Make records its preview after: done before the cache goes, its notice gone before the next flow clicks. Runaway's
    // page never answers a seek, so its recording fails at beacon-html's 30 s watchdog and it plays live.
    for (let i = 0; i < 600 && (await ui.core.jobs()).some((j) => j.state === "running"); i++) await Bun.sleep(100);
    await page.evaluate("for (const t of window.harness.replica.get().tasks) if (t.state !== 'running') window.harness.replica.dismissTask(t.id)");
    delete process.env.BEACON_OPENAI_URL;
    delete process.env.BEACON_CACHE_DIR;
    openai.stop(true);
    await ui.core.setSecret("openai-api-key", null);
    for (const id of ["motionPlanner", "motionSkills", "motionSkill"]) await ui.core.setPreference(id, was(id));
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await select([]);
  }
}, 120_000);

test.skipIf(skip)("a counting text callout shows its number counting from From to To, edited in its Count rows", async () => {
  await select([callout.id]);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const text = (clip(callout.id).props.callout as { text: Record<string, unknown> }).text;
  await run("clip.set", { clips: [callout.id], props: { callout: { text: { ...text, text: "${n}M" }, count: { from: 0, to: 1000, seconds: 2, decimals: 0 } } } });
  await run("inspector.tab", { tab: "callout" });
  await page.until("[...document.querySelectorAll('span')].some(s => s.textContent === 'Decimals')");
  await page.evaluate(`[...document.querySelectorAll('span')].find(s => s.textContent === 'To').parentElement.querySelector('span.cursor-text').click()`);
  await page.until("document.activeElement?.tagName === 'INPUT'");
  await type("2500");
  await page.key("Enter", "Enter");
  await arrived(() => (clip(callout.id).props.callout as { count: { to: number } }).count.to === 2500);
  expect((clip(callout.id).props.callout as { count: { to: number } }).count.to).toBe(2500);
  const shown = (seconds: number) => {
    const sources = new Map<string, SourceDef>();
    evaluate(ui.core.doc(ui.handle), ui.core.registry, clip(callout.id).start + secondsToTicks(seconds), { sources });
    return [...sources.values()].flatMap((d) => (d.kind === "text" ? [d.text] : []));
  };
  expect(shown(0)).toContain("$0M");
  expect(shown(1).some((t) => /^\$[\d,]+M$/.test(t) && t !== "$0M" && t !== "$2,500M")).toBe(true);
  expect(shown(3)).toContain("$2,500M");
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
});

test.skipIf(skip)("a text callout's Font menu shows each font in its own face, narrows as you type, previews the font under the pointer on the canvas with no edit, and a click sets it in one step; its Weight menu the same", async () => {
  await select([callout.id]);
  await run("inspector.tab", { tab: "callout" });
  await page.until("!!document.querySelector('[data-font]')");
  const font = () => (clip(callout.id).props.callout as { text: { font: string } }).text.font;
  const before = font();
  const view = ui.core.attachView(ui.handle, { offscreen: { width: 320, height: 180 } }, { silent: true, proxies: false });
  try {
    await run("playhead.set", { time: ticksToSeconds(callout.start) + 0.5 });
    view.settle();
    const pixels = () => Buffer.from(view.flush()!);
    const shown = async (from: Buffer, same = false) => {
      for (const end = Date.now() + 5000; Date.now() < end; await Bun.sleep(20)) {
        const now = pixels();
        if (now.equals(from) === same) return now;
      }
      throw new Error(same ? "the canvas didn't go back" : "the canvas didn't change");
    };
    const plain = pixels();
    const doc = JSON.stringify(ui.core.doc(ui.handle));
    const steps = (await ui.core.history(ui.handle)).undo.length;

    await page.click(...(await centre("[data-font]")));
    await page.until("document.querySelectorAll('[data-option]').length > 5");
    expect(await page.evaluate<string>(`document.querySelector('[data-option="Montserrat"]').style.fontFamily`)).toMatch(/Montserrat/);
    expect(await page.evaluate<boolean>("document.activeElement?.hasAttribute('data-list-search')")).toBe(true);
    // Only the rows in view are drawn: the groups, and the option under each heading, read by scrolling through.
    const read = await page.evaluate<{ groups: string[]; after: Record<string, string>; most: number; options: number }>(`(async () => {
      const list = document.querySelector('[role=listbox]');
      const groups = [], after = {}; let most = 0;
      for (let top = 0; ; top += list.clientHeight) {
        list.scrollTop = top;
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
        most = Math.max(most, list.querySelectorAll('[data-option]').length);
        for (const g of list.querySelectorAll('[data-option-group]')) if (!groups.includes(g.textContent)) (groups.push(g.textContent), (after[g.textContent] = g.nextElementSibling?.dataset.option));
        if (top >= list.scrollHeight) break;
      }
      list.scrollTop = 0;
      return { groups, after, most, options: Number(list.dataset.options) };
    })()`);
    expect(read.groups).toEqual(["Your fonts", "Featured", "All fonts", "Google Fonts"]);
    expect(read.after["All fonts"]).not.toBe("Bebas Neue");
    expect(read.options).toBeGreaterThan(1000);
    expect(read.most).toBeLessThan(60);
    // Google's whole list is there to search, after the fonts installed.
    await type("pacifico");
    await page.until(`document.querySelectorAll('[data-option]').length === 1 && !!document.querySelector('[data-option="Pacifico"]')`);

    await type("menl");
    await page.until("document.querySelectorAll('[data-option]').length === 1");
    expect(await page.evaluate<string>("document.querySelector('[data-option]').dataset.option")).toBe("Menlo");
    // The one match is highlighted, and shown, before the pointer moves.
    const menlo = await shown(plain);
    await page.hover(...(await centre('[data-option="Menlo"]')));
    await Bun.sleep(200);
    expect(pixels().equals(menlo)).toBe(true);
    expect(JSON.stringify(ui.core.doc(ui.handle))).toBe(doc);
    expect((await ui.core.history(ui.handle)).undo.length).toBe(steps);
    await page.key("Escape", "Escape");
    await shown(plain, true);
    await page.until("!document.querySelector('[role=listbox]')");
    expect(font()).toBe(before);

    // Open again: the search is empty, and ↩ on the one match sets it.
    await page.click(...(await centre("[data-font]")));
    await page.until("document.querySelectorAll('[data-option]').length > 5");
    await type("menlo");
    await page.until("document.querySelectorAll('[data-option]').length === 1");
    await page.key("Enter", "Enter");
    await arrived(() => font() === "Menlo");
    expect((await ui.core.history(ui.handle)).undo.length - steps).toBe(1);
    await page.until("!document.querySelector('[role=listbox]')");
    await page.until("/Menlo/.test(document.querySelector('[data-font] span').style.fontFamily)");
    await Bun.sleep(200);
    expect(pixels().equals(menlo)).toBe(true);
    await ui.core.undo(ui.handle);
    await shown(menlo);

    // Weight, the same: each weight in its own, previewed under the pointer with no edit, set by a click in one step.
    const weight = () => (clip(callout.id).props.callout as { text: { weight: number } }).text.weight;
    const was = weight();
    const now = pixels();
    await page.click(...(await centre("[data-weight]")));
    await page.until("!!document.querySelector('[data-option=\"300\"]')");
    expect(await page.evaluate<string>(`document.querySelector('[data-option="300"]').style.fontWeight`)).toBe("300");
    const other = was === 300 ? "700" : "300";
    await page.hover(...(await centre(`[data-option="${other}"]`)));
    await shown(now);
    expect(weight()).toBe(was);
    expect((await ui.core.history(ui.handle)).undo.length).toBe(steps);
    await page.key("Escape", "Escape");
    await shown(now, true);
    await page.click(...(await centre("[data-weight]")));
    await page.until(`!!document.querySelector('[data-option="${other}"]')`);
    await page.click(...(await centre(`[data-option="${other}"]`)));
    await arrived(() => weight() === Number(other));
    expect((await ui.core.history(ui.handle)).undo.length - steps).toBe(1);
    await ui.core.undo(ui.handle);
  } finally {
    ui.core.detachView(ui.handle);
  }
}, 30_000);

// A fast scroll down the fonts once asked Google for every face it passed, two thousand of them, and the rows where
// it stopped waited behind them (the user, 2026-12-15).
test.skipIf(skip)("the Font menu asks for a Google font's face only once its row has stayed in view a moment: a fast scroll's rows aren't asked for, the rows it stops on are", async () => {
  await select([callout.id]);
  await run("inspector.tab", { tab: "callout" });
  await page.until("!!document.querySelector('[data-font]')");
  await page.click(...(await centre("[data-font]")));
  await page.until("document.querySelectorAll('[data-option]').length > 5");
  try {
    const busyInView = `(() => { const list = document.querySelector('[role=listbox]'); const b = list.getBoundingClientRect(); return [...list.querySelectorAll('[data-option-busy]')].filter((e) => { const r = e.getBoundingClientRect(); return r.top >= b.top && r.bottom <= b.bottom; }).length; })()`;
    // A screen a frame to the end, then straight back to the middle of what it passed.
    await page.evaluate(`(async () => {
      const list = document.querySelector('[role=listbox]');
      while (list.scrollTop + list.clientHeight < list.scrollHeight - 2) {
        list.scrollTop += list.clientHeight;
        await new Promise((r) => requestAnimationFrame(r));
      }
      list.scrollTop = list.scrollHeight * 0.6;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
    expect(await page.evaluate<number>(busyInView)).toBeGreaterThan(3);
    // Stopped there, they are asked for (here none comes back: Google is off in tests, and each is done with).
    await page.until(`${busyInView} === 0`, 2000);

    // Opened again after a search that left one font: the whole list's rows count as in view (drawn with the margin
    // past each edge), though it was measured showing one.
    // The callout's own font: the search previews its first match, and a Google font's face never comes in tests.
    const name = await page.evaluate<string>("document.querySelector('[data-font]').dataset.value");
    await type(name);
    await page.until("document.querySelectorAll('[data-option]').length <= 3");
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[role=listbox]')");
    await page.click(...(await centre("[data-font]")));
    await page.until("document.querySelectorAll('[data-option]').length > 5");
    await page.until(`(() => { const list = document.querySelector('[role=listbox]'); return list.querySelectorAll('[data-option], [data-option-group]').length >= Math.ceil(list.clientHeight / 28) + 8; })()`, 2000);
  } finally {
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[role=listbox]')");
    await select([]);
  }
});

test.skipIf(skip)("the colour picker sets a colour from a preset and from its square, one undo step a drag", async () => {
  await select([callout.id]);
  await run("inspector.tab", { tab: "callout" });
  await page.until(`!!document.querySelector('[title="Color"]')`);
  await page.click(...(await centre('[title="Color"]')));
  await page.until(`!!document.querySelector('[title="Pick a colour from the canvas"]')`);
  await page.click(...(await centre('[title="#e8473b"]')));
  await Bun.sleep(300);
  const text = () => (clip(callout.id).props.callout as { text: { color: number[] } }).text.color;
  expect(text()[0]).toBeCloseTo(0xe8 / 255, 2);
  const sq = await page.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('.cursor-crosshair').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const undoBefore = (await ui.core.history(ui.handle)).undo.length;
  await page.drag([sq.x + sq.w * 0.8, sq.y + 4], [sq.x + 2, sq.y + sq.h - 2]);
  await Bun.sleep(400);
  expect(Math.max(...text().slice(0, 3))).toBeLessThan(0.1);
  expect((await ui.core.history(ui.handle)).undo.length - undoBefore).toBe(1);
  await page.key("Escape", "Escape");
});

test.skipIf(skip)("⌘Z undoes the user's own change under an agent's, leaving the agent's; Undo Agents' Last Change takes the agent's", async () => {
  const camera = clips().find((c) => c.type === "video")!;
  const shadows = (id: string) => clip(id).effects.filter((e) => e.type === "drop-shadow").length;
  const [mine, theirs] = [shadows(screen.id), shadows(camera.id)];
  await run("effect.add", { clip: screen.id, type: "drop-shadow" });
  await asAuthor("claude-code", () => run("effect.add", { clip: camera.id, type: "drop-shadow" }));
  await page.key("z", "KeyZ", ["meta"]);
  await arrived(() => shadows(screen.id) === mine);
  expect(shadows(camera.id)).toBe(theirs + 1);
  await ui.core.undoAgents(ui.handle);
  expect(shadows(camera.id)).toBe(theirs);
});

test.skipIf(skip)("copy a clip, paste onto another selected clip gives it the effects; with nothing selected it pastes the clip", async () => {
  const camera = clips().find((c) => c.type === "video")!;
  await run("effect.add", { clip: screen.id, type: "drop-shadow" });
  await select([screen.id]);
  await run("edit.copy");
  await select([camera.id]);
  await run("edit.paste");
  expect(clip(camera.id).effects.map((e) => e.type)).toContain("drop-shadow");
  const before = clips().length;
  await run("selection.clear");
  await run("playhead.set", { time: 500 });
  await run("edit.paste");
  expect(clips().length).toBeGreaterThan(before);
  // Back as it was: the pasted clip, the pasted effect, the added one.
  for (let i = 0; i < 3; i++) await ui.core.undo(ui.handle);
  expect(clips().length).toBe(before);
  await run("playhead.set", { time: 2 });
});

test.skipIf(skip)("⇧⌘C on a clip with an effect, a click and a ⇧-click selecting a run of clips, then ⇧⌘V gives every clip in the run the effect, one undo step", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    const s = clip(screen.id);
    const at = (f: number) => ticksToSeconds(s.start + s.duration * f);
    const pieces = () => clips().filter((c) => c.type === "screen" && c.assetId === s.assetId);
    for (const f of [0.25, 0.5, 0.75]) await run("clip.split", { at: at(f), clips: pieces().map((c) => c.id), linked: false });
    const track = ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === screen.id))!;
    const run4 = track.clips.filter((c) => c.type === "screen").sort((a, b) => a.start - b.start).map((c) => c.id);
    expect(run4.length).toBe(4);
    await run("effect.add", { clip: run4[0]!, type: "drop-shadow" });
    await run("timeline.zoom", { to: "fit" });
    await run("selection.clear");
    await Bun.sleep(200);
    const before = (await ui.core.history(ui.handle)).undo.length;

    const settle = async (ok: (s: Awaited<ReturnType<typeof session>>) => boolean) => {
      for (const end = Date.now() + 5000; !ok(await session()) && Date.now() < end; ) await Bun.sleep(20);
      return session();
    };
    await page.click(...(await timelineClipCentre(run4[0]!)));
    expect((await settle((x) => x.selection.includes(run4[0]!))).selection).toContain(run4[0]!);
    const copied = (await session()).properties;
    await page.key("c", "KeyC", ["shift", "meta"]);
    expect((await settle((x) => x.properties !== copied)).properties?.effects.map((e) => e.type)).toContain("drop-shadow");
    await page.click(...(await timelineClipCentre(run4[3]!)), ["shift"]);
    expect((await settle((x) => run4.every((id) => x.selection.includes(id)))).selection).toEqual(expect.arrayContaining(run4));
    await page.key("v", "KeyV", ["shift", "meta"]);
    await arrived(() => run4.every((id) => clip(id).effects.some((e) => e.type === "drop-shadow")));
    for (const id of run4) expect(clip(id).effects.filter((e) => e.type === "drop-shadow").length).toBe(1);
    expect((await ui.core.history(ui.handle)).undo.length).toBe(before + 1);
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await run("selection.clear");
  }
}, 30_000);

test.skipIf(skip)("Clip Speed (a Visual Effects tile, double-clicked) shows the selected clip's speed tab; editing its duration sets the speed of the selected clip only", async () => {
  await select([screen.id]);
  await run("inspector.tab", { tab: "transform" });
  expect(await page.evaluate<boolean>("!!document.querySelector('[title=\"Clip Speed\"]')")).toBe(false);
  await run("panel.show", { tool: "visualEffects" });
  await page.until(`!!document.querySelector('[data-item="visual:clip-speed"]')`);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await page.dblclick(...(await centre('[data-item="visual:clip-speed"]')));
  await page.until("!!document.querySelector('[title=\"Clip Speed\"]') && document.body.innerText.includes('Minutes')");
  // Only shown: nothing to undo yet.
  expect((await ui.core.history(ui.handle)).undo.length).toBe(steps);
  const minutes = Math.floor(clip(screen.id).duration / 705_600_000 / 60);
  await page.evaluate(`[...document.querySelectorAll('label')].find(l => l.textContent.endsWith('Minutes')).querySelector('span').click()`);
  await page.until("document.activeElement?.tagName === 'INPUT'");
  await type(String(minutes * 2));
  await page.key("Enter", "Enter");
  await Bun.sleep(400);
  const s = clip(screen.id).speed!;
  expect(s.num / s.den).toBeLessThan(0.75);
  // The recording's audio and camera aren't selected, so they keep their speed.
  const others = clips().filter((c) => c.assetId === screen.assetId && c.id !== screen.id);
  expect(others.length).toBeGreaterThan(0);
  for (const o of others) expect(o.speed).toBeUndefined();
  await run("clip.speed", { clips: [screen.id], speed: null });
  // From the command palette too (the user found it showing nothing): its speed tab stays shown.
  await run("inspector.tab", { tab: "transform" });
  await page.until("!document.querySelector('[title=\"Clip Speed\"]')");
  await page.key("k", "KeyK", ["meta"]);
  await page.until("!!document.querySelector('[data-palette]')");
  await type("Clip Speed");
  await page.key("Enter", "Enter");
  await page.until("!document.querySelector('[data-palette]')");
  await Bun.sleep(300);
  expect((await session()).inspector).toBe("speed");
  expect(await page.evaluate<boolean>("!!document.querySelector('[title=\"Clip Speed\"]') && document.body.innerText.includes('Minutes')")).toBe(true);
  await run("panel.show", { tool: "media" });
  await page.until("document.querySelectorAll('[data-asset]').length >= 2");
});

test.skipIf(skip)("double-clicking a Media Bin item previews it: video with a play bar, an image without", async () => {
  const tile = (i: number) => page.evaluate<[number, number]>(`(() => { const r = document.querySelectorAll('[data-asset]')[${i}].getBoundingClientRect(); return [r.x + r.width / 2, r.y + 30]; })()`);
  const dbl = async ([x, y]: [number, number]) => page.evaluate(`document.elementFromPoint(${x}, ${y}).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await dbl(await tile(0));
  await page.until("document.body.innerText.includes('Preview - ')");
  expect(await has('[title="Play (Space)"]')).toBe(true);
  await page.key(" ", "Space");
  await page.until(`!!document.querySelector('[title="Pause (Space)"]')`);
  await page.key("Escape", "Escape");
  await page.until("!document.body.innerText.includes('Preview - ')");
  await dbl(await tile(1));
  await page.until("document.body.innerText.includes('Preview - ')");
  expect(await has('[title="Play (Space)"]')).toBe(false);
  await page.click(...(await centre('[title="Close (Esc)"]')));
  await page.until("!document.body.innerText.includes('Preview - ')");
  expect(ui.menus.filter((m) => m.startsWith("preview:"))).toEqual(["preview:play:0", "preview:close", "preview:close"]);
});

test.skipIf(skip)("the Media Bin preview's Transcript tab: progress while it's made, then a line each with its time in the file; a click goes there; Show Transcript opens it at the clip's start; an image has no tab", async () => {
  const id = await page.evaluate<string>("document.querySelectorAll('[data-asset]')[0].dataset.asset");
  const dbl = (i: number) => page.evaluate(`document.querySelectorAll('[data-asset]')[${i}].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  const close = async () => {
    await page.key("Escape", "Escape");
    await page.until("!document.body.innerText.includes('Preview - ')");
  };
  await dbl(0);
  await page.until("!!document.querySelector('[data-preview-tab]')");
  // Still being made: its progress.
  await page.evaluate(`window.harness.replica.media({ transcribing: { ${JSON.stringify(id)}: 0.42 } })`);
  await page.click(...(await centre("[data-preview-tab] [data-option=transcript]")));
  await page.until("(document.querySelector('[data-transcript-empty]')?.textContent ?? '').includes('42%')");
  await page.evaluate("window.harness.replica.media({ transcribing: {} })");
  const said = (await ui.core.query(ui.handle, "transcript.media", { asset: id })) as { made: boolean; streams: { lines: { start: number; text: string }[] }[] };
  const lines = said.streams[0]?.lines ?? [];
  if (lines.length) {
    await page.until(`document.querySelectorAll('[data-transcript-line]').length === ${lines.length}`);
    const last = lines.length - 1;
    await page.evaluate(`document.querySelector('[data-transcript-line="${last}"]').click()`);
    await page.until(`document.querySelector('[data-transcript-line="${last}"]').className.includes('bg-tile-hover')`);
    expect(ui.menus).toContain(`preview:seek:${lines[last]!.start}`);
    await page.evaluate("document.querySelector('[data-transcript-copy]').click()");
    await page.until("document.querySelector('[data-transcript-copy]').textContent === 'Copied'");
  } else await page.until("!!document.querySelector('[data-transcript-empty]')");
  await close();
  // From a clip's menu: on the transcript, at the time it was opened with.
  const info = ui.core.assetPreviewInfo(ui.handle, id);
  ui.send("showTranscript", { asset: id, name: "clip", info, time: 1 });
  await page.until("document.querySelector('[data-preview-tab] [aria-checked=true]')?.dataset.option === 'transcript'");
  expect(await page.evaluate<number>("window.harness.replica.get().previewClock.time")).toBe(1);
  await close();
  await dbl(1);
  await page.until("document.body.innerText.includes('Preview - ')");
  expect(await has("[data-preview-tab]")).toBe(false);
  await close();
});

test.skipIf(skip)("⇧-double-clicking a Media Bin item adds it to the timeline at the playhead, selected, with no preview", async () => {
  const id = await page.evaluate<string>("document.querySelectorAll('[data-asset]')[0].dataset.asset");
  const before = new Set(clips().map((c) => c.id));
  await run("playhead.set", { time: 1 });
  const [x, y] = await page.evaluate<[number, number]>(`(() => { const r = document.querySelector('[data-asset="${id}"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + 30]; })()`);
  await page.evaluate(`document.elementFromPoint(${x}, ${y}).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, shiftKey: true }))`);
  await arrived(() => clips().some((c) => !before.has(c.id)));
  const added = clips().filter((c) => !before.has(c.id));
  expect(added.every((c) => c.assetId === id)).toBe(true);
  expect(Math.min(...added.map((c) => ticksToSeconds(c.start)))).toBeCloseTo(1, 1);
  expect([...(await session()).selection].sort()).toEqual(added.map((c) => c.id).sort());
  expect(await page.evaluate<boolean>("document.body.innerText.includes('Preview - ')")).toBe(false);
  await ui.core.undo(ui.handle);
  await arrived(() => clips().every((c) => before.has(c.id)));
  // ⌫ after it deletes the clip it added, not the media (the item had focus from its click: the user, 2026-11-15).
  await page.click(x, y);
  await page.evaluate(`document.elementFromPoint(${x}, ${y}).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, shiftKey: true }))`);
  await arrived(() => clips().some((c) => !before.has(c.id)));
  await Bun.sleep(300);
  await page.key("Backspace", "Backspace");
  await arrived(() => clips().every((c) => before.has(c.id)));
  expect(clips().every((c) => before.has(c.id))).toBe(true);
  expect(ui.core.doc(ui.handle).assets[id]).toBeDefined();
  expect((await ui.core.history(ui.handle)).undo.at(-1)).not.toBe("Delete Media");
  await ui.core.undo(ui.handle);
  await ui.core.undo(ui.handle);
  await arrived(() => clips().every((c) => before.has(c.id)));
});

test.skipIf(skip)("⌫ on a Media Bin item clips on the timeline use asks first, naming how many go with it; Cancel keeps both, Delete removes both in one step", async () => {
  const id = await page.evaluate<string>("document.querySelectorAll('[data-asset]')[0].dataset.asset");
  const used = clips().filter((c) => c.assetId === id).length;
  expect(used).toBeGreaterThan(0);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const [x, y] = await page.evaluate<[number, number]>(`(() => { const r = document.querySelector('[data-asset="${id}"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + 30]; })()`);
  try {
    await page.click(x, y);
    await page.key("Backspace", "Backspace");
    await page.until("!!document.querySelector('[data-delete-media]')");
    expect(await page.evaluate<string>("document.querySelector('[data-delete-media]').textContent")).toContain(used === 1 ? "used by a clip" : `used by ${used} clips`);
    await page.click(...(await centre("[data-delete-media-cancel]")));
    await page.until("!document.querySelector('[data-delete-media]')");
    expect(ui.core.doc(ui.handle).assets[id]).toBeDefined();
    expect((await ui.core.history(ui.handle)).undo.length).toBe(steps);
    // From the item's menu too.
    ui.send("deleteMedia", { assets: [id] });
    await page.until("!!document.querySelector('[data-delete-media]')");
    await page.click(...(await centre("[data-delete-media-yes]")));
    await arrived(() => !ui.core.doc(ui.handle).assets[id]);
    expect(clips().some((c) => c.assetId === id)).toBe(false);
    expect((await ui.core.history(ui.handle)).undo.slice(steps)).toEqual(["Delete Media"]);
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  }
});

test.skipIf(skip)("a double-click on a text callout types into it on the canvas, with a caret and selection", async () => {
  await select([callout.id]);
  const [x, y] = await page.evaluate<[number, number]>(`(() => { const g = [...document.querySelectorAll('[data-clip]')].map(e => e.getBoundingClientRect()); const xs = g.map(r => r.x + r.width / 2), ys = g.map(r => r.y + r.height / 2); return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]; })()`);
  await page.evaluate(`(() => { const el = document.elementFromPoint(${x}, ${y}); for (const t of ['pointerdown','mousedown']) el.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: ${x}, clientY: ${y}, button: 0, detail: 2, pointerId: 1 })); })()`);
  await page.until(`document.activeElement?.getAttribute('aria-label') === 'Text'`);
  // No spelling suggestions or corrections over on-screen text, here or in the properties panel.
  // The canvas's typing field and the Annotation tab's text box.
  await page.until("document.querySelectorAll('textarea').length === 2");
  const plain = "[...document.querySelectorAll('textarea')].map((t) => [t.spellcheck, t.getAttribute('autocorrect'), t.getAttribute('autocomplete'), t.getAttribute('autocapitalize')].join())";
  expect(await page.evaluate<string[]>(plain)).toEqual(["false,off,off,off", "false,off,off,off"]);
  // All of it selected first: a selection band (a square-ended line).
  await page.until(`[...document.querySelectorAll('svg line')].some(l => Number(l.getAttribute('stroke-width')) > 10)`, 3000);
  await page.evaluate("document.execCommand('insertText', false, 'Hello')");
  await Bun.sleep(300);
  expect((clip(callout.id).props.callout as { text: { text: string } }).text.text).toBe("Hello");
  await page.until(`[...document.querySelectorAll('svg line')].some(l => l.getAttribute('stroke-width') === '1.5')`, 3000);
  await page.key("Escape", "Escape");
});

test.skipIf(skip)("a double-click on a word of a text callout starts typing with that word selected, not all of the text", async () => {
  await select([callout.id]);
  const spec = (clip(callout.id).props.callout as { text: Record<string, unknown> }).text;
  await run("clip.set", { clip: callout.id, props: { callout: { text: { ...spec, text: "one two three" } } } });
  // Inside the text box's right edge, clear of its handles: past the last word, so the nearest word is "three".
  const [x, y] = await page.evaluate<[number, number]>(`(() => { const g = [...document.querySelectorAll('[data-clip]')].map(e => e.getBoundingClientRect()); const xs = g.map(r => r.x + r.width / 2), ys = g.map(r => r.y + r.height / 2); return [Math.max(...xs) - 24, (Math.min(...ys) + Math.max(...ys)) / 2]; })()`);
  await page.evaluate(`(() => { const el = document.elementFromPoint(${x}, ${y}); for (const t of ['pointerdown','mousedown']) el.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: ${x}, clientY: ${y}, button: 0, detail: 2, pointerId: 1 })); })()`);
  await page.until(`document.activeElement?.getAttribute('aria-label') === 'Text'`);
  await page.until(`(() => { const f = document.activeElement; return f.selectionEnd - f.selectionStart === 5 && f.value.slice(f.selectionStart, f.selectionEnd) === 'three'; })()`, 3000);
  await page.evaluate("document.execCommand('insertText', false, 'four')");
  await arrived(() => (clip(callout.id).props.callout as { text: { text: string } }).text.text === "one two four");
  await page.key("Escape", "Escape");
  await run("clip.set", { clip: callout.id, props: { callout: { text: spec } } });
});

test.skipIf(skip)("the Y dial tilts a clip in perspective and its outline follows", async () => {
  await select([screen.id]);
  await run("inspector.tab", { tab: "transform" });
  // After the canvas border's four lines, the selection outline's four.
  const outline = () => page.evaluate<number[][]>(`[...document.querySelectorAll('svg line')].slice(4, 8).map(l => [+l.getAttribute('x1'), +l.getAttribute('y1')])`);
  const flat = await outline();
  await run("clip.set", { clips: [screen.id], props: { transform: { rotationY: 0.4 } } });
  await page.until("document.body.innerText.includes('22.9°')");
  const tilted = await outline();
  // Perspective: the left and right edges no longer have the same height.
  const height = (a: number[], b: number[]) => Math.abs(a[1]! - b[1]!);
  expect(Math.abs(height(tilted[0]!, tilted[3]!) - height(tilted[1]!, tilted[2]!))).toBeGreaterThan(5);
  expect(Math.abs(height(flat[0]!, flat[3]!) - height(flat[1]!, flat[2]!))).toBeLessThan(1);
  await run("clip.set", { clips: [screen.id], props: { transform: { rotationY: 0 } } });
});

test.skipIf(skip)("New Project asks for a name, where (Choose…) and the canvas (presets), with Auto-normalize loudness always on; the project's name renames it", async () => {
  ui.send("newProjectSheet", { name: "Untitled Project", folder: "/Users/someone/Movies/Beacon" });
  await page.until("document.body.innerText.includes('New Project')");
  await type("Episode 12");
  // Where it goes: the folder last used, shown from ~; Choose… picks another.
  expect(await page.evaluate<string>("document.querySelector('[data-project-where] span').textContent")).toBe("~/Movies/Beacon");
  await page.evaluate(`[...document.querySelectorAll('[data-project-where] button')][0].click()`);
  await page.until("document.querySelector('[data-project-where] span').textContent === '~/Shared'");
  const dims = `[...document.querySelectorAll('[data-canvas-settings] input')].map((i) => i.value).join('x')`;
  const pick = (size: string) => page.evaluate(`(() => { const s = document.querySelector('[data-canvas-size]'); s.value = '${size}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  // The Portrait tab starts from 9:16 FHD; its list holds only portrait sizes.
  await page.click(...(await centre('[data-canvas-shape] [title="Portrait"]')));
  await page.until(`${dims} === '1080x1920'`);
  expect(await page.evaluate<string[]>(`[...document.querySelectorAll('[data-canvas-size] option')].map((o) => o.value)`)).toEqual(["600x750", "1080x1350", "1080x1920", "custom"]);
  await pick("1080x1350");
  await page.until(`${dims} === '1080x1350'`);
  await pick("1080x1920");
  await page.until(`${dims} === '1080x1920'`);
  // Typed and committed as a person would: the value through React's input, then leaving the field.
  await page.evaluate(`(() => {
    const i = document.querySelector('[title="Canvas width in pixels"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '1440');
    i.dispatchEvent(new Event('input', { bubbles: true }));
    i.focus();
    i.blur();
  })()`);
  // Locked, the height keeps the shape.
  await page.until(`${dims} === '1440x2560'`);
  expect(await page.evaluate<string>(`document.querySelector('[data-lock]').dataset.lock`)).toBe("true");
  // No Auto-normalize box: every new project has it (on, below); Settings › Project turns it off.
  expect(await page.evaluate<boolean>("document.body.innerText.includes('Auto-normalize loudness')")).toBe(false);
  await page.click(...(await centre('[aria-label="Standalone project"]')));
  await page.until(`document.querySelector('[aria-label="Standalone project"]').getAttribute('aria-checked') === 'true'`);
  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Create').click()`);
  await page.until("!document.body.innerText.includes('New Project')");
  await page.click(...(await centre('[title="Rename the project"]')));
  await page.until("document.activeElement?.tagName === 'INPUT'");
  await type("Client Demo");
  await page.key("Enter", "Enter");
  await arrived(() => ui.menus.includes("newProject:Episode 12"));
  expect(ui.menus).toContain("newProject:Episode 12");
  expect(ui.menus).toContain(`newProjectSettings:${JSON.stringify({ width: 1440, height: 2560, fps: 30, background: "#000000", normalize: true })}`);
  expect(ui.menus).toContain("renameProject:Client Demo");
  expect(ui.menus).toContain("newProjectStandalone");
  expect(ui.menus).toContain("newProjectFolder:/Users/someone/Shared");
});

test.skipIf(skip)("New Project starts Standalone ticked when the last project was made standalone", async () => {
  ui.send("newProjectSheet", { name: "Untitled Project", folder: "/Users/someone/Movies/Beacon", standalone: true });
  await page.until("document.body.innerText.includes('New Project')");
  expect(await page.evaluate<string>(`document.querySelector('[aria-label="Standalone project"]').getAttribute('aria-checked')`)).toBe("true");
  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click()`);
  await page.until("!document.body.innerText.includes('New Project')");
});

test.skipIf(skip)("File › Start Screen (⇧⌘1) shows the start screen over the open project; Escape goes back to it, and Open… leaves it for the dialog", async () => {
  const shown = "!!document.querySelector('[data-start-screen]')";
  expect(await page.evaluate<boolean>(shown)).toBe(false);
  expect(ui.core.doc(ui.handle)).toBeDefined();
  const keys = (await ui.core.shortcuts()).find((a) => a.id === "app.startScreen");
  expect(keys?.name).toBe("Start Screen");
  expect(keys?.keys).toEqual([{ key: "1", modifiers: ["shift", "command"] }]);
  ui.send("startScreen", {});
  await page.until(shown);
  await page.key("Escape", "Escape");
  await page.until(`!${shown}`);
  // The project is still there under it.
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-timeline]')")).toBe(true);
  ui.send("startScreen", {});
  await page.until(shown);
  const asked = ui.menus.length;
  // A project opened from the menus (⌘O, Open Recent, its right-click Open) takes it down, as its own buttons do.
  ui.send("startScreen", { open: false });
  await page.until(`!${shown}`);
  ui.send("startScreen", {});
  await page.until(shown);
  // Its own Open…, not the toolbar's under it.
  await page.evaluate("document.querySelector('[data-start-open]').click()");
  await page.until(`!${shown}`);
  expect(ui.menus.slice(asked)).toContain("openDialog");
});

test.skipIf(skip)("opened without a project, the start screen offers New Project, the last eight projects (two rows, then scrolled) with when each was opened, and Open…", async () => {
  const path = join(dir, "start.beproj");
  const core = new LocalCore();
  await core.close(await core.create({ path }));
  const now = Date.now();
  const recent = [
    { path, name: "start", opened: now - 5 * 60_000 },
    { path: "/Users/someone/Movies/Beacon/Launch.beproj", name: "Launch", opened: now - 3 * 3_600_000, thumb: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" },
    { path: "/Users/someone/Movies/Beacon/Tutorial.beproj", name: "Tutorial", opened: now - 26 * 3_600_000 },
    { path: "/Users/someone/Movies/Beacon/Old.beproj", name: "Old", opened: new Date(2025, 2, 3, 12).getTime() },
    ...[5, 6, 7, 8, 9, 10].map((n) => ({ path: `/Users/someone/Movies/Beacon/P${n}.beproj`, name: `P${n}`, opened: new Date(2025, 1, 12 - n).getTime() })),
  ];
  const start = await serveUi(path, { closed: true, recent });
  const view = await openPage(start.url);
  try {
    const rows = `[...document.querySelectorAll('[data-recent]')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`;
    await view.until("!!document.querySelector('[data-start-screen]')");
    const shown = await view.evaluate<string[]>(rows);
    expect(shown.slice(0, 3)).toEqual(["start 5 minutes ago", "Launch 3 hours ago", "Tutorial yesterday"]);
    // Each shows the project as it was last left, when the app has a picture of it.
    expect(await view.evaluate<boolean[]>(`[...document.querySelectorAll('[data-recent]')].map((r) => !!r.querySelector('img'))`)).toEqual([false, true, false, false, false, false, false, false]);
    // Older ones by date, in the Mac's format.
    expect(shown[3]).toMatch(/^Old .*\b3\b.*2025$/);
    // The last eight, two rows in view and the rest scrolled to.
    expect(shown.length).toBe(8);
    expect(shown.at(-1)).toStartWith("P8 ");
    const list = await view.evaluate<{ scroll: number; client: number; first: number }>(`(() => { const l = document.querySelector('[data-recent-list]'); return { scroll: l.scrollHeight, client: l.clientHeight, first: document.querySelector('[data-recent]').getBoundingClientRect().height }; })()`);
    expect(list.scroll).toBeGreaterThan(list.client);
    expect(list.client).toBeGreaterThanOrEqual(list.first * 2);
    expect(list.client).toBeLessThan(list.first * 3);
    // A right-click asks for the project's menu (Open, Show in Finder, Remove from Recent Projects, Move to Trash…).
    const [lx, ly] = await view.evaluate<[number, number]>(`(() => { const r = document.querySelectorAll('[data-recent]')[1].getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    await view.rightClick(lx, ly);
    await arrived(() => start.menus.at(-1) === `recent:${recent[1]!.path}`);
    expect(start.menus.at(-1)).toBe(`recent:${recent[1]!.path}`);
    // Nothing to go back to: Escape leaves it open.
    await view.key("Escape", "Escape");
    await Bun.sleep(100);
    expect(await view.evaluate<boolean>("!!document.querySelector('[data-start-screen]')")).toBe(true);
    // New Project replaces it; cancelled, it is back.
    await view.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'New Project').click()`);
    await view.until("!document.querySelector('[data-start-screen]') && document.body.innerText.includes('Standalone project')");
    await view.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click()`);
    await view.until("!!document.querySelector('[data-start-screen]')");
    // Its keys are New Project's and Open…'s as the user has them: ⌘N, then the key it is rebound to.
    await view.key("n", "KeyN", ["meta"]);
    await view.until("!document.querySelector('[data-start-screen]') && document.body.innerText.includes('Standalone project')");
    await view.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click()`);
    await view.until("!!document.querySelector('[data-start-screen]')");
    await start.core.shortcutSet("app.new", [{ key: "n", modifiers: ["command", "option"] }]);
    await Bun.sleep(100);
    await view.key("n", "KeyN", ["meta"]);
    await Bun.sleep(100);
    expect(await view.evaluate<boolean>("!!document.querySelector('[data-start-screen]')")).toBe(true);
    await view.key("n", "KeyN", ["meta", "alt"]);
    await view.until("!document.querySelector('[data-start-screen]') && document.body.innerText.includes('Standalone project')");
    await view.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click()`);
    await view.until("!!document.querySelector('[data-start-screen]')");
    await start.core.shortcutReset("app.new");
    // The list follows Open Recent as the app changes it.
    start.send("recent", recent.slice(1));
    await view.until(`${rows}.length === 8 && ${rows}[0].startsWith('Launch')`);
    start.send("recent", recent);
    await view.until(`${rows}[0].startsWith('start ')`);
    await view.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Open…').click()`);
    await arrived(() => start.menus.includes("openDialog"));
    expect(start.menus).toContain("openDialog");
    await view.until("!document.querySelector('[data-start-screen]')");
  } finally {
    view.close();
    await start.close();
  }
  // A click on a recent project opens it, and the editor shows it.
  const again = await serveUi(path, { closed: true, recent });
  const page2 = await openPage(again.url);
  try {
    await page2.until("!!document.querySelector('[data-start-screen]')");
    await page2.click(...(await page2.evaluate<[number, number]>(`(() => { const r = document.querySelector('[data-recent="${path}"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`)));
    await page2.until(`!document.querySelector('[data-start-screen]') && !!document.querySelector('[title="Rename the project"]')`);
    expect(again.menus).toContain(`openRecent:${path}`);
  } finally {
    page2.close();
    await again.close();
  }
}, 30000);

test.skipIf(skip)("Save As asks for a name, a folder and standalone; a name that is taken keeps the dialog open with why", async () => {
  ui.send("saveAsSheet", { name: "Episode 12 copy", folder: "/Users/someone/Projects", standalone: false });
  await page.until("document.body.innerText.includes('Save As')");
  expect(await page.evaluate<string>(`document.body.innerText`)).toContain("~/Projects");
  await type("Taken");
  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Save').click()`);
  await page.until("document.body.innerText.includes('Taken.beproj already exists')");
  await page.evaluate(`[...document.querySelectorAll('[tabindex="-1"]')].find((d) => d.innerText.includes('Save As')).querySelector('input').focus()`);
  await type("Episode 12 to share");
  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Choose…').click()`);
  await page.until("document.body.innerText.includes('~/Shared')");
  await page.click(...(await centre('[aria-label="Standalone project"]')));
  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Save').click()`);
  await page.until("!document.body.innerText.includes('Save As')");
  expect(ui.menus).toContain("saveAs:/Users/someone/Shared/Episode 12 to share (standalone)");
});

test.skipIf(skip)("the speech model is downloaded only when the user agrees, with progress; Not Now is remembered; Settings offers it again", async () => {
  const model = { id: "whisper-model", title: "Whisper large-v3-turbo speech model", description: "Transcripts are made on this Mac.", bytes: 574_041_195, present: false };
  const button = (label: string) => `[...document.querySelectorAll('button')].find((b) => b.textContent === '${label}')`;
  ui.send("resourceSheet", model);
  await page.until("document.body.innerText.includes('Download the Whisper large-v3-turbo speech model?')");
  expect(await page.evaluate<string>("document.querySelector('[data-resource]').innerText")).toContain("about 574 MB");
  await page.evaluate(`${button("Not Now")}.click()`);
  await page.until("!document.querySelector('[data-resource]')");
  await arrived(() => ui.menus.includes("declineResource:whisper-model"));
  expect(ui.menus).toContain("declineResource:whisper-model");
  expect(ui.menus).not.toContain("fetchResource:whisper-model");

  // Settings › General offers it again; downloading shows progress, Cancel stops it, Hide leaves it running.
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", resources: [model], preferences: await ui.core.preferences(), tab: "transcripts" });
  await page.until(`!!${button("Download Speech Model…")}`);
  await page.evaluate(`${button("Download Speech Model…")}.click()`);
  await page.until("!!document.querySelector('[data-resource]')");
  // Return is the sheet's default (Download) wherever the focus is: with Not Now focused it doesn't also decline.
  await page.evaluate(`${button("Not Now")}.focus()`);
  await page.key("Enter", "Enter");
  await arrived(() => ui.menus.includes("fetchResource:whisper-model"));
  await Bun.sleep(100);
  expect(ui.menus.filter((m) => m === "declineResource:whisper-model")).toHaveLength(1);
  ui.send("resourceJob", { id: "job-download", state: "running", progress: 0.42 });
  await page.until("document.querySelector('[data-resource-progress]')?.innerText.includes('42%')");
  await page.evaluate(`${button("Cancel Download")}.click()`);
  await arrived(() => ui.menus.includes("cancelJob:job-download"));
  ui.send("resourceJob", { id: "job-download", state: "failed", progress: 0.42, error: "cancelled" });
  await page.until(`!!${button("Download")}`);
  await page.evaluate(`${button("Download")}.click()`);
  ui.send("resourceJob", { id: "job-download", state: "running", progress: 0.9 });
  await page.until("document.querySelector('[data-resource-progress]')?.innerText.includes('90%')");
  ui.send("resourceJob", { id: "job-download", state: "done", progress: 1 });
  await page.until("!document.querySelector('[data-resource]')");
});

test.skipIf(skip)("Settings › General's Comment Presets: the four most repeated to start with, typed in place, moved, deleted and added, kept for every project; a preset ending in … opens Comment on Clip's box with its text to finish", async () => {
  const pref = async () => JSON.parse((await ui.core.preferences()).find((p) => p.id === "commentPresets")!.value) as string[];
  const start = await pref();
  expect(start).toEqual(["Extend this clip by a second.", "Extend this clip by two seconds.", "Add a motion graphic here based on what I say.", "Zoom in on each one as I mention it."]);
  try {
    ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", resources: [], preferences: await ui.core.preferences(), secrets: await ui.core.secrets(), tab: "general" });
    await page.until("document.querySelectorAll('[data-comment-preset]').length === 4");
    // Typed in place: kept as the box loses focus.
    await page.evaluate("(() => { const i = document.querySelector('[data-comment-preset=\"0\"] input'); i.focus(); i.select(); })()");
    await type("Extend this clip by half a second.");
    await page.evaluate("document.querySelector('[data-comment-preset=\"0\"] input').blur()");
    await arrived(async () => (await pref())[0] === "Extend this clip by half a second.");
    // Moved up, deleted.
    await page.evaluate("document.querySelector('[data-comment-preset=\"3\"] [data-comment-preset-up]').click()");
    await arrived(async () => (await pref())[2] === "Zoom in on each one as I mention it.");
    await page.evaluate("document.querySelector('[data-comment-preset=\"1\"] [data-comment-preset-delete]').click()");
    await arrived(async () => (await pref()).length === 3);
    expect(await pref()).toEqual(["Extend this clip by half a second.", "Zoom in on each one as I mention it.", "Add a motion graphic here based on what I say."]);
    // New Preset: an empty row, kept once something is typed in it.
    await page.evaluate("document.querySelector('[data-comment-preset-new]').click()");
    await page.until("document.querySelectorAll('[data-comment-preset]').length === 4");
    await page.evaluate("document.querySelector('[data-comment-preset=\"3\"] input').focus()");
    await type("Show a screenshot of …");
    await page.evaluate("document.querySelector('[data-comment-preset=\"3\"] input').blur()");
    await arrived(async () => (await pref()).length === 4);
    expect((await pref())[3]).toBe("Show a screenshot of …");
    await page.key("Escape", "Escape");
  } finally {
    await ui.core.setPreference("commentPresets", JSON.stringify(start));
  }
  // A preset ending in … : the comment box over the clip, its ids then the preset's text, to finish typing.
  const target = clips().find((c) => c.type === "screen" || c.type === "video")!;
  await run("selection.set", { clips: [target.id] });
  ui.send("commentAction", { comment: target.id, op: "preset", text: "Show a screenshot of " });
  await page.until("!!document.querySelector('textarea[data-comment-editor], [data-comment-editor] textarea')");
  const value = await page.evaluate<string>("(document.querySelector('textarea[data-comment-editor]') ?? document.querySelector('[data-comment-editor] textarea')).value");
  expect(value.startsWith(`[${target.id}`)).toBe(true);
  expect(value.endsWith("] Show a screenshot of ")).toBe(true);
  await page.key("Escape", "Escape");
});

test.skipIf(skip)("Settings › AI › Motion Graphics says who draws them: Google Chrome when installed, Chrome's renderer once downloaded, else WebKit with Download Chrome's Renderer…, which asks first", async () => {
  const chrome = { id: "chrome-renderer", title: "Chrome renderer for motion graphics", description: "Motion graphics drawn by Chrome look as designed.", bytes: 105_866_992, present: false, atLaunch: true };
  const row = "document.querySelector('[data-resource-row=\"chrome-renderer\"]')";
  const open = async (r: object) => {
    ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", resources: [r], preferences: await ui.core.preferences(), secrets: await ui.core.secrets(), tab: "ai" });
    await page.until(`!!${row}`);
    return page.evaluate<string>(`${row}.innerText`);
  };
  expect(await open({ ...chrome, needless: "Google Chrome is installed: it draws them" })).toBe("Google Chrome");
  expect(await open({ ...chrome, present: true })).toBe("Chrome's renderer (downloaded)");
  expect(await open(chrome)).toContain("WebKit");
  expect(await page.evaluate<string>(`${row}.closest('[data-settings-row]')?.innerText ?? document.body.innerText`)).toContain("106 MB");
  await page.evaluate("document.querySelector('[data-chrome-download]').click()");
  await page.until("document.body.innerText.includes('Download the Chrome renderer for motion graphics?')");
  expect(ui.menus).not.toContain("fetchResource:chrome-renderer");
  await page.evaluate(`[...document.querySelectorAll('[data-resource] ~ div button, button')].find((b) => b.textContent === 'Not Now').click()`);
  await page.until("!document.querySelector('[data-resource]')");
  await arrived(() => ui.menus.includes("declineResource:chrome-renderer"));
});

test.skipIf(skip)("Settings › AI opens on Beacon Cloud: Sign In goes through the browser, then it shows who, the credits left and each edit, opened on the web; Sign Out; Your Keys has the keys, Send with cloud edits and model choices; opened to add a key, it's on Your Keys", async () => {
  const button = (label: string) => `[...document.querySelectorAll('button')].find((b) => b.textContent === '${label}')`;
  const sheet = async (tab: string) => ({ exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", resources: [], preferences: await ui.core.preferences(), secrets: await ui.core.secrets(), tab });
  const { server, browse, quality } = signInStandIn();
  process.env.BEACON_CLOUD_AUTH = `http://localhost:${server.port}`;
  setOpenPage((url) => void browse(url));
  const opened: string[] = [];
  const openUrl = ui.core.openUrl;
  ui.core.openUrl = async (url) => void opened.push(url);
  try {
    // Browsed to from General: Beacon Cloud first, signed out.
    ui.send("settingsSheet", await sheet("general"));
    await page.until("!!document.querySelector('[data-section=\"ai\"]')");
    await page.evaluate("document.querySelector('[data-section=\"ai\"]').click()");
    await page.until("!!document.querySelector('[data-cloud-sign-in]')");
    expect(await has('[data-secret="openai-api-key"]')).toBe(false);
    expect(await has('[data-secret="firecrawl-api-key"]')).toBe(false);
    await page.evaluate("document.querySelector('[data-cloud-open]').click()");
    await arrived(() => opened.length === 1);
    // Signed out, it opens what Beacon Cloud is, not the web app's sign-in.
    expect(opened).toEqual(["https://beaconedit.com/cloud/"]);
    // Sign In: the browser answers, and the tab shows the account.
    await page.evaluate("document.querySelector('[data-cloud-sign-in]').click()");
    await page.until("document.querySelector('[data-cloud-email]')?.textContent === 'ada@example.com'", 10000);
    expect(await page.evaluate<string>("document.querySelector('[data-cloud-credits]').textContent")).toContain("412 left");
    // Quality is the account's, set here or on the web: Best asked for, and kept as the account says it.
    expect(await page.evaluate<string>("document.querySelector('[data-cloud-quality]').value")).toBe("balanced");
    await page.evaluate("(() => { const s = document.querySelector('[data-cloud-quality]'); s.value = 'best'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await arrived(() => quality.now === "best");
    expect(await page.evaluate<string>("document.querySelector('[data-cloud-quality]').value")).toBe("best");
    // Signed in, the top bar's ring fills with the credits used (88 of 500); it opens the AI panel on Credits, as its tab.
    await page.evaluate("window.dispatchEvent(new Event('focus'))");
    await page.until("document.querySelector('[data-credits-ring]')?.dataset.creditsRing === '18'", 5000);
    await page.evaluate("document.querySelector('[data-credits-ring]').click()");
    await page.until("!!document.querySelector('[data-ask-ai-credits]')", 5000);
    expect(await page.evaluate<string>("window.harness.replica.get().askAi")).toBe("credits");
    expect(await page.evaluate<string | null>("document.querySelector('[data-credits-ring]').getAttribute('aria-pressed')")).toBe("true");
    expect(await page.evaluate<string | null>("document.querySelector('[data-ask-ai-button]').getAttribute('aria-pressed')")).toBe("false");
    // What's left leads; what they went on is a list, most first, with no bars (one pool, nothing capped).
    expect(await page.evaluate<string>("document.querySelector('[data-credits-left]').textContent")).toBe("412 credits left");
    const credits = await page.evaluate<string>("document.querySelector('[data-ask-ai-credits]').textContent");
    expect(credits).toContain("88 of 500 used");
    await page.screenshot(join(dir, "ask-ai-credits.png"));
    expect(await page.evaluate<string[]>("[...document.querySelectorAll('[data-credits-spent] li')].map((e) => e.textContent)")).toEqual(["Edit60", "Motion graphic28"]);
    // Upgrade, full width, opens the web app's upgrade page.
    const widths = await page.evaluate<[number, number]>("[document.querySelector('[data-ask-ai-account]'), document.querySelector('[data-ask-ai-credits]')].map((e) => e.getBoundingClientRect().width)");
    expect(widths[0]).toBe(widths[1]);
    await page.evaluate("document.querySelector('[data-ask-ai-account]').click()");
    await arrived(() => opened.length === 2);
    expect(opened[1]).toBe("https://app.beaconedit.com/?page=upgrade");
    // The sparkle moves the open panel to Ask; the ring again to Credits; the ring once more closes it.
    await page.evaluate("document.querySelector('[data-ask-ai-button]').click()");
    await page.until("!document.querySelector('[data-ask-ai-credits]') && !!document.querySelector('[data-ask-ai-prompt]')");
    await page.evaluate("document.querySelector('[data-credits-ring]').click()");
    await page.until("!!document.querySelector('[data-ask-ai-credits]')");
    await page.evaluate("document.querySelector('[data-credits-ring]').click()");
    await page.until("!document.querySelector('[data-ask-ai-panel]')");
    expect(await page.evaluate<boolean>("document.body.textContent.includes('Edited Online')")).toBe(true);
    expect(await page.evaluate<string[]>("[...document.querySelectorAll('[data-cloud-edit]')].map((e) => e.textContent)")).toEqual([expect.stringContaining("Launch video"), expect.stringContaining("Short")]);
    await page.evaluate("document.querySelector('[data-cloud-edit=\"job-c\"]').click()");
    await arrived(() => opened.length === 3);
    expect(opened[2]).toBe("https://app.beaconedit.com/?edit=job-a");
    // The skills kept there, each opening the web app's Skills page.
    await page.until("document.querySelector('[data-cloud-skill=\"skl-1\"]')?.textContent === 'Paper cutout'");
    await page.evaluate("document.querySelector('[data-cloud-account]').click()");
    await arrived(() => opened.length === 4);
    expect(opened[3]).toBe("https://app.beaconedit.com/?page=account");
    // Sign Out: signed out again.
    // Your Keys and back: the account shows at once, read again behind it; the beta's access token isn't offered.
    const toTab = (id: string) => page.evaluate(`document.querySelector('[data-ai-tab] [data-option="${id}"]').click()`);
    await toTab("keys");
    await page.until("!document.querySelector('[data-ai-cloud]')");
    expect(await has('[data-secret="beacon-cloud-token"]')).toBe(false);
    await toTab("cloud");
    expect(await page.evaluate<string | null>("document.querySelector('[data-cloud-email]')?.textContent ?? null")).toBe("ada@example.com");
    await page.until("!document.querySelector('[data-cloud-updating]')");
    // Sign Out on the Credits tab: signed out, the ring goes and the panel is back on Ask.
    await page.evaluate("document.querySelector('[data-credits-ring]').click()");
    await page.until("!!document.querySelector('[data-credits-sign-out]')");
    await page.evaluate("document.querySelector('[data-credits-sign-out]').click()");
    await page.until("!document.querySelector('[data-credits-ring]') && !!document.querySelector('[data-ask-ai-prompt]')", 5000);
    await page.evaluate("window.harness.replica.askAi(undefined)");
    // Signed in again, then out from Settings › AI (opened again, it reads the account again).
    await toTab("keys");
    await toTab("cloud");
    await page.until("!!document.querySelector('[data-cloud-sign-in]')", 5000);
    await page.evaluate("document.querySelector('[data-cloud-sign-in]').click()");
    await page.until("document.querySelector('[data-cloud-email]')?.textContent === 'ada@example.com'", 10000);
    await page.evaluate("document.querySelector('[data-cloud-sign-out]').click()");
    await page.until("!!document.querySelector('[data-cloud-sign-in]')");
  } finally {
    ui.core.openUrl = openUrl;
    delete process.env.BEACON_CLOUD_AUTH;
    server.stop(true);
  }
  await expect(ui.core.openUrl("file:///etc/hosts")).rejects.toThrow("only https pages");
  // Your Keys: the keys, and who makes motion graphics (Gemini one of them).
  await page.evaluate("document.querySelector('[data-ai-tab] [data-option=\"keys\"]').click()");
  await page.until(`!!document.querySelector('[data-secret="openai-api-key"] input')`);
  expect(await page.evaluate<string[]>("[...document.querySelectorAll('[data-preference=motionPlanner] option')].map((o) => o.textContent)")).toContain("Gemini");
  // Whether the keys go with a cloud job: shown, and on unless turned off.
  expect(await page.evaluate<string>("document.querySelector('[data-preference=cloudKeys]').value")).toBe("on");
  expect(await page.evaluate<string>("document.querySelector('[data-settings-section]').textContent")).toContain("OpenRouter for the rough cut, OpenAI for retakes, Epidemic Sound for music");
  await page.evaluate("document.querySelector('[data-preference=cloudKeys]').scrollIntoView({ block: 'center' })");
  await page.screenshot(join(dir, "cloud-keys.png"));
  await page.evaluate(`${button("Close")}?.click()`);
  // Opened straight to AI (an Open Settings… for a missing key): Your Keys.
  ui.send("settingsSheet", await sheet("ai"));
  await page.until(`!!document.querySelector('[data-secret="openai-api-key"] input')`);
  expect(await has("[data-ai-cloud]")).toBe(false);
});

test.skipIf(skip)("Settings › Transcripts picks the transcriber; OpenAI's waits for a key, says the audio is uploaded, and removing the key goes back to Whisper", async () => {
  const model = { id: "whisper-model", title: "Whisper large-v3-turbo speech model", description: "", bytes: 574_041_195, present: false };
  const button = (label: string) => `[...document.querySelectorAll('button')].find((b) => b.textContent === '${label}')`;
  const pick = (value: string) => page.evaluate(`(() => { const s = document.querySelector('[data-transcriber]'); s.value = '${value}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const value = async () => (await ui.core.preferences()).find((p) => p.id === "transcriber")!.value;
  // Changing the transcriber transcribes the project's media again: not here (OpenAI's would be sent the test key).
  ui.core.setAutomatic((analyzer) => analyzer !== "transcript");
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", resources: [model], preferences: await ui.core.preferences(), secrets: await ui.core.secrets(), tab: "transcripts" });
  await page.until("document.querySelector('[data-transcriber]')?.value === 'whisper'");
  expect(await has("[data-resource-row]")).toBe(true);
  // Apple's needs nothing: chosen at once, and the model isn't offered.
  await pick("apple");
  await arrived(() => ui.menus.includes("setPreference:transcriber=apple"));
  await page.until("!document.querySelector('[data-resource-row]')");
  expect(await value()).toBe("apple");
  // OpenAI's waits for its key, and says where the audio goes.
  await pick("openai");
  await page.until("!!document.querySelector('[data-api-key=\"unset\"]')");
  expect(await page.evaluate<string>(`document.querySelector('[data-api-key]').closest('[tabindex="-1"]').innerText`)).toContain("uploaded to OpenAI");
  expect(await value()).toBe("apple");
  expect(ui.menus).not.toContain("setPreference:transcriber=openai");
  // Every key is in Settings › AI: added there, OpenAI's is chosen and Settings comes back here.
  await page.evaluate(`${button("Add Key in AI…")}.click()`);
  await page.until(`!!document.querySelector('[data-secret="openai-api-key"] input')`);
  // Beacon Cloud is signed in to, not given a token here.
  expect(await page.evaluate<boolean>(`!!document.querySelector('[data-secret="beacon-cloud-token"]')`)).toBe(false);
  expect(await page.evaluate<boolean>(`!!document.querySelector('[data-secret="openrouter-api-key"] input')`)).toBe(true);
  await page.click(...(await centre('[data-secret="openai-api-key"] input')));
  await type("sk-test-123");
  await page.key("Enter", "Enter");
  await page.until("document.querySelector('[data-transcriber]')?.value === 'openai'");
  expect(ui.menus).toContain("setSecret:openai-api-key=set");
  expect(await value()).toBe("openai");
  expect(await has('[data-api-key="set"]')).toBe(true);
  // An agent can't choose an option whose key is missing; without its key, OpenAI's goes back to Whisper.
  await page.evaluate(`document.querySelector('[data-section="ai"]').click()`);
  // Browsed to, AI opens on Beacon Cloud: the keys are on Your Keys.
  await page.until("!!document.querySelector('[data-ai-tab]')");
  await page.evaluate(`document.querySelector('[data-ai-tab] [data-option="keys"]').click()`);
  await page.until(`document.querySelector('[data-secret="openai-api-key"]')?.dataset.apiKey === 'set'`);
  await page.evaluate(`[...document.querySelectorAll('[data-secret="openai-api-key"] button')].find((b) => b.textContent === 'Remove').click()`);
  await arrived(() => ui.menus.includes("setSecret:openai-api-key=removed"));
  await page.evaluate(`document.querySelector('[data-section="transcripts"]').click()`);
  await page.until("document.querySelector('[data-transcriber]')?.value === 'whisper'");
  expect(await value()).toBe("whisper");
  await expect(ui.core.setPreference("transcriber", "openai")).rejects.toThrow(/only the user can add/);
  await page.evaluate(`${button("Done")}.click()`);
  await page.until("!document.querySelector('[data-transcriber]')");
  ui.core.setAutomatic(() => true);
}, 20000);

test.skipIf(skip)("Settings › Best Take picks who keeps the best of a retake: OpenAI's waits for the key, which the transcriber's row then shares, and removing it goes back to Beacon's own", async () => {
  const row = (id: string) => `[data-preference-row="${id}"]`;
  const pick = (id: string, value: string) => page.evaluate(`(() => { const s = document.querySelector('[data-preference="${id}"]'); s.value = '${value}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const value = async (id: string) => (await ui.core.preferences()).find((p) => p.id === id)!.value;
  ui.core.setAutomatic((analyzer) => analyzer !== "transcript");
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", resources: [], preferences: await ui.core.preferences(), secrets: await ui.core.secrets(), tab: "transcripts" });
  await page.until(`document.querySelector('[data-preference="retake-judge"]')?.value === 'beacon'`);
  expect(await page.evaluate<string>(`document.querySelector('${row("retake-judge")}').innerText`)).toContain("Best Take");
  await pick("retake-judge", "openai");
  await page.until(`!!document.querySelector('${row("retake-judge")} [data-api-key="unset"]')`);
  expect(await page.evaluate<string>(`document.querySelector('${row("retake-judge")}').innerText`)).toContain("not the audio");
  expect(await value("retake-judge")).toBe("beacon");
  await page.evaluate(`[...document.querySelectorAll('${row("retake-judge")} button')].find((b) => b.textContent === 'Add Key in AI…').click()`);
  await page.until(`!!document.querySelector('[data-secret="openai-api-key"] input')`);
  await page.click(...(await centre('[data-secret="openai-api-key"] input')));
  await type("sk-test-456");
  await page.key("Enter", "Enter");
  await page.until(`!!document.querySelector('${row("retake-judge")} [data-api-key="set"]')`);
  expect(await value("retake-judge")).toBe("openai");
  // The key is the transcriber's too: OpenAI's there is chosen at once, with no key to type.
  await pick("transcriber", "openai");
  await page.until(`!!document.querySelector('${row("transcriber")} [data-api-key="set"]')`);
  expect(await value("transcriber")).toBe("openai");
  await pick("transcriber", "whisper");
  await arrived(() => ui.menus.includes("setPreference:transcriber=whisper"));
  await page.evaluate(`document.querySelector('[data-section="ai"]').click()`);
  // Browsed to, AI opens on Beacon Cloud: the keys are on Your Keys.
  await page.until("!!document.querySelector('[data-ai-tab]')");
  await page.evaluate(`document.querySelector('[data-ai-tab] [data-option="keys"]').click()`);
  await page.until(`document.querySelector('[data-secret="openai-api-key"]')?.dataset.apiKey === 'set'`);
  await page.evaluate(`[...document.querySelectorAll('[data-secret="openai-api-key"] button')].find((b) => b.textContent === 'Remove').click()`);
  await page.until(`document.querySelector('[data-secret="openai-api-key"]')?.dataset.apiKey === 'unset'`);
  await page.evaluate(`document.querySelector('[data-section="transcripts"]').click()`);
  await page.until(`document.querySelector('[data-preference="retake-judge"]')?.value === 'beacon'`);
  expect(await value("retake-judge")).toBe("beacon");
  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()`);
  await page.until("!document.querySelector('[data-transcriber]')");
  ui.core.setAutomatic(() => true);
}, 20000);

test.skipIf(skip)("offline, what needs the internet says so: the AI tools grey out while OpenAI's transcriber has media to transcribe, Settings marks it and the speech model's download", async () => {
  const model = { id: "whisper-model", title: "Whisper large-v3-turbo speech model", description: "", bytes: 574_041_195, present: false };
  const offline = (off: boolean) => page.evaluate(`(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => ${!off} }); window.dispatchEvent(new Event('${off ? "offline" : "online"}')); })()`);
  const greyed = () => page.evaluate<boolean[]>("['silences', 'retakes', 'clean', 'broll', 'angles', 'motion', 'music', 'captions'].map((id) => document.querySelector(`[data-ai=${id}]`).disabled)");
  // Nothing is sent to OpenAI: no transcript starts on its own here.
  ui.core.setAutomatic((analyzer) => analyzer !== "transcript");
  try {
    await ui.core.setSecret("openai-api-key", "sk-test");
    await ui.core.setPreference("transcriber", "openai");
    await run("panel.show", { tool: "ai" });
    await page.until("document.querySelectorAll('[data-ai]').length === 8");
    expect(await greyed()).toEqual([false, false, false, false, false, false, false, false]);
    await offline(true);
    await page.until("!!document.querySelector('[data-ai-offline]')");
    // B-roll's prompt and a motion graphic's words can be typed: they need no transcript. Clean Audio, camera angles and Music are online.
    expect(await greyed()).toEqual([true, true, true, false, true, false, true, true]);
    expect(await page.evaluate<string>("document.querySelector('[data-ai-offline]').textContent")).toContain("Whisper through OpenAI needs the internet");
    await page.screenshot(join(dir, "ai-offline.png"));
    // A transcriber on this Mac works offline.
    await ui.core.setPreference("transcriber", "apple");
    await page.until("!document.querySelector('[data-ai-offline]')");
    // So do adding B-roll and Apple's planner: only making its footage (and OpenAI's planner) needs the internet.
    expect(await greyed()).toEqual([false, false, true, false, true, false, true, false]);
    await ui.core.setPreference("transcriber", "openai");
    await page.until("!!document.querySelector('[data-ai-offline]')");
    // Settings says so, and offers the others; the speech model can't be downloaded.
    ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", resources: [model], preferences: await ui.core.preferences(), secrets: await ui.core.secrets(), tab: "transcripts" });
    await page.until("document.querySelector('[data-transcriber]')?.value === 'openai'");
    expect(await page.evaluate<string>("document.querySelector('[data-offline]').textContent")).toContain("can't transcribe until you're back online");
    await page.evaluate("(() => { const s = document.querySelector('[data-transcriber]'); s.value = 'whisper'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await page.until("!!document.querySelector('[data-resource-row]')");
    expect(await page.evaluate<boolean>("[...document.querySelectorAll('[data-resource-row] button')][0].disabled")).toBe(true);
    expect(await page.evaluate<string>("[...document.querySelectorAll('[data-transcriber] option')].find((o) => o.value === 'openai').textContent")).toContain("(needs the internet)");
    expect(await page.evaluate<boolean>("[...document.querySelectorAll('[data-transcriber] option')].find((o) => o.value === 'openai').disabled")).toBe(true);
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-transcriber]')");
    // Back online, nothing is greyed.
    await ui.core.setPreference("transcriber", "openai");
    await offline(false);
    await page.until("!document.querySelector('[data-ai-offline]')");
    expect(await greyed()).toEqual([false, false, false, false, false, false, false, false]);
  } finally {
    await offline(false);
    await ui.core.setSecret("openai-api-key", null);
    await ui.core.setPreference("transcriber", "whisper");
    ui.core.setAutomatic(() => true);
  }
}, 30000);

test.skipIf(skip)("zoomed all the way in, the timeline shows ten frames", async () => {
  await run("timeline.zoom", { to: "max" });
  const s = await session();
  expect((s.timeline.end - s.timeline.start) * 30).toBeCloseTo(10, 0);
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("opening a project whose proxies are all built doesn't hang, and an export outlives its project", async () => {
  const core = new LocalCore({ configDir: join(dir, "second-config") });
  // Proxies made on their own, as the hang needed them.
  await core.setSettings({ autoProxy: { recording: true, video: true } });
  const path = join(dir, "second.beproj");
  const h = await core.create({ path });
  await core.import(h, [RECORDING]);
  // Proxies the main suite's view may still be building: whatever is left, the event loop must keep running.
  const view = core.attachView(h, { offscreen: { width: 320, height: 180 } } as never, { silent: true, proxies: true });
  await Bun.sleep(50);
  view.close();
  const states: string[] = [];
  core.watchApp((e) => e.kind === "job" && e.job.kind === "export" && e.job.state !== "running" && states.push(e.job.state));
  const job = await core.export(h, { output: join(dir, "out.mp4"), from: 0, to: 1 });
  await core.close(h);
  await job.done;
  expect(states).toEqual(["done"]);
}, 120000);

test.skipIf(skip)("the rotation gizmo turns a clip by dragging a ring, one undo step; its effects are on the fx tab", async () => {
  await run("playhead.set", { time: 1 });
  await select([screen.id]);
  await run("inspector.tab", { tab: "transform" });
  await page.until("!!document.querySelector('[data-rotation-gizmo]')");
  const undoBefore = (await ui.core.history(ui.handle)).undo.length;
  // The Z ring's right-hand edge, dragged counter-clockwise.
  const [sx, sy] = await page.evaluate<[number, number]>(
    `(() => { const g = document.querySelector('[data-rotation-gizmo]').getBoundingClientRect(); const b = document.querySelector('[data-ring=z]').getBBox(); return [g.x + ((b.x + b.width) * g.width) / 112 - 1, g.y + ((b.y + b.height / 2) * g.height) / 112]; })()`,
  );
  await page.drag([sx, sy], [sx - 20, sy - 30]);
  await Bun.sleep(300);
  const degrees = ((clip(screen.id).props.transform as { rotation: number }).rotation * 180) / Math.PI;
  expect(degrees).toBeGreaterThan(20);
  expect((await ui.core.history(ui.handle)).undo.length - undoBefore).toBe(1);
  await ui.core.undo(ui.handle);

  await run("effect.add", { clip: screen.id, type: "drop-shadow" });
  const fx = clip(screen.id).effects.at(-1)!;
  await run("effect.select", { effects: [{ clip: screen.id, id: fx.id }] });
  expect((await session()).inspector).toBe("effects");
  await page.until("[...document.querySelectorAll('span')].some((s) => s.textContent === 'Drop Shadow')");
  await run("inspector.tab", { tab: "transform" });
  await Bun.sleep(200);
  expect(await page.evaluate<boolean>("[...document.querySelectorAll('span')].some((s) => s.textContent === 'Drop Shadow')")).toBe(false);
  await ui.core.undo(ui.handle);
});

test.skipIf(skip)("a recording's camera and audio are linked and select together; its screen selects alone", async () => {
  await run("selection.clear");
  const camera = clips().find((c) => c.assetId === screen.assetId && c.type === "video")!;
  const audio = clips().find((c) => c.assetId === screen.assetId && c.type === "audio")!;
  expect(screen.linkId).toBeUndefined();
  expect(camera.linkId).toBeDefined();
  expect(audio.linkId).toBe(camera.linkId);
  await run("timeline.view", { start: 0, end: 10 });
  await Bun.sleep(300);
  const s = await session();
  const doc = ui.core.doc(ui.handle);
  const box = await page.evaluate<{ x: number; y: number; w: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; })()`);
  const header = headerWidth(doc.tracks);
  // Clear of the playhead (an earlier flow leaves it at 1 s), which a click near would grab.
  const x = box.x + header + ((3 - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const rowY = (id: string) => box.y + TRACKS_TOP + [...doc.tracks].reverse().findIndex((t) => t.clips.some((c) => c.id === id)) * s.timeline.trackHeight + s.timeline.trackHeight / 2;
  await page.click(x, rowY(camera.id));
  await Bun.sleep(300);
  expect([...(await session()).selection].sort()).toEqual([camera.id, audio.id].sort());
  await page.click(x, rowY(screen.id));
  await Bun.sleep(300);
  expect((await session()).selection).toEqual([screen.id]);
  // ⌘-click on a partly selected linked pair selects all of it; again, deselects it.
  await run("selection.set", { clips: [camera.id], linked: false });
  await run("selection.set", { clips: [audio.id], toggle: true });
  expect([...(await session()).selection].sort()).toEqual([camera.id, audio.id].sort());
  await run("selection.set", { clips: [audio.id], toggle: true });
  expect((await session()).selection).toEqual([]);
  await run("selection.clear");
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("dragging a linked clip draws the clips linked to it at the same offset on every frame", async () => {
  const camera = clips().find((c) => c.assetId === screen.assetId && c.type === "video")!;
  const audio = clips().find((c) => c.assetId === screen.assetId && c.type === "audio")!;
  // The camera alone, as the drag sees it in the app when it starts before the press's linked selection comes back.
  await select([camera.id]);
  const start = ticksToSeconds(camera.start);
  await run("timeline.view", { start: 0, end: 10 });
  await run("playhead.set", { time: 9 });
  await Bun.sleep(300);
  const [cam, aud] = [await timelinePlaces(camera.id), await timelinePlaces(audio.id)];
  const { box, xAt } = cam;
  // The leftmost accent pixel across the middle of a row: a move's ghost is outlined in it, the clips left behind aren't.
  const ghostLeft = (p: { y: number; h: number }) =>
    page.evaluate<number>(`(() => {
      const c = document.querySelector('canvas[data-timeline]'); const k = c.width / c.getBoundingClientRect().width;
      const probe = document.createElement('canvas').getContext('2d'); probe.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim(); probe.fillRect(0, 0, 1, 1);
      const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
      const row = c.getContext('2d').getImageData(0, Math.round((${p.y} + ${p.h} / 2) * k), c.width, 1).data;
      for (let x = 0; x < c.width; x++) if (Math.abs(row[x * 4] - r) + Math.abs(row[x * 4 + 1] - g) + Math.abs(row[x * 4 + 2] - b) < 40) return x / k;
      return -1;
    })()`);
  const y = box.y + cam.y + cam.h / 2;
  const from = box.x + xAt(start + 1);
  await page.move(from, y);
  await page.down(from, y);
  await page.move(from + 12, y);
  for (let i = 2; i <= 8; i++) {
    await page.move(from + i * 12, y);
    await Bun.sleep(50);
    const [c, a] = [await ghostLeft(cam), await ghostLeft(aud)];
    expect(c).toBeGreaterThan(xAt(start));
    expect(Math.abs(c - a)).toBeLessThan(2);
  }
  await page.up(from + 96, y);
  await Bun.sleep(300);
  expect(clip(audio.id).start - audio.start).toBe(clip(camera.id).start - camera.start);
  expect(clip(camera.id).start).toBeGreaterThan(camera.start);
  await ui.core.undo(ui.handle);
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("the Media Bin searches, filters by kind (Takes: the recordings alone), sorts and shows a list; its Import tile imports", async () => {
  await run("panel.show", { tool: "media" });
  await page.until("!!document.querySelector('[data-media-bin]')");
  const shown = () => page.evaluate<number>("document.querySelectorAll('[data-media-bin] [data-asset]').length");
  const all = await shown();
  expect(all).toBeGreaterThan(1);
  await page.evaluate("document.querySelector('[data-bin-kind=image]').click()");
  await Bun.sleep(200);
  expect(await shown()).toBe(Object.values(ui.core.doc(ui.handle).assets).filter((a) => a.kind === "image").length);
  // Takes: the user's recordings alone, each one item.
  await page.evaluate("document.querySelector('[data-bin-kind=recording]').click()");
  await Bun.sleep(200);
  const recordings = Object.values(ui.core.doc(ui.handle).assets).filter((a) => a.kind === "recording").length;
  expect(recordings).toBeGreaterThan(0);
  expect(await shown()).toBe(recordings);
  expect(await page.evaluate<string>("document.querySelector('[data-bin-kind=recording]').textContent")).toBe("Takes");
  await page.evaluate("document.querySelector('[data-bin-kind=all]').click()");
  await page.click(...(await centre("[data-bin-search]")));
  await type("zzz-no-such-media");
  await Bun.sleep(200);
  expect(await shown()).toBe(0);
  await page.key("Escape", "Escape");
  await Bun.sleep(200);
  expect(await shown()).toBe(all);
  await page.evaluate("document.querySelector('[data-bin-view]').click()");
  await Bun.sleep(200);
  expect(await page.evaluate<string>("document.querySelector('[data-bin-view]').title")).toBe("Show as a grid");
  await page.evaluate("document.querySelector('[data-bin-view]').click()");
  await page.evaluate(`(() => { const el = document.querySelector('[data-bin-sort]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, 'name:true'); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await Bun.sleep(200);
  const names = await page.evaluate<string[]>("[...document.querySelectorAll('[data-media-bin] [data-asset]')].map((e) => e.textContent.trim().toLowerCase())");
  expect(names).toEqual([...names].sort().reverse());
  await page.evaluate(`(() => { const el = document.querySelector('[data-bin-sort]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, 'added:false'); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await page.evaluate("document.querySelector('[data-bin-import]').click()");
  await arrived(() => ui.menus.at(-1) === "import");
  expect(ui.menus.at(-1)).toBe("import");
});

test.skipIf(skip)("Snapshot saves the frame, adds it to the Media Bin and says so with Show in Finder; it can save to a chosen folder, never inside a project", async () => {
  const before = Object.keys(ui.core.doc(ui.handle).assets).length;
  // The toolbar has split and snapshot, not undo, redo, cut, copy or paste (keys and the Edit menu do those).
  expect(await page.evaluate<number>(`[...document.querySelectorAll('button[title]')].filter((b) => /^(Undo|Redo|Cut|Copy|Paste)( \\(|$)/.test(b.title)).length`)).toBe(0);
  expect(await page.evaluate<boolean>(`!!document.querySelector('button[title^="Split"]')`)).toBe(true);
  await page.evaluate(`document.querySelector('button[title^="Snapshot"]').click()`);
  await page.until("[...document.querySelectorAll('[data-toast] button')].some((b) => b.textContent === 'Show in Finder')");
  expect(await page.evaluate<string>("document.querySelector('[data-toast]').textContent")).toMatch(/^Saved Snapshot .*\.png/);
  expect(Object.keys(ui.core.doc(ui.handle).assets).length).toBe(before + 1);
  await page.evaluate("document.querySelector('[data-toast] button[title=Dismiss]').click()");
  await page.until("!document.querySelector('[data-toast]')");
  await ui.core.undo(ui.handle);
  // A chosen folder (Settings > General > Save Snapshots To), checked as other writes are.
  const folder = mkdtempSync(join(tmpdir(), "beacon-shots-"));
  const r = await ui.core.captureFrame(ui.handle, 1, { folder });
  expect(r.path.startsWith(folder)).toBe(true);
  expect(existsSync(r.path)).toBe(true);
  await ui.core.undo(ui.handle);
  await expect(ui.core.captureFrame(ui.handle, 1, { folder: join(dir, "e2e.beproj") })).rejects.toThrow(/inside e2e\.beproj/);
  rmSync(folder, { recursive: true, force: true });
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet" });
  await page.until("(document.querySelector('[data-snapshot-folder]')?.textContent ?? '').includes(\"The project's media folder\")");
  await page.key("Escape", "Escape");
});

test.skipIf(skip)("the Export dialog warns when a muted track has audio, and Unmute unmutes only what it lists", async () => {
  const tracks = ui.core.doc(ui.handle).tracks;
  const audioTrack = tracks.find((t) => t.clips.some((c) => c.type === "audio"))!;
  const cameraTrack = tracks.find((t) => t.clips.some((c) => c.type === "video"))!;
  await run("track.set", { track: audioTrack.id, muted: true });
  await run("track.set", { track: cameraTrack.id, muted: true });
  const sheet = { name: "Muted", folder: dir, settings: DEFAULT_EXPORT, canvas: { width: 1920, height: 1080, fps: 30 }, duration: 10, files: [] };
  ui.send("exportSheet", sheet);
  await page.until("/is muted: its audio won't be exported/.test(document.querySelector('[data-export-muted]')?.textContent ?? '')");
  await page.evaluate("[...document.querySelectorAll('[data-export-muted] button')].find((b) => b.textContent === 'Unmute').click()");
  await page.until("!document.querySelector('[data-export-muted]')");
  const muted = (id: string) => !!ui.core.doc(ui.handle).tracks.find((t) => t.id === id)!.muted;
  // A camera clip has no audio: its muted track isn't listed and stays muted.
  expect(muted(audioTrack.id)).toBe(false);
  expect(muted(cameraTrack.id)).toBe(true);
  await run("track.set", { track: cameraTrack.id, muted: false });
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-export-muted]') && !document.body.innerText.includes('Encode audio')");
});

test.skipIf(skip)("⌘E with clips selected exports only those: just audio clips their sound alone, a picture without an audio track; with none, the whole project", async () => {
  const audio = clips().find((c) => c.type === "audio" && c.assetId === screen.assetId)!;
  const camera = clips().find((c) => c.type === "video" && c.assetId === screen.assetId)!;
  const label = (text: string) => `[...document.querySelectorAll('[role=checkbox]')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(text)})?.getAttribute('aria-checked')`;
  const title = () => page.evaluate<string>("document.querySelector('[role=dialog] h2, [role=dialog] [data-modal-title]')?.textContent ?? document.body.innerText");
  await select([audio.id]);
  await page.key("e", "KeyE", ["meta"]);
  await page.until("!!document.querySelector('[data-export-only]')");
  expect(await title()).toContain("Export Selection");
  expect(await page.evaluate<string>("document.querySelector('[data-export-only]').getAttribute('aria-label')")).toBe("Selected Clip");
  expect(await page.evaluate<string>("document.querySelector('[data-export-only]').textContent")).toStartWith("Selected Clip1 clip · ");
  // Which one is going out is said at the top and on the button, so a selection isn't exported by mistake.
  expect(await page.evaluate<string>("document.querySelector('[data-export-only]').getAttribute('aria-checked')")).toBe("true");
  expect(await page.evaluate<string>("document.querySelector('[data-export-whole]').getAttribute('aria-checked')")).toBe("false");
  expect(await page.evaluate<string>("document.querySelector('[data-export-go]').textContent")).toBe("Export Selection");
  expect(await page.evaluate<string | null>(label("Audio only"))).toBe("true");
  expect(await page.evaluate<boolean>("document.body.innerText.includes('.wav')")).toBe(true);
  await page.key("Enter", "Enter");
  const out = join(tmpdir(), "project selection.wav");
  await arrived(() => existsSync(out), 60_000);
  expect(existsSync(out)).toBe(true);
  rmSync(out, { force: true });
  // The whole video: the project's usual video format; Audio only then still goes back to audio.
  await page.key("e", "KeyE", ["meta"]);
  await page.until("!!document.querySelector('[data-export-only]')");
  await page.evaluate("document.querySelector('[data-export-whole]').click()");
  await page.until(`${label("Audio only")} === "false"`);
  expect(await page.evaluate<string>("document.querySelector('[data-export-go]').textContent")).toBe("Export");
  await page.evaluate(`[...document.querySelectorAll('[role=checkbox]')].find((b) => b.getAttribute('aria-label') === 'Audio only').click()`);
  await page.until(`${label("Audio only")} === "true"`);
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-export-only]')");

  await select([camera.id]);
  await page.key("e", "KeyE", ["meta"]);
  await page.until("!!document.querySelector('[data-export-only]')");
  expect(await page.evaluate<string | null>(label("Audio only"))).toBe("false");
  // Nothing selected is heard: Audio only can't be ticked.
  const disabled = (text: string) => page.evaluate<boolean>(`[...document.querySelectorAll('[role=checkbox]')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(text)})?.disabled ?? false`);
  expect(await disabled("Audio only")).toBe(true);
  await page.evaluate("[...document.querySelectorAll('button')].find((b) => /^Options/.test(b.textContent ?? ''))?.click()");
  await page.until(`${label("Encode audio")} === "false"`);
  // The whole video again, with its sound.
  await page.evaluate("document.querySelector('[data-export-whole]').click()");
  await page.until(`${label("Encode audio")} === "true"`);
  expect(await disabled("Audio only")).toBe(false);
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-export-only]')");

  // Clips selected inside an open group: only those, as on the main timeline.
  const group = (await run("clip.group", { clips: [camera.id, audio.id] })).results[0] as string;
  await run("group.open", { clip: group });
  await select([camera.id]);
  await page.key("e", "KeyE", ["meta"]);
  await page.until("!!document.querySelector('[data-export-only]')");
  expect(await page.evaluate<string>("document.querySelector('[data-export-only]').getAttribute('aria-label')")).toBe("Selected Clip");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-export-only]')");
  await run("group.close", {});
  await ui.core.undo(ui.handle);

  await select([]);
  await page.key("e", "KeyE", ["meta"]);
  await page.until("[...document.querySelectorAll('[role=checkbox]')].some((b) => b.getAttribute('aria-label') === 'Audio only')");
  expect(await has("[data-export-only]")).toBe(false);
  expect(await has("[data-export-whole]")).toBe(false);
  expect(await page.evaluate<string | null>(label("Audio only"))).toBe("false");
  expect(await disabled("Audio only")).toBe(false);
  await page.key("Escape", "Escape");
}, 90_000);

test.skipIf(skip)("⌘E with a still selected (text, an image) offers it as a picture: PNG, JPEG or WebP, Quality for the last two, cut to its edges; Whole Video goes back to video", async () => {
  const text = { text: "Picture", font: "Helvetica Neue", weight: 700, italic: false, size: 96, color: [1, 1, 1, 1], tracking: 0, lineSpacing: 0, align: "center", valign: "center" };
  const id = (await run("edit.addAnnotation", { type: "callout", time: 1, duration: 2, props: { callout: { shape: "text", width: 600, height: 200, cornerRadius: 8, text } } })).results[0] as string;
  await select([id]);
  await page.key("e", "KeyE", ["meta"]);
  await page.until("!!document.querySelector('[data-export-picture]')");
  const formats = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-export-format] option')].map((o) => o.value)");
  expect(await formats()).toEqual(["png", "jpg", "webp"]);
  // A picture has no time or sound: no Audio only, Speed or Options.
  expect(await page.evaluate<boolean>("document.body.innerText.includes('Audio only') || [...document.querySelectorAll('button')].some((b) => /^Options/.test(b.textContent ?? ''))")).toBe(false);
  expect(await has("input[name=export-quality], [data-name=export-quality]")).toBe(false);
  await page.evaluate(`(() => { const s = document.querySelector('[data-export-format]'); s.value = 'jpg'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await page.until("document.body.innerText.includes('Quality')");
  await page.key("Enter", "Enter");
  const out = join(tmpdir(), "project selection.jpg");
  await arrived(() => existsSync(out), 60_000);
  const probe = Bun.spawnSync([tool("ffprobe"), "-v", "error", "-show_entries", "stream=width,height,codec_name", "-of", "csv=p=0", out]).stdout.toString().trim().split(",");
  expect(probe[0]).toBe("mjpeg");
  expect(Number(probe[1])).toBeLessThan(600);
  rmSync(out, { force: true });
  // Whole Video: the video formats and their options again.
  await page.key("e", "KeyE", ["meta"]);
  await page.until("!!document.querySelector('[data-export-picture]')");
  await page.evaluate("document.querySelector('[data-export-whole]').click()");
  await page.until("!document.querySelector('[data-export-picture]')");
  expect(await formats()).toEqual(["mp4", "mov", "gif", "webm"]);
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-export-only]')");
  await ui.core.undo(ui.handle);
}, 90_000);

test.skipIf(skip)("Export's data rate is Automatic by default, by the output's size and rate", async () => {
  ui.send("exportSheet", { name: "Rate", folder: dir, settings: DEFAULT_EXPORT, canvas: { width: 1920, height: 1080, fps: 30 }, duration: 10, files: [] });
  await page.until(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'Options…')`);
  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Options…').click()`);
  const rate = `document.querySelector('input[data-rate]')`;
  await page.until(`!!${rate}`);
  expect(await page.evaluate<[string, boolean]>(`[${rate}.value, ${rate}.disabled]`)).toEqual(["10000", true]);
  // Fitted within 4K, the rate follows the size.
  await page.evaluate(`(() => { const s = [...document.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === '3840x2160')); s.value = '3840x2160'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await page.until(`${rate}.value === '40000'`);
  await page.key("Escape", "Escape");
});

test.skipIf(skip)("Export offers the captions' .srt as a tick box, off unless ticked, and not for audio only", async () => {
  ui.send("exportSheet", { name: "Subs", folder: dir, settings: DEFAULT_EXPORT, canvas: { width: 1920, height: 1080, fps: 30 }, duration: 10, files: exportFileChoices(ui.core.registry) });
  const box = `document.querySelector('[data-export-file="captions"]')`;
  await page.until(`!!${box}`);
  expect(await page.evaluate<string>(`${box}.textContent`)).toBe("Captions file (.srt)");
  expect(await page.evaluate<string>(`${box}.getAttribute('aria-checked')`)).toBe("false");
  await page.evaluate(`${box}.click()`);
  await page.until(`${box}.getAttribute('aria-checked') === 'true'`);
  // Audio only has no video for it to go beside.
  await page.evaluate(`[...document.querySelectorAll('[role=checkbox]')].find((b) => b.textContent === 'Audio only').click()`);
  await page.until(`!${box}`);
  expect(exportOptions({ ...DEFAULT_EXPORT, files: ["captions"] })).toMatchObject({ files: ["captions"] });
  expect(exportOptions(DEFAULT_EXPORT)).not.toHaveProperty("files");
  await page.key("Escape", "Escape");
});

test.skipIf(skip)("Export's Speed plays the whole file slower or faster: the offered speeds or any from 0.25× to 3× in 0.05 steps on its slider, with the length it comes out at", async () => {
  ui.send("exportSheet", { name: "Short", folder: dir, settings: DEFAULT_EXPORT, canvas: { width: 1080, height: 1920, fps: 30 }, duration: 60, files: [] });
  const speed = `document.querySelector('[data-export-speed]')`;
  const length = () => page.evaluate<string>(`document.querySelector('[data-export-length]').textContent`);
  await page.until(`!!${speed}`);
  expect(await page.evaluate<string>(`[...${speed}.options].map((o) => o.textContent).join(',')`)).toBe("0.5×,0.75×,Normal (1×),1.1×,1.2×,1.25×,1.5×,2×");
  expect(await length()).toBe("1:00.0");
  const choose = (v: string) => page.evaluate(`(() => { const s = ${speed}; s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await choose("1.2");
  await page.until(`document.querySelector('[data-export-length]').textContent === '1:00.0 → 0:50.0'`);
  // The slider's far right end is 3×; a little in from its left end, rounded to 0.05.
  const track = await page.evaluate<{ x: number; y: number; w: number }>(`(() => { const r = document.querySelector('[data-export-speed-slider] [data-slider-hit] > div').getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, w: r.width }; })()`);
  await page.click(track.x + track.w + 4, track.y);
  await page.until(`document.querySelector('[data-export-length]').textContent === '1:00.0 → 0:20.0'`);
  expect(await page.evaluate<string>(`${speed}.selectedOptions[0].textContent`)).toBe("3×");
  await page.click(track.x + track.w * (0.1 / 2.75), track.y);
  // 0.35×: a minute comes out at 2:51.4.
  await page.until(`document.querySelector('[data-export-length]').textContent === '1:00.0 → 2:51.4'`);
  expect(exportOptions({ ...DEFAULT_EXPORT, speed: 1.35 })).toMatchObject({ speed: 1.35 });
  expect(exportOptions(DEFAULT_EXPORT)).not.toHaveProperty("speed");
  await page.key("Escape", "Escape");
});

test.skipIf(skip)("Audio only lists just .wav, .m4a and .mp3, comes back to each side's last pick, and writes the mix with the video options hidden", async () => {
  ui.send("exportSheet", { name: "Voice", folder: dir, settings: DEFAULT_EXPORT, canvas: { width: 1920, height: 1080, fps: 30 }, duration: 10, range: { in: 1, out: 3 }, files: [] });
  await page.until(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'Options…')`);
  const menu = `[...document.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === 'mp4' || o.value === 'mp3'))`;
  const listed = () => page.evaluate<string>(`(() => { const s = ${menu}; return s.value + ':' + [...s.options].map((o) => o.value).join(','); })()`);
  const audioOnly = () => page.evaluate(`document.querySelector('[role=checkbox][aria-label="Audio only"]').click()`);
  const format = (f: string) => page.evaluate(`(() => { const s = ${menu}; s.value = '${f}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  expect(await listed()).toBe("mp4:mp4,mov,gif,webm");
  await format("webm");
  await audioOnly();
  await page.until(`${menu}.value === 'wav'`);
  expect(await listed()).toBe("wav:wav,m4a,mp3");
  await format("m4a");
  await audioOnly();
  await page.until(`${menu}.value === 'webm'`);
  await audioOnly();
  await page.until(`${menu}.value === 'm4a'`);
  await format("wav");
  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Options…').click()`);
  const heading = (name: string) => `[...document.querySelectorAll('div.text-text-strong')].some((d) => d.textContent === '${name}')`;
  const shown = () => page.evaluate<[boolean, boolean, boolean]>(`[${heading("Video")}, document.body.innerText.includes('Encode audio'), !!document.querySelector('input[data-rate]')]`);
  await page.until(heading("Audio"));
  // .wav has no data rate; .mp3 has the audio one only.
  expect(await shown()).toEqual([false, false, false]);
  await format("mp3");
  await page.until(`!!document.querySelector('input[data-rate]')`);
  expect(await shown()).toEqual([false, false, true]);
  await page.screenshot(join(dir, "export-audio-only.png"));
  await page.evaluate(`document.querySelector('[data-export-go]').click()`);
  await arrived(() => existsSync(join(dir, "Voice.mp3")), 20000);
  expect(existsSync(join(dir, "Voice.mp3"))).toBe(true);
}, 30000);

test.skipIf(skip)("Record lists the sources with their devices, counts down, and asks for what was chosen", async () => {
  const sheet = {
    permissions: { screen: "granted", camera: "denied", microphone: "granted" },
    displays: [{ id: 1, width: 1800, height: 1169 }],
    cameras: [{ id: "cam-1", name: "Elgato 4K X" }, { id: "cam-2", name: "MacBook Pro Camera" }],
    microphones: [{ id: "mic-1", name: "Blue Yeti" }, { id: "mic-2", name: "MacBook Pro Microphone" }],
    sources: { screen: { fps: 60 }, microphone: { id: "mic-1" }, systemAudio: true },
  };
  ui.send("recordSheet", sheet);
  await page.until("!!document.querySelector('[data-record]')");
  const on = (label: string) => page.evaluate<boolean>(`document.querySelector('[data-source="${label}"]').getAttribute('aria-checked') === 'true'`);
  expect([await on("Screen"), await on("Camera"), await on("Microphone"), await on("System audio")]).toEqual([true, false, true, true]);
  await page.evaluate(`document.querySelector('[data-source="Camera"]').click()`);
  await page.until("!!document.querySelector('[data-permission=camera]')");
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-permission=screen]')")).toBe(false);
  const opened = ui.menus.length;
  await page.evaluate("document.querySelector('[data-permission-open=camera]').click()");
  await arrived(() => ui.menus.slice(opened).includes("app:app.privacy:camera"));
  await page.evaluate(`document.querySelector('[data-source="System audio"]').click()`);
  const before = ui.menus.length;
  await page.evaluate("document.querySelector('[data-record-start]').click()");
  await page.until("!!document.querySelector('[data-countdown]')");
  await page.until("!document.querySelector('[data-countdown]') && !document.querySelector('[data-record]')", 6000);
  const asked = ui.menus.slice(before).find((m) => m.startsWith("startRecording:"))!;
  expect(JSON.parse(asked.slice("startRecording:".length))).toEqual({ screen: { display: 1, fps: 60 }, microphone: { id: "mic-1" }, camera: { id: "cam-1" } });
});

test.skipIf(skip)("Record previews the chosen screen and camera with the size each records at, and both audio levels, and stops when closed", async () => {
  const sheet = {
    permissions: { screen: "granted", camera: "granted", microphone: "granted" },
    displays: [{ id: 1, width: 1800, height: 1169, pixelWidth: 3600, pixelHeight: 2338 }],
    cameras: [{ id: "cam-1", name: "Elgato 4K X", width: 3840, height: 2160, fps: 30 }, { id: "cam-2", name: "MacBook Pro Camera", width: 1280, height: 720, fps: 30 }],
    microphones: [{ id: "mic-1", name: "Blue Yeti" }],
    sources: { screen: { display: 1, fps: 60 }, systemAudio: true, camera: { id: "cam-1" }, microphone: { id: "mic-1" } },
  };
  const before = ui.menus.length;
  ui.send("recordSheet", sheet);
  await page.until(
    "!!document.querySelector('[data-preview=Screen]') && !!document.querySelector('[data-preview=Camera]') && document.querySelector('[aria-label=\"Microphone level\"]')?.dataset.level === '-20' && document.querySelector('[aria-label=\"System audio level\"]')?.dataset.level === '-30'",
  );
  expect(await page.evaluate<string>("document.querySelector('[data-preview=Camera]').src")).toStartWith("data:image/jpeg;base64,");
  const size = (label: string) => page.evaluate<string>(`document.querySelector('[data-record-size=${label}]')?.textContent ?? ''`);
  expect([await size("Screen"), await size("Camera")]).toEqual(["3600 × 2338 · 60 fps", "3840 × 2160 · 30 fps"]);
  const previews = () => ui.menus.slice(before).filter((m) => m.startsWith("recordPreview:")).map((m) => JSON.parse(m.slice("recordPreview:".length)));
  expect(previews().at(-1)).toEqual({ screen: { display: 1 }, systemAudio: true, camera: { id: "cam-1" }, microphone: { id: "mic-1" } });
  // Another camera is previewed instead.
  await page.evaluate(`(() => { const s = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'cam-2')); s.value = 'cam-2'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await arrived(() => previews().at(-1)?.camera?.id === "cam-2");
  await page.until(`document.querySelector('[data-record-size=Camera]')?.textContent === '1280 × 720 · 30 fps'`);
  // A source turned off shows as off.
  await page.evaluate(`document.querySelector('[data-source="Screen"]').click()`);
  await page.until("!document.querySelector('[data-preview=Screen]') && document.querySelector('[data-record-monitors]').textContent.includes('Off')");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-record]')");
  await arrived(() => JSON.stringify(previews().at(-1)) === "{}");
  expect(previews().at(-1)).toEqual({});
});

test.skipIf(skip)("Help › Send Feedback… (or the rail's smiley): anonymous unless an email is given; a message, an optional reply email, diagnostics on (readable first); Send needs words, then thanks", async () => {
  const before = ui.menus.length;
  // The smiley at the foot of the tool rail asks the app for it, as Help › Send Feedback… does.
  await page.click(...(await centre("[data-feedback-open]")));
  await arrived(() => ui.menus.slice(before).includes("app:app.feedback"));
  ui.send("feedback", {});
  await page.until("!!document.querySelector('[data-feedback]')");
  expect(await page.evaluate<string>("document.querySelector('[data-feedback-anonymous]').textContent")).toContain("Sent anonymously");
  expect(await page.evaluate<boolean>("document.querySelector('[data-feedback-send]').disabled")).toBe(true);
  expect(await page.evaluate<string>("document.querySelector('[data-feedback-diagnostics]').getAttribute('aria-checked')")).toBe("true");
  await page.click(...(await centre("[data-feedback-show]")));
  await page.until("document.querySelector('[data-feedback-report]')?.textContent.includes('Beacon 0.0.0')");
  await page.click(...(await centre("[data-feedback-message]")));
  await type("Export stalled at 80%");
  await page.click(...(await centre("[data-feedback-email]")));
  await type("tester@example.com");
  expect(await page.evaluate<string>("document.querySelector('[data-feedback-anonymous]').textContent")).toContain("with your email");
  await page.click(...(await centre("[data-feedback-send]")));
  await page.until("!!document.querySelector('[data-feedback-sent]')");
  const sent = ui.menus.slice(before).find((m) => m.startsWith("sendFeedback:"))!;
  expect(JSON.parse(sent.slice("sendFeedback:".length))).toEqual({ message: "Export stalled at 80%", email: "tester@example.com", diagnostics: true });
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-feedback-sent]')");
});

test.skipIf(skip)("Screen Recording refused: once it is turned on in System Settings, the Record dialog offers Relaunch Beacon, which asks the app to relaunch", async () => {
  const devices = {
    permissions: { screen: "not granted", camera: "granted", microphone: "granted" },
    displays: [],
    cameras: [{ id: "cam-1", name: "MacBook Pro Camera" }],
    microphones: [{ id: "mic-1", name: "Blue Yeti" }],
    outputs: [],
  };
  ui.setNarrationDevices({ ...devices, sources: {}, hear: false, screenOn: false });
  const before = ui.menus.length;
  ui.send("recordSheet", { ...devices, mode: "take", sources: { screen: { display: 1, fps: 60 } } });
  await page.until("!!document.querySelector('[data-permission-open=screen]')");
  expect(await page.evaluate<boolean>("!document.querySelector('[data-relaunch]')")).toBe(true);
  // Turned on: within the next check (every two seconds), the prompt to relaunch.
  ui.setNarrationDevices({ ...devices, sources: {}, hear: false, screenOn: true });
  await page.until("!!document.querySelector('[data-relaunch]')", 5000);
  expect(await page.evaluate<string>("document.querySelector('[data-permission-relaunch]').textContent")).toContain("Screen Recording is on");
  await page.click(...(await centre("[data-relaunch]")));
  await arrived(() => ui.menus.slice(before).includes("app:app.relaunch"));
  expect(ui.menus.slice(before)).toContain("app:app.relaunch");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-record]')");
});

test.skipIf(skip)("Record asks macOS for a ticked camera it hasn't been asked about as the dialog opens, not at Record; allowed, its preview starts", async () => {
  const devices = {
    permissions: { screen: "granted", camera: "not asked", microphone: "granted" },
    displays: [{ id: 1, width: 1800, height: 1169 }],
    cameras: [{ id: "cam-1", name: "MacBook Pro Camera" }],
    microphones: [{ id: "mic-1", name: "Blue Yeti" }],
    outputs: [],
  };
  ui.setNarrationDevices({ ...devices, sources: {}, hear: false });
  const before = ui.menus.length;
  ui.send("recordSheet", { ...devices, mode: "take", sources: { screen: { display: 1, fps: 60 }, camera: { id: "cam-1" } } });
  // Asked once, for the camera only, with no Record pressed.
  await arrived(() => ui.menus.slice(before).includes("recordAccess:camera"));
  expect(ui.menus.slice(before).filter((m) => m.startsWith("recordAccess:"))).toEqual(["recordAccess:camera"]);
  // Allowed: the camera joins the preview.
  await page.until("!!document.querySelector('[data-preview=Camera]')");
  const previews = ui.menus.slice(before).filter((m) => m.startsWith("recordPreview:")).map((m) => JSON.parse(m.slice("recordPreview:".length)));
  expect(previews.at(-1)).toEqual({ screen: { display: 1 }, camera: { id: "cam-1" } });
  expect(ui.menus.slice(before).filter((m) => m.startsWith("recordAccess:"))).toHaveLength(1);
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-record]')");

  // The camera answered, the microphone's asking failing: the camera still joins the preview, and the failure is shown.
  const both = { ...devices, permissions: { screen: "granted", camera: "not asked", microphone: "not asked" } };
  ui.setNarrationDevices({ ...both, sources: {}, hear: false, failAccess: ["microphone"] });
  ui.send("recordSheet", { ...both, mode: "take", sources: { camera: { id: "cam-1" }, microphone: { id: "mic-1" } } });
  await page.until("!!document.querySelector('[data-preview=Camera]')");
  await page.until("(document.querySelector('[data-record-error]')?.textContent ?? '').includes('microphone')");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-record]')");
  ui.setNarrationDevices({ permissions: { screen: "granted", camera: "granted", microphone: "granted" }, displays: [], cameras: [], microphones: [{ id: "mic-1", name: "Blue Yeti" }], outputs: [], sources: { microphone: { id: "mic-1" } }, hear: false });
});

test.skipIf(skip)("Record moves a remembered display, camera or microphone that was unplugged to one that is there", async () => {
  const sheet = {
    permissions: { screen: "granted", camera: "granted", microphone: "granted" },
    displays: [{ id: 1, width: 1800, height: 1169 }],
    cameras: [{ id: "cam-1", name: "Elgato 4K X" }],
    microphones: [{ id: "mic-1", name: "Blue Yeti" }],
    sources: { screen: { display: 5, fps: 30 }, camera: { id: "gone" }, microphone: { id: "gone" } },
  };
  const before = ui.menus.length;
  ui.send("recordSheet", sheet);
  await page.until("!!document.querySelector('[data-record]')");
  const previews = () => ui.menus.slice(before).filter((m) => m.startsWith("recordPreview:")).map((m) => JSON.parse(m.slice("recordPreview:".length)));
  await arrived(() => previews().length > 0);
  expect(previews()[0]).toEqual({ screen: { display: 1 }, camera: { id: "cam-1" }, microphone: { id: "mic-1" } });
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-record]')");
});

test.skipIf(skip)("Record lists displays at the size each records at, and follows a display unplugged and plugged back while open", async () => {
  const big = { id: 5, width: 3360, height: 1890, pixelWidth: 3840, pixelHeight: 2160 };
  const laptop = { id: 1, width: 1800, height: 1169, pixelWidth: 3326, pixelHeight: 2160 };
  const devices = { permissions: { screen: "granted", camera: "granted", microphone: "granted" }, cameras: [], microphones: [], outputs: [] };
  const before = ui.menus.length;
  ui.send("recordSheet", { ...devices, displays: [big, laptop], sources: { screen: { display: 5, fps: 60 } } });
  await page.until("!!document.querySelector('[data-record]')");
  const options = () => page.evaluate<string[]>("[...document.querySelector('[data-record] select').options].map((o) => o.textContent)");
  expect(await options()).toEqual(["Display 1 (3840 × 2160)", "Display 2 (3326 × 2160)"]);
  const previews = () => ui.menus.slice(before).filter((m) => m.startsWith("recordPreview:")).map((m) => JSON.parse(m.slice("recordPreview:".length)));
  await arrived(() => previews().at(-1)?.screen?.display === 5);
  ui.send("recordDevices", { ...devices, displays: [laptop] });
  await arrived(() => previews().at(-1)?.screen?.display === 1);
  expect(await options()).toEqual(["Display 1 (3326 × 2160)"]);
  expect(await page.evaluate<string>("document.querySelector('[data-record-size=Screen]')?.textContent ?? ''")).toBe("3326 × 2160 · 60 fps");
  ui.send("recordDevices", { ...devices, displays: [big, laptop] });
  await page.until("document.querySelector('[data-record] select').options.length === 2");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-record]')");
  // With the dialog closed, a change doesn't open it.
  ui.send("recordDevices", { ...devices, displays: [laptop] });
  await Bun.sleep(200);
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-record]')")).toBe(false);
});

test.skipIf(skip)("The Record button at the top left opens the Record dialog, as File › Record… does, and hides while narrating", async () => {
  await page.until("!!document.querySelector('[data-record-button]')");
  const left = (selector: string) => page.evaluate<number>(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().left`);
  // First in the title bar, after the window's own buttons.
  expect(await page.evaluate<boolean>("document.querySelector('[data-titlebar]').firstElementChild.matches('[data-record-button]')")).toBe(true);
  expect(await left("[data-record-button]")).toBeLessThan(await left("[data-titlebar] button:not([data-record-button])"));
  const before = ui.menus.length;
  await page.evaluate("document.querySelector('[data-record-button]').click()");
  await arrived(() => ui.menus.slice(before).includes("openRecord"));
  expect(ui.menus.slice(before)).toContain("openRecord");
  ui.send("narrating", { started: Date.now(), from: 0, until: 5 });
  await page.until("!document.querySelector('[data-record-button]') && !!document.querySelector('[data-narrating]')");
  ui.send("narrating", null);
  await page.until("!!document.querySelector('[data-record-button]') && !document.querySelector('[data-narrating]')");
});

test.skipIf(skip)("The Narration panel records a narration itself, as Camtasia's does: microphone and level, the timeline's sound off by default, a countdown, Stop", async () => {
  ui.setNarrationDevices({
    permissions: { screen: "granted", camera: "granted", microphone: "granted" },
    displays: [],
    cameras: [],
    microphones: [{ id: "mic-1", name: "Blue Yeti" }, { id: "mic-2", name: "MacBook Pro Microphone" }],
    outputs: [],
    sources: { microphone: { id: "mic-2" } },
    hear: false,
  });
  await run("range.clear");
  await run("playhead.set", { time: 1 });
  const before = ui.menus.length;
  await run("panel.show", { tool: "narration" });
  await page.until("document.querySelector('[data-narration-panel] select')?.value === 'mic-2'");
  expect(await page.evaluate<boolean>("document.querySelector('[data-narration-hear]').getAttribute('aria-checked') === 'true'")).toBe(false);
  // Its level, previewed while idle.
  await arrived(() => ui.menus.slice(before).includes(`recordPreview:${JSON.stringify({ microphone: { id: "mic-2" } })}`));
  await page.until("document.querySelector('[data-narration-panel] [role=meter]')?.dataset.level === '-20'");
  await page.evaluate("document.querySelector('[data-narration-start]').click()");
  await page.until("/Starting in 3/.test(document.querySelector('[data-narration-countdown]')?.textContent ?? '')");
  await page.until("!document.querySelector('[data-narration-countdown]')", 6000);
  const asked = ui.menus.slice(before).find((m) => m.startsWith("startNarration:"))!;
  expect(JSON.parse(asked.slice("startNarration:".length))).toEqual({ microphone: { id: "mic-2" }, hear: false });
  ui.send("narrating", { started: Date.now(), from: 1, until: 5 });
  await page.until("!!document.querySelector('[data-narration-stop-panel]')");
  const at = ui.menus.length;
  await page.evaluate("document.querySelector('[data-narration-stop-panel]').click()");
  await arrived(() => ui.menus.slice(at).includes("stopNarration"));
  ui.send("narrating", null);
  await page.until("!!document.querySelector('[data-narration-start]')");
  await run("panel.show", { tool: null });
}, 30000);

test.skipIf(skip)("The microphone alone is voice narration: it plays the timeline from the playhead or through the range, its sound off by default; Stop and Discard end it", async () => {
  const devices = {
    permissions: { screen: "granted", camera: "granted", microphone: "granted" },
    displays: [{ id: 1, width: 1800, height: 1169 }],
    cameras: [{ id: "cam-1", name: "Elgato 4K X" }],
    microphones: [{ id: "mic-1", name: "Blue Yeti" }, { id: "mic-2", name: "MacBook Pro Microphone" }],
    outputs: [],
  };
  await run("range.clear");
  await run("playhead.set", { time: 2 });
  const before = ui.menus.length;
  // Tools › Voice Narration… opens the dialog on its Narration choice.
  ui.send("recordSheet", { ...devices, mode: "narration", sources: { screen: { fps: 60 }, microphone: { id: "mic-2" }, systemAudio: true } });
  await page.until("!!document.querySelector('[data-narration]')");
  expect(await has("[data-record-monitors]")).toBe(false);
  const on = (label: string) => page.evaluate<boolean>(`document.querySelector('[data-source="${label}"]').getAttribute('aria-checked') === 'true'`);
  expect([await on("Screen"), await on("Camera"), await on("Microphone"), await on("System audio")]).toEqual([false, false, true, false]);
  expect(await page.evaluate<string>("document.querySelector('[data-source=Microphone]').closest('[data-narration] > *').querySelector('select').value")).toBe("mic-2");
  expect(await page.evaluate<boolean>("document.querySelector('[data-hear]').getAttribute('aria-checked') === 'true'")).toBe(false);
  await page.until("/Plays from 0:02 /.test(document.querySelector('[data-narration-span]').textContent)");
  // Only the microphone is previewed, for its level.
  const previews = () => ui.menus.slice(before).filter((m) => m.startsWith("recordPreview:")).map((m) => JSON.parse(m.slice("recordPreview:".length)));
  await arrived(() => previews().at(-1)?.microphone?.id === "mic-2");
  expect(previews().at(-1)).toEqual({ microphone: { id: "mic-2" } });
  await run("range.set", { in: 1, out: 3 });
  await page.until("document.querySelector('[data-narration-span]').textContent.includes('Plays 0:01–0:03')");
  // Return on a focused checkbox starts, as the dialog's default (hear stays off).
  await page.evaluate("document.querySelector('[data-hear]').focus()");
  await page.key("Enter", "Enter");
  await page.until("/Plays from 0:01/.test(document.querySelector('[data-countdown]')?.textContent ?? '')");
  await page.until("!document.querySelector('[data-countdown]') && !document.querySelector('[data-record]')", 6000);
  const asked = ui.menus.slice(before).find((m) => m.startsWith("startNarration:"))!;
  expect(JSON.parse(asked.slice("startNarration:".length))).toEqual({ microphone: { id: "mic-2" }, hear: false });
  expect(ui.menus.slice(before).some((m) => m.startsWith("startRecording:"))).toBe(false);

  // From File › Record…, unticking all but the microphone makes it a narration; hearing the timeline warns about speakers.
  ui.send("recordSheet", { ...devices, sources: { screen: { fps: 60 }, microphone: { id: "mic-1" } } });
  await page.until("!!document.querySelector('[data-record-monitors]') && !document.querySelector('[data-narration]')");
  await page.evaluate(`document.querySelector('[data-source="Screen"]').click()`);
  await page.until("!!document.querySelector('[data-narration]') && !document.querySelector('[data-record-monitors]')");
  await page.evaluate("document.querySelector('[data-hear]').click()");
  await page.until("document.querySelector('[data-narration]').textContent.includes('Use headphones')");
  await page.evaluate(`document.querySelector('[data-source="Screen"]').click()`);
  await page.until("!!document.querySelector('[data-record-monitors]') && !document.querySelector('[data-hear]')");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-record]')");

  // With nothing after the playhead, it records there and nothing plays.
  await run("range.clear");
  await run("playhead.jump", { to: "end" });
  const end = ui.menus.length;
  ui.send("recordSheet", { ...devices, mode: "narration", hear: true, sources: { microphone: { id: "mic-1" } } });
  await page.until("document.querySelector('[data-narration-span]')?.textContent.includes('Records at ') ?? false");
  expect(await has("[data-hear]")).toBe(false);
  await page.evaluate("document.querySelector('[data-record-start]').click()");
  await page.until("/Records at /.test(document.querySelector('[data-countdown]')?.textContent ?? '')");
  await page.until("!document.querySelector('[data-countdown]') && !document.querySelector('[data-record]')", 6000);
  const still = ui.menus.slice(end).find((m) => m.startsWith("startNarration:"))!;
  expect(JSON.parse(still.slice("startNarration:".length))).toEqual({ microphone: { id: "mic-1" }, hear: false });

  // While it records, the title bar shows it with Stop and Discard.
  ui.send("narrating", { started: Date.now() - 7000, from: 1, until: 3 });
  await page.until("/Narrating 0:0[78]/.test(document.querySelector('[data-narrating]')?.textContent ?? '')");
  const at = ui.menus.length;
  await page.evaluate("document.querySelector('[data-narration-stop]').click()");
  await page.evaluate("document.querySelector('[data-narration-discard]').click()");
  await arrived(() => ui.menus.slice(at).length >= 2);
  expect(ui.menus.slice(at)).toEqual(["stopNarration", "stopNarration:discard"]);
  ui.send("narrating", null);
  await page.until("!document.querySelector('[data-narrating]')");
  await run("range.clear");
}, 30000);

test.skipIf(skip)("The title bar drags the window, and its name, buttons and menus still click", async () => {
  // Electrobun moves the window on a mousedown in an element with its drag class, unless a no-drag region is nearer.
  const regions = await page.evaluate<{ bar: boolean; plain: string; controls: string[] }>(`(() => {
    const bar = document.querySelector('[data-titlebar]');
    const region = (el) => getComputedStyle(el).getPropertyValue('--electrobun-app-region').trim();
    return { bar: bar.classList.contains('electrobun-webkit-app-region-drag'), plain: region(bar.querySelector('span') ?? bar), controls: [...bar.querySelectorAll('button, select, input')].map(region) };
  })()`);
  expect(regions.bar).toBe(true);
  expect(regions.plain).toBe("");
  expect(regions.controls.length).toBeGreaterThan(1);
  expect(new Set(regions.controls)).toEqual(new Set(["no-drag"]));
});

test.skipIf(skip)("Check Sync: says what to do, shows the camera, beeps through speakers (not headphones), tests the beep, flashes the chosen screen, and saves the delay; the Record dialog shows and checks it", async () => {
  const displays = [{ id: 5, width: 3360, height: 1890 }, { id: 1, width: 1800, height: 1169 }];
  const outputs = [
    { id: "bt", name: "WH-XB900N", kind: "bluetooth", speakers: false, default: true },
    { id: "yeti-out", name: "Yeti Stereo Microphone", kind: "usb", speakers: false, default: false },
    { id: "BuiltInSpeakerDevice", name: "MacBook Pro Speakers", kind: "built-in", speakers: true, default: false },
  ];
  const devices = { displays, display: 5, outputs, cameras: [{ id: "elgato", name: "Elgato Cam Link 4K" }], microphones: [{ id: "yeti", name: "Yeti Stereo Microphone" }], camera: "elgato", microphone: "yeti" };
  const app = { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet" };
  const before = ui.menus.length;
  ui.send("settingsSheet", { ...app, tab: "recording", devices });
  await page.until("!!document.querySelector('[data-recording-settings] [data-camera-sync]')");
  expect(await page.evaluate<string>("document.querySelector('[data-sync-status]').textContent")).toContain("Not checked");
  await page.evaluate("document.querySelector('[data-check-sync]').click()");
  // Setup: what to do, the camera, a test beep the microphone hears, the screen to flash.
  await page.until("!!document.querySelector('[data-sync-setup] [data-preview=Camera]') && document.querySelector('[data-sync-setup]').textContent.includes('volume')");
  // The Mac's sound goes to Bluetooth headphones: the beeps play through its speakers instead, and say so.
  expect(await page.evaluate<string>("document.querySelector('[data-sync-output]').value")).toBe("BuiltInSpeakerDevice");
  expect(await page.evaluate<string>("document.querySelector('[data-sync-setup]').textContent")).toContain("WH-XB900N (Bluetooth headphones). The check beeps through MacBook Pro Speakers");
  await page.evaluate("document.querySelector('[data-test-beep]').click()");
  await page.until("document.querySelector('[data-sync-setup]').closest('[tabindex]').textContent.includes('Heard the beep')");
  await page.evaluate("(() => { const s = document.querySelector('[data-sync-display]'); s.value = '1'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
  await page.evaluate("document.querySelector('[data-start-sync]').click()");
  await page.until("document.querySelector('[data-sync-result]')?.textContent.includes('112 ms behind')");
  expect(ui.menus.slice(before)).toEqual(expect.arrayContaining(["testBeep>BuiltInSpeakerDevice", "checkSync:elgato|yeti@1>BuiltInSpeakerDevice"]));
  const saved = () => ui.menus.slice(before).filter((m) => m.startsWith("setAppSettings:")).map((m) => JSON.parse(m.slice("setAppSettings:".length)));
  await arrived(() => saved().at(-1)?.cameraSync?.["elgato|yeti"]?.cameraLateMs === 112);
  expect(saved().at(-1).cameraSync["elgato|yeti"]).toMatchObject({ cameraLateMs: 112, checked: { flashes: 6, spreadMs: 4 } });
  await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done' && b.closest('[tabindex]')?.querySelector('[data-sync-result]')).click()");
  await page.until("!document.querySelector('[data-sync-result]') && document.querySelector('[data-sync-status]').textContent.includes('6 flashes')");
  // Typed: it is saved without a measurement.
  await page.evaluate("[...document.querySelectorAll('[data-camera-sync] span')].find((s) => s.textContent === '112 ms').click()");
  await page.until("document.activeElement?.tagName === 'INPUT'");
  await type("90");
  await page.key("Enter", "Enter");
  await arrived(() => saved().at(-1)?.cameraSync?.["elgato|yeti"]?.cameraLateMs === 90);
  expect(saved().at(-1).cameraSync["elgato|yeti"]).toEqual({ cameraLateMs: 90 });
  await page.evaluate("document.querySelector('[aria-label=Close]').click()");
  await page.until("!document.querySelector('[data-recording-settings]')");
  // The Record dialog shows the pair's delay (not typed there) and opens the same check.
  ui.send("recordSheet", {
    permissions: { screen: "granted", camera: "granted", microphone: "granted" },
    displays,
    cameras: devices.cameras,
    microphones: devices.microphones,
    outputs,
    sources: { camera: { id: "elgato" }, microphone: { id: "yeti" } },
    cameraSync: { "elgato|yeti": { cameraLateMs: 90 } },
  });
  await page.until("!!document.querySelector('[data-record] [data-camera-sync]')");
  expect(await page.evaluate<boolean>("[...document.querySelectorAll('[data-record] [data-camera-sync] span')].some((s) => s.textContent === '90 ms')")).toBe(true);
  await page.evaluate("document.querySelector('[data-record] [data-check-sync]').click()");
  await page.until("!!document.querySelector('[data-sync-setup]')");
  await page.evaluate("document.querySelector('[data-start-sync]').click()");
  await page.until("!!document.querySelector('[data-sync-result]')");
  await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done' && b.closest('[tabindex]')?.querySelector('[data-sync-result]')).click()");
  await page.until("!document.querySelector('[data-sync-result]') && document.querySelector('[data-record] [data-sync-status]').textContent.includes('6 flashes')");
  await page.evaluate("document.querySelector('[data-record]').closest('[tabindex]').querySelector('[aria-label=Close]').click()");
  await page.until("!document.querySelector('[data-record]')");
}, 20000);

test.skipIf(skip)("after a take, its name is offered to type over; Enter renames its media", async () => {
  const take = Object.values(ui.core.doc(ui.handle).assets).find((a) => a.kind === "recording")!;
  ui.send("recordedSheet", { asset: take.id, name: "2026-10-14 09.53.12", duration: 75 });
  await page.until("document.activeElement?.matches('[data-recorded-name]') && document.activeElement.selectionEnd > 0");
  // macOS would otherwise capitalise a name's first letter.
  expect(await page.evaluate<string[]>("['autocapitalize', 'autocorrect'].map((a) => document.activeElement.getAttribute(a))")).toEqual(["off", "off"]);
  await type("Intro take");
  await page.key("Enter", "Enter");
  await page.until("!document.querySelector('[data-recorded]')");
  await arrived(() => ui.core.doc(ui.handle).assets[take.id]!.name === "Intro take");
  expect(ui.core.doc(ui.handle).assets[take.id]!.name).toBe("Intro take");
  await ui.core.undo(ui.handle);

  // A source the recorder couldn't save is said, not only logged.
  ui.send("recordedSheet", { asset: take.id, name: "2026-10-20 12.37.32", duration: 748, problems: ["microphone: The operation could not be completed"] });
  await page.until("!!document.querySelector('[data-recorded-problem]')");
  expect(await page.evaluate<string>("document.querySelector('[data-recorded-problem]').textContent")).toBe("The microphone stopped saving (The operation could not be completed).");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-recorded]')");

  // A false start is deleted from the dialog: its media and clips in one step, back with one undo.
  const before = structuredClone(ui.core.doc(ui.handle));
  ui.send("recordedSheet", { asset: take.id, name: "2026-10-21 05.58.12", duration: 34 });
  await page.until("!!document.querySelector('[data-recorded-delete]')");
  await page.evaluate("document.querySelector('[data-recorded-delete]').click()");
  await page.until("!document.querySelector('[data-recorded]')");
  await arrived(() => !ui.core.doc(ui.handle).assets[take.id]);
  expect(ui.core.doc(ui.handle).assets[take.id]).toBeUndefined();
  expect(clips().some((c) => c.assetId === take.id)).toBe(false);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Delete Recording");
  await ui.core.undo(ui.handle);
  expect(ui.core.doc(ui.handle)).toEqual(before);
});

test.skipIf(skip)("the recording panel shows a grip, the time, a chip per source (red once it stops, the camera amber while black or frozen), and rolling waveforms of both levels (Not saving for a stopped one); – hides it, Stop stops", async () => {
  const panel = await openPage(`${ui.url}?panel=screen,camera,microphone,systemAudio`);
  try {
    await panel.until("!!document.querySelector('[data-record-panel]')");
    const before = ui.menus.length;
    for (let i = 0; i < 5; i++) {
      ui.send("recordPreview", { microphone: { db: -18 - i, peak: -6 }, systemAudio: { db: -40, peak: -20 } });
      await Bun.sleep(30);
    }
    await panel.until("[...document.querySelectorAll('canvas[data-history]')].length === 2 && [...document.querySelectorAll('canvas[data-history]')].every((c) => Number(c.dataset.history) >= 4)");
    expect(await panel.evaluate<boolean>("!!document.querySelector('[data-record-panel] img')")).toBe(false);
    const chips = () => panel.evaluate<string>("[...document.querySelectorAll('[data-source-live]')].map((c) => c.textContent + ':' + c.dataset.sourceLive).join(' ')");
    expect(await chips()).toBe("Screen:live Camera:live Mic:live System:live");
    ui.send("recordPreview", { microphone: { db: -20, peak: -6 }, live: { screen: true, camera: false, microphone: true, systemAudio: true } });
    await panel.until("document.querySelector('[data-source=camera]')?.dataset.sourceLive === 'stopped'");
    expect(await chips()).toBe("Screen:live Camera:stopped Mic:live System:live");
    // A microphone whose file stopped being written still has a level: its waveform gives way to "Not saving".
    ui.send("recordPreview", { microphone: { db: -20, peak: -6 }, live: { screen: true, camera: true, microphone: false, systemAudio: true } });
    await panel.until("document.querySelector('[data-source=microphone]')?.dataset.sourceLive === 'stopped'");
    expect(await chips()).toBe("Screen:live Camera:live Mic:stopped System:live");
    expect(await panel.evaluate<string>("document.querySelector('[data-not-saving]')?.dataset.notSaving")).toBe("microphone");
    expect(await panel.evaluate<string[]>("[...document.querySelectorAll('canvas[data-history]')].map((c) => c.getAttribute('aria-label'))")).toEqual(["System level"]);
    // The menu-bar item says it too, for when the panel is hidden.
    expect(recordingTitle(83, { screen: true, camera: true, microphone: false, systemAudio: true })).toBe("● 1:23 · Mic not saving");
    expect(recordingTitle(83, { screen: true })).toBe("● 1:23");
    // Frames coming, but black: amber, and back to green when the picture returns.
    ui.send("recordPreview", { live: { screen: true, camera: true, microphone: true, systemAudio: true }, picture: { camera: "black" } });
    await panel.until("document.querySelector('[data-source=camera]')?.dataset.sourceLive === 'black'");
    expect(await panel.evaluate<string>("document.querySelector('[data-source=camera] span').className")).toContain("bg-warning");
    ui.send("recordPreview", { live: { screen: true, camera: true, microphone: true, systemAudio: true }, picture: { camera: null } });
    await panel.until("document.querySelector('[data-source=camera]')?.dataset.sourceLive === 'live'");
    expect(await panel.evaluate<string>("document.querySelector('[data-record-time]').textContent")).toMatch(/^0:0\d$/);
    expect(await panel.evaluate<boolean>("!!document.querySelector('[data-record-grip]')")).toBe(true);
    await panel.evaluate("document.querySelector('[data-record-hide]').click()");
    await arrived(() => ui.menus.slice(before).includes("hidePanel"));
    await panel.evaluate("document.querySelector('[data-record-stop]').click()");
    await arrived(() => ui.menus.slice(before).includes("stopRecording"));
    expect(ui.menus.slice(before)).toEqual(expect.arrayContaining(["hidePanel", "stopRecording"]));
  } finally {
    panel.close();
  }
});

test.skipIf(skip)("hovering a video in the Media Bin scrubs it: the frame and time under the pointer, back to its thumbnail on leaving", async () => {
  await run("panel.show", { tool: "media" });
  const take = Object.values(ui.core.doc(ui.handle).assets).find((a) => a.kind === "recording")!;
  const tile = `[data-asset="${take.id}"] [data-scrub], [data-asset="${take.id}"] > div:first-child`;
  await page.until(`!!document.querySelector('${tile}')`);
  const box = await page.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('${tile}').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const time = () => page.evaluate<string>(`document.querySelector('[data-asset="${take.id}"] [data-scrub-time]').textContent`);
  const whole = await time();
  await page.hover(box.x + box.w * 0.75, box.y + box.h / 2);
  await page.until(`!!document.querySelector('[data-asset="${take.id}"] [data-scrub-frame]')`, 15000);
  const late = await time();
  await page.hover(box.x + box.w * 0.1, box.y + box.h / 2);
  await page.until(`document.querySelector('[data-asset="${take.id}"] [data-scrub-time]').textContent !== ${JSON.stringify(late)}`);
  expect(late).not.toBe(whole);
  await page.hover(box.x + box.w / 2, box.y - 40);
  await page.until(`!document.querySelector('[data-asset="${take.id}"] [data-scrub-frame]')`);
  expect(await time()).toBe(whole);
}, 30000);

test.skipIf(skip)("every tile in the effect and annotation panels shows its picture", async () => {
  for (const tool of ["visualEffects", "annotations", "audioEffects"]) {
    await run("panel.show", { tool });
    await page.until("document.querySelectorAll('[data-art]').length > 0");
    const missing = await page.evaluate<string[]>(
      "[...document.querySelectorAll('.panel-card .grid > button')].filter((b) => { const a = b.querySelector('[data-art]'); return !a || getComputedStyle(a).backgroundImage === 'none'; }).map((b) => b.textContent)",
    );
    expect({ tool, missing }).toEqual({ tool, missing: [] });
  }
});

test.skipIf(skip)("a track and a medium are renamed in place: Return keeps the name, Escape drops it", async () => {
  const doc = () => ui.core.doc(ui.handle);
  const track = doc().tracks.at(-1)!;
  const field = "document.activeElement?.tagName === 'INPUT'";
  ui.send("rename", { track: track.id });
  await page.until(field);
  await type("Narration Take");
  await page.key("Enter", "Enter");
  await arrived(() => doc().tracks.at(-1)!.name === "Narration Take");
  ui.send("rename", { track: track.id });
  await page.until(field);
  await type("Not This");
  await page.key("Escape", "Escape");
  await page.until(`!(${field})`);
  expect(doc().tracks.at(-1)!.name).toBe("Narration Take");
  await ui.core.undo(ui.handle);

  const asset = Object.keys(doc().assets)[0]!;
  await run("panel.show", { tool: "media" });
  ui.send("renameMedia", { asset });
  await page.until(field);
  await type("Intro Take");
  await page.key("Enter", "Enter");
  await arrived(() => doc().assets[asset]!.name === "Intro Take");
  await ui.core.undo(ui.handle);
});

test.skipIf(skip)("Reveal in Timeline selects a medium's clips and scrolls to the nearest when none is in sight, its row too, the zoom kept", async () => {
  const c = clips().find((x) => x.assetId && ticksToSeconds(x.start) < 5)!;
  const was = (await session()).timeline;
  await run("timeline.view", { start: ticksToSeconds(c.start + c.duration) + 1, end: ticksToSeconds(c.start + c.duration) + 2 });
  const { start, end } = (await session()).timeline;
  // Every clip of that medium but this one is out of the way only if it isn't in sight: ask of what is selected.
  await run("edit.selectMedia", { asset: c.assetId });
  const picked = clips().filter((x) => x.assetId === c.assetId);
  expect([...(await session()).selection].sort()).toEqual(picked.map((x) => x.id).sort());
  ui.send("revealSelection", {});
  const seen = (v: { start: number; end: number }) => picked.some((x) => ticksToSeconds(x.start) < v.end && ticksToSeconds(x.start + x.duration) > v.start);
  for (let i = 0; i < 100 && !seen((await session()).timeline); i++) await Bun.sleep(20);
  const now = (await session()).timeline;
  expect(seen(now)).toBe(true);
  expect(now.end - now.start).toBeCloseTo(end - start, 3);
  await run("timeline.view", { start: was.start, end: was.end });
  await select([]);
});

test.skipIf(skip)("a clip is renamed in place on the timeline: its name shows there, its media keeps its own, and an empty name gives it its usual one back", async () => {
  const c = clips().find((x) => x.assetId)!;
  const media = ui.core.doc(ui.handle).assets[c.assetId!]!.name;
  const field = "!!document.querySelector('[data-rename-clip]') && document.activeElement?.tagName === 'INPUT'";
  const named = () => (clip(c.id).props.name as { text?: string } | undefined)?.text ?? "";
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const rename = async (text: string, key: "Enter" | "Escape") => {
    ui.send("renameClip", { clip: c.id });
    await page.until(field);
    if (text) await type(text);
    else await page.evaluate("document.activeElement.value = ''");
    await page.key(key, key);
    await page.until("!document.querySelector('[data-rename-clip]')");
  };
  await rename("Opening line", "Enter");
  await arrived(() => named() === "Opening line");
  expect(ui.core.doc(ui.handle).assets[c.assetId!]!.name).toBe(media);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Rename Clip");
  await page.screenshot(join(dir, "clip-renamed.png"));
  await rename("Not this", "Escape");
  expect(named()).toBe("Opening line");
  await rename("", "Enter");
  await arrived(() => named() === "");
  while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
});

test.skipIf(skip)("a click selects a panel's tile; a double-click applies it to the selection and counts a use (⌘K's order); there is no Favorites panel or star (Favorites went: ⌘K lists what is used)", async () => {
  const tile = (item: string) => `[data-item="${item}"]`;
  const outlined = (item: string) => page.evaluate<boolean>(`document.querySelector('${tile(item)}').className.includes('ring-tile-selected')`);
  expect(await page.evaluate<boolean>("!!document.querySelector('[aria-label=\"Favorites\"]')")).toBe(false);
  await run("panel.show", { tool: "visualEffects" });
  await page.until(`!!document.querySelector('${tile("effect:round-corners")}')`);
  expect(await page.evaluate<string>(`document.querySelector('${tile("effect:round-corners")}').innerText`)).toContain("Corner Rounding");
  await run("panel.show", { tool: "audioEffects" });
  await page.until(`!!document.querySelector('${tile("audio:fade-out")}')`);
  await run("panel.show", { tool: "annotations" });
  await page.until(`!!document.querySelector('${tile("annotation:blur")}')`);
  expect(await page.evaluate<string[]>(`[...document.querySelectorAll('[data-item]')].map((e) => e.dataset.item)`)).toEqual(["annotation:text", "annotation:rectangle", "annotation:spotlight", "annotation:blur", "annotation:highlight"]);
  expect(await page.evaluate<string>("document.body.innerText")).toContain("Drag onto a clip, or double-click");
  // A click selects it, adding nothing; no star.
  const before = clips().length;
  await page.click(...(await centre(tile("annotation:blur"))));
  await page.until(`document.querySelector('${tile("annotation:blur")}').className.includes('ring-tile-selected')`);
  expect(await outlined("annotation:blur")).toBe(true);
  expect(await page.evaluate<number>("document.querySelectorAll('[data-star]').length")).toBe(0);
  expect(clips().length).toBe(before);

  // A double-click applies it to the selected clip, one undo step, and counts a use: first in ⌘K's order.
  await select([screen.id]);
  await run("panel.show", { tool: "visualEffects" });
  await page.until(`!!document.querySelector('${tile("effect:drop-shadow")}')`);
  await page.dblclick(...(await centre(tile("effect:drop-shadow"))));
  await arrived(() => clip(screen.id).effects.some((e) => e.type === "drop-shadow"));
  expect(clip(screen.id).effects.filter((e) => e.type === "drop-shadow").length).toBe(1);
  for (let i = 0; i < 50 && !(await ui.core.recentItems()).includes("effect:drop-shadow"); i++) await Bun.sleep(20);
  expect(await ui.core.recentItems()).toContain("effect:drop-shadow");
  await ui.core.undo(ui.handle);
  expect(clip(screen.id).effects.some((e) => e.type === "drop-shadow")).toBe(false);
  await select([]);
});

test.skipIf(skip)("the leader key moves through the properties tabs: : ] next, : [ back, round the ends; Show Effects (no key: the palette finds effects) the fx tab, else Visual Effects", async () => {
  const leader = async (key: string, code: string) => {
    await page.key(":", "Semicolon", ["shift"]);
    await page.until("!!document.querySelector('[data-leader]')");
    await page.key(key, code);
    await page.until("!document.querySelector('[data-leader]')");
    await Bun.sleep(150);
  };
  const camera = clips().find((c) => c.type === "video" && c.assetId === screen.assetId)!;
  await select([camera.id]);
  await run("inspector.tab", { tab: "transform" });
  await run("panel.show", { tool: "media" });
  await page.key(":", "Semicolon", ["shift"]);
  await page.until("!!document.querySelector('[data-leader]')");
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-leader-next=\"E\"]')")).toBe(false);
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-leader]')");
  await run("inspector.effects");
  expect((await session()).panels.tool).toBe("visualEffects");
  await run("effect.add", { clip: camera.id, type: "drop-shadow" });
  await run("inspector.effects");
  expect((await session()).inspector).toBe("effects");
  // Its section in the properties (the Visual Effects panel names it too).
  await page.until("!!document.querySelector('.panel-card [data-effect]')");
  // Effects is the last tab: ] goes round to the first, [ back to Effects.
  // Each step puts the caret in the tab's first input; : from a value box starts the next step, typing nothing.
  const typingIn = "document.activeElement?.closest('.panel-card') && document.activeElement.matches('input, select, textarea, [data-input]')";
  await leader("]", "BracketRight");
  expect((await session()).inspector).toBe("transform");
  await page.until(`!!(${typingIn})`);
  await leader("[", "BracketLeft");
  expect((await session()).inspector).toBe("effects");
  await page.until(`!!(${typingIn}) && !!document.activeElement.closest('[data-effect]')`);
  await leader("[", "BracketLeft");
  expect((await session()).inspector).not.toBe("effects");
  expect(await page.evaluate<boolean>("[...document.querySelectorAll('.panel-card input')].some((i) => i.value.includes(':'))")).toBe(false);
  await page.evaluate("document.activeElement?.blur()");
  await ui.core.undo(ui.handle);
  await run("inspector.tab", { tab: "transform" });
}, 30_000);

test.skipIf(skip)("the leader key: : shows the keys that can follow; : c r labels the selection red; : a deletes a recording's audio; : p opens the command palette; Esc, a click or a wrong key drops it; Settings › Shortcuts records : then a key", async () => {
  const semi = () => page.key(":", "Semicolon", ["shift"]);
  const audio = clips().find((c) => c.type === "audio" && c.linkId)!;
  await select([audio.id, ...clips().filter((c) => c.linkId === audio.linkId && c.id !== audio.id).map((c) => c.id)]);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await semi();
  await page.until("!!document.querySelector('[data-leader]')");
  const shown = await page.evaluate<string[]>("[...document.querySelectorAll('[data-leader-next]')].map((e) => e.textContent)");
  expect(shown).toContain("ADelete Audio");
  expect(shown).toContain("CColor Label›");
  // At most 12 rows: the rest, used least lately, still work and are counted under them.
  const firsts = new Set((await ui.core.shortcuts()).flatMap((x) => x.keys).filter((k) => k.key === ":" && k.then?.length).map((k) => k.then![0]!.key.toLowerCase()));
  expect(shown.length).toBe(Math.min(12, firsts.size));
  if (firsts.size > 12) expect(await page.evaluate<string>("document.querySelector('[data-leader-more]')?.textContent ?? ''")).toStartWith(`${firsts.size - 12} more`);
  // Cut out of the native canvas, which draws over the page: over the whole popup, else the canvas hides its top.
  const covered = await page.evaluate<boolean>(`(() => {
    const box = document.querySelector('[data-leader]').getBoundingClientRect();
    const masks = [...document.querySelectorAll('[data-leader] .ot-mask')].map((m) => m.getBoundingClientRect());
    return masks.some((m) => m.top <= box.top + 14 && m.bottom >= box.bottom - 14 && m.left <= box.left + 1 && m.right >= box.right - 1);
  })()`);
  expect(covered).toBe(true);
  // A group reads as one: the accent tone and a chevron, the single keys in the text colour.
  const tones = await page.evaluate<[string, string]>(
    "[document.querySelector('[data-leader-group]'), document.querySelector('[data-leader-next] span:not([data-leader-group])')].map((e) => getComputedStyle(e).color)",
  );
  expect(tones[0]).not.toBe(tones[1]);
  await page.screenshot(join(dir, "leader.png"));
  // A group opens on its key: the colours.
  await page.key("c", "KeyC");
  await page.until("[...document.querySelectorAll('[data-leader-next]')].some((e) => e.textContent === 'RRed')");
  await page.key("r", "KeyR");
  await page.until("!document.querySelector('[data-leader]')");
  await arrived(() => (clip(audio.id).props.label as { color?: string } | undefined)?.color === "red");
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Add Color Label");
  // : t, the Toggle group: c hides the camera, p the cursor (every one, with none selected).
  const selected = [...(await session()).selection];
  await select([]);
  const camera = () => clips().find((c) => c.type === "video" && ui.core.doc(ui.handle).assets[c.assetId ?? ""]?.kind === "recording")!;
  const shown2 = (c: { props: Record<string, unknown> }, group: string) => (c.props[group] as { opacity?: number } | undefined)?.opacity ?? 1;
  await semi();
  await page.until("!!document.querySelector('[data-leader]')");
  await page.key("t", "KeyT");
  await page.until("[...document.querySelectorAll('[data-leader-next]')].some((e) => e.textContent === 'CCamera')");
  expect(await page.evaluate<string[]>("[...document.querySelectorAll('[data-leader-next]')].map((e) => e.textContent)")).toContain("PCursor");
  await page.key("c", "KeyC");
  await arrived(() => shown2(camera(), "transform") === 0);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Hide Camera");
  await semi();
  await page.until("!!document.querySelector('[data-leader]')");
  await page.key("t", "KeyT");
  await page.key("p", "KeyP");
  await arrived(() => shown2(clips().find((c) => c.type === "screen")!, "cursor") === 0);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Hide Cursor");
  await ui.core.undo(ui.handle);
  await ui.core.undo(ui.handle);
  await select(selected);
  // Esc, a click elsewhere and a key that follows nothing each drop it, doing nothing.
  const playhead = (await session()).playhead;
  await semi();
  await page.until("!!document.querySelector('[data-leader]')");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-leader]')");
  expect((await session()).selection.length).toBeGreaterThan(0);
  await semi();
  await page.until("!!document.querySelector('[data-leader]')");
  await page.key("ArrowRight", "ArrowRight");
  await page.until("!document.querySelector('[data-leader]')");
  expect((await session()).playhead).toBe(playhead);
  await semi();
  await page.until("!!document.querySelector('[data-leader]')");
  await page.click(...(await centre("canvas[data-timeline]")));
  await page.until("!document.querySelector('[data-leader]')");
  // ; a: the recording's audio, without unlinking.
  await select([audio.id, ...clips().filter((c) => c.linkId === audio.linkId && c.id !== audio.id).map((c) => c.id)]);
  await semi();
  await page.key("a", "KeyA");
  await arrived(() => !clips().some((c) => c.id === audio.id));
  expect(clips().some((c) => c.id === audio.id)).toBe(false);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Delete Audio");
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  expect(clips().some((c) => c.id === audio.id)).toBe(true);
  // : u unlinks the recording.
  await select([audio.id, ...clips().filter((c) => c.linkId === audio.linkId && c.id !== audio.id).map((c) => c.id)]);
  await semi();
  await page.until("!!document.querySelector('[data-leader]')");
  await page.key("u", "KeyU");
  await arrived(() => !clip(audio.id).linkId);
  expect(clip(audio.id).linkId).toBeFalsy();
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Unlink Recording");
  await ui.core.undo(ui.handle);
  // : p opens the command palette.
  await semi();
  await page.key("p", "KeyP");
  await page.until("!!document.querySelector('[data-palette]')");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-palette]')");

  // Settings › Shortcuts: : waits for the next key, and the two are the shortcut.
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", tab: "shortcuts" });
  await page.until("!!document.querySelector('[data-shortcuts]')");
  const row = '[data-shortcut="edit.split"]';
  await page.evaluate(`document.querySelector('${row}').scrollIntoView({ block: "center" })`);
  await page.click(...(await centre(`${row} [data-shortcut-keys]`)));
  await page.until("document.activeElement?.hasAttribute('data-recording')");
  await semi();
  await page.until("(document.querySelector('[data-recording-steps]')?.textContent ?? '') === ': …'");
  await page.key("x", "KeyX");
  await page.until(`document.querySelector('${row} [data-shortcut-keys]').textContent === ": X"`);
  expect((await ui.core.shortcuts()).find((x) => x.id === "edit.split")!.keys.map(keysLabel)).toEqual([": X"]);
  await ui.core.shortcutReset("edit.split");
  await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()");
  await page.until("!document.querySelector('[data-shortcuts]')");
  await select([]);
}, 30_000);

test.skipIf(skip)(": u unlinks the selected recording (the user found it doing nothing), as ⌘L does; undone it is linked again", async () => {
  const audio = clips().find((c) => c.type === "audio" && c.linkId)!;
  await select([audio.id]);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await page.key(":", "Semicolon", ["shift"]);
  await page.until("!!document.querySelector('[data-leader]')");
  expect(await page.evaluate<string[]>("[...document.querySelectorAll('[data-leader-next]')].map((e) => e.textContent)")).toContain("UUnlink Recording");
  await page.key("u", "KeyU");
  await page.until("!document.querySelector('[data-leader]')");
  await arrived(() => !clip(audio.id).linkId);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Unlink Recording");
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  expect(clip(audio.id).linkId).toBe(audio.linkId);
  // On the screen, never linked, it says why rather than doing nothing (the user tried it there).
  const screenClip = clips().find((c) => c.type === "screen")!;
  await select([screenClip.id]);
  await page.key(":", "Semicolon", ["shift"]);
  await page.until("!!document.querySelector('[data-leader]')");
  await page.key("u", "KeyU");
  await page.until("document.body.innerText.includes('its screen never is')");
  expect((await ui.core.history(ui.handle)).undo.length).toBe(steps);
  await select([]);
});

test.skipIf(skip)("error and usage reports: one first-run notice (release builds) until it is answered, Turn Off turning both off and OK keeping them; Settings › General's switches; an error nothing in the window caught, and a rejection, go to the main process", async () => {
  const on = async () => (await ui.core.settings()).errorReports;
  ui.reports.notice = true;
  const p = await openPage(ui.url);
  try {
    await p.until("!!document.querySelector('[data-error-reports-notice]')", 10_000);
    expect(await p.evaluate<string>("document.querySelector('[data-error-reports-notice]').textContent")).toContain("Never your files, their names, folders or keys");
    expect(await p.evaluate<string>("document.querySelector('[data-usage-reports-notice]').textContent")).toContain("Never your work or what you type");
    await p.evaluate("document.querySelector('[data-error-reports-off]').click()");
    for (let i = 0; i < 50 && (await on()) !== false; i++) await Bun.sleep(20);
    expect(await ui.core.settings()).toMatchObject({ errorReports: false, errorReportsNoticed: true, usageReports: false, usageReportsNoticed: true });
    await p.until("!document.querySelector('[data-error-reports-notice]')");
    // Answered: a window opened afterwards doesn't ask again.
    const again = await openPage(ui.url);
    await again.until("!!document.querySelector('[data-timeline-card]')", 10_000);
    await Bun.sleep(300);
    expect(await again.evaluate<boolean>("!!document.querySelector('[data-error-reports-notice]')")).toBe(false);
    again.close();
    // Settings › General turns them back on.
    await ui.core.uiOpen(ui.handle, "settings", "general");
    await page.until("document.querySelector('[data-error-reports]')?.getAttribute('aria-checked') === 'false'");
    await page.evaluate("document.querySelector('[data-error-reports]').click()");
    for (let i = 0; i < 50 && (await on()) !== true; i++) await Bun.sleep(20);
    expect(await on()).toBe(true);
    await page.until("document.querySelector('[data-error-reports]').getAttribute('aria-checked') === 'true'");
    // And usage reports, its own switch beside it.
    expect(await page.evaluate<string | null>("document.querySelector('[data-usage-reports]').getAttribute('aria-checked')")).toBe("false");
    await page.evaluate("document.querySelector('[data-usage-reports]').click()");
    for (let i = 0; i < 50 && (await ui.core.settings()).usageReports !== true; i++) await Bun.sleep(20);
    expect((await ui.core.settings()).usageReports).toBe(true);
    await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()");
    // What the window couldn't catch reaches the main process, with its stack.
    ui.windowErrors.length = 0;
    await p.evaluate("setTimeout(() => { throw new TypeError('flow boom'); }); Promise.reject(new RangeError('flow rejected')); 0");
    for (let i = 0; i < 100 && ui.windowErrors.length < 2; i++) await Bun.sleep(20);
    const got = ui.windowErrors as { mechanism: string; type: string; message: string; stack?: string }[];
    expect(got.map((e) => [e.mechanism, e.type, e.message]).sort()).toEqual([
      ["onerror", "TypeError", "flow boom"],
      ["onunhandledrejection", "RangeError", "flow rejected"],
    ]);
    expect(got.every((e) => typeof e.stack === "string")).toBe(true);
  } finally {
    p.close();
    ui.reports.notice = false;
    await ui.core.setSettings({ errorReports: true, usageReports: true });
  }
}, 40_000);

test.skipIf(skip)("Settings › Shortcuts changes the leader key: the Leader Key row takes one key, has no None, and the sequences start with it at once (\\ p opens the palette; : starts nothing)", async () => {
  const row = '[data-shortcut="app.leader"]';
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", tab: "shortcuts" });
  await page.until("!!document.querySelector('[data-shortcuts]')");
  await page.evaluate(`document.querySelector('${row}').scrollIntoView({ block: "center" })`);
  expect(await page.evaluate<string>(`document.querySelector('${row} [data-shortcut-keys]').textContent`)).toBe(":");
  await page.click(...(await centre(`${row} [data-shortcut-keys]`)));
  await page.until("document.activeElement?.hasAttribute('data-recording')");
  expect(await page.evaluate<boolean>(`!!document.querySelector('${row} [data-shortcut-clear]')`)).toBe(false);
  // Space is Play or Pause's: asked first, as any key taken is.
  await page.key(" ", "Space");
  await page.until("!!document.querySelector('[data-shortcut-clash]')");
  expect(await page.evaluate<string>("document.querySelector('[data-shortcut-clash]').textContent")).toContain("Space is Play or Pause's shortcut");
  await page.evaluate("[...document.querySelectorAll('[data-shortcut-clash] button')].find((b) => b.textContent === 'Cancel').click()");
  await page.click(...(await centre(`${row} [data-shortcut-keys]`)));
  await page.until("document.activeElement?.hasAttribute('data-recording')");
  await page.key("\\", "Backslash");
  await page.until(`document.querySelector('${row} [data-shortcut-keys]').textContent === "\\\\"`);
  expect(await page.evaluate<string>(`document.querySelector('[data-shortcut="app.palette"] [data-shortcut-keys]').textContent`)).toContain("\\ P");
  expect(await page.evaluate<string>("document.querySelector('[data-shortcuts] p').textContent")).toContain("Leader Key (\\)");
  await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()");
  await page.until("!document.querySelector('[data-shortcuts]')");
  await page.key(":", "Semicolon", ["shift"]);
  await Bun.sleep(150);
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-leader]')")).toBe(false);
  await page.key("\\", "Backslash");
  await page.until("document.querySelector('[data-leader]')?.textContent.includes('\\\\ …')");
  await page.key("p", "KeyP");
  await page.until("!!document.querySelector('[data-palette]')");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-palette]')");
  await ui.core.shortcutReset("app.leader");
  expect((await ui.core.shortcuts()).find((s) => s.id === "app.palette")!.keys.map(keysLabel)).toEqual(["⌘K", ": P"]);
}, 30_000);

test.skipIf(skip)("Settings › Shortcuts lists every action, searchable; pressing keys rebinds one, a key taken asks first and moves it; the keys work at once; Reset All puts them back", async () => {
  const keysOf = async (id: string) => (await ui.core.shortcuts()).find((s) => s.id === id)!.keys;
  const row = (id: string) => `[data-shortcut="${id}"]`;
  const rowKeys = (id: string) => page.evaluate<string>(`document.querySelector('${row(id)} [data-shortcut-keys]')?.textContent ?? ''`);
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", tab: "shortcuts" });
  await page.until("!!document.querySelector('[data-shortcuts]')");
  expect(await page.evaluate<number>("document.querySelectorAll('[data-shortcut]').length")).toBe((await ui.core.shortcuts()).length);
  await page.click(...(await centre("[data-shortcuts-search]")));
  await type("split");
  await page.until(`!!document.querySelector('${row("edit.split")}') && !document.querySelector('${row("edit.duplicate")}')`);
  expect(await rowKeys("edit.split")).toBe("⌘T");
  // A key Duplicate has: asked first; Cancel changes nothing.
  await page.click(...(await centre(`${row("edit.split")} [data-shortcut-keys]`)));
  await page.until("document.activeElement?.hasAttribute('data-recording')");
  await page.key("d", "KeyD", ["meta"]);
  await page.until("!!document.querySelector('[data-shortcut-clash]')");
  expect(await page.evaluate<string>("document.querySelector('[data-shortcut-clash]').textContent")).toContain("⌘D is Duplicate's shortcut");
  await page.screenshot(join(dir, "shortcuts-clash.png"));
  await page.click(...(await centre("[data-clash-replace]")));
  await page.until(`document.querySelector('${row("edit.split")} [data-shortcut-keys]').textContent === "⌘D"`);
  expect(await keysOf("edit.split")).toEqual([{ key: "d", modifiers: ["command"] }]);
  expect(await keysOf("edit.duplicate")).toEqual([]);
  expect(await page.evaluate<boolean>(`!!document.querySelector('${row("edit.split")} [data-shortcut-reset]')`)).toBe(true);
  // Escape while recording stops without changing anything.
  await page.click(...(await centre(`${row("edit.split")} [data-shortcut-keys]`)));
  await page.until("document.activeElement?.hasAttribute('data-recording')");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-recording]') && !!document.activeElement?.hasAttribute('data-shortcut-keys')");
  expect(await keysOf("edit.split")).toEqual([{ key: "d", modifiers: ["command"] }]);
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-shortcuts]')");

  // The window's keys follow: ⌘D splits, ⌘T no longer does.
  await select([screen.id]);
  await run("playhead.set", { time: 3 });
  await Bun.sleep(200);
  const count = clips().length;
  await page.key("t", "KeyT", ["meta"]);
  await Bun.sleep(300);
  expect(clips().length).toBe(count);
  await page.key("d", "KeyD", ["meta"]);
  await arrived(() => clips().length > count);
  expect(clips().length).toBeGreaterThan(count);
  await ui.core.undo(ui.handle);
  expect(await page.evaluate<string>("[...document.querySelectorAll('button')].find((b) => b.title.startsWith('Split'))?.title ?? ''")).toBe("Split (⌘D)");

  // An agent's change shows in the open list; Reset All puts every key back.
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", tab: "shortcuts" });
  await page.until("!!document.querySelector('[data-shortcuts]')");
  await ui.core.shortcutSet("edit.addComment", [{ key: "j", modifiers: ["option"] }]);
  await page.until(`document.querySelector('${row("edit.addComment")} [data-shortcut-keys]')?.textContent === "⌥J"`);
  await page.screenshot(join(dir, "shortcuts.png"));
  await page.click(...(await centre("[data-shortcuts-reset-all]")));
  await page.until(`document.querySelector('${row("edit.split")} [data-shortcut-keys]').textContent === "⌘T"`);
  expect((await ui.core.shortcuts()).filter((s) => !s.standard)).toEqual([]);
  await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()");
  await page.until("!document.querySelector('[data-shortcuts]')");
  await select([]);
}, 30000);

test.skipIf(skip)("the command palette lists the Media Bin once something is typed: a medium by name, with its kind, goes on the timeline at the playhead", async () => {
  const shown = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-entry]')].map((e) => e.dataset.entry)");
  const recording = Object.values(ui.core.doc(ui.handle).assets).find((a) => a.kind === "recording")!;
  await select([]);
  await run("playhead.set", { time: 3 });
  await page.key("k", "KeyK", ["meta"]);
  await page.until("!!document.querySelector('[data-palette]')");
  expect((await shown()).some((e) => e.startsWith("media:"))).toBe(false);
  await type(assetName(recording));
  const entry = `[data-entry="media:${recording.id}"]`;
  await page.until(`!!document.querySelector('${entry}')`);
  expect(await page.evaluate<string>(`document.querySelector('${entry}').textContent`)).toContain("Recording");
  expect(await page.evaluate<string>(`document.querySelector('${entry}').textContent`)).toContain("Media Bin");
  const before = clips().length;
  await page.click(...(await centre(entry)));
  await page.until("!document.querySelector('[data-palette]')");
  await arrived(() => clips().length > before);
  const placed = clips().filter((c) => c.assetId === recording.id && ticksToSeconds(c.start) === 3);
  expect(placed.length).toBeGreaterThan(0);
  expect([...(await session()).selection].sort()).toEqual(placed.map((c) => c.id).sort());
  await ui.core.undo(ui.handle);
});

test.skipIf(skip)("the leader key's AI tools and Rectangle: : r opens Remove Retakes, : g adds a motion graphic, : b a B-roll clip, : n a rectangle at the playhead, as their tiles do", async () => {
  const leader = async (key: string, code: string) => {
    await page.key(":", "Semicolon", ["shift"]);
    await page.until("!!document.querySelector('[data-leader]')");
    await page.key(key, code);
    await page.until("!document.querySelector('[data-leader]')");
  };
  await select([]);
  await run("playhead.set", { time: 2 });
  await page.key(":", "Semicolon", ["shift"]);
  await page.until("!!document.querySelector('[data-leader]')");
  const shown = await page.evaluate<string[]>("[...document.querySelectorAll('[data-leader-next]')].map((e) => e.textContent)");
  // Listed, or past the 12 rows (used least lately) and counted under them: they work either way, as below.
  const more = await page.evaluate<boolean>("!!document.querySelector('[data-leader-more]')");
  for (const s of ["RRemove Retakes…", "GMotion Graphic", "BB-roll", "KCaptions", "NAdd Rectangle"]) expect(shown.includes(s) || more).toBe(true);
  expect(shown.some((s) => s.includes("Filler"))).toBe(false);
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-leader]')");

  await leader("r", "KeyR");
  for (const end = Date.now() + 5000; !((await session()).features.transcript as { retakes?: object } | undefined)?.retakes && Date.now() < end; ) await Bun.sleep(20);
  expect(((await session()).features.transcript as { retakes?: object }).retakes).toBeDefined();
  await run("reviews.cancel");

  const added = async (key: string, code: string, is: (c: Clip) => boolean) => {
    const before = new Set(clips().map((c) => c.id));
    await leader(key, code);
    await arrived(() => clips().some((c) => !before.has(c.id) && is(c)));
    const fresh = clips().filter((c) => !before.has(c.id) && is(c));
    expect(fresh.length).toBe(1);
    expect(ticksToSeconds(fresh[0]!.start)).toBe(2);
    await motionIdle();
    await run("clip.remove", { clip: fresh[0]!.id });
  };
  await added("g", "KeyG", (c) => !!c.props.motion);
  await added("b", "KeyB", (c) => !!c.props.broll);
  await added("n", "KeyN", (c) => c.type === "callout");
});

test.skipIf(skip)("the command palette opens on ⌘K and adds what the panels do by name or description: annotations at the playhead, effects on the selected clips, AI tools' reviews; what is used most and lately first; its key can be changed", async () => {
  const open = () => page.until("!!document.querySelector('[data-palette]')");
  const shown = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-entry]')].map((e) => e.dataset.entry)");
  await page.key("k", "KeyK", ["meta"]);
  await open();
  // What has been used first, most and lately first; then every annotation, effect and AI tool, and nothing else.
  const used = await ui.core.recentItems();
  const all = await shown();
  expect(all.slice(0, used.length)).toEqual(used);
  expect(all).toContain("annotation:blur");
  expect(all).toContain("audio:fade-out");
  const tools = ["ai:silences", "ai:retakes", "audio:auphonic", "ai:broll", "ai:angles", "ai:motion", "ai:music", "ai:captions"];
  expect(all.slice(-tools.filter((t) => !used.includes(t)).length)).toEqual(tools.filter((t) => !used.includes(t)));
  expect(all.some((e) => e.startsWith("app.") || e.includes("playhead"))).toBe(false);
  await page.screenshot(join(dir, "palette.png"));

  // A transition shows its rendered preview (the user found its picture empty), loaded like the panel's tiles.
  await type("ink");
  await page.until("document.querySelector('[data-entry]')?.dataset.entry === 'transition:ink'");
  await page.until("getComputedStyle(document.querySelector('[data-entry=\"transition:ink\"] .tr-sprite')).backgroundImage.includes('transition-art/ink.webp')");
  await page.screenshot(join(dir, "palette-transition.png"));

  // An annotation goes in at the playhead.
  await type("rectangle");
  await page.until("document.querySelector('[data-entry]')?.dataset.entry === 'annotation:rectangle'");
  await run("playhead.set", { time: 2 });
  const before = clips().length;
  await page.key("Enter", "Enter");
  await page.until("!document.querySelector('[data-palette]')");
  await arrived(() => clips().length > before);
  const added = clips().find((c) => c.type === "callout" && !c.props.caption && ticksToSeconds(c.start) === 2);
  expect(added).toBeDefined();
  await ui.core.undo(ui.handle);

  // An effect found by what it does goes on the selected clip; arrows choose.
  await select([screen.id]);
  await page.key("k", "KeyK", ["meta"]);
  await open();
  await type("shadow");
  await page.until("document.querySelector('[data-entry]')?.dataset.entry === 'effect:drop-shadow'");
  await page.key("Enter", "Enter");
  await arrived(() => clip(screen.id).effects.some((e) => e.type === "drop-shadow"));
  expect(clip(screen.id).effects.some((e) => e.type === "drop-shadow")).toBe(true);
  await ui.core.undo(ui.handle);
  // Used just now, it leads the list before anything is typed.
  await page.key("k", "KeyK", ["meta"]);
  await open();
  await page.until("document.querySelector('[data-entry]')?.dataset.entry === 'effect:drop-shadow'");
  await type("pauses");
  await page.until("document.querySelector('[data-entry]')?.dataset.entry === 'ai:silences'");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-palette]')");
  await select([]);

  // Tab and ⇧Tab move through the list; focus stays in the palette, so the editor's Tab (select the next clip) doesn't act behind it.
  await page.key("k", "KeyK", ["meta"]);
  await open();
  const chosen = () => page.evaluate<string>("document.querySelector('[aria-selected=true]').dataset.entry");
  const first = await chosen();
  for (let i = 0; i < 3; i++) await page.key("Tab", "Tab");
  await page.key("Tab", "Tab", ["shift"]);
  expect(await chosen()).toBe((await shown())[2]!);
  expect(first).not.toBe(await chosen());
  expect(await page.evaluate<boolean>("!!document.activeElement?.hasAttribute('data-palette-search')")).toBe(true);
  expect((await session()).selection).toEqual([]);
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-palette]')");

  // Rebound, the new key opens it and ⌘K no longer does.
  await ui.core.shortcutSet("app.palette", [{ key: "p", modifiers: ["shift", "command"] }]);
  await Bun.sleep(300);
  await page.key("k", "KeyK", ["meta"]);
  await Bun.sleep(300);
  expect(await has("[data-palette]")).toBe(false);
  await page.key("P", "KeyP", ["meta", "shift"]);
  await open();
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-palette]')");
  await ui.core.shortcutReset();
}, 30000);

test.skipIf(skip)("Settings › Memory: what was learned per format with its evidence, each forgotten on its own; sentences added in the window; an agent's proposal accepted; learning turned off and on", async () => {
  const now = Date.now();
  const decided = (project: string) => ({ rule: "retake", choice: "first", flipped: true, format: "long", project, at: now });
  const decisions = join(ui.core.configDir, "decisions.json");
  writeFileSync(decisions, JSON.stringify(["a", "a", "a", "b", "b"].map(decided)));
  try {
    await ui.core.uiOpen(ui.handle, "settings", "memory");
    await page.until("!!document.querySelector('[data-memory]')");
    // Opened before this test wrote the decisions, the window hears of them with the next change; any change will do.
    await ui.core.memoryChange({ learning: true });
    await page.until(`!!document.querySelector('[data-memory-habits="Long videos"] [data-memory-habit="retake"]')`);
    expect(await page.evaluate<string>(`document.querySelector('[data-memory-habit="retake"]').textContent`)).toContain("Remove Retakes keeps the first take of a line said again5 of your 5 choices");
    // Shorts have none of their own: every format's, said so.
    expect(await page.evaluate<string>(`document.querySelector('[data-memory-habits="Shorts"] [data-memory-habit="retake"]').textContent`)).toContain("from every kind of video");
    // A sentence typed in.
    await page.click(...(await centre("[data-memory-add] input")));
    await type("No B-roll in the intro");
    await page.key("Enter", "Enter");
    for (let i = 0; i < 50 && !(await ui.core.memory()).sentences.length; i++) await Bun.sleep(50);
    expect((await ui.core.memory()).sentences.map((x) => x.text)).toEqual(["No B-roll in the intro"]);
    await page.until("document.querySelectorAll('[data-memory-sentence]').length === 1");
    // The sentence gets the row; its format beside it doesn't squeeze it.
    expect(await page.evaluate<number>("document.querySelector('[data-memory-sentence] input').getBoundingClientRect().width")).toBeGreaterThan(200);
    // Its text typed over, then its format picked straight away: both kept, as one edit.
    await page.click(...(await centre("[data-memory-sentence] input")));
    await type("No B-roll in the first 10 seconds");
    await page.evaluate(`(() => { const el = document.querySelector('[data-memory-sentence] select'); el.focus(); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, 'long'); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    for (let i = 0; i < 50 && (await ui.core.memory()).sentences[0]?.format !== "long"; i++) await Bun.sleep(50);
    expect((await ui.core.memory()).sentences.map((x) => [x.text, x.format])).toEqual([["No B-roll in the first 10 seconds", "long"]]);
    await ui.core.memoryChange({ edit: { id: (await ui.core.memory()).sentences[0]!.id, text: "No B-roll in the intro", format: null } });
    await page.until(`document.querySelector('[data-memory-sentence] input')?.value === 'No B-roll in the intro'`);
    // An agent's proposal waits until accepted.
    await ui.core.memoryChange({ propose: { text: "Captions at the top", format: "short" } });
    await page.until("!!document.querySelector('[data-memory-accept]')");
    // Said beside Memory in the sidebar while it waits, and first on the page.
    expect(await page.evaluate<string>("document.querySelector('[data-section=memory] [data-memory-new]').textContent")).toBe("1 new");
    expect(await page.evaluate<boolean>("!!(document.querySelector('[data-memory-proposal]').compareDocumentPosition(document.querySelector('[data-memory-learning]')) & Node.DOCUMENT_POSITION_FOLLOWING)")).toBe(true);
    await page.screenshot(join(dir, "memory-new.png"));
    await page.evaluate("document.querySelector('[data-memory-accept]').click()");
    await page.until("document.querySelectorAll('[data-memory-sentence]').length === 2 && !document.querySelector('[data-memory-proposal]') && !document.querySelector('[data-memory-new]')");
    expect((await ui.core.memory()).sentences.map((x) => [x.text, x.format])).toEqual([["No B-roll in the intro", undefined], ["Captions at the top", "short"]]);
    // They are memory.md, named in the window; a line written there by hand shows (the app follows the file; here, the next change tells it).
    expect(await page.evaluate<string>("document.querySelector('[data-memory-file]').textContent")).toContain("memory.md");
    const md = join(ui.core.configDir, "memory.md");
    writeFileSync(md, readFileSync(md, "utf8").replace("## Long videos\n", "## Long videos\n- Zoom in on code\n"));
    await ui.core.memoryChange({ learning: true });
    await page.until("document.querySelectorAll('[data-memory-sentence]').length === 3");
    // Forget: the habit's decisions go.
    await page.evaluate(`document.querySelector('[data-memory-habits="Long videos"] [data-memory-habit="retake"] [data-memory-forget]').click()`);
    await page.until("!document.querySelector('[data-memory-habit]')");
    expect((await ui.core.memory()).decisions).toBe(0);
    // Learning off hides what was learned.
    await page.click(...(await centre("[data-memory-learning]")));
    await page.until("!document.querySelector('[data-memory-habits]')");
    expect((await ui.core.memory()).learning).toBe(false);
    await page.click(...(await centre("[data-memory-learning]")));
    await page.until("!!document.querySelector('[data-memory-habits]')");
  } finally {
    await ui.core.uiOpen(ui.handle, null);
    rmSync(decisions, { force: true });
    rmSync(join(ui.core.configDir, "memory.json"), { force: true });
    rmSync(join(ui.core.configDir, "memory.md"), { force: true });
  }
});

test.skipIf(skip)("an agent opens each dialog the menus open, and closes it; it changes the app's settings, which an open Settings window shows, and the window's changes reach core", async () => {
  const title = () => page.evaluate<string | null>("document.querySelector('.text-title')?.textContent ?? null");
  const open = async (dialog: Parameters<typeof ui.core.uiOpen>[1], tab?: string) => {
    await ui.core.uiOpen(ui.handle, dialog, tab);
    await page.until(dialog === null ? "!document.querySelector('.text-title')" : "!!document.querySelector('.text-title')");
  };
  await open("settings", "general");
  expect(await title()).toBe("Settings");
  expect(await page.evaluate<string>("document.querySelector('[data-proxy-mode]').value")).toBe("quiet");
  // An agent's change shows in the open window.
  await ui.core.setSettings({ proxyMode: "fast", exportColorSpace: "srgb" });
  await page.until("document.querySelector('[data-proxy-mode]').value === 'fast'");
  await page.screenshot(join(dir, "ui-open-settings.png"));
  // The window's change reaches core.
  await page.evaluate(`(() => { const el = document.querySelector('[data-proxy-mode]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, 'quiet'); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let i = 0; i < 50 && (await ui.core.settings()).proxyMode !== "quiet"; i++) await Bun.sleep(20);
  expect(await ui.core.settings()).toMatchObject({ proxyMode: "quiet", exportColorSpace: "srgb" });
  // Back to the project's media folder: unset in core too (it was kept when the window sent its whole settings).
  await ui.core.setSettings({ snapshotFolder: dir });
  await page.until("!!document.querySelector('[data-snapshot-folder] button[title*=\"in the project folder\"]')");
  await page.evaluate("document.querySelector('[data-snapshot-folder] button[title*=\"in the project folder\"]').click()");
  for (let i = 0; i < 50 && (await ui.core.settings()).snapshotFolder !== undefined; i++) await Bun.sleep(20);
  expect((await ui.core.settings()).snapshotFolder).toBeUndefined();
  // The window shows it once its settings come back from core, a round trip after core has it.
  await page.until("(document.querySelector('[data-snapshot-folder]')?.textContent ?? '').includes(\"The project's media folder\")");
  await open(null);
  await open("settings", "shortcuts");
  await page.until("!!document.querySelector('[data-shortcuts]')");
  await open(null);
  await open("export");
  expect(await title()).toBe("Export");
  await open(null);
  await run("range.set", { in: 1, out: 3 });
  await open("exportSelection");
  expect(await title()).toBe("Export Selection");
  await open(null);
  await run("range.clear");
  await open("newProject");
  expect(await title()).toBe("New Project");
  await open(null);
  await open("record");
  expect(await title()).toBe("Record");
  await open(null);
  await expect(ui.core.uiOpen(ui.handle, "export", "general")).rejects.toThrow("`tab` is Settings'");
  await ui.core.setSettings({ exportColorSpace: "bt709" });
});

test.skipIf(skip)("in the Media Bin, a click selects one item, ⇧-click adds, the empty space clears it and a dragged box selects what it touches", async () => {
  await run("panel.show", { tool: "media" });
  await page.until("document.querySelectorAll('[data-media-bin] [data-asset]').length >= 2");
  const ids = await page.evaluate<string[]>("[...document.querySelectorAll('[data-media-bin] [data-asset]')].map((e) => e.dataset.asset)");
  const selected = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-media-bin] [data-selected]')].map((e) => e.dataset.asset)");
  const tile = (id: string) => centre(`[data-asset="${id}"]`);
  await page.click(...(await tile(ids[0]!)));
  await Bun.sleep(150);
  expect(await selected()).toEqual([ids[0]!]);
  await page.click(...(await tile(ids[1]!)), ["shift"]);
  await Bun.sleep(150);
  expect((await selected()).sort()).toEqual([ids[0]!, ids[1]!].sort());
  // ⌫ deletes both, one undo step; clips use them, so it asks first.
  const assets = () => Object.keys(ui.core.doc(ui.handle).assets);
  const before = assets().length;
  await page.key("Backspace", "Backspace");
  await page.until("!!document.querySelector('[data-delete-media]')");
  await page.click(...(await centre("[data-delete-media-yes]")));
  await arrived(() => assets().length === before - 2);
  expect(assets()).not.toContain(ids[0]!);
  expect(assets()).not.toContain(ids[1]!);
  await ui.core.undo(ui.handle);
  expect(assets().length).toBe(before);
  await page.until(`document.querySelectorAll('[data-media-bin] [data-asset]').length >= ${ids.length}`);
  // Below the last item: the bin's empty space.
  const empty = await page.evaluate<[number, number]>("(() => { const r = document.querySelector('[data-bin-items]').getBoundingClientRect(); return [r.x + r.width / 2, r.bottom - 6]; })()");
  await page.click(...empty);
  await Bun.sleep(150);
  expect(await selected()).toEqual([]);
  // A box from the empty space up over the first two items.
  const [x0, y0] = empty;
  const top = await page.evaluate<number>(`document.querySelector('[data-asset="${ids[0]}"]').getBoundingClientRect().top + 10`);
  const left = await page.evaluate<number>("document.querySelector('[data-bin-items]').getBoundingClientRect().left + 8");
  await page.drag([left, y0], [x0 + 100, top]);
  await Bun.sleep(150);
  expect((await selected()).length).toBeGreaterThanOrEqual(2);
  await page.click(...empty);
});

test.skipIf(skip)("an in/out range's edge drags on the ruler; elsewhere the ruler moves the playhead", async () => {
  await select([]);
  await run("timeline.view", { start: 0, end: 10 });
  await run("range.set", { in: 2, out: 6 });
  await Bun.sleep(200);
  const s = await session();
  const box = await page.evaluate<{ x: number; y: number; w: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; })()`);
  const header = headerWidth(ui.core.doc(ui.handle).tracks);
  const xAt = (t: number) => box.x + header + ((t - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const y = box.y + 12;
  await page.drag([xAt(6), y], [xAt(8), y]);
  await Bun.sleep(300);
  let range = (await session()).range!;
  expect(range.in).toBeCloseTo(2, 1);
  expect(range.out).toBeGreaterThan(7.5);
  await page.click(xAt(4), y);
  await Bun.sleep(300);
  const after = await session();
  expect(after.playhead).toBeCloseTo(4, 0);
  range = after.range!;
  expect(range.in).toBeCloseTo(2, 1);
  await run("range.clear");
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("the ruler moves the playhead past the last clip, and an edit leaves it there", async () => {
  await select([]);
  await run("timeline.zoom", { to: "fit" });
  await Bun.sleep(200);
  const s = await session();
  const end = Math.max(...clips().map((c) => ticksToSeconds(c.start + c.duration)));
  const box = await page.evaluate<{ x: number; y: number; w: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; })()`);
  const header = headerWidth(ui.core.doc(ui.handle).tracks);
  const xAt = (t: number) => box.x + header + ((t - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const past = end + (s.timeline.end - end) * 0.6;
  await page.click(xAt(past), box.y + 12);
  await Bun.sleep(300);
  expect((await session()).playhead).toBeCloseTo(past, 1);
  await run("comment.add", { start: 1, text: "" });
  await Bun.sleep(200);
  expect((await session()).playhead).toBeCloseTo(past, 1);
  await ui.core.undo(ui.handle);
  // Held at the right edge, the playhead keeps going and the view follows it.
  const y = box.y + 12;
  await page.down(xAt(past), y);
  await page.move(box.x + box.w - 6, y);
  await Bun.sleep(1000);
  const followed = await session();
  expect(followed.playhead).toBeGreaterThan(s.timeline.end + 1);
  // Each step moves the playhead, then the view: read between the two, they are up to a step (40 points) apart.
  const stepSeconds = (40 * (followed.timeline.end - followed.timeline.start)) / (box.w - header);
  expect(Math.abs(followed.timeline.end - followed.playhead)).toBeLessThanOrEqual(stepSeconds + 0.5);
  // Back out of the edge, still held: the view stops.
  await page.move(box.x + box.w / 2, y);
  await Bun.sleep(300);
  const settled = (await session()).timeline.start;
  await Bun.sleep(500);
  expect((await session()).timeline.start).toBe(settled);
  await page.up(box.x + box.w / 2, y);
  await run("timeline.zoom", { to: "fit" });
  await run("playhead.set", { time: 1 });
});

test.skipIf(skip)("dragging a clip above the top track drops it on a new top track", async () => {
  await select([]);
  const before = ui.core.doc(ui.handle).tracks.length;
  const target = ui.core.doc(ui.handle).tracks.at(-1)!.clips[0]!;
  const [a, b] = [target.start / 705_600_000, (target.start + target.duration) / 705_600_000];
  await run("timeline.view", { start: Math.max(0, a - 1), end: b + 1 });
  await Bun.sleep(200);
  const s = await session();
  const box = await page.evaluate<{ x: number; y: number; w: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; })()`);
  const header = headerWidth(ui.core.doc(ui.handle).tracks);
  const x = box.x + header + (((a + b) / 2 - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const y = box.y + TRACKS_TOP + s.timeline.trackHeight / 2;
  await page.drag([x, y], [x, y - s.timeline.trackHeight * 1.2]);
  await Bun.sleep(300);
  const tracks = ui.core.doc(ui.handle).tracks;
  expect(tracks.length).toBe(before + 1);
  expect(tracks.at(-1)!.clips.map((c) => c.id)).toEqual([target.id]);
  await ui.core.undo(ui.handle);
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("clips picked with ⌘-click move together when one of them is dragged; a clip picked alone moves alone", async () => {
  await select([]);
  const camera = clips().find((c) => c.assetId === screen.assetId && c.type === "video")!;
  const audio = clips().find((c) => c.assetId === screen.assetId && c.type === "audio")!;
  await run("timeline.view", { start: 0, end: 10 });
  await run("playhead.set", { time: 9 });
  await Bun.sleep(300);
  const [scr, cam] = [await timelinePlaces(screen.id), await timelinePlaces(camera.id)];
  const { box, xAt } = scr;
  const at = (p: { y: number; h: number }, t: number): [number, number] => [box.x + xAt(t), box.y + p.y + p.h / 2];
  await page.click(...at(scr, 3));
  await Bun.sleep(300);
  await page.click(...at(cam, 3), ["meta"]);
  await Bun.sleep(300);
  expect([...(await session()).selection].sort()).toEqual([screen.id, camera.id, audio.id].sort());
  const before = new Map([screen, camera, audio].map((c) => [c.id, clip(c.id).start]));
  const [x, y] = at(scr, 3);
  await page.drag([x, y], [x + xAt(4) - xAt(3), y]);
  await Bun.sleep(300);
  const moved = [...before].map(([id, start]) => clip(id).start - start);
  expect(moved[0]).toBeGreaterThan(0);
  expect(new Set(moved).size).toBe(1);
  await ui.core.undo(ui.handle);

  // ⌘ held as an unpicked clip is pressed and dragged: it joins the picked ones and they all move.
  await page.click(...at(scr, 3));
  await Bun.sleep(300);
  const [cx, cy] = at(cam, 3);
  await page.drag([cx, cy], [cx + xAt(4) - xAt(3), cy], ["meta"]);
  await Bun.sleep(300);
  expect([...(await session()).selection].sort()).toEqual([screen.id, camera.id, audio.id].sort());
  const dragged = [...before].map(([id, start]) => clip(id).start - start);
  expect(dragged[0]).toBeGreaterThan(0);
  expect(new Set(dragged).size).toBe(1);
  await ui.core.undo(ui.handle);

  await page.click(...at(scr, 3));
  await Bun.sleep(300);
  expect((await session()).selection).toEqual([screen.id]);
  await page.drag([x, y], [x + xAt(4) - xAt(3), y]);
  await Bun.sleep(300);
  expect(clip(screen.id).start).toBeGreaterThan(before.get(screen.id)!);
  expect(clip(camera.id).start).toBe(before.get(camera.id)!);
  await ui.core.undo(ui.handle);
  await select([]);
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("⇧-click selects the run of clips from the one clicked before, across tracks; ⌘-click still toggles one", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await select([]);
  await run("timeline.view", { start: 0, end: 10 });
  await run("clip.split", { at: 2, clips: [screen.id], linked: false });
  const at2 = clips().find((c) => c.type === "screen" && Math.abs(c.start / 705_600_000 - 2) < 1e-6)!;
  await run("clip.split", { at: 5, clips: [at2.id], linked: false });
  const piece = (t: number) => clips().find((c) => c.type === "screen" && Math.abs(c.start / 705_600_000 - t) < 1e-6)!;
  const [a, b, c] = [piece(0), piece(2), piece(5)];
  const camera = clips().find((x) => x.assetId === screen.assetId && x.type === "video")!;
  const audio = clips().find((x) => x.assetId === screen.assetId && x.type === "audio")!;
  await Bun.sleep(300);
  const [scr, cam] = [await timelinePlaces(a.id), await timelinePlaces(camera.id)];
  const xy = (p: { y: number; h: number }, t: number): [number, number] => [scr.box.x + scr.xAt(t), scr.box.y + p.y + p.h / 2];
  await page.click(...xy(scr, 1));
  await Bun.sleep(300);
  await page.click(...xy(scr, 6), ["shift"]);
  await Bun.sleep(300);
  expect([...(await session()).selection].sort()).toEqual([a.id, b.id, c.id].sort());

  // From the same anchor to the camera: the screen pieces it spans, the camera and its linked audio.
  await page.click(...xy(cam, 3), ["shift"]);
  await Bun.sleep(300);
  const picked = (await session()).selection;
  expect(picked).toEqual(expect.arrayContaining([a.id, b.id, c.id, camera.id, audio.id]));

  await page.click(...xy(scr, 3));
  await Bun.sleep(300);
  await page.click(...xy(scr, 6), ["meta"]);
  await Bun.sleep(300);
  expect([...(await session()).selection].sort()).toEqual([b.id, c.id].sort());
  await page.click(...xy(scr, 6), ["meta"]);
  await Bun.sleep(300);
  expect((await session()).selection).toEqual([b.id]);

  while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  await select([]);
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("clips picked with a marquee move together when one of them is dragged", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await select([]);
  const camera = clips().find((c) => c.assetId === screen.assetId && c.type === "video")!;
  const audio = clips().find((c) => c.assetId === screen.assetId && c.type === "audio")!;
  const s = clip(screen.id);
  const end = ticksToSeconds(s.start + s.duration);
  await run("timeline.view", { start: Math.max(0, end - 6), end: end + 6 });
  await Bun.sleep(300);
  const [scr, cam] = [await timelinePlaces(screen.id), await timelinePlaces(camera.id)];
  const { box, xAt } = scr;
  // From empty space past the clips' ends, over the last second of the screen and the camera.
  const top = Math.min(scr.y, cam.y), bottom = Math.max(scr.y + scr.h, cam.y + cam.h);
  const empty = clips().every((c) => ticksToSeconds(c.start + c.duration) <= end + 2 || ticksToSeconds(c.start) >= end + 4);
  expect(empty).toBe(true);
  await page.drag([box.x + xAt(end + 3), box.y + top + 4], [box.x + xAt(end - 1), box.y + bottom - 4]);
  await Bun.sleep(300);
  const picked = (await session()).selection;
  expect(picked).toEqual(expect.arrayContaining([screen.id, camera.id, audio.id]));
  const before = new Map([screen, camera, audio].map((c) => [c.id, clip(c.id).start]));
  const [x, y] = [box.x + xAt(end - 2), box.y + scr.y + scr.h / 2];
  await page.drag([x, y], [x + xAt(end) - xAt(end - 1), y]);
  await Bun.sleep(300);
  const moved = [...before].map(([id, start]) => clip(id).start - start);
  expect(moved[0]).toBeGreaterThan(0);
  expect(new Set(moved).size).toBe(1);
  while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  await select([]);
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("dragging one selected clip's edge trims every selected clip's, and the clips linked to them, by as much, drawn while dragged, one undo step", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const camera = clips().find((c) => c.assetId === screen.assetId && c.type === "video")!;
  const audio = clips().find((c) => c.assetId === screen.assetId && c.type === "audio")!;
  expect(camera.linkId && camera.linkId !== screen.linkId).toBeTruthy();
  await select([screen.id, camera.id]);
  const endOf = (id: string) => ticksToSeconds(clip(id).start + clip(id).duration);
  const before = new Map([screen, camera, audio].map((c) => [c.id, endOf(c.id)]));
  const end = endOf(screen.id);
  await run("timeline.view", { start: Math.max(0, end - 6), end: end + 2 });
  await Bun.sleep(300);
  const [scr, cam] = [await timelinePlaces(screen.id), await timelinePlaces(camera.id)];
  const { box, xAt } = scr;
  // Where the camera's last half second is drawn: its colour now, the empty track once its end is dragged in.
  const probe = timelinePixel(xAt(endOf(camera.id) - 0.5), cam.y + cam.h - 6);
  const shown = await page.evaluate<string>(probe);
  const y = box.y + scr.y + scr.h / 2;
  await page.down(box.x + xAt(end) - 1, y);
  for (let i = 1; i <= 8; i++) await page.move(box.x + xAt(end - i / 8) - 1, y);
  await Bun.sleep(100);
  expect(await page.evaluate<string>(probe)).not.toBe(shown);
  await page.up(box.x + xAt(end - 1) - 1, y);
  await arrived(() => endOf(camera.id) < before.get(camera.id)! - 0.5);
  const by = [...before].map(([id, e]) => +(e - endOf(id)).toFixed(3));
  expect(by[0]).toBeGreaterThan(0.5);
  expect(new Set(by).size).toBe(1);
  const history = (await ui.core.history(ui.handle)).undo;
  expect(history.length - steps).toBe(1);
  expect(history.at(-1)).toBe("Trim Media");
  while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  await select([]);
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("a clip's id sits at the foot of its properties: a click copies it, with several selected all of them, comma-separated", async () => {
  await select([screen.id]);
  await page.until(`document.querySelector('[data-clip-id]')?.textContent === ${JSON.stringify(screen.id)}`);
  // At the foot of a panel taller than the window: scrolled to first, as a person would.
  await page.evaluate("document.querySelector('[data-clip-id]').scrollIntoView({ block: 'center' })");
  await page.click(...(await centre("[data-clip-id]")));
  await arrived(() => ui.copied.at(-1) === screen.id);
  expect(ui.copied.at(-1)).toBe(screen.id);
  // On every tab, not only the first.
  await run("inspector.tab", { tab: "effects" });
  await page.until("!!document.querySelector('[data-clip-id]')");
  await select([screen.id, callout.id]);
  await page.until(`document.querySelector('[data-clip-id]')?.textContent?.endsWith('+ 1 more')`);
  // Below a callout's many rows: scrolled to, as the panel is.
  await page.evaluate("document.querySelector('[data-clip-id]').scrollIntoView()");
  await page.click(...(await centre("[data-clip-id]")));
  await arrived(() => !!ui.copied.at(-1)?.includes(","));
  expect(ui.copied.at(-1)!.split(", ").sort()).toEqual([screen.id, callout.id].sort());
  await select([]);
}, 15_000);

test.skipIf(skip)("Remove Unused Media takes out every medium no clip uses, keeping one a LUT reads, in one undo step; the files stay; the bin's empty space has its menu", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const [unused, lut] = ["unused", "lut"].map((n) => {
    const copy = join(dir, `${n}-${Date.now()}.mp4`);
    copyFileSync(join(FIXTURES, "video.mp4"), copy);
    return copy;
  });
  const { assets: [a] } = await ui.core.import(ui.handle, [unused!]);
  const { assets: [b] } = await ui.core.import(ui.handle, [lut!]);
  // Import places them; their clips deleted, the media stay in the bin unused.
  await run("clip.remove", { clips: clips().filter((c) => c.assetId === a || c.assetId === b).map((c) => c.id), linked: true });
  // An asset an effect's field marked as one reads (a LUT's), with no clip of its own, is used.
  const fx = (await run("effect.add", { clip: screen.id, type: "lut", params: { lut: b } })).results[0] as string;
  const doc = () => ui.core.doc(ui.handle);
  const onClips = new Set(clips().map((c) => c.assetId).filter(Boolean));
  expect(doc().assets[a!]).toBeDefined();

  await run("panel.show", { tool: "media" });
  await page.until("!!document.querySelector('[data-bin-items]')");
  const items = await page.evaluate<{ x: number; y: number; w: number; h: number }>("(() => { const r = document.querySelector('[data-bin-items]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()");
  const menus = ui.menus.length;
  await page.rightClick(items.x + items.w - 6, items.y + items.h - 6);
  await arrived(() => ui.menus.length > menus);
  expect(ui.menus.slice(menus)).toEqual(["bin"]);

  await run("edit.removeUnusedMedia");
  expect(doc().assets[a!]).toBeUndefined();
  expect(doc().assets[b!]).toBeDefined();
  for (const id of onClips) expect(doc().assets[id!]).toBeDefined();
  expect(existsSync(unused!)).toBe(true);
  const history = (await ui.core.history(ui.handle)).undo;
  expect(history.at(-1)).toBe("Remove Unused Media");
  await ui.core.undo(ui.handle);
  expect(doc().assets[a!]).toBeDefined();
  // Nothing left to remove: refused, no empty undo step.
  await run("edit.removeUnusedMedia");
  const again = (await ui.core.history(ui.handle)).undo.length;
  await expect(run("edit.removeUnusedMedia")).rejects.toThrow("every medium in the Media Bin is used");
  expect((await ui.core.history(ui.handle)).undo.length).toBe(again);
  await run("effect.remove", { clip: screen.id, effect: fx });
  await run("edit.removeUnusedMedia");
  expect(doc().assets[b!]).toBeUndefined();
  while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
}, 30_000);

test.skipIf(skip)("two media selected in the bin (click, ⇧-click): the menu of one adds both to the timeline, one after the other in the bin's order, in one undo step", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const copies = ["first", "second"].map((n) => {
    const copy = join(dir, `${n}-${Date.now()}.mp4`);
    copyFileSync(join(FIXTURES, "video.mp4"), copy);
    return copy;
  });
  const ids = [] as string[];
  for (const c of copies) ids.push((await ui.core.import(ui.handle, [c])).assets[0]!);
  await run("clip.remove", { clips: clips().filter((c) => ids.includes(c.assetId!)).map((c) => c.id), linked: true });
  try {
    await run("panel.show", { tool: "media" });
    for (const id of ids) await page.until(`!!document.querySelector('[data-asset="${id}"]')`);
    await page.click(...(await centre(`[data-asset="${ids[0]}"]`)));
    await page.click(...(await centre(`[data-asset="${ids[1]}"]`)), ["shift"]);
    await page.until(`document.querySelectorAll('[data-asset="${ids[0]}"][data-selected], [data-asset="${ids[1]}"][data-selected]').length === 2`);
    const menus = ui.menus.length;
    await page.rightClick(...(await centre(`[data-asset="${ids[1]}"]`)));
    await arrived(() => ui.menus.length > menus);
    const [, asset, list] = ui.menus.at(-1)!.split(":");
    expect(asset).toBe(ids[1]);
    const order = await page.evaluate<string[]>("[...document.querySelectorAll('[data-asset]')].map((e) => e.dataset.asset)");
    expect(list!.split(",")).toEqual(order.filter((id) => ids.includes(id)));

    // Add to Timeline at Playhead, as the app's menu runs it.
    await run("playhead.set", { time: 5 });
    await run("edit.addMedia", { asset: list!.split(",") });
    const placed = list!.split(",").map((id) => clips().filter((c) => c.assetId === id).sort((a, b) => a.start - b.start)[0]!);
    expect(placed.every(Boolean)).toBe(true);
    expect(ticksToSeconds(placed[0]!.start)).toBeCloseTo(5, 2);
    expect(placed[1]!.start).toBe(placed[0]!.start + placed[0]!.duration);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Add Media");
    expect([...(await session()).selection].sort()).toEqual(clips().filter((c) => ids.includes(c.assetId!)).map((c) => c.id).sort());
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await select([]);
  }
}, 30_000);

test.skipIf(skip)("the divider above the timeline drags it taller or shorter (the canvas giving or taking the room, neither collapsing), remembered app-wide when let go; a double-click puts it back", async () => {
  const box = (sel: string) => page.evaluate<{ y: number; h: number }>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { y: r.y, h: r.height }; })()`);
  const [timeline, canvas] = [await box("[data-timeline-card]"), await box("canvas[data-timeline]")];
  const stage = async () => (await page.evaluate<number>("document.querySelector('[data-timeline-card]').previousElementSibling.previousElementSibling.getBoundingClientRect().height"));
  const before = await stage();
  const [x, y] = await centre("[data-timeline-divider]");
  try {
    await page.drag([x, y], [x, y - 150]);
    await page.until(`document.querySelector('[data-timeline-card]').getBoundingClientRect().height > ${timeline.h + 140}`);
    expect(await stage()).toBeLessThan(before - 140);
    await arrived(() => ui.menus.some((m) => m.startsWith("setAppSettings:") && m.includes("timelineShare")));
    const saved = (await ui.core.settings()).timelineShare!;
    expect(saved).toBeGreaterThan(0.38);
    // Dragged past the top: the canvas row keeps its room.
    const [, y2] = await centre("[data-timeline-divider]");
    await page.drag([x, y2], [x, 5]);
    await Bun.sleep(200);
    expect(await stage()).toBeGreaterThanOrEqual(199);
    // A double-click puts it back.
    await page.dblclick(...(await centre("[data-timeline-divider]")));
    await page.until(`Math.abs(document.querySelector('[data-timeline-card]').getBoundingClientRect().height - ${timeline.h}) < 2`);
    expect((await ui.core.settings()).timelineShare).toBe(0.38);
    expect(canvas.h).toBeGreaterThan(0);
  } finally {
    await ui.core.setSettings({ timelineShare: 0.38 });
  }
}, 30_000);

test.skipIf(skip)("a slider takes a press above or below its groove and past its ends, the value still read along the groove", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await select([screen.id]);
  await run("inspector.tab", { tab: "transform" });
  // The Opacity row's slider: its hit box and the groove inside it.
  const find = `(() => { const hit = [...document.querySelectorAll('[data-slider-hit]')].find((h) => { for (let e = h.parentElement; e; e = e.parentElement) if (e.firstElementChild?.tagName === 'SPAN' && e.firstElementChild.textContent === 'Opacity') return true; return false; }); const g = hit.firstElementChild.getBoundingClientRect(); const b = hit.getBoundingClientRect(); return { gx: g.x, gw: g.width, gy: g.y + g.height / 2, bx: b.x, bw: b.width, bh: b.height }; })()`;
  await page.until("document.querySelectorAll('[data-slider-hit]').length > 0");
  const r = await page.evaluate<{ gx: number; gw: number; gy: number; bx: number; bw: number; bh: number }>(find);
  expect(r.bh).toBeGreaterThanOrEqual(24);
  const opacity = () => (clip(screen.id).props.transform as { opacity: number }).opacity;
  // 9 points above the groove's line, half way along: once a miss, now half opacity.
  await page.click(r.gx + r.gw / 2, r.gy - 9);
  await arrived(() => Math.abs(opacity() - 0.5) < 0.03);
  expect(opacity()).toBeCloseTo(0.5, 1);
  // Past the groove's right end, inside the box: the most there is.
  await page.click(r.bx + r.bw - 2, r.gy);
  await arrived(() => opacity() === 1);
  expect(opacity()).toBe(1);
  while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  await select([]);
});

test.skipIf(skip)("a clip dragged below the lowest track goes onto a new track there, its linked clips staying on theirs, one undo step", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await select([]);
  await run("timeline.zoom", { to: "fit" });
  await Bun.sleep(300);
  const tracks = () => ui.core.doc(ui.handle).tracks;
  const count = tracks().length;
  const low = tracks()[0]!.clips[0]!;
  const others = clips().filter((c) => c.linkId && c.linkId === low.linkId && c.id !== low.id).map((c) => [c.id, tracks().findIndex((t) => t.clips.some((k) => k.id === c.id))] as const);
  const [x, y] = await timelineClipCentre(low.id);
  const { h } = await timelinePlaces(low.id);
  await page.drag([x, y], [x, y + h * 1.4]);
  await arrived(() => tracks().length === count + 1);
  expect(tracks().length).toBe(count + 1);
  expect(tracks()[0]!.clips.map((c) => c.id)).toEqual([low.id]);
  // Its linked clips kept their tracks, now one higher with the new one under them.
  for (const [id, i] of others) expect(tracks()[i + 1]!.clips.some((c) => c.id === id)).toBe(true);
  expect((await ui.core.history(ui.handle)).undo.length - steps).toBe(1);
  await ui.core.undo(ui.handle);
  expect(tracks().length).toBe(count);
  expect(tracks()[0]!.clips.some((c) => c.id === low.id)).toBe(true);
});

test.skipIf(skip)("an effect picked in the command palette opens its properties with the caret in its first input; Tab and ⇧Tab go through its inputs; Esc gives the keys back", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await select([screen.id]);
  const before = clip(screen.id).effects.length;
  await page.key("k", "KeyK", ["meta"]);
  await page.until("!!document.querySelector('[data-palette]')");
  await type("Drop Shadow");
  await page.until("!!document.querySelector('[data-entry=\"effect:drop-shadow\"]')");
  await page.key("Enter", "Enter");
  await arrived(() => clip(screen.id).effects.length > before);
  const fx = clip(screen.id).effects.at(-1)!;
  expect(fx.type).toBe("drop-shadow");
  const inEffect = `document.activeElement?.closest('[data-effect]')?.dataset.effect === ${JSON.stringify(fx.id)}`;
  await page.until(inEffect);
  expect((await session()).inspector).toBe("effects");
  expect(await page.evaluate<string>("document.activeElement.tagName")).toBe("INPUT");
  // Tab goes to the next input, ⇧Tab back to the first.
  const at = () => page.evaluate<number>("(() => { const all = [...document.querySelector('[data-effect=\"" + fx.id + "\"]').querySelectorAll('[data-input], input, select, textarea, button[role=checkbox]')].filter((e) => !e.closest('[data-fold-head]')); return all.indexOf(document.activeElement); })()");
  expect(await at()).toBe(0);
  await page.key("Tab", "Tab");
  await page.until(`(${inEffect}) && document.activeElement.tagName === 'INPUT'`);
  expect(await at()).toBe(1);
  await page.key("Tab", "Tab", ["shift"]);
  await page.until(`(${inEffect})`);
  expect(await at()).toBe(0);
  // Esc: out of the panel, the clip still selected.
  await page.key("Escape", "Escape");
  await page.until("!document.activeElement?.closest('[data-effect]')");
  expect((await session()).selection).toContain(screen.id);
  while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  await select([]);
}, 15_000);

test.skipIf(skip)("an effect comes off by keyboard: ⌘⌫ in its section (even typing in a value), ⌫ on its tick box, or Remove … in the palette; the clip stays, one undo step each", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const shadows = () => clip(screen.id).effects.filter((e) => e.type === "drop-shadow");
  const add = async () => {
    await run("effect.add", { clip: screen.id, type: "drop-shadow" });
    await arrived(() => shadows().length === 1);
    return shadows()[0]!.id;
  };
  try {
    await select([screen.id]);
    await run("inspector.tab", { tab: "effects" });
    // ⌘⌫ with the caret in its first value: the effect goes, not the clip (no ripple delete).
    let id = await add();
    await page.until(`!!document.querySelector('[data-effect="${id}"] [data-input]')`);
    await page.evaluate(`document.querySelector('[data-effect="${id}"] [data-input]').focus()`);
    await page.until(`document.activeElement?.tagName === 'INPUT' && !!document.activeElement.closest('[data-effect="${id}"]')`);
    const count = clips().length;
    await page.key("Backspace", "Backspace", ["meta"]);
    await arrived(() => !shadows().length);
    expect(clips().length).toBe(count);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Remove Drop Shadow");
    // ⌫ on its tick box (not typed in): the effect, where it used to delete the clip.
    id = await add();
    await page.until(`!!document.querySelector('[data-effect="${id}"] button[role=checkbox]')`);
    await page.evaluate(`document.querySelector('[data-effect="${id}"] button[role=checkbox]').focus()`);
    await page.key("Backspace", "Backspace");
    await arrived(() => !shadows().length);
    expect(clips().length).toBe(count);
    // The palette lists the selected clip's effects to remove.
    id = await add();
    await page.key("k", "KeyK", ["meta"]);
    await page.until("!!document.querySelector('[data-palette]')");
    await type("Remove Drop");
    await page.until(`!!document.querySelector('[data-entry="remove:${id}"]')`);
    await page.key("Enter", "Enter");
    await arrived(() => !shadows().length);
    expect(clips().length).toBe(count);
    // Inside an open group too: the palette finds the clip there, as the properties do.
    const camera = clips().find((c) => c.type === "video" && c.assetId === screen.assetId)!;
    const audio = clips().find((c) => c.type === "audio" && c.assetId === screen.assetId)!;
    const group = (await run("clip.group", { clips: [camera.id, audio.id] })).results[0] as string;
    await run("group.open", { clip: group });
    await run("effect.add", { clip: camera.id, type: "drop-shadow" });
    await select([camera.id]);
    const inner = () => JSON.stringify(ui.core.doc(ui.handle)).match(/"type":"drop-shadow"/g)?.length ?? 0;
    await arrived(() => inner() === 1);
    await page.key("k", "KeyK", ["meta"]);
    await page.until("!!document.querySelector('[data-palette]')");
    await type("Remove Drop");
    await page.until(`[...document.querySelectorAll('[data-entry^="remove:"]')].length === 1`);
    await page.key("Enter", "Enter");
    await arrived(() => inner() === 0);
    await run("group.close", {});
  } finally {
    await page.evaluate("document.activeElement?.blur()");
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await select([]);
  }
}, 30_000);

test.skipIf(skip)("Tab from a colour well (where : ] puts the caret on a Highlight) goes to the next input, not to the next clip; a held ⌫ deletes once", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await run("edit.addAnnotation", { preset: "highlight", time: 1 });
    const hl = clips().find((c) => c.type === "region")!;
    await select([hl.id]);
    await run("inspector.tab", { tab: "transform" });
    await page.key(":", "Semicolon", ["shift"]);
    await page.until("!!document.querySelector('[data-leader]')");
    await page.key("]", "BracketRight");
    await page.until("document.activeElement?.getAttribute('title') === 'Color'");
    await page.key("Tab", "Tab");
    await page.until("document.activeElement?.tagName === 'INPUT' && !!document.activeElement.closest('.panel-card')");
    expect((await session()).selection).toEqual([hl.id]);
    await page.evaluate("document.activeElement?.blur()");
    // ⌫ held: its repeats delete nothing more (they'd go on to whatever is selected next).
    const count = clips().length;
    await page.evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', repeat: true, bubbles: true }))");
    await Bun.sleep(300);
    expect(clips().length).toBe(count);
  } finally {
    await page.evaluate("document.activeElement?.blur()");
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await select([]);
  }
}, 30_000);

test.skipIf(skip)("the eyedropper from a dialog: Project Settings' colour picks from the canvas without the dialog closing, the canvas undimmed, the colour landing in the dialog; Esc stops picking, not the dialog", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const before = "#123456";
  try {
    await run("project.settings.set", { background: before });
    await run("playhead.set", { time: 1 });
    await ui.core.uiOpen(ui.handle, "projectSettings");
    await page.until("!!document.querySelector('[data-project-settings]')");
    const swatch = '[data-project-settings] button[title="The canvas colour behind the media"]';
    const dropper = 'button[title="Pick a colour from the canvas"]';
    const start = async () => {
      if (!(await has(dropper))) await page.click(...(await centre(swatch)));
      await page.until(`!!document.querySelector('${dropper}')`);
      await page.click(...(await centre(dropper)));
      await page.until("!!document.querySelector('[data-picking]')");
    };
    await start();
    // The backdrop lets the click through and isn't dimmed; the dialog stays.
    expect(await page.evaluate<string>("getComputedStyle(document.querySelector('[data-picking]')).pointerEvents")).toBe("none");
    expect(await page.evaluate<string>("getComputedStyle(document.querySelector('[data-picking]')).backgroundColor")).toBe("rgba(0, 0, 0, 0)");
    // Esc: picking stops, the dialog stays open.
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-picking]')");
    expect(await has("[data-project-settings]")).toBe(true);
    // Picked off the canvas's middle: it lands in the dialog's picker as the canvas colour.
    await start();
    // A point of the canvas the dialog doesn't cover, as the user would click one they can see.
    const [cx, cy] = await page.evaluate<[number, number]>(`(() => {
      const r = document.querySelector('[data-canvas-overlay]').getBoundingClientRect();
      for (let fy = 0.1; fy < 1; fy += 0.1) for (let fx = 0.05; fx < 1; fx += 0.05) {
        const [x, y] = [r.left + r.width * fx, r.top + r.height * fy];
        const e = document.elementFromPoint(x, y);
        if (e && !e.closest('[data-modal]') && e.closest('[data-canvas-overlay]')) return [x, y];
      }
      return [0, 0];
    })()`);
    expect(cx).toBeGreaterThan(0);
    await page.click(cx, cy);
    await arrived(() => ui.core.doc(ui.handle).settings.background !== before, 10_000);
    expect(ui.core.doc(ui.handle).settings.background).not.toBe(before);
    expect(await has("[data-project-settings]")).toBe(true);
    expect(await has("[data-picking]")).toBe(false);
  } finally {
    await page.evaluate("document.querySelector('[data-modal]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  }
}, 30_000);

test.skipIf(skip)("Settings › Recording sets where a new recording goes and the cursor size recordings start at, with no camera connected too", async () => {
  try {
    await ui.core.uiOpen(ui.handle, "settings", "recording");
    await page.until("!!document.querySelector('[data-recording-place]')");
    expect(await page.evaluate<string>("document.querySelector('[data-recording-place]').value")).toBe("end");
    await page.evaluate("(() => { const s = document.querySelector('[data-recording-place]'); s.value = 'playhead'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    for (let i = 0; i < 40 && (await ui.core.settings()).recordingPlace !== "playhead"; i++) await Bun.sleep(50);
    expect((await ui.core.settings()).recordingPlace).toBe("playhead");
    await page.click(...(await centre("[data-cursor-scale] [data-input]")));
    await page.until("document.activeElement?.tagName === 'INPUT'");
    await type("300");
    await page.key("Enter", "Enter");
    for (let i = 0; i < 40 && (await ui.core.settings()).cursorScale !== 3; i++) await Bun.sleep(50);
    expect((await ui.core.settings()).cursorScale).toBe(3);
    await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()");
  } finally {
    await ui.core.setSettings({ recordingPlace: "end", cursorScale: 1 });
  }
});

test.skipIf(skip)("a take's camera has a Camera delay in its Visual tab: typed, every camera piece of the take moves against the sound, one undo step", async () => {
  const camera = clips().find((c) => c.assetId === screen.assetId && c.type === "video")!;
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await run("playhead.set", { time: ticksToSeconds(camera.start) + 1 });
    await select([camera.id]);
    await run("inspector.tab", { tab: "transform" });
    await page.until("!!document.querySelector('[data-camera-delay] [data-input]')");
    // Not on the screen.
    await select([screen.id]);
    await page.until("!document.querySelector('[data-camera-delay]')");
    await select([camera.id]);
    await page.until("!!document.querySelector('[data-camera-delay] [data-input]')");
    await page.click(...(await centre("[data-camera-delay] [data-input]")));
    await page.until("document.activeElement?.tagName === 'INPUT'");
    await type("80");
    await page.key("Enter", "Enter");
    await arrived(() => (clip(camera.id).props.media as { delay?: number }).delay === 80);
    expect(clip(camera.id).mediaStart! - camera.mediaStart!).toBe(secondsToTicks(0.08));
    expect(clip(camera.id).start).toBe(camera.start);
    expect((await ui.core.history(ui.handle)).undo.length).toBe(steps + 1);
    await page.until(`document.querySelector('[data-camera-delay] [data-input]').textContent === '80 ms'`);
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  }
  expect(clip(camera.id).mediaStart).toBe(camera.mediaStart);
});

test.skipIf(skip)("Stitch (⌥⌘I) of two pieces of a take, the second zoomed in: the stitched clip eases to the second's zoom over the half second before the join", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await run("clip.unlink", { clips: [screen.id] });
    const s = clip(screen.id);
    const mid = ticksToSeconds(s.start + s.duration / 2);
    const [second] = (await run("clip.split", { at: mid, clips: [screen.id], linked: false })).results[0] as string[];
    const scale = (clip(second!).props.transform as { scaleX: number }).scaleX;
    await run("clip.set", { clip: second!, props: { transform: { scaleX: scale * 2, scaleY: scale * 2 } } });
    await select([screen.id, second!]);
    await page.key("i", "KeyI", ["alt", "meta"]);
    await arrived(() => clips().some((c) => c.type === "stitched"));
    const stitched = clips().find((c) => c.type === "stitched")!;
    const ramp = stitched.animations.find((a) => a.to["transform.scaleX"] === scale * 2);
    expect(ramp).toBeDefined();
    expect(ticksToSeconds(ramp!.duration)).toBeCloseTo(0.5, 3);
    expect(ticksToSeconds(stitched.start + ramp!.end)).toBeCloseTo(mid, 1);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Stitch Media");
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await select([]);
  }
});

test.skipIf(skip)("a Highlight from the palette: a yellow box at half opacity; its properties give Colour, Opacity and Invert", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await select([]);
    await page.key("k", "KeyK", ["meta"]);
    await page.until("!!document.querySelector('[data-palette]')");
    await type("Highlight");
    await page.until(`!!document.querySelector('[data-entry="annotation:highlight"]')`);
    await page.click(...(await centre('[data-entry="annotation:highlight"]')));
    await arrived(() => clips().some((c) => c.type === "region" && (c.props.region as { kind: string }).kind === "highlight"));
    const hl = clips().find((c) => c.type === "region" && (c.props.region as { kind: string }).kind === "highlight")!;
    expect(hl.props.region).toMatchObject({ intensity: 0.5, invert: false, color: [1, 0.93, 0.25, 1] });
    await select([hl.id]);
    await run("inspector.tab", { tab: "region" });
    await page.until("!!document.querySelector('[data-region-invert]')");
    expect(await page.evaluate<boolean>("[...document.querySelectorAll('span')].some((s) => s.textContent === 'Opacity')")).toBe(true);
    await page.click(...(await centre("[data-region-invert]")));
    await arrived(() => (clip(hl.id).props.region as { invert: boolean }).invert);
    expect((clip(hl.id).props.region as { invert: boolean }).invert).toBe(true);
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await select([]);
  }
});

test.skipIf(skip)("a highlight's width animated: its box on the canvas follows the width at the playhead, and a resize there changes the width it animates to", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await run("edit.addAnnotation", { preset: "highlight", time: 0, duration: 5 });
    const hl = clips().find((c) => c.type === "region" && ticksToSeconds(c.start) === 0 && (c.props.region as { kind: string }).kind === "highlight")!;
    const width = (hl.props.region as { width: number }).width;
    await run("edit.addAnimation", { clip: hl.id, time: 1, duration: 1 });
    await run("clip.set", { clip: hl.id, props: { region: { width: width * 2 } }, at: 3 });
    await select([hl.id]);
    const across = async () => {
      await page.until(`!!document.querySelector('[data-handle="e"][data-clip="${hl.id}"]')`);
      return (await centre(`[data-handle="e"][data-clip="${hl.id}"]`))[0] - (await centre(`[data-handle="w"][data-clip="${hl.id}"]`))[0];
    };
    const at = async (time: number) => {
      await run("playhead.set", { time });
      await Bun.sleep(300);
      return across();
    };
    const [before, mid, after] = [await at(0.5), await at(1.5), await at(3)];
    expect(mid / before).toBeCloseTo(1.5, 1);
    expect(after / before).toBeCloseTo(2, 1);
    // The Visual tab's Size says the same.
    await run("inspector.tab", { tab: "transform" });
    await at(1.5);
    const shownWidth = `Number([...document.querySelectorAll('span')].find((s) => s.textContent === 'Width')?.nextElementSibling?.textContent)`;
    await page.until(`${shownWidth} === ${width * 1.5}`);
    // Halfway through, a resize changes the width animated to, by the drag (drawn there half as much); the start keeps its width.
    await at(1.5);
    const [ex, ey] = await centre(`[data-handle="e"][data-clip="${hl.id}"]`);
    await page.drag([ex, ey], [ex + 40, ey]);
    await Bun.sleep(300);
    const to = clip(hl.id).animations[0]!.to["region.width"] as number;
    expect(to).toBeGreaterThan(width * 2);
    expect((clip(hl.id).props.region as { width: number }).width).toBe(width);
    expect(Math.abs((await at(3)) - after - 40)).toBeLessThan(3);
    expect(Math.abs((await at(0.5)) - before)).toBeLessThan(1);
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await select([]);
  }
});

test.skipIf(skip)("an annotation's corner handle sizes its box, not its scale, and the opposite corner stays", async () => {
  await run("playhead.set", { time: 1 });
  await select([callout.id]);
  await page.until(`!!document.querySelector('[data-handle="se"][data-clip="${callout.id}"]')`);
  const before = clip(callout.id);
  const box = (c: Clip) => c.props.callout as { width: number; height: number };
  const tr = (c: Clip) => (c.props.transform ?? {}) as { x?: number; y?: number; scaleX?: number };
  const nw = (c: Clip) => [(tr(c).x ?? 0) - (box(c).width * (tr(c).scaleX ?? 1)) / 2, (tr(c).y ?? 0) + (box(c).height * (tr(c).scaleX ?? 1)) / 2];
  const [x, y] = await centre(`[data-handle="se"][data-clip="${callout.id}"]`);
  await page.drag([x, y], [x + 60, y + 30]);
  await Bun.sleep(300);
  const after = clip(callout.id);
  expect(box(after).width).toBeGreaterThan(box(before).width);
  expect(box(after).height).toBeGreaterThan(box(before).height);
  expect(tr(after).scaleX ?? 1).toBe(tr(before).scaleX ?? 1);
  const [a, b] = [nw(before), nw(after)];
  expect(Math.abs(a[0]! - b[0]!)).toBeLessThan(1);
  expect(Math.abs(a[1]! - b[1]!)).toBeLessThan(1);
  await ui.core.undo(ui.handle);
});

test.skipIf(skip)("resizing on the canvas snaps the side dragged to a recording's edge with a guide, keeping the other side; ⌃ turns it off", async () => {
  await run("playhead.set", { time: 1 });
  const handle = (clip: string, h: string) => `[data-handle="${h}"][data-clip="${clip}"]`;
  // The screen recording's right edge, where its own handle is.
  await select([screen.id]);
  await page.until(`!!document.querySelector('${handle(screen.id, "e")}')`);
  const [edge] = await centre(handle(screen.id, "e"));
  await select([callout.id]);
  await page.until(`!!document.querySelector('${handle(callout.id, "e")}')`);
  const [x0, y] = await centre(handle(callout.id, "e"));
  const [left] = await centre(handle(callout.id, "w"));
  const resize = async (from: [number, number], to: [number, number], mods?: ("ctrl")[]) => {
    await page.down(...from, mods);
    for (let i = 1; i <= 8; i++) {
      await page.move(from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8, mods);
      await Bun.sleep(16);
    }
    const guide = await page.evaluate<boolean>("[...document.querySelectorAll('[data-canvas-overlay] svg line')].length > 0");
    await page.up(...to, mods);
    await Bun.sleep(300);
    return guide;
  };
  // Three points short of the recording's edge, it lands on it; the left side stays.
  expect(await resize([x0, y], [edge - 3, y])).toBe(true);
  expect((await centre(handle(callout.id, "e")))[0]).toBeCloseTo(edge, 0);
  expect((await centre(handle(callout.id, "w")))[0]).toBeCloseTo(left, 0);
  await ui.core.undo(ui.handle);
  await page.until(`Math.abs(document.querySelector('${handle(callout.id, "e")}').getBoundingClientRect().x + document.querySelector('${handle(callout.id, "e")}').getBoundingClientRect().width / 2 - ${x0}) < 1`);
  // With ⌃ it goes where the pointer does.
  await resize([x0, y], [edge - 3, y], ["ctrl"]);
  expect((await centre(handle(callout.id, "e")))[0]).toBeCloseTo(edge - 3, 0);
  await ui.core.undo(ui.handle);
  await select([]);
});

test.skipIf(skip)("moving a clip on the canvas with Shift held keeps it to the axis it has gone further along; let go of Shift and it moves freely again", async () => {
  await run("playhead.set", { time: 1 });
  const handle = (h: string) => `[data-handle="${h}"][data-clip="${callout.id}"]`;
  await select([callout.id]);
  await page.until(`!!document.querySelector('${handle("e")}')`);
  const [[ex, y], [wx]] = [await centre(handle("e")), await centre(handle("w"))];
  const from: [number, number] = [(ex + wx) / 2, y];
  const at = () => {
    const c = ui.core.doc(ui.handle).tracks.flatMap((t) => t.clips).find((c) => c.id === callout.id)!;
    const t = (c.props.transform ?? {}) as { x?: number; y?: number };
    return { x: t.x ?? 0, y: t.y ?? 0 };
  };
  const start = at();
  const drag = async (path: [number, number][], shift: boolean[]) => {
    await page.down(...from);
    for (let i = 0; i < path.length; i++) {
      await page.move(from[0] + path[i]![0], from[1] + path[i]![1], shift[i] ? ["shift"] : undefined);
      await Bun.sleep(16);
    }
    await page.up(from[0] + path.at(-1)![0], from[1] + path.at(-1)![1], shift.at(-1) ? ["shift"] : undefined);
    await Bun.sleep(300);
  };
  // Mostly sideways with Shift: it slides across only.
  await drag([[10, 3], [30, 8], [60, 20]], [true, true, true]);
  expect(at().y).toBe(start.y);
  expect(at().x).not.toBe(start.x);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Move");
  await ui.core.undo(ui.handle);
  // Mostly up with Shift: it moves up only.
  await drag([[3, -10], [8, -30], [15, -50]], [true, true, true]);
  expect(at().x).toBe(start.x);
  expect(at().y).not.toBe(start.y);
  await ui.core.undo(ui.handle);
  // Shift let go before the end: both axes move.
  await drag([[10, 3], [30, 8], [60, 20]], [true, true, false]);
  expect(at().x).not.toBe(start.x);
  expect(at().y).not.toBe(start.y);
  await ui.core.undo(ui.handle);
  await select([]);
});

test.skipIf(skip)("a video's Media Bin tile shows its proxy being made, then a P badge; deleting the proxy removes the badge and its files", async () => {
  // A fresh copy has no cached proxy, so making it is real work.
  const copy = join(dir, `like-${Date.now()}.mp4`);
  copyFileSync(join(FIXTURES, "video.mp4"), copy);
  const { assets } = await ui.core.import(ui.handle, [copy]);
  const tile = `[data-asset="${assets[0]}"]`;
  await run("panel.show", { tool: "media" });
  ui.core.attachView(ui.handle, { offscreen: { width: 320, height: 180 } }, { silent: true, proxies: true });
  await page.until(`!!document.querySelector('${tile} [data-proxy-progress]')`, 10000);
  expect(await page.evaluate<string>(`document.querySelector('[data-preparing]')?.textContent ?? ''`)).toMatch(/^Preparing media for scrubbing \d+ of \d+$/);
  await page.until(`!!document.querySelector('${tile} [data-proxy]')`, 60000);
  ui.core.detachView(ui.handle);
  const proxy = ui.core.derived<{ streams: Record<number, { path: string }> }>(ui.handle, assets[0]!, "proxy")!;
  expect(existsSync(proxy.streams[0]!.path)).toBe(true);
  expect(await ui.core.forget(ui.handle, "proxy", assets[0]!)).toBe(true);
  await page.until(`!document.querySelector('${tile} [data-proxy]')`, 5000);
  expect(existsSync(proxy.streams[0]!.path)).toBe(false);
  await ui.core.undo(ui.handle);
}, 90000);

test.skipIf(skip)("a stitched clip has a thumbnail: what its first frame shows", async () => {
  const s = clip(screen.id);
  const at = (s.start + s.duration / 2) / 705_600_000;
  await run("clip.split", { at, clips: [s.id], linked: false });
  const pieces = ui.core.doc(ui.handle).tracks.flatMap((t) => t.clips).filter((c) => c.assetId === s.assetId && c.type === s.type);
  const r = (await run("clip.stitch", { clips: pieces.map((c) => c.id) })) as { result?: unknown };
  const stitched = ui.core.doc(ui.handle).tracks.flatMap((t) => t.clips).find((c) => c.type === "stitched")!;
  expect(stitched, JSON.stringify(r)).toBeDefined();
  const png = await ui.core.thumbnail(ui.handle, stitched.id, 40);
  expect(png?.length ?? 0).toBeGreaterThan(100);
  await ui.core.undo(ui.handle);
  await ui.core.undo(ui.handle);
});

test.skipIf(skip)("an audio file in the Media Bin shows its waveform", async () => {
  const copy = join(dir, `voice-${Date.now()}.m4a`);
  copyFileSync(join(FIXTURES, "audio.m4a"), copy);
  const { assets } = await ui.core.import(ui.handle, [copy]);
  await run("panel.show", { tool: "media" });
  ui.core.attachView(ui.handle, { offscreen: { width: 320, height: 180 } }, { silent: true, proxies: true });
  await page.until(`!!document.querySelector('[data-asset="${assets[0]}"] [data-waveform]')`, 60000);
  ui.core.detachView(ui.handle);
  await ui.core.undo(ui.handle);
}, 90000);

test.skipIf(skip)("importing shows a placeholder tile while a file is read and a dismissable panel of each file's stage until it is ready; an agent's failed import goes by itself", async () => {
  await run("panel.show", { tool: "media" });
  // While read, before its media exist: a placeholder tile, and the file Reading in the panel.
  ui.send("importing", { id: "import-test", files: ["/somewhere/Big Take.mov"], state: "reading" });
  await page.until("!!document.querySelector('[data-import-progress]')");
  await page.evaluate("document.querySelector('[data-toast] button[title=Dismiss]').click()");
  ui.send("importing", { id: "import-test", files: ["/somewhere/Big Take.mov"], state: "failed", error: "" });
  ui.send("importing", { id: "import-shown", files: ["/somewhere/Big Take.mov"], state: "reading" });
  await page.until(`!!document.querySelector('[data-pending-media="Big Take.mov"]')`);
  await page.until(`document.querySelector('[data-import-row="Big Take.mov"]')?.dataset.importStage === 'Reading'`);
  expect(await page.evaluate<string>("document.querySelector('[data-toast]').textContent")).toContain("Importing 1 file");
  ui.send("importing", { id: "import-shown", files: ["/somewhere/Big Take.mov"], state: "failed", error: "no feature imports .mov" });
  await page.until(`document.querySelector('[data-import-row="Big Take.mov"]')?.dataset.importStage === 'Failed'`);
  expect(await has('[data-pending-media]')).toBe(false);
  await page.evaluate("document.querySelector('[data-toast] button[title=Dismiss]').click()");
  await page.until("!document.querySelector('[data-import-progress]')");
  // Dismissed while still read: its tile stays until it is, and the panel doesn't come back when it is.
  ui.send("importing", { id: "import-hidden", files: ["/somewhere/Other.mov"], state: "reading" });
  await page.until("!!document.querySelector('[data-import-progress]')");
  await page.evaluate("document.querySelector('[data-toast] button[title=Dismiss]').click()");
  await page.until("!document.querySelector('[data-import-progress]')");
  expect(await has('[data-pending-media="Other.mov"]')).toBe(true);
  ui.send("importing", { id: "import-hidden", files: ["/somewhere/Other.mov"], state: "failed", error: "no" });
  await page.until("!document.querySelector('[data-pending-media]')");
  await Bun.sleep(200);
  expect(await has('[data-import-progress]')).toBe(false);

  // An agent's failed import is its own to retry: it goes by itself.
  ui.send("importing", { id: "import-agent", files: ["/somewhere/Label.png"], state: "reading", agent: true });
  ui.send("importing", { id: "import-agent", files: ["/somewhere/Label.png"], state: "failed", error: 'it would overlap media on "Labels"', agent: true });
  await page.until(`document.querySelector('[data-import-row="Label.png"]')?.dataset.importStage === 'Failed'`);
  await page.until("!document.querySelector('[data-import-progress]')", 6000);

  // A real one: its row follows the media until it is ready, then the panel says so.
  const copy = join(dir, `import-voice-${Date.now()}.m4a`);
  copyFileSync(join(FIXTURES, "audio.m4a"), copy);
  const r = await ui.core.import(ui.handle, [copy]);
  for (const j of r.jobs) await ui.core.cancelJob(j).catch(() => {});
  await page.until(`!!document.querySelector('[data-import-progress] [data-import-stage]')`);
  await page.until(`[...document.querySelectorAll('[data-import-row]')].some((e) => e.dataset.importStage === 'Ready')`, 30000);
  expect(await page.evaluate<string>("document.querySelector('[data-toast]').textContent")).toContain("Imported 1 file");
  // A transcript that failed says so, rather than Ready, and the panel stays.
  ui.send("media", { jobFailed: { [r.assets[0]!]: "Transcribing failed: the model is missing" } });
  await page.until(`[...document.querySelectorAll('[data-import-row]')].some((e) => e.dataset.importStage === 'Failed' && e.textContent.includes('the model is missing'))`);
  expect(await page.evaluate<string>("document.querySelector('[data-toast]').textContent")).toContain("not all of it");
  await page.evaluate("document.querySelector('[data-toast] button[title=Dismiss]').click()");
  await page.until("!document.querySelector('[data-import-progress]')");
  await ui.core.undo(ui.handle);
}, 60_000);

test.skipIf(skip)("Settings choose which media get proxies on their own (the rest wait for Create Proxy Video) and how quietly they are built", async () => {
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet" });
  await page.until(`!!document.querySelector('[data-auto-proxy]')`);
  await page.evaluate(`[...document.querySelectorAll('[data-auto-proxy] button')].find((b) => b.textContent.includes('Video files')).click()`);
  await arrived(() => ui.menus.at(-1) === `setAppSettings:${JSON.stringify({ autoProxy: { recording: true, video: false } })}`);
  expect(ui.menus.at(-1)).toBe(`setAppSettings:${JSON.stringify({ autoProxy: { recording: true, video: false } })}`);
  await page.evaluate(`(() => { const el = document.querySelector('[data-proxy-mode]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, 'fast'); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await arrived(() => ui.menus.at(-1) === `setAppSettings:${JSON.stringify({ proxyMode: "fast" })}`);
  expect(ui.menus.at(-1)).toBe(`setAppSettings:${JSON.stringify({ proxyMode: "fast" })}`);
  await page.key("Escape", "Escape");
  // Core follows it: no proxy is started for a video file.
  const copy = join(dir, `like-${Date.now()}.mp4`);
  copyFileSync(join(FIXTURES, "video.mp4"), copy);
  const { assets } = await ui.core.import(ui.handle, [copy]);
  ui.core.attachView(ui.handle, { offscreen: { width: 320, height: 180 } }, { silent: true, proxies: true });
  await Bun.sleep(1500);
  expect((await ui.core.jobs()).some((j) => j.kind === "proxy" && j.asset === assets[0])).toBe(false);
  ui.core.detachView(ui.handle);
  await ui.core.setSettings({ autoProxy: { recording: true, video: true }, proxyMode: "quiet" });
  await ui.core.undo(ui.handle);
}, 30000);

test.skipIf(skip)("a dialog is cut out of the native canvas with its rounded corners, not as a rectangle", async () => {
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet" });
  await page.until("!!document.querySelector('[tabindex=\"-1\"] .ot-mask')");
  // Whether a point is cut out: inside any masked element's rectangle, as the native view takes them.
  const cut = await page.evaluate<boolean[]>(`(() => {
    const sheet = document.querySelector('[tabindex="-1"] .ot-mask').closest('[tabindex="-1"]').getBoundingClientRect();
    const rects = [...document.querySelectorAll('.ot-mask')].map((m) => m.getBoundingClientRect());
    const inside = (x, y) => rects.some((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom);
    const { left: l, top: t, right: r, bottom: b } = sheet;
    return [inside(l + 1, t + 1), inside(r - 1, b - 1), inside(l + 14, t + 0.5), inside(l + 0.5, t + 14), inside((l + r) / 2, (t + b) / 2), inside(l + 0.5, (t + b) / 2)];
  })()`);
  // Corners left to the canvas; the edges (border included), the middle and the curve's start cut out.
  expect(cut).toEqual([false, false, true, true, true, true]);
  await page.key("Escape", "Escape");
});

test.skipIf(skip)("Settings > General shows the space proxies use, and Delete All Proxy Videos deletes every one", async () => {
  // Its own cache, so the user's proxies are never touched.
  const cacheDir = join(dir, "cache");
  const core = new LocalCore({ cacheDir });
  const path = join(dir, "proxies.beproj");
  const h = await core.create({ path });
  const copy = join(dir, `like-${Date.now()}.mp4`);
  copyFileSync(join(FIXTURES, "video.mp4"), copy);
  const { assets } = await core.import(h, [copy]);
  await core.close(h);
  const other = await serveUi(path, { cacheDir });
  const p = await openPage(other.url);
  try {
    const tile = `[data-asset="${assets[0]}"]`;
    await other.core.run(other.handle, "panel.show", { tool: "media" });
    other.core.attachView(other.handle, { offscreen: { width: 320, height: 180 } }, { silent: true, proxies: true });
    await p.until(`!!document.querySelector('${tile} [data-proxy]')`, 60000);
    const used = await other.core.analysisSize("proxy");
    expect(used).toBeGreaterThan(0);
    other.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet" });
    await p.until(`/\\d+ [KMG]B used/.test(document.querySelector('[data-proxy-space]')?.textContent ?? '')`);
    await p.evaluate(`[...document.querySelectorAll('[data-proxy-space] button')].find((b) => b.textContent === 'Delete All Proxy Videos').click()`);
    await p.until(`(document.querySelector('[data-proxy-space]')?.textContent ?? '').includes('No proxy videos')`, 10000);
    await p.until(`!document.querySelector('${tile} [data-proxy]')`, 5000);
    expect(existsSync(join(cacheDir, "proxies"))).toBe(false);
    expect(other.core.derived(other.handle, assets[0]!, "proxy")).toBeUndefined();
  } finally {
    p.close();
    await other.close();
  }
}, 90000);

test.skipIf(skip)("moved media shows Missing on its Media Bin tile and builds no proxy; Locate Media finds it, one undo step", async () => {
  const like = join(FIXTURES, "video.mp4");
  const copy = join(dir, `moved-${Date.now()}.mp4`);
  copyFileSync(like, copy);
  const { assets } = await ui.core.import(ui.handle, [copy]);
  const tile = `[data-asset="${assets[0]}"]`;
  await run("panel.show", { tool: "media" });
  const moved = join(dir, `moved-elsewhere-${Date.now()}.mp4`);
  renameSync(copy, moved);
  await ui.checkMissing();
  await page.until(`!!document.querySelector('${tile} [data-missing]')`);
  expect(await ui.core.missing(ui.handle)).toEqual([assets[0]!]);
  await expect(ui.core.analyze(ui.handle, "proxy", assets[0]!)).rejects.toThrow(/is missing/);
  // Another file isn't taken for it.
  const other = join(dir, `voice-${Date.now()}.m4a`);
  copyFileSync(join(FIXTURES, "audio.m4a"), other);
  await expect(ui.core.relink(ui.handle, assets[0]!, other)).rejects.toThrow(/same kind/);
  await ui.core.relink(ui.handle, assets[0]!, moved);
  await page.until(`!document.querySelector('${tile} [data-missing]')`);
  expect(ui.core.doc(ui.handle).assets[assets[0]!]!.path).toBe(moved);
  await ui.core.undo(ui.handle);
  expect(ui.core.doc(ui.handle).assets[assets[0]!]!.path).toBe(copy);
  await ui.core.undo(ui.handle);
}, 30000);

test.skipIf(skip)("⌘S confirms the project is saved automatically for a moment, with no dialog; otherwise the title bar says nothing", async () => {
  expect(await has("[data-saved]")).toBe(false);
  await page.key("s", "KeyS", ["meta"]);
  await page.until(`(document.querySelector('[data-saved]')?.textContent ?? '').startsWith('✓')`, 1000);
  expect(await has("[role=dialog]")).toBe(false);
  await page.until(`!document.querySelector('[data-saved]')`, 3000);
});

test.skipIf(skip)("every track's header has mute, lock and eye: mute and lock toggle the track", async () => {
  const height = (await session()).timeline.trackHeight;
  await run("timeline.trackHeight", { height: 50 });
  await Bun.sleep(200);
  const box = await page.evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y }; })()`);
  const [lx, ly] = headerIcons(0, 50, headerWidth(ui.core.doc(ui.handle).tracks)).lock;
  const top = () => ui.core.doc(ui.handle).tracks.at(-1)!;
  expect(top().locked ?? false).toBe(false);
  await page.click(box.x + lx, box.y + ly);
  await Bun.sleep(200);
  expect(top().locked).toBe(true);
  await page.click(box.x + lx, box.y + ly);
  await Bun.sleep(200);
  expect(top().locked ?? false).toBe(false);
  const [mx, my] = headerIcons(0, 50, headerWidth(ui.core.doc(ui.handle).tracks)).mute;
  await page.click(box.x + mx, box.y + my);
  await Bun.sleep(200);
  expect(top().muted).toBe(true);
  await ui.core.undo(ui.handle);
  expect(top().muted ?? false).toBe(false);
  await run("timeline.trackHeight", { height });
});

test.skipIf(skip)("⌥⇧L and ⌥⇧M lock and mute the selected clip's track, one undo step each, else the header clicked last; a locked track's clips can't then be picked", async () => {
  const s = clip(screen.id);
  const trackOf = () => ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === s.id))!;
  await select([s.id]);
  await Bun.sleep(100);
  const undo = (await ui.core.history(ui.handle)).undo.length;
  await page.key("L", "KeyL", ["alt", "shift"]);
  await Bun.sleep(200);
  try {
    expect(trackOf().locked).toBe(true);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Lock Track");
    expect((await ui.core.history(ui.handle)).undo.length - undo).toBe(1);
    await run("selection.clear");
    const [a, b] = [ticksToSeconds(s.start), ticksToSeconds(s.start + s.duration)];
    await run("timeline.view", { start: Math.max(0, a - 2), end: b + 2 });
    await Bun.sleep(300);
    const { y, h, xAt, box } = await timelinePlaces(s.id);
    await page.click(box.x + xAt((a + b) / 2), box.y + y + h / 2);
    await Bun.sleep(200);
    expect((await session()).selection).not.toContain(s.id);
    // Nothing selected: the keys act on the track whose header was clicked, here off its icons.
    await page.click(box.x + 8, box.y + y + h / 2);
    await Bun.sleep(200);
    expect((await session()).track).toBe(trackOf().id);
    await page.key("L", "KeyL", ["alt", "shift"]);
    await Bun.sleep(200);
    expect(trackOf().locked).toBe(false);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Unlock Track");
    await select([s.id]);
    await page.key("M", "KeyM", ["alt", "shift"]);
    await Bun.sleep(200);
    expect(trackOf().muted).toBe(true);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Mute Track");
    await page.key("M", "KeyM", ["alt", "shift"]);
    await Bun.sleep(200);
    expect(trackOf().muted).toBe(false);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Unmute Track");
  } finally {
    await run("track.set", { track: trackOf().id, locked: false, muted: false });
    await run("selection.clear");
  }
});

test.skipIf(skip)("a colour label (Add Color Label) draws a stripe along the top of the selected clips, keeping their kind's colour; Default removes it; one undo step", async () => {
  await select([screen.id]);
  await run("timeline.view", { start: 0, end: 20 });
  await Bun.sleep(200);
  const box = await timelinePlaces(screen.id);
  const x = box.xAt(10);
  const pixel = (dy: number) => page.evaluate<string>(timelinePixel(x, box.y + dy));
  const body = await pixel(box.h - 4);
  await run("edit.label", { color: "red" });
  expect((clip(screen.id).props.label as { color: string }).color).toBe("red");
  await page.until(`(([r, g, b]) => r > 200 && g < 120 && b < 120)(${timelinePixel(x, box.y + 3)}.split(',').map(Number))`);
  // Below the stripe, the clip is still its kind's colour.
  expect(await pixel(box.h - 4)).toEqual(body);
  await page.screenshot(join(dir, "label.png"));
  await run("edit.label", { color: null });
  expect((clip(screen.id).props.label as { color: string | null }).color).toBe(null);
  await ui.core.undo(ui.handle);
  await ui.core.undo(ui.handle);
  expect(clip(screen.id).props.label).toBeUndefined();
  await select([]);
  await expect(run("edit.label", { color: "blue" })).rejects.toThrow("select clips first");
});

test.skipIf(skip)("a clip being dragged is drawn where it would land with its waveform, so it can be lined up by eye", async () => {
  await select([]);
  const voice = clips().find((c) => c.type === "audio" && c.assetId)!;
  const job = await ui.core.analyze(ui.handle, "waveform", voice.assetId!);
  for (let j = await ui.core.job(job.id); j.state === "running"; j = await ui.core.job(job.id)) await Bun.sleep(100);
  const [a, b] = [ticksToSeconds(voice.start), ticksToSeconds(voice.start + voice.duration)];
  await run("timeline.view", { start: Math.max(0, a - 1), end: b + (b - a) + 1 });
  await page.until(`!!document.querySelector('canvas[data-timeline]')`);
  await Bun.sleep(500);
  const { y, h, xAt, box } = await timelinePlaces(voice.id);
  const by = (xAt(b) - xAt(a)) * 0.6;
  const bars = (from: number, to: number) =>
    `new Set((() => { const c = document.querySelector('canvas[data-timeline]'); const k = c.width / c.getBoundingClientRect().width; const out = []; for (let x = ${from}; x < ${to}; x += 1) out.push([...c.getContext('2d').getImageData(Math.round(x * k), Math.round(${y + h - 4} * k), 1, 1).data].slice(0, 3).join()); return out; })()).size`;
  await page.until(`${bars(xAt(a) + 6, xAt(b) - 6)} > 1`, 60000);
  const [x0, y0] = [box.x + (xAt(a) + xAt(b)) / 2, box.y + y + h / 2];
  await page.down(x0, y0);
  for (let i = 1; i <= 10; i++) await page.move(x0 + (by * i) / 10, y0);
  await Bun.sleep(300);
  // Past the clip's own end only the dragged one is drawn: bars of its waveform, not one flat fill.
  const colours = await page.evaluate<number>(bars(xAt(b) + 6, xAt(b) + by - 6));
  await page.up(x0 + by, y0);
  await Bun.sleep(300);
  expect(colours).toBeGreaterThan(1);
  await ui.core.undo(ui.handle);

  // Its waveform is drawn at the volume it has where it is in the clip: faded in over its first half, short there.
  // Rows below the name with bars in them: each bar is 1.5 points wide every 2, so a row through bars alternates.
  const tall = (from: number) =>
    page.evaluate<number>(`(() => { const c = document.querySelector('canvas[data-timeline]'); const k = c.width / c.getBoundingClientRect().width; const ctx = c.getContext('2d'); let n = 0; for (let yy = ${y + 22}; yy < ${y + h - 2}; yy++) { const row = ctx.getImageData(Math.round(${from} * k), Math.round(yy * k), Math.round(40 * k), 1).data; let changes = 0; for (let p = 4; p < row.length; p += 4) if (row[p] !== row[p - 4] || row[p + 1] !== row[p - 3]) changes++; if (changes > 6) n++; } return n; })()`);
  await run("edit.fade", { kind: "in", duration: (b - a) / 2, clip: voice.id });
  await Bun.sleep(400);
  // Past its own end, so nothing of the clip where it was shows through.
  const far = (xAt(b) - xAt(a)) * 1.1;
  await page.down(x0, y0);
  for (let i = 1; i <= 10; i++) await page.move(x0 + (far * i) / 10, y0);
  await Bun.sleep(300);
  const early = await tall(xAt(a) + far + (xAt(b) - xAt(a)) * 0.08);
  const late = await tall(xAt(a) + far + (xAt(b) - xAt(a)) * 0.8);
  await page.up(x0 + far, y0);
  await Bun.sleep(300);
  expect(early).toBeLessThan(late * 0.6);
  await ui.core.undo(ui.handle);
  await ui.core.undo(ui.handle);
  await run("timeline.zoom", { to: "fit" });
}, 90_000);

test.skipIf(skip)("a clip dropped after a drag stays where it was dropped while the move is applied, never back where it was for a frame", async () => {
  await select([]);
  await run("timeline.view", { start: 0, end: 20 });
  await Bun.sleep(200);
  const c = clip(callout.id);
  const { y, h, xAt, box } = await timelinePlaces(callout.id);
  const start = ticksToSeconds(c.start);
  const end = ticksToSeconds(c.start + c.duration);
  // A point of the clip's body clear of its name and badges, and where it is dragged to (past its end).
  const [ox, oy] = [xAt(end - 0.6), y + h - 6];
  const by = end - start + 2;
  // Every frame from the release on: whether that point is the clip's colour (it fades while dragged).
  const sample = timelinePixel(ox, oy);
  const body = await page.evaluate<string>(sample);
  ui.faults.runDelay = 60;
  try {
    await page.down(box.x + ox, box.y + oy);
    for (let i = 1; i <= 10; i++) {
      await page.move(box.x + xAt(end - 0.6 + (by * i) / 10), box.y + oy);
      await Bun.sleep(16);
    }
    await page.evaluate(`window.__frames = []; (function tick() { window.__frames.push(${sample}); if (window.__frames.length < 40) requestAnimationFrame(tick); })()`);
    await page.up(box.x + xAt(end - 0.6 + by), box.y + oy);
    await arrived(() => ticksToSeconds(clip(callout.id).start) > start + 1);
    await page.until("window.__frames.length >= 40");
  } finally {
    ui.faults.runDelay = 0;
  }
  const frames = await page.evaluate<string[]>("window.__frames");
  expect(ticksToSeconds(clip(callout.id).start)).toBeCloseTo(start + by, 1);
  // Before: faded while dragged. After the release it must never be drawn there in full again.
  expect(frames.filter((f) => f === body).length).toBe(0);
  await ui.core.undo(ui.handle);
});

test.skipIf(skip)("trimming a clip's end, its fx badge rides the edge being dragged, not where the end was", async () => {
  await select([]);
  await run("effect.add", { clip: screen.id, type: "drop-shadow" });
  const doc = ui.core.doc(ui.handle);
  const c = doc.tracks.flatMap((t) => t.clips).find((k) => k.id === screen.id)!;
  const end = ticksToSeconds(c.start + c.duration);
  await run("timeline.view", { start: Math.max(0, end - 8), end: end + 2 });
  // Past the badge's flash for a new effect.
  await Bun.sleep(1800);
  const s = await session();
  const header = headerWidth(doc.tracks);
  const box = await page.evaluate<{ x: number; y: number; w: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; })()`);
  const row = doc.tracks.length - 1 - doc.tracks.findIndex((t) => t.clips.some((k) => k.id === screen.id));
  const xAt = (t: number) => header + ((t - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const top = clipBox(row, s.timeline.trackHeight).y;
  // The badge's left part, clear of its "fx": 6 px in from the edge, 20 wide, 14 high, 4 down.
  const yellow = async (right: number) => {
    const [r, g, b] = await page.evaluate<number[]>(`(() => { const c = document.querySelector('canvas[data-timeline]'); const k = c.width / c.getBoundingClientRect().width; return [...c.getContext('2d').getImageData(Math.round(${right - 6 - 17} * k), Math.round(${top + 4 + 3} * k), 1, 1).data]; })()`);
    return r! > 200 && g! > 160 && b! < 120;
  };
  expect(await yellow(xAt(end))).toBe(true);
  const y = box.y + top + s.timeline.trackHeight / 2;
  const to = end - 3;
  await page.down(box.x + xAt(end) - 2, y);
  await page.move(box.x + xAt(end - 1.5), y);
  await page.move(box.x + xAt(to) - 2, y);
  await Bun.sleep(200);
  expect([await yellow(xAt(to)), await yellow(xAt(end))]).toEqual([true, false]);
  await page.key("Escape", "Escape");
  await page.up(box.x + xAt(to) - 2, y);
  await Bun.sleep(200);
  expect(ticksToSeconds(ui.core.doc(ui.handle).tracks.flatMap((t) => t.clips).find((k) => k.id === screen.id)!.duration)).toBeCloseTo(ticksToSeconds(c.duration), 3);
  await ui.core.undo(ui.handle);
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("a clip's edge dragged past where its media ends stops there while dragging, not only once dropped", async () => {
  await select([]);
  await run("effect.add", { clip: screen.id, type: "drop-shadow" });
  const doc = ui.core.doc(ui.handle);
  const c = doc.tracks.flatMap((t) => t.clips).find((k) => k.id === screen.id)!;
  const track = doc.tracks.find((t) => t.clips.includes(c))!;
  const end = ticksToSeconds(c.start + c.duration);
  const media = ticksToSeconds(mediaBounds(doc, c, false)[1]);
  expect(media).toBeLessThanOrEqual(ticksToSeconds(trimBounds(track, c)[1]));
  // Shortened first, so there is media left past its end to drag over, then past it.
  await run("clip.trim", { clip: c.id, end: end - 4 });
  const short = end - 4;
  await run("timeline.view", { start: Math.max(0, media - 10), end: media + 4 });
  await Bun.sleep(1800);
  const s = await session();
  const header = headerWidth(doc.tracks);
  const box = await page.evaluate<{ x: number; y: number; w: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; })()`);
  const row = doc.tracks.length - 1 - doc.tracks.findIndex((t) => t.clips.some((k) => k.id === screen.id));
  const xAt = (t: number) => header + ((t - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const top = clipBox(row, s.timeline.trackHeight).y;
  const yellow = async (right: number) => {
    const [r, g, b] = await page.evaluate<number[]>(`(() => { const c = document.querySelector('canvas[data-timeline]'); const k = c.width / c.getBoundingClientRect().width; return [...c.getContext('2d').getImageData(Math.round(${right - 6 - 17} * k), Math.round(${top + 4 + 3} * k), 1, 1).data]; })()`);
    return r! > 200 && g! > 160 && b! < 120;
  };
  const y = box.y + top + s.timeline.trackHeight / 2;
  await page.down(box.x + xAt(short) - 2, y);
  await page.move(box.x + xAt(short + 1), y);
  await page.move(box.x + xAt(media + 2.5), y);
  await Bun.sleep(200);
  // The badge rides the edge: at the media's end, not where the pointer is.
  expect([await yellow(xAt(media)), await yellow(xAt(media + 2.5))]).toEqual([true, false]);
  await page.up(box.x + xAt(media + 2.5), y);
  await arrived(() => Math.abs(ticksToSeconds(clip(screen.id).start + clip(screen.id).duration) - media) < 0.05);
  await ui.core.undo(ui.handle);
  await ui.core.undo(ui.handle);
  await ui.core.undo(ui.handle);
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("an easing picked on an animation is the one new animations take, until another is picked", async () => {
  await select([screen.id]);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const added = async (at: number) => {
    await run("playhead.set", { time: at });
    await run("edit.addAnimation", {});
    return clip(screen.id).animations.at(-1)!;
  };
  const pick = async (easing: string) => {
    await page.until("!!document.querySelector('[data-animation-easing]')");
    await page.evaluate(`(() => { const s = document.querySelector('[data-animation-easing]'); s.value = '${easing}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await arrived(() => clip(screen.id).animations.at(-1)!.easing === easing);
    await arrived(() => ui.menus.includes(`setPreference:animationEasing=${easing}`));
  };
  await run("inspector.tab", { tab: "transform" });
  expect((await added(2)).easing).toBe("easeInOut");
  await pick("linear");
  const next = await added(5);
  expect(next.easing).toBe("linear");
  expect((await ui.core.preferences()).find((p) => p.id === "animationEasing")?.value).toBe("linear");
  await pick("easeInOut");
  expect((await added(8)).easing).toBe("easeInOut");
  expect(await page.evaluate<string>("[...document.querySelector('[data-animation-easing]').options].map((o) => o.value).join()")).toBe(EASINGS.map((e) => e.id).join());
  await pick("backOut");
  const back = await added(11);
  expect(back.easing).toBe("backOut");
  // Overshoot passes its target before it settles there.
  expect(ease(back.easing, 0.7)).toBeGreaterThan(1);
  expect(ease(back.easing, 1)).toBeCloseTo(1, 9);
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await ui.core.setPreference("animationEasing", "easeInOut");
}, 30_000);

test.skipIf(skip)("an animation is drawn as two diamonds joined by a band; the diamond clicked turns red", async () => {
  await select([screen.id]);
  await run("playhead.set", { time: 4 });
  await run("edit.addAnimation", {});
  // The playhead's line would cover the diamond.
  await run("playhead.set", { time: 9 });
  await run("timeline.view", { start: 0, end: 12 });
  await Bun.sleep(300);
  const doc = ui.core.doc(ui.handle);
  const c = doc.tracks.flatMap((t) => t.clips).find((k) => k.id === screen.id)!;
  const anim = c.animations.at(-1)!;
  const end = (c.start + (anim.end - (c.mediaStart ?? 0))) / 705_600_000;
  const s = await session();
  const header = headerWidth(doc.tracks);
  const box = await page.evaluate<{ x: number; y: number; w: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; })()`);
  const row = doc.tracks.length - 1 - doc.tracks.findIndex((t) => t.clips.some((k) => k.id === screen.id));
  const px = header + ((end - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const py = TRACKS_TOP + row * s.timeline.trackHeight + s.timeline.trackHeight / 2;
  const pixel = () => page.evaluate<number[]>(`(() => { const c = document.querySelector('canvas[data-timeline]'); const k = c.width / c.getBoundingClientRect().width; return [...c.getContext('2d').getImageData(Math.round(${px} * k), Math.round(${py} * k), 1, 1).data]; })()`);
  const [r0, g0] = await pixel();
  expect(r0! > 150 && g0! < 150).toBe(false);
  await page.click(box.x + px, box.y + py);
  await Bun.sleep(300);
  const [r, g, b] = await pixel();
  expect(r).toBeGreaterThan(200);
  expect(g).toBeLessThan(130);
  expect(b).toBeLessThan(130);
  // Deselected, then selected again from Properties: no diamond was clicked this time.
  await run("animation.select", {});
  await Bun.sleep(300);
  await run("animation.select", { clip: screen.id, animation: anim.id });
  await Bun.sleep(300);
  const [r2, g2] = await pixel();
  expect(r2! > 200 && g2! < 130).toBe(false);
  await run("animation.select", {});
  await ui.core.undo(ui.handle);
  await run("timeline.zoom", { to: "fit" });
});

test.skipIf(skip)("a locked track's clips can't be picked on the canvas: a click goes to the clip under them, and one selected on the timeline has no handles and doesn't move", async () => {
  await run("selection.clear");
  await run("playhead.set", { time: 10 });
  await Bun.sleep(300);
  const box = await page.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('[data-canvas-overlay]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const [x, y] = [box.x + box.w / 2, box.y + box.h / 2];
  await page.click(x, y);
  await Bun.sleep(300);
  const top = clip((await session()).selection[0]!);
  expect(top).toBeDefined();
  const track = ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === top.id))!;
  await run("selection.clear");
  await run("track.set", { track: track.id, locked: true });
  try {
    await Bun.sleep(300);
    await page.click(x, y);
    await Bun.sleep(300);
    expect((await session()).selection).not.toContain(top.id);

    await run("selection.set", { clips: [top.id], linked: false });
    await Bun.sleep(300);
    expect(await has(`[data-handle][data-clip="${top.id}"]`)).toBe(false);
    const before = JSON.stringify(clip(top.id).props.transform);
    const tracks = JSON.stringify(ui.core.doc(ui.handle).tracks);
    await page.down(x, y);
    for (let i = 1; i <= 5; i++) await page.move(x + i * 20, y + i * 10);
    await page.up(x + 100, y + 50);
    await Bun.sleep(300);
    expect(JSON.stringify(clip(top.id).props.transform)).toBe(before);
    // The drag went to the clip under it, if any: moved in one undo step.
    if (JSON.stringify(ui.core.doc(ui.handle).tracks) !== tracks) {
      expect((await session()).selection).not.toContain(top.id);
      await ui.core.undo(ui.handle);
    }
    expect(JSON.stringify(ui.core.doc(ui.handle).tracks)).toBe(tracks);
  } finally {
    await run("track.set", { track: track.id, locked: false });
    await run("selection.clear");
  }
});

test.skipIf(skip)("a locked track's clips can't be touched on the timeline: a click, a drag, a right-click and a marquee leave them be", async () => {
  await run("selection.clear");
  const s = clip(screen.id);
  const [a, b] = [ticksToSeconds(s.start), ticksToSeconds(s.start + s.duration)];
  await run("timeline.view", { start: Math.max(0, a - 2), end: b + 2 });
  await Bun.sleep(300);
  const track = ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === s.id))!;
  await run("track.set", { track: track.id, locked: true });
  try {
    await Bun.sleep(300);
    const { y, h, xAt, box } = await timelinePlaces(s.id);
    const [cx, cy] = [box.x + xAt((a + b) / 2), box.y + y + h / 2];
    const before = JSON.stringify(ui.core.doc(ui.handle).tracks);
    await page.click(cx, cy);
    await Bun.sleep(200);
    expect((await session()).selection).not.toContain(s.id);
    await page.down(cx, cy);
    for (let i = 1; i <= 5; i++) await page.move(cx + i * 30, cy);
    await page.up(cx + 150, cy);
    await Bun.sleep(300);
    expect(JSON.stringify(ui.core.doc(ui.handle).tracks)).toBe(before);
    expect((await session()).selection).not.toContain(s.id);
    // Its start edge isn't trimmed either.
    await page.down(box.x + xAt(a) + 1, cy);
    for (let i = 1; i <= 5; i++) await page.move(box.x + xAt(a) + 1 + i * 20, cy);
    await page.up(box.x + xAt(a) + 101, cy);
    await Bun.sleep(300);
    expect(JSON.stringify(ui.core.doc(ui.handle).tracks)).toBe(before);
    const menus = ui.menus.length;
    await page.rightClick(cx, cy);
    await Bun.sleep(300);
    expect(ui.menus.slice(menus)).not.toContain(s.id);
    expect((await session()).selection).not.toContain(s.id);
  } finally {
    await run("track.set", { track: track.id, locked: false });
    await run("selection.clear");
  }
});

test.skipIf(skip)("right-click on the canvas: a clip's menu over a clip, the canvas menu elsewhere; Project Settings opens in its own dialog", async () => {
  await run("selection.clear");
  await run("playhead.set", { time: 10 });
  await Bun.sleep(300);
  const box = await page.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('[data-canvas-overlay]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  await page.rightClick(box.x + box.w / 2, box.y + box.h / 2);
  await Bun.sleep(300);
  // The clip under the pointer gets the menu; its recording's linked clips are selected with it.
  const sel = (await session()).selection;
  const hit = clip(ui.menus.at(-1)!);
  expect(sel[0]).toBe(hit.id);
  expect([...sel].sort()).toEqual(clips().filter((c) => c.linkId && c.linkId === hit.linkId).map((c) => c.id).sort());
  // Zoomed out, the stage around the canvas is empty.
  await run("canvas.zoom", { zoom: 20 });
  await Bun.sleep(300);
  await page.rightClick(box.x + 4, box.y + 4);
  await arrived(() => ui.menus.at(-1) === "canvas");
  expect(ui.menus.at(-1)).toBe("canvas");
  await run("canvas.zoom", { zoom: "fit" });
  // What Project Settings… does in the app: its own dialog.
  ui.send("projectSettings", {});
  await page.until(`!!document.querySelector('[data-project-settings] [data-canvas-settings]')`);
  // Auto-normalize loudness is here (not in New Project), on, and turns off the loudness target, undone exactly.
  expect(ui.core.doc(ui.handle).settings.loudnessTarget).toBe(-18);
  await page.evaluate(`document.querySelector('[data-project-settings] [aria-label="Auto-normalize loudness"]').click()`);
  await arrived(() => ui.core.doc(ui.handle).settings.loudnessTarget === undefined);
  await ui.core.undo(ui.handle);
  await arrived(() => ui.core.doc(ui.handle).settings.loudnessTarget === -18);
  await page.key("Escape", "Escape");
  await run("selection.clear");
});

test.skipIf(skip)("Canvas Color shows a background with alpha, as a Camtasia import keeps it", async () => {
  const before = ui.core.doc(ui.handle).settings.background;
  await run("project.settings.set", { background: "#ff336680" });
  ui.send("projectSettings", {});
  const swatch = `document.querySelector('[data-canvas-settings] button[title="The canvas colour behind the media"] span')`;
  await page.until(`!!${swatch}`);
  expect(await page.evaluate<string>(`getComputedStyle(${swatch}).backgroundColor`)).toBe("rgb(255, 51, 102)");
  // A new colour picked keeps the alpha.
  await page.evaluate(`${swatch}.parentElement.click()`);
  await page.until(`!!document.querySelector('button[title="#ffffff"]')`);
  await page.evaluate(`document.querySelector('button[title="#ffffff"]').click()`);
  await arrived(() => ui.core.doc(ui.handle).settings.background === "#ffffff80");
  expect(ui.core.doc(ui.handle).settings.background).toBe("#ffffff80");
  await page.key("Escape", "Escape");
  await run("project.settings.set", { background: before });
});

test.skipIf(skip)("one main dialog at a time: Record opened over Export takes its place, and Export over Record (the user, 2026-11-16: ⌘E then ⌘R showed both)", async () => {
  const exporting = { name: "One", folder: dir, settings: DEFAULT_EXPORT, canvas: { width: 1920, height: 1080, fps: 30 }, duration: 10, files: [] };
  const recording = {
    permissions: { screen: "granted", camera: "denied", microphone: "granted" },
    displays: [{ id: 1, width: 1800, height: 1169 }],
    cameras: [],
    microphones: [{ id: "mic-1", name: "Blue Yeti" }],
    sources: { screen: { fps: 60 }, microphone: { id: "mic-1" } },
  };
  const shown = () => page.evaluate<number>("document.querySelectorAll('[data-modal]').length");
  const exportOpen = "[...document.querySelectorAll('[data-modal]')].some((d) => /^Export/.test(d.textContent ?? ''))";
  try {
    ui.send("exportSheet", exporting);
    await page.until(exportOpen);
    ui.send("recordSheet", recording);
    await page.until(`!!document.querySelector('[data-record]') && !(${exportOpen})`);
    expect(await shown()).toBe(1);
    ui.send("exportSheet", exporting);
    await page.until(`!document.querySelector('[data-record]') && ${exportOpen}`);
    expect(await shown()).toBe(1);
  } finally {
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-modal]')").catch(() => {});
  }
});

test.skipIf(skip)("⌫ on a selected Media item deletes it (one undo step); after a click on the timeline it goes to the timeline instead", async () => {
  const copy = join(dir, `del-${Date.now()}.mp4`);
  copyFileSync(join(FIXTURES, "video.mp4"), copy);
  const { assets } = await ui.core.import(ui.handle, [copy]);
  const id = assets[0]!;
  await run("panel.show", { tool: "media" });
  await page.until(`!!document.querySelector('[data-asset="${id}"]')`);
  await page.click(...(await centre(`[data-asset="${id}"]`)));
  await page.key("Backspace", "Backspace");
  // The import put it on the timeline too, so Delete Media asks first.
  if (clips().some((c) => c.assetId === id)) {
    await page.until("!!document.querySelector('[data-delete-media]')");
    await page.click(...(await centre("[data-delete-media-yes]")));
  }
  await page.until(`!document.querySelector('[data-asset="${id}"]')`);
  expect(ui.core.doc(ui.handle).assets[id]).toBeUndefined();
  await ui.core.undo(ui.handle);
  await page.until(`!!document.querySelector('[data-asset="${id}"]')`);
  // Clicked, then the timeline clicked: the key no longer belongs to the tile.
  await page.click(...(await centre(`[data-asset="${id}"]`)));
  await run("selection.clear");
  const box = await page.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  await page.click(box.x + box.w - 20, box.y + box.h - 10);
  await page.key("Backspace", "Backspace");
  await Bun.sleep(300);
  expect(ui.core.doc(ui.handle).assets[id]).toBeDefined();
  await ui.core.undo(ui.handle);
});

test.skipIf(skip)("Settings is one size with its sections down a sidebar; Project Settings is a dialog of its own, from ⌥⌘, or an agent, its changes undoable", async () => {
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", preferences: await ui.core.preferences() });
  await page.until("!!document.querySelector('[data-settings-nav]')");
  expect(await page.evaluate<string[]>("[...document.querySelectorAll('[data-section]')].map((b) => b.textContent)")).toEqual(["General", "Recording", "Transcripts", "AI", "Memory", "Shortcuts"]);
  const size = () => page.evaluate<string>("(() => { const r = document.querySelector('[data-settings-window]').closest('[tabindex=\"-1\"]').getBoundingClientRect(); return `${r.width}x${r.height}`; })()");
  const first = await size();
  for (const section of ["recording", "transcripts", "shortcuts", "general"]) {
    await page.evaluate(`document.querySelector('[data-section="${section}"]').click()`);
    await page.until(`document.querySelector('[data-settings-section]')?.dataset.settingsSection === '${section}'`);
    expect(await size()).toBe(first);
  }
  // AI's key rows fit, their Save buttons inside the window (the user found them cut off at its edge).
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-settings-nav]')");
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", preferences: await ui.core.preferences(), secrets: await ui.core.secrets(), tab: "ai" });
  await page.until("document.querySelectorAll('[data-api-key=unset] button').length >= 6");
  const overflow = await page.evaluate<number>("(() => { const edge = document.querySelector('[data-settings-section]').getBoundingClientRect().right; return Math.max(...[...document.querySelectorAll('[data-api-key=unset] button')].map((b) => b.getBoundingClientRect().right - edge)); })()");
  expect(overflow).toBeLessThanOrEqual(0);
  expect(await size()).toBe(first);
  // The long section scrolls inside it.
  await page.evaluate("document.querySelector('[data-section=\"shortcuts\"]').click()");
  await page.until("!!document.querySelector('[data-shortcut]')");
  expect(await page.evaluate<boolean>("(() => { const l = document.querySelector('[data-shortcut]').parentElement; return l.scrollHeight > l.clientHeight; })()")).toBe(true);
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-settings-nav]')");

  // ⌥⌘, opens Project Settings; a change there is one undo step.
  await page.key(",", "Comma", ["alt", "meta"]);
  await page.until("!!document.querySelector('[data-project-settings]')");
  const before = ui.core.doc(ui.handle).settings.background;
  await run("project.settings.set", { background: "#123456" });
  await page.until(`getComputedStyle(document.querySelector('[data-project-settings] button[title="The canvas colour behind the media"] span')).backgroundColor === 'rgb(18, 52, 86)'`);
  await ui.core.undo(ui.handle);
  expect(ui.core.doc(ui.handle).settings.background).toBe(before);
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-project-settings]')");
  // Agents open it by name; Settings has no Project tab any more.
  await ui.core.uiOpen(ui.handle, "projectSettings");
  await page.until("!!document.querySelector('[data-project-settings]')");
  await ui.core.uiOpen(ui.handle, null);
  await page.until("!document.querySelector('[data-project-settings]')");
  await expect(ui.core.uiOpen(ui.handle, "settings", "project")).rejects.toThrow(/dialog projectSettings/);
});

test.skipIf(skip)("Settings keeps focus where it is while the editor re-renders (an open dropdown stays open)", async () => {
  ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet" });
  await page.until(`!!document.querySelector('[data-proxy-mode]')`);
  await page.evaluate(`document.querySelector('[data-proxy-mode]').focus()`);
  // What proxy progress does while Settings is open.
  for (let i = 0; i < 3; i++) {
    ui.send("status", { text: `building ${i}` });
    ui.send("media", { preparing: { x: i / 3 } });
    await Bun.sleep(100);
  }
  expect(await page.evaluate<boolean>(`document.activeElement === document.querySelector('[data-proxy-mode]')`)).toBe(true);
  await page.key("Escape", "Escape");
});

test.skipIf(skip)("a status message clears itself after a few seconds; a newer one starts its own time", async () => {
  ui.send("status", { text: "first" });
  await page.until("document.querySelector('[data-status]').textContent === 'first'");
  await Bun.sleep(3000);
  ui.send("status", { text: "second" });
  await Bun.sleep(3000);
  expect(await page.evaluate<string>("document.querySelector('[data-status]').textContent")).toBe("second");
  await page.until("document.querySelector('[data-status]').textContent === ''", 4000);
}, 15000);

test.skipIf(skip)("holding ⌥ over a selected clip's handles shows the crop cursor, and a ⌥-drag keeps it while cropping", async () => {
  await run("playhead.set", { time: 1 });
  await select([screen.id]);
  const handle = `[data-handle="e"][data-clip="${screen.id}"]`;
  await page.until(`!!document.querySelector('${handle}')`);
  const cursor = () => page.evaluate<string>(`document.querySelector('${handle}').style.cursor`);
  expect(await cursor()).toContain("resize");
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true }))`);
  await page.until(`document.querySelector('${handle}').style.cursor.startsWith('url(')`);
  const [x, y] = await centre(handle);
  await page.down(x, y, ["alt"]);
  await page.move(x - 30, y, ["alt"]);
  await page.until(`[...document.querySelectorAll('div')].some((d) => d.style.cursor.startsWith('url(') && !d.dataset.handle)`);
  await page.up(x - 30, y, ["alt"]);
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", code: "AltLeft", altKey: false }))`);
  await page.until(`document.querySelector('${handle}').style.cursor.includes('resize')`);
  expect(((clip(screen.id).props.crop ?? {}) as { right?: number }).right ?? 0).toBeGreaterThan(0);
  await ui.core.undo(ui.handle);
});

test.skipIf(skip)("the corner above the track headers: + adds a track (one undo step), ⌄ opens the tracks menu", async () => {
  const doc = ui.core.doc(ui.handle);
  const box = await page.evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y }; })()`);
  const [add, menu] = cornerButtons(headerWidth(doc.tracks));
  await page.click(box.x + add!.x + add!.w / 2, box.y + add!.y + add!.h / 2);
  await Bun.sleep(300);
  expect(ui.core.doc(ui.handle).tracks.length).toBe(doc.tracks.length + 1);
  await ui.core.undo(ui.handle);
  expect(ui.core.doc(ui.handle).tracks.length).toBe(doc.tracks.length);
  await Bun.sleep(300);
  await page.click(box.x + menu!.x + menu!.w / 2, box.y + menu!.y + menu!.h / 2);
  await arrived(() => ui.menus.at(-1) === "track:null");
  expect(ui.menus.at(-1)).toBe("track:null");
});

test.skipIf(skip)("an effect's colour parameter (one the schema marks as a colour) shows a swatch", async () => {
  await run("effect.add", { clip: screen.id, type: "drop-shadow" });
  await select([screen.id]);
  await run("inspector.tab", { tab: "effects" });
  await page.until(`[...document.querySelectorAll('button[title]')].some((b) => /^colou?r$/i.test(b.title))`);
  await ui.core.undo(ui.handle);
});

/** Opens Film Look's Look menu (Beacon's own list, 41 looks and Custom) and clicks a look. */
async function pickLook(id: string) {
  await page.evaluate(`document.querySelector('[data-effect-preset]').scrollIntoView({ block: "center" })`);
  await page.click(...(await centre("[data-effect-preset]")));
  await page.until("document.querySelectorAll('[data-option]').length >= 42");
  await page.evaluate(`document.querySelector('[data-option="${id}"]').scrollIntoView({ block: "nearest" })`);
  await page.click(...(await centre(`[data-option="${id}"]`)));
  await page.until("!document.querySelector('[role=listbox]')");
}

test.skipIf(skip)("Film Look's Look menu puts a hance look on its sliders, with no note of what it can't do; split tone on hue sliders; Import .hlook… reads a file of your own; each one undo step", async () => {
  await run("effect.add", { clip: screen.id, type: "film-look" });
  await select([screen.id]);
  await run("inspector.tab", { tab: "effects" });
  const fx = () => clip(screen.id).effects.find((e) => e.type === "film-look")!;
  // Its defaults are hance's Default look.
  await page.until("document.querySelector('[data-effect-preset]')?.dataset.value === 'default'");
  const undo = (await ui.core.history(ui.handle)).undo.length;
  await pickLook("cinestill-800t");
  await arrived(() => fx().params.halation === 0.7);
  expect(fx().params).toMatchObject({ warmth: 1, halation: 0.7, halationSize: 14 });
  expect((await ui.core.history(ui.handle)).undo.length - undo).toBe(1);
  await arrived(() => false, 300);
  // Its split tone on two hue sliders, the hues along their grooves; Tint just under Warmth.
  expect(fx().params).toMatchObject({ tint: 0.02, splitTone: 0.25, shadowHue: 220, highlightHue: 40 });
  const labels = await page.evaluate<string[]>("[...document.querySelectorAll('label, span, div')].filter((e) => e.children.length === 0).map((e) => e.textContent)");
  expect(labels.indexOf("Warmth")).toBeLessThan(labels.indexOf("Tint"));
  expect(labels.indexOf("Tint")).toBeLessThan(labels.indexOf("Fade"));
  const grooves = "[...document.querySelectorAll('div')].filter((d) => d.style.background.includes('linear-gradient'))";
  expect(await page.evaluate<number>(`${grooves}.length`)).toBe(2);
  const at = await page.evaluate<[number, number]>(`(() => { const g = ${grooves}[0]; g.scrollIntoView({ block: "center" }); const r = g.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  await page.click(...at);
  await arrived(() => Math.abs(fx().params.shadowHue as number - 180) <= 2);
  // A slider moved: no longer the look, Custom.
  await run("effect.set", { clip: screen.id, effect: fx().id, params: { fade: 0.5 } });
  await page.until("document.querySelector('[data-effect-preset]')?.dataset.value === ''");
  // Import .hlook…: Finder picks a file of your own.
  const file = join(dir, "mine.hlook");
  writeFileSync(file, JSON.stringify({ name: "Mine", params: { fade: 0.3, "white-balance": 2000 } }));
  ui.chooseFile(file);
  await page.evaluate("document.querySelector('[data-effect-import]').click()");
  await arrived(() => fx().params.fade === 0.3);
  expect(ui.menus).toContain("chooseFile:hlook");
  expect(fx().params.warmth).toBe(2);
  // What Film Look can't reproduce isn't listed under it (the user, 2026-10-27): only a file that can't be read says so.
  expect(await page.evaluate<string>("document.body.textContent")).not.toContain("white balance 2000 K");
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-effect-import-error]')")).toBe(false);
  const broken = join(dir, "broken.hlook");
  writeFileSync(broken, "not json");
  ui.chooseFile(broken);
  await page.evaluate("document.querySelector('[data-effect-import]').click()");
  await page.until("(document.querySelector('[data-effect-import-error]')?.textContent ?? '').startsWith('broken.hlook')");
  await pickLook("default");
  await page.until("!document.querySelector('[data-effect-import-error]')");
  // Cancelled in Finder, nothing changes.
  ui.chooseFile(null);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await page.evaluate("document.querySelector('[data-effect-import]').click()");
  await Bun.sleep(300);
  expect((await ui.core.history(ui.handle)).undo.length).toBe(steps);
  for (let i = 0; i < 6; i++) await ui.core.undo(ui.handle);
  expect(clip(screen.id).effects.some((e) => e.type === "film-look")).toBe(false);
  // The import was kept for every project: not for the flows after this one.
  await ui.core.setPreference("filmLookLooks", "[]");
}, 30_000);

test.skipIf(skip)("an imported .hlook is kept for every project: under Your looks in the Look menu, one of the same name replacing it; renamed and deleted in Settings › General", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const kept = async () => JSON.parse((await ui.core.preferences()).find((p) => p.id === "filmLookLooks")!.value) as { id: string; name: string; params: Record<string, unknown> }[];
  await ui.core.setPreference("filmLookLooks", "[]");
  try {
    await run("effect.add", { clip: screen.id, type: "film-look" });
    await select([screen.id]);
    await run("inspector.tab", { tab: "effects" });
    await page.until("!!document.querySelector('[data-effect-import]')");
    const file = join(dir, "kept.hlook");
    writeFileSync(file, JSON.stringify({ name: "Teal night", params: { fade: 0.3 } }));
    ui.chooseFile(file);
    await page.evaluate("document.querySelector('[data-effect-import]').click()");
    for (let i = 0; i < 100 && !(await kept()).length; i++) await Bun.sleep(50);
    let mine = await kept();
    expect(mine.map((l) => l.name)).toEqual(["Teal night"]);
    // The effect shows it picked, under Your looks.
    await page.until(`document.querySelector('[data-effect-preset]')?.dataset.value === ${JSON.stringify(mine[0]!.id)}`);
    await page.click(...(await centre("[data-effect-preset]")));
    await page.until("!!document.querySelector('[role=listbox]')");
    expect(await page.evaluate<string[]>("[...document.querySelectorAll('[data-option-group]')].map((g) => g.textContent)")).toEqual(["Your looks"]);
    await page.key("Escape", "Escape");
    // The same name again: it replaces the first.
    writeFileSync(file, JSON.stringify({ name: "Teal night", params: { fade: 0.6 } }));
    ui.chooseFile(file);
    await page.evaluate("document.querySelector('[data-effect-import]').click()");
    for (let i = 0; i < 50 && (await kept())[0]?.params.fade !== 0.6; i++) await Bun.sleep(50);
    mine = await kept();
    expect(mine).toHaveLength(1);
    expect(mine[0]!.params.fade).toBe(0.6);
    // Listed for agents, as yours.
    const looks = (await ui.core.query(ui.handle, "filmLook.looks", {})) as { id: string; yours?: boolean }[];
    expect(looks.find((l) => l.id === mine[0]!.id)?.yours).toBe(true);
    // Another clip's Film Look offers it.
    await run("effect.add", { clip: callout.id, type: "film-look" });
    await select([callout.id]);
    await run("inspector.tab", { tab: "effects" });
    await pickLook(mine[0]!.id);
    await arrived(() => clip(callout.id).effects.find((e) => e.type === "film-look")?.params.fade === 0.6);
    // Settings › General: renamed, then deleted.
    await ui.core.uiOpen(ui.handle, "settings", "general");
    await page.until(`!!document.querySelector('[data-kept-look="${mine[0]!.id}"]')`);
    await page.evaluate(`document.querySelector('[data-kept-look="${mine[0]!.id}"] [data-kept-look-rename]').click()`);
    await page.until(`document.activeElement?.tagName === 'INPUT'`);
    await type("Teal dusk");
    await page.key("Enter", "Enter");
    for (let i = 0; i < 50 && (await kept())[0]?.name !== "Teal dusk"; i++) await Bun.sleep(50);
    expect((await kept()).map((l) => l.name)).toEqual(["Teal dusk"]);
    await page.evaluate(`document.querySelector('[data-kept-look="${mine[0]!.id}"] [data-kept-look-delete]').click()`);
    for (let i = 0; i < 50 && (await kept()).length; i++) await Bun.sleep(50);
    expect(await kept()).toEqual([]);
    await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()");
  } finally {
    await ui.core.setPreference("filmLookLooks", "[]");
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await select([]);
  }
}, 30_000);

test.skipIf(skip)("with several clips selected, a Film Look look or a moved slider changes every selected clip that has Film Look, one undo step each; a selected clip without it is left alone", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const camera = clips().find((c) => c.type === "video")!;
  try {
    await run("effect.add", { clip: screen.id, type: "film-look" });
    await run("effect.add", { clip: callout.id, type: "film-look" });
    const fx = (id: string) => clip(id).effects.find((e) => e.type === "film-look");
    const without = JSON.stringify(clip(camera.id).effects);
    await select([screen.id, callout.id, camera.id]);
    await run("inspector.tab", { tab: "effects" });
    await page.until("document.querySelector('[data-effect-preset]')?.dataset.value === 'default'");
    let undo = (await ui.core.history(ui.handle)).undo.length;
    await pickLook("cinestill-800t");
    await arrived(() => fx(callout.id)!.params.warmth !== 0 && fx(screen.id)!.params.warmth !== 0);
    expect(fx(callout.id)!.params).toEqual(fx(screen.id)!.params);
    expect((await ui.core.history(ui.handle)).undo.length - undo).toBe(1);
    // The Warmth slider, pressed at the far right of its groove: the warmest there is, on both.
    undo = (await ui.core.history(ui.handle)).undo.length;
    const at = await page.evaluate<{ x: number; y: number }>(`(() => { const hit = [...document.querySelectorAll('[data-effect] [data-slider-hit]')].find((h) => { for (let e = h.parentElement; e; e = e.parentElement) if (e.firstElementChild?.tagName === 'SPAN' && e.firstElementChild.textContent === 'Warmth') return true; return false; }); hit.scrollIntoView({ block: 'center' }); const b = hit.getBoundingClientRect(); return { x: b.x + b.width - 2, y: b.y + b.height / 2 }; })()`);
    const before = fx(screen.id)!.params.warmth as number;
    await page.click(at.x, at.y);
    await arrived(() => (fx(screen.id)!.params.warmth as number) > before && fx(callout.id)!.params.warmth === fx(screen.id)!.params.warmth);
    expect(fx(callout.id)!.params.warmth).toBe(fx(screen.id)!.params.warmth);
    expect(fx(callout.id)!.params).toEqual(fx(screen.id)!.params);
    expect((await ui.core.history(ui.handle)).undo.length - undo).toBe(1);
    expect(JSON.stringify(clip(camera.id).effects)).toBe(without);
    // One undo puts both back.
    await ui.core.undo(ui.handle);
    expect(fx(screen.id)!.params.warmth).toBe(before);
    expect(fx(callout.id)!.params.warmth).toBe(before);
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await select([]);
  }
}, 30_000);

test.skipIf(skip)("Film Look's save icon, beside its trash, names the sliders in a dialog (\"My Look 1\" to type over) and keeps them in Your looks for every project, then shows it in the Look menu; greyed while the sliders are a look already; Tab reaches the Look menu", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const kept = async () => JSON.parse((await ui.core.preferences()).find((p) => p.id === "filmLookLooks")!.value) as { id: string; name: string; params: Record<string, unknown> }[];
  await ui.core.setPreference("filmLookLooks", "[]");
  try {
    await run("effect.add", { clip: screen.id, type: "film-look" });
    const fx = () => clip(screen.id).effects.find((e) => e.type === "film-look")!;
    await run("effect.set", { clip: screen.id, effect: fx().id, params: { warmth: 0.37 } });
    await select([screen.id]);
    await run("inspector.tab", { tab: "effects" });
    const save = `[data-effect="${fx().id}"] [data-section-action]`;
    await page.until(`!!document.querySelector('${save}') && !document.querySelector('${save}').disabled`);
    // Its Look menu takes the caret by Tab, as the other inputs do.
    await page.evaluate(`document.querySelector('[data-effect="${fx().id}"] [data-input]').focus()`);
    for (let i = 0; i < 6 && !(await page.evaluate<boolean>("!!document.activeElement?.matches('[data-effect-preset]')")); i++) await page.key("Tab", "Tab");
    expect(await page.evaluate<boolean>("!!document.activeElement?.matches('[data-effect-preset]')")).toBe(true);
    await page.evaluate("document.activeElement?.blur()");
    // A dialog names it, "My Look 1" selected to type over; Esc saves nothing.
    await page.click(...(await centre(save)));
    await page.until("document.activeElement?.matches('[data-save-look-name]') && document.activeElement.value === 'My Look 1'");
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-save-look]')");
    expect(await kept()).toEqual([]);
    await page.click(...(await centre(save)));
    await page.until("document.activeElement?.matches('[data-save-look-name]')");
    // No longer than a kept look's name can be.
    expect(await page.evaluate<number>("document.activeElement.maxLength")).toBe(120);
    await type("Teal dusk");
    await page.key("Enter", "Enter");
    for (let i = 0; i < 50 && !(await kept()).length; i++) await Bun.sleep(50);
    const [look] = await kept();
    expect(look!.name).toBe("Teal dusk");
    expect(look!.params).toEqual(fx().params);
    await page.until(`document.querySelector('${save}').disabled && document.querySelector('[data-effect="${fx().id}"] [data-effect-preset]').textContent.includes('Teal dusk')`);
    // Nothing on the timeline changed: no undo step.
    expect((await ui.core.history(ui.handle)).undo.length - steps).toBe(2);
  } finally {
    await ui.core.setPreference("filmLookLooks", "[]");
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await select([]);
  }
}, 30_000);

test.skipIf(skip)("Film Look's Auto Tune: a button on its section, no note box (one is only for agents); pressed, it starts the job (with no OpenAI key here, it says so and changes nothing)", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await run("effect.add", { clip: screen.id, type: "film-look" });
    await select([screen.id]);
    await run("inspector.tab", { tab: "effects" });
    await page.until("!!document.querySelector('[data-effect-tune-run]')");
    expect(await page.evaluate<boolean>("!!document.querySelector('[data-effect-tune] input')")).toBe(false);
    const params = JSON.stringify(clip(screen.id).effects.find((e) => e.type === "film-look")!.params);
    await page.click(...(await centre("[data-effect-tune-run]")));
    for (let i = 0; i < 100 && !(await ui.core.jobs()).some((j) => j.label === "Auto Tune Film Look" && j.state !== "running"); i++) await Bun.sleep(50);
    const job = (await ui.core.jobs()).find((j) => j.label === "Auto Tune Film Look")!;
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/no OpenAI API key/);
    expect(JSON.stringify(clip(screen.id).effects.find((e) => e.type === "film-look")!.params)).toBe(params);
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await select([]);
  }
});

test.skipIf(skip)("Film Look's looks preview on the canvas under the pointer and the arrow keys, with no edit; leaving the list or Esc shows the clip as it is; a click applies in one step", async () => {
  // The camera, which covers the screen until it is laid out.
  const camera = clips().find((c) => c.type === "video")!;
  await run("effect.add", { clip: camera.id, type: "film-look" });
  await select([camera.id]);
  await run("inspector.tab", { tab: "effects" });
  const fx = () => clip(camera.id).effects.find((e) => e.type === "film-look")!;
  await page.until("document.querySelector('[data-effect-preset]')?.dataset.value === 'default'");
  // The app's canvas is a native view; here an offscreen one shows what it would.
  const view = ui.core.attachView(ui.handle, { offscreen: { width: 320, height: 180 } }, { silent: true, proxies: false });
  try {
    await run("playhead.set", { time: ticksToSeconds(camera.start) + 1 });
    view.settle();
    const pixels = () => Buffer.from(view.flush()!);
    /** The canvas once it has changed from `from` (or, with `same`, become it). */
    const shown = async (from: Buffer, same = false) => {
      for (const end = Date.now() + 5000; Date.now() < end; await Bun.sleep(20)) {
        const now = pixels();
        if (now.equals(from) === same) return now;
      }
      throw new Error(same ? "the canvas didn't go back" : "the canvas didn't change");
    };
    const plain = pixels();
    const doc = JSON.stringify(ui.core.doc(ui.handle));
    const steps = (await ui.core.history(ui.handle)).undo.length;
    const playhead = (await session()).playhead;

    await page.evaluate(`document.querySelector('[data-effect-preset]').scrollIntoView({ block: "center" })`);
    await page.click(...(await centre("[data-effect-preset]")));
    await page.until("document.querySelectorAll('[data-option]').length >= 42");
    const over = async (id: string) => {
      await page.evaluate(`document.querySelector('[data-option="${id}"]').scrollIntoView({ block: "nearest" })`);
      await page.hover(...(await centre(`[data-option="${id}"]`)));
    };
    await over("cinestill-800t");
    const cinestill = await shown(plain);
    await over("tri-x-400");
    const bw = await shown(cinestill);
    expect(bw.equals(plain)).toBe(false);
    expect(JSON.stringify(ui.core.doc(ui.handle))).toBe(doc);
    expect((await ui.core.history(ui.handle)).undo.length).toBe(steps);
    // Off the list, the clip as it is; the list stays open.
    await page.hover(...(await centre("[data-timeline]")));
    await shown(plain, true);
    expect(await has("[role=listbox]")).toBe(true);
    // The keys move through the looks without moving the playhead; Esc closes and restores.
    await page.key("ArrowDown", "ArrowDown");
    const next = await shown(plain);
    expect(next.equals(cinestill) || next.equals(bw)).toBe(false);
    await page.key("Escape", "Escape");
    await shown(plain, true);
    await page.until("!document.querySelector('[role=listbox]')");
    expect((await session()).playhead).toBe(playhead);
    expect(JSON.stringify(ui.core.doc(ui.handle))).toBe(doc);
    expect((await ui.core.history(ui.handle)).undo.length).toBe(steps);

    // A click applies the look under the pointer, in one step, and the canvas stays as previewed.
    await page.click(...(await centre("[data-effect-preset]")));
    await page.until("document.querySelectorAll('[data-option]').length >= 42");
    await over("cinestill-800t");
    await shown(cinestill, true);
    await page.click(...(await centre('[data-option="cinestill-800t"]')));
    await arrived(() => fx().params.halation === 0.7);
    expect(fx().params.halation).toBe(0.7);
    expect((await ui.core.history(ui.handle)).undo.length - steps).toBe(1);
    await page.until("!document.querySelector('[role=listbox]')");
    await Bun.sleep(200);
    expect(pixels().equals(cinestill)).toBe(true);
  } finally {
    ui.core.detachView(ui.handle);
    while (clip(camera.id).effects.some((e) => e.type === "film-look")) await ui.core.undo(ui.handle);
  }
}, 30_000);

test.skipIf(skip)("Drop Shadow's angle shows in degrees and its opacity as a percentage", async () => {
  await run("effect.add", { clip: screen.id, type: "drop-shadow" });
  await select([screen.id]);
  await run("inspector.tab", { tab: "effects" });
  const spans = "[...document.querySelectorAll('span')].map((s) => s.textContent)";
  await page.until(`${spans}.includes('315.0°') && ${spans}.includes('40%')`);
  await page.evaluate(`[...document.querySelectorAll('span')].find((s) => s.textContent === '315.0°').click()`);
  await page.until("document.activeElement?.tagName === 'INPUT'");
  await type("90");
  await page.key("Enter", "Enter");
  await Bun.sleep(300);
  const fx = clip(screen.id).effects.find((e) => e.type === "drop-shadow")!;
  expect(fx.params.angle as number).toBeCloseTo(Math.PI / 2, 5);
  await ui.core.undo(ui.handle);
  await ui.core.undo(ui.handle);
});

test.skipIf(skip)("Remove Silences opens with the shortest pause the user cuts, learned from their decisions, and says why; moving the slider drops the note", async () => {
  // Their decisions over two projects: pauses of 0.8 s kept, 1.6 s cut.
  const now = Date.now();
  const decided = (project: string, choice: string, value: number) => ({ rule: "silence", choice, flipped: false, value, format: "long", project, at: now });
  const file = join(ui.core.configDir, "decisions.json");
  writeFileSync(file, JSON.stringify(["a", "b"].flatMap((p) => [decided(p, "keep", 0.8), decided(p, "keep", 0.8), decided(p, "cut", 1.6)])));
  try {
    await select([]);
    await run("panel.show", { tool: "ai" });
    await page.until("!!document.querySelector('[data-ai=silences]')");
    await page.evaluate("document.querySelector('[data-ai=silences]').click()");
    await page.until("!!document.querySelector('[data-review-learned]')");
    expect(await page.evaluate<string>("document.querySelector('[data-review-learned]').textContent")).toBe("Longer than 1.2 s: you cut pauses longer than this and keep shorter ones in long videos (6 of 6)");
    expect(((await session()).features.transcript as { silences: { min: number } }).silences.min).toBe(1.2);
    await run("silences.review", { min: 0.6 });
    await page.until("!document.querySelector('[data-review-learned]')");
  } finally {
    await run("silences.close").catch(() => {});
    rmSync(file, { force: true });
  }
});

test.skipIf(skip)("Remove Silences' Trim quiet is on at 30 dB under the voice, says so, and goes off at 0", async () => {
  try {
    await select([]);
    await run("panel.show", { tool: "ai" });
    await page.until("!!document.querySelector('[data-ai=silences]')");
    await page.evaluate("document.querySelector('[data-ai=silences]').click()");
    await page.until("!!document.querySelector('[data-silences-quiet-hint]')");
    expect(await page.evaluate<string>("document.querySelector('[data-silences-quiet-hint]').textContent")).toBe("Sound 30 dB under your voice is cut as silence");
    await run("silences.review", { quiet: 0 });
    await page.until("document.querySelector('[data-silences-quiet-hint]').textContent.startsWith('Off')");
    expect(((await session()).features.transcript as { silences: { quiet: number } }).silences.quiet).toBe(0);
    await run("silences.review", { quiet: 30 });
  } finally {
    await run("silences.close").catch(() => {});
  }
});

test.skipIf(skip)("Remove Silences marks the silences and cuts nothing until asked: a click selects one, ⌘-click more (again to drop one), ⇧-click every one back to the last; Apply or ⌫ cuts those in one undo step and stays open; Apply All cuts every one and closes; Cancel cuts nothing", async () => {
  await select([]);
  await run("timeline.zoom", { to: "fit" });
  await run("panel.show", { tool: "ai" });
  await page.until("!!document.querySelector('[data-ai=silences]')");
  await page.evaluate("document.querySelector('[data-ai=silences]').click()");
  await page.until("!!document.querySelector('[data-silence-review]')");
  // The recording's transcript may still be being made in the background.
  await page.until("/shorter\\.$/.test(document.querySelector('[data-silences-summary]')?.textContent ?? '')", 120_000);
  type Found = { silences: { start: number; end: number; selected: boolean }[]; saved: number; selectedSaved: number };
  const review = async () => (await session()).features.transcript as { silences?: { min: number; keep: number; selected: number[] } } | undefined;
  const found = async () => (await ui.core.query(ui.handle, "transcript.silences", (await review())!.silences)) as Found;
  // Its settings are sliders: clicked along, the review follows.
  const track = (i: number) => page.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelectorAll('[data-silence-review] .bg-groove')[${i}].getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const cutOver = await track(0);
  await page.click(cutOver.x + cutOver.w * (1 / 4.8), cutOver.y + cutOver.h / 2);
  for (let i = 0; i < 50 && (await review())?.silences?.min !== 1.2; i++) await Bun.sleep(50);
  const leave = await track(1);
  await page.click(leave.x + leave.w / 2, leave.y + leave.h / 2);
  for (let i = 0; i < 50 && (await review())?.silences?.keep !== 1; i++) await Bun.sleep(50);
  expect([(await review())?.silences?.min, (await review())?.silences?.keep]).toEqual([1.2, 1]);
  // The sliders are remembered app-wide: closed and opened again, the review has them; an agent's settings aren't kept.
  const prefs = async () => Object.fromEntries((await ui.core.preferences()).filter((p) => p.id.startsWith("silence")).map((p) => [p.id, p.value]));
  expect(await prefs()).toEqual({ silenceMin: "1.2", silenceKeep: "1", silenceQuiet: "30" });
  await run("silences.close");
  await run("silences.review");
  expect([(await review())?.silences?.min, (await review())?.silences?.keep]).toEqual([1.2, 1]);
  await run("silences.review", { min: 0.6, keep: 0.3 });
  expect(await prefs()).toEqual({ silenceMin: "1.2", silenceKeep: "1", silenceQuiet: "30" });
  await ui.core.setPreference("silenceMin", "0.6");
  await ui.core.setPreference("silenceKeep", "0.3");
  await page.until("/shorter\\.$/.test(document.querySelector('[data-silences-summary]')?.textContent ?? '')");
  // An edit while the review is open: the summary describes the timeline as it is now, not as it was.
  const shows = (text: string) => page.until(`(document.querySelector('[data-silences-summary]')?.textContent ?? '').startsWith(${JSON.stringify(text)})`);
  const reviewed = `${(await found()).silences.length} silences:`;
  await shows(reviewed);
  await run("timeline.rippleDelete", { ranges: [{ start: 0, end: 30 }] });
  const edited = `${(await found()).silences.length} silences:`;
  expect(edited).not.toBe(reviewed);
  await shows(edited);
  await ui.core.undo(ui.handle);
  await shows(reviewed);
  // Nothing is picked to begin with: Apply waits for a pick.
  const first = await found();
  expect(first.silences.some((x) => x.selected)).toBe(false);
  expect(await page.evaluate<boolean>("document.querySelector('[data-silences-apply]').disabled")).toBe(true);
  expect(await page.evaluate<string>("document.querySelector('[data-review-hint]').textContent")).toContain("⌘-click to add or drop one");
  const [wide, next] = [...first.silences].sort((a, b) => b.end - b.start - (a.end - a.start));
  const s = await session();
  const box = await page.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const header = headerWidth(ui.core.doc(ui.handle).tracks);
  const xAt = (t: number) => box.x + header + ((t - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const on = (x: { start: number; end: number }) => [xAt((x.start + x.end) / 2), box.y + box.h - 20] as const;
  const picked = async (n: number) => {
    for (let i = 0; i < 50 && (await review())?.silences?.selected.length !== n; i++) await Bun.sleep(50);
    return (await found()).silences.filter((x) => x.selected);
  };
  // Every silence red, unpicked ones too; a picked one outlined in green.
  const rgb = async (x: number, y: number) => (await page.evaluate<string>(timelinePixel(x - box.x, y - box.y))).split(",").map(Number) as [number, number, number];
  const red = ([r, g]: [number, number, number]) => r > g + 30;
  // The outline is stroked just outside the silence.
  const leftEdge = (x: { start: number }) => [xAt(x.start) - 1, box.y + box.h - 20] as const;
  expect(red(await rgb(...on(wide!)))).toBe(true);
  expect(red(await rgb(...on(next!)))).toBe(true);
  await page.click(...on(wide!));
  expect((await picked(1)).map((x) => x.start)).toEqual([wide!.start]);
  await page.until(`(([r, g]) => g > r + 30)(${timelinePixel(leftEdge(wide!)[0] - box.x, leftEdge(wide!)[1] - box.y)}.split(',').map(Number))`);
  expect(red(await rgb(...on(wide!)))).toBe(true);
  const [r, g] = await rgb(...leftEdge(next!));
  expect(g > r + 30).toBe(false);
  await page.click(...on(next!), ["meta"]);
  expect((await picked(2)).map((x) => x.start).sort()).toEqual([wide!.start, next!.start].sort());
  await page.click(...on(wide!), ["meta"]);
  expect((await picked(1)).map((x) => x.start)).toEqual([next!.start]);
  // ⇧-click: every silence from the one picked last to this one, those between too.
  await page.click(...on(wide!));
  const between = first.silences.filter((x) => x.end >= Math.min(wide!.start, next!.start) && x.start <= Math.max(wide!.end, next!.end));
  expect(between.length).toBeGreaterThan(2);
  await page.click(...on(next!), ["shift"]);
  expect((await picked(between.length)).map((x) => x.start)).toEqual(between.map((x) => x.start));
  // A plain click picks only that one again.
  await page.click(...on(wide!));
  await page.click(...on(next!), ["meta"]);
  await page.until("/^2 of /.test(document.querySelector('[data-silences-summary]')?.textContent ?? '')");
  const chosen = await found();
  const length = () => ticksToSeconds(projectDuration(ui.core.doc(ui.handle)));
  const before = length();
  const undo = (await ui.core.history(ui.handle)).undo.length;
  await page.evaluate("document.querySelector('[data-silences-apply]').click()");
  await arrived(() => length() < before);
  expect(before - length()).toBeCloseTo(chosen.selectedSaved, 2);
  expect((await ui.core.history(ui.handle)).undo.length - undo).toBe(1);
  // Still open on the rest, none picked.
  expect((await review())?.silences?.selected).toEqual([]);
  expect((await found()).silences.length).toBe(first.silences.length - 2);
  await ui.core.undo(ui.handle);
  expect(length()).toBeCloseTo(before, 3);
  // ⌫ cuts the one picked.
  await page.click(...on(wide!));
  await picked(1);
  await page.until("/^1 of /.test(document.querySelector('[data-silences-summary]')?.textContent ?? '')");
  await page.key("Backspace", "Backspace", [], ["deleteBackward"]);
  await arrived(() => length() < before);
  expect(before - length()).toBeLessThan(wide!.end - wide!.start);
  expect(before - length()).toBeGreaterThan(wide!.end - wide!.start - 0.5);
  await ui.core.undo(ui.handle);
  expect(length()).toBeCloseTo(before, 3);
  // Apply All: every silence, one undo step, and the review closes.
  await run("silences.select", {});
  const all = await found();
  await page.evaluate("document.querySelector('[data-silences-all]').click()");
  await page.until("!document.querySelector('[data-silence-review]')");
  await arrived(() => length() < before);
  expect(before - length()).toBeCloseTo(all.saved, 2);
  await ui.core.undo(ui.handle);
  expect(length()).toBeCloseTo(before, 3);
  // Opened again and cancelled: nothing cut.
  await page.evaluate("document.querySelector('[data-ai=silences]').click()");
  await page.until("!!document.querySelector('[data-silences-cancel]')");
  await page.evaluate("document.querySelector('[data-silences-cancel]').click()");
  await page.until("!document.querySelector('[data-silence-review]')");
  expect(length()).toBeCloseTo(before, 3);
  await run("panel.show", { tool: null });
}, 150_000);

test.skipIf(skip)("a review's Apply and Cancel by their keys, shown on the buttons: ⎋ closes it cutting nothing, ↩ applies it in one undo step (Remove Silences: what is selected); with none open ⎋ still deselects and clears the range", async () => {
  await run("panel.show", { tool: "ai" });
  const length = () => ticksToSeconds(projectDuration(ui.core.doc(ui.handle)));
  const before = length();
  const open = async () => {
    await page.until("!!document.querySelector('[data-ai=silences]')");
    await page.evaluate("document.querySelector('[data-ai=silences]').click()");
    // The recording's transcript may still be being made in the background.
    await page.until("/shorter\\.$/.test(document.querySelector('[data-silences-summary]')?.textContent ?? '')", 120_000);
  };
  await open();
  expect(await page.evaluate<string>("document.querySelector('[data-silences-cancel]').textContent")).toBe("Cancel (Esc)");
  // The same words and keys as every panel with Cancel and Apply.
  expect(await page.evaluate<string>("document.querySelector('[data-silences-apply]').textContent")).toBe("Apply (↩)");
  expect(await page.evaluate<string>("document.querySelector('[data-silences-all]').textContent")).toBe("Apply All (⇧↩)");
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-silence-review]')");
  expect(length()).toBeCloseTo(before, 3);
  await open();
  const undo = (await ui.core.history(ui.handle)).undo.length;
  // ↩ cuts what is selected, never every silence.
  const [one] = ((await ui.core.query(ui.handle, "transcript.silences", {})) as { silences: { start: number; end: number }[] }).silences;
  await run("silences.select", { at: (one!.start + one!.end) / 2 });
  await page.until("/^1 of /.test(document.querySelector('[data-silences-summary]')?.textContent ?? '')");
  await page.key("Enter", "Enter");
  await arrived(() => length() < before);
  await run("silences.close");
  await page.until("!document.querySelector('[data-silence-review]')");
  expect(length()).toBeLessThan(before);
  expect((await ui.core.history(ui.handle)).undo.length - undo).toBe(1);
  await ui.core.undo(ui.handle);
  expect(length()).toBeCloseTo(before, 3);
  // ⇧↩ is Apply All: every silence, and the review closes.
  await open();
  const every = ((await ui.core.query(ui.handle, "transcript.silences", {})) as { saved: number }).saved;
  await page.key("Enter", "Enter", ["shift"]);
  await page.until("!document.querySelector('[data-silence-review]')");
  await arrived(() => length() < before);
  expect(before - length()).toBeCloseTo(every, 2);
  await ui.core.undo(ui.handle);
  expect(length()).toBeCloseTo(before, 3);
  // ↩ on a focused button presses it: Cancel, tabbed to, cancels rather than applies.
  await open();
  await page.evaluate("document.querySelector('[data-silences-cancel]').focus()");
  await page.key("Enter", "Enter");
  await page.until("!document.querySelector('[data-silence-review]')");
  await arrived(() => false, 300);
  expect(length()).toBeCloseTo(before, 3);
  // No review open: ⎋ is Deselect All and Clear the Range, as it was.
  await select([callout.id]);
  await run("range.set", { in: 1, out: 2 });
  await page.key("Escape", "Escape");
  await arrived(() => false, 300);
  expect((await session()).selection).toEqual([]);
  expect((await session()).range).toBeNull();
  await run("panel.show", { tool: null });
}, 120_000);

test.skipIf(skip)("Remove Retakes reviews on the timeline: each take marked, the kept one green; a click picks a line (or the list does), another keeps a take; Cut All keeps none; the takes listed with play; OpenAI's picks, or why it couldn't; Apply cuts in one undo step", async () => {
  // The talk's real audio under a transcript that restarts two lines, in a cache of its own.
  const cacheDir = join(dir, "retakes-cache");
  const core = new LocalCore({ cacheDir });
  const path = join(dir, "retakes.beproj");
  const h = await core.create({ path });
  const copy = join(dir, `retakes-${Date.now()}.m4a`);
  copyFileSync(join(FIXTURES, "audio.m4a"), copy);
  const { assets, jobs } = await core.import(h, [copy]);
  for (const j of jobs) await core.cancelJob(j).catch(() => {});
  const asset = core.doc(h).assets[assets[0]!]!;
  await core.close(h);
  const words: { text: string; start: number; end: number; p: number }[] = [];
  let t = 1;
  for (const w of "Welcome to the video. | So the next step is | um, | so the next step is to open the settings. | Then we click on Bluetooth and | then we click on Bluetooth and pair the keyboard. | That's all for today.".split(" ")) {
    if (w === "|") t += 0.8;
    else {
      words.push({ text: w, start: Number(t.toFixed(3)), end: Number((t + 0.4).toFixed(3)), p: 1 });
      t += 0.5;
    }
  }
  mkdirSync(join(cacheDir, "derived"), { recursive: true });
  writeFileSync(
    new DerivedData(core.registry, cacheDir, () => ({}) as never).cacheFile(asset, core.registry.jobAnalyzers.get("transcript")!),
    JSON.stringify({ streams: { 0: { model: "test", language: "en", words, speech: words.map((w) => [w.start, w.end]) } } }),
  );
  const other = await serveUi(path, { cacheDir });
  const p = await openPage(other.url);
  const realFetch = globalThis.fetch;
  try {
    const go = (command: string, args: unknown = {}) => other.core.run(other.handle, command, args);
    const review = async () => ((await other.core.session(other.handle)).features.transcript as { retakes?: { kept: number[] } } | undefined)?.retakes;
    type Found = { groups: { start: number; end: number; takes: { start: number; end: number; text: string }[]; best: number; by: string }[]; saved: number };
    const found = async () => (await other.core.query(other.handle, "transcript.retakes", (await review()) ?? {})) as Found;
    const summary = () => p.evaluate<string>("document.querySelector('[data-retakes-summary]')?.textContent ?? ''");
    await go("panel.show", { tool: "ai" });
    await p.until("!!document.querySelector('[data-ai=retakes]')");
    await p.evaluate("document.querySelector('[data-ai=retakes]').click()");
    await p.until("!!document.querySelector('[data-retake-review]')");
    await p.until("/shorter\\.$/.test(document.querySelector('[data-retakes-summary]')?.textContent ?? '')", 30_000);
    expect(await summary()).toStartWith("2 repeated lines, 2 takes to cut.");
    const first = await found();
    expect(first.groups.map((g) => [g.takes.length, g.best, g.by])).toEqual([
      [2, 1, "beacon"],
      [2, 1, "beacon"],
    ]);
    // On the timeline: the kept take green, the other red.
    const g = first.groups[0]!;
    await go("timeline.view", { start: g.start - 1, end: g.end + 1 });
    const s = await other.core.session(other.handle);
    const box = await p.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
    const header = headerWidth(other.core.doc(other.handle).tracks);
    const xAt = (t: number) => box.x + header + ((t - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
    const rgb = async (t: number) => (await p.evaluate<string>(timelinePixel(xAt(t) - box.x, box.h - 6))).split(",").map(Number) as [number, number, number];
    const [kept, cut] = [await rgb((g.takes[1]!.start + g.takes[1]!.end) / 2), await rgb((g.takes[0]!.start + g.takes[0]!.end) / 2)];
    expect(kept[1]).toBeGreaterThan(kept[0]);
    expect(cut[0]).toBeGreaterThan(cut[1]);
    // A click on a line picks it to look at, keeping what was kept; a click on one of its takes then keeps that one.
    const curr = async () => ((await other.core.session(other.handle)).features.transcript as { retakes?: { current?: number } }).retakes?.current;
    await p.click(xAt((g.takes[0]!.start + g.takes[0]!.end) / 2), box.y + box.h - 20);
    for (let i = 0; i < 50 && (await curr()) === undefined; i++) await Bun.sleep(50);
    expect((await found()).groups[0]!.best).toBe(1);
    await p.until("(document.querySelector('[data-one-at]')?.textContent ?? '').endsWith('1 of 2')");
    await go("timeline.view", { start: g.start - 1, end: g.end + 1 });
    await Bun.sleep(200);
    await p.click(xAt((g.takes[0]!.start + g.takes[0]!.end) / 2), box.y + box.h - 20);
    for (let i = 0; i < 50 && !(await review())?.kept.length; i++) await Bun.sleep(50);
    expect((await found()).groups.map((x) => [x.best, x.by])).toEqual([
      [0, "you"],
      [1, "beacon"],
    ]);
    // One at a time, the group's takes are listed: the kept one marked, a click on the other keeps it, ▶ plays one and stops at its end.
    await p.until("(document.querySelector('[data-one-at]')?.textContent ?? '').endsWith('1 of 2')");
    await p.until("document.querySelectorAll('[data-retake-takes] [data-take]').length === 2");
    // Every line listed: a click on one goes to it.
    expect(await p.evaluate<number>("document.querySelectorAll('[data-review-item]').length")).toBe(2);
    await p.evaluate("document.querySelector('[data-review-item=\"1\"]').click()");
    await p.until("(document.querySelector('[data-one-at]')?.textContent ?? '').endsWith('2 of 2') && !!document.querySelector('[data-review-item=\"1\"][data-current]')");
    // Cut All: neither take kept, both red on the timeline; Keep One puts the pick back.
    await p.evaluate("document.querySelector('[data-take-cut]').click()");
    await p.until("!!document.querySelector('[data-take-cut-all]') && !document.querySelector('[data-retake-takes] [data-kept]')");
    expect((await found()).groups[1]!.best).toBe(-1);
    expect(await summary()).toStartWith("2 repeated lines, 3 takes to cut.");
    const g1 = (await found()).groups[1]!;
    await go("timeline.view", { start: g1.start - 1, end: g1.end + 1 });
    await Bun.sleep(200);
    const s1 = await other.core.session(other.handle);
    const xAt1 = (t: number) => header + ((t - s1.timeline.start) / (s1.timeline.end - s1.timeline.start)) * (box.w - header);
    for (const take of g1.takes) await p.until(`(([r, g]) => r > g)(${timelinePixel(xAt1((take.start + take.end) / 2), box.h - 6)}.split(',').map(Number))`);
    await p.evaluate("document.querySelector('[data-take-cut-all]').click()");
    await p.until("!document.querySelector('[data-take-cut-all]') && !!document.querySelector('[data-retake-takes] [data-kept]')");
    expect((await found()).groups[1]!.best).toBe(1);
    await p.evaluate("document.querySelector('[data-review-item=\"0\"]').click()");
    await p.until("(document.querySelector('[data-one-at]')?.textContent ?? '').endsWith('1 of 2')");
    expect(await p.evaluate<string>("document.querySelector('[data-retake-takes] [data-kept]').dataset.take")).toBe("0");
    expect(await p.evaluate<string>("document.querySelector('[data-take-by]').textContent")).toBe("Chosen by you");
    await p.evaluate("document.querySelectorAll('[data-take-keep]')[1].click()");
    await p.until("document.querySelector('[data-retake-takes] [data-kept]')?.dataset.take === '1'");
    // Playback plays in a preview: an offscreen one here.
    other.core.attachView(other.handle, { offscreen: { width: 320, height: 180 } }, { silent: true });
    await p.evaluate("document.querySelectorAll('[data-take-play]')[0].click()");
    for (let i = 0; i < 50 && !(await other.core.session(other.handle)).playing; i++) await Bun.sleep(20);
    // Playing starts a moment after the click: the take's end is kept until it has, then stops it.
    expect((await other.core.session(other.handle)).playing).toBe(true);
    expect((await other.core.session(other.handle)).playhead).toBeCloseTo(g.takes[0]!.start, 1);
    await go("playhead.set", { time: g.takes[0]!.end + 0.1 });
    for (let i = 0; i < 100 && (await other.core.session(other.handle)).playing; i++) await Bun.sleep(20);
    expect((await other.core.session(other.handle)).playing).toBe(false);
    other.core.detachView(other.handle);

    // Cut This One: the clips close up, and the marks of the group left move with them.
    const second = (await found()).groups[1]!;
    await go("timeline.view", { start: 0, end: second.end + 2 });
    await go("retakes.focus", { at: g.start });
    await p.until("(document.querySelector('[data-one-at]')?.textContent ?? '').endsWith('1 of 2')");
    await p.evaluate("document.querySelector('[data-one-cut]').click()");
    for (let i = 0; i < 100 && (await found()).groups.length !== 1; i++) await Bun.sleep(50);
    const moved = (await found()).groups[0]!;
    expect(moved.start).toBeLessThan(second.start - 0.5);
    const s2 = await other.core.session(other.handle);
    const xAt2 = (t: number) => header + ((t - s2.timeline.start) / (s2.timeline.end - s2.timeline.start)) * (box.w - header);
    const keptAt = (moved.takes[moved.best]!.start + moved.takes[moved.best]!.end) / 2;
    await p.until(`(([r, g]) => g > r)(${timelinePixel(xAt2(keptAt), box.h - 6)}.split(',').map(Number))`);
    // Where the group was, past the end of the take now kept, no mark is left behind.
    const gone = (second.takes[1]!.start + second.takes[1]!.end) / 2;
    if (gone > moved.end + 0.2) {
      const [r2, g2, b2] = (await p.evaluate<string>(timelinePixel(xAt2(gone), box.h - 6))).split(",").map(Number);
      expect(g2! > r2! + 20).toBe(false);
      void b2;
    }
    await other.core.undo(other.handle);
    await go("retakes.close");
    await p.until("!document.querySelector('[data-retake-review]')");
    await p.evaluate("document.querySelector('[data-ai=retakes]').click()");
    await p.until("!!document.querySelector('[data-retake-review]')");

    // A take cut by hand (a ripple delete on the timeline) with the review open: the marks left move too.
    {
      const before = (await found()).groups;
      await go("timeline.view", { start: 0, end: before[1]!.end + 2 });
      await go("timeline.rippleDelete", { ranges: [{ start: before[0]!.takes[0]!.start, end: before[0]!.takes[1]!.start }] });
      for (let i = 0; i < 100 && (await found()).groups.at(-1)?.start === before[1]!.start; i++) await Bun.sleep(50);
      const g2 = (await found()).groups.at(-1)!;
      expect(g2.start).toBeLessThan(before[1]!.start - 1);
      const s3 = await other.core.session(other.handle);
      const xAt3 = (t: number) => header + ((t - s3.timeline.start) / (s3.timeline.end - s3.timeline.start)) * (box.w - header);
      await p.until(`(([r, g]) => g > r + 20)(${timelinePixel(xAt3((g2.takes[g2.best]!.start + g2.takes[g2.best]!.end) / 2), box.h - 6)}.split(',').map(Number))`);
      await other.core.undo(other.handle);
    }

    // OpenAI as the judge: its picks once it has answered, with why.
    await other.core.setSecret("openai-api-key", "sk-test");
    await other.core.setPreference("retake-judge", "openai");
    const judge = (async (_url: string, init: RequestInit) => {
      const groups = (JSON.parse(String(init.body)) as { messages: { content: string }[] }).messages[1]!.content.split("\n\n");
      const picks = groups.map((x, n) => ({ group: n + 1, best: /Bluetooth/.test(x) ? 1 : 2, reason: "says it all" }));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ picks }) } }] }));
    }) as typeof fetch;
    globalThis.fetch = judge;
    await go("retakes.close");
    await p.until("!document.querySelector('[data-retake-review]')");
    await p.evaluate("document.querySelector('[data-ai=retakes]').click()");
    for (let i = 0; i < 100 && !(await found()).groups.every((x) => x.by === "openai"); i++) await Bun.sleep(50);
    expect((await found()).groups.map((x) => [x.best, x.by])).toEqual([
      [1, "openai"],
      [0, "openai"],
    ]);
    await p.evaluate("document.querySelector('[data-one-next]').click()");
    await p.until("(document.querySelector('[data-take-by]')?.textContent ?? '') === 'Picked by OpenAI: says it all'");
    await p.until("!document.querySelector('[data-retakes-judging]')");
    // Best Take changed with the review open: it shows (and Apply would cut) the new judge's picks at once.
    await other.core.setPreference("retake-judge", "beacon");
    await p.until("(document.querySelector('[data-take-by]')?.textContent ?? '') === 'Picked by Beacon'");
    await other.core.setPreference("retake-judge", "openai");
    await p.until("(document.querySelector('[data-take-by]')?.textContent ?? '') === 'Picked by OpenAI: says it all'");

    // Apply All: one undo step, the takes not kept gone from the transcript.
    const length = () => ticksToSeconds(projectDuration(other.core.doc(other.handle)));
    const before = length();
    const saved = (await found()).saved;
    const undo = (await other.core.history(other.handle)).undo.length;
    await p.evaluate("document.querySelector('[data-retakes-apply]').click()");
    await p.until("!document.querySelector('[data-retake-review]')");
    await arrived(() => length() < before);
    expect(before - length()).toBeCloseTo(saved, 2);
    expect((await other.core.history(other.handle)).undo.length - undo).toBe(1);
    const left = ((await other.core.query(other.handle, "transcript.get", { format: "words" })) as { text: string }[]).map((w) => w.text).join(" ");
    expect(left).toBe("Welcome to the video. so the next step is to open the settings. Then we click on Bluetooth and pair the keyboard. That's all for today.");
    await other.core.undo(other.handle);

    // When OpenAI can't answer (a bad key), the review says why and keeps Beacon's own picks.
    await other.core.forget(other.handle, "retakes", asset.id);
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "Incorrect API key provided" } }), { status: 401 })) as unknown as typeof fetch;
    await p.evaluate("document.querySelector('[data-ai=retakes]').click()");
    await p.until("(document.querySelector('[data-retakes-judging]')?.textContent ?? '').includes('Incorrect API key provided')", 10_000);
    expect((await found()).groups.map((x) => x.by)).toEqual(["beacon", "beacon"]);
    await p.evaluate("document.querySelector('[data-retakes-cancel]').click()");
    await p.until("!document.querySelector('[data-retake-review]')");
    // The key put right, the review opened again asks again.
    globalThis.fetch = judge;
    await p.evaluate("document.querySelector('[data-ai=retakes]').click()");
    for (let i = 0; i < 100 && !(await found()).groups.every((x) => x.by === "openai"); i++) await Bun.sleep(50);
    expect((await found()).groups.map((x) => x.by)).toEqual(["openai", "openai"]);
    await p.until("!document.querySelector('[data-retakes-judging]')");
    await p.evaluate("document.querySelector('[data-retakes-cancel]').click()");
    await p.until("!document.querySelector('[data-retake-review]')");
    expect(length()).toBeCloseTo(before, 3);
  } finally {
    globalThis.fetch = realFetch;
    p.close();
    await other.close();
  }
}, 180_000);

test.skipIf(skip)("safe areas on a 9:16 project: the picker offers the platforms for its shape, draws TikTok's zones, counts the captions under them and goes to the first; clear once moved; a box snaps to a zone's edge; None hides them", async () => {
  const cacheDir = join(dir, "safe-cache");
  const core = new LocalCore({ cacheDir });
  const path = join(dir, "short-safe.beproj");
  const h = await core.create({ path, settings: { width: 1080, height: 1920 } });
  const copy = join(dir, `safe-${Date.now()}.m4a`);
  copyFileSync(join(FIXTURES, "audio.m4a"), copy);
  const { assets, jobs } = await core.import(h, [copy], { at: 0 });
  for (const j of jobs) await core.cancelJob(j).catch(() => {});
  const asset = core.doc(h).assets[assets[0]!]!;
  const words = "So this is a short about safe areas and where captions should go".split(" ").map((text, i) => ({ text, start: 1 + i * 0.5, end: 1.4 + i * 0.5, p: 1 }));
  mkdirSync(join(cacheDir, "derived"), { recursive: true });
  writeFileSync(new DerivedData(core.registry, cacheDir, () => ({}) as never).cacheFile(asset, core.registry.jobAnalyzers.get("transcript")!), JSON.stringify({ streams: { 0: { model: "test", language: "en", words, speech: [[1, 8]] } } }));
  await core.run(h, "captions.create", {});
  await core.close(h);
  const other = await serveUi(path, { cacheDir });
  const p = await openPage(other.url);
  try {
    const go = (command: string, args: unknown = {}) => other.core.run(other.handle, command, args);
    const shownNow = async () => (await other.core.session(other.handle)).features["safe-areas"];
    const bands = () => p.evaluate<number[][]>("[...document.querySelectorAll('[data-canvas-overlay] svg line')].filter((l) => +l.getAttribute('stroke-width') > 10).map((l) => [+l.getAttribute('x1'), +l.getAttribute('x2')])");
    await p.until("!!document.querySelector('[data-safe-area-select]')");
    expect(await p.evaluate<string[]>("[...document.querySelectorAll('[data-safe-area-select] option')].map((o) => o.value)")).toEqual(["", "tiktok", "reels", "shorts"]);
    expect(await bands()).toEqual([]);
    await p.evaluate("(() => { const s = document.querySelector('[data-safe-area-select]'); s.value = 'tiktok'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await p.until("[...document.querySelectorAll('[data-canvas-overlay] svg line')].filter((l) => +l.getAttribute('stroke-width') > 10).length === 6");
    expect(await shownNow()).toEqual({ layout: "tiktok" });
    // Every caption sits under TikTok's caption band: counted, and a click goes to the first, selected.
    const captions = other.core.doc(other.handle).tracks.flatMap((t) => t.clips).filter((c) => c.type === "caption").sort((a, b) => a.start - b.start);
    await p.until(`document.querySelector('[data-safe-issues]')?.dataset.safeIssues === '${captions.length}'`);
    expect(await p.evaluate<string>("document.querySelector('[data-safe-issues]').textContent")).toBe(`⚠ ${captions.length} under TikTok's UI`);
    await p.evaluate("document.querySelector('[data-safe-issues]').click()");
    await arrived(() => false, 300);
    const s = await other.core.session(other.handle);
    expect(s.selection).toEqual([captions[0]!.id]);
    expect(s.playhead).toBeCloseTo(ticksToSeconds(captions[0]!.start), 2);
    await go("captions.style", { style: { anchorY: "middle", offsetY: -300 } });
    await p.until("!document.querySelector('[data-safe-issues]')");
    // A key says what the colours are while a layout is shown.
    expect(await p.evaluate<string>("document.querySelector('[data-safe-key]')?.textContent ?? ''")).toBe("Platform UIHeadroomEye line");
    // A click on one in the key hides it on the canvas, and another shows it again.
    const dashes = "[...document.querySelectorAll('[data-canvas-overlay] svg line')].filter((l) => l.getAttribute('stroke-width') === '1.5').length";
    const shownDashes = await p.evaluate<number>(dashes);
    expect(shownDashes).toBeGreaterThan(5);
    await p.evaluate("document.querySelector('[data-safe-key-part=eyeLine]').click()");
    await p.until(`${dashes} === 0`);
    expect(await p.evaluate<string>("document.querySelector('[data-safe-key-part=eyeLine]').getAttribute('aria-pressed')")).toBe("false");
    expect(await shownNow()).toEqual({ layout: "tiktok", hidden: ["eyeLine"] });
    await p.evaluate("document.querySelector('[data-safe-key-part=eyeLine]').click()");
    await p.until(`${dashes} === ${shownDashes}`);
    // A text box's right side, dragged three points short of the right edge's zone, lands on it.
    await go("edit.addAnnotation", { preset: "text", time: 1 });
    const callout = other.core.doc(other.handle).tracks.flatMap((t) => t.clips).find((c) => c.type === "callout")!;
    const handle = `[data-handle="e"][data-clip="${callout.id}"]`;
    await p.until(`!!document.querySelector('${handle}')`);
    const wide = await p.evaluate<number>(`document.querySelector('${handle}').getBoundingClientRect().x`);
    // Narrower than the canvas, wide enough on screen that the rotate dot isn't over the side handle.
    await go("clip.set", { clips: [callout.id], props: { callout: { width: 700 } } });
    await p.until(`document.querySelector('${handle}').getBoundingClientRect().x < ${wide - 20}`);
    const overlay = await p.evaluate<number>("document.querySelector('[data-canvas-overlay]').getBoundingClientRect().x");
    const edge = overlay + Math.max(...(await bands()).map((b) => b[0]!));
    const [x0, y] = await p.evaluate<[number, number]>(`(() => { const r = document.querySelector('${handle}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    expect(Math.abs(x0 - edge)).toBeGreaterThan(10);
    await p.down(x0, y);
    for (let i = 1; i <= 8; i++) {
      await p.move(x0 + ((edge - 3 - x0) * i) / 8, y);
      await Bun.sleep(16);
    }
    await p.up(edge - 3, y);
    await Bun.sleep(300);
    const after = await p.evaluate<number>(`(() => { const r = document.querySelector('${handle}').getBoundingClientRect(); return r.x + r.width / 2; })()`);
    expect(after).toBeCloseTo(edge, 0);
    // None hides them, and the project no longer keeps one.
    await p.evaluate("(() => { const s = document.querySelector('[data-safe-area-select]'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await p.until("[...document.querySelectorAll('[data-canvas-overlay] svg line')].every((l) => +l.getAttribute('stroke-width') <= 10)");
    expect(await shownNow()).toBeUndefined();
    expect(existsSync(join(path, "editor.json"))).toBe(false);
    expect(await p.evaluate<boolean>("!!document.querySelector('[data-safe-key]')")).toBe(false);
  } finally {
    p.close();
    await other.close();
  }
}, 60_000);

test.skipIf(skip)("a 16:9 project saved showing YouTube's safe areas (since removed) opens with none: no picker, no zones drawn", async () => {
  const cacheDir = join(dir, "wide-safe-cache");
  const core = new LocalCore({ cacheDir });
  const path = join(dir, "wide-safe.beproj");
  const h = await core.create({ path, settings: { width: 1920, height: 1080 } });
  await core.run(h, "edit.addAnnotation", { preset: "text", time: 0, duration: 4 });
  await core.close(h);
  writeFileSync(join(path, "editor.json"), JSON.stringify({ features: { "safe-areas": { layout: "youtube" } } }));
  const other = await serveUi(path, { cacheDir });
  const p = await openPage(other.url);
  try {
    await p.until("!!document.querySelector('[data-canvas-overlay]')");
    await Bun.sleep(500);
    expect(await p.evaluate<boolean>("!!document.querySelector('[data-safe-areas]')")).toBe(false);
    expect(await p.evaluate<number>("[...document.querySelectorAll('[data-canvas-overlay] svg line')].filter((l) => +l.getAttribute('stroke-width') > 10).length")).toBe(0);
  } finally {
    p.close();
    await other.close();
  }
}, 60_000);

test.skipIf(skip)("Captions makes caption clips from the transcript and shows the first; its text is edited in place and a style change restyles every caption, each one undo step", async () => {
  await select([]);
  await run("panel.show", { tool: "ai" });
  for (const end = Date.now() + 120_000; !((await ui.core.query(ui.handle, "transcript.get", { format: "words" })) as unknown[]).length && Date.now() < end; ) await Bun.sleep(500);
  await page.until("!!document.querySelector('[data-ai=captions]')");
  const captions = () => clips().filter((c) => c.type === "caption");
  const undo = async () => (await ui.core.history(ui.handle)).undo.length;
  const steps = await undo();
  await page.evaluate("document.querySelector('[data-ai=captions]').click()");
  await arrived(() => captions().length > 0);
  expect(captions().length).toBeGreaterThan(10);
  expect(ui.core.doc(ui.handle).tracks.at(-1)!.name).toBe("Captions");
  expect(await undo()).toBe(steps + 1);
  const first = captions()[0]!;
  expect((await session()).selection).toEqual([first.id]);
  await page.until("!!document.querySelector('textarea')");
  // Retyped and confirmed with Return: the caption says it, with its words' times kept when the count is the same.
  const before = (first.props.caption as { words: { text: string; start: number }[] }).words;
  await page.evaluate("document.querySelector('textarea').focus()");
  await type(before.map((w, i) => (i === 0 ? "Fixed" : w.text)).join(" "));
  await page.key("Enter", "Enter");
  await arrived(() => (clip(first.id).props.caption as { words: { text: string }[] }).words[0]!.text === "Fixed");
  const after = (clip(first.id).props.caption as { words: { text: string; start: number }[] }).words;
  expect(after.map((w) => w.start)).toEqual(before.map((w) => w.start));
  // Top restyles all of them in one step.
  const edits = await undo();
  await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Top').click()");
  const look = () => ui.core.doc(ui.handle).tracks.find((t) => t.name === "Captions")!.props!.captionStyle as { anchorY: string };
  await arrived(() => look().anchorY === "top");
  expect(look().anchorY).toBe("top");
  expect(await undo()).toBe(edits + 1);
  for (let n = (await undo()) - steps; n > 0; n--) await ui.core.undo(ui.handle);
  expect(captions().length).toBe(0);
  await run("panel.show", { tool: null });
}, 150_000);

test.skipIf(skip)("Dynamic Captions: a look from the Look menu (which then shows it, until a setting changes), a word clicked into a keyword, word-by-word reveal and a decoration from the Words and Keywords rows, each one undo step", async () => {
  await select([]);
  for (const end = Date.now() + 120_000; !((await ui.core.query(ui.handle, "transcript.get", { format: "words" })) as unknown[]).length && Date.now() < end; ) await Bun.sleep(500);
  const undo = async () => (await ui.core.history(ui.handle)).undo.length;
  const steps = await undo();
  const ids = (await run("captions.create", { maxWords: 4 })).results[0] as string[];
  const first = ids[0]!;
  await select([first]);
  await run("inspector.tab", { tab: "caption" });
  await page.until("!!document.querySelector('[data-caption-preset]')");
  // No Make Headline or Find Headlines (the user saw no use in them).
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-caption-headline], [data-caption-find-headlines]')")).toBe(false);
  const style = () => ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === first))!.props!.captionStyle as { reveal: string; enter: string; uppercase: boolean; emphasis: { decoration: string } };
  const choose = (sel: string, value: string) => page.evaluate(`(() => { const s = document.querySelector('${sel}'); s.value = '${value}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  let n = await undo();
  // The Look menu is a list of pictures, each look drawn by Beacon; hovering one previews it, adding no undo step.
  await page.click(...(await centre("[data-caption-preset]")));
  await page.until("document.querySelectorAll('[role=listbox] [data-option-art]').length >= 8");
  await page.hover(...(await centre("[role=listbox] [data-option=karaoke]")));
  await Bun.sleep(200);
  expect(await undo()).toBe(n);
  await page.click(...(await centre("[role=listbox] [data-option=word-pop]")));
  await arrived(() => style().enter === "pop");
  expect(style()).toMatchObject({ reveal: "word", enter: "pop", uppercase: true });
  expect(await undo()).toBe(n + 1);
  // The menu shows the look picked (it went back to "Choose a look…"), until a setting is changed from it.
  await page.until("document.querySelector('[data-caption-preset]').dataset.value === 'word-pop'");
  // A word chip makes that word a keyword, and again a plain word.
  n = await undo();
  await page.evaluate("document.querySelector('[data-caption-word=\"1\"]').click()");
  const em = () => (clip(first).props.caption as { words: { em?: boolean }[] }).words.filter((w) => w.em).length;
  await arrived(() => em() === 1);
  expect(await undo()).toBe(n + 1);
  await page.until("!!document.querySelector('[data-caption-word=\"1\"][data-em]')");
  // Fewer settings show at first: Box and Highlight, Outline, Shadow, Words and Keywords are folded until opened.
  for (const f of ["caption-box", "caption-outline", "caption-shadow", "caption-words", "caption-keywords"]) expect(await page.evaluate<string>(`document.querySelector('[data-fold="${f}"]').getAttribute('aria-expanded')`)).toBe("false");
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-caption-reveal]')")).toBe(false);
  await page.click(...(await centre('[data-fold="caption-words"]')));
  await page.until("!!document.querySelector('[data-caption-reveal]')");
  await choose("[data-caption-reveal]", "phrase");
  await arrived(() => style().reveal === "phrase");
  await page.until("document.querySelector('[data-caption-preset]').dataset.value === ''");
  await page.click(...(await centre('[data-fold="caption-keywords"]')));
  await page.until("!!document.querySelector('[data-caption-decoration]')");
  await choose("[data-caption-decoration]", "ellipse");
  await arrived(() => style().emphasis.decoration === "ellipse");
  expect(await undo()).toBe(n + 3);
  // Drawn: the keyword's ring and the caption show on the canvas.
  await run("playhead.set", { time: ticksToSeconds(clip(first).start) + 0.6 });
  await page.screenshot(join(dir, "dynamic-captions.png"));
  await page.evaluate("document.querySelector('[data-caption-word=\"1\"]').click()");
  await arrived(() => em() === 0);
  // Drop Shadow on a caption turns its own shadow on, and the status line says so.
  await select([first]);
  await run("panel.show", { tool: "visualEffects" });
  await page.until(`!!document.querySelector('[data-item="effect:drop-shadow"]')`);
  await page.dblclick(...(await centre('[data-item="effect:drop-shadow"]')));
  await page.until("(document.querySelector('[data-status]')?.textContent ?? '').includes('a shadow of their own')");
  await run("panel.show", { tool: null });
  for (let k = (await undo()) - steps; k > 0; k--) await ui.core.undo(ui.handle);
  expect(clips().filter((c) => c.type === "caption").length).toBe(0);
  await select([]);
}, 150_000);

test.skipIf(skip)("Camera Angle: the AI tile puts an Angle clip over the camera on an Angles track and shows its tab: the angle as blueprints (one picked is one undo step), Handheld or Locked a toggle, room photos from Add Photos…, the price on Generate", async () => {
  await select([]);
  const camera = clips().find((c) => c.type === "video")!;
  await run("playhead.set", { time: ticksToSeconds(camera.start) + 0.5 });
  await run("panel.show", { tool: "ai" });
  await page.until("!!document.querySelector('[data-ai=angles]')");
  await page.evaluate("document.querySelector('[data-ai=angles]').click()");
  const angle = () => clips().find((c) => c.type === "angle");
  await arrived(() => !!angle());
  const track = ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === angle()!.id))!;
  expect(track.name).toBe("Angles");
  expect(ticksToSeconds(angle()!.duration)).toBeLessThanOrEqual(3);
  await page.until("!!document.querySelector('[data-angle-view]')");
  expect(await page.evaluate<string>("document.querySelector('[data-angle-room-hint]').textContent")).toContain("Optional: up to four photos of your room");
  // No price is shown; Handheld or Locked is a toggle.
  await page.until("document.querySelector('[data-angle-generate]')?.textContent === 'Generate'");
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-angle-cost]')")).toBe(false);
  expect(await page.evaluate<string>("document.querySelector('[data-angle-move] [aria-checked=true]').dataset.option")).toBe("handheld");
  const steps = (await ui.core.history(ui.handle)).undo.length;
  // The angles are a list of blueprints; one picked is one undo step.
  await page.click(...(await centre("[data-angle-view]")));
  await page.until("document.querySelectorAll('[role=listbox] [data-option] img').length === 6");
  await page.click(...(await centre("[role=listbox] [data-option=wide]")));
  await arrived(() => (angle()!.props.angle as { view: string }).view === "wide");
  expect((await ui.core.history(ui.handle)).undo.length).toBe(steps + 1);
  await page.click(...(await centre("[data-angle-move] [data-option=locked]")));
  await arrived(() => (angle()!.props.angle as { move: string }).move === "locked");
  // Room photos come from Add Photos… (anywhere on the Mac), never a list of the project's images; listed once added.
  expect(await page.evaluate<number>("document.querySelectorAll('[data-angle-photo]').length")).toBe(0);
  const room = join(dir, "room.png");
  writeFileSync(room, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  ui.chooseFile(room);
  await page.click(...(await centre("[data-angle-photo-add]")));
  const photos = () => (ui.core.doc(ui.handle).tracks.find((t) => t.id === track.id)!.props?.angleRoom as { photos?: string[] } | undefined)?.photos ?? [];
  await arrived(() => photos().length === 1);
  await page.until("document.querySelectorAll('[data-angle-photo]').length === 1");
  expect(await page.evaluate<string>("document.querySelector('[data-angle-photo]').textContent")).toContain("room");
  await page.click(...(await centre("[data-angle-photo-remove]")));
  await arrived(() => photos().length === 0);
  await page.screenshot(join(dir, "camera-angle.png"));
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps + 1; n > 0; n--) await ui.core.undo(ui.handle);
  expect(angle()).toBeUndefined();
  await run("panel.show", { tool: null });
  await select([]);
}, 60_000);

test.skipIf(skip)("Border is a property of video and images on the Visual tab, not an effect tile; annotations don't have it", async () => {
  await run("panel.show", { tool: "visualEffects" });
  await page.until("document.querySelectorAll('[data-art]').length > 0");
  expect(await has("[data-art=border]")).toBe(false);
  const label = `[...document.querySelectorAll('span')].some((s) => s.textContent === 'Border')`;
  await select([screen.id]);
  await run("inspector.tab", { tab: "transform" });
  await page.until(label);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await run("clip.set", { clips: [screen.id], props: { border: { thickness: 12 } } });
  expect(clip(screen.id).props.border).toEqual({ thickness: 12, color: [1, 1, 1, 1] });
  await ui.core.undo(ui.handle);
  expect((await ui.core.history(ui.handle)).undo.length).toBe(steps);
  await select([callout.id]);
  await run("inspector.tab", { tab: "transform" });
  await Bun.sleep(300);
  expect(await page.evaluate<boolean>(label)).toBe(false);
  await select([]);
  await run("panel.show", { tool: null });
});

const MIC = join(FIXTURES, "take.brec/microphone.wav");
const MODEL = join(homedir(), "Library/Caches/Beacon/models/ggml-large-v3-turbo-q5_0.bin");

test.skipIf(skip || !existsSync(MIC) || !existsSync(MODEL))("Captions asked for before the transcript exists start it, say so with its progress, and are made when it is done", async () => {
  // Imported where the speech model isn't, so no transcript is made; then opened where it is.
  const path = join(dir, "untranscribed.beproj");
  const bare = new LocalCore({ cacheDir: join(dir, "bare-cache") });
  const h = await bare.create({ path });
  expect((await bare.import(h, [MIC])).needs).toEqual(["whisper-model"]);
  await bare.close(h);
  const cacheDir = join(dir, "model-cache");
  mkdirSync(join(cacheDir, "models"), { recursive: true });
  symlinkSync(MODEL, join(cacheDir, "models", "ggml-large-v3-turbo-q5_0.bin"));
  const other = await serveUi(path, { cacheDir });
  const p = await openPage(other.url);
  try {
    await p.until("document.querySelectorAll('[data-asset]').length >= 1", 15000);
    await other.core.run(other.handle, "panel.show", { tool: "ai" });
    await p.until("!!document.querySelector('[data-ai=captions]')");
    await p.evaluate("document.querySelector('[data-ai=captions]').click()");
    await p.until("/Transcribing/.test(document.querySelector('[data-captions-waiting]')?.textContent ?? '')", 5000);
    const captions = () => other.core.doc(other.handle).tracks.flatMap((t) => t.clips).filter((c) => c.type === "caption");
    await arrived(() => captions().length > 0, 60_000);
    expect(captions().length).toBeGreaterThan(0);
    await p.until("!document.querySelector('[data-captions-waiting]')");
    expect((await other.core.session(other.handle)).selection).toEqual([captions()[0]!.id]);
  } finally {
    p.close();
    await other.close();
  }
}, 90_000);

test.skipIf(skip)("Captions over an in/out range (else the selected clips' span) captions only that span, keeping the captions outside it", async () => {
  for (const end = Date.now() + 120_000; !((await ui.core.query(ui.handle, "transcript.get", { format: "words" })) as unknown[]).length && Date.now() < end; ) await Bun.sleep(500);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const words = (c: { props: Record<string, unknown> }) => (c.props.caption as { words: unknown[] }).words.length;
  const captions = () => clips().filter((c) => c.type === "caption").sort((a, b) => a.start - b.start);
  try {
    // Long captions everywhere first, then the tile over a range: short ones in it, the long ones kept outside.
    await run("captions.create", { maxWords: 12 });
    const before = captions();
    expect(before.length).toBeGreaterThan(2);
    const [a, b] = [ticksToSeconds(before[1]!.start), ticksToSeconds(before.at(-1)!.start)];
    await run("range.set", { in: a, out: b });
    await run("panel.show", { tool: "ai" });
    await page.until("!!document.querySelector('[data-ai=captions]')");
    await page.evaluate("document.querySelector('[data-ai=captions]').click()");
    await arrived(() => captions().some((c) => ticksToSeconds(c.start) >= a && words(c) <= 3 && !before.some((x) => x.id === c.id)));
    const after = captions();
    const inside = after.filter((c) => ticksToSeconds(c.start) >= a && ticksToSeconds(c.start) < b);
    expect(inside.every((c) => words(c) <= 3 && !before.some((x) => x.id === c.id))).toBe(true);
    // Outside the range: the same captions as before.
    expect(after.filter((c) => ticksToSeconds(c.start) < a || ticksToSeconds(c.start) >= b).map((c) => c.id)).toEqual(before.filter((c) => ticksToSeconds(c.start) < a || ticksToSeconds(c.start) >= b).map((c) => c.id));
    // None overlap, and the first new one is selected.
    for (const [i, c] of after.entries()) if (after[i + 1]) expect(c.start + c.duration).toBeLessThanOrEqual(after[i + 1]!.start);
    expect((await session()).selection).toEqual([inside[0]!.id]);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Captions");
    // No range: the selected clips' span.
    await run("range.clear");
    await ui.core.undo(ui.handle);
    const [first] = captions();
    const under = clips().find((c) => c.type !== "caption" && c.start <= first!.start && c.start + c.duration >= first!.start + first!.duration)!;
    await select([under.id]);
    await run("captions.add", {});
    const spanned = captions().filter((c) => c.start >= under.start && c.start < under.start + under.duration);
    expect(spanned.length).toBeGreaterThan(0);
    expect(spanned.every((c) => words(c) <= 3)).toBe(true);
  } finally {
    await run("range.clear").catch(() => {});
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await run("panel.show", { tool: null });
    await select([]);
  }
}, 150_000);

test.skipIf(skip)("a caption on the canvas: dragging moves every caption (snapping to the middle), a side handle narrows its lines, and a double-click types into it", async () => {
  for (const end = Date.now() + 120_000; !((await ui.core.query(ui.handle, "transcript.get", { format: "words" })) as unknown[]).length && Date.now() < end; ) await Bun.sleep(500);
  const ids = (await run("captions.create", {})).results[0] as string[];
  const style = () => ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === ids[0]))!.props!.captionStyle as { anchorY: string; offsetY: number; offsetX: number; maxWidth: number };
  const first = clip(ids[0]!);
  const words = () => (clip(ids[0]!).props.caption as { words: { text: string; start: number }[] }).words;
  await run("playhead.set", { time: ticksToSeconds(first.start + first.duration / 2) });
  await select([first.id]);
  await page.until(`!!document.querySelector('[data-handle="e"][data-clip="${first.id}"]')`);
  // Captions have side handles only: no corners, no rotation.
  expect(await has(`[data-handle="se"][data-clip="${first.id}"]`)).toBe(false);
  expect(await has(`[data-handle="rotate"][data-clip="${first.id}"]`)).toBe(false);
  const [ex, ey] = await centre(`[data-handle="e"][data-clip="${first.id}"]`);
  const [wx] = await centre(`[data-handle="w"][data-clip="${first.id}"]`);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  // Up by a third of the canvas: still kept to the bottom, further in, one undo step for every caption.
  const before = style().offsetY;
  await page.drag([(ex + wx) / 2, ey], [(ex + wx) / 2 + 3, ey - 120]);
  await arrived(() => style().offsetY > before + 50);
  expect(style().anchorY).toBe("bottom");
  // Snapped back to the centre across.
  expect(style().offsetX).toBe(0);
  expect((await ui.core.history(ui.handle)).undo.length).toBe(steps + 1);
  // The right handle dragged in narrows the lines.
  await page.until(`!!document.querySelector('[data-handle="e"][data-clip="${first.id}"]')`);
  const [hx, hy] = await centre(`[data-handle="e"][data-clip="${first.id}"]`);
  await page.drag([hx, hy], [hx - 20, hy]);
  await arrived(() => style().maxWidth < 0.8);
  expect(style().maxWidth).toBeLessThan(0.8);
  // Double-clicked: typed in place, the words keep their times.
  const [cx, cy] = await page.evaluate<[number, number]>(`(() => { const g = [...document.querySelectorAll('[data-clip="${first.id}"]')].map(e => e.getBoundingClientRect()); return [(g[0].x + g[1].x) / 2 + g[0].width / 2, g[0].y + g[0].height / 2]; })()`);
  await page.evaluate(`(() => { const el = document.elementFromPoint(${cx}, ${cy}); for (const t of ['pointerdown','mousedown']) el.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: ${cx}, clientY: ${cy}, button: 0, detail: 2, pointerId: 1 })); })()`);
  await page.until(`document.activeElement?.getAttribute('aria-label') === 'Text'`);
  const times = words().map((w) => w.start);
  const typed = ["Edited", ...words().slice(1).map((w) => w.text)].join(" ");
  // The double-click picked the word under it: all of the line, as ⌘A does, then typed over.
  await page.evaluate("document.execCommand('selectAll')");
  await page.evaluate(`document.execCommand('insertText', false, ${JSON.stringify(typed)})`);
  await arrived(() => words()[0]!.text === "Edited");
  expect(words().map((w) => w.start)).toEqual(times);
  await page.key("Escape", "Escape");
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps + 1; n > 0; n--) await ui.core.undo(ui.handle);
  expect(clips().filter((c) => c.type === "caption").length).toBe(0);
});

test.skipIf(skip)("⌥-dragging a caption places it on its own; ⌥⇧ places it and those after it; Use shared puts it back; with several selected, all take its place", async () => {
  for (const end = Date.now() + 120_000; !((await ui.core.query(ui.handle, "transcript.get", { format: "words" })) as unknown[]).length && Date.now() < end; ) await Bun.sleep(500);
  const ids = (await run("captions.create", {})).results[0] as string[];
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const own = (id: string) => clip(id).props.captionPlace as { offsetY: number } | undefined;
  const shared = () => ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === ids[0]))!.props!.captionStyle as { offsetY: number };
  const dragUp = async (id: string, mods: ("alt" | "shift")[]) => {
    const c = clip(id);
    await run("playhead.set", { time: ticksToSeconds(c.start + c.duration / 2) });
    await select([id]);
    await page.until(`!!document.querySelector('[data-handle="e"][data-clip="${id}"]')`);
    const [ex, ey] = await centre(`[data-handle="e"][data-clip="${id}"]`);
    const [wx] = await centre(`[data-handle="w"][data-clip="${id}"]`);
    await page.drag([(ex + wx) / 2, ey], [(ex + wx) / 2 + 3, ey - 120], mods);
  };
  const before = shared().offsetY;
  await dragUp(ids[2]!, ["alt"]);
  await arrived(() => (own(ids[2]!)?.offsetY ?? 0) > before + 50);
  expect(own(ids[2]!)!.offsetY).toBeGreaterThan(before + 50);
  expect(shared().offsetY).toBe(before);
  expect(own(ids[3]!)).toBeUndefined();
  await page.until("!!document.querySelector('[data-caption-own]')");
  // From the sixth on, all of them.
  await dragUp(ids[5]!, ["alt", "shift"]);
  await arrived(() => !!own(ids.at(-1)!));
  expect(ids.slice(5).every((id) => !!own(id))).toBe(true);
  expect(own(ids[4]!)).toBeUndefined();
  // Put back: it follows the shared place again.
  await select([ids[2]!]);
  await page.until("!!document.querySelector('[data-caption-own] button')");
  await page.evaluate("document.querySelector('[data-caption-own] button').click()");
  await arrived(() => !own(ids[2]!));
  expect(own(ids[2]!)).toBeUndefined();
  // Several selected: ⌥-dragging one gives them all its place, in one undo step.
  const four = [ids[0]!, ids[1]!, ids[3]!, ids[4]!];
  const c = clip(ids[1]!);
  await run("playhead.set", { time: ticksToSeconds(c.start + c.duration / 2) });
  await select(four);
  await page.until(`!!document.querySelector('[data-handle="e"][data-clip="${ids[1]}"]')`);
  const [ex, ey] = await centre(`[data-handle="e"][data-clip="${ids[1]}"]`);
  const [wx] = await centre(`[data-handle="w"][data-clip="${ids[1]}"]`);
  const undos = (await ui.core.history(ui.handle)).undo.length;
  await page.drag([(ex + wx) / 2, ey], [(ex + wx) / 2 + 3, ey - 120], ["alt"]);
  await arrived(() => four.every((id) => (own(id)?.offsetY ?? 0) > before + 50));
  expect(four.map((id) => own(id))).toEqual(four.map(() => own(ids[1]!)));
  expect(own(ids[2]!)).toBeUndefined();
  expect(shared().offsetY).toBe(before);
  expect((await session()).selection.toSorted()).toEqual(four.toSorted());
  expect((await ui.core.history(ui.handle)).undo.length).toBe(undos + 1);
  await ui.core.undo(ui.handle);
  expect(four.every((id) => !own(id))).toBe(true);
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps + 1; n > 0; n--) await ui.core.undo(ui.handle);
  expect(clips().filter((c) => c.type === "caption").length).toBe(0);
});

test.skipIf(skip)("Delete acts on what was selected last: a range made after a clip is selected deletes the range; a clip clicked after the range deletes the clip", async () => {
  const before = clips().length;
  await select([callout.id]);
  await run("range.set", { in: 0.5, out: 1 });
  expect((await session()).selection).toEqual([]);
  await run("edit.delete");
  // The range went from the callout's track; the callout itself is still there either side of it.
  const track = ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === callout.id))!;
  expect(track.clips.some((c) => ticksToSeconds(c.start) <= 0.75 && ticksToSeconds(c.start + c.duration) > 0.75)).toBe(false);
  expect(clip(callout.id)).toBeDefined();
  await ui.core.undo(ui.handle);
  // The other way round: the clip, chosen last, goes; the range stays.
  await run("range.set", { in: 0.5, out: 1 });
  await select([callout.id]);
  await run("edit.delete");
  expect(clips().some((c) => c.id === callout.id)).toBe(false);
  expect((await session()).range).not.toBeNull();
  await ui.core.undo(ui.handle);
  await run("range.clear");
  expect(clips().length).toBe(before);
});

test.skipIf(skip)("Unlink Recording unlinks every selected recording by its key (⌘L), in one undo", async () => {
  const before = clips().length;
  await ui.core.import(ui.handle, [RECORDING]);
  const linked = clips().filter((c) => c.linkId);
  expect(new Set(linked.map((c) => c.linkId)).size).toBe(2);
  await select(linked.map((c) => c.id));
  await page.key("l", "KeyL", ["meta"]);
  await arrived(() => !clips().some((c) => c.linkId));
  expect(clips().filter((c) => c.linkId)).toEqual([]);
  await ui.core.undo(ui.handle);
  await ui.core.shortcutSet("edit.unlink", [{ key: "u", modifiers: ["control", "option"] }]);
  await select(linked.map((c) => c.id));
  await page.key("u", "KeyU", ["ctrl", "alt"]);
  await arrived(() => !clips().some((c) => c.linkId));
  expect(clips().filter((c) => c.linkId)).toEqual([]);
  await page.screenshot(join(dir, "unlinked.png"));
  expect(await ui.core.undo(ui.handle)).toBe("Unlink Recording");
  expect(new Set(clips().filter((c) => c.linkId).map((c) => c.linkId)).size).toBe(2);
  await ui.core.shortcutReset("edit.unlink");
  await ui.core.undo(ui.handle);
  await select([]);
  expect(clips().length).toBe(before);
}, 30000);

test.skipIf(skip)("deleting a caption's text character by character keeps the cursor where it is (the field's default text isn't rewritten)", async () => {
  for (const end = Date.now() + 120_000; !((await ui.core.query(ui.handle, "transcript.get", { format: "words" })) as unknown[]).length && Date.now() < end; ) await Bun.sleep(500);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const ids = (await run("captions.create", {})).results[0] as string[];
  await select([ids[0]!]);
  await run("panel.show", { properties: true });
  await page.until("!!document.querySelector('textarea')");
  await page.evaluate("(() => { const t = document.querySelector('textarea'); t.focus(); t.setSelectionRange(6, 6); })()");
  const caret = () => page.evaluate<number>("document.querySelector('textarea').selectionStart");
  // WebKit moves a focused field's caret to the end when its default text is rewritten, as React does to a
  // controlled one on every key (Chromium doesn't): it must stay as it was.
  const original = await page.evaluate<string>("document.querySelector('textarea').defaultValue");
  const first = clip(ids[0]!);
  for (const at of [5, 4, 3]) {
    await page.key("Backspace", "Backspace", [], ["deleteBackward"]);
    // The app keeps changing while one types: the playhead, other edits.
    await run("playhead.set", { time: ticksToSeconds(first.start) + at / 100 });
    await run("track.set", { track: ui.core.doc(ui.handle).tracks[0]!.id, name: `T${at}` });
    await Bun.sleep(150);
    expect(await caret()).toBe(at);
    expect(await page.evaluate<string>("document.querySelector('textarea').defaultValue")).toBe(original);
  }
  await page.key("Escape", "Escape");
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await select([]);
}, 150_000);

test.skipIf(skip)("⌥-dragging a video clip's start out holds its first frame before it (with ⇧ past the timeline's start), as ⌥-dragging its end holds its last frame after it", async () => {
  await select([]);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const from = ticksToSeconds(clip(screen.id).start);
  // At the timeline's start, ⌥⇧ dragged past it makes room: the frame at 0, the clip and its sound moved on.
  await run("timeline.view", { start: 0, end: 12 });
  await Bun.sleep(300);
  if (from === 0) {
    await run("playhead.set", { time: 6 });
    const zero = await timelinePlaces(screen.id);
    const at0 = zero.box.y + zero.y + zero.h / 2;
    await page.drag([zero.box.x + zero.xAt(0) + 2, at0], [zero.box.x + zero.xAt(0) - (zero.xAt(1) - zero.xAt(0)), at0], ["alt", "shift"]);
    const track0 = () => ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === screen.id))!;
    await arrived(() => track0().clips.some((c) => c.type === "still"));
    const held = track0().clips.find((c) => c.type === "still")!;
    expect(ticksToSeconds(held.start)).toBe(0);
    expect(ticksToSeconds(clip(screen.id).start)).toBeCloseTo(ticksToSeconds(held.duration), 3);
    await ui.core.undo(ui.handle);
    await Bun.sleep(200);
  }
  await run("timeline.insertSpace", { at: from, duration: 2 });
  const s = from + 2;
  const e = ticksToSeconds(clip(screen.id).start + clip(screen.id).duration);
  await run("timeline.view", { start: 0, end: 12 });
  await Bun.sleep(300);
  const { y, h, xAt, box } = await timelinePlaces(screen.id);
  const row = box.y + y + h / 2;
  const trackId = ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.id === screen.id))!.id;
  const track = () => ui.core.doc(ui.handle).tracks.find((t) => t.id === trackId)!;
  const stills = () => track().clips.filter((c) => c.type === "still");

  await page.drag([box.x + xAt(s) + 2, row], [box.x + xAt(s - 1), row], ["alt"]);
  await arrived(() => stills().length === 1);
  const before = stills()[0]!;
  expect(ticksToSeconds(before.start)).toBeCloseTo(s - 1, 1);
  expect(ticksToSeconds(before.start + before.duration)).toBeCloseTo(s, 3);
  expect(before.mediaStart ?? 0).toBe(clip(screen.id).mediaStart ?? 0);
  expect(ticksToSeconds(clip(screen.id).start)).toBeCloseTo(s, 3);
  await ui.core.undo(ui.handle);
  await Bun.sleep(200);

  await run("timeline.view", { start: e - 6, end: e + 6 });
  await Bun.sleep(300);
  const end = await timelinePlaces(screen.id);
  await page.drag([box.x + end.xAt(e) - 2, row], [box.x + end.xAt(e + 1), row], ["alt", "shift"]);
  await arrived(() => stills().length === 1);
  expect(ticksToSeconds(stills()[0]!.start)).toBeCloseTo(e, 3);
  await ui.core.undo(ui.handle);

  // Stitched pieces (the user's, 2026-10-27): ⌥-dragging the end holds the last piece's last frame, from its recording.
  const lastMedia = (clip(screen.id).mediaStart ?? 0) + clip(screen.id).duration;
  const [piece] = (await run("clip.split", { at: e - 1, clips: [screen.id], linked: false })).results[0] as string[];
  const stitched = (await run("clip.stitch", { clips: [screen.id, piece!] })).results[0] as string;
  expect(clip(stitched).type).toBe("stitched");
  await Bun.sleep(300);
  const joined = await timelinePlaces(stitched);
  await page.drag([box.x + joined.xAt(e) - 2, row], [box.x + joined.xAt(e + 1), row], ["alt", "shift"]);
  await arrived(() => stills().length === 1);
  expect(stills()[0]!.assetId).toBe(screen.assetId);
  expect(ticksToSeconds(stills()[0]!.mediaStart ?? 0)).toBeCloseTo(ticksToSeconds(lastMedia) - 1 / 30, 1);
  await ui.core.undo(ui.handle);

  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await run("timeline.zoom", { to: "fit" });
}, 30_000);

test.skipIf(skip)("Shift-drag opens and closes time both ways, on the playhead and on a gap, the clips moving as it drags; with ⌥ on a gap, only that track", async () => {
  await select([]);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await run("timeline.insertSpace", { at: 2, duration: 3 });
  await run("timeline.view", { start: 0, end: 10 });
  await Bun.sleep(300);
  const screenTrack = ui.core.doc(ui.handle).tracks.find((t) => t.clips.some((c) => c.type === "screen"))!;
  const startsAt5 = () => ui.core.doc(ui.handle).tracks.map((t) => t.clips.find((c) => Math.abs(ticksToSeconds(c.start) - 5) < 0.05)).filter((c) => c !== undefined);
  const after = startsAt5().map((c) => c.id);
  expect(after.length).toBeGreaterThan(1);
  const startOf = (id: string) => ticksToSeconds(clip(id).start);
  const piece = clips().find((c) => after.includes(c.id) && screenTrack.clips.some((k) => k.id === c.id))!;
  const { y, h, xAt, box } = await timelinePlaces(piece.id);
  const at = (t: number): [number, number] => [box.x + xAt(t), box.y + y + h / 2];
  const ruler = (t: number): [number, number] => [box.x + xAt(t), box.y + 12];
  const undoOne = async () => {
    await ui.core.undo(ui.handle);
    await Bun.sleep(200);
  };

  // The playhead dragged left closes the empty time before it, no further than the nearest clip.
  await run("playhead.set", { time: 5 });
  await Bun.sleep(200);
  await page.drag(ruler(5), ruler(0.5), ["shift"]);
  await arrived(() => after.every((id) => Math.abs(startOf(id) - 2) < 0.05));
  for (const id of after) expect(startOf(id)).toBeCloseTo(2, 1);
  expect((await session()).playhead).toBeCloseTo(2, 1);
  await undoOne();

  // The playhead dragged right opens time and follows the pointer, ending where the space does.
  await run("playhead.set", { time: 5 });
  await Bun.sleep(200);
  const line = Math.round(xAt(5.5)) + 0.5;
  const gap = await page.evaluate<string>(timelinePixel(xAt(3.5), y + h / 2));
  await page.down(...ruler(5), ["shift"]);
  for (let i = 1; i <= 8; i++) await page.move(box.x + xAt(5 + i / 16), ruler(5)[1], ["shift"]);
  await Bun.sleep(200);
  expect(await page.evaluate<string>(timelinePixel(line, y + h / 2))).not.toBe(gap);
  await page.up(...ruler(5.5), ["shift"]);
  await arrived(() => after.every((id) => Math.abs(startOf(id) - 5.5) < 0.05));
  for (const id of after) expect(startOf(id)).toBeCloseTo(5.5, 1);
  expect((await session()).playhead).toBeCloseTo(5.5, 1);
  await undoOne();
  await run("playhead.set", { time: 9 });

  // Shift on the gap, dragged right, opens time there on every track, the clips after it moving as it goes.
  const empty = await page.evaluate<string>(timelinePixel(xAt(3.5), y + h / 2));
  await page.down(...at(3), ["shift"]);
  for (let i = 1; i <= 8; i++) await page.move(box.x + xAt(3 + i / 8), at(3)[1], ["shift"]);
  await Bun.sleep(200);
  expect(await page.evaluate<string>(timelinePixel(xAt(5.5), y + h / 2))).toBe(empty);
  expect(await page.evaluate<string>(timelinePixel(xAt(3.5), y + h / 2))).toBe(empty);
  expect(await page.evaluate<string>(timelinePixel(xAt(6.5), y + h / 2))).not.toBe(empty);
  await page.up(...at(4), ["shift"]);
  await arrived(() => after.every((id) => Math.abs(startOf(id) - 6) < 0.05));
  for (const id of after) expect(startOf(id)).toBeCloseTo(6, 1);
  await undoOne();

  await page.drag(at(3), at(4), ["shift"]);
  await arrived(() => after.every((id) => Math.abs(startOf(id) - 6) < 0.05));
  for (const id of after) expect(startOf(id)).toBeCloseTo(6, 1);
  await undoOne();

  // With ⌥, only the track pressed on moves; dragged left it closes time there.
  await page.drag(at(4.5), at(3.5), ["shift", "alt"]);
  await arrived(() => Math.abs(startOf(piece.id) - 4) < 0.05);
  expect(startOf(piece.id)).toBeCloseTo(4, 1);
  for (const id of after.filter((id) => id !== piece.id)) expect(startOf(id)).toBeCloseTo(5, 1);
  await undoOne();

  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await run("timeline.zoom", { to: "fit" });
}, 60_000);

test.skipIf(skip)("Audio Effects has no Noise Removal or Polish (Auphonic cleans everything; it still adds Polish to what comes back), and Visual Effects never had them", async () => {
  const audio = clips().find((c) => c.type === "audio")!;
  await select([audio.id]);
  await run("panel.show", { tool: "audioEffects" });
  await page.until(`!!document.querySelector('[data-item^="audio:"]')`);
  const items = await page.evaluate<string[]>("[...document.querySelectorAll('[data-item]')].map((e) => e.dataset.item)");
  expect(items.some((i) => /noise|polish/.test(i))).toBe(false);
  // Clean Audio (Auphonic) is an AI tool.
  expect(items.some((i) => /auphonic/.test(i))).toBe(false);
  await run("panel.show", { tool: null });
  await select([]);
}, 30_000);

test.skipIf(skip)("Mute in a clip's audio tab takes it out of the mix in one step, keeping its volume", async () => {
  const audio = clips().find((c) => c.type === "audio")!;
  const volume = (clip(audio.id).props.audio as { volume: number }).volume;
  await select([audio.id]);
  await run("inspector.tab", { tab: "audio" });
  const box = '[role=checkbox][aria-label="Mute"]';
  await page.until(`!!document.querySelector('${box}')`);
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await page.click(...(await centre(box)));
  await arrived(() => (clip(audio.id).props.audio as { muted?: boolean }).muted === true);
  expect((await ui.core.history(ui.handle)).undo).toHaveLength(steps + 1);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Mute Clip");
  expect((clip(audio.id).props.audio as { volume: number }).volume).toBe(volume);
  await page.until(`document.querySelector('${box}').getAttribute('aria-checked') === 'true'`);
  await ui.core.undo(ui.handle);
  expect((clip(audio.id).props.audio as { muted?: boolean }).muted).toBe(false);
  await select([]);
});

test.skipIf(skip)("Clean Audio in the AI panel opens its settings for the selected audio: without a key it says where to add one; with one, the user's presets (Usual-2 first), and Clean runs it as a job with a toast, the cleaned audio over the originals, which are muted", async () => {
  // Auphonic's API, standing in for the real one (which charges): it sends back what it was given.
  let upload = "";
  let polls = 0;
  const fake = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/presets.json" && req.method === "POST") return Response.json({ data: { uuid: "p-mine" } });
      if (url.pathname === "/presets.json") return Response.json({ data: [{ uuid: "p-a", preset_name: "Podcast" }, { uuid: "p-u", preset_name: "Usual-2" }] });
      if (url.pathname === "/simple/productions.json") {
        upload = join(dir, "auphonic-upload.wav");
        await Bun.write(upload, (await req.formData()).get("input_file") as Blob);
        return Response.json({ data: { uuid: "prod" } });
      }
      if (url.pathname === "/production/prod/start.json") return Response.json({ data: {} });
      if (url.pathname === "/production/prod/status.json") return Response.json({ data: polls++ < 3 ? { status: 1, status_string: "Audio Processing" } : { status: 3, status_string: "Done" } });
      if (url.pathname === "/production/prod.json") return Response.json({ data: { output_files: [{ filename: "out.wav", download_url: `${url.origin}/out.wav` }] } });
      if (url.pathname === "/out.wav") return new Response(Bun.file(upload));
      return new Response("", { status: 404 });
    },
  });
  process.env.BEACON_AUPHONIC_URL = fake.url.origin;
  process.env.BEACON_AUPHONIC_POLL_MS = "300";
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const audio = clips().find((c) => c.type === "audio")!;
  try {
    await select([audio.id]);
    await run("panel.show", { tool: "ai", properties: true });
    const tile = "[data-ai=clean]";
    await page.until(`!!document.querySelector('${tile}')`);
    await page.click(...(await centre(tile)));
    await page.until("!!document.querySelector('[data-auphonic-review]')");
    await page.until("(document.querySelector('[data-auphonic-error]')?.textContent ?? '').includes('Settings › AI')");
    expect(await page.evaluate<boolean>("document.querySelector('[data-auphonic-start]').disabled")).toBe(true);
    // ⎋ closes it as Cancel does, the selection kept; opened again for the rest.
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-auphonic-review]')");
    expect((await session()).selection).toEqual([audio.id]);
    await page.click(...(await centre(tile)));
    await page.until("!!document.querySelector('[data-auphonic-error]')");
    // The AI panel opens in front of it, with it still open behind: ⎋ or the button goes back to it, its tile too.
    const aiAt = await centre("[data-ask-ai-button]");
    const ai = () => page.click(...aiAt);
    const front = async (panel: "ai" | "clean") => page.until(`!!document.querySelector('[data-ask-ai-panel]') === ${panel === "ai"} && !!document.querySelector('[data-auphonic-review]') === ${panel === "clean"}`);
    for (const back of [() => page.key("Escape", "Escape"), ai, () => page.evaluate(`document.querySelector('${tile}').click()`)]) {
      await ai();
      await front("ai");
      expect((await session()).features.auphonic).toBeDefined();
      await back();
      await front("clean");
    }
    // Opening it anew takes the column from the AI panel.
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-auphonic-review]')");
    await ai();
    await front("ai");
    await page.click(...(await centre(tile)));
    await front("clean");
    // With the properties hidden, the AI panel still opens.
    await run("panel.show", { properties: false });
    await page.until("!document.querySelector('[data-auphonic-review]')");
    await ai();
    await front("ai");
    await ai();
    await page.until("!document.querySelector('[data-ask-ai-panel]')");
    await run("panel.show", { properties: true });
    await front("clean");
    // It follows the selection: with no audio selected it asks for some; Select All Audio picks what the export plays.
    await select([]);
    await page.until("!!document.querySelector('[data-auphonic-none]')");
    expect(await page.evaluate<boolean>("document.querySelector('[data-auphonic-start]').disabled")).toBe(true);
    const doc0 = ui.core.doc(ui.handle);
    const muted = doc0.tracks.find((t) => t.clips.some((c) => c.type === "audio") && t.id !== doc0.tracks.find((x) => x.clips.some((c) => c.id === audio.id))!.id);
    if (muted) await run("track.set", { track: muted.id, muted: true });
    const heard = ui.core
      .doc(ui.handle)
      .tracks.filter((t) => !t.muted)
      .flatMap((t) => t.clips.filter((c) => c.type === "audio" && !(c.props.audio as { muted?: boolean } | undefined)?.muted))
      .map((c) => c.id);
    await page.click(...(await centre("[data-auphonic-select-all]")));
    for (let i = 0; i < 100 && (await session()).selection.length !== heard.length; i++) await Bun.sleep(20);
    expect([...(await session()).selection].sort()).toEqual([...heard].sort());
    await page.until("!document.querySelector('[data-auphonic-none]')");
    if (muted) await run("track.set", { track: muted.id, muted: false });
    await select([audio.id]);
    // Open Settings… goes to Settings › AI, where the key is typed in and saved.
    const menus = ui.menus.length;
    await page.evaluate("[...document.querySelectorAll('[data-auphonic-error] button')].find((b) => b.textContent.includes('Open Settings')).click()");
    await arrived(() => ui.menus.slice(menus).includes("app:app.settings:ai"));
    expect(ui.menus.slice(menus)).toContain("app:app.settings:ai");
    await ui.core.uiOpen(ui.handle, "settings", "ai");
    const field = '[data-secret="auphonic-api-key"] input';
    await page.until(`!!document.querySelector('${field}')`);
    await page.click(...(await centre(field)));
    await type("test-key");
    await page.key("Enter", "Enter");
    await page.until(`document.querySelector('[data-secret="auphonic-api-key"]')?.dataset.apiKey === 'set'`);
    expect((await ui.core.secrets()).find((x) => x.id === "auphonic-api-key")!.set).toBe(true);
    await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()");
    await page.until("!document.querySelector('[data-settings-nav]')");
    // The panel left open finds the key: the presets, with no reopening.
    await page.until("document.querySelector('[data-auphonic-preset]')?.value === 'p-u'");
    expect(await page.evaluate<string>("document.querySelector('[data-auphonic-summary]').textContent")).toContain("1 clip");
    // Voice has settings of its own, saved as a preset that is then the one picked; a preset has none to show.
    const pick = (selector: string, value: string) => page.evaluate(`(() => { const s = document.querySelector('${selector}'); s.value = '${value}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    expect(await page.evaluate<boolean>("!!document.querySelector('[data-auphonic-voice]')")).toBe(false);
    await pick("[data-auphonic-preset]", "voice");
    await page.until("document.querySelector('[data-auphonic-noise]')?.value === 'medium'");
    await pick("[data-auphonic-noise]", "strong");
    await page.until("document.querySelector('[data-auphonic-noise]')?.value === 'strong'");
    await page.screenshot(join(dir, "clean-audio-voice.png"));
    // Auphonic isn't named in the panel.
    expect(await page.evaluate<string>("document.querySelector('[data-auphonic-review]').textContent")).not.toContain("Auphonic");
    await page.click(...(await centre("[data-auphonic-save]")));
    await page.until("document.activeElement?.tagName === 'INPUT'");
    await type("Mine");
    await page.key("Enter", "Enter");
    await page.until("document.querySelector('[data-auphonic-preset]')?.value === 'p-mine'");
    expect(await page.evaluate<boolean>("!!document.querySelector('[data-auphonic-voice]')")).toBe(false);
    await pick("[data-auphonic-preset]", "p-u");
    await page.until("document.querySelector('[data-auphonic-preset]')?.value === 'p-u'");
    // A view open, as the app's window is: media an edit adds then gets its waveform with no one asking.
    ui.core.attachView(ui.handle, { offscreen: { width: 320, height: 180 } }, { silent: true, proxies: true });
    // Apply, as in every panel with Cancel: ↩ starts it.
    expect(await page.evaluate<string>("document.querySelector('[data-auphonic-start]').textContent")).toBe("Apply (↩)");
    await ai();
    await front("ai");
    await page.evaluate("document.activeElement?.blur()");
    await page.key("Enter", "Enter");
    await Bun.sleep(300);
    expect((await session()).features.auphonic).toBeDefined();
    await page.key("Escape", "Escape");
    await front("clean");
    expect(await page.evaluate<string>("document.querySelector('[data-auphonic-summary]').textContent")).toMatch(/^1 clip, \d+:\d\d · about \d+ min of credit$/);
    await page.key("Enter", "Enter");
    await page.until("!document.querySelector('[data-auphonic-review]')");
    await page.until("(document.querySelector('[data-task-state=running]')?.parentElement?.textContent ?? '').includes('Cleaning: Audio Processing')", 10_000);
    expect(await page.evaluate<string>("document.querySelector('[data-task-state=running]')?.parentElement?.textContent ?? ''")).toMatch(/3 of 5 · Cleaning: Audio Processing · \d:\d\d/);
    await page.screenshot(join(dir, "auphonic-running.png"));
    await page.until("!!document.querySelector('[data-task-state=done]')", 20_000);
    // Done, it says where the result went.
    expect(await page.evaluate<string>("document.querySelector('[data-task-done]')?.textContent ?? ''")).toContain("in the project's media folder");
    const doc = ui.core.doc(ui.handle);
    const cleaned = doc.tracks.flatMap((t) => t.clips).find((c) => doc.assets[c.assetId ?? ""]?.name?.endsWith("(cleaned)"))!;
    expect(cleaned.effects.map((e) => e.type)).toEqual(["polish"]);
    expect((clip(audio.id).props.audio as { muted: boolean }).muted).toBe(true);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Clean Audio");
    expect((await session()).selection).toEqual([cleaned.id]);
    // Its media gets a waveform, as an import's does.
    await run("panel.show", { tool: "media" });
    await page.until(`!!document.querySelector('[data-asset="${cleaned.assetId}"] [data-waveform]')`, 60_000);
  } finally {
    ui.core.detachView(ui.handle);
    fake.stop(true);
    delete process.env.BEACON_AUPHONIC_URL;
    delete process.env.BEACON_AUPHONIC_POLL_MS;
    await ui.core.setSecret("auphonic-api-key", null);
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await run("panel.show", { tool: null });
    await select([]);
  }
}, 120_000);

test.skipIf(skip)("The AI panel's Music tile opens the Music panel: without a key it says where to add one; with one, Epidemic Sound's tracks to listen to and pick, and Apply puts the pick on a Music track over the range, re-cut to fit, as a job", async () => {
  // Epidemic Sound's MCP server standing in (downloads count against a subscription): one track, its edit cut to length.
  const track = join(dir, "music-track.mp3");
  const pcm = Float32Array.from({ length: 20 * 48000 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / 48000));
  Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "f32le", "-ar", "48000", "-ac", "1", "-i", "pipe:0", "-ac", "2", track], { stdin: new Uint8Array(pcm.buffer) });
  let target = 0;
  const sse = (id: unknown, result: unknown) => new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`, { headers: { "content-type": "text/event-stream", "mcp-session-id": "s" } });
  const answer = (id: unknown, data: unknown) => sse(id, { content: [{ type: "text", text: JSON.stringify({ data }) }] });
  // Epidemic Sound's preview held back until let go, so the spinner can be seen while it is on its way.
  let release = () => {};
  const previewHeld = new Promise<void>((r) => (release = r));
  const fake = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/preview.mp3") return previewHeld.then(() => new Response(Bun.file(track)));
      if (url.pathname === "/edit.mp3") {
        const out = join(dir, "music-edit.mp3");
        Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-i", track, "-t", String(target), out]);
        return new Response(Bun.file(out));
      }
      const body = (await req.json()) as { id?: number; method: string; params?: { name: string; arguments: any } };
      if (body.method === "initialize") return sse(body.id, { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "stand-in", version: "0" } });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      const { name, arguments: args } = body.params!;
      const audioFile = { durationInMilliseconds: 20_000, lqmp3Url: `${url.origin}/preview.mp3`, waveformUrl: "" };
      if (name === "SearchRecordings")
        return answer(body.id, { recordings: { nodes: [{ recording: { id: "rec-1", title: "Bright Days", bpm: 120, coverArtUrl: "", audioFile, credits: [{ role: "MAIN_ARTIST", artist: { name: "The Band" } }], stems: [], tags: [{ displayName: "happy", dimension: { name: "mood" } }] } }], meta: { total: 1 }, pageInfo: { hasNextPage: false } } });
      if (name === "EditRecording") {
        target = args.input.targetDurationMs / 1000;
        return answer(body.id, { recordingEdit: { id: "job", status: "PENDING" } });
      }
      if (name === "PollEditRecordingJob") return answer(body.id, { recordingEditJob: { id: "job", status: "COMPLETED", edits: [{ id: "edit" }] } });
      if (name === "DownloadRecordingEdit") return answer(body.id, { recordingEditDownload: { assetUrl: `${url.origin}/edit.mp3` } });
      return sse(body.id, { isError: true, content: [{ type: "text", text: `no ${name}` }] });
    },
  });
  process.env.BEACON_EPIDEMIC_URL = `${fake.url.origin}/mcp`;
  process.env.BEACON_EPIDEMIC_POLL_MS = "10";
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await ui.core.setSecret("epidemic-sound-api-key", null);
    await run("range.set", { in: 1, out: 7 });
    await run("panel.show", { tool: "ai" });
    await page.until("!!document.querySelector('[data-ai=music]')");
    await page.evaluate("document.querySelector('[data-ai=music]').click()");
    await page.until("!!document.querySelector('[data-music-review]')");
    // It opens on Suggest; searching by hand is the Music tab.
    await page.until("!!document.querySelector('[data-music-suggest-start]')");
    await page.click(...(await centre("[data-music-tab] [role=radio][title=Music]")));
    await page.until("(document.querySelector('[data-music-error]')?.textContent ?? '').includes('Settings › AI')");
    expect(await page.evaluate<boolean>("document.querySelector('[data-music-apply]').disabled")).toBe(true);
    // With the key, a search lists the track: its artist, length, BPM and mood, a preview to listen to.
    await ui.core.setSecret("epidemic-sound-api-key", "es-key");
    await page.click(...(await centre("[data-music-term]")));
    await type("happy");
    await page.key("Enter", "Enter");
    await page.until("!!document.querySelector('[data-music-item=rec-1]')");
    expect(await page.evaluate<string>("document.querySelector('[data-music-item=rec-1]').textContent")).toContain("The Band · 0:20 · 120 BPM · happy");
    await page.evaluate("document.querySelector('[data-music-item=rec-1] [data-music-listen]').click()");
    await page.until(`document.querySelector('[data-music-review] audio')?.src === '${fake.url.origin}/preview.mp3'`);
    // Loading until the sound plays: a spinner on its Listen button, gone once it comes.
    await page.until("!!document.querySelector('[data-music-item=rec-1] [data-music-loading]')");
    release();
    await page.until("!document.querySelector('[data-music-loading]')", 10_000);
    // Picked from the keyboard: Tab to a result, ↩ picks it and doesn't also Apply.
    await page.evaluate("document.querySelector('[data-music-item=rec-1]').focus()");
    await page.key("Enter", "Enter");
    await page.until("document.querySelector('[data-music-item=rec-1]')?.getAttribute('aria-selected') === 'true'");
    await Bun.sleep(300);
    expect(await has("[data-music-review]")).toBe(true);
    expect(ui.core.doc(ui.handle).tracks.some((t) => t.name === "Music")).toBe(false);
    expect(await page.evaluate<string>("document.querySelector('[data-music-where]').textContent")).toContain("0:01–0:07 (0:06), re-cut to fit");
    await page.screenshot(join(dir, "music-panel.png"));
    // Apply (↩): the panel closes, the job fits and downloads it, then it is on a Music track at the bottom.
    await page.key("Enter", "Enter");
    await page.until("!document.querySelector('[data-music-review]')");
    // An earlier flow's finished toast can still be up: the track itself says it's done.
    await arrived(() => ui.core.doc(ui.handle).tracks[0]!.name === "Music", 20_000);
    const doc = ui.core.doc(ui.handle);
    const placed = doc.tracks[0]!.clips[0]!;
    expect([ticksToSeconds(placed.start), ticksToSeconds(placed.duration)]).toEqual([1, 6]);
    expect(doc.assets[placed.assetId!]!.name).toBe("Bright Days");
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Add Music");
  } finally {
    fake.stop(true);
    delete process.env.BEACON_EPIDEMIC_URL;
    delete process.env.BEACON_EPIDEMIC_POLL_MS;
    await ui.core.setSecret("epidemic-sound-api-key", null);
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await run("range.clear");
    await run("music.close").catch(() => {});
    await run("panel.show", { tool: null });
    await select([]);
  }
}, 60_000);

test.skipIf(skip)("Suggest, the Music panel's first tab: lists each section's suggested track and each sound with Next and a tick, marks the sounds on the timeline, and Apply puts them on Music and SFX tracks, one undo step", async () => {
  const wav = join(dir, "suggest.wav");
  const pcm = Float32Array.from({ length: 2 * 48000 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 660 * i) / 48000));
  Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "f32le", "-ar", "48000", "-ac", "1", "-i", "pipe:0", wav], { stdin: new Uint8Array(pcm.buffer) });
  const sse = (id: unknown, result: unknown) => new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`, { headers: { "content-type": "text/event-stream", "mcp-session-id": "s" } });
  const answer = (id: unknown, data: unknown) => sse(id, { content: [{ type: "text", text: JSON.stringify({ data }) }] });
  const fake = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/a.wav") return new Response(Bun.file(wav));
      const body = (await req.json()) as { id?: number; method: string; params?: { name: string; arguments: any } };
      if (body.method === "initialize") return sse(body.id, { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "stand-in", version: "0" } });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      const { name } = body.params!;
      const audioFile = { durationInMilliseconds: 2000, lqmp3Url: `${url.origin}/a.wav`, waveformUrl: "" };
      if (name === "SearchRecordings") return answer(body.id, { recordings: { nodes: ["Calm One", "Calm Two"].map((title, i) => ({ recording: { id: `rec-${i}`, title, audioFile, credits: [], stems: [], tags: [] } })), pageInfo: { hasNextPage: false } } });
      if (name === "SearchSoundEffects") return answer(body.id, { soundEffects: { nodes: ["Ding", "Bell"].map((title, i) => ({ soundEffect: { id: `fx-${i}`, title, audioFile } })), pageInfo: { hasNextPage: false } } });
      if (name === "DownloadRecording" || name === "DownloadSoundEffect") return answer(body.id, { download: { assetUrl: `${url.origin}/a.wav` } });
      if (name === "EditRecording") return answer(body.id, { recordingEdit: { id: "job", status: "PENDING" } });
      if (name === "PollEditRecordingJob") return answer(body.id, { recordingEditJob: { id: "job", status: "COMPLETED", edits: [{ id: "edit" }] } });
      if (name === "DownloadRecordingEdit") return answer(body.id, { recordingEditDownload: { assetUrl: `${url.origin}/a.wav` } });
      return sse(body.id, { isError: true, content: [{ type: "text", text: `no ${name}` }] });
    },
  });
  const writer = join(dir, "suggest-writer.sh");
  writeFileSync(writer, `#!/bin/sh\nif grep -q '"kind":"moment"' "$1"; then echo '{"score":0,"words":"","sound":"ding","why":""}'; else echo '{"kind":"tutorial","mood":"calm","term":"soft piano"}'; fi\n`, { mode: 0o755 });
  process.env.BEACON_EPIDEMIC_URL = `${fake.url.origin}/mcp`;
  process.env.BEACON_EPIDEMIC_POLL_MS = "10";
  process.env.BEACON_WRITER = writer;
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await ui.core.setSecret("epidemic-sound-api-key", "es-key");
    await run("section.add", { start: 0, end: 4, name: "Intro" });
    await run("section.add", { start: 4, end: 8, name: "Demo" });
    const sections = (await ui.core.history(ui.handle)).undo.length;
    await run("panel.show", { tool: "ai" });
    await page.until("!!document.querySelector('[data-ai=music]')");
    await page.evaluate("document.querySelector('[data-ai=music]').click()");
    await page.until("!!document.querySelector('[data-music-suggest-start]')");
    expect(await page.evaluate<boolean>("document.querySelector('[data-music-apply]').disabled")).toBe(true);
    await page.click(...(await centre("[data-music-suggest-start]")));
    await page.until("!!document.querySelector('[data-music-suggestion]')", 20_000);
    expect(await page.evaluate<string>("document.querySelector('[data-suggest-kind]').textContent")).toBe("A tutorial");
    // Both sections calm: one track over the two. The section change takes a sound.
    expect(await page.evaluate<number>("document.querySelectorAll('[data-suggest-track]').length")).toBe(1);
    await page.until("(document.querySelector('[data-suggest-track=\"0\"]')?.textContent ?? '').includes('Calm One')");
    await page.evaluate("document.querySelector('[data-suggest-track=\"0\"] [data-suggest-next]').click()");
    await page.until("(document.querySelector('[data-suggest-track=\"0\"]')?.textContent ?? '').includes('Calm Two')");
    expect(await page.evaluate<number>("document.querySelectorAll('[data-suggest-sound]').length")).toBeGreaterThan(0);
    await page.until("(document.querySelector('[data-music-where]')?.textContent ?? '').startsWith('1 track and')");
    await page.screenshot(join(dir, "suggest.png"));
    await page.evaluate("document.querySelector('[data-music-apply]').click()");
    await page.until("!document.querySelector('[data-music-review]')");
    await arrived(() => ui.core.doc(ui.handle).tracks.some((t) => t.name === "Music" && t.clips.length > 0), 20_000);
    expect((await ui.core.history(ui.handle)).undo.length - sections).toBe(1);
    const doc = ui.core.doc(ui.handle);
    const placed = doc.tracks.find((t) => t.name === "Music")!.clips[0]!;
    expect(doc.assets[placed.assetId!]!.name).toBe("Calm Two");
    expect(doc.tracks.some((t) => t.name === "SFX" && t.clips.length > 0)).toBe(true);
  } finally {
    fake.stop(true);
    delete process.env.BEACON_EPIDEMIC_URL;
    delete process.env.BEACON_EPIDEMIC_POLL_MS;
    delete process.env.BEACON_WRITER;
    await ui.core.setSecret("epidemic-sound-api-key", null);
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await run("music.close").catch(() => {});
    await run("panel.show", { tool: null });
    await select([]);
  }
}, 60_000);

test.skipIf(skip)("Pop-ins, from Sound Effects' Sounds for my graphics… (no tab of their own): each picture coming onto the picture listed and marked, a pop picked by itself (changeable), one left out, and Apply puts the sounds on an SFX track, one undo step", async () => {
  const wav = join(dir, "pop.wav");
  const pcm = Float32Array.from({ length: 0.4 * 48000 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 880 * i) / 48000));
  Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "f32le", "-ar", "48000", "-ac", "1", "-i", "pipe:0", wav], { stdin: new Uint8Array(pcm.buffer) });
  const png = join(dir, "pop-logo.png");
  Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "64x64", "-i", "pipe:0", "-frames:v", "1", png], { stdin: new Uint8Array(64 * 64).fill(200) });
  const sse = (id: unknown, result: unknown) => new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`, { headers: { "content-type": "text/event-stream", "mcp-session-id": "s" } });
  const answer = (id: unknown, data: unknown) => sse(id, { content: [{ type: "text", text: JSON.stringify({ data }) }] });
  const terms: string[] = [];
  const fake = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/pop.wav") return new Response(Bun.file(wav));
      const body = (await req.json()) as { id?: number; method: string; params?: { name: string; arguments: any } };
      if (body.method === "initialize") return sse(body.id, { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "stand-in", version: "0" } });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      const { name, arguments: args } = body.params!;
      const audioFile = { durationInMilliseconds: 400, lqmp3Url: `${url.origin}/pop.wav`, waveformUrl: "" };
      if (name === "SearchSoundEffects") {
        terms.push(args.query?.term);
        return answer(body.id, { soundEffects: { nodes: ["Bubble Pop", "Click Pop"].map((title, i) => ({ soundEffect: { id: `pop-${i}`, title, audioFile } })), meta: { total: 2 }, pageInfo: { hasNextPage: false } } });
      }
      if (name === "DownloadSoundEffect") return answer(body.id, { soundEffectDownload: { assetUrl: `${url.origin}/pop.wav` } });
      return sse(body.id, { isError: true, content: [{ type: "text", text: `no ${name}` }] });
    },
  });
  process.env.BEACON_EPIDEMIC_URL = `${fake.url.origin}/mcp`;
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await ui.core.setSecret("epidemic-sound-api-key", "es-key");
    const one = (await ui.core.import(ui.handle, [png], { at: 3 })).clips[0]!;
    const two = (await ui.core.import(ui.handle, [png], { at: 8 })).clips[0]!;
    const steps2 = (await ui.core.history(ui.handle)).undo.length;
    // Not a tab of its own: Sound Effects' Sounds for my graphics… button opens it.
    await run("music.review", { tab: "sfx" });
    await run("panel.show", { properties: true });
    await page.until("!!document.querySelector('[data-music-popins]')");
    expect(await page.evaluate<string>("document.querySelector('[data-music-tab]').innerText")).not.toContain("Pop-ins");
    await page.click(...(await centre("[data-music-popins]")));
    await page.until("!!document.querySelector('[data-popins]')");
    await page.until(`document.querySelectorAll('[data-popin]').length === 2`);
    // The first "pop" found is picked by itself; the Change list offers the rest.
    await page.until("document.querySelector('[data-pop-sound=picture] [data-pop-pick]')?.textContent === 'Bubble Pop'");
    expect(terms).toContain("pop");
    await page.evaluate("[...document.querySelectorAll('[data-pop-sound=picture] button')].find((b) => b.textContent === 'Change').click()");
    await page.until("!!document.querySelector('[data-pop-option=pop-1]')");
    await page.evaluate("document.querySelector('[data-pop-option=pop-1]').click()");
    await page.until("document.querySelector('[data-pop-sound=picture] [data-pop-pick]')?.textContent === 'Click Pop'");
    // The one at 8 s left out.
    await page.evaluate(`document.querySelector('[data-popin="${two}"] [role=checkbox]').click()`);
    await page.until("(document.querySelector('[data-music-where]')?.textContent ?? '').startsWith('1 sound on SFX tracks')");
    await page.screenshot(join(dir, "popins.png"));
    expect(await page.evaluate<string>("document.querySelector('[data-music-apply]').textContent")).toContain("Apply");
    await page.evaluate("document.querySelector('[data-music-apply]').click()");
    await page.until("!document.querySelector('[data-music-review]')");
    await arrived(() => ui.core.doc(ui.handle).tracks.some((t) => t.name === "SFX" && t.clips.length > 0), 20_000);
    const sfx = ui.core.doc(ui.handle).tracks.find((t) => t.name === "SFX")!;
    expect(sfx.clips.map((c) => ticksToSeconds(c.start))).toEqual([3]);
    expect(ui.core.doc(ui.handle).assets[sfx.clips[0]!.assetId!]!.name).toBe("Click Pop");
    expect((await ui.core.history(ui.handle)).undo.length - steps2).toBe(1);
    expect(one).toBeDefined();
  } finally {
    fake.stop(true);
    delete process.env.BEACON_EPIDEMIC_URL;
    await ui.core.setSecret("epidemic-sound-api-key", null);
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await run("music.close").catch(() => {});
    await run("panel.show", { tool: null });
    await select([]);
  }
}, 60_000);

test.skipIf(skip)("the right-hand panels scroll only up and down: WebKit's classic scrollbars gave Properties a sideways one too", async () => {
  await select([screen.id]);
  await page.until("!!document.querySelector('[data-clip-id]')");
  const panel = "(() => { let p = document.querySelector('[data-clip-id]'); while (p && getComputedStyle(p).overflowY !== 'auto') p = p.parentElement; return p; })()";
  expect(await page.evaluate<string[]>(`(() => { const s = getComputedStyle(${panel}); return [s.overflowX, s.overflowY]; })()`)).toEqual(["hidden", "auto"]);
  await select([]);
});

test.skipIf(skip)("an agent working from a terminal says what it is doing in a toast, which goes when it stops", async () => {
  await asAuthor("claude-code", () => ui.core.agentStatus(ui.handle, "Reading the transcript"));
  await page.until("document.querySelector('[data-agent-activity]')?.textContent === 'Reading the transcript'");
  expect(await page.evaluate<string>("document.querySelector('[data-agent-activity]').closest('[data-toast]').textContent")).toContain("Claude Code is working");
  // Each agent its own animated mark (Claude Code's orbiting dots); one Beacon doesn't know pulses in its green.
  expect(await page.evaluate<string>("document.querySelector('[data-agent-activity]').closest('[data-toast]').querySelector('[data-ai-working]').dataset.aiWorking")).toBe("orbit");
  expect(await page.evaluate<string>("getComputedStyle(document.querySelector('[data-agent-activity] .ai-shimmer')).animationName")).toBe("ai-shimmer");
  await asAuthor("some-agent", () => ui.core.agentStatus(ui.handle, "Looking"));
  await page.until("!!document.querySelector('[data-agent-activity=some-agent]')");
  expect(await page.evaluate<string>("document.querySelector('[data-agent-activity=some-agent]').closest('[data-toast]').querySelector('[data-ai-working]').dataset.aiWorking")).toBe("pulse");
  await page.evaluate("document.querySelector('[data-agent-activity=some-agent]').closest('[data-toast]').querySelector('button[title=Dismiss]').click()");
  await page.until("!document.querySelector('[data-agent-activity=some-agent]')");
  await asAuthor("claude-code", () => ui.core.agentStatus(ui.handle, "Capturing hackertube.org, about a minute"));
  await page.until("document.querySelector('[data-agent-activity]')?.textContent === 'Capturing hackertube.org, about a minute'");
  expect(await page.evaluate<number>("document.querySelectorAll('[data-agent-activity]').length")).toBe(1);
  await page.screenshot(join(dir, "agent-activity.png"));
  await page.evaluate("document.querySelector('[data-agent-activity]').closest('[data-toast]').querySelector('button[title=Dismiss]').click()");
  await page.until("!document.querySelector('[data-agent-activity]')");
});

test.skipIf(skip)("learned shortcuts: an effect used 5 times over 2 days is offered a leader shortcut, added only on Add; the leader popup shows it as new, its keys apply it, and Settings › Memory lists it", async () => {
  const CRT = "effect:crt-monitor";
  const yesterday = Date.now() - 26 * 3600 * 1000;
  const usage = (ui.core.readConfig("usage.json") ?? {}) as Record<string, number[]>;
  ui.core.writeConfig("usage.json", { ...usage, [CRT]: [0, 1, 2, 3].map((i) => yesterday + i * 60_000) });
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    // The fifth use, today: offered, and nothing added until Add.
    await select([screen.id]);
    await run("panel.show", { tool: "visualEffects" });
    await page.until(`!!document.querySelector('[data-item="${CRT}"]')`);
    await page.dblclick(...(await centre(`[data-item="${CRT}"]`)));
    await page.until(`!!document.querySelector('[data-shortcut-offer="${CRT}"]')`);
    const text = await page.evaluate<string>(`document.querySelector('[data-shortcut-offer="${CRT}"]').textContent`);
    expect(text).toMatch(/^You often use CRT Monitor: give it : [A-Z]\?/);
    expect((await ui.core.shortcuts()).some((s) => s.learned)).toBe(false);
    await page.screenshot(join(dir, "shortcut-offer.png"));
    await page.evaluate(`document.querySelector('[data-shortcut-offer="${CRT}"] [data-shortcut-add]').click()`);
    await page.until(`!document.querySelector('[data-shortcut-offer="${CRT}"]')`);
    const learned = (await ui.core.shortcuts()).find((s) => s.id === `learned:${CRT}`)!;
    expect(learned).toMatchObject({ name: "CRT Monitor", fresh: true });
    const [, a] = keysLabel(learned.keys[0]!).split(" ") as [string, string];
    expect(text).toContain(`: ${a}?`);
    // The leader popup marks it new, as a shortcut rather than a group (the user, 2026-11-24); its key puts it on the selected clip.
    await ui.core.undo(ui.handle);
    const before = clip(screen.id).effects.filter((e) => e.type === "crt-monitor").length;
    await page.key(":", "Semicolon", ["shift"]);
    await page.until(`!!document.querySelector('[data-leader-next="${a}"] [data-leader-new]')`);
    expect(await page.evaluate<boolean>(`!!document.querySelector('[data-leader-next="${a}"] [data-leader-group]')`)).toBe(false);
    await page.key(a.toLowerCase(), `Key${a}`);
    await arrived(() => clip(screen.id).effects.filter((e) => e.type === "crt-monitor").length === before + 1);
    // Settings › Memory lists it, with its keys.
    await ui.core.uiOpen(ui.handle, "settings", "memory");
    await page.until(`!!document.querySelector('[data-learned-shortcut="${CRT}"]')`);
    expect(await page.evaluate<string>(`document.querySelector('[data-learned-shortcut="${CRT}"]').textContent`)).toContain(`: ${a}CRT Monitor1 use`);
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-settings-nav]')");
  } finally {
    await ui.core.memoryChange({ shortcut: { remove: CRT } }).catch(() => {});
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await run("panel.show", { tool: null });
    await select([]);
  }
}, 30_000);

test.skipIf(skip)("a leader shortcut's keys count its use; one of Beacon's unused for two weeks of editing is asked about in a toast, and Remove takes it off the leader, its action staying", async () => {
  const saved = ui.core.readConfig("learned.json");
  const onLeader = (keys: { key: string; then?: unknown[] }[]) => keys.some((k) => k.key === ":" && k.then?.length);
  const prev = (await ui.core.shortcuts()).find((s) => s.keys.some((k) => keysLabel(k) === ": ["))!;
  let removed: string[] = [];
  try {
    // : [ used: counted by its action, today.
    await page.key(":", "Semicolon", ["shift"]);
    await page.until("!!document.querySelector('[data-leader]')");
    await page.key("[", "BracketLeft");
    await arrived(() => !!((ui.core.readConfig("learned.json") as { used?: Record<string, string> }).used ?? {})[prev.id]);
    expect(Object.keys((ui.core.readConfig("learned.json") as { used: Record<string, string> }).used)).toContain(prev.id);
    // Twenty days of editing since uses were first counted, and nothing else used: asked about, one at a time.
    const day = (n: number) => { const d = new Date(Date.now() - n * 24 * 3600 * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const file = ui.core.readConfig("learned.json") as Record<string, unknown>;
    ui.core.writeConfig("learned.json", { ...file, since: day(20), days: Array.from({ length: 20 }, (_, n) => day(20 - n)) });
    await ui.core.memoryChange({ leader: { used: prev.id } });
    await page.until("!!document.querySelector('[data-leader-ask]')");
    expect(await page.evaluate<string>("document.querySelector('[data-leader-ask]').textContent")).toMatch(/^You haven't used : .+ in two weeks of editing\. Remove it from the : menu\?It stays in the Command Palette/);
    removed = (await page.evaluate<string>("document.querySelector('[data-leader-ask]').dataset.leaderAsk")).split(" ");
    expect(removed).not.toContain(prev.id);
    await page.evaluate("document.querySelector('[data-leader-remove]').click()");
    for (let i = 0; i < 100 && (await ui.core.shortcuts()).some((s) => removed.includes(s.id) && onLeader(s.keys)); i++) await Bun.sleep(20);
    const after = (await ui.core.shortcuts()).filter((s) => removed.includes(s.id));
    expect(after).toHaveLength(removed.length);
    expect(after.some((s) => onLeader(s.keys))).toBe(false);
  } finally {
    await page.key("Escape", "Escape");
    for (const id of removed) await ui.core.shortcutReset(id).catch(() => {});
    ui.core.writeConfig("learned.json", saved ?? {});
  }
});

test.skipIf(skip)("an effect folded on a clip stays folded after selecting something else and coming back", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await run("effect.add", { clip: screen.id, type: "crt-monitor" });
    const fx = clip(screen.id).effects.at(-1)!.id;
    await select([screen.id]);
    await run("panel.show", { tool: null });
    await run("inspector.tab", { tab: "effects" });
    const caret = `document.querySelector('[data-effect="${fx}"] button[title="Hide the settings"]')`;
    await page.until(`!!${caret}`);
    await page.evaluate(`${caret}.click()`);
    await page.until(`!!document.querySelector('[data-effect="${fx}"] button[title="Show the settings"]')`);
    await select([]);
    await page.until(`!document.querySelector('[data-effect="${fx}"]')`);
    await select([screen.id]);
    await run("inspector.tab", { tab: "effects" });
    await page.until(`!!document.querySelector('[data-effect="${fx}"]')`);
    expect(await page.evaluate<boolean>(`!!document.querySelector('[data-effect="${fx}"] button[title="Show the settings"]')`)).toBe(true);
  } finally {
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await select([]);
  }
}, 30_000);

test.skipIf(skip)("Monitor (Visual Effects) puts the screen recording on a monitor: its tile adds it; shot and corner are lists of blueprints (no Move: the clip's transform moves the camera), room, screen and focus are toggles; Focus X and Y show only for a focus point, a choice is one undo step (a blueprint hovered is none), and Zoom's slider at its end is 4 exactly", async () => {
  const MON = "effect:device-frame";
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await select([screen.id]);
    await run("panel.show", { tool: "visualEffects" });
    await page.until(`!!document.querySelector('[data-item="${MON}"]')`);
    expect(await page.evaluate<string>(`document.querySelector('[data-item="${MON}"]').innerText`)).toContain("Monitor");
    await page.dblclick(...(await centre(`[data-item="${MON}"]`)));
    await arrived(() => clip(screen.id).effects.some((e) => e.type === "device-frame"));
    await run("panel.show", { tool: null });
    await run("inspector.tab", { tab: "effects" });
    await page.until("!!document.querySelector('[data-effect-param=screen]')");
    for (const k of ["shot", "corner", "room", "screen", "focus"]) expect(await page.evaluate<boolean>(`!!document.querySelector('[data-effect-param=${k}]')`)).toBe(true);
    const labels = () => page.evaluate<string>("document.querySelector('[data-effects]')?.innerText ?? document.body.innerText");
    expect(await labels()).not.toContain("Focus X");
    const before = (await ui.core.history(ui.handle)).undo.length;
    // Room names its four rooms (Night, the default, first).
    expect(await page.evaluate<string>("document.querySelector('[data-effect-param=room]').innerText.replace(/\\s+/g, ' ').trim()")).toBe("Night Day Studio None");
    await page.click(...(await centre("[data-effect-param=screen] [data-option=glossy]")));
    await arrived(() => clip(screen.id).effects.find((e) => e.type === "device-frame")!.params.screen === "glossy");
    expect((await ui.core.history(ui.handle)).undo.length).toBe(before + 1);
    await page.until("document.querySelector('[data-effect-param=screen] [aria-checked=true]')?.dataset.option === 'glossy'");
    await page.click(...(await centre("[data-effect-param=focus] [data-option=point]")));
    await page.until("document.body.innerText.includes('Focus X')");
    // The shots are a list of blueprints, each a picture under its name; hovering one previews it, picking it is one step.
    expect(await page.evaluate<boolean>("!!document.querySelector('[data-effect-param=move]')")).toBe(false);
    for (const [k, n] of [["shot", 8], ["corner", 4]] as const) {
      expect(await page.evaluate<boolean>(`!!document.querySelector('[data-effect-param=${k}] img[src^="data:image/svg+xml"]')`)).toBe(true);
      await page.click(...(await centre(`[data-effect-param=${k}]`)));
      await page.until(`document.querySelectorAll('[role=listbox] [data-option] img').length === ${n}`);
      await page.key("Escape", "Escape");
      await page.until("!document.querySelector('[role=listbox]')");
    }
    expect(await page.evaluate<string>("document.querySelector('[data-effect-param=shot]').innerText.trim()")).toBe("Head On");
    const picked = (await ui.core.history(ui.handle)).undo.length;
    await page.click(...(await centre("[data-effect-param=shot]")));
    await page.until("!!document.querySelector('[role=listbox] [data-option=edge-left]')");
    await page.hover(...(await centre("[role=listbox] [data-option=close-right]")));
    await Bun.sleep(200);
    expect((await ui.core.history(ui.handle)).undo.length).toBe(picked);
    await page.click(...(await centre("[role=listbox] [data-option=edge-left]")));
    await arrived(() => clip(screen.id).effects.find((e) => e.type === "device-frame")!.params.shot === "edge-left");
    expect((await ui.core.history(ui.handle)).undo.length).toBe(picked + 1);
    // Corner is for head on only; the rooms go all round, so Room stays on every shot.
    await page.until("!document.querySelector('[data-effect-param=corner]')");
    expect(await page.evaluate<boolean>("!!document.querySelector('[data-effect-param=room]')")).toBe(true);
    // Zoom's slider starts at 0.8: past its right end it is 2.5 exactly (its steps once counted from 0 put its end past
    // the top, which the project refused, and the canvas went black).
    const zoomSlider = `(() => { const hit = [...document.querySelectorAll('[data-slider-hit]')].find((h) => { for (let e = h.parentElement; e; e = e.parentElement) if (e.firstElementChild?.tagName === 'SPAN' && e.firstElementChild.textContent === 'Zoom') return true; return false; }); hit.scrollIntoView({ block: 'center' }); const b = hit.getBoundingClientRect(); return { x: b.x + b.width - 2, y: b.y + b.height / 2 }; })()`;
    const z = await page.evaluate<{ x: number; y: number }>(zoomSlider);
    await page.click(z.x, z.y);
    await arrived(() => clip(screen.id).effects.find((e) => e.type === "device-frame")!.params.zoom === 2.5);
    await page.screenshot(join(dir, "monitor.png"));
  } finally {
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await run("panel.show", { tool: null });
    await select([]);
  }
}, 30_000);

test.skipIf(skip)("a Monitor clip zoomed in and turned keeps its canvas outline flat (its rotation turns the camera, not the clip), its Rotation X and Y stop at 60°, Pixels, Reflection and Reflection Blur are sliders (the reflection's only on Glossy), and there is no Glow", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    await run("playhead.set", { time: 1 });
    await run("effect.add", { clip: screen.id, type: "device-frame" });
    await run("clip.set", { clip: screen.id, props: { transform: { scaleX: 2.26, scaleY: 2.26, rotationY: (-73.5 * Math.PI) / 180 } } });
    await select([screen.id]);
    await run("inspector.tab", { tab: "transform" });
    await page.until("document.querySelectorAll('svg line').length >= 4");
    const outline = await page.evaluate<number[][]>("[...document.querySelectorAll('svg line')].slice(0, 4).map((l) => ['x1', 'y1', 'x2', 'y2'].map((k) => l[k].baseVal.value))");
    // Top and bottom level, the sides upright: the clip's own box, no corners thrown across the canvas.
    for (const i of [0, 2]) expect(Math.abs(outline[i]![1]! - outline[i]![3]!)).toBeLessThan(0.5);
    for (const i of [1, 3]) expect(Math.abs(outline[i]![0]! - outline[i]![2]!)).toBeLessThan(0.5);
    await page.until("document.querySelectorAll('[data-rotation-gizmo] + div [data-input]').length === 3");
    await page.click(...(await centre("[data-rotation-gizmo] + div > div:nth-child(2) [data-input]")));
    await page.until("document.activeElement?.tagName === 'INPUT'");
    await type("-80");
    await page.key("Enter", "Enter");
    await arrived(() => Math.abs(((clip(screen.id).props.transform as { rotationY: number }).rotationY * 180) / Math.PI + 60) < 1e-6);
    await run("inspector.tab", { tab: "effects" });
    await page.until("document.body.innerText.includes('Pixels')");
    expect(await page.evaluate<boolean>("document.body.innerText.includes('Reflection')")).toBe(false);
    expect(await page.evaluate<boolean>("document.body.innerText.includes('Glow')")).toBe(false);
    await page.click(...(await centre("[data-effect-param=screen] [data-option=glossy]")));
    await page.until("document.body.innerText.includes('Reflection Blur')");
  } finally {
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await select([]);
  }
}, 30_000);

test.skipIf(skip)("B-roll from the AI panel adds a clip over the range whose prompt is written on this Mac at once: sized on the canvas, no Style menu (the look is typed in the prompt), Prompt: Manual starting from the words said, and its footage made from them through Replicate's stand-in, one undo step", async () => {
  // Replicate standing in (it charges), and Apple's on-device model (beacon-writer) writing one scene per call.
  const footage = (w: number, h: number) => {
    const out = join(dir, `broll-${w}x${h}.mp4`);
    const frames = 8 * 4;
    if (!existsSync(out)) Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w}x${h}`, "-r", "4", "-i", "-", "-c:v", "h264_videotoolbox", "-pix_fmt", "yuv420p", out], { stdin: new Uint8Array(w * h * frames).fill(120) });
    return out;
  };
  const writer = join(dir, "beacon-writer");
  const writes = join(dir, "broll-writes");
  writeFileSync(writer, `#!/bin/sh\necho x >> "${writes}"\necho '{"prompt":"An on-device scene","why":"d"}'\n`, { mode: 0o755 });
  const made = new Map<string, Record<string, unknown>>();
  let hold = false;
  const fake = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/files/")) return new Response(Bun.file(join(dir, url.pathname.slice(7))));
      if (req.headers.get("authorization") !== "Bearer r8-test") return Response.json({ detail: "Invalid token" }, { status: 401 });
      if (url.pathname === "/models/google/veo-3.1-fast") return Response.json({});
      if (url.pathname === "/models/google/veo-3.1-fast/predictions") {
        const { input } = (await req.json()) as { input: Record<string, unknown> };
        const id = `p${made.size}`;
        made.set(id, input);
        return Response.json({ id, status: "starting", urls: { get: `${url.origin}/predictions/${id}` } });
      }
      const input = made.get(url.pathname.split("/").pop()!);
      if (!input) return new Response("", { status: 404 });
      if (hold) return Response.json({ status: "processing", urls: { get: url.href } });
      const [w, h] = input.aspect_ratio === "9:16" ? [360, 640] : [640, 360];
      footage(w, h);
      return Response.json({ status: "succeeded", output: `${url.origin}/files/broll-${w}x${h}.mp4` });
    },
  });
  process.env.BEACON_WRITER = writer;
  process.env.BEACON_REPLICATE_URL = fake.url.origin;
  process.env.BEACON_REPLICATE_POLL_MS = "50";
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const broll = () => clips().find((c) => c.type === "broll");
  const props = () => broll()!.props.broll as { prompt: string; source: string; manual: string };
  // The tab is taller than the window: its controls are scrolled to before they are used.
  const press = async (selector: string) => {
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center" })`);
    await page.click(...(await centre(selector)));
  };
  try {
    await run("range.set", { in: 2, out: 10 });
    await run("panel.show", { tool: "ai" });
    await page.until("!!document.querySelector('[data-ai=broll]')");
    await page.evaluate("document.querySelector('[data-ai=broll]').click()");
    // A clip over the range, selected, its B-roll tab open, its prompt written on this Mac with no key.
    await page.until("!!document.querySelector('[data-broll-tab]')");
    const clip = broll()!;
    expect([ticksToSeconds(clip.start), ticksToSeconds(clip.start + clip.duration)]).toEqual([2, 10]);
    expect((await session()).selection).toEqual([clip.id]);
    await page.until("document.querySelector('[data-broll-prompt]')?.textContent === 'An on-device scene'", 20_000);
    // The B-roll tab sits beside Visual Properties.
    expect(await page.evaluate<string[]>("[...document.querySelectorAll('.bg-tabbar button')].map((t) => t.getAttribute('title'))")).toEqual(["Visual Properties", "B-roll"]);
    await run("playhead.set", { time: 4 });
    // Its right side dragged to the canvas's middle: half as wide, the left side kept.
    const { width, height } = ui.core.doc(ui.handle).settings;
    const handle = `[data-handle="e"][data-clip="${clip.id}"]`;
    await page.until(`!!document.querySelector('${handle}')`);
    const [hx, hy] = await centre(handle);
    const [lx] = await centre(`[data-handle="w"][data-clip="${clip.id}"]`);
    await page.drag([hx, hy], [(lx + hx) / 2, hy]);
    await arrived(() => Math.abs(regionOfClip(broll()!, ui.core.doc(ui.handle), ui.core.registry)[2] - width / 2) < 2);

    // No Style menu: the look is said in the prompt.
    expect(await has("[data-broll-style]")).toBe(false);
    expect(props()).not.toHaveProperty("style");
    // The Model menu: Settings › AI's by default, each model by its name, no price; one picked is the clip's.
    await page.until("!!document.querySelector('[data-broll-model]')");
    expect(await page.evaluate<string>("document.querySelector('[data-broll-model] option').textContent")).toBe("Default · Veo 3.1 Fast");
    // The menu can re-render between steps (its models arrive): each pick waits for it, with the option, and is picked again if one was lost.
    const pick = async (value: string) => {
      const option = `[data-broll-model] option[value=${JSON.stringify(value)}]`;
      for (let i = 0; i < 3 && (props() as { model?: string }).model !== value; i++) {
        await page.until(`!!document.querySelector('${option}')`);
        await page.evaluate(`(() => { const s = document.querySelector('[data-broll-model]'); if (!s) return; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        for (let j = 0; j < 40 && (props() as { model?: string }).model !== value; j++) await Bun.sleep(50);
      }
      expect((props() as { model?: string }).model).toBe(value);
    };
    await pick("flux-3");
    await page.until("document.querySelector('[data-broll-generate]')?.textContent === 'Generate'");
    expect(await page.evaluate<string>("document.querySelector('[data-broll-tab]').textContent")).not.toContain("$");
    await pick("");
    // Written once: picking another clip and this one again doesn't write it anew.
    const written = readFileSync(writes, "utf8").length;
    await page.click(...(await timelineClipCentre(callout.id)));
    await page.until(`!document.querySelector('[data-broll-tab]')`);
    await page.click(...(await timelineClipCentre(clip.id)));
    await page.until(`!!document.querySelector('[data-broll-tab]')`);
    await Bun.sleep(1500);
    expect(readFileSync(writes, "utf8").length).toBe(written);

    // Auto's prompt is read only; Manual is typed, starting from the words said under it.
    expect(await has("textarea[data-broll-prompt]")).toBe(false);
    // Its buttons each on one line, Research (OpenAI's planner only) under them; no Try N Models (broll.compare is for agents).
    expect(await page.evaluate<number>("document.querySelector('[data-broll-copy]').getBoundingClientRect().height")).toBeLessThan(40);
    expect(await has("[data-broll-compare]")).toBe(false);
    await press('[data-broll-source] button:nth-child(2)');
    await page.until("!!document.querySelector('textarea[data-broll-prompt]')");
    const words = (await ui.core.query(ui.handle, "broll.words", { clip: clip.id })) as string;
    expect(props()).toMatchObject({ source: "manual", manual: words, prompt: "An on-device scene" });
    await page.until(`document.querySelector('textarea[data-broll-prompt]').value === ${JSON.stringify(words)}`);
    // Back to Auto and to Manual again: each keeps its prompt, Auto's not written anew, Manual's as typed.
    await run("clip.set", { clip: clip.id, props: { broll: { manual: `${words} at dusk` } } });
    await press('[data-broll-source] button:nth-child(1)');
    await page.until("document.querySelector('[data-broll-prompt]')?.textContent === 'An on-device scene'");
    await press('[data-broll-source] button:nth-child(1)');
    await press('[data-broll-source] button:nth-child(2)');
    await page.until(`document.querySelector('textarea[data-broll-prompt]')?.value === ${JSON.stringify(`${words} at dusk`)}`);
    await Bun.sleep(500);
    expect(readFileSync(writes, "utf8").length).toBe(written);
    // Auto's prompt copied to Manual, to edit: one undo step.
    await press('[data-broll-source] button:nth-child(1)');
    await page.until("document.querySelector('[data-broll-prompt]')?.textContent === 'An on-device scene'");
    await press("[data-broll-copy]");
    await page.until(`document.querySelector('textarea[data-broll-prompt]')?.value === 'An on-device scene'`);
    expect(props()).toMatchObject({ source: "manual", manual: "An on-device scene", prompt: "An on-device scene" });
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Copy B-roll Prompt to Manual");
    await ui.core.undo(ui.handle);
    expect(props()).toMatchObject({ source: "auto", manual: `${words} at dusk` });
    await run("clip.set", { clip: clip.id, props: { broll: { source: "manual", manual: words } } });
    // Typed, it's saved a second after typing stops, the box still focused (an agent asked to generate reads it);
    // typed on after that, the same undo step.
    await page.until(`document.querySelector('textarea[data-broll-prompt]')?.value === ${JSON.stringify(words)}`);
    const typedFrom = (await ui.core.history(ui.handle)).undo.length;
    await page.evaluate("document.querySelector('textarea[data-broll-prompt]').focus()");
    await type("A drone shot over a city");
    await Bun.sleep(400);
    expect(props().manual).toBe(words);
    await arrived(() => props().manual === "A drone shot over a city", 3000);
    expect(await page.evaluate<boolean>("document.activeElement?.hasAttribute('data-broll-prompt')")).toBe(true);
    await page.evaluate("document.execCommand('insertText', false, ' at night')");
    await arrived(() => props().manual === "A drone shot over a city at night", 3000);
    expect(await page.evaluate<string>("document.querySelector('textarea[data-broll-prompt]').value")).toBe("A drone shot over a city at night");
    expect((await ui.core.history(ui.handle)).undo.length).toBe(typedFrom + 1);
    await ui.core.undo(ui.handle);
    expect(props().manual).toBe(words);
    await page.until(`document.querySelector('textarea[data-broll-prompt]')?.value === ${JSON.stringify(words)}`);
    await page.evaluate("document.activeElement.blur()");

    // No Replicate token: the tab says so, with the way to Settings › AI, where the planner is Apple's by default.
    await page.until("(document.querySelector('[data-broll-generate]')?.textContent ?? '').startsWith('Generate')");
    await press("[data-broll-generate]");
    await page.until("(document.querySelector('[data-broll-error]')?.textContent ?? '').includes('Replicate API token')", 10_000);
    await ui.core.uiOpen(ui.handle, "settings", "ai");
    await page.until("document.querySelector('[data-preference=brollPlanner]')?.value === 'apple'");
    // No Your Styles any more; motion graphics' Your Skills is still there.
    expect(await has("[data-broll-styles]")).toBe(false);
    expect(await has("[data-motion-styles]")).toBe(true);
    await press('[data-secret="replicate-api-token"] input');
    await type("r8-test");
    await page.key("Enter", "Enter");
    await page.until(`document.querySelector('[data-secret="replicate-api-token"]')?.dataset.apiKey === 'set'`);
    await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()");
    await page.until("!document.querySelector('[data-settings-nav]')");

    await press("[data-broll-generate]");
    await page.until("(document.querySelector('[data-broll-generate]')?.textContent ?? '').startsWith('Make Again')", 20_000);
    // Made from the Manual prompt as typed, nothing added; taller than wide (960×1080), so 9:16; silent; shown in the clip in its region.
    const sent = [...made.values()].at(-1)!;
    expect(sent).toMatchObject({ aspect_ratio: "9:16", generate_audio: false });
    expect(sent.prompt).toBe(words);
    expect(broll()!.assetId).toBeDefined();
    expect(regionOfClip(broll()!, ui.core.doc(ui.handle), ui.core.registry).map((v) => Math.round(v))).toEqual([0, 0, width / 2, height]);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Generate B-roll");

  } finally {
    hold = false;
    fake.stop(true);
    delete process.env.BEACON_WRITER;
    delete process.env.BEACON_REPLICATE_URL;
    delete process.env.BEACON_REPLICATE_POLL_MS;
    await ui.core.setSecret("replicate-api-token", null);
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await run("range.clear").catch(() => {});
    await run("panel.show", { tool: null });
    await run("playhead.set", { time: 0 });
    await select([]);
  }
}, 240_000);

test.skipIf(skip)("files dragged in from Finder are taken as a copy over the timeline and the rest of the window, so Finder doesn't animate them back", async () => {
  await page.evaluate(`(() => {
    window.__effects = [];
    // WebKit starts a drag from Finder at "none" (what the app's own drops logged); Chromium starts it at "copy".
    window.__webkit = (e) => { e.dataTransfer.dropEffect = "none"; };
    window.__seen = (e) => window.__effects.push(e.dataTransfer.dropEffect);
    window.addEventListener("dragover", window.__webkit, { capture: true });
    // Only the drag is looked at: the drop itself would import, and the harness has no Finder drag to find the file in.
    window.__stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    window.addEventListener("dragover", window.__seen);
    window.addEventListener("drop", window.__stop, { capture: true });
  })()`);
  const file = join(FIXTURES, "video.mp4");
  await run("panel.show", { tool: "media" });
  await page.until("!!document.querySelector('[data-asset]')");
  const box = await timelineBox();
  const over = async (x: number, y: number) => {
    await page.evaluate("window.__effects = []");
    await page.dropFiles(x, y, [file]);
    return [...new Set(await page.evaluate<string[]>("window.__effects"))];
  };
  expect(await over(box.x + box.w / 2, box.y + 60)).toEqual(["copy"]);
  expect(await over(...(await centre("[data-asset]")))).toEqual(["copy"]);
  await page.evaluate(`(() => { window.removeEventListener("dragover", window.__webkit, { capture: true }); window.removeEventListener("dragover", window.__seen); window.removeEventListener("drop", window.__stop, { capture: true }); })()`);
}, 30_000);

test.skipIf(skip)("a clip of one frame is drawn and grabbed at least 40 points wide where there is room, and stays to scale between two clips", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await run("timeline.zoom", { to: "fit" });
  const frame = 1 / 30;
  await run("clip.split", { at: 2, clips: [screen.id], linked: false });
  const piece = () => clips().find((c) => c.type === "screen" && Math.abs(c.start / 705_600_000 - 2) < 1e-6)!;
  await run("clip.split", { at: 2 + frame, clips: [piece().id], linked: false });
  const sliver = piece();
  const next = clips().find((c) => c.type === "screen" && Math.abs(c.start / 705_600_000 - 2 - frame) < 1e-6)!;
  expect(sliver.duration / 705_600_000).toBeCloseTo(frame, 6);
  await Bun.sleep(300);
  const p = await timelinePlaces(sliver.id);
  const [x, y] = [p.box.x + p.xAt(2 + frame) + 12, p.box.y + p.y + p.h / 2];
  // Between two clips there is no room: 12 points past its end is the next clip.
  await page.click(x, y);
  await arrived(() => false, 300);
  expect((await session()).selection).toContain(next.id);
  expect((await session()).selection).not.toContain(sliver.id);
  await run("clip.remove", { clips: [next.id], linked: false });
  await select([]);
  await page.click(x, y);
  await arrived(() => false, 300);
  expect((await session()).selection).toEqual([sliver.id]);
  await page.screenshot(join(dir, "one-frame-clip.png"));
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await select([]);
}, 30_000);

test.skipIf(skip)("with more tracks than fit, scrolling up and down moves through them (the bottom track's clips reachable), sideways still through time", async () => {
  await select([]);
  await run("timeline.zoom", { to: "fit" });
  const height = (await session()).timeline.trackHeight;
  await run("timeline.trackHeight", { height: 120 });
  const box = await page.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('canvas[data-timeline]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const doc = () => ui.core.doc(ui.handle);
  const had = new Set(doc().tracks.map((t) => t.id));
  // Empty tracks until they don't all fit.
  while (doc().tracks.length * 120 <= box.h - TRACKS_TOP) await run("track.add", {});
  const added = doc().tracks.filter((t) => !had.has(t.id)).map((t) => t.id);
  const bottom = doc().tracks[0]!.clips[0]!;
  await Bun.sleep(300);
  const x = box.x + box.w * 0.6;
  await page.wheel(x, box.y + box.h / 2, 0, 2000);
  await arrived(() => false, 300);
  const s = await session();
  expect(s.timeline.top).toBe(Math.round(doc().tracks.length * 120 - (box.h - TRACKS_TOP)));
  expect(s.timeline.start).toBe(0);
  // The bottom track's row is at the timeline's foot now: a click there picks its clip.
  const p = await timelinePlaces(bottom.id);
  expect(p.y + p.h).toBeLessThanOrEqual(box.h);
  await page.click(box.x + p.xAt((bottom.start + bottom.duration / 2) / 705_600_000), box.y + p.y + p.h / 2);
  await arrived(() => false, 300);
  expect((await session()).selection).toContain(bottom.id);
  // Sideways still moves through time.
  await run("timeline.zoom", { to: "in" });
  const start = (await session()).timeline.start;
  await page.wheel(x, box.y + box.h / 2, 300, 0);
  await arrived(() => false, 300);
  expect((await session()).timeline.start).toBeGreaterThan(start);
  await run("timeline.scroll", { start: 0 });

  // Scrolled down, a track header dragged up a row lands one row up, not a scroll's worth further.
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const below = doc().tracks[1]!.id;
  await page.drag([box.x + 10, box.y + p.y + p.h / 2], [box.x + 10, box.y + p.y + p.h / 2 - 120]);
  await arrived(() => doc().tracks.findIndex((t) => t.clips.some((c) => c.id === bottom.id)) === 1);
  expect(doc().tracks.findIndex((t) => t.clips.some((c) => c.id === bottom.id))).toBe(1);
  expect(doc().tracks[0]!.id).toBe(below);
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await Bun.sleep(200);

  // The timeline grown while scrolled to the foot: the bottom row is drawn at the foot, and a click there picks it.
  const grow = (px: number) => page.evaluate(`(() => { const b = document.querySelector('canvas[data-timeline]').parentElement; b.style.flex = '0 0 ${px}px'; return 0; })()`);
  await select([]);
  await grow(box.h - 120);
  await Bun.sleep(300);
  await page.wheel(x, box.y + 60, 0, 2000);
  await arrived(() => false, 300);
  await grow(box.h);
  await page.evaluate(`(() => { document.querySelector('canvas[data-timeline]').parentElement.style.flex = ''; return 0; })()`);
  await Bun.sleep(300);
  await page.click(box.x + p.xAt((bottom.start + bottom.duration / 2) / 705_600_000), box.y + box.h - 60);
  await arrived(() => false, 300);
  expect((await session()).selection).toContain(bottom.id);

  // Tracks removed while scrolled: the offset goes with them, so tracks added later start at the top.
  for (const t of added) await run("track.remove", { track: t });
  await run("timeline.trackHeight", { height });
  await Bun.sleep(300);
  // Back to the tracks there were: scrolled only as far as they overflow, if at all.
  expect((await session()).timeline.top ?? 0).toBe(Math.max(0, Math.round(doc().tracks.length * height - (box.h - TRACKS_TOP))));
  await select([]);
}, 30_000);

test.skipIf(skip)("two one-frame clips a little apart share the gap between them: a click in the later one's half picks it", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await run("timeline.zoom", { to: "fit" });
  const frame = 1 / 30;
  const at = (t: number) => clips().find((c) => c.type === "screen" && Math.abs(c.start / 705_600_000 - t) < 1e-6)!;
  await run("clip.split", { at: 2, clips: [screen.id], linked: false });
  await run("clip.split", { at: 2 + frame, clips: [at(2).id], linked: false });
  const first = at(2);
  const p0 = await timelinePlaces(first.id);
  const gap = Math.round((24 / (p0.xAt(1) - p0.xAt(0))) * 30) / 30;
  const b = 2 + frame + gap;
  await run("clip.split", { at: b, clips: [at(2 + frame).id], linked: false });
  await run("clip.split", { at: b + frame, clips: [at(b).id], linked: false });
  const second = at(b);
  await run("clip.remove", { clips: [at(2 + frame).id, at(b + frame).id, clips().find((c) => c.type === "screen" && c.start + c.duration === first.start)!.id], linked: false });
  await select([]);
  // The playhead out of the way, so the click doesn't grab it.
  await run("playhead.set", { time: 60 });
  await Bun.sleep(300);
  const p = await timelinePlaces(second.id);
  await page.click(p.box.x + p.xAt(2 + frame + gap * 0.7), p.box.y + p.y + p.h / 2);
  await arrived(() => false, 300);
  expect((await session()).selection).toEqual([second.id]);
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await select([]);
}, 30_000);

test.skipIf(skip)("a screenshot dropped from its thumbnail (no path to find) and an image pasted with ⌘V are saved into the project's media folder and imported, at the drop point and the playhead; ⌘V after copying clips in Beacon still pastes the clips", async () => {
  const image = join(FIXTURES, "image.png");
  if (!existsSync(image)) return;
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const media = join(dir, "e2e.beproj", "media");
  const images = () => clips().filter((c) => c.type === "image");
  const before = images().length;
  // The thumbnail's temporary file is a name WebKit has bytes for but Finder's drag doesn't list: only its bytes import.
  const shot = join(dir, "Screenshot 2026-10-20 at 16.14.53.png");
  copyFileSync(image, shot);
  await run("timeline.zoom", { to: "fit" });
  // Short tracks, so there is room below the last one in any window.
  const height = (await session()).timeline.trackHeight;
  await run("timeline.trackHeight", { height: 40 });
  const box = await timelineBox();
  // Below the last track: on a new one, clear of other media.
  const bottom = await page.evaluate<number>("document.querySelector('canvas[data-timeline]').getBoundingClientRect().bottom");
  await page.dropFiles(box.x + box.w * 0.6, bottom - 6, [shot]);
  await arrived(() => images().length > before, 10_000);
  expect(images().length).toBe(before + 1);
  expect(existsSync(join(media, "Screenshot 2026-10-20 at 16.14.53.png"))).toBe(true);
  const dropped = images().at(-1)!;
  expect(dropped.start).toBeGreaterThan(0);

  // ⌘V of an image copied in another app: WebKit names it image.png; it lands at the playhead, saved by date.
  await run("playhead.set", { time: 3 });
  await Bun.sleep(300);
  const b64 = readFileSync(image).toString("base64");
  const paste = (marked: boolean) =>
    page.evaluate(`(() => {
      const dt = new DataTransfer();
      const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0));
      dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
      if (${marked}) dt.setData("application/x-beacon-clips", "1");
      document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
  await paste(false);
  await arrived(() => images().length > before + 1, 10_000);
  expect(images().filter((c) => c.id !== dropped.id && c.start === 3 * 705_600_000).length).toBe(1);
  expect(readdirSync(media).some((n) => /^Pasted \d{4}-\d\d-\d\d at [\d.]+\.png$/.test(n))).toBe(true);

  // Copying clips in Beacon marks the clipboard, so the image copied before it doesn't win the next ⌘V.
  await select([callout.id]);
  const marked = await page.evaluate<string[]>(`(() => {
    const dt = new DataTransfer();
    document.body.dispatchEvent(new ClipboardEvent("copy", { clipboardData: dt, bubbles: true, cancelable: true }));
    return [...dt.types];
  })()`);
  expect(marked).toContain("application/x-beacon-clips");
  await arrived(() => false, 300);
  const count = clips().length;
  await paste(true);
  await arrived(() => clips().length > count, 5000);
  expect(clips().filter((c) => c.type === "callout").length).toBeGreaterThan(1);
  expect(images().length).toBe(before + 2);

  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await run("timeline.trackHeight", { height });
  await select([]);
}, 60_000);

test.skipIf(skip)("Remove Background from its tile on the camera: the inspector says it is finding the person while the matte is made; Background shows only its own rows, Image lists the project's images", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const camera = clips().find((c) => c.type === "video")!;
  await select([camera.id]);
  await run("panel.show", { tool: "visualEffects", properties: true });
  const tile = `[data-item="effect:remove-background"]`;
  await page.until(`!!document.querySelector('${tile}')`);
  await page.dblclick(...(await centre(tile)));
  await arrived(() => clip(camera.id).effects.some((e) => e.type === "remove-background"));
  const fx = clip(camera.id).effects.find((e) => e.type === "remove-background")!;
  await run("inspector.tab", { tab: "effects" });
  // The matte job started with the effect: its progress under it.
  await page.until("!!document.querySelector('[data-effect-preparing]')", 15_000);
  expect(await page.evaluate<string>("document.querySelector('[data-effect-preparing]').textContent")).toMatch(/^Finding the person… \d+%$/);
  // And in the top bar, seen whatever the inspector shows: nothing is drawn differently until the matte is made.
  expect(await page.evaluate<string>("document.querySelector('[data-effect-preparing-bar]')?.textContent ?? ''")).toMatch(/^Remove Background: Finding the person… \d+%$/);
  const rows = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-effect-param]')].map((e) => e.dataset.effectParam)");
  expect(await rows()).toEqual(["background"]);
  expect(await page.evaluate<string[]>("[...document.querySelector('[data-effect-param=background]').options].map((o) => o.textContent)")).toEqual(["Transparent", "Blur", "Color", "Image"]);
  await run("effect.set", { clip: camera.id, effect: fx.id, params: { background: "image" } });
  await page.until("[...document.querySelectorAll('[data-effect-param]')].length === 2");
  expect(await rows()).toEqual(["background", "image"]);
  // The project's snapshot is its one image.
  expect(await page.evaluate<string[]>("[...document.querySelector('[data-effect-param=image]').options].map((o) => o.textContent)")).toEqual(["None", expect.stringMatching(/^Snapshot/) as unknown as string]);
  await page.screenshot(join(dir, "remove-background.png"));

  for (const j of await ui.core.jobs()) if (j.kind === "matte" && j.state === "running") await ui.core.cancelJob(j.id).catch(() => {});
  await page.until("!document.querySelector('[data-effect-preparing-bar]')");
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await run("panel.show", { tool: null });
  await select([]);
}, 60_000);

test.skipIf(skip)("LUT from its tile: Choose… imports a .cube into the project (not into the Media Bin) and sets it; a broken one says why", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const rows: string[] = [];
  for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) rows.push(`${1 - r} ${1 - g} ${1 - b}`);
  const good = join(dir, "Teal Orange.cube");
  writeFileSync(good, `LUT_3D_SIZE 2\n${rows.join("\n")}\n`);
  const broken = join(dir, "Broken.cube");
  writeFileSync(broken, "LUT_3D_SIZE 2\n0 0 0\n");
  await select([screen.id]);
  await run("panel.show", { tool: "visualEffects", properties: true });
  const tile = `[data-item="effect:lut"]`;
  await page.until(`!!document.querySelector('${tile}')`);
  await page.dblclick(...(await centre(tile)));
  await arrived(() => clip(screen.id).effects.some((e) => e.type === "lut"));
  await run("inspector.tab", { tab: "effects" });
  await page.until("!!document.querySelector('[data-effect-choose=lut]')");

  ui.chooseFile(broken);
  await page.click(...(await centre("[data-effect-choose=lut]")));
  await page.until("!!document.querySelector('[data-effect-choose-error]')");
  expect(ui.menus).toContain("chooseFile:cube");
  expect(await page.evaluate<string>("document.querySelector('[data-effect-choose-error]').textContent")).toContain("it has 1 entries for a 2³ table");

  ui.chooseFile(good);
  await page.click(...(await centre("[data-effect-choose=lut]")));
  await arrived(() => typeof clip(screen.id).effects.find((e) => e.type === "lut")?.params.lut === "string");
  const id = clip(screen.id).effects.find((e) => e.type === "lut")!.params.lut as string;
  expect(ui.core.doc(ui.handle).assets[id]!.path).toBe(join(dir, "e2e.beproj", "media", "Teal Orange.cube"));
  await page.until("!document.querySelector('[data-effect-choose-error]')");
  expect(await page.evaluate<string>("(() => { const s = document.querySelector('[data-effect-param=lut]'); return s.options[s.selectedIndex].textContent; })()")).toBe("Teal Orange");
  await run("panel.show", { tool: "media" });
  await page.until("!!document.querySelector('[data-asset]')");
  expect(await has(`[data-asset="${id}"]`)).toBe(false);

  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await run("panel.show", { tool: null });
  await select([]);
}, 60_000);

test.skipIf(skip)("⌥⇧A animates a clip from its start to its end, wherever the playhead is; double-clicking an animation stretches it across its clip", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await run("timeline.zoom", { to: "fit" });
  await run("playhead.set", { time: 2 });
  await select([screen.id]);
  const across = (id: string) => {
    const c = clip(id);
    const a = c.animations.at(-1)!;
    return a && a.end === (c.mediaStart ?? 0) + c.duration && a.duration === c.duration;
  };
  await page.key("A", "KeyA", ["alt", "shift"]);
  await arrived(() => clip(screen.id).animations.length === 1);
  expect(across(screen.id)).toBe(true);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Add Animation Across Clip");
  await ui.core.undo(ui.handle);

  // A second-long one from the playhead (⇧A), then double-clicked.
  await run("playhead.set", { time: 2 });
  await Bun.sleep(300);
  await page.key("A", "KeyA", ["shift"]);
  await arrived(() => clip(screen.id).animations.length === 1);
  expect(across(screen.id)).toBe(false);
  await run("timeline.zoom", { to: "fit" });
  await Bun.sleep(300);
  const p = await timelinePlaces(screen.id);
  await page.dblclick(p.box.x + p.xAt(2.5), p.box.y + p.y + p.h / 2);
  await arrived(() => across(screen.id));
  expect(across(screen.id)).toBe(true);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Stretch Animation Across Clip");

  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await select([]);
}, 30_000);

test.skipIf(skip)("right-clicking a tool panel's tile offers to add it (to the selection, or an annotation at the playhead), counted as a use", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await select([screen.id]);
  await run("panel.show", { tool: "visualEffects" });
  const shadow = `[data-item="effect:crt-monitor"]`;
  await page.until(`!!document.querySelector('${shadow}')`);
  const before = clip(screen.id).effects.filter((e) => e.type === "crt-monitor").length;
  await page.rightClick(...(await centre(shadow)));
  await arrived(() => ui.menus.some((m) => m.startsWith("tile:")));
  expect(ui.menus.at(-1)).toBe("tile:Add to Selected Media");
  await ui.chooseTile("add");
  expect(clip(screen.id).effects.filter((e) => e.type === "crt-monitor").length).toBe(before + 1);
  expect(await ui.core.recentItems()).toContain("effect:crt-monitor");

  await run("panel.show", { tool: "annotations" });
  const text = `[data-item="annotation:text"]`;
  await page.until(`!!document.querySelector('${text}')`);
  await page.rightClick(...(await centre(text)));
  await arrived(() => ui.menus.at(-1) === "tile:Add at Playhead");
  expect(ui.menus.at(-1)).toBe("tile:Add at Playhead");
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await run("panel.show", { tool: null });
  await select([]);
}, 30_000);

test.skipIf(skip)("Sections: a band under the ruler; a plain drag on its empty time moves the playhead, a double-click-drag or ⌥-drag names a part (a name picked or typed), never over another; edges and the body drag, a double-click renames, ⌫ deletes, Esc names nothing", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await run("timeline.snapping", { on: false });
  const box = await timelineBox();
  const s = await session();
  const header = headerWidth(ui.core.doc(ui.handle).tracks);
  const xAt = (t: number) => box.x + header + ((t - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const y = box.y + RULER + BAND / 2;
  const sections = () => ui.core.doc(ui.handle).sections.map((x) => [x.name, Math.round(ticksToSeconds(x.start) * 10) / 10, Math.round(ticksToSeconds(x.end) * 10) / 10]);
  const span = s.timeline.end - s.timeline.start;
  const t = (f: number) => s.timeline.start + span * f;
  // A plain drag on empty time scrubs, as the ruler does: no section (they were drawn by accident).
  await page.drag([xAt(t(0.1)), y], [xAt(t(0.3)), y]);
  await Bun.sleep(200);
  expect(ui.core.doc(ui.handle).sections).toHaveLength(0);
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-section-namer]')")).toBe(false);
  expect(Math.abs((await session()).playhead - t(0.3))).toBeLessThan(span * 0.02);
  // A double-click then drag draws a part; type its name. No names are offered to pick.
  await page.dblDrag([xAt(t(0.1)), y], [xAt(t(0.3)), y]);
  await page.until("document.activeElement?.hasAttribute('data-section-name')");
  expect(await page.evaluate<number>("document.querySelectorAll('[data-section-namer] button').length")).toBe(0);
  await page.screenshot(join(dir, "section-namer.png"));
  await type("Intro");
  await page.key("Enter", "Enter");
  await arrived(() => ui.core.doc(ui.handle).sections.length === 1);
  // The page's copy too, before the next drag reads where Intro ends.
  await Bun.sleep(300);
  expect(sections()[0]![0]).toBe("Intro");
  // Another with ⌥, its name typed; dragged over Intro it stops at Intro's end.
  await page.drag([xAt(t(0.6)), y], [xAt(t(0.2)), y], ["alt"]);
  await page.until("document.activeElement?.hasAttribute('data-section-name')");
  await type("Demo");
  await page.key("Enter", "Enter");
  await arrived(() => ui.core.doc(ui.handle).sections.length === 2);
  const [intro, demo] = ui.core.doc(ui.handle).sections;
  expect(demo!.name).toBe("Demo");
  expect(demo!.start).toBe(intro!.end);
  await Bun.sleep(300);
  await page.screenshot(join(dir, "sections.png"));
  await page.drag([xAt(t(0.7)), y], [xAt(t(0.8)), y], ["alt"]);
  await page.until("document.activeElement?.hasAttribute('data-section-name')");
  // Esc names nothing, and no section is made.
  await page.key("Escape", "Escape");
  await page.until("!document.querySelector('[data-section-namer]')");
  expect(ui.core.doc(ui.handle).sections.length).toBe(2);
  // Intro's start dragged left; Demo's body dragged right; neither past the other.
  const introStart = ticksToSeconds(intro!.start);
  await page.drag([xAt(introStart) + 1, y], [xAt(t(0.05)), y]);
  await arrived(() => ticksToSeconds(ui.core.doc(ui.handle).sections[0]!.start) < introStart - 0.1);
  const demoBefore = ui.core.doc(ui.handle).sections[1]!;
  const mid = (ticksToSeconds(demoBefore.start) + ticksToSeconds(demoBefore.end)) / 2;
  await page.drag([xAt(mid), y], [xAt(mid + span * 0.1), y]);
  await arrived(() => ui.core.doc(ui.handle).sections[1]!.start > demoBefore.start);
  expect(ui.core.doc(ui.handle).sections[1]!.end - ui.core.doc(ui.handle).sections[1]!.start).toBe(demoBefore.end - demoBefore.start);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Move Section");
  // A double-click renames.
  const demoNow = ui.core.doc(ui.handle).sections[1]!;
  await page.dblclick(xAt((ticksToSeconds(demoNow.start) + ticksToSeconds(demoNow.end)) / 2), y);
  await page.until("document.activeElement?.hasAttribute('data-section-name')");
  expect(await page.evaluate<string>("document.activeElement.value")).toBe("Demo");
  await type("Explanation");
  await page.key("Enter", "Enter");
  await arrived(() => ui.core.doc(ui.handle).sections[1]!.name === "Explanation");
  // Picked, then a clip selected (as in the preview): ⌫ is the clip's, the section stays.
  const clipsBefore = clips().length;
  await page.click(xAt((ticksToSeconds(demoNow.start) + ticksToSeconds(demoNow.end)) / 2), y);
  await select([clips()[0]!.id]);
  await page.key("Backspace", "Backspace");
  await arrived(() => clips().length < clipsBefore);
  expect(ui.core.doc(ui.handle).sections.length).toBe(2);
  await ui.core.undo(ui.handle);
  // Picked, ⌫ deletes it (the clips stay).
  await page.click(xAt((ticksToSeconds(demoNow.start) + ticksToSeconds(demoNow.end)) / 2), y);
  await page.key("Backspace", "Backspace");
  await arrived(() => ui.core.doc(ui.handle).sections.length === 1);
  expect(clips().length).toBe(clipsBefore);
  expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Delete Section");
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  expect(ui.core.doc(ui.handle).sections).toEqual([]);
  await run("timeline.snapping", { on: true });
}, 30_000);

// Where two sections touch, a press just right of the join took the left one's end (the user, 2026-12-04): the one
// the pointer is over owns the join's side it is on.
test.skipIf(skip)("where two sections touch, the start of the one on the right drags from just right of the join, the end of the one on the left from just left of it", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await run("timeline.snapping", { on: false });
  const box = await timelineBox();
  const s = await session();
  const header = headerWidth(ui.core.doc(ui.handle).tracks);
  const xAt = (t: number) => box.x + header + ((t - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const y = box.y + RULER + BAND / 2;
  const span = s.timeline.end - s.timeline.start;
  const t = (f: number) => Math.round((s.timeline.start + span * f) * 30) / 30;
  const join = t(0.4);
  await run("section.add", { start: t(0.1), end: join, name: "Intro" });
  await run("section.add", { start: join, end: t(0.7), name: "Explanation" });
  await Bun.sleep(300);
  const [intro, expl] = ui.core.doc(ui.handle).sections;
  // The right one's start, pressed 3 points right of the join, made shorter.
  await page.drag([xAt(join) + 3, y], [xAt(join + span * 0.1), y]);
  await arrived(() => ui.core.doc(ui.handle).sections[1]!.start !== expl!.start);
  expect(ui.core.doc(ui.handle).sections[0]).toMatchObject({ id: intro!.id, start: intro!.start, end: intro!.end });
  expect(ticksToSeconds(ui.core.doc(ui.handle).sections[1]!.start)).toBeGreaterThan(join + span * 0.05);
  // The left one's end, pressed 3 points left of where it ends, made shorter.
  await page.drag([xAt(join) - 3, y], [xAt(join - span * 0.1), y]);
  await arrived(() => ui.core.doc(ui.handle).sections[0]!.end !== intro!.end);
  expect(ticksToSeconds(ui.core.doc(ui.handle).sections[0]!.end)).toBeLessThan(join - span * 0.05);
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await run("timeline.snapping", { on: true });
}, 30_000);

test.skipIf(skip)("a section's colour is chosen from its right-click menu's Colour (or by an agent), its bar drawn in it; Automatic goes back to its name's", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  try {
    const box = await timelineBox();
    const s = await session();
    const header = headerWidth(ui.core.doc(ui.handle).tracks);
    const span = s.timeline.end - s.timeline.start;
    // A tenth of what is shown, wherever no section is: wide enough to read its colour at any zoom.
    const free = [0.1, 0.3, 0.5, 0.7].map((f) => s.timeline.start + span * f).find((a) => !ui.core.doc(ui.handle).sections.some((x) => ticksToSeconds(x.start) < a + span * 0.1 && a < ticksToSeconds(x.end)))!;
    await run("section.add", { start: free, end: free + span * 0.1, name: "Demo" });
    const x = header + ((free + span * 0.05 - s.timeline.start) / span) * (box.w - header);
    const y = RULER + BAND / 2 + 6;
    const id = ui.core.doc(ui.handle).sections.find((x) => x.name === "Demo")!.id;
    const tone = (name: string) => page.evaluate<string>(`(() => { const c = document.createElement('canvas').getContext('2d'); c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--color-section-${name}').trim(); c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).join(); })()`);
    await page.rightClick(box.x + x, box.y + y);
    await arrived(() => ui.menus.includes(`section:${id}`));
    for (const color of ["green", "red"] as const) {
      await run("section.set", { section: id, color });
      const want = await tone(color);
      await page.until(`${timelinePixel(x, y)} === ${JSON.stringify(want)}`);
    }
    await run("section.set", { section: id, color: null });
    expect(ui.core.doc(ui.handle).sections.find((x) => x.id === id)!.color).toBeUndefined();
    await page.until(`${timelinePixel(x, y)} !== ${JSON.stringify(await tone("red"))}`);
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  }
}, 30_000);

test.skipIf(skip)("Comment on Clip (the clip menu) writes a comment over the clip, or the selection it is in, its text starting with their ids; Enter alone saves the ids", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const comments = () => ui.core.doc(ui.handle).comments;
  const open = async (clipId: string) => {
    ui.send("commentAction", { comment: clipId, op: "clip" });
    await page.until("document.activeElement?.hasAttribute('data-comment-text')", 5000);
    return page.evaluate<string>("document.activeElement.value");
  };
  try {
    await select([screen.id]);
    await Bun.sleep(200);
    expect(await open(screen.id)).toBe(`[${screen.id}] `);
    // Typed after the ids, which stay.
    await page.evaluate(`document.execCommand('insertText', false, 'zoom in on the menu')`);
    await page.key("Enter", "Enter");
    await arrived(() => comments().length === 1);
    const c = comments()[0]!;
    expect(c.text).toBe(`[${screen.id}] zoom in on the menu`);
    expect([c.start, c.end]).toEqual([clip(screen.id).start, clip(screen.id).start + clip(screen.id).duration]);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Add Comment");

    // Two selected, right-clicked on one: both ids, over both.
    await select([screen.id, callout.id]);
    await Bun.sleep(200);
    expect(await open(callout.id)).toBe(`[${screen.id}, ${callout.id}] `);
    await page.key("Enter", "Enter");
    await arrived(() => comments().length === 2);
    const both = comments().find((x) => x.id !== c.id)!;
    expect(both.text).toBe(`[${screen.id}, ${callout.id}]`);
    const ends = [screen.id, callout.id].map((id) => clip(id).start + clip(id).duration);
    expect(both.start).toBe(Math.min(clip(screen.id).start, clip(callout.id).start));
    expect(both.end).toBe(Math.max(...ends));

    // Esc leaves none.
    await open(screen.id);
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-comment-editor]')");
    expect(comments()).toHaveLength(2);

    // ⌥M does the same on the selection, and the clip menu shows it.
    await select([callout.id]);
    await Bun.sleep(200);
    await page.evaluate("document.activeElement?.blur()");
    await page.key("m", "KeyM", ["alt"]);
    await page.until("document.activeElement?.hasAttribute('data-comment-text')", 5000);
    expect(await page.evaluate<string>("document.activeElement.value")).toBe(`[${callout.id}] `);
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-comment-editor]')");
    expect((await ui.core.shortcuts()).find((x) => x.id === "edit.commentOnClip")!.keys.map(keysLabel)).toEqual(["⌥M"]);
    // As an agent's action: the comment over the selection, its text their ids.
    await run("edit.commentOnClip");
    await arrived(() => comments().length === 3);
    expect(comments().find((x) => x.text === `[${callout.id}]`)?.end).toBe(clip(callout.id).start + clip(callout.id).duration);
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  }
});

test.skipIf(skip)("a comment at a moment becomes one over a stretch from its right-click menu (comment.span), whose end then drags on the Comments lane; the same turns it back into a moment", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await run("timeline.snapping", { on: false });
  try {
    const box = await timelineBox();
    const s = await session();
    const header = headerWidth(ui.core.doc(ui.handle).tracks);
    const span = s.timeline.end - s.timeline.start;
    const xAt = (time: number) => box.x + header + ((time - s.timeline.start) / span) * (box.w - header);
    const y = box.y + COMMENTS_TOP + LANE / 2;
    const comment = () => ui.core.doc(ui.handle).comments[0]!;
    const start = Math.round((s.timeline.start + span * 0.2) * 30) / 30;
    await run("comment.add", { start, text: "Tighten this" });
    await run("comment.span", { comment: comment().id });
    expect(ticksToSeconds(comment().end!) - start).toBeCloseTo(Math.min(3, span * 0.8), 1);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Make Comment a Stretch");
    await Bun.sleep(300);
    const end = ticksToSeconds(comment().end!);
    await page.drag([xAt(end) - 2, y], [xAt(end + span * 0.1), y]);
    await arrived(() => ticksToSeconds(comment().end!) > end + span * 0.05);
    expect(ticksToSeconds(comment().start)).toBeCloseTo(start, 2);
    await run("comment.span", { comment: comment().id });
    expect(comment().end).toBeUndefined();
  } finally {
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
    await run("timeline.snapping", { on: true });
  }
}, 30_000);

test.skipIf(skip)("Comments: a lane under the Sections band; a plain press scrubs, a double-click-drag writes one over a stretch, ⌥-drag one over others, ⇧M one at the playhead (typed first, ⇧Enter a new line); they overlap each other and sections; hovered, its text shows; a click picks it and takes the playhead there, a double-click edits, a drag moves it, right-click offers its menu, ⌫ deletes it", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await run("timeline.snapping", { on: false });
  try {
    const box = await timelineBox();
    const s = await session();
    const header = headerWidth(ui.core.doc(ui.handle).tracks);
    const span = s.timeline.end - s.timeline.start;
    const t = (f: number) => s.timeline.start + span * f;
    const xAt = (time: number) => box.x + header + ((time - s.timeline.start) / span) * (box.w - header);
    const y = box.y + COMMENTS_TOP + LANE / 2;
    const comments = () => ui.core.doc(ui.handle).comments;
    const near = (a: number, b: number) => Math.abs(a - b) < span * 0.02;
    // A plain drag on empty time scrubs, as the ruler does: no comment.
    await page.drag([xAt(t(0.1)), y], [xAt(t(0.3)), y]);
    await Bun.sleep(200);
    expect(comments()).toHaveLength(0);
    expect(near((await session()).playhead, t(0.3))).toBe(true);
    await run("section.add", { start: t(0.05), end: t(0.5), name: "Demo" });
    // A double-click then drag writes one over that stretch; ⇧Enter is a new line, Enter saves.
    await page.dblDrag([xAt(t(0.1)), y], [xAt(t(0.3)), y]);
    await page.until("document.activeElement?.hasAttribute('data-comment-text')", 5000);
    await type("zoom in on the button");
    await page.key("Enter", "Enter", ["shift"]);
    await Bun.sleep(100);
    expect(await page.evaluate<boolean>("!!document.querySelector('[data-comment-editor]')")).toBe(true);
    await type("zoom in on the button\nthen hold");
    await page.screenshot(join(dir, "comment-editor.png"));
    await page.key("Enter", "Enter");
    await arrived(() => comments().length === 1);
    const zoom = comments()[0]!;
    expect(zoom.text).toBe("zoom in on the button\nthen hold");
    expect(near(ticksToSeconds(zoom.start), t(0.1)) && near(ticksToSeconds(zoom.end!), t(0.3))).toBe(true);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Add Comment");
    // Another over part of it with ⌥ (a press on it would take it), inside the same section.
    await Bun.sleep(300);
    await page.drag([xAt(t(0.2)), y], [xAt(t(0.4)), y], ["alt"]);
    await page.until("document.activeElement?.hasAttribute('data-comment-text')", 5000);
    await type("add a caption");
    await page.key("Enter", "Enter");
    await arrived(() => comments().length === 2);
    // ⇧M: one at the playhead, its text typed first; Esc leaves none behind.
    await run("playhead.set", { time: t(0.6) });
    // The page's copy of the playhead, which ⇧M reads.
    await Bun.sleep(300);
    await page.key("M", "KeyM", ["shift"]);
    await page.until("document.activeElement?.hasAttribute('data-comment-text')", 5000);
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-comment-editor]')");
    expect(comments()).toHaveLength(2);
    await page.key("M", "KeyM", ["shift"]);
    await page.until("document.activeElement?.hasAttribute('data-comment-text')", 5000);
    await type("check the audio");
    await page.key("Enter", "Enter");
    await arrived(() => comments().length === 3);
    const pin = comments().find((c) => c.end === undefined)!;
    expect(pin.text).toBe("check the audio");
    expect(ticksToSeconds(pin.start)).toBeCloseTo(t(0.6), 1);
    expect(ui.core.doc(ui.handle).sections).toHaveLength(1);
    await Bun.sleep(300);
    await page.screenshot(join(dir, "comments.png"));
    // Hovered, its text shows; off it, it goes.
    await page.move(xAt(t(0.6)), y);
    await page.until("document.querySelector('[data-comment-tip]')?.textContent === 'check the audio'");
    await page.move(xAt(t(0.8)), y);
    await page.until("!document.querySelector('[data-comment-tip]')");
    // A click picks it and takes the playhead there.
    await run("playhead.set", { time: t(0.9) });
    await page.click(xAt(t(0.6)), y);
    for (let i = 0; i < 100 && !near((await session()).playhead, t(0.6)); i++) await Bun.sleep(20);
    expect(near((await session()).playhead, t(0.6))).toBe(true);
    // A double-click edits it.
    await page.dblclick(xAt(t(0.6)), y);
    await page.until("document.activeElement?.hasAttribute('data-comment-text')", 5000);
    expect(await page.evaluate<string>("document.activeElement.value")).toBe("check the audio");
    await type("check the audio levels");
    await page.key("Enter", "Enter");
    await arrived(() => comments().find((c) => c.id === pin.id)?.text === "check the audio levels");
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Edit Comment");
    await page.rightClick(xAt(t(0.6)), y);
    await arrived(() => ui.menus.includes(`comment:${pin.id}`));
    // Its body dragged later: the same length, one step.
    await Bun.sleep(200);
    await page.drag([xAt(t(0.15)), y], [xAt(t(0.2)), y]);
    await arrived(() => comments().find((c) => c.id === zoom.id)!.start > zoom.start);
    const moved = comments().find((c) => c.id === zoom.id)!;
    expect(moved.end! - moved.start).toBe(zoom.end! - zoom.start);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Move Comment");
    // Picked, then a section picked: ⌫ takes the section, not the comment. Picked again, ⌫ takes the comment, and only it.
    await Bun.sleep(300);
    await page.click(xAt(t(0.6)), y);
    await page.click(xAt(t(0.45)), box.y + RULER + BAND / 2);
    await page.key("Backspace", "Backspace");
    await arrived(() => ui.core.doc(ui.handle).sections.length === 0);
    expect(comments()).toHaveLength(3);
    await ui.core.undo(ui.handle);
    await Bun.sleep(300);
    const clipCount = clips().length;
    await page.click(xAt(t(0.6)), y);
    await page.key("Backspace", "Backspace");
    await arrived(() => comments().length === 2);
    expect(clips().length).toBe(clipCount);
    expect(ui.core.doc(ui.handle).sections).toHaveLength(1);
    expect((await ui.core.history(ui.handle)).undo.at(-1)).toBe("Delete Comment");
  } finally {
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await run("timeline.snapping", { on: true });
  }
}, 40_000);

test.skipIf(skip)("Settings › AI › Camera Angles has a Model: B-roll's list, Seedance 2.5 by default, Wan 3.0 to pick (it declines fewer takes), its hint saying what each does", async () => {
  await ui.core.uiOpen(ui.handle, "settings", "ai");
  await page.until("document.querySelector('[data-preference=angleModel]')?.value === 'seedance'");
  const listed = (id: string) => page.evaluate<string[]>(`[...document.querySelectorAll('[data-preference=${id}] option')].map((o) => o.textContent)`);
  expect(await listed("angleModel")).toEqual(await listed("brollModel"));
  expect(await listed("angleModel")).toEqual(expect.arrayContaining(["Seedance 2.5", "Wan 3.0", "Kling 4.0"]));
  expect(await page.evaluate<string>("document.querySelector('[data-settings-section]').textContent")).toContain("the lips kept to your voice");
  await page.evaluate(`(() => { const s = document.querySelector('[data-preference="angleModel"]'); s.value = 'wan'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let i = 0; i < 50 && (await ui.core.preferences()).find((p) => p.id === "angleModel")!.value !== "wan"; i++) await Bun.sleep(50);
  expect((await ui.core.preferences()).find((p) => p.id === "angleModel")!.value).toBe("wan");
  await page.until("document.querySelector('[data-settings-section]').textContent.includes(\"lip-synced to your voice\")");
  await ui.core.setPreference("angleModel", "seedance");
  await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()");
  await page.until("!document.querySelector('[data-settings-nav]')");
});

test.skipIf(skip)("every right-hand panel is as wide as Properties, so opening Music or a review never moves the canvas", async () => {
  await run("panel.show", { properties: true });
  // The canvas's card grows to fill its row; the panel on the right of that row is Properties or what replaces it.
  const widths = () => page.evaluate<{ panel: number; canvas: number }>(`(() => {
    const canvas = document.querySelector('.panel-card.flex-1');
    return { panel: Math.round(canvas.parentElement.lastElementChild.getBoundingClientRect().width), canvas: Math.round(canvas.getBoundingClientRect().width) };
  })()`);
  await page.until("document.querySelector('.panel-card.flex-1')?.parentElement.lastElementChild !== document.querySelector('.panel-card.flex-1')");
  const properties = await widths();
  expect(properties.panel).toBe(320);
  await run("music.review", { tab: "music" });
  await page.until("!!document.querySelector('[data-music-review]')");
  expect(await widths()).toEqual(properties);
  await run("music.close");
  await run("silences.review", {});
  await page.until("!!document.querySelector('[data-silence-review]')");
  expect(await widths()).toEqual(properties);
  await run("silences.close");
  await page.until("!document.querySelector('[data-silence-review]')");
});

// Shift-dragging opened the space but drew the clips back where they were until the edit came back, then jumped
// (the user, 2026-11-06): kept drawn where it was released, as a moved clip is.
test.skipIf(skip)("a ⇧-drag that opens space keeps the clips after it where it put them while the edit is applied", async () => {
  await select([]);
  await run("timeline.view", { start: 0, end: 20 });
  // Room before it for the playhead.
  await run("clip.move", { clips: [callout.id], by: 3, linked: false });
  await Bun.sleep(200);
  const c = clip(callout.id);
  const { y, h, xAt, box } = await timelinePlaces(callout.id);
  const start = ticksToSeconds(c.start);
  const end = ticksToSeconds(c.start + c.duration);
  await run("playhead.set", { time: start - 0.5 });
  await Bun.sleep(200);
  // The callout's body where it is now: dragged, it moves right and this point shows what was under it.
  const [ox, oy] = [xAt(Math.min(end - 0.3, start + 0.6)), y + h - 6];
  const sample = timelinePixel(ox, oy);
  const body = await page.evaluate<string>(sample);
  const px = xAt(start - 0.5);
  ui.faults.runDelay = 60;
  try {
    await page.down(box.x + px, box.y + oy, ["shift"]);
    for (let i = 1; i <= 10; i++) {
      await page.move(box.x + px + ((xAt(start + 1.5) - px) * i) / 10, box.y + oy, ["shift"]);
      await Bun.sleep(16);
    }
    await page.evaluate(`window.__frames = []; (function tick() { window.__frames.push(${sample}); if (window.__frames.length < 40) requestAnimationFrame(tick); })()`);
    await page.up(box.x + xAt(start + 1.5), box.y + oy, ["shift"]);
    await arrived(() => ticksToSeconds(clip(callout.id).start) > start + 1);
    await page.until("window.__frames.length >= 40");
  } finally {
    ui.faults.runDelay = 0;
  }
  const frames = await page.evaluate<string[]>("window.__frames");
  expect(ticksToSeconds(clip(callout.id).start)).toBeCloseTo(start + 2, 1);
  expect(frames.filter((f) => f === body).length).toBe(0);
  await ui.core.undo(ui.handle);
  await ui.core.undo(ui.handle);
});

// A ⇧-drag left from where clips end closed nothing: no room before the point, so the gap after it stayed (the user,
// 2026-11-06). With no room before it, dragged left it closes the gap after it until the clips touch.
test.skipIf(skip)("a ⇧-drag left from where clips end, with no room before it, closes the gap after it until the clips touch", async () => {
  await select([]);
  const end = ticksToSeconds(projectDuration(ui.core.doc(ui.handle)));
  const ids = () => new Set(clips().map((c) => c.id));
  const before = ids();
  await run("edit.addAnnotation", { preset: "text", time: end + 1, duration: 2 });
  await run("edit.addAnnotation", { preset: "text", time: end + 5, duration: 2 });
  const [first, second] = clips().filter((c) => !before.has(c.id)).sort((a, b) => a.start - b.start);
  const firstEnd = ticksToSeconds(first!.start + first!.duration);
  expect(ticksToSeconds(second!.start) - firstEnd).toBeCloseTo(2, 1);
  await run("timeline.view", { start: end - 1, end: end + 10 });
  await run("playhead.set", { time: firstEnd });
  await Bun.sleep(300);
  const box = await timelineBox();
  const s = await session();
  const header = headerWidth(ui.core.doc(ui.handle).tracks);
  const xAt = (t: number) => box.x + header + ((t - s.timeline.start) / (s.timeline.end - s.timeline.start)) * (box.w - header);
  const startOf = (id: string) => ticksToSeconds(clips().find((c) => c.id === id)!.start);
  // Half way: the gap closes as far as it is dragged.
  await page.drag([xAt(firstEnd), box.y + RULER / 2], [xAt(firstEnd - 1), box.y + RULER / 2], ["shift"]);
  await arrived(() => startOf(second!.id) < firstEnd + 1.5);
  expect(startOf(second!.id)).toBeCloseTo(firstEnd + 1, 1);
  await Bun.sleep(200);
  // A millisecond past the first clip's end, as the playhead's rounding can put it, is still where it ends.
  await run("playhead.set", { time: firstEnd + 0.001 });
  await Bun.sleep(200);
  // From the playhead on the ruler, left past what is left of it: it stops when the clips touch.
  await page.drag([xAt(firstEnd), box.y + RULER / 2], [xAt(firstEnd - 3), box.y + RULER / 2], ["shift"]);
  await arrived(() => ticksToSeconds(clips().find((c) => c.id === second!.id)!.start) < firstEnd + 1);
  expect(ticksToSeconds(clips().find((c) => c.id === second!.id)!.start)).toBeCloseTo(firstEnd, 2);
  expect(ticksToSeconds(clips().find((c) => c.id === first!.id)!.start)).toBeCloseTo(end + 1, 2);
  expect((await session()).playhead).toBeCloseTo(firstEnd, 2);
  for (let i = 0; i < 4; i++) await ui.core.undo(ui.handle);
  await run("timeline.zoom", { to: "fit" });
});

// A project opened with its waveforms and thumbnails already made got none: they came before the reply to the
// window's `init`, which wiped them, and nothing sent them again (the user, 2026-11-06).
test.skipIf(skip)("the project shown again (the reply to init) keeps the pictures the window already has", async () => {
  // Whatever the bin shows after the flows before this one: the Media panel open, one of its items.
  await run("panel.show", { tool: "media" });
  await page.until("!!document.querySelector('[data-asset]')", 4000);
  const asset = { id: await page.evaluate<string>("document.querySelector('[data-asset]').getAttribute('data-asset')") };
  const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  ui.send("media", { thumbs: { [`asset:${asset.id}`]: pixel } });
  const shown = `document.querySelector('[data-asset="${asset.id}"] img')?.getAttribute('src') === ${JSON.stringify(pixel)}`;
  await page.until(shown, 4000);
  ui.send("opened", { path: ui.handle, name: "project", project: ui.core.doc(ui.handle), session: await ui.core.session(ui.handle), rev: 0 });
  await Bun.sleep(300);
  expect(await page.evaluate<boolean>(shown)).toBe(true);
});

// A project opened in a new window got no waveforms and only the later thumbnails: they came before the reply to
// `init` cleared the window for it, and nothing sent them again (the user, 2026-12-15).
test.skipIf(skip)("a window showing a project afresh asks for its pictures once it has cleared them, and gets them", async () => {
  const waveforms = () => page.evaluate<number>("Object.keys(window.harness.replica.get().waveforms).length");
  await page.until("Object.keys(window.harness.replica.get().waveforms).length > 0", 8000);
  const doc = { project: ui.core.doc(ui.handle), session: await ui.core.session(ui.handle), rev: 0 };
  ui.send("opened", { path: "/elsewhere.beproj", name: "elsewhere", ...doc });
  await arrived(() => ui.menus.includes("pictures:/elsewhere.beproj"));
  expect(await waveforms()).toBe(0);
  ui.send("opened", { path: ui.handle, name: "project", ...doc });
  await arrived(() => ui.menus.includes(`pictures:${ui.handle}`));
  await page.until("Object.keys(window.harness.replica.get().waveforms).length > 0", 4000);
  // The same project again keeps them and asks for nothing.
  const asked = ui.menus.length;
  ui.send("opened", { path: ui.handle, name: "project", ...doc });
  await Bun.sleep(300);
  expect(await waveforms()).toBeGreaterThan(0);
  expect(ui.menus.slice(asked)).not.toContain(`pictures:${ui.handle}`);
});

test.skipIf(skip)("Yours: a transition an agent saved shows in the Transitions panel's Yours tab with its rendered preview, is placed by a double-click with its recipe copied in, is in the Kind menu, and its × deletes it from Yours (the placed one keeps its copy)", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await ui.core.setPreference("transitionRecipes", "[]");
  await run("clip.split", { at: 2 });
  await run("playhead.set", { time: 2.1 });
  await run("panel.show", { tool: "transitions" });
  await page.until(`!!document.querySelector('[data-transition-tabs]')`);
  await page.click(...(await centre("[data-transition-tabs] button:nth-child(3)")));
  await page.until("!!document.querySelector('[data-yours-empty]')");
  const recipe = { name: "Centre Iris", title: "A hard circle opens on the next shot", tab: "simple" as const, seconds: 0.5, combine: "shader" as const, shader: { id: "circle-open" as const, params: [0.01] }, passes: [], controls: [] };
  const { kind } = await ui.core.defineTransition(recipe);
  await page.until(`!!document.querySelector('[data-transition-preview="${kind}"]')`);
  expect(await page.evaluate<boolean>(`getComputedStyle(document.querySelector('[data-transition-preview="${kind}"]')).backgroundImage.startsWith('url("data:image/png')`)).toBe(true);
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-yours-empty]')")).toBe(false);
  await page.screenshot(join(dir, "transitions-yours.png"));
  await page.dblclick(...(await centre(`[data-item="transition:${kind}"]`)));
  await arrived(() => clips().some((c) => c.type === "transition"));
  const t = clips().find((c) => c.type === "transition")!;
  expect(t.props.transition).toMatchObject({ kind, recipe });
  await page.until("!!document.querySelector('[data-transition-kind]')");
  expect(await page.evaluate<string>("document.querySelector('[data-transition-kind]').value")).toBe(kind);
  // The menu: Beacon's transitions A–Z, then the user's own in a group of their own.
  const menu = await page.evaluate<{ builtIn: string[]; yours: string[] }>(`(() => { const s = document.querySelector('[data-transition-kind]'); return { builtIn: [...s.children].filter((o) => o.tagName === 'OPTION').map((o) => o.textContent), yours: [...s.querySelectorAll('optgroup[label="Yours"] option')].map((o) => o.textContent) }; })()`);
  expect(menu.builtIn.length).toBeGreaterThan(30);
  expect(menu.builtIn).toEqual([...menu.builtIn].sort((a, b) => a.localeCompare(b)));
  expect(menu.builtIn[0]).toBe("Blocks");
  expect(menu.yours).toEqual(["Centre Iris"]);
  // Deleted from Yours: gone from the tab, while the placed one keeps its copy and its name in the menu.
  await page.hover(...(await centre(`[data-item="transition:${kind}"]`)));
  await page.click(...(await centre(`[data-yours-delete="${kind}"]`)));
  await page.until("!!document.querySelector('[data-yours-empty]')");
  expect(JSON.parse((await ui.core.preferences()).find((p) => p.id === "transitionRecipes")!.value)).toEqual([]);
  expect(clips().find((c) => c.id === t.id)!.props.transition).toMatchObject({ kind, recipe });
  expect(await page.evaluate<string>(`[...document.querySelectorAll('[data-transition-kind] option')].find((o) => o.value === "${kind}")?.textContent ?? ""`)).toBe("Centre Iris");
  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await page.click(...(await centre("[data-transition-tabs] button:first-child")));
}, 60_000);

test.skipIf(skip)("Overlays in Stylised: Beacon's own among its tiles, the user's in Your overlays at its end, added with its Add tile (read, previewed, placed by a double-click with the video in the Media Bin; a file that isn't one says why), not in Yours, and × takes one out", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await ui.core.setPreference("transitionRecipes", "[]");
  await run("clip.split", { at: 2 });
  await run("playhead.set", { time: 2.1 });
  await run("panel.show", { tool: "transitions" });
  await page.until(`!!document.querySelector('[data-transition-tabs]')`);
  await page.click(...(await centre("[data-transition-tabs] button:nth-child(2)")));
  await page.until("!!document.querySelector('[data-add-overlay]')");
  for (const kind of ["ink-bloom", "paper-rip"]) expect(await page.evaluate<boolean>(`!!document.querySelector('[data-item="transition:${kind}"] [data-transition-preview]')`), kind).toBe(true);

  const broken = join(dir, "Not A Video.mp4");
  writeFileSync(broken, "no");
  ui.chooseFile(broken);
  await page.click(...(await centre("[data-add-overlay]")));
  await page.until("!!document.querySelector('[data-overlay-error]')", 20_000);
  expect(ui.menus).toContain("chooseFile:mp4,mov,m4v,webm");

  // Light on black: its right half white in its middle, black again by its end.
  const [w, h] = [160, 90];
  const raw = new Uint8Array(w * h * 10);
  for (let f = 4; f < 7; f++) for (let y = 0; y < h; y++) raw.fill(255, f * w * h + y * w + w / 2, f * w * h + (y + 1) * w);
  const leak = join(dir, "Soft Leak.mp4");
  Bun.spawnSync([tool("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w}x${h}`, "-r", "10", "-i", "-", "-c:v", "h264_videotoolbox", "-b:v", "2M", "-pix_fmt", "yuv420p", leak], { stdin: raw });
  ui.chooseFile(leak);
  await page.click(...(await centre("[data-add-overlay]")));
  const kind = "yours-overlay-soft-leak";
  await page.until(`!!document.querySelector('[data-transition-preview="${kind}"]')`, 60_000);
  // The tile shows once Yours is saved, a moment before the reply clears the earlier file's error.
  await page.until("!document.querySelector('[data-overlay-error]')");
  await page.evaluate("document.querySelector('[data-your-overlays]').scrollIntoView({ block: 'center' })");
  await page.screenshot(join(dir, "transitions-overlay.png"));
  await page.dblclick(...(await centre(`[data-item="transition:${kind}"]`)));
  await arrived(() => clips().some((c) => c.type === "transition"));
  const t = clips().find((c) => c.type === "transition")!;
  const overlay = (t.props.transition as { recipe: { overlay: { library: string; assetId: string; mode: string } } }).recipe.overlay;
  expect(overlay).toMatchObject({ library: "soft-leak", mode: "screen" });
  expect(ui.core.doc(ui.handle).assets[overlay.assetId]?.name).toBe("Soft Leak");

  // Not one of Yours (agents' designs), and × takes it out of Your overlays.
  await page.click(...(await centre("[data-transition-tabs] button:nth-child(3)")));
  await page.until("!!document.querySelector('[data-yours-empty]')");
  await page.click(...(await centre("[data-transition-tabs] button:nth-child(2)")));
  await page.until(`!!document.querySelector('[data-item="transition:${kind}"]')`);
  await page.hover(...(await centre(`[data-item="transition:${kind}"]`)));
  await page.click(...(await centre(`[data-yours-delete="${kind}"]`)));
  await page.until(`!document.querySelector('[data-item="transition:${kind}"]')`);
  expect(await ui.core.query(ui.handle, "transition.overlays", {})).toEqual([]);

  for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  await page.click(...(await centre("[data-transition-tabs] button:first-child")));
}, 120_000);

test.skipIf(skip)("Transitions: a panel of tiles previewed on hover, in Simple and Stylised tabs (Simple first in a landscape video), each A–Z by name; double-clicking one puts it on the nearest cut (every track cut there) on a Transitions track, with its own tab; changing the kind keeps the clip; Apply to All covers the other cut where every track cuts", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  await run("clip.split", { at: 2 });
  await run("clip.split", { at: 4 });
  await run("playhead.set", { time: 2.2 });
  await run("panel.show", { tool: "transitions" });
  await page.until(`!!document.querySelector('[data-item="transition:dip"]')`);
  const tiles = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-transition-preview]')].map((e) => e.dataset.transitionPreview)");
  expect(await tiles()).toEqual(["blur", "crossfade", "cube", "dip", "doorway", "iris", "page-curl", "push", "slide", "wipe"]);
  const stylised = async () => {
    await page.click(...(await centre('[data-transition-tabs] button:nth-child(2)')));
    await page.until(`!!document.querySelector('[data-item="transition:zoom"]')`);
  };
  expect(await page.evaluate<boolean>(`document.body.innerText.includes(${JSON.stringify("Drag onto a clip's edge, or double-click for the whole picture at the nearest cut")})`)).toBe(true);
  await page.dblclick(...(await centre('[data-item="transition:dip"]')));
  const transitions = () => clips().filter((c) => c.type === "transition");
  await arrived(() => transitions().length === 1);
  const t = transitions()[0]!;
  expect(ticksToSeconds(t.start + t.duration / 2)).toBe(2);
  expect(ui.core.doc(ui.handle).tracks.find((k) => k.clips.some((c) => c.id === t.id))!.name).toBe("Transitions");
  await page.until("!!document.querySelector('[data-transition-tab]')");
  expect((await session()).inspector).toBe("transition");

  // Another kind from the tab: the same clip, now a Flash in white.
  await page.evaluate(`(() => { const s = document.querySelector('[data-transition-kind]'); s.value = 'flash'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await arrived(() => (transitions()[0]?.props.transition as { kind: string } | undefined)?.kind === "flash");
  expect(transitions().map((c) => c.id)).toEqual([t.id]);
  expect(transitions()[0]).toMatchObject({ start: t.start, duration: t.duration });
  expect((transitions()[0]!.props.transition as { color: number[] }).color).toEqual([1, 1, 1, 1]);

  // Ink, then one of its styles from the Style list (each option its own rendered preview), then its own control.
  await page.evaluate(`(() => { const s = document.querySelector('[data-transition-kind]'); s.value = 'ink'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await arrived(() => (transitions()[0]?.props.transition as { kind: string } | undefined)?.kind === "ink");
  await page.until("!!document.querySelector('[data-transition-style]') && !!document.querySelector('[data-transition-knob=\"wobble\"]')");
  await page.click(...(await centre("[data-transition-style]")));
  await page.until(`!!document.querySelector('[data-option="splash"] .tr-ink--splash')`);
  await page.click(...(await centre('[data-option="splash"]')));
  await arrived(() => (transitions()[0]?.props.transition as { style?: string } | undefined)?.style === "splash");
  // Chosen, the list closes (it sat in a <label>, which clicked its button again and reopened it).
  await page.until("!document.querySelector('[data-transition-tab] [data-option]')");
  // Drips have no blob: Ink's blob controls go.
  await page.click(...(await centre("[data-transition-style]")));
  await page.until(`!!document.querySelector('[data-option="drips"]')`);
  await page.click(...(await centre('[data-option="drips"]')));
  await arrived(() => (transitions()[0]?.props.transition as { style?: string } | undefined)?.style === "drips");
  await page.until("!document.querySelector('[data-transition-knob=\"wobble\"]')");
  await run("panel.show", { tool: "transitions" });
  await stylised();
  await page.click(...(await centre('[data-transition-tabs] button:first-child')));
  await page.evaluate(`(() => { const s = document.querySelector('[data-transition-kind]'); s.value = 'flash'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await arrived(() => (transitions()[0]?.props.transition as { kind: string } | undefined)?.kind === "flash");
  expect((transitions()[0]!.props.transition as { style?: string }).style).toBeUndefined();

  // A style can bring its own controls: Cube turned from outside has none, from inside a direction and a colour.
  await page.evaluate(`(() => { const s = document.querySelector('[data-transition-kind]'); s.value = 'cube'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await arrived(() => (transitions()[0]?.props.transition as { kind: string } | undefined)?.kind === "cube");
  await page.until("!!document.querySelector('[data-transition-style]')");
  expect(await page.evaluate<boolean>("!!document.querySelector('[data-transition-direction]')")).toBe(false);
  await run("clip.set", { clip: t.id, props: { transition: { style: "inside" } } });
  await page.until("!!document.querySelector('[data-transition-direction]')");
  await page.evaluate(`(() => { const s = document.querySelector('[data-transition-kind]'); s.value = 'flash'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await arrived(() => (transitions()[0]?.props.transition as { kind: string } | undefined)?.kind === "flash");

  // Apply to All: the cut at 4 s gets it too (and any other where every track cuts), as one undo step.
  await page.click(...(await centre("[data-transition-all]")));
  await arrived(() => transitions().length >= 2);
  const centres = transitions().map((c) => ticksToSeconds(c.start + c.duration / 2));
  expect(centres).toContain(2);
  expect(centres).toContain(4);
  expect(transitions().every((c) => (c.props.transition as { kind: string }).kind === "flash")).toBe(true);
  await ui.core.undo(ui.handle);
  expect(transitions().length).toBe(1);

  await run("timeline.view", { start: 0, end: 8 });
  // Dragged where no clip takes it (the Transitions track's empty time), over the whole picture at the cut nearest the drop.
  const piece = clips().find((c) => c.assetId === screen.assetId && ticksToSeconds(c.start) === 4)!;
  let { box, xAt, y, h } = await timelinePlaces(piece.id);
  const row = await timelinePlaces(transitions()[0]!.id);
  // Stylised A–Z too: using one doesn't move it.
  await ui.core.itemUsed("transition:whip");
  await stylised();
  expect(await tiles()).toEqual(["glitch-blocks", "burst", "cross-zoom", "film-burn", "flash", "flicker", "glitch", "grid", "ink", "ink-bloom", "light-leak", "light-sweep", "paper-rip", "pixelize", "liquid", "rgb-split", "ripped-paper", "ripple", "shake", "speed-ramp", "splat", "swirl", "tv-off", "vhs", "warp", "whip", "whip-pan", "zoom"]);
  await page.drag(await centre('[data-item="transition:zoom"]'), [box.x + xAt(4.4), box.y + row.y + row.h / 2], undefined, 20);
  await arrived(() => transitions().length === 2);
  const zoom = transitions().find((c) => (c.props.transition as { kind: string }).kind === "zoom")!;
  expect(ticksToSeconds(zoom.start + zoom.duration / 2)).toBe(4);

  // Dragged onto a clip near its start, at a cut: going into that clip and out of the one before (not their linked
  // camera or audio), drawn as a block either side of the cut; clicked, both halves are selected in the fx tab; one's
  // inner edge dragged, both last longer.
  // The recording's bottom track scrolled into view: other tests leave more tracks than fit. The timeline clamps
  // the offset to its tracks' height a moment later, so it's measured once that has come back.
  await run("timeline.scroll", { top: 10_000 });
  for (let k = 0; k < 100 && ((await session()).timeline.top ?? 0) >= 10_000; k++) await Bun.sleep(20);
  ({ box, xAt, y, h } = await timelinePlaces(piece.id));
  const before = clips().find((c) => c.assetId === screen.assetId && c.start + c.duration === piece.start)!;
  await page.drag(await centre('[data-item="transition:whip"]'), [box.x + xAt(4.2), box.y + y + h / 2], undefined, 20);
  await arrived(() => clip(piece.id).effects.some((e) => e.type === "transition-in"));
  const fx = clip(piece.id).effects.find((e) => e.type === "transition-in")!;
  const out = clip(before.id).effects.find((e) => e.type === "transition-out")!;
  expect(fx.params).toMatchObject({ kind: "whip", duration: 0.15 });
  expect(out.params).toMatchObject({ kind: "whip", duration: 0.15 });
  expect(clips().filter((c) => (c.linkId === piece.linkId || c.linkId === before.linkId) && c.id !== piece.id && c.id !== before.id).every((c) => !c.effects.some((e) => e.type.startsWith("transition-")))).toBe(true);
  expect((await session()).inspector).toBe("effects");
  await page.until(`${timelinePixel(xAt(4.03), y + h - 6)} === "39,160,140" && ${timelinePixel(xAt(3.97), y + h - 6)} === "39,160,140"`);
  await run("selection.clear");
  await run("effect.select", { effects: [] });
  await page.click(box.x + xAt(4.07), box.y + y + h / 2);
  for (let k = 0; k < 100 && (await session()).effects.length !== 2; k++) await Bun.sleep(20);
  expect((await session()).effects).toEqual([{ clip: piece.id, id: fx.id }, { clip: before.id, id: out.id }]);
  await page.drag([box.x + xAt(4.15), box.y + y + h / 2], [box.x + xAt(4.65), box.y + y + h / 2], undefined, 12);
  await arrived(() => Number(clip(piece.id).effects.find((e) => e.id === fx.id)!.params.duration) > 0.5);
  expect(Number(clip(piece.id).effects.find((e) => e.id === fx.id)!.params.duration)).toBeCloseTo(0.65, 1);
  expect(Number(clip(before.id).effects.find((e) => e.id === out.id)!.params.duration)).toBeCloseTo(0.65, 1);

  // A saved transition chosen in the edge's Kind menu (a plain menu: its options have no pictures) brings its recipe.
  const saved = { name: "Edge Iris", title: "A hard circle opens on the next shot", tab: "simple" as const, seconds: 0.5, combine: "shader" as const, shader: { id: "circle-open" as const, params: [0.01] }, passes: [], controls: [] };
  const { kind: yoursKind } = await ui.core.defineTransition(saved);
  await page.until(`!!document.querySelector('[data-effect-param="kind"] option[value="${yoursKind}"]')`);
  await page.evaluate(`(() => { const s = document.querySelector('[data-effect-param="kind"]'); s.value = ${JSON.stringify(yoursKind)}; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await arrived(() => clip(piece.id).effects.find((e) => e.id === fx.id)!.params.kind === yoursKind);
  expect(clip(piece.id).effects.find((e) => e.id === fx.id)!.params.recipe).toEqual(saved);
  await ui.core.removeTransition(yoursKind);

  // A Crossfade from the fx section's kind menu keeps the pair; its Apply to All puts the pair on the track's other cut
  // (the clip at 2 s), one undo step.
  await run("effect.set", { effects: [{ clip: piece.id, effect: fx.id }, { clip: before.id, effect: out.id }], params: { kind: "crossfade" } });
  await page.until("!!document.querySelector('[data-effect-tune-run]')");
  await page.click(...(await centre("[data-effect-tune-run]")));
  const first = clips().find((c) => c.assetId === screen.assetId && c.start + c.duration === before.start)!;
  await arrived(() => clip(first.id).effects.some((e) => e.type === "transition-out"));
  expect(clip(first.id).effects.find((e) => e.type === "transition-out")!.params).toMatchObject({ kind: "crossfade" });
  expect(clip(before.id).effects.find((e) => e.type === "transition-in")!.params).toMatchObject({ kind: "crossfade" });

  await run("timeline.scroll", { top: 0 });
  while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  expect(transitions().length).toBe(0);
}, 30_000);

test.skipIf(skip)("Send to AI: shown while there are comments; the first press asks where they go (a background run of Claude or ChatGPT where installed, or copied for an open session), and the choice is used after; a run fades its comments, says who is on it, ends with how many were done, and opens again in Terminal", async () => {
  const runs = () => (existsSync(join(dir, "ai-runs.txt")) ? readFileSync(join(dir, "ai-runs.txt"), "utf8").trim().split("\n").length : 0);
  const comments = () => ui.core.doc(ui.handle).comments;
  const chosen = (await ui.core.settings()).sendToAi;
  try {
    expect(await has("[data-send-to-ai-button]")).toBe(false);
    await run("comment.add", { start: 1, text: "zoom in on the menu" });
    await run("comment.add", { start: 2, end: 3, text: "add the logo" });
    await page.until("document.querySelector('[data-send-to-ai-button]')?.textContent === 'Send to AI (2)'", 5000);

    // The button and its ▾ are one: joined, the same height.
    expect(await page.evaluate<number[]>("(() => { const [a, b] = ['button', 'choose'].map((k) => document.querySelector(`[data-send-to-ai-${k}]`).getBoundingClientRect()); return [Math.round(b.left - a.right), Math.round(b.height - a.height)]; })()")).toEqual([0, 0]);
    await page.screenshot(join(dir, "send-to-ai-button.png"));

    await page.click(...(await centre("[data-send-to-ai-button]")));
    await page.until("!!document.querySelector('[data-send-to-ai-app=claude]')", 5000);
    // Beacon Cloud (signed out: it leads to signing in), Claude (installed here) and Copy; ChatGPT, not installed, isn't offered.
    expect(await page.evaluate<string[]>("[...document.querySelectorAll('[data-send-to-ai-picker] button')].map((b) => b.firstElementChild?.textContent ?? b.textContent)")).toEqual(["Run with Beacon Cloud", "Run with Claude", "Copy for an open session", "Cancel"]);
    await page.screenshot(join(dir, "send-to-ai-picker.png"));
    await page.click(...(await centre("[data-send-to-ai-copy]")));
    await arrived(() => ui.copied.at(-1)?.includes("project_open") ?? false);
    expect(ui.copied.at(-1)).toContain(join(dir, "e2e.beproj"));
    expect(ui.copied.at(-1)).toContain(`[${comments()[1]!.id}] add the logo`);
    // Claude's row says, briefly, what it runs.
    // (Checked below, as ▾ opens it again.) Copy is remembered as a run is: the button says it and shows its icon.
    await arrived(() => ui.menus.includes(`setAppSettings:${JSON.stringify({ sendToAi: { run: "copy" } })}`));
    await page.until("document.querySelector('[data-send-to-ai-button]')?.textContent === 'Copy for AI (2)' && document.querySelector('[data-send-to-ai-button]').dataset.sendToAiButton === 'copy'", 5000);
    // ⌘⇧J sends as the button does: copied again, with no picker.
    const copies = ui.copied.length;
    await page.evaluate("document.activeElement?.blur()");
    await page.key("j", "KeyJ", ["meta", "shift"]);
    await arrived(() => ui.copied.length === copies + 1);
    expect(ui.copied.at(-1)).toContain("add the logo");
    expect(await page.evaluate<boolean>("!document.querySelector('[data-send-to-ai-picker]')")).toBe(true);

    // ▾ chooses again: a new run. It takes the comments, fades them, and says who is on it.
    await page.click(...(await centre("[data-send-to-ai-choose]")));
    await page.until("!!document.querySelector('[data-send-to-ai-app=claude]')", 5000);
    expect(await page.evaluate<string>("document.querySelector('[data-send-to-ai-app=claude] code')?.textContent")).toMatch(/ -p "\[your comments\]"$/);
    await page.click(...(await centre("[data-send-to-ai-app=claude]")));
    await page.until("document.querySelector('[data-send-to-ai-working]')?.textContent === 'Claude Code is on it'", 5000);
    await arrived(() => runs() === 1);
    expect(await has("[data-send-to-ai-button]")).toBe(false);
    expect(await page.evaluate<string>("[...document.querySelectorAll('[data-task]')].map((t) => t.closest('[data-toast]')?.textContent ?? '').join()")).toContain("Claude Code: 2 comments");

    // The app removes one and finishes: the toast says how many, and offers Terminal.
    await run("comment.remove", { comment: comments()[0]!.id });
    writeFileSync(join(dir, "ai.go"), "");
    const mine = "window.harness.replica.get().tasks.filter((t) => t.label.startsWith('Claude Code:') && t.state === 'done')";
    await page.until(`${mine}.length === 1`, 10000);
    expect(await page.evaluate<string>(`${mine}[0].stage`)).toBe("1 done, 1 left");
    await page.click(...(await centre("[data-ai-resume]")));
    await arrived(() => terminals.length === 1);
    expect(readFileSync(terminals[0]!, "utf8")).toContain("--resume");

    // The choice is remembered: the next press starts a run at once. Toasts stacked by earlier flows could cover the button.
    await page.until("document.querySelector('[data-send-to-ai-button]')?.textContent === 'Send to AI (1)'", 5000);
    // It shows who it sends to: Claude's mark.
    await page.until("document.querySelector('[data-send-to-ai-button]')?.dataset.sendToAiButton === 'claude' && !!document.querySelector('[data-send-to-ai-button] svg')", 5000);
    await page.evaluate("for (const t of window.harness.replica.get().tasks) if (t.state !== 'running') window.harness.replica.dismissTask(t.id); for (const a of Object.keys(window.harness.replica.get().agentActivity)) window.harness.replica.dismissActivity(a)");
    const at = await centre("[data-send-to-ai-button]");
    await page.until(`document.elementFromPoint(${at[0]}, ${at[1]})?.closest('[data-send-to-ai-button]') !== null`, 5000);
    await page.click(...at);
    await arrived(() => runs() === 2);
    expect(runs()).toBe(2);
    expect(await has("[data-send-to-ai-picker]")).toBe(false);
    writeFileSync(join(dir, "ai.go"), "");
    await page.until(`${mine}.length === 1`, 10000);
  } finally {
    for (const c of comments()) await run("comment.remove", { comment: c.id });
    await page.evaluate("for (const t of window.harness.replica.get().tasks) if (t.state !== 'running') window.harness.replica.dismissTask(t.id)");
    await ui.core.setSettings({ sendToAi: chosen ?? { run: "claude" } });
    await page.evaluate(`window.harness.replica.aiChosen(${JSON.stringify((chosen as { run?: string } | undefined)?.run ?? "claude")})`);
  }
}, 30_000);

test.skipIf(skip)("Ask AI: the AI button opens a panel; a suggestion fills the prompt, Ask AI keeps it as a comment over the whole video and sends it; History lists done comments with who did them and their note, and goes to one", async () => {
  const comments = () => ui.core.doc(ui.handle).comments;
  const runsBefore = existsSync(join(dir, "ai-runs.txt")) ? readFileSync(join(dir, "ai-runs.txt"), "utf8").trim().split("\n").length : 0;
  try {
    // ⌘J opens and closes it, as its button does.
    await page.key("j", "KeyJ", ["meta"]);
    await page.until("!!document.querySelector('[data-ask-ai-panel]')", 5000);
    // Ready to type in.
    await page.until("document.activeElement?.matches('[data-ask-ai-prompt]') === true", 5000);
    // ⎋ from the box closes it.
    await page.key("Escape", "Escape");
    await page.until("!document.querySelector('[data-ask-ai-panel]')", 5000);
    await page.key("j", "KeyJ", ["meta"]);
    await page.until("!!document.querySelector('[data-ask-ai-panel]')", 5000);
    await page.key("j", "KeyJ", ["meta"]);
    await page.until("!document.querySelector('[data-ask-ai-panel]')", 5000);
    await page.click(...(await centre("[data-ask-ai-button]")));
    await page.until("!!document.querySelector('[data-ask-ai-panel]')", 5000);
    // Its tabs are icons, named in their tooltips, as the properties' are; no Credits while signed out.
    expect(await page.evaluate<[string, string, boolean][]>("[...document.querySelectorAll('[data-ask-ai-tab]')].map((b) => [b.title.replace(/ \\(.*/, ''), b.textContent, !!b.querySelector('svg')])")).toEqual([["Ask", "", true], ["History", "", true]]);
    await page.click(...(await centre('[data-ask-ai-suggestion="Rough cut"]')));
    await page.until("document.querySelector('[data-ask-ai-prompt]')?.value.startsWith('Rough cut the whole video')", 5000);
    await page.screenshot(join(dir, "ask-ai-panel.png"));
    // Toasts stacked by earlier flows could cover the button.
    await page.evaluate("for (const t of window.harness.replica.get().tasks) if (t.state !== 'running') window.harness.replica.dismissTask(t.id); for (const a of Object.keys(window.harness.replica.get().agentActivity)) window.harness.replica.dismissActivity(a)");
    const send = await centre("[data-ask-ai-send]");
    await page.until(`document.elementFromPoint(${send[0]}, ${send[1]})?.closest('[data-ask-ai-send]') !== null`, 5000);
    await page.click(...send);
    await arrived(() => comments().some((c) => c.text.startsWith("Rough cut the whole video")));
    const asked = comments().find((c) => c.text.startsWith("Rough cut the whole video"))!;
    expect(asked.start).toBe(0);
    expect(asked.end).toBe(projectDuration(ui.core.doc(ui.handle)));
    // Sent as Send to AI sends: to the AI chosen before (a run here), or its picker.
    await page.until(`!!document.querySelector('[data-send-to-ai-picker]') || window.harness.replica.get().tasks.some((t) => t.label.startsWith('Claude Code:') && t.state === 'running')`, 5000);
    if (await has("[data-send-to-ai-picker]")) await page.evaluate("window.harness.replica.aiPicker(false)");

    await asAuthor("claude-code", () => ui.core.run(ui.handle, "comment.done", { comment: asked.id, note: "Cut 3 retakes and 12 pauses" }));
    await run("playhead.set", { time: 2 });
    await page.click(...(await centre('[data-ask-ai-tab="history"]')));
    await page.until("!!document.querySelector('[data-ask-ai-history]')", 5000);
    const row = await page.evaluate<string>(`document.querySelector('[data-ask-ai-done="${asked.id}"]')?.textContent ?? ""`);
    expect(row).toContain("Cut 3 retakes and 12 pauses");
    expect(row).toContain("Claude Code");
    await page.screenshot(join(dir, "ask-ai-history.png"));
    await page.click(...(await centre(`[data-ask-ai-done="${asked.id}"]`)));
    for (const end = Date.now() + 5000; (await session()).playhead !== 0 && Date.now() < end; ) await Bun.sleep(20);
    expect((await session()).playhead).toBe(0);
  } finally {
    if ((existsSync(join(dir, "ai-runs.txt")) ? readFileSync(join(dir, "ai-runs.txt"), "utf8").trim().split("\n").length : 0) > runsBefore) writeFileSync(join(dir, "ai.go"), "");
    await page.evaluate("window.harness.replica.askAi(undefined)");
    for (const c of comments()) await run("comment.remove", { comment: c.id });
  }
}, 30_000);

test.skipIf(skip)("Ask AI with Beacon Cloud: set in Settings › AI, the button says who it asks; signed out it signs in; signed in, it does the prompt on the open project and says what it couldn't", async () => {
  const comments = () => ui.core.doc(ui.handle).comments;
  const { server, browse, ai } = signInStandIn();
  // Who does it is set in Settings › AI.
  const who = async (value: string) => {
    ui.send("settingsSheet", { exportColorSpace: "bt709", autoProxy: { recording: true, video: true }, proxyMode: "quiet", resources: [], preferences: await ui.core.preferences(), secrets: await ui.core.secrets(), tab: "ai" });
    await page.until("!!document.querySelector('[data-ask-with]')", 5000);
    const options = await page.evaluate<string[]>("[...document.querySelectorAll('[data-ask-with] option')].map((o) => o.textContent)");
    await page.evaluate(`(() => { const s = document.querySelector('[data-ask-with]'); s.value = '${value}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await arrived(() => ui.menus.at(-1) === `setAppSettings:${JSON.stringify({ sendToAi: { run: value } })}`);
    await page.screenshot(join(dir, "ask-with.png"));
    await page.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Done').click()");
    return options;
  };
  const type = async (text: string) => {
    await page.evaluate(`(() => { const t = document.querySelector('[data-ask-ai-prompt]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.until(`document.querySelector('[data-ask-ai-send]')?.disabled === false`, 5000);
  };
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const before = JSON.stringify(ui.core.doc(ui.handle).tracks);
  const chosen = (await ui.core.settings()).sendToAi;
  process.env.BEACON_CLOUD_AUTH = `http://localhost:${server.port}`;
  setOpenPage((url) => void browse(url));
  try {
    await page.click(...(await centre("[data-ask-ai-button]")));
    expect(await who("claude")).toEqual(["Beacon Cloud", "Claude", "Copy for an open session"]);
    await page.until("document.querySelector('[data-ask-ai-send]').textContent === 'Ask Claude' && !!document.querySelector('[data-ask-ai-suggestion=Music]')", 5000);
    // Signed out: its button signs in, in the browser.
    await who("beacon-cloud");
    await page.until("document.querySelector('[data-ask-ai-send]').textContent === 'Sign In to Beacon Cloud…'", 5000);
    await page.evaluate("document.querySelector('[data-ask-ai-send]').click()");
    for (const end = Date.now() + 10_000; Date.now() < end && !((await ui.core.appQuery("cloud.account")) as { signedIn: boolean }).signedIn; ) await Bun.sleep(50);
    await page.evaluate("window.dispatchEvent(new Event('focus'))");
    await page.until("document.querySelector('[data-ask-ai-send]')?.textContent === 'Ask Beacon Cloud'", 5000);
    expect(await page.evaluate<string>("document.querySelector('[data-ask-ai-send]').title")).toContain("Uses your credits");
    // Music is beyond it: not suggested.
    expect(await has("[data-ask-ai-suggestion=Music]")).toBe(false);
    ai.answer = (prompt) => {
      const id = /(comment-\w+) on the whole video: warmer/.exec(prompt)![1]!;
      return { look: { comment: id, params: { warmth: 0.3 } }, fixes: { [id]: { done: true, note: "Warmed the footage" } } };
    };
    await type("warmer");
    await page.screenshot(join(dir, "ask-ai-cloud.png"));
    await page.evaluate("document.querySelector('[data-ask-ai-send]').click()");
    await arrived(() => ui.core.doc(ui.handle).doneComments?.some((c) => c.text === "warmer") ?? false);
    expect(ui.core.doc(ui.handle).doneComments!.at(-1)).toMatchObject({ by: "beacon-cloud", note: "Warmed the footage" });
    expect(ai.asked.length).toBe(1);
    expect((await ui.core.history(ui.handle)).undo.length).toBe(steps + 2);
    // The panel stays, and History says who did it.
    await page.evaluate("document.querySelector('[data-ask-ai-tab=history]').click()");
    await page.until("document.querySelector('[data-ask-ai-history]')?.textContent.includes('Beacon Cloud')", 5000);
    // With what it took.
    expect(ui.core.doc(ui.handle).doneComments!.at(-1)!.credits).toBe(2);
    expect(await page.evaluate<string>("document.querySelector('[data-ask-ai-done-credits]')?.textContent")).toBe(" · 2 credits");

    // One it can't do stays on the timeline, and the toast says why.
    ai.answer = (prompt) => ({ fixes: { [/(comment-\w+) on the whole video: calm music/.exec(prompt)![1]!]: { done: false, note: "Music is in the AI panel" } } });
    await page.evaluate("document.querySelector('[data-ask-ai-tab=ask]').click()");
    await page.until("document.querySelector('[data-ask-ai-send]')?.textContent === 'Ask Beacon Cloud'", 5000);
    await type("calm music");
    await page.evaluate("document.querySelector('[data-ask-ai-send]').click()");
    await page.until("[...document.querySelectorAll('[data-task-done]')].some((t) => t.textContent === '0 done, 1 left: Music is in the AI panel')", 5000);
    await page.screenshot(join(dir, "ask-ai-cloud-left.png"));
    expect(comments().map((c) => c.text)).toEqual(["calm music"]);
    // Asked again, with a quick second click: the same comment is sent, not a second one beside it.
    await type("calm music");
    await page.evaluate("document.querySelector('[data-ask-ai-send]').click(); document.querySelector('[data-ask-ai-send]').click()");
    await arrived(() => ai.asked.length === 3);
    await Bun.sleep(300);
    expect(ai.asked.length).toBe(3);
    expect(JSON.stringify(ai.asked[2]).match(/on the whole video: calm music/g)?.length).toBe(1);
    expect(comments().map((c) => c.text)).toEqual(["calm music"]);
    // The same words on a stretch are the user's own comment: asked here, it is about the whole video, one of its own.
    await run("comment.set", { comment: comments()[0]!.id, start: 0.5, end: 1 });
    await page.until("window.harness.replica.get().project.comments[0].start > 0 && !window.harness.replica.get().tasks.some((t) => t.state === 'running')", 5000);
    await type("calm music");
    await page.evaluate("document.querySelector('[data-ask-ai-send]').click()");
    await arrived(() => ai.asked.length === 4);
    expect(JSON.stringify(ai.asked[3]).match(/on the whole video: calm music/g)?.length).toBe(1);
    expect(comments().map((c) => c.start === 0)).toEqual([true, false]);
  } finally {
    await page.evaluate("window.harness.replica.askAi(undefined); for (const t of window.harness.replica.get().tasks) if (t.state !== 'running') window.harness.replica.dismissTask(t.id)");
    for (const c of comments()) await run("comment.remove", { comment: c.id });
    await ui.core.undoAgents(ui.handle);
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
    await ui.core.appQuery("cloud.signOut");
    if (chosen) await ui.core.setSettings({ sendToAi: chosen });
    delete process.env.BEACON_CLOUD_AUTH;
    server.stop(true);
  }
  expect(JSON.stringify(ui.core.doc(ui.handle).tracks)).toBe(before);
}, 40_000);

test.skipIf(skip)("Attach files to Ask AI's prompt: picked, dropped on the panel (not imported) or pasted, each a chip that can be taken off; a video is sent to the Media Bin instead; they go on the comment", async () => {
  const names = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-ask-ai-file]')].map((f) => f.dataset.askAiFile)");
  const count = (n: number) => page.until(`document.querySelectorAll('[data-ask-ai-file]').length === ${n}`, 5000);
  const files = join(dir, "to-attach");
  mkdirSync(files);
  const made = (name: string, text: string) => (writeFileSync(join(files, name), text), join(files, name));
  const assets = Object.keys(ui.core.doc(ui.handle).assets).length;
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const copied = ui.copied.length;
  const chosen = (await ui.core.settings()).sendToAi;
  await ui.core.setSettings({ sendToAi: { run: "copy" } });
  try {
    await page.click(...(await centre("[data-ask-ai-button]")));
    await page.until("!!document.querySelector('[data-ask-ai-attach]')");
    ui.chooseFile(made("script.md", "# Hook"));
    await page.click(...(await centre("[data-ask-ai-attach]")));
    await count(1);
    expect(ui.menus).toContain("chooseFile:md,markdown,txt,png,jpg,jpeg,webp");

    const [x, y] = await centre("[data-ask-ai-prompt]");
    await page.dropFiles(x, y, [made("notes.txt", "calm"), made("talk.mp4", "x")]);
    await count(2);
    await page.until("document.querySelector('[data-ask-ai-file-error]')?.textContent.includes('Media Bin')", 5000);
    // A screenshot from the clipboard; the prompt's text is left as it was.
    await page.evaluate(`(async () => {
      const c = document.createElement('canvas'); c.width = c.height = 8; c.getContext('2d').fillRect(0, 0, 8, 8);
      const dt = new DataTransfer(); dt.items.add(new File([await new Promise((r) => c.toBlob(r))], 'image.png', { type: 'image/png' }));
      document.querySelector('[data-ask-ai-prompt]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
    await count(3);
    expect(await names()).toEqual(["script.md", "notes.txt", "image.png"]);
    expect(await has("[data-ask-ai-file-error]")).toBe(false);
    await page.screenshot(join(dir, "ask-ai-attached.png"));
    await page.click(...(await centre("[data-ask-ai-file='notes.txt'] button")));
    await count(2);
    expect(Object.keys(ui.core.doc(ui.handle).assets).length).toBe(assets);

    await page.evaluate(`(() => { const t = document.querySelector('[data-ask-ai-prompt]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'cut to my script'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.until("document.querySelector('[data-ask-ai-send]')?.disabled === false && document.querySelector('[data-ask-ai-send]').textContent === 'Copy'", 5000);
    await page.evaluate("document.querySelector('[data-ask-ai-send]').click()");
    await arrived(() => ui.copied.length > copied);
    expect(ui.copied.at(-1)).toContain("cut to my script (attached: script.md, image.png; read with comment_files)");
    const c = ui.core.doc(ui.handle).comments.find((k) => k.text === "cut to my script")!;
    expect(c.files!.map((f) => f.name)).toEqual(["script.md", "image.png"]);
    expect((await ui.core.commentFiles(ui.handle, c.id))[0]).toMatchObject({ text: "# Hook" });
    await count(0);
  } finally {
    if (chosen) await ui.core.setSettings({ sendToAi: chosen });
    ui.chooseFile(null);
    await page.evaluate("window.harness.replica.askAi(undefined)");
    while ((await ui.core.history(ui.handle)).undo.length > steps) await ui.core.undo(ui.handle);
  }
}, 30_000);

test.skipIf(skip)("Copy and Paste Properties (⇧⌘C, ⇧⌘V) on an animated clip: the framing shown at one time is pasted where the clip is at the playhead", async () => {
  const steps = (await ui.core.history(ui.handle)).undo.length;
  const c = clips().find((x) => x.type === "screen")!;
  const from = ticksToSeconds(c.start);
  const shown = (t: number) => {
    const k = clip(c.id);
    return resolveProps(ui.core.registry, k, mediaTimeAt(k, secondsToTicks(t))).transform as { scaleX: number };
  };
  try {
    await run("animation.add", { clip: c.id, end: from + 1, duration: 0.5, to: { "transform.scaleX": 1.4, "transform.scaleY": 1.4 } });
    await run("animation.add", { clip: c.id, end: from + 3, duration: 0.5, to: { "transform.scaleX": 1.1, "transform.scaleY": 1.1 } });
    await select([c.id]);
    await run("playhead.set", { time: from + 2 });
    await page.key("c", "KeyC", ["meta", "shift"]);
    await Bun.sleep(300);
    await run("playhead.set", { time: from + 4 });
    await page.key("v", "KeyV", ["meta", "shift"]);
    await arrived(() => Math.abs(shown(from + 4).scaleX - 1.4) < 1e-6);
    expect(shown(from + 4).scaleX).toBeCloseTo(shown(from + 2).scaleX, 6);
  } finally {
    for (let n = (await ui.core.history(ui.handle)).undo.length - steps; n > 0; n--) await ui.core.undo(ui.handle);
  }
}, 30_000);

// Last: its uses would lead ⌘K's list in the flows above.
test.skipIf(skip)("the AI panel lists what is used most first, in the order it had when opened", async () => {
  const order = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-ai]')].map((b) => b.dataset.ai)");
  const open = async () => {
    await run("panel.show", { tool: null });
    await page.until("!document.querySelector('[data-ai]')");
    await run("panel.show", { tool: "ai" });
    await page.until("document.querySelectorAll('[data-ai]').length === 8");
  };
  await open();
  const before = await order();
  const last = before.at(-1)!;
  for (let i = 0; i < 20; i++) await ui.core.itemUsed(last === "clean" ? "audio:auphonic" : `ai:${last}`);
  await Bun.sleep(100);
  expect(await order()).toEqual(before);
  await open();
  expect((await order())[0]).toBe(last);
  expect([...(await order())].sort()).toEqual([...before].sort());
  await run("panel.show", { tool: null });
});
