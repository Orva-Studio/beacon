import type { PanelItem } from "./drop";
import type { Init } from "./rpc";
import { replica } from "./store";
import { isPanelEffect } from "@beacon/model";

/** A panel item with its tooltip, its tile's picture (`art/<art>.webp`) and what its uses are counted as (`LocalCore.recentItems`). */
export type Item = PanelItem & { title: string; art?: string; item: string };

/** The features' items of one panel (`annotation:`, `visual:` or `audio:`), its tile's picture named after what follows. */
function featureItems(init: Init | undefined, panel: "annotation" | "visual" | "audio" | "transition"): Item[] {
  return (init?.panelItems ?? [])
    .filter((it) => it.id.startsWith(`${panel}:`))
    .map((it) => ({
      label: it.label,
      title: it.title,
      art: it.id.slice(panel.length + 1),
      item: it.id,
      command: it.command,
      args: it.args,
      traits: it.traits ?? [],
      ...(panel === "transition" ? { cut: { seconds: it.seconds ?? 0.4 } } : it.seconds ? { media: { seconds: it.seconds } } : {}),
    }));
}

/** The Annotations panel: presets of `edit.addAnnotation`, so agents add the same ones. */
export const annotations = (init: Init | undefined) => featureItems(init, "annotation");

/** Clean Audio's panel item: an AI tool, so not listed with the audio effects. */
const CLEAN = "audio:auphonic";

export const audioEffects = (init: Init | undefined) => featureItems(init, "audio").filter((it) => it.item !== CLEAN);

/** The Transitions panel: dropped on a clip's edge (that clip only), or over the whole picture at a cut. */
export const transitions = (init: Init | undefined) => featureItems(init, "transition");

/** The Visual Effects panel: the effects for what is seen (the cursor's are on the Cursor tab, the audio's in Audio Effects), and Clip Speed. */
export const visualEffects = (init: Init | undefined): Item[] => [
  ...(init?.effects ?? [])
    .filter((e) => isPanelEffect(e.traits) && !e.hidden)
    .map((e) => ({ label: e.title, title: e.description, art: e.id, item: `effect:${e.id}`, command: "edit.addEffect", args: { type: e.id }, traits: e.traits })),
  ...featureItems(init, "visual"),
];

/** Every item of the Annotations, Visual Effects and Audio Effects panels, with its panel's name. */
export const allItems = (init: Init | undefined): (Item & { group: string })[] => [
  ...annotations(init).map((it) => ({ ...it, group: "Annotation" })),
  ...visualEffects(init).map((it) => ({ ...it, group: "Visual Effect" })),
  ...transitions(init).map((it) => ({ ...it, group: "Transition" })),
  ...audioEffects(init).map((it) => ({ ...it, group: "Audio Effect" })),
];

/** The items by use (`recent`, most first), then the rest as they were. */
export function inUseOrder<T extends { item: string }>(items: T[], recent: string[]): T[] {
  const rank = new Map(recent.map((id, i) => [id, i]));
  return [...items].sort((a, b) => (rank.get(a.item) ?? recent.length) - (rank.get(b.item) ?? recent.length));
}

interface AiHost {
  run(command: string, args?: unknown): void;
}

/** The AI panel's tools: each reviews on the timeline (opening its review in the properties panel), then applies. */
/**
 * `online`: it always needs the internet (it calls a cloud service), whichever transcriber is chosen. `transcript:
 * false`: it works without one (a prompt can be typed), so a transcriber that can't run offline doesn't stop it.
 * `item`: what its uses are counted as, when not `ai:<id>`.
 */
export const AI_TOOLS: { id: string; label: string; title: string; art: string; online?: boolean; transcript?: false; item?: string; start: (host: AiHost) => void }[] = [
  { id: "silences", label: "Remove Silences", title: "Shorten pauses in speech", art: "remove-silences", start: (host) => review(host, "silences.review") },
  { id: "retakes", label: "Remove Retakes", title: "Keep the best take of each repeated line", art: "remove-retakes", start: (host) => review(host, "retakes.review") },
  {
    id: "clean",
    label: "Clean Audio",
    title: "Remove noise and even out your voice, online",
    art: "auphonic",
    online: true,
    transcript: false,
    item: CLEAN,
    start: (host) => review(host, "auphonic.review"),
  },
  {
    id: "broll",
    label: "B-roll",
    title: "AI footage of what's said here. Replicate account",
    art: "b-roll",
    transcript: false,
    // Prompt from Auto: its prompt written as soon as it is added (a clip added where nothing is said says so).
    start: (host) => {
      review(host, "broll.add");
      host.run("broll.plan", {});
    },
  },
  {
    id: "angles",
    label: "Camera Angle",
    title: "A cutaway of you from another angle. Replicate account",
    art: "remove-background",
    online: true,
    transcript: false,
    start: (host) => review(host, "angles.add"),
  },
  {
    id: "motion",
    label: "Motion Graphics",
    title: "A title, name, number or list from what's said here",
    art: "text",
    transcript: false,
    // Only the placeholder: no AI until Make (or Write) is pressed, so a look at the styles costs nothing (the user,
    // 2026-12-22). Make goes from what is said under it when Auto's prompt isn't written.
    start: (host) => review(host, "motion.add"),
  },
  {
    id: "music",
    label: "Music",
    title: "Music and sound effects. Epidemic Sound subscription",
    art: "music",
    online: true,
    transcript: false,
    start: (host) => review(host, "music.review"),
  },
  {
    id: "captions",
    label: "Captions",
    title: "Word-by-word captions from the transcript",
    art: "captions",
    start: () => replica.pendCaptions(true),
  },
];

/** What a tool's uses are counted as. */
export const toolItem = (t: { id: string; item?: string }) => t.item ?? `ai:${t.id}`;

function review(host: AiHost, command: string) {
  // One already open behind the AI panel comes back to the front.
  replica.askAi(undefined);
  host.run(command, {});
  host.run("panel.show", { properties: true });
}
