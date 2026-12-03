import { z } from "zod";
import type { PassUse, RGBA } from "@beacon/model";

/**
 * A transition is a recipe (Phase 16c): how the picture before the cut meets the one after it (`combine`), then
 * passes run over the result, each a primitive shader driven by an envelope over the transition's progress. The
 * built-in kinds are recipes too; recipes saved by the user or an agent are copied into each transition using them.
 */

/** How the two sides meet: a cut at the middle (each half processed on its own), or both drawn together. */
export const COMBINES = ["cut", "crossfade", "slide", "push", "wipe"] as const;
export type Combine = (typeof COMBINES)[number];

/** The shape of a pass's strength over the transition, `p` 0 → 1 with the cut at 0.5. */
export const ENVELOPES = ["peak", "into", "after", "rise", "fall", "constant"] as const;
export type Envelope = (typeof ENVELOPES)[number];

export const EASES = ["linear", "smooth", "in", "out"] as const;
export type Ease = (typeof EASES)[number];

/**
 * The primitive shaders a pass can run, by id (the render pass `transition-<id>`). The first seven are the original
 * kinds' shaders, which work out their own shape from `p`; the rest read the envelope's value.
 */
export const PRIMITIVES = ["zoom", "whip", "flash", "shake", "glitch", "blur", "dip"] as const;
export type Primitive = (typeof PRIMITIVES)[number];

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
} as const satisfies Record<string, Recipe>;

export type BuiltinKind = keyof typeof BUILTIN;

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
export function recipePasses(recipe: Recipe, at: PassInput): PassUse[] {
  return recipe.passes.map((s) => {
    const jump = s.rate ? Math.floor(at.seconds * s.rate) : -1;
    return {
      pass: `transition-${s.primitive}`,
      params: [at.p, at.strength * (s.amount ?? 1), at.dx, at.dy, ...at.color, envelope(s.envelope, at.p, s.ease) * at.strength * (s.amount ?? 1), jump, s.seed ?? 0, ...(s.params ?? [])],
    };
  });
}
