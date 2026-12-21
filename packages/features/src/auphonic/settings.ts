import { z } from "zod";

/** The built-in choice beside the account's presets: cleaned with the panel's own settings, so no preset is needed. */
export const VOICE = "voice";

export const NOISE = ["off", "light", "medium", "strong", "full"] as const;
/** Decibels taken off the noise. (Its docs have a `deverbamount` too, but its live list of settings doesn't.) */
const NOISE_DB = { light: 6, medium: 12, strong: 24, full: 100 } as const;

export const LOUDNESS = ["youtube", "podcast", "same"] as const;
const LUFS = { youtube: -14, podcast: -16 } as const;

export const CleanSettingsSchema = z.strictObject({
  noise: z.enum(NOISE).default("medium").describe("How much background noise is taken out"),
  level: z.int().min(0).max(100).multipleOf(10).default(100).describe("How strongly quiet and loud speech is evened out, in percent; 0 is off"),
  loudness: z.enum(LOUDNESS).default("youtube").describe("youtube (-14 LUFS), podcast (-16), or same: left as it is"),
});
export type CleanSettings = z.infer<typeof CleanSettingsSchema>;
export const VOICE_SETTINGS: CleanSettings = CleanSettingsSchema.parse({});

/** The settings as Auphonic's API takes them (`/api/info/algorithms.json`). Nothing is ever cut: the result must stay in step. */
export function algorithms({ noise, level, loudness }: CleanSettings) {
  return {
    filtering: true,
    denoise: noise !== "off",
    // Speech and music kept, the rest removed.
    ...(noise === "off" ? {} : { denoisemethod: "dynamic", denoiseamount: NOISE_DB[noise] }),
    leveler: level > 0,
    ...(level > 0 ? { levelerstrength: level } : {}),
    normloudness: loudness !== "same",
    ...(loudness === "same" ? {} : { loudnesstarget: LUFS[loudness] }),
    silence_cutter: false,
    filler_cutter: false,
    cough_cutter: false,
    music_cutter: false,
  };
}
