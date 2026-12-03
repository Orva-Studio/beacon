import { z } from "zod";
import type { PassUse, RGBA } from "@beacon/model";

/**
 * A transition is a recipe (Phase 16c): how the picture before the cut meets the one after it (`combine`), then
 * passes run over the result, each a primitive shader driven by an envelope over the transition's progress. The
 * built-in kinds are recipes too; recipes saved by the user or an agent are copied into each transition using them.
 */

/**
 * How the two sides meet: a cut at the middle (each half processed on its own), or both drawn together; `reveal`
 * draws the picture coming in under the one going out, for `leaving` passes (masks) to cut away; `flicker` jumps
 * between the two around the cut.
 */
export const COMBINES = ["cut", "crossfade", "slide", "push", "wipe", "reveal", "flicker"] as const;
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
  flash: { about: "A burst of the colour at the cut (its own shape)", params: [] },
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
  blob: { about: "Mask (on: leaving, with reveal): a wobbly shape grows from a point, as ink or liquid", params: ["point x, 0–1 (1)", "point y (1)", "wobble (0.35)", "softness (0.01)"] },
  spikes: { about: "Mask (on: leaving, with reveal): a burst of spikes grows from a point", params: ["point x, 0–1 (0.5)", "point y (0.5)", "spikes (14)"] },
  "light-wipe": { about: "Mask (on: leaving, with reveal): a soft band of light in the colour sweeps across", params: ["angle in turns (0.1)", "band width (0.35)"] },
  liquid: { about: "Wavy bands of pure colour flow over the picture, covering it at the cut", params: ["waviness (1)", "colours, 2–6 (6)"] },
  matte: { about: "Flat shapes in the colour (a grey under them) cover the picture by the cut and clear after it", params: ["shape scale (1.5)"] },
  flare: { about: "A long streak of light in the colour crossing the frame, a burst at the cut", params: ["height, 0–1 (0.5)", "length (1)"] },
} as const satisfies Record<string, { about: string; params: readonly string[] }>;
export type Primitive = keyof typeof PRIMITIVE_INFO;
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

export const RecipeSchema = z.strictObject({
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
  passes: z.array(PassStepSchema).max(8),
  /** The controls it answers to, beside its length. */
  controls: z.array(z.enum(["strength", "direction", "color"])),
  /** Its colour to start with (a flash's white, a dip's black). */
  color: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
});
export type Recipe = z.infer<typeof RecipeSchema>;

const WHITE: RGBA = [1, 1, 1, 1];
const BLACK: RGBA = [0, 0, 0, 1];

const one = (primitive: Primitive): PassStep[] => [{ primitive }];

/** The kinds Beacon ships, as recipes; the order is the panel's. */
export const BUILTIN = {
  zoom: { name: "Zoom", title: "Punch in to the cut with a radial blur, landing zoomed", tab: "stylised", seconds: 0.4, combine: "cut", passes: one("zoom"), controls: ["strength"] },
  whip: { name: "Whip", title: "Slide out with motion blur, the next shot sliding in after it", tab: "stylised", seconds: 0.3, combine: "cut", passes: one("whip"), controls: ["strength", "direction"] },
  flash: { name: "Flash", title: "A burst of white at the cut", tab: "stylised", seconds: 0.3, combine: "cut", passes: one("flash"), controls: ["strength", "color"], color: WHITE },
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
  },
  "ripped-paper": {
    name: "Ripped Paper",
    title: "The shot tears open in ragged holes, the next one behind it",
    tab: "stylised",
    seconds: 0.8,
    combine: "reveal",
    passes: [{ primitive: "holes", on: "leaving" }],
    controls: ["color"],
    color: [0.96, 0.95, 0.9, 1],
  },
  ink: {
    name: "Ink",
    title: "A wobbly blob of ink spreads from the corner, the next shot inside it",
    tab: "stylised",
    seconds: 0.7,
    combine: "reveal",
    passes: [{ primitive: "blob", on: "leaving", params: [1, 1, 0.45, 0.004] }],
    controls: [],
  },
  burst: {
    name: "Burst",
    title: "A spiky burst from the middle opens on the next shot",
    tab: "stylised",
    seconds: 0.5,
    combine: "reveal",
    passes: [{ primitive: "spikes", on: "leaving" }, { primitive: "shake", amount: 0.6 }],
    controls: [],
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
  },
  liquid: {
    name: "RGB Liquid",
    title: "Wavy bands of bright colour flow over the cut",
    tab: "stylised",
    seconds: 1,
    combine: "cut",
    passes: [{ primitive: "liquid", envelope: "peak", ease: "out", amount: 1.3 }, { primitive: "rgb-split", rate: 15, amount: 0.8 }],
    controls: ["strength"],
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
}

/**
 * The render passes a recipe runs at one moment. Params: p, strength × amount, direction x and y, colour (straight),
 * then the envelope's value, the jump's number, the seed, then the primitive's own settings.
 */
export function recipePasses(recipe: Recipe, at: PassInput, on: "picture" | "leaving" = "picture"): PassUse[] {
  return recipe.passes.filter((s) => (s.on ?? "picture") === on).map((s) => {
    const jump = s.rate ? Math.floor(at.seconds * s.rate) : -1;
    return {
      pass: `transition-${s.primitive}`,
      params: [at.p, at.strength * (s.amount ?? 1), at.dx, at.dy, ...at.color, envelope(s.envelope, at.p, s.ease) * at.strength * (s.amount ?? 1), jump, s.seed ?? 0, ...(s.params ?? [])],
    };
  });
}
