import { z } from "zod";
import type { PassUse, RGBA, VisualLayer } from "@beacon/model";
import { PACK_IDS } from "./pack";

/**
 * A transition is a recipe (Phase 16c): how the picture before the cut meets the one after it (`combine`), then
 * passes run over the result, each a primitive shader driven by an envelope over the transition's progress. The
 * built-in kinds are recipes too; recipes saved by the user or an agent are copied into each transition using them.
 */

/**
 * How the two sides meet: a cut at the middle (each half processed on its own), or both drawn together; `reveal`
 * draws the picture coming in under the one going out, for `leaving` passes (masks) to cut away; `flicker` jumps
 * between the two around the cut; `shader` runs one of the two-picture shaders (`SHADER_INFO`, ported from GL
 * Transitions) over both.
 */
export const COMBINES = ["cut", "crossfade", "slide", "push", "wipe", "reveal", "flicker", "shader"] as const;
export type Combine = (typeof COMBINES)[number];

/** The shape of a pass's strength over the transition, `p` 0 → 1 with the cut at 0.5. */
export const ENVELOPES = ["peak", "into", "after", "rise", "fall", "constant"] as const;
export type Envelope = (typeof ENVELOPES)[number];

export const EASES = ["linear", "smooth", "in", "out"] as const;
export type Ease = (typeof EASES)[number];

/**
 * The primitive shaders a pass can run, by id (the render pass `transition-<id>`). The first seven are the original
 * kinds' shaders, which work out their own shape from `p`; the rest read the envelope's value. `params` are each
 * primitive's own settings, in order (0 or none: its default).
 */
export const PRIMITIVE_INFO = {
  zoom: { about: "Punch in with a radial blur, landing zoomed (its own shape)", params: [] },
  whip: { about: "Slide out along the direction with motion blur, the next in after it (its own shape)", params: [] },
  flash: { about: "A burst of the colour at the cut, always full at the cut: amount is how long it lingers, not how bright (its own shape; for a softer flash, exposure with envelope peak)", params: [] },
  shake: { about: "The frame jolted and turned (its own shape)", params: [] },
  glitch: { about: "Torn bands, split colours and scan lines (its own shape)", params: [] },
  blur: { about: "Out of focus (its own shape)", params: [] },
  dip: { about: "Down to the colour and up again (its own shape)", params: [] },
  "rgb-split": { about: "Red one way, blue the other along the direction", params: ["width (fraction of the frame, 0.03)"] },
  strips: { about: "Horizontal bands slid sideways", params: ["bands (24)", "share that move, 0–1 (0.4)"] },
  blocks: { about: "The picture in big squares (pixelated)", params: ["largest square, fraction of the height (0.08)"] },
  "block-shift": { about: "Random squares showing the picture from elsewhere, tinted", params: ["square size, fraction of the height (0.1)", "share, 0–1 (0.25)"] },
  "row-wave": { about: "Rows pushed sideways by a wave, like a chewed tape", params: ["how far (0.04)", "waves down the frame (18)"] },
  noise: { about: "Grain and scan lines", params: ["grain (0.25)", "scan lines (0.3)"] },
  "color-shift": { about: "Hue turned and colours posterized", params: ["hue turn in turns (0.5)", "levels (4; 1 for none)"] },
  "dir-blur": { about: "Smeared along the direction", params: ["length, fraction of the width (0.12)"] },
  "radial-blur": { about: "Streaks out from a point, as when flying forward", params: ["amount (0.25)", "point x, 0–1 (centre)", "point y"] },
  move: { about: "Scaled, turned and shifted along the direction", params: ["scale added (0)", "turn in turns (0)", "shift, fraction of the frame (0)"] },
  exposure: { about: "Brighter or darker", params: ["stops (2)"] },
  "light-leak": { about: "Warm light washing across, in the colour", params: ["size (0.8)", "drift (0.5)"] },
  holes: { about: "Mask (on: leaving, with reveal): ragged torn holes grow until the picture is gone, a paper edge in the colour", params: ["hole size (2.5)", "paper edge (0.035)"] },
  blob: {
    about: "Mask (on: leaving, with reveal): a wobbly shape grows from a point, as ink or liquid",
    params: ["point x, 0–1 (1)", "point y (1)", "wobble (0.35)", "softness (0.01)", "a band of the colour leading (0)", "swirl (0)", "droplets, 0–1 (0)"],
  },
  drips: { about: "Mask (on: leaving, with reveal): drips run down from the top", params: ["drips across (9)", "a band of the colour leading (0)"] },
  tear: { about: "Mask (on: leaving, with reveal): a ragged tear crosses along the direction, a paper edge in the colour", params: ["roughness (1)", "paper edge (0.03)"] },
  spikes: { about: "Mask (on: leaving, with reveal): a burst of spikes grows from a point", params: ["point x, 0–1 (0.5)", "point y (0.5)", "spikes (14)"] },
  "light-wipe": { about: "Mask (on: leaving, with reveal): a soft band of light in the colour sweeps across", params: ["angle in turns (0.1)", "band width (0.35)"] },
  liquid: { about: "Wavy bands of pure colour flow over the picture, covering it at the cut", params: ["waviness (1)", "colours, 2–6 (6)"] },
  matte: { about: "Flat shapes in the colour (a grey under them) cover the picture by the cut and clear after it", params: ["shape scale (1.5)"] },
  flare: { about: "A long streak of light in the colour crossing the frame, a burst at the cut", params: ["height, 0–1 (0.5)", "length (1)"] },
} as const satisfies Record<string, { about: string; params: readonly string[] }>;
export type Primitive = keyof typeof PRIMITIVE_INFO;

/**
 * The two-picture shaders (render pass `transition-gl-<id>`), ported from GL Transitions (gl-transitions.com): who
 * wrote each, what it does, and its own settings in order (0 or none: its default). They read the direction and the
 * colour where said.
 */
export const SHADER_INFO = {
  cube: { author: "gre", about: "The two shots are faces of a box turning a quarter turn, over a reflective floor", params: ["perspective, 0–1 (0.7)", "pull back mid-turn, 0–1 (0.3)", "reflection, 0–1 (0.4)", "height above the floor, 0–20 (3)", "shading, 0–1 (0.5)"] },
  "inside-cube": { author: "gre", about: "Inside a cube, the view turns from one wall to the next (direction: where the shot goes; colour: the other walls)", params: ["field of view in degrees, 60–120 (90)", "shading, 0–1 (0.6)"] },
  "page-curl": { author: "Hewlett-Packard (BSD)", about: "The shot curls away like a page, the next one under it", params: [] },
  doorway: { author: "gre", about: "The shot opens like double doors, the next coming forward from behind", params: ["reflection, 0–1 (0.4)", "perspective, 0–1 (0.4)", "depth, 1–10 (3)"] },
  swap: { author: "gre", about: "The two shots swap places in 3D over a reflective floor", params: ["reflection, 0–1 (0.4)", "perspective, 0–1 (0.2)", "depth (3)"] },
  ripple: { author: "gre", about: "Ripples spread from the middle as they crossfade", params: ["frequency (100)", "speed (50)"] },
  "water-drop": { author: "Paweł Płóciennik", about: "A drop falls in like still water, the next shot inside the spreading ripple", params: ["frequency, 10–80 (30)", "speed, 0–80 (30)", "where across, 0–1 (0.5)", "where up, 0–1 (0.5)", "bend, 0–0.08 (0.015)", "glints, 0–1 (0.5)"] },
  swirl: { author: "Sergey Kosarevsky", about: "The shot twists into a swirl and untwists as the next", params: ["turns, −3–3 (1)", "radius in frame heights (0.9)", "where across (0.5)", "where up (0.5)"] },
  "directional-warp": { author: "pschroen", about: "A wipe along the direction with a warped, smeared edge", params: ["edge softness (0.1)"] },
  "cross-warp": { author: "Eke Péter", about: "The shot zooms in as the next zooms out into place, sweeping across", params: [] },
  morph: { author: "paniq", about: "A crossfade in which each shot is pushed about by the other's colours", params: ["strength (0.1)"] },
  dreamy: { author: "mikolalysenko", about: "A crossfade with a gentle wave", params: [] },
  pixelize: { author: "gre", about: "Both shots break into squares, crossfade, then sharpen", params: ["squares across at the most (20)", "steps (50)"] },
  mosaic: { author: "Xaychru", about: "The view pans over a mosaic of turned tiles and settles on the next shot", params: [] },
  hexagonalize: { author: "Fernando Kuteken", about: "Both shots turn into hexagons, crossfade, then sharpen", params: ["steps (50)", "hexagons across (20)"] },
  "cross-zoom": { author: "rectalogic", about: "A crossfade through a strong zoom blur", params: ["blur, 0–1 (0.4)"] },
  "zoom-in-circles": { author: "dycm8009", about: "Rings of the shot zoom at different speeds before the next shows", params: [] },
  "grid-flip": { author: "TimDonselaar", about: "The shot splits into cards that turn over one after another, the next on their backs (colour: behind them)", params: ["columns (4)", "rows (4)", "gap opening time, 0–0.4 (0.1)", "gap width, 0–0.4 (0.05)", "shuffle, 0–1 (0.1)"] },
  "window-slices": { author: "gre", about: "The next shot shows through slices that widen", params: ["slices (10)", "softness (0.5)"] },
  "polka-dots": { author: "bobylito", about: "The next shot shows through growing dots", params: ["dots across (20)", "from across, 0–1 (0)", "from up, 0–1 (0)"] },
  "circle-open": { author: "gre", about: "A soft circle opens on the next shot", params: ["softness (0.3)", "close instead, 1 (0)"] },
  "tv-off": { author: "gre", about: "The shot collapses to a glowing line and a dot like an old TV, the next powering on (colour: the screen off)", params: ["glow, 0–2 (1)"] },
} as const satisfies Record<string, { author: string; about: string; params: readonly string[] }>;
export type Shader = keyof typeof SHADER_INFO;
export const SHADERS = Object.keys(SHADER_INFO) as [Shader, ...Shader[]];

export const ShaderUseSchema = z.strictObject({
  id: z.enum(SHADERS),
  /** Its own settings, in its order. */
  params: z.array(z.number()).max(20).optional(),
});
export type ShaderUse = z.infer<typeof ShaderUseSchema>;
export const PRIMITIVES = Object.keys(PRIMITIVE_INFO) as [Primitive, ...Primitive[]];

export const PassStepSchema = z.strictObject({
  primitive: z.enum(PRIMITIVES),
  /** Its strength's shape over the transition (default `peak`: none at the edges, full at the cut). */
  envelope: z.enum(ENVELOPES).optional(),
  ease: z.enum(EASES).optional(),
  /** Times the transition's strength, 0–4 (default 1). */
  amount: z.number().min(0).max(4).optional(),
  /** Random jumps per second for the noisy primitives (glitches jump, they don't glide); 0 or none: every frame. */
  rate: z.number().min(0).max(60).optional(),
  /** Picks a different random pattern. */
  seed: z.number().optional(),
  /** The primitive's own settings, in its order. */
  params: z.array(z.number()).max(20).optional(),
  /** What it runs on: the picture (default), or only the picture going out (`reveal`'s masks). */
  on: z.enum(["picture", "leaving"]).optional(),
});
export type PassStep = z.infer<typeof PassStepSchema>;

/**
 * One of a recipe's own controls: a slider setting `param` (an index into its own params) of every pass running
 * `primitive`, or a field of them (`amount`, `rate`), or the ramp's top `speed`. Its value is kept on the transition.
 */
export const KnobSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  label: z.string().max(30),
  min: z.number(),
  max: z.number(),
  /** The value with no style or setting saying otherwise. */
  default: z.number(),
  /** Shown as a percentage of 0–1. */
  percent: z.boolean().optional(),
  primitive: z.enum(PRIMITIVES).optional(),
  param: z.int().min(0).max(19).optional(),
  /** `shader`: `param` of the recipe's two-picture shader rather than of its passes. */
  field: z.enum(["amount", "rate", "speed", "shader"]).optional(),
});
export type Knob = z.infer<typeof KnobSchema>;

/**
 * A video played over the cut (a light leak, film burn, ink): its second `at` lands on the cut. `screen` for light on
 * black (the black disappears), `alpha` for one with transparency, `matte` (with `combine: reveal`) clears the picture
 * going out where the overlay is bright (`invert`: where it is dark), showing the next, all of it by the cut. `library`: one of the user's
 * overlays (transition.overlays), `pack`: one of Beacon's (downloaded on first use), either added to the project's
 * Media Bin as `assetId` when placed.
 */
export const OverlaySchema = z.strictObject({
  library: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/).optional(),
  pack: z.enum(PACK_IDS).optional(),
  assetId: z.string().min(1).optional(),
  mode: z.enum(["screen", "alpha", "matte"]),
  at: z.number().min(0),
  /** Times its own speed (default 1): a long reveal sped up to fit. */
  speed: z.number().min(0.25).max(4).optional(),
  /** 0–2 (default 1): how strongly it is laid on. */
  amount: z.number().min(0).max(2).optional(),
  invert: z.boolean().optional(),
  /** A matte read from its transparency (a shape on a see-through frame), not its brightness. */
  channel: z.enum(["alpha"]).optional(),
});
export type Overlay = z.infer<typeof OverlaySchema>;

/** One of the user's overlay videos, kept for every project: its file (a copy in Beacon's folder) and what reading it found. */
export const OverlayEntrySchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/),
  name: z.string().min(1).max(60),
  path: z.string().startsWith("/"),
  fingerprint: z.string(),
  /** Its probe, so placing it adds it to a project's Media Bin without reading the file again. */
  media: z.looseObject({ duration: z.number(), streams: z.array(z.looseObject({ kind: z.string() })) }),
  mode: z.enum(["screen", "alpha", "matte"]),
  invert: z.boolean(),
  channel: z.enum(["alpha"]).optional(),
  at: z.number().min(0),
  seconds: z.number().positive(),
  speed: z.number().min(0.25).max(4),
  /** How much of the frame it covers at its fullest, 0–1. */
  cover: z.number(),
  /** The Yours transition made from it. */
  kind: z.string(),
  added: z.string(),
});
export type OverlayEntry = z.infer<typeof OverlayEntrySchema>;
export const OverlaysSchema = z.array(OverlayEntrySchema).max(200);
export const OVERLAYS_PREF = "transitionOverlays";

/** The overlays in the preference's text; none when it doesn't read. */
export function overlaysOf(value: string | undefined): OverlayEntry[] {
  try {
    const r = OverlaysSchema.safeParse(JSON.parse(value ?? "[]"));
    return r.success ? r.data : [];
  } catch {
    return [];
  }
}

const RecipeFields = {
  name: z.string().min(1).max(40),
  /** The tile's tooltip. */
  title: z.string().max(120),
  tab: z.enum(["simple", "stylised"]),
  /** The length it starts with, across the cut. */
  seconds: z.number().positive().max(5),
  combine: z.enum(COMBINES),
  /**
   * A speed ramp: each side's own clock, the clip before speeding up into the cut (its media past the out point) and
   * the one after starting that fast and slowing back (its media before the in point). `speed`: how many times faster
   * at the cut at half strength; `blend`: frames averaged into each frame at speed, for its motion blur.
   */
  time: z.strictObject({ speed: z.number().min(1).max(30), blend: z.int().min(1).max(8) }).optional(),
  /** The two-picture shader `combine: "shader"` runs. */
  shader: ShaderUseSchema.optional(),
  passes: z.array(PassStepSchema).max(8),
  overlay: OverlaySchema.optional(),
  /** The controls it answers to, beside its length. */
  controls: z.array(z.enum(["strength", "direction", "color"])),
  /** Its colour to start with (a flash's white, a dip's black). */
  color: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
};

/** A variant of a recipe: its name, and what it changes (anything but the tab, the styles and the controls). */
export const StyleSchema = z.strictObject({ ...RecipeFields, name: z.string().min(1).max(40), title: RecipeFields.title.optional(), seconds: RecipeFields.seconds.optional(), combine: RecipeFields.combine.optional(), passes: RecipeFields.passes.optional(), controls: RecipeFields.controls.optional() }).omit({ tab: true });
export type Style = z.infer<typeof StyleSchema>;

export const RecipeSchema = z.strictObject({
  ...RecipeFields,
  /** Its variants by id, the first the one it starts as; the Style menu. */
  styles: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), StyleSchema).optional(),
  /** Its own sliders, beside strength, direction and colour. */
  knobs: z.array(KnobSchema).max(8).optional(),
});
export type Recipe = z.infer<typeof RecipeSchema>;

/** A saved recipe's kind: `yours-` and its name's slug. */
export const YOURS_KIND = /^yours-[a-z0-9][a-z0-9-]{0,40}$/;
export const isYours = (kind: string) => YOURS_KIND.test(kind);

/**
 * A recipe the user's agent saved (Yours), kept for every project (the `transitionRecipes` preference): its kind, the
 * recipe, and its preview, a strip of `frames` frames (a PNG data URL) with the one that shows it best `still`.
 */
export const YoursEntrySchema = z.strictObject({
  kind: z.string().regex(YOURS_KIND),
  recipe: RecipeSchema,
  preview: z.string().startsWith("data:image/png;base64,").max(200_000).optional(),
  frames: z.int().min(1).max(48).optional(),
  still: z.int().min(0).max(47).optional(),
  saved: z.string(),
});
export type YoursEntry = z.infer<typeof YoursEntrySchema>;
export const YoursSchema = z.array(YoursEntrySchema).max(60);
export const YOURS_PREF = "transitionRecipes";

/** The saved recipes in the preference's text; none when it doesn't read. */
export function yoursOf(text: unknown): YoursEntry[] {
  try {
    return YoursSchema.parse(JSON.parse(String(text || "[]")));
  } catch {
    return [];
  }
}

/** A name's kind: `yours-` and its slug. */
export const yoursKind = (name: string) =>
  `yours-${name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "transition"}`;

/** A recipe as one of its styles, with its own controls' settings applied over what the style says. */
export function styled(recipe: Recipe, style?: string, knobs?: Record<string, number>): Recipe {
  const st = style ? recipe.styles?.[style] : undefined;
  const { name: _, ...over } = st ?? { name: "" };
  const out: Recipe = { ...recipe, ...Object.fromEntries(Object.entries(over).filter(([, v]) => v !== undefined)) };
  if (!knobs || !recipe.knobs) return out;
  let passes = out.passes;
  let time = out.time;
  let shader = out.shader;
  for (const k of recipe.knobs) {
    const v = knobs[k.id];
    if (v === undefined || !Number.isFinite(v)) continue;
    const x = Math.min(k.max, Math.max(k.min, v));
    if (k.field === "speed") {
      if (time) time = { ...time, speed: x };
      continue;
    }
    if (k.field === "shader") {
      if (shader && k.param !== undefined) shader = { ...shader, params: put(shader.params, k.param, x) };
      continue;
    }
    passes = passes.map((step) => {
      if (k.primitive && step.primitive !== k.primitive) return step;
      if (k.field === "amount" || k.field === "rate") return { ...step, [k.field]: x };
      if (k.param === undefined) return step;
      return { ...step, params: put(step.params, k.param, x) };
    });
  }
  return { ...out, passes, ...(time ? { time } : {}), ...(shader ? { shader } : {}) };
}

const put = (params: readonly number[] | undefined, i: number, x: number) => {
  const out = [...(params ?? [])];
  while (out.length < i) out.push(0);
  out[i] = x;
  return out;
};

/** What a control shows: the transition's own setting, else what its style sets, else the control's default. */
export function knobValue(recipe: Recipe, k: Knob, style?: string, knobs?: Record<string, number>): number {
  const own = knobs?.[k.id];
  if (own !== undefined) return own;
  const r = styled(recipe, style);
  if (k.field === "speed") return r.time?.speed ?? k.default;
  if (k.field === "shader") return (k.param !== undefined && r.shader?.params?.[k.param]) || k.default;
  const step = r.passes.find((s) => !k.primitive || s.primitive === k.primitive);
  const v = k.field ? step?.[k.field] : k.param !== undefined ? step?.params?.[k.param] : undefined;
  return v ? v : k.default;
}

const WHITE: RGBA = [1, 1, 1, 1];
const BLACK: RGBA = [0, 0, 0, 1];

const one = (primitive: Primitive): PassStep[] => [{ primitive }];

/** The kinds Beacon ships, as recipes; the order is the panel's. */
export const BUILTIN = {
  zoom: { name: "Zoom", title: "Punch in to the cut with a radial blur, landing zoomed", tab: "stylised", seconds: 0.4, combine: "cut", passes: one("zoom"), controls: ["strength"] },
  whip: { name: "Whip", title: "Slide out with motion blur, the next shot sliding in after it", tab: "stylised", seconds: 0.3, combine: "cut", passes: one("whip"), controls: ["strength", "direction"] },
  flash: {
    name: "Flash",
    title: "A burst of white at the cut",
    tab: "stylised",
    seconds: 0.3,
    combine: "cut",
    passes: one("flash"),
    controls: ["strength", "color"],
    color: WHITE,
    styles: {
      white: { name: "White" },
      // Warm light builds over the shot going out, blows out to white on the cut, and clears off the next as a haze.
      warm: {
        name: "Warm Flash",
        title: "Warm light builds into a white flash at the cut",
        seconds: 0.24,
        color: [1, 0.42, 0.16, 1],
        passes: [
          { primitive: "light-leak", envelope: "into", ease: "smooth", amount: 4, seed: 5, params: [1.4, 0.8] },
          // Screened, so a dark next shot is lit too: exposure alone leaves black black, and the flash would vanish.
          { primitive: "light-leak", envelope: "after", ease: "in", amount: 2, seed: 5, params: [1.4, 0.8] },
          { primitive: "exposure", envelope: "peak", ease: "in", amount: 1, params: [4] },
        ],
      },
      // The same warm light, travelling: it crosses the frame from one side to the other, white as it passes the cut.
      sweep: {
        name: "Warm Sweep",
        title: "A warm flash travels across the frame, white as it passes the cut",
        seconds: 0.5,
        color: [1, 0.42, 0.16, 1],
        passes: [
          { primitive: "light-leak", envelope: "peak", ease: "smooth", amount: 2.5, seed: 5, params: [0.7, 3] },
          { primitive: "exposure", envelope: "peak", ease: "in", amount: 0.6, params: [1.5] },
        ],
      },
    },
  },
  shake: { name: "Shake", title: "An impact: the frame jolts at the cut", tab: "stylised", seconds: 0.3, combine: "cut", passes: one("shake"), controls: ["strength"] },
  glitch: { name: "Glitch", title: "Torn bands, split colours and scan lines for a few frames", tab: "stylised", seconds: 0.25, combine: "cut", passes: one("glitch"), controls: ["strength"] },
  blur: { name: "Blur", title: "Out of focus into the cut, back into focus after it", tab: "simple", seconds: 0.4, combine: "cut", passes: one("blur"), controls: ["strength"] },
  dip: { name: "Dip", title: "Down to black and up again", tab: "simple", seconds: 0.6, combine: "cut", passes: one("dip"), controls: ["strength", "color"], color: BLACK },
  crossfade: { name: "Crossfade", title: "The next shot fades in over this one", tab: "simple", seconds: 0.5, combine: "crossfade", passes: [], controls: [] },
  slide: { name: "Slide", title: "The next shot slides in over this one", tab: "simple", seconds: 0.4, combine: "slide", passes: [], controls: ["direction"] },
  push: { name: "Push", title: "The next shot pushes this one out of the frame", tab: "simple", seconds: 0.4, combine: "push", passes: [], controls: ["direction"] },
  wipe: { name: "Wipe", title: "An edge sweeps across, the next shot behind it", tab: "simple", seconds: 0.5, combine: "wipe", passes: [], controls: ["direction"] },
  "glitch-blocks": {
    name: "Blocks",
    title: "The picture breaks into big glitching squares at the cut",
    tab: "stylised",
    seconds: 0.6,
    combine: "cut",
    passes: [
      { primitive: "blocks", ease: "in", rate: 12, params: [0.22] },
      { primitive: "block-shift", rate: 12, params: [0.18, 0.35] },
      { primitive: "rgb-split", rate: 12, amount: 1.6 },
      { primitive: "noise", envelope: "peak", amount: 0.8 },
    ],
    controls: ["strength"],
    knobs: [
      { id: "size", label: "Block Size", min: 0.02, max: 0.5, default: 0.22, primitive: "blocks", param: 0 },
      { id: "speed", label: "Jumps a Second", min: 2, max: 30, default: 12, field: "rate" },
    ],
  },
  vhs: {
    name: "VHS",
    title: "A chewed tape: wavy rows, shifted colours and noise",
    tab: "stylised",
    seconds: 0.7,
    combine: "cut",
    passes: [
      { primitive: "row-wave", rate: 15 },
      { primitive: "strips", rate: 15, amount: 0.6 },
      { primitive: "color-shift", rate: 8, params: [0.35, 1] },
      { primitive: "rgb-split", rate: 15 },
      { primitive: "noise", amount: 1.2 },
    ],
    controls: ["strength"],
    knobs: [
      { id: "wave", label: "Wave", min: 0.005, max: 0.2, default: 0.04, primitive: "row-wave", param: 0 },
      { id: "speed", label: "Jumps a Second", min: 2, max: 30, default: 15, field: "rate" },
    ],
  },
  "rgb-split": {
    name: "RGB Split",
    title: "Colours tear apart sideways into the cut",
    tab: "stylised",
    seconds: 0.4,
    combine: "cut",
    passes: [
      { primitive: "rgb-split", rate: 15, amount: 2.5 },
      { primitive: "strips", rate: 15, amount: 0.9 },
      { primitive: "dir-blur", ease: "in", amount: 0.5 },
    ],
    controls: ["strength", "direction"],
    knobs: [{ id: "width", label: "Split Width", min: 0.005, max: 0.15, default: 0.03, primitive: "rgb-split", param: 0 }],
  },
  "ripped-paper": {
    name: "Ripped Paper",
    title: "The shot tears open in ragged holes, the next one behind it",
    tab: "stylised",
    seconds: 0.8,
    combine: "reveal",
    passes: [{ primitive: "holes", on: "leaving" }],
    controls: ["color", "direction"],
    color: [0.96, 0.95, 0.9, 1],
    styles: {
      holes: { name: "Holes" },
      scraps: { name: "Scraps", passes: [{ primitive: "holes", on: "leaving", params: [6, 0.02] }] },
      big: { name: "Big Tears", passes: [{ primitive: "holes", on: "leaving", params: [1.2, 0.05] }] },
      across: { name: "Torn Across", title: "A ragged tear crosses the shot, the next one behind it", passes: [{ primitive: "tear", on: "leaving" }] },
      rough: { name: "Rough Tear", passes: [{ primitive: "tear", on: "leaving", params: [2.2, 0.05] }] },
      brown: { name: "Brown Paper", color: [0.72, 0.56, 0.38, 1] },
      black: { name: "Black Paper", color: [0.08, 0.08, 0.08, 1] },
    },
    knobs: [
      { id: "size", label: "Hole Size", min: 0.5, max: 8, default: 2.5, primitive: "holes", param: 0 },
      { id: "edge", label: "Paper Edge", min: 0.005, max: 0.1, default: 0.035, primitive: "holes", param: 1 },
    ],
  },
  ink: {
    name: "Ink",
    title: "A wobbly blob of ink spreads from the corner, the next shot inside it",
    tab: "stylised",
    seconds: 0.7,
    combine: "reveal",
    passes: [{ primitive: "blob", on: "leaving", params: [1, 1, 0.45, 0.004] }],
    controls: ["color"],
    color: [1, 1, 1, 1],
    styles: {
      corner: { name: "Corner" },
      centre: { name: "From the Middle", passes: [{ primitive: "blob", on: "leaving", params: [0.5, 0.5, 0.5, 0.004] }] },
      side: { name: "From the Side", passes: [{ primitive: "blob", on: "leaving", params: [-0.15, 0.5, 0.4, 0.004] }] },
      splash: { name: "Splash", passes: [{ primitive: "blob", on: "leaving", params: [0.5, 0.55, 0.9, 0.003, 0, 0, 0.9] }] },
      swirl: { name: "Swirl", passes: [{ primitive: "blob", on: "leaving", params: [0.5, 0.5, 0.55, 0.004, 0, 0.6] }] },
      liquid: { name: "Liquid", title: "A liquid of the colour spreads, the next shot following inside it", seconds: 0.9, passes: [{ primitive: "blob", on: "leaving", params: [1, 1, 0.5, 0.004, 0.35] }] },
      drips: { name: "Drips", title: "Drips run down from the top, the next shot behind them", passes: [{ primitive: "drips", on: "leaving" }] },
      "drips-paint": { name: "Paint Drips", title: "Paint of the colour runs down, the next shot behind it", seconds: 0.9, passes: [{ primitive: "drips", on: "leaving", params: [7, 0.35] }] },
      soft: { name: "Soft Edge", passes: [{ primitive: "blob", on: "leaving", params: [1, 1, 0.35, 0.06] }] },
    },
    knobs: [
      { id: "x", label: "Start Across", min: 0.001, max: 1, default: 1, percent: true, primitive: "blob", param: 0 },
      { id: "y", label: "Start Down", min: 0.001, max: 1, default: 1, percent: true, primitive: "blob", param: 1 },
      { id: "wobble", label: "Wobble", min: 0.01, max: 1.5, default: 0.35, primitive: "blob", param: 2 },
      { id: "softness", label: "Edge Softness", min: 0.001, max: 0.15, default: 0.01, primitive: "blob", param: 3 },
      { id: "drops", label: "Droplets", min: 0.001, max: 1, default: 0.001, percent: true, primitive: "blob", param: 6 },
    ],
  },
  burst: {
    name: "Burst",
    title: "A spiky burst from the middle opens on the next shot",
    tab: "stylised",
    seconds: 0.5,
    combine: "reveal",
    passes: [{ primitive: "spikes", on: "leaving" }, { primitive: "shake", amount: 0.6 }],
    controls: [],
    styles: {
      middle: { name: "From the Middle" },
      corner: { name: "From the Corner", passes: [{ primitive: "spikes", on: "leaving", params: [1, 1, 10] }, { primitive: "shake", amount: 0.6 }] },
      many: { name: "Many Spikes", passes: [{ primitive: "spikes", on: "leaving", params: [0.5, 0.5, 30] }, { primitive: "shake", amount: 0.6 }] },
      calm: { name: "No Shake", passes: [{ primitive: "spikes", on: "leaving" }] },
    },
    knobs: [{ id: "spikes", label: "Spikes", min: 3, max: 40, default: 14, primitive: "spikes", param: 2 }],
  },
  "light-sweep": {
    name: "Light Sweep",
    title: "A band of projector light sweeps across, the next shot behind it",
    tab: "stylised",
    seconds: 0.8,
    combine: "reveal",
    passes: [{ primitive: "light-wipe", on: "leaving" }],
    controls: ["color"],
    color: [0.25, 0.4, 1, 1],
    styles: {
      blue: { name: "Blue Light" },
      white: { name: "White Light", color: [0.9, 0.95, 1, 1] },
      warm: { name: "Warm Light", color: [1, 0.6, 0.25, 1] },
      wide: { name: "Wide Beam", passes: [{ primitive: "light-wipe", on: "leaving", params: [0.1, 0.7] }] },
      steep: { name: "Steep", passes: [{ primitive: "light-wipe", on: "leaving", params: [0.3, 0.35] }] },
    },
    knobs: [
      { id: "angle", label: "Angle", min: 0.001, max: 1, default: 0.1, primitive: "light-wipe", param: 0 },
      { id: "width", label: "Beam Width", min: 0.05, max: 1, default: 0.35, primitive: "light-wipe", param: 1 },
    ],
  },
  liquid: {
    name: "RGB Liquid",
    title: "Wavy bands of bright colour flow over the cut",
    tab: "stylised",
    seconds: 1,
    combine: "cut",
    passes: [{ primitive: "liquid", envelope: "peak", ease: "out", amount: 1.3 }, { primitive: "rgb-split", rate: 15, amount: 0.8 }],
    controls: ["strength"],
    styles: {
      rainbow: { name: "Rainbow" },
      neon: { name: "Fewer Colours", passes: [{ primitive: "liquid", envelope: "peak", ease: "out", amount: 1.3, params: [1, 3] }, { primitive: "rgb-split", rate: 15, amount: 0.8 }] },
      calm: { name: "Calm Waves", passes: [{ primitive: "liquid", envelope: "peak", ease: "out", amount: 1.3, params: [0.45, 6] }] },
      wild: { name: "Wild", passes: [{ primitive: "liquid", envelope: "peak", ease: "out", amount: 1.5, params: [2.2, 6] }, { primitive: "rgb-split", rate: 15, amount: 1.5 }, { primitive: "row-wave", rate: 15, amount: 0.6 }] },
    },
    knobs: [
      { id: "waves", label: "Waviness", min: 0.1, max: 3, default: 1, primitive: "liquid", param: 0 },
      { id: "colours", label: "Colours", min: 2, max: 6, default: 6, primitive: "liquid", param: 1 },
    ],
  },
  splat: {
    name: "Splat",
    title: "Flat shapes splash over the shot and clear off the next",
    tab: "stylised",
    seconds: 0.8,
    combine: "cut",
    passes: [{ primitive: "matte" }],
    controls: ["color"],
    color: [1, 1, 1, 1],
    styles: {
      white: { name: "White" },
      big: { name: "Big Shapes", passes: [{ primitive: "matte", params: [0.7] }] },
      small: { name: "Small Shapes", passes: [{ primitive: "matte", params: [3] }] },
      black: { name: "Black", color: [0.05, 0.05, 0.05, 1] },
      colour: { name: "Bright", color: [1, 0.85, 0.1, 1] },
    },
    knobs: [{ id: "scale", label: "Shape Size", min: 0.3, max: 5, default: 1.5, primitive: "matte", param: 0 }],
  },
  "film-burn": {
    name: "Film Burn",
    title: "A streak of light crosses the frame and burns out at the cut",
    tab: "stylised",
    seconds: 0.9,
    combine: "cut",
    passes: [
      { primitive: "flare", amount: 1.6, params: [0.45, 1.2] },
      { primitive: "exposure", params: [2.2], ease: "in" },
      { primitive: "light-leak", amount: 1.2, seed: 7, params: [0.6, 0.6] },
    ],
    controls: ["strength", "color"],
    color: [1, 0.55, 0.2, 1],
    styles: {
      streak: { name: "Streak" },
      burn: { name: "Burn Out", passes: [{ primitive: "exposure", params: [3.5], ease: "in", amount: 1.4 }, { primitive: "light-leak", amount: 2.5, seed: 11, params: [1.2, 0.6] }, { primitive: "noise", amount: 0.8 }] },
      high: { name: "High Streak", passes: [{ primitive: "flare", amount: 1.6, params: [0.18, 1.6] }, { primitive: "exposure", params: [2], ease: "in" }] },
      red: { name: "Red Burn", color: [1, 0.2, 0.08, 1] },
      sprockets: { name: "Film Strip", passes: [{ primitive: "flare", amount: 1.4, params: [0.5, 1] }, { primitive: "strips", rate: 10, amount: 0.8, params: [12, 0.3] }, { primitive: "light-leak", amount: 1.5, seed: 5, params: [0.7, 0.8] }, { primitive: "noise", amount: 1 }] },
    },
    knobs: [
      { id: "height", label: "Streak Height", min: 0.01, max: 1, default: 0.5, percent: true, primitive: "flare", param: 0 },
      { id: "length", label: "Streak Length", min: 0.2, max: 3, default: 1, primitive: "flare", param: 1 },
    ],
  },
  flicker: {
    name: "Flicker",
    title: "The two shots flicker back and forth at the cut",
    tab: "stylised",
    seconds: 0.5,
    combine: "flicker",
    passes: [{ primitive: "exposure", params: [0.8], rate: 15 }],
    controls: [],
  },
  "whip-pan": {
    name: "Whip Pan",
    title: "A fast pan: the shot smears away and the next one swings in, settling",
    tab: "stylised",
    seconds: 0.6,
    combine: "cut",
    time: { speed: 6, blend: 6 },
    passes: [{ primitive: "dir-blur", ease: "in", amount: 2.2, params: [0.3] }, { primitive: "move", params: [0.15, 0, 0.12], amount: 1 }],
    controls: ["strength", "direction"],
    knobs: [
      { id: "blur", label: "Blur Length", min: 0.02, max: 0.8, default: 0.3, primitive: "dir-blur", param: 0 },
      { id: "speed", label: "Top Speed", min: 2, max: 20, default: 6, field: "speed" },
    ],
  },
  "speed-ramp": {
    name: "Speed Ramp",
    title: "Speeds up hard into the cut and slows down after it, blurred at speed: best on footage that moves",
    tab: "stylised",
    seconds: 0.8,
    combine: "cut",
    time: { speed: 10, blend: 6 },
    passes: [{ primitive: "radial-blur", ease: "in", amount: 0.5 }],
    controls: ["strength"],
    knobs: [
      { id: "speed", label: "Top Speed", min: 2, max: 30, default: 10, field: "speed" },
      { id: "blur", label: "Zoom Blur", min: 0.01, max: 1, default: 0.25, primitive: "radial-blur", param: 0 },
    ],
  },
  "light-leak": {
    name: "Light Leak",
    title: "Warm film light washes over the cut",
    tab: "stylised",
    seconds: 0.8,
    combine: "cut",
    passes: [
      { primitive: "exposure", params: [2.5], envelope: "peak", ease: "in" },
      { primitive: "light-leak", amount: 3, seed: 3, params: [1.1, 0.9] },
      { primitive: "strips", rate: 12, amount: 0.4 },
    ],
    controls: ["strength", "color"],
    color: [1, 0.45, 0.1, 1],
    styles: {
      warm: { name: "Warm" },
      soft: { name: "Soft", passes: [{ primitive: "light-leak", amount: 2, seed: 3, params: [1.4, 0.5] }, { primitive: "exposure", params: [1], amount: 0.6 }] },
      red: { name: "Red", color: [1, 0.15, 0.1, 1] },
      cool: { name: "Cool", color: [0.3, 0.55, 1, 1] },
      flicker: { name: "Flickering", passes: [{ primitive: "exposure", params: [2.5], envelope: "peak", ease: "in", rate: 10 }, { primitive: "light-leak", amount: 3, seed: 3, rate: 6, params: [1.1, 0.9] }, { primitive: "strips", rate: 12, amount: 0.4 }] },
      bloom: { name: "White Out", color: [1, 0.92, 0.8, 1], passes: [{ primitive: "exposure", params: [4], envelope: "peak", ease: "in" }, { primitive: "light-leak", amount: 2, seed: 9, params: [1.5, 0.4] }] },
    },
    knobs: [
      { id: "size", label: "Size", min: 0.2, max: 2, default: 0.8, primitive: "light-leak", param: 0 },
      { id: "drift", label: "Drift", min: 0.01, max: 2, default: 0.5, primitive: "light-leak", param: 1 },
    ],
  },
  cube: {
    name: "Cube",
    title: "The two shots are faces of a box turning a quarter turn",
    tab: "simple",
    seconds: 0.8,
    combine: "shader",
    shader: { id: "cube" },
    passes: [],
    controls: [],
    styles: {
      outside: { name: "Outside" },
      flat: { name: "No Floor", shader: { id: "cube", params: [0.7, 0.3, 0.001, 3, 0.5] } },
      inside: { name: "Inside", title: "Inside a cube, the view turns from one wall to the next", shader: { id: "inside-cube" }, controls: ["direction", "color"], color: [0.09, 0.09, 0.1, 1] },
    },
    knobs: [
      { id: "perspective", label: "Perspective", min: 0.05, max: 1, default: 0.7, field: "shader", param: 0 },
      { id: "reflection", label: "Reflection", min: 0.001, max: 1, default: 0.4, percent: true, field: "shader", param: 2 },
    ],
  },
  "page-curl": { name: "Page Curl", title: "The shot curls away like a page, the next one under it", tab: "simple", seconds: 1, combine: "shader", shader: { id: "page-curl" }, passes: [], controls: [] },
  doorway: {
    name: "Doorway",
    title: "The shot opens like double doors, the next coming forward from behind",
    tab: "simple",
    seconds: 1,
    combine: "shader",
    shader: { id: "doorway" },
    passes: [],
    controls: [],
    styles: { doors: { name: "Doors" }, swap: { name: "Swap", title: "The two shots swap places in 3D", shader: { id: "swap" } } },
    knobs: [{ id: "reflection", label: "Reflection", min: 0.001, max: 1, default: 0.4, percent: true, field: "shader", param: 0 }],
  },
  iris: {
    name: "Iris",
    title: "A soft circle opens on the next shot",
    tab: "simple",
    seconds: 0.6,
    combine: "shader",
    shader: { id: "circle-open" },
    passes: [],
    controls: [],
    styles: { open: { name: "Open" }, close: { name: "Close", title: "A soft circle closes on the next shot", shader: { id: "circle-open", params: [0.3, 1] } } },
    knobs: [{ id: "softness", label: "Edge Softness", min: 0.01, max: 1, default: 0.3, field: "shader", param: 0 }],
  },
  ripple: {
    name: "Ripple",
    title: "Ripples spread from the middle as the shots crossfade",
    tab: "stylised",
    seconds: 1,
    combine: "shader",
    shader: { id: "ripple" },
    passes: [],
    controls: [],
    styles: { ripple: { name: "Ripple" }, drop: { name: "Water Drop", title: "A drop falls in like still water, the next shot inside the ripple", seconds: 1.2, shader: { id: "water-drop" } } },
  },
  swirl: {
    name: "Swirl",
    title: "The shot twists into a swirl and untwists as the next",
    tab: "stylised",
    seconds: 0.9,
    combine: "shader",
    shader: { id: "swirl" },
    passes: [],
    controls: [],
    styles: { left: { name: "Anticlockwise" }, right: { name: "Clockwise", shader: { id: "swirl", params: [-1] } }, tight: { name: "Tight", shader: { id: "swirl", params: [2, 0.5] } } },
    knobs: [{ id: "turns", label: "Turns", min: -3, max: 3, default: 1, field: "shader", param: 0 }],
  },
  warp: {
    name: "Warp",
    title: "A wipe along the direction with a warped, smeared edge",
    tab: "stylised",
    seconds: 0.7,
    combine: "shader",
    shader: { id: "directional-warp" },
    passes: [],
    controls: ["direction"],
    styles: {
      wipe: { name: "Warp Wipe" },
      sweep: { name: "Zoom Sweep", title: "The shot zooms in as the next zooms out into place, sweeping across", shader: { id: "cross-warp" }, controls: [] },
      morph: { name: "Morph", title: "A crossfade in which each shot is pushed about by the other's colours", shader: { id: "morph" }, controls: [] },
      dreamy: { name: "Dreamy", title: "A crossfade with a gentle wave", shader: { id: "dreamy" }, controls: [] },
    },
  },
  pixelize: {
    name: "Pixelize",
    title: "Both shots break into squares, crossfade, then sharpen",
    tab: "stylised",
    seconds: 0.8,
    combine: "shader",
    shader: { id: "pixelize" },
    passes: [],
    controls: [],
    styles: {
      squares: { name: "Squares" },
      hexagons: { name: "Hexagons", shader: { id: "hexagonalize" } },
      mosaic: { name: "Mosaic", title: "The view pans over a mosaic of turned tiles and settles on the next shot", seconds: 1.2, shader: { id: "mosaic" } },
    },
  },
  "cross-zoom": {
    name: "Cross Zoom",
    title: "A crossfade through a strong zoom blur",
    tab: "stylised",
    seconds: 0.7,
    combine: "shader",
    shader: { id: "cross-zoom" },
    passes: [],
    controls: [],
    styles: { blur: { name: "Zoom Blur" }, circles: { name: "Circles", title: "Rings of the shot zoom at different speeds before the next shows", shader: { id: "zoom-in-circles" } } },
    knobs: [{ id: "blur", label: "Blur", min: 0.05, max: 1, default: 0.4, field: "shader", param: 0 }],
  },
  grid: {
    name: "Grid",
    title: "The shot splits into cards that turn over one after another, the next on their backs",
    tab: "stylised",
    seconds: 1.2,
    combine: "shader",
    shader: { id: "grid-flip" },
    passes: [],
    controls: ["color"],
    color: [0, 0, 0, 1],
    styles: {
      flip: { name: "Card Flip" },
      slices: { name: "Slices", title: "The next shot shows through slices that widen", seconds: 0.7, shader: { id: "window-slices" }, controls: [] },
      dots: { name: "Polka Dots", title: "The next shot shows through growing dots", seconds: 0.8, shader: { id: "polka-dots" }, controls: [] },
    },
    knobs: [
      { id: "columns", label: "Columns", min: 1, max: 12, default: 4, field: "shader", param: 0 },
      { id: "rows", label: "Rows", min: 1, max: 12, default: 4, field: "shader", param: 1 },
    ],
  },
  "ink-bloom": {
    name: "Ink Bloom",
    title: "Filmed ink blooming from the middle, the next shot where it spreads",
    tab: "stylised",
    seconds: 2,
    combine: "reveal",
    passes: [],
    controls: [],
    overlay: { pack: "ink-bloom", mode: "matte", at: 4.6, speed: 3.6, invert: true },
  },
  "paper-rip": {
    name: "Paper Rip",
    title: "Filmed paper ripping open on the next shot",
    tab: "stylised",
    seconds: 2,
    combine: "reveal",
    passes: [],
    controls: [],
    overlay: { pack: "paper-rip", mode: "matte", at: 4.6, speed: 1.8, invert: true },
  },
  "tv-off": {
    name: "TV Off",
    title: "The shot collapses to a glowing line and a dot like an old TV, the next powering on",
    tab: "stylised",
    seconds: 0.9,
    combine: "shader",
    shader: { id: "tv-off" },
    passes: [],
    controls: ["color"],
    color: [0, 0, 0, 1],
    knobs: [{ id: "glow", label: "Glow", min: 0.05, max: 2, default: 1, field: "shader", param: 0 }],
  },
} as const satisfies Record<string, Recipe>;

export type BuiltinKind = keyof typeof BUILTIN;

/**
 * Where a speed-ramped side's clock is at `t` (seconds), its half of the transition starting at `h0` and `half`
 * seconds long, `top` times faster at the cut: the clip going out speeds up late and hard (a cube), the one coming in
 * slows down more gently (a square), as speed-ramp templates do. Returns the time shown and the speed there.
 */
export function ramped(edge: "start" | "end", t: number, h0: number, half: number, top: number): { time: number; speed: number } {
  const u = Math.min(1, Math.max(0, (t - h0) / half));
  if (edge === "end") return { time: h0 + half * (u + ((top - 1) * u ** 4) / 4), speed: 1 + (top - 1) * u ** 3 };
  const v = 1 - u;
  return { time: h0 + half - half * (v + ((top - 1) * v ** 3) / 3), speed: 1 + (top - 1) * v ** 2 };
}

const eased = (x: number, ease: Ease = "smooth") =>
  ease === "linear" ? x : ease === "in" ? x * x : ease === "out" ? 1 - (1 - x) * (1 - x) : x * x * (3 - 2 * x);

/** The two-picture shader's pass at one moment (its `with`, the side coming in, is added by whoever draws it). */
export function shaderPass(shader: ShaderUse, at: PassInput): PassUse {
  return { pass: `transition-gl-${shader.id}`, params: [at.p, at.strength, at.dx, at.dy, ...at.color, 0, -1, 0, ...(shader.params ?? [])] };
}

/** A pass's envelope at `p`, 0–1. */
export function envelope(shape: Envelope = "peak", p: number, ease?: Ease): number {
  const x = Math.min(1, Math.max(0, p));
  const raw =
    shape === "peak" ? 1 - Math.abs(x * 2 - 1) : shape === "into" ? (x < 0.5 ? x * 2 : 0) : shape === "after" ? (x >= 0.5 ? 2 - x * 2 : 0) : shape === "rise" ? x : shape === "fall" ? 1 - x : 1;
  return eased(raw, ease);
}

export interface PassInput {
  /** 0 → 1 across the transition, the cut at 0.5. */
  p: number;
  /** Seconds since the transition began (for jumps per second). */
  seconds: number;
  strength: number;
  /** Where it moves, as the shaders take it. */
  dx: number;
  dy: number;
  color: RGBA;
  /** The recipe's overlay video at this frame, laid over the canvas; none when it isn't playing. */
  overlay?: VisualLayer;
}

/**
 * The render passes a recipe runs at one moment. Params: p, strength × amount, direction x and y, colour (straight),
 * then the envelope's value, the jump's number, the seed, then the primitive's own settings.
 */
export function recipePasses(recipe: Recipe, at: PassInput, on: "picture" | "leaving" = "picture"): PassUse[] {
  const o = recipe.overlay;
  const overlay: PassUse[] =
    o && at.overlay && (o.mode === "matte") === (on === "leaving")
      ? [{ pass: "transition-overlay", params: [at.p, o.amount ?? 1, at.dx, at.dy, ...at.color, 0, -1, 0, ["screen", "alpha", "matte"].indexOf(o.mode), o.invert ? 1 : 0, o.channel === "alpha" ? 1 : 0], with: at.overlay }]
      : [];
  return [...recipe.passes.filter((s) => (s.on ?? "picture") === on).map((s) => {
    const jump = s.rate ? Math.floor(at.seconds * s.rate) : -1;
    return {
      pass: `transition-${s.primitive}`,
      params: [at.p, at.strength * (s.amount ?? 1), at.dx, at.dy, ...at.color, envelope(s.envelope, at.p, s.ease) * at.strength * (s.amount ?? 1), jump, s.seed ?? 0, ...(s.params ?? [])],
    };
  }), ...overlay];
}
