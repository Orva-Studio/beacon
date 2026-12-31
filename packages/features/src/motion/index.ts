import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { z } from "zod";
import { CHROME, downloadedChrome } from "./chrome";
import { ON_MAC, chromeOnMac, ensureFonts, jobSignal, renderHtml } from "@beacon/media";
import {
  clipEnd,
  defineAction,
  defineCommand,
  defineFeature,
  defineQuery,
  eachRawClip,
  findClip,
  secondsToTicks,
  ticksToSeconds,
  type ActionContext,
  type ActionPlan,
  type ActionStep,
  type Asset,
  type Clip,
  type CommandContext,
  type Project,
  type RGBA,
  type Session,
  type SessionCommandDef,
  type TaskEnv,
  type TextSpec,
} from "@beacon/model";
import { streamOf } from "../media";
import { heardWords, regionOfClip, timelineSpan, trackIndex } from "../broll";
import { askCloud, CLOUD } from "../cloud/ask";
import type { Secrets } from "../cloud/auth";
import { cloudSkills, followCloudSkill, isCloudSkill } from "../cloud/skills";
import { CustomStylesSchema, styleFromFile, type CustomStyle } from "../text-file";
import { KIND_GUIDE, KINDS, PieceSchema, tidy } from "./blocks";
import { compose, revise, writeIdea, type Key, type Said } from "./compose";
import { css, cssFamilies, page, template } from "./html";
import { DEFAULT_LOOK, lookOf } from "./looks";
import { BUILT_IN, builtInPreview, builtInVideo, hasPreview, hasVideo, keyOfPreview, PREVIEW_SECONDS, previewKey, readPreview, SAMPLE, SAMPLE_SAID, SHAPES, VIDEO_SIZE, videoFile, writePreview, type Shape } from "./styles";

export { KINDS, KIND_GUIDE, type Piece } from "./blocks";
export { type Look } from "./looks";
export { CONTRACT as MOTION_CONTRACT, page as motionPage } from "./html";

const TRACK = "Motion graphics";
const OPENAI = "openai-api-key";
const ANTHROPIC = "anthropic-api-key";
const OPENROUTER = "openrouter-api-key";
/** Who writes it, as the user reads it. */
const WHO: Record<string, string> = { "beacon-cloud": "Beacon Cloud", openai: "OpenAI", claude: "Claude", gemini: "Gemini", apple: "Apple's on-device model" };
/** Who writes motion graphics: its own choice, in Settings › AI, apart from B-roll's planner. */
const PLANNER = "motionPlanner";
/** A placeholder added at the playhead lasts this long. */
const PLACEHOLDER_SECONDS = 4;
/** Seconds of talk either side of a clip Write reads for context. */
const CONTEXT = 10;
/** Frames per second motion graphics are drawn at, whatever the project's: smooth, and quick to draw. */
const FPS = 30;

const motionGroup = z.strictObject({
  /** Auto's prompt, as Write wrote it from the words under the clip, and why. */
  prompt: z.string().max(1000),
  why: z.string(),
  /** Which prompt it is made from: Auto's (`prompt`) or the one typed (`manual`). */
  source: z.enum(["auto", "manual"]),
  manual: z.string().max(1000),
  /** An image (an asset) whose design Make recreates and animates. */
  reference: z.string().optional().meta({ asset: "image" }),
  /** Its style: one of Beacon's (`beacon-…`), the user's skills (`motion.skills`) or Beacon Cloud's, which Make and Revise follow. */
  skill: z.string().optional(),
  /** Every composition made (the inside of its page's body) and its drawing, an earlier one picked again; `shown` is the one in the clip. */
  takes: z.array(z.strictObject({ prompt: z.string(), html: z.string(), assetId: z.string().optional(), cost: z.number().nonnegative().optional(), by: z.string().optional() })),
  shown: z.number().int().min(-1),
});
export type MotionProps = z.infer<typeof motionGroup>;

/** An empty placeholder's box (`props.motionBox`): its size on the canvas until it is drawn, then gone. */
const boxGroup = z.strictObject({ width: z.number().positive(), height: z.number().positive() });

/** What motion graphics are doing for which clips (`session.features.motion`): prompts written, graphics made, and why the last try failed. */
export interface MotionState {
  writing: string[];
  making: string[];
  errors: Record<string, string>;
}
const IDLE: MotionState = { writing: [], making: [], errors: {} };
export const motionState = (s: Session) => (s.features.motion as MotionState | undefined) ?? IDLE;
export const motionOf = (c: Clip) => c.props.motion as MotionProps | undefined;


const fail = (message: string): never => {
  throw new Error(message);
};

/** The Text annotation's font: a Look's when it names none. */
function textFont(ctx: Pick<CommandContext, "registry">): string {
  const callout = ctx.registry.annotations.get("text")?.props.callout as { text: TextSpec } | undefined;
  return callout?.text.font ?? "Helvetica Neue";
}

/** Every motion graphics clip in the project, inside groups too. */
function motionClips(doc: Project): Clip[] {
  const out: Clip[] = [];
  eachRawClip(doc, (o) => {
    if ((o as Clip).type === "motion") out.push(o as Clip);
  });
  return out;
}

const commands = [
  defineCommand({
    id: "motion.use",
    description:
      "Show a drawing of a motion graphics clip's composition in it: `asset` (a drawing motion.make or motion.render made) with `html`, `prompt`, who wrote it (`by`: openai, claude, apple) and what it cost in dollars (`cost`) (a new take), or with `take` (that take drawn again); or `take` alone, an earlier take picked again. It plays from the clip's start at the size it was drawn, where the clip is; with `keep` (a drawing up to the clip's end in the composition's time) from where the clip's start was trimmed to",
    args: z.strictObject({ clip: z.string().min(1), asset: z.string().min(1).optional(), take: z.int().nonnegative().optional(), html: z.string().optional(), prompt: z.string().optional(), cost: z.number().nonnegative().optional(), by: z.string().optional(), keep: z.boolean().default(false) }),
    apply(doc, { clip, asset, take, html, prompt, cost, by, keep }, ctx) {
      const { clip: c, track } = findClip(doc, ctx.registry, clip);
      const m = motionOf(c);
      if (c.type !== "motion" || !m) throw new Error(`clip "${clip}" isn't a motion graphic`);
      if (track.locked) throw new Error(`track "${track.name}" is locked`);
      if (html !== undefined) {
        if (!asset) throw new Error("a new take needs its drawing (`asset`)");
        m.takes.push({ prompt: prompt ?? "", html, assetId: asset, ...(cost ? { cost } : {}), ...(by ? { by } : {}) });
        m.shown = m.takes.length - 1;
      } else if (take !== undefined) {
        const t = m.takes[take] ?? fail(`the clip has no take ${take}`);
        if (asset) t.assetId = asset;
        if (!t.assetId || !doc.assets[t.assetId]) throw new Error(`take ${take} has no drawing: draw it again (motion.render)`);
        m.shown = take;
      } else throw new Error("give `html` (a new take) or `take`");
      const id = m.takes[m.shown]!.assetId!;
      const a = doc.assets[id] ?? fail(`no asset "${id}"`);
      const s = streamOf(a, "video", 0);
      // Drawn at the size it shows: no scale, so text stays sharp; a flip stays a flip.
      const t = c.props.transform as { x: number; y: number; scaleX: number; scaleY: number; rotation?: number } | undefined;
      // An uneven crop had the visible part off the clip's centre: the clip moves there, so the drawing shows where it did.
      const crop = { left: 0, top: 0, right: 0, bottom: 0, ...(c.props.crop as Partial<Record<"left" | "top" | "right" | "bottom", number>> | undefined) };
      const [dx, dy] = [((crop.left - crop.right) / 2) * (t?.scaleX ?? 1), ((crop.top - crop.bottom) / 2) * (t?.scaleY ?? 1)];
      if (dx || dy) {
        const moved = (c.props.transform ??= { ...ctx.registry.propGroups.get("transform")!.defaults() }) as NonNullable<typeof t>;
        const [cos, sin] = [Math.cos(moved.rotation ?? 0), Math.sin(moved.rotation ?? 0)];
        moved.x += cos * dx + sin * dy;
        moved.y -= -sin * dx + cos * dy;
      }
      const shown = c.props.transform as typeof t;
      if (shown) Object.assign(shown, { scaleX: Math.sign(shown.scaleX) || 1, scaleY: Math.sign(shown.scaleY) || 1 });
      delete c.props.crop;
      delete c.props.motionBox;
      c.props.media = { stream: 0 };
      c.assetId = id;
      if (!keep) c.mediaStart = 0;
      delete c.speed;
      c.duration = Math.max(1, Math.min(c.duration, secondsToTicks(s.duration) - (c.mediaStart ?? 0)));
    },
  }),
  defineCommand({
    id: "motion.reference",
    description: "Give a motion graphics clip a reference image (`asset`, an image asset) whose design motion.make recreates in HTML and animates, or take it away (`asset: null`); motion.refer adds the image from a file",
    args: z.strictObject({ clip: z.string().min(1), asset: z.string().min(1).nullable() }),
    apply(doc, { clip, asset }, ctx) {
      const { clip: c } = findClip(doc, ctx.registry, clip);
      const m = motionOf(c);
      if (c.type !== "motion" || !m) throw new Error(`clip "${clip}" isn't a motion graphic`);
      if (asset === null) delete m.reference;
      else {
        if (doc.assets[asset]?.kind !== "image") throw new Error(`asset "${asset}" isn't an image`);
        m.reference = asset;
      }
    },
  }),
  defineCommand({
    id: "motion.style",
    description:
      "Change motion graphics clips' style (`style`, or `skill` as older agents say: an id motion.previews lists, Beacon's own, the user's skills or Beacon Cloud's, that the next Make and Revise follow, one not there read as none; null: none): `clips`, else every motion graphic in the project. Only what is made next changes",
    args: z.strictObject({
      clips: z.array(z.string().min(1)).optional(),
      skill: z.string().min(1).nullable().optional(),
      style: z.string().min(1).nullable().optional(),
    }),
    apply(doc, { clips, skill: asSkill, style }, ctx) {
      // The app calls them styles; the saved field and older agents say skill.
      const skill = asSkill === undefined ? style : asSkill;
      const chosen = clips ? clips.map((id) => findClip(doc, ctx.registry, id).clip) : motionClips(doc);
      for (const c of chosen) {
        const m = motionOf(c);
        if (c.type !== "motion" || !m) throw new Error(`clip "${c.id}" isn't a motion graphic`);
        if (skill === null) delete m.skill;
        else if (skill) m.skill = skill;
      }
      return chosen.map((c) => c.id);
    },
  }),
];

const sessionCommands: SessionCommandDef[] = [
  {
    id: "motion.status",
    description: "Mark motion graphics clips as having their prompt written or being made, or not (motion.write, motion.make and motion.render do), with why the last try failed (`error`, null to clear)",
    args: z.strictObject({ clips: z.array(z.string()), writing: z.boolean().optional(), making: z.boolean().optional(), error: z.string().nullable().optional() }),
    apply: (s, { clips, writing, making, error }: { clips: string[]; writing?: boolean; making?: boolean; error?: string | null }) => {
      const was = motionState(s);
      const mark = (list: string[], on?: boolean) => (on === undefined ? list : on ? [...new Set([...list, ...clips])] : list.filter((id) => !clips.includes(id)));
      const errors = { ...was.errors };
      for (const id of clips) if (error === null || writing || making) delete errors[id];
      if (error) for (const id of clips) errors[id] = error;
      s.features.motion = { writing: mark(was.writing, writing), making: mark(was.making, making), errors } satisfies MotionState;
    },
  },
];

/** The motion graphics clips an action works on: those given, else the selected ones. */
function targets(ctx: ActionContext, ids?: string[]): Clip[] {
  const all = ctx.scope.tracks.flatMap((t) => t.clips);
  const chosen = ids ? [...new Set(ids)].map((id) => all.find((c) => c.id === id) ?? fail(`no clip "${id}" on the timeline`)) : all.filter((c) => ctx.session.selection.includes(c.id));
  const motion = chosen.filter((c) => c.type === "motion");
  if (!motion.length) throw new Error(ids ? "those clips aren't motion graphics" : "select a motion graphics clip first (the AI panel's Motion Graphics tile adds one)");
  return motion;
}

/** What is said under a clip and around it, its words timed from the clip's start. */
function saidUnder(clip: Clip, ctx: ActionContext): Said {
  const [from, to] = timelineSpan(clip.id, ctx.project, ctx.registry) ?? [ticksToSeconds(clip.start), ticksToSeconds(clipEnd(clip))];
  const words = heardWords(ctx);
  const text = (ws: typeof words) => ws.map((w) => w.text).join(" ");
  return {
    words: words.filter((w) => w.end > from && w.start < to).map((w) => ({ text: w.text, start: Math.max(0, w.start - from), end: Math.min(to, w.end) - from })),
    before: text(words.filter((w) => w.end <= from && w.start >= from - CONTEXT)),
    after: text(words.filter((w) => w.start >= to && w.end <= to + CONTEXT)),
  };
}

const key = (env: Secrets & Required<Pick<Secrets, "secret">>, planner: string) => async (): Promise<Key> =>
  planner === CLOUD
    ? async (body: object) => (await askCloud(env, "motion", body)).message
  : planner === "claude"
    ? ((await env.secret(ANTHROPIC)) ?? fail("no Anthropic API key: add one in Settings › AI, or choose another maker in Settings › AI"))
    : planner === "gemini"
      ? ((await env.secret(OPENROUTER)) ?? fail("no OpenRouter API key (Gemini): add one in Settings › AI, or choose another maker in Settings › AI"))
      : ((await env.secret(OPENAI)) ?? fail("no OpenAI API key: add one in Settings › AI, or choose another maker in Settings › AI"));

/** What drawing a clip needs, read from it when the action starts: its box (as it shows now), length and Look. */
/**
 * How a clip's composition is drawn now. `keep`: a composition already made for it (drawn again, revised, edited)
 * is drawn up to the clip's end in its own time, so a clip trimmed at its start keeps playing from where it was cut.
 */
function drawing(clip: Clip, ctx: Pick<ActionContext, "project" | "registry">, keep: boolean) {
  const [, , w, h] = regionOfClip(clip, ctx.project, ctx.registry);
  // Even, as the encoder wants.
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  return { width: even(w), height: even(h), length: ticksToSeconds((keep ? (clip.mediaStart ?? 0) : 0) + clip.duration), look: lookOf(DEFAULT_LOOK), timing: "speech" as const, fallbackFont: textFont(ctx), keep };
}

/** A composition drawn into the project's media/Motion graphics folder, its page kept beside it, as `asset.add` takes it. */
/** The Chrome that draws motion graphics on this Mac (the user's, else the one downloaded), as `renderHtml` takes it. */
function chromeOf(env: Pick<TaskEnv, "resource">): { chrome?: string } {
  const chrome = chromeOnMac(downloadedChrome(env.resource(CHROME.id)));
  return chrome ? { chrome } : {};
}

/** Whether Chrome draws this graphic: off a Mac always (Chromium), on one when it has Chrome. */
const drawnByChrome = (env: Pick<TaskEnv, "resource">) => !ON_MAC || !!chromeOf(env).chrome;

async function draw(env: TaskEnv, html: string, d: ReturnType<typeof drawing>, name: string, progress: (f: number) => void): Promise<Omit<Asset, "id">> {
  const dir = join(env.mediaDir, "Motion graphics");
  mkdirSync(dir, { recursive: true });
  const stem = name.replace(/[^\p{L}\p{N} ]+/gu, " ").trim().split(/\s+/).slice(0, 6).join(" ").slice(0, 40).trim() || "Motion graphic";
  // Taken by creating it, so two drawings at once never pick the same name.
  let out = join(dir, `${stem}.mov`);
  for (let n = 2; ; n++) {
    try {
      writeFileSync(out, "", { flag: "wx" });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      out = join(dir, `${stem} ${n}.mov`);
    }
  }
  // A Google font the page names is downloaded first, so the page can embed it.
  await ensureFonts([...cssFamilies(html), d.look.heading.font, d.look.body.font, d.fallbackFont]);
  const doc = page(html, d);
  writeFileSync(out.replace(/\.mov$/, ".html"), doc);
  await renderHtml({ html: doc, width: d.width, height: d.height, fps: FPS, seconds: d.length, out, progress, ...chromeOf(env) });
  const asset = await env.asset(out, "video");
  return { ...asset, name: `Motion graphic: ${name.slice(0, 60)}` };
}

const add = defineAction({
  id: "motion.add",
  description:
    "Add a motion graphics placeholder clip (the AI panel's Motion Graphics tile): over the in/out range if one is set, else at `time` (default the playhead) for `duration` seconds, on a Motion graphics track above the talk, its box the whole canvas, with an optional typed `prompt` (Manual). It shows nothing in an export until it is made: move and trim it, size its box on the canvas, then motion.write writes its prompt from the words under it and motion.make makes it",
  args: z.strictObject({ time: z.number().nonnegative().optional(), duration: z.number().positive().optional(), prompt: z.string().max(1000).optional() }),
  resolve: ({ time, duration, prompt }, ctx) => {
    if (ctx.scope.group) throw new Error("close the group (⌃⇧U) to add motion graphics");
    const range = time === undefined && duration === undefined ? ctx.session.range : null;
    const from = range ? range.in : (time ?? ctx.session.playhead);
    const length = range ? range.out - range.in : (duration ?? PLACEHOLDER_SECONDS);
    const { width, height } = ctx.project.settings;
    const props = {
      motion: {
        prompt: "",
        why: "",
        source: prompt ? "manual" : "auto",
        manual: prompt ?? "",
        ...(isCloudSkill(lastSkill(ctx.pref)) || allSkills(ctx.pref).some((k) => k.id === lastSkill(ctx.pref)) ? { skill: lastSkill(ctx.pref) } : {}),
        takes: [],
        shown: -1,
      } satisfies MotionProps,
      motionBox: { width, height },
    };
    const above = trackIndex(ctx.project, ctx.registry, from, from + length);
    const free = ctx.project.tracks.find((t, i) => i >= above && t.name === TRACK && !t.locked && t.clips.every((c) => ticksToSeconds(clipEnd(c)) <= from || ticksToSeconds(c.start) >= from + length));
    const steps: ActionStep[] = free
      ? [{ command: "clip.place", args: { type: "motion", props, duration: length, time: from, track: free.id } }]
      : [
          { command: "track.add", args: { name: TRACK, index: above } },
          { command: "clip.place", args: (r: unknown[]) => ({ type: "motion", props, duration: length, time: from, track: r[0] }) },
        ];
    return {
      label: "Add Motion Graphics",
      steps,
      after: (r) => [{ command: "selection.set", args: { clips: [r.at(-1) as string], linked: false } }, { command: "inspector.tab", args: { tab: "motion" } }, ...(range ? [{ command: "range.clear" }] : [])],
    };
  },
});

/** Images OpenAI takes as a reference. */
const REFERENCE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];

const refer = defineAction({
  id: "motion.refer",
  description:
    "Give a motion graphics clip (`clip`, else the selected one) a reference image from a file (`path`: PNG, JPEG, WebP or GIF), copied into the project's media/Motion graphics/References folder, whose design motion.make recreates in HTML and animates (OpenAI or Claude); `path: null` takes it away. One undo step",
  args: z.strictObject({ clip: z.string().min(1).optional(), path: z.string().min(1).nullable() }),
  resolve: ({ clip: id, path }, ctx) => {
    const clip = targets(ctx, id ? [id] : undefined)[0]!;
    if (path === null) return { label: "Remove Reference Image", steps: [{ command: "motion.reference", args: { clip: clip.id, asset: null } }] };
    if (!REFERENCE_EXTENSIONS.includes(extname(path).slice(1).toLowerCase())) throw new Error(`a reference image is a ${REFERENCE_EXTENSIONS.join(", ")} file`);
    return {
      label: "Reference Image",
      task: {
        label: "Add Reference Image",
        run: async (env) => {
          const dir = join(env.mediaDir, "Motion graphics", "References");
          mkdirSync(dir, { recursive: true });
          const stem = basename(path, extname(path));
          let copy = join(dir, basename(path));
          // Taken by creating it, as a drawing's name is: never over another reference.
          for (let n = 2; ; n++) {
            try {
              writeFileSync(copy, "", { flag: "wx" });
              break;
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
              copy = join(dir, `${stem} ${n}${extname(path)}`);
            }
          }
          copyFileSync(path, copy);
          const asset = await env.asset(copy, "image");
          return () => ({
            label: "Reference Image",
            steps: [
              { command: "asset.add", args: asset },
              { command: "motion.reference", args: (r: unknown[]) => ({ clip: clip.id, asset: r[0] }) },
            ],
          });
        },
      },
    };
  },
});

const write = defineAction({
  id: "motion.write",
  description:
    "Write a motion graphics clip's Auto prompt (`clip`, else the selected one) from what is said under it: one sentence saying what it shows, with its exact words, by the model chosen in Settings › AI (preference motionPlanner: OpenAI by default, Claude or Apple's on-device model). Runs as a job",
  args: z.strictObject({ clip: z.string().min(1).optional() }),
  resolve: ({ clip: id }, ctx) => {
    const clip = targets(ctx, id ? [id] : undefined)[0]!;
    const state = motionState(ctx.session);
    if (state.writing.includes(clip.id) || state.making.includes(clip.id)) throw new Error("that clip is being written or made already");
    const said = saidUnder(clip, ctx);
    if (!said.words.length) throw new Error("nothing is said under the clip yet: wait for the transcript, move the clip over speech, or type a prompt (Manual)");
    const planner = String(ctx.pref(PLANNER));
    const ids = [clip.id];
    return {
      label: "Write Motion Graphics Prompt",
      before: [{ command: "motion.status", args: { clips: ids, writing: true } }],
      task: {
        label: "Write Motion Graphics Prompt",
        run: async (env) => {
          env.progress(0.1, `${WHO[planner] ?? planner} is writing the prompt`);
          const idea = await writeIdea(said, planner, key(env, planner));
          env.progress(1, "Prompt written");
          return (now) => {
            try {
              findClip(now.project, now.registry, clip.id);
            } catch {
              throw new Error("the motion graphics clip was deleted while its prompt was written");
            }
            return {
              label: "Write Motion Graphics Prompt",
              steps: [{ command: "clip.set", args: { clip: clip.id, props: { motion: { prompt: idea.prompt, why: idea.why, source: "auto" } } } }],
              after: () => [{ command: "motion.status", args: { clips: ids, writing: false } }],
            };
          };
        },
        failed: (error) => [{ command: "motion.status", args: { clips: ids, writing: false, ...(error === "cancelled" ? {} : { error }) } }],
      },
    };
  },
});

type Drawn = { clip: string; asset: Omit<Asset, "id">; html: string; name: string; d: ReturnType<typeof drawing> } & ({ cost: number; by: string } | { take: number });

/**
 * The end of a make or a render: each drawing added to the Media Bin and shown in its clip, one undo step. A clip
 * resized, trimmed or restyled while it was made is drawn again to fit first (no AI, so what the AI wrote is kept).
 */
function shown(label: string, clips: string[], made: Drawn[]) {
  return (now: ActionContext): ActionPlan => {
    const steps: ActionStep[] = [];
    const again: Drawn[] = [];
    for (const m of made) {
      let clip: Clip;
      try {
        clip = findClip(now.project, now.registry, m.clip).clip;
      } catch {
        throw new Error("the motion graphics clip was deleted while it was made");
      }
      const d = drawing(clip, now, m.d.keep);
      if (page(m.html, d) !== page(m.html, m.d)) {
        again.push({ ...m, d });
        continue;
      }
      const added = steps.length;
      steps.push({ command: "asset.add", args: m.asset });
      steps.push({ command: "motion.use", args: (r: unknown[]) => ({ clip: m.clip, asset: r[added], keep: m.d.keep, ...("take" in m ? { take: m.take } : { html: m.html, prompt: m.name, cost: m.cost, by: m.by }) }) });
    }
    const redrawn = again.map((m) => m.clip);
    const done = clips.filter((c) => !redrawn.includes(c));
    return {
      label,
      steps,
      after: () => (done.length ? [{ command: "motion.status", args: { clips: done, making: false } }] : []),
      ...(again.length
        ? {
            task: {
              label: "Draw Motion Graphics to Fit",
              run: async (env: TaskEnv) => {
                const fit: Drawn[] = [];
                for (const [k, m] of again.entries()) {
                  const asset = await draw(env, m.html, m.d, m.name, (f) => env.progress((k + f) / again.length, "The clip changed while it was made: drawing it again to fit"));
                  fit.push({ ...m, asset });
                }
                return shown(label, redrawn, fit);
              },
              failed: (error: string) => [{ command: "motion.status", args: { clips: redrawn, making: false, ...(error === "cancelled" ? {} : { error }) } }],
            },
          }
        : {}),
    };
  };
}

const SKILLS = "motionSkills";
/** The skill new motion graphics take: the one last picked. */
const SKILL = "motionSkill";
/** A skill is a page or two of text; a file far larger isn't one. */
const MAX_SKILL_BYTES = 1 << 20;

/** The user's motion graphics skills, as Settings › AI keeps them (unreadable: none). */
function skills(pref: ActionContext["pref"]): CustomStyle[] {
  try {
    return CustomStylesSchema.parse(JSON.parse(String(pref(SKILLS) || "[]")));
  } catch {
    return [];
  }
}

const lastSkill = (pref: ActionContext["pref"]): string => {
  try {
    return String(JSON.parse(String(pref(SKILL))));
  } catch {
    return "";
  }
};

/** A clip's skill, as the author is given it; one deleted since it was picked is none. */
const skillOf = (m: MotionProps, pref: ActionContext["pref"]) => (m.skill ? allSkills(pref).find((k) => k.id === m.skill) : undefined);

/** Beacon's own styles, then the user's skills on this Mac. */
const allSkills = (pref: ActionContext["pref"]): CustomStyle[] => [...BUILT_IN, ...skills(pref)];

/** The skill Make and Revise follow: one in Beacon Cloud is read as it is now, when they run. */
// One kept on this Mac wins: an id that only looks like Beacon Cloud's (`skl-`) isn't asked of it.
const followed = async (m: MotionProps, kept: CustomStyle | undefined, env: TaskEnv) => kept ?? (m.skill && isCloudSkill(m.skill) ? followCloudSkill(env, m.skill) : undefined);

/** A skill file's text (a `.md` skill, a `.txt`): only a regular file, not a pipe or a device, which would block. */
function readSkillFile(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${basename(path)} isn't a skill: not a file`);
    if (st.size > MAX_SKILL_BYTES) throw new Error(`${basename(path)} isn't a skill: ${Math.round(st.size / 1e6)} MB`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** The styles a motion graphic can take: the user's skills on this Mac, then those in Beacon Cloud (signed out or offline: none). */
const CLOUD_WAIT = 4000;

// Beacon Cloud's list asked two at a time: Make All's jobs don't all ask at once. Each its own ask, so one job's
// cancel or a sign-out ends only its own; one given up on (its deadline passed) leaves the queue, or its ask is aborted.
let cloudAsking = 0;
const cloudWaiting: (() => void)[] = [];
async function cloudInTurn<T>(ask: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (cloudAsking >= 2)
    await new Promise<void>((go, stop) => {
      const turn = () => {
        signal?.removeEventListener("abort", left);
        go();
      };
      const left = () => {
        cloudWaiting.splice(cloudWaiting.indexOf(turn), 1);
        stop(signal!.reason);
      };
      signal?.throwIfAborted();
      signal?.addEventListener("abort", left, { once: true });
      cloudWaiting.push(turn);
    });
  else cloudAsking++;
  try {
    return await ask();
  } finally {
    const next = cloudWaiting.shift();
    if (next) next();
    else cloudAsking--;
  }
}

/** Every style. `patient` (a job making one): Beacon Cloud is waited for, its turn and answer, however long. */
async function styles(ctx: { pref: ActionContext["pref"]; secret?: TaskEnv["secret"]; saveSecret?: TaskEnv["saveSecret"] }, patient = false) {
  // Its first words that aren't a heading (the heading is mostly its name).
  const firstLine = (text: string) => text.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#") && !l.startsWith("---")) ?? "";
  const listed = (k: CustomStyle, builtIn: boolean) => ({ id: k.id, name: k.name, description: firstLine(k.text).slice(0, 200), version: k.text, builtIn, cloud: false });
  const mine = [...BUILT_IN.map((k) => listed(k, true)), ...skills(ctx.pref).map((k) => listed(k, false))];
  let cloud: ReturnType<typeof listed>[] = [];
  if (ctx.secret && ctx.saveSecret)
    try {
      // A slow Beacon Cloud doesn't hold up Beacon's and this Mac's: past a few seconds, only those.
      // Its turn's wait counts too: past a few seconds in all, only Beacon's and this Mac's (the ask given up on).
      // A job's own cancel takes it out of the queue; the picker's deadline bounds the sign-in's renewal too.
      const deadline = patient ? jobSignal() : AbortSignal.timeout(CLOUD_WAIT);
      const ask = cloudInTurn(() => cloudSkills({ secret: ctx.secret, saveSecret: ctx.saveSecret }, deadline), deadline);
      const given = patient || !deadline ? undefined : new Promise<never>((_, stop) => deadline.addEventListener("abort", () => stop(deadline.reason), { once: true }));
      given?.catch(() => {});
      const got = await (given ? Promise.race([ask, given]) : ask);
      cloud = got.map((k) => ({ id: k.id, name: k.name, description: k.description, version: String(k.updated), builtIn: false, cloud: true }));
    } catch {
      // Signed out or offline: only this Mac's.
    }
  // An id kept twice (one of this Mac's named like Beacon's or Beacon Cloud's) is listed as it's followed: the first.
  const all = [...mine, ...cloud];
  return all.filter((k, i) => all.findIndex((o) => o.id === k.id) === i);
}

/** One style: Beacon's or this Mac's without asking Beacon Cloud, which is asked only for one of its own. */
async function styleOf(ctx: Parameters<typeof styles>[0], id: string, patient = false) {
  return (await styles({ pref: ctx.pref })).find((k) => k.id === id) ?? (await styles(ctx, patient)).find((k) => k.id === id);
}

/** How a style's preview is drawn: the sample's shape and length in the default Look, its words as the sample says them. */
const previewDrawing = (shape: Shape, ctx: Pick<CommandContext, "registry">) => ({
  width: SHAPES[shape].width,
  height: SHAPES[shape].height,
  length: PREVIEW_SECONDS,
  look: lookOf(DEFAULT_LOOK),
  timing: "speech" as const,
  fallbackFont: textFont(ctx),
});

/**
 * Previews' pages as built last, by their composition and drawing: a page embeds its libraries (three.js is 750 KB), and
 * the dialog asks for the list again each time a preview's Make moves on.
 */
const pages = new Map<string, string>();
function pageOf(html: string, d: ReturnType<typeof previewDrawing>): string {
  const key = `${createHash("sha256").update(html).digest("hex")} ${d.width}x${d.height} ${d.fallbackFont}`;
  const built = pages.get(key) ?? page(html, d);
  pages.delete(key);
  pages.set(key, built);
  // The dialog's styles in both shapes, with room to spare.
  if (pages.size > 40) pages.delete(pages.keys().next().value!);
  return built;
}

/** Previews being made (`<key> <shape>`), so one asked for twice (the dialog reopened meanwhile, an agent) is paid for once. */
const previewing = new Set<string>();

/**
 * At most two previews made at once, the rest waiting their turn: Make All on many styles would otherwise ask the
 * model for them all together and draw each at full size side by side.
 */
const PREVIEW_SLOTS = 2;
let previewsRunning = 0;
const previewQueue: (() => void)[] = [];
async function inTurn<T>(waiting: () => void, work: () => Promise<T>): Promise<T> {
  if (previewsRunning >= PREVIEW_SLOTS) {
    waiting();
    // Cancelled while waiting: out of the queue at once, so it isn't still listed as being made.
    const signal = jobSignal();
    await new Promise<void>((go, stop) => {
      const turn = () => {
        signal?.removeEventListener("abort", left);
        go();
      };
      const left = () => {
        previewQueue.splice(previewQueue.indexOf(turn), 1);
        stop(new Error("cancelled"));
      };
      signal?.throwIfAborted();
      signal?.addEventListener("abort", left, { once: true });
      previewQueue.push(turn);
    });
  } else previewsRunning++;
  try {
    return await work();
  } finally {
    const next = previewQueue.shift();
    if (next) next();
    else previewsRunning--;
  }
}

const ShapeArg = z.enum(["wide", "tall"]).describe("wide: 16:9 (1920×1080), tall: 9:16 (1080×1920)");

const preview = defineAction({
  id: "motion.preview",
  description:
    "Make a style's preview (`style`: an id motion.previews lists) in a `shape`: the model chosen in Settings › AI makes the same short sample graphic in that style, kept in Beacon's cache for every project and shown by motion.previews and the Style dialog. It costs a Make (about $0.15 with OpenAI, $0.30 with Claude) on the user's key: ask them first. Made again only when the style's text changes. Runs as a job; nothing in the project changes",
  args: z.strictObject({ style: z.string().min(1), shape: ShapeArg }),
  resolve: ({ style, shape }, ctx) => {
    const planner = String(ctx.pref(PLANNER));
    // Beacon's own are made already: at most recorded, which needs no model.
    if (planner === "apple" && !BUILT_IN.some((b) => b.id === style)) throw new Error("a style's preview needs OpenAI or Claude to make it: choose one in Settings › AI");
    const d = previewDrawing(shape, ctx);
    return {
      label: "Make Style Preview",
      steps: [],
      task: {
        label: `Style Preview (${SHAPES[shape].label})`,
        run: async (env) => {
          const found = await styleOf({ pref: env.pref, secret: env.secret, saveSecret: env.saveSecret }, style, true);
          if (!found) throw new Error(`no style "${style}": motion.previews lists them`);
          const named = previewKey(style, found.version);
          const done = () => ({ label: "Make Style Preview", steps: [] });
          const busy = `${named} ${shape}`;
          if (previewing.has(busy)) throw new Error(`${found.name}'s preview is being made already`);
          // Recorded once, from the page made: played as a video, it shows at once.
          const record = async (html: string) => {
            env.progress(0.8, `Recording ${found.name}`);
            const out = videoFile(named, shape);
            mkdirSync(dirname(out), { recursive: true });
            // Under its name only once whole: a recording cut short would pass for one.
            const part = out.replace(/\.mp4$/, ".part.mp4");
            try {
              await renderHtml({ html: pageOf(html, d), width: d.width, height: d.height, fps: FPS, seconds: d.length, out: part, preview: VIDEO_SIZE[shape], ...chromeOf(env) });
              renameSync(part, out);
            } finally {
              rmSync(part, { force: true });
            }
          };
          const wait = () => env.progress(0.02, `${found.name} waits for another preview to finish`);
          const made = builtInPreview(style, shape) ?? readPreview(named, shape);
          if (made !== undefined) {
            // scripts/style-previews.ts records Beacon's own again, a shipped one missing.
            if ((process.env.BEACON_RECORD_BUILT_IN === "1" || !builtInVideo(style, shape)) && !hasVideo(named, shape)) {
              previewing.add(busy);
              try {
                await inTurn(wait, () => record(made));
              } finally {
                previewing.delete(busy);
              }
            }
            env.progress(1, `${found.name} was made already`);
            return done;
          }
          previewing.add(busy);
          try {
            return await inTurn(wait, async () => {
              // Read in its turn (Beacon Cloud asked two at a time too), and only as the version its key names: one
              // edited while it waited isn't paid for under the old version's name.
              const skill = found.cloud ? await followCloudSkill(env, style) : allSkills(env.pref).find((k) => k.id === style);
              if (!skill) throw new Error(`the style "${found.name}" couldn't be read`);
              if (found.cloud ? "updated" in skill && String(skill.updated) !== found.version : skill.text !== found.version)
                throw new Error(`${found.name} changed while its preview waited: make it again`);
              env.progress(0.05, `${WHO[planner] ?? planner} is making ${found.name}`);
              const html = await compose({ prompt: SAMPLE, said: SAMPLE_SAID, width: d.width, height: d.height, length: d.length, look: d.look, skill, chrome: drawnByChrome(env) }, planner, key(env, planner), { cost: 0 });
              // As draw() does: the page embeds only fonts already here.
              await ensureFonts([...cssFamilies(html), d.look.heading.font, d.look.body.font, d.fallbackFont]);
              writePreview(named, shape, html);
              // Not recorded, it plays as its page: slower to start, as before.
              await record(html).catch((e) => console.warn(`${found.name}'s preview wasn't recorded: ${(e as Error).message}`));
              env.progress(1, `${found.name} made`);
              return done;
            });
          } finally {
            previewing.delete(busy);
          }
        },
      },
    };
  },
});

const make = defineAction({
  id: "motion.make",
  description:
    "Make a motion graphics clip (`clip`, else the selected one) from its prompt (Auto's or Manual's; still empty, the words said under it): the model chosen in Settings › AI writes it as an HTML composition, the clip's Look its default design, timed to the words said (OpenAI or Claude designs it; Apple's on-device model picks a title, lower third, number, list or text for a template), with a background of its own unless the prompt asks for alpha (transparent, no background), and WebKit draws it at the size of the clip's box, with its transparency, into the project's media/Motion graphics folder; shown in the clip as a new take with who made it (`by`) and what it was charged (`cost`, dollars), one undo step. Runs as a job",
  args: z.strictObject({
    clip: z.string().min(1).optional(),
    maker: z.literal(CLOUD).optional().describe("Made by Beacon Cloud on the user's credits instead of the model chosen in Settings › AI: only when the user asks"),
  }),
  resolve: ({ clip: id, maker }, ctx) => {
    const clip = targets(ctx, id ? [id] : undefined)[0]!;
    const m = motionOf(clip)!;
    const state = motionState(ctx.session);
    if (state.writing.includes(clip.id) || state.making.includes(clip.id)) throw new Error("that clip is being written or made already");
    const said = saidUnder(clip, ctx);
    const prompt = (m.source === "auto" ? m.prompt : m.manual).trim() || said.words.map((w) => w.text).join(" ");
    if (!prompt) throw new Error("the clip has no prompt and nothing is said under it: type a prompt (Manual)");
    const planner = maker ?? String(ctx.pref(PLANNER));
    const reference = m.reference ? ctx.project.assets[m.reference]?.path : undefined;
    if (reference && planner === "apple") throw new Error("a reference image needs OpenAI or Claude to make it: choose one in Settings › AI, or remove the image");
    const d = drawing(clip, ctx, false);
    const kept = skillOf(m, ctx.pref);
    const ids = [clip.id];
    return {
      label: "Make Motion Graphics",
      before: [{ command: "motion.status", args: { clips: ids, making: true } }],
      task: {
        label: "Make Motion Graphics",
        run: async (env) => {
          env.progress(0.05, planner === "apple" ? "Apple's on-device model is picking the graphic" : `${WHO[planner] ?? planner} is designing the graphic`);
          const meter = { cost: 0 };
          const web = { progress: (stage: string) => env.progress(0.15, stage) };
          // Apple's model takes no style: not fetched from Beacon Cloud, so an offline Make still works.
          const skill = planner === "apple" ? undefined : await followed(m, kept, env);
          const html = await compose({ prompt, said, width: d.width, height: d.height, length: d.length, look: d.look, chrome: drawnByChrome(env), ...(reference ? { reference } : {}), ...(skill ? { skill } : {}) }, planner, key(env, planner), meter, web);
          env.progress(0.3, "Drawing it");
          const asset = await draw(env, html, d, prompt, (f) => env.progress(0.3 + f * 0.65, "Drawing it"));
          env.progress(1, "Made");
          return shown("Make Motion Graphics", ids, [{ clip: clip.id, asset, html, name: prompt, d, cost: meter.cost, by: planner }]);
        },
        failed: (error) => [{ command: "motion.status", args: { clips: ids, making: false, ...(error === "cancelled" ? {} : { error }) } }],
      },
    };
  },
});

/** The take a clip shows, to change: refused while it is busy or before it is made. */
function shownTake(clip: Clip, ctx: ActionContext) {
  notBusy(clip, ctx);
  const m = motionOf(clip)!;
  return m.takes[m.shown] ?? fail("make the motion graphic first");
}

function notBusy(clip: Clip, ctx: ActionContext) {
  const busy = motionState(ctx.session);
  if (busy.writing.includes(clip.id) || busy.making.includes(clip.id)) throw new Error("that clip is being written or made already");
}

const reviseAction = defineAction({
  id: "motion.revise",
  description:
    "Change a made motion graphic (`clip`, else the selected one) as `note` asks (\"make the logo bigger\", \"slower\"), the rest kept: the model chosen in Settings › AI (OpenAI or Claude, not Apple's) is given the take it shows and rewrites it, then it is drawn as a new take with who made it and its cost, one undo step. Runs as a job",
  args: z.strictObject({ clip: z.string().min(1).optional(), note: z.string().trim().min(1) }),
  resolve: ({ clip: id, note }, ctx) => {
    const clip = targets(ctx, id ? [id] : undefined)[0]!;
    const take = shownTake(clip, ctx);
    const planner = String(ctx.pref(PLANNER));
    if (planner === "apple") throw new Error("Revise needs OpenAI or Claude: choose one in Settings › AI (Apple's model only fills templates)");
    const m = motionOf(clip)!;
    const brief = (m.source === "auto" ? m.prompt : m.manual).trim() || take.prompt;
    const said = saidUnder(clip, ctx);
    const d = drawing(clip, ctx, true);
    const kept = skillOf(m, ctx.pref);
    const ids = [clip.id];
    return {
      label: "Revise Motion Graphics",
      before: [{ command: "motion.status", args: { clips: ids, making: true } }],
      task: {
        label: "Revise Motion Graphics",
        run: async (env) => {
          env.progress(0.05, `${WHO[planner] ?? planner} is revising the graphic`);
          const meter = { cost: 0 };
          const web = { progress: (stage: string) => env.progress(0.15, stage) };
          // Apple's model takes no style: not fetched from Beacon Cloud, so an offline Make still works.
          const skill = planner === "apple" ? undefined : await followed(m, kept, env);
          const html = await revise({ prompt: brief, said, width: d.width, height: d.height, length: d.length, look: d.look, chrome: drawnByChrome(env), ...(skill ? { skill } : {}) }, take.html, note, planner, key(env, planner), meter, web);
          env.progress(0.3, "Drawing it");
          const name = `Revised: ${note}`;
          const asset = await draw(env, html, d, name, (f) => env.progress(0.3 + f * 0.65, "Drawing it"));
          env.progress(1, "Revised");
          return shown("Revise Motion Graphics", ids, [{ clip: clip.id, asset, html, name, d, cost: meter.cost, by: planner }]);
        },
        failed: (error) => [{ command: "motion.status", args: { clips: ids, making: false, ...(error === "cancelled" ? {} : { error }) } }],
      },
    };
  },
});

const code = defineAction({
  id: "motion.code",
  description:
    "Draw a motion graphic (`clip`, else the selected one) from `html` written by hand (the inside of its page's <body>, as the take it shows has it: motion.page gives the whole page; beacon://docs/motion-graphics says how to write one: seekable animation, GSAP and three.js by naming them) as a new take made by \"you\", no AI and no cost, one undo step; a clip not made yet gets it as its first take, named from its prompt. Runs as a job",
  args: z.strictObject({ clip: z.string().min(1).optional(), html: z.string().trim().min(1) }),
  resolve: ({ clip: id, html }, ctx) => {
    const clip = targets(ctx, id ? [id] : undefined)[0]!;
    notBusy(clip, ctx);
    const m = motionOf(clip)!;
    const brief = m.takes[m.shown]?.prompt ?? (m.source === "auto" ? m.prompt : m.manual).trim();
    const d = drawing(clip, ctx, true);
    const ids = [clip.id];
    const name = brief.startsWith("Edited: ") ? brief : brief ? `Edited: ${brief}` : "Edited";
    return {
      label: "Edit Motion Graphics Code",
      before: [{ command: "motion.status", args: { clips: ids, making: true } }],
      task: {
        label: "Draw Motion Graphics",
        run: async (env) => {
          const asset = await draw(env, html, d, name, (f) => env.progress(f * 0.95, "Drawing it"));
          env.progress(1, "Drawn");
          return shown("Edit Motion Graphics Code", ids, [{ clip: clip.id, asset, html, name, d, cost: 0, by: "you" }]);
        },
        failed: (error) => [{ command: "motion.status", args: { clips: ids, making: false, ...(error === "cancelled" ? {} : { error }) } }],
      },
    };
  },
});

const render = defineAction({
  id: "motion.render",
  description:
    "Draw motion graphics clips (`clips`, else the selected ones) again from the take each shows, with no AI: in their Look and timing as they are now, at their box's size and length now (after motion.style, a resize or a trim). A clip whose drawing would come out the same (a Look or timing its composition doesn't use) is left as it is. Runs as a job",
  args: z.strictObject({ clips: z.array(z.string().min(1)).optional() }),
  resolve: ({ clips: ids }, ctx) => {
    const clips = targets(ctx, ids).filter((c) => motionOf(c)!.shown >= 0);
    if (!clips.length) throw new Error("nothing to draw again: make the motion graphic first");
    const busy = motionState(ctx.session);
    if (clips.some((c) => busy.writing.includes(c.id) || busy.making.includes(c.id))) throw new Error("that clip is being written or made already");
    const jobs = clips.flatMap((c) => {
      const m = motionOf(c)!;
      const job = { clip: c.id, take: m.shown, html: m.takes[m.shown]!.html, prompt: m.takes[m.shown]!.prompt, d: drawing(c, ctx, true) };
      // Drawn from this very page already (a Look or timing the composition doesn't use): nothing would change.
      const drawn = c.assetId ? ctx.project.assets[c.assetId]?.path.replace(/\.mov$/, ".html") : undefined;
      return drawn && existsSync(drawn) && readFileSync(drawn, "utf8") === page(job.html, job.d) ? [] : [job];
    });
    if (!jobs.length) return { label: "Draw Motion Graphics", steps: [] };
    const all = jobs.map((j) => j.clip);
    return {
      label: "Draw Motion Graphics",
      before: [{ command: "motion.status", args: { clips: all, making: true } }],
      task: {
        label: jobs.length === 1 ? "Draw Motion Graphics" : `Draw ${jobs.length} Motion Graphics`,
        run: async (env) => {
          const made: Drawn[] = [];
          for (const [k, j] of jobs.entries()) {
            const asset = await draw(env, j.html, j.d, j.prompt, (f) => env.progress((k + f) / jobs.length, `Drawing ${k + 1} of ${jobs.length}`));
            made.push({ clip: j.clip, asset, take: j.take, html: j.html, name: j.prompt, d: j.d });
          }
          env.progress(1, "Drawn");
          return shown("Draw Motion Graphics", all, made);
        },
        failed: (error) => [{ command: "motion.status", args: { clips: all, making: false, ...(error === "cancelled" ? {} : { error }) } }],
      },
    };
  },
});

/** v2: a Look and a background on every clip, as made before there were Looks. */
function withLooks(doc: unknown): unknown {
  eachRawClip(doc, (o) => {
    const m = o.props?.motion as Record<string, unknown> | undefined;
    if (!m) return;
    m.look ??= DEFAULT_LOOK;
    m.background ??= "none";
  });
  return doc;
}

/**
 * v3: drawn from HTML rather than built from callouts. Each take's pieces become a template's composition, the clip a
 * placeholder its box's size again (draw it again, motion.render, to see it), its background a backdrop.
 */
function toHtml(doc: unknown): unknown {
  eachRawClip(doc, (o) => {
    const m = o.props?.motion as Record<string, unknown> | undefined;
    if (!m) return;
    const group = o.props!.group as { width: number; height: number } | undefined;
    const box = { width: group?.width ?? 1920, height: group?.height ?? 1080 };
    m.takes = ((m.takes as { prompt: string; pieces: unknown[] }[] | undefined) ?? []).map((t) => ({
      prompt: t.prompt,
      html: t.pieces
        .flatMap((p) => {
          const parsed = PieceSchema.safeParse(p);
          const piece = parsed.success ? tidy(parsed.data, 3600) : undefined;
          return piece ? [template(piece, [], box)] : [];
        })
        .join("\n"),
    }));
    const was = m.background;
    m.backdrop = was === "dim" ? { kind: "full", color: [0, 0, 0, 0.5] } : was === "card" ? { kind: "card", color: [0.05, 0.05, 0.06, 0.78] } : { kind: "none", color: [0, 0, 0, 0.6] };
    delete m.background;
    m.timing = "speech";
    delete o.props!.group;
    o.props!.motionBox = box;
  });
  return doc;
}

/**
 * v4: the background is the composition's own (the brief picks it), not a setting: a backdrop becomes the first thing in
 * each take's HTML, drawn as the page drew it (a card inset 5% of the box's shorter side).
 */
function backdropInHtml(doc: unknown): unknown {
  eachRawClip(doc, (o) => {
    const m = o.props?.motion as Record<string, unknown> | undefined;
    if (!m) return;
    const b = m.backdrop as { kind: string; color: RGBA } | undefined;
    if (b && b.kind !== "none") {
      const box = b.kind === "card" ? "inset: min(5vw, 5vh); border-radius: min(3vw, 3vh);" : "inset: 0;";
      const div = `<div style="position: absolute; ${box} background: ${css(b.color)}; animation: fade 0.3s ease-out both;"></div>\n`;
      for (const t of (m.takes as { html: string }[] | undefined) ?? []) t.html = div + t.html;
    }
    delete m.backdrop;
  });
  return doc;
}

/**
 * v5: no Look or timing: a style (`skill`) designs it, its words come in as said, and the page takes the default Look.
 * A graphic drawn in another keeps its drawing until it is drawn again.
 */
function noLooks(doc: unknown): unknown {
  eachRawClip(doc, (o) => {
    const m = o.props?.motion as Record<string, unknown> | undefined;
    if (!m) return;
    delete m.look;
    delete m.timing;
  });
  return doc;
}

/**
 * Motion graphics: placeholder clips over the talk, made from a prompt (typed, or written from the words under them)
 * into an HTML composition in its style, timed to the speech, drawn by WebKit with its transparency. A clip keeps its
 * prompt and every take, and is drawn again when its size or length change.
 */
export const motion = defineFeature({
  id: "motion",
  version: 5,
  migrations: [
    { version: 2, migrate: withLooks },
    { version: 3, migrate: toHtml },
    { version: 4, migrate: backdropInHtml },
    { version: 5, migrate: noLooks },
  ],
  clipTypes: [{ id: "motion", description: "Motion graphics: a placeholder (nothing in an export until made), then a composition drawn with its transparency from a prompt", traits: ["visual", "picture", "media", "video", "motion"] }],
  props: [
    {
      id: "motion",
      description:
        "What a motion graphics clip is made from: Auto's prompt (and why) as motion.write wrote it, or the one typed (`manual`), which one (`source`), its Look and timing, and the takes made (each its prompt, HTML and drawing), `shown` the one in the clip",
      traits: ["motion"],
      tab: { title: "Motion Graphics", icon: "sparkle", order: 2 },
      schema: motionGroup,
      defaults: () => ({ prompt: "", why: "", source: "auto", manual: "", takes: [], shown: -1 }),
      identity: true,
    },
    {
      id: "motionBox",
      description: "An empty motion graphics placeholder's box, in canvas pixels before its transform; gone once it is drawn",
      traits: ["motion"],
      schema: boxGroup,
      defaults: () => ({ width: 1920, height: 1080 }),
      size: (box: { width: number; height: number }) => [box.width, box.height],
      identity: true,
    },
  ],
  commands,
  sessionCommands,
  actions: [add, refer, write, make, reviseAction, code, render, preview],
  resources: [CHROME],
  secrets: [
    { id: ANTHROPIC, title: "Anthropic API key" },
    { id: OPENROUTER, title: "OpenRouter API key" },
  ],
  preferences: [
    {
      id: PLANNER,
      title: "Motion graphics made by",
      description: "Who writes motion graphics (Make) and their Auto prompts: OpenAI (the default), Claude, Gemini or Apple's model; picked in Settings › AI",
      options: [
        { id: "apple", title: "Apple, on this Mac", description: "Templates only: free, offline, plain" },
        { id: "openai", title: "OpenAI", description: "Designs anything, on your key", secret: OPENAI, online: true },
        { id: "claude", title: "Claude", description: "Designs anything, on your key", secret: ANTHROPIC, online: true },
        { id: "gemini", title: "Gemini", description: "Designs anything, through OpenRouter, on your key", secret: OPENROUTER, online: true },
      ],
      default: "openai",
    },
    {
      id: SKILLS,
      title: "Motion graphics skills",
      description: "Your own motion graphics skills, for every project: each a name and its text (a skill's .md, or typed), whose look and rules Make and Revise follow",
      options: [],
      schema: CustomStylesSchema,
      default: "[]",
    },
    {
      id: SKILL,
      title: "Motion graphics skill",
      description: "The skill a new motion graphic takes (an id of motionSkills as a JSON string, \"\" for none); picking one on a clip makes it the one new ones take",
      options: [],
      schema: z.string().max(200),
      default: '""',
    },
  ],
  queries: [
    defineQuery({
      id: "motion.skills",
      description: "The user's motion graphics skills (Settings › AI › Motion Graphics, kept for every project): each one's id, name and text; a clip picks one with motion.style `skill`",
      args: z.strictObject({}),
      run: (_, { pref }) => skills(pref),
    }),
    defineQuery({
      id: "motion.previews",
      description:
        "The styles a motion graphic can take (Beacon's own, the user's skills on this Mac, then Beacon Cloud's when signed in), for a `shape`: each one's id, name, description, whether it is Beacon's (`builtIn`) or in Beacon Cloud, whether its preview is made (`made`, with `previewId`, which changes when it is made again) or being made (`making`), and `video` when it is recorded: a path beside the editor's page for Beacon's own, \"made:<time>\" for one motion.previewVideo sends (the time changes when it is recorded again). motion.previewPage gives a made one's page, motion.preview makes one. A clip takes one with motion.style `style`",
      args: z.strictObject({ shape: ShapeArg }),
      run: async ({ shape }, ctx) =>
        (await styles(ctx)).map(({ version, ...k }) => {
          const key = previewKey(k.id, version);
          const made = builtInPreview(k.id, shape) !== undefined || hasPreview(key, shape);
          // Its time in the name: made again (the cache cleared, say), the picker loads it afresh.
          const video = builtInVideo(k.id, shape) ?? (hasVideo(key, shape) ? `made:${statSync(videoFile(key, shape)).mtimeMs}` : undefined);
          return { ...k, shape, made, ...(made ? { previewId: `${key}-${shape}` } : {}), ...(made && video ? { video } : {}), making: previewing.has(`${key} ${shape}`) };
        }),
    }),
    defineQuery({
      id: "motion.previewPage",
      description: "A style's preview in a `shape`, once made (motion.previews says which are): the whole page, its size and length (`previewId` from motion.previews reads it without listing the styles again); `window.__seek(t)` sets its time. Each page holds its libraries, so it can be large (three.js alone is 750 KB)",
      args: z.strictObject({ style: z.string().min(1), shape: ShapeArg, previewId: z.string().optional() }),
      run: async ({ style, shape, previewId }, ctx) => {
        const known = previewId === undefined ? undefined : keyOfPreview(style, shape, previewId);
        const kept = builtInPreview(style, shape) ?? (known ? readPreview(known, shape) : undefined);
        const found = kept ? undefined : ((await styleOf(ctx, style)) ?? fail(`no style "${style}": motion.previews lists them`));
        const html = kept ?? readPreview(previewKey(style, found!.version), shape) ?? fail(`${found!.name}'s ${SHAPES[shape].label} preview isn't made yet: motion.preview makes it`);
        const d = previewDrawing(shape, ctx);
        return { page: pageOf(html, d), width: d.width, height: d.height, length: d.length };
      },
    }),
    defineQuery({
      id: "motion.previewVideo",
      description: "A style's preview in a `shape` as recorded on this Mac (motion.previews' `video` is \"made\"): the MP4, base64",
      args: z.strictObject({ style: z.string().min(1), shape: ShapeArg, previewId: z.string().optional() }),
      run: async ({ style, shape, previewId }, ctx) => {
        // Its listed previewId names the file: no Beacon Cloud listing for each card.
        const known = previewId === undefined ? undefined : keyOfPreview(style, shape, previewId);
        const found = known ? undefined : ((await styleOf(ctx, style)) ?? fail(`no style "${style}": motion.previews lists them`));
        const path = videoFile(known ?? previewKey(style, found!.version), shape);
        return { data: (existsSync(path) ? readFileSync(path) : fail(`${found?.name ?? style}'s ${SHAPES[shape].label} preview isn't recorded`)).toString("base64") };
      },
    }),
    defineQuery({
      id: "motion.readSkill",
      description: "A skill read from a text file (`path`: a skill's SKILL.md, a .md or .txt): its name (the front matter's `name`, its first heading, else the file's name) and its text without the front matter, to add to motionSkills",
      args: z.strictObject({ path: z.string().min(1) }),
      run: ({ path }) => {
        const read = styleFromFile(basename(path) === "SKILL.md" ? basename(join(path, "..")) : basename(path), readSkillFile(path));
        if (!read.text) throw new Error(`${basename(path)} is empty`);
        return read;
      },
    }),
    defineQuery({
      id: "motion.page",
      description: "The whole page a motion graphic (`clip`) is drawn from, as WebKit gets it: the take it shows, or `html` (the inside of <body>) in its place, wrapped in its Look, runtime and libraries at its box's size and length; `window.__seek(t)` sets it to a time. For previewing an edit before motion.code",
      args: z.strictObject({ clip: z.string().min(1), html: z.string().optional() }),
      run: ({ clip: id, html }, ctx) => {
        const { clip } = findClip(ctx.project, ctx.registry, id);
        const m = motionOf(clip) ?? fail(`clip "${id}" isn't a motion graphic`);
        const d = drawing(clip, ctx, true);
        const body = html ?? m.takes[m.shown]?.html ?? fail("make the motion graphic first");
        return { page: page(body, d), width: d.width, height: d.height, length: d.length };
      },
    }),
    defineQuery({
      id: "motion.kinds",
      description: "The kinds of graphic Apple's on-device model picks from for a template (OpenAI designs freely): each kind and what it shows",
      args: z.strictObject({}),
      run: () => KINDS.map((k) => ({ kind: k, uses: KIND_GUIDE[k] })),
    }),
  ],
});
