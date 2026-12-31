import { z } from "zod";
import { defineAction, defineFeature, selectedClips } from "@beacon/model";

/** Camtasia's Add Color Label colours. */
export const LABEL_COLORS = ["red", "purple", "blue", "green", "yellow", "orange"] as const;

/**
 * A colour label marking a clip apart from others of its kind (other formatting, another place): drawn as a
 * stripe along the top of its timeline bar, so the bar keeps its kind's colour. And a name of the clip's own, shown
 * there in place of its media's. Editing only; nothing renders.
 */
export const labels = defineFeature({
  id: "labels",
  version: 2,
  // v2 adds `name`: nothing to change in a document, but an older Beacon must refuse one with it.
  migrations: [{ version: 2, migrate: (doc) => doc }],
  props: [
    {
      id: "label",
      description: `A colour label on the timeline, to tell the clip apart from others of its kind: ${LABEL_COLORS.join(", ")}, or null for none`,
      traits: ["visual", "audio", "caption"],
      schema: z.strictObject({ color: z.enum(LABEL_COLORS).nullable() }),
      defaults: () => ({ color: null }),
    },
    {
      id: "name",
      description: "The clip's own name on the timeline (Rename…), in place of its media's; empty for the usual one. The media keeps its name",
      traits: ["visual", "audio", "caption"],
      schema: z.strictObject({ text: z.string().max(200) }),
      defaults: () => ({ text: "" }),
      // Whose clip it is, not how it looks: Copy Properties leaves it out.
      identity: true,
    },
  ],
  actions: [
    defineAction({
      id: "edit.label",
      duplicates: "clip.set",
      description: `Give the selected clips a colour label (Add Color Label): ${LABEL_COLORS.join(", ")}, or null to remove it`,
      args: z.strictObject({ color: z.enum(LABEL_COLORS).nullable() }),
      resolve: ({ color }, ctx) => {
        const clips = selectedClips(ctx).map((c) => c.id);
        if (!clips.length) throw new Error("select clips first");
        return { label: color ? "Add Color Label" : "Remove Color Label", steps: [{ command: "clip.set", args: { clips, props: { label: { color } } } }] };
      },
    }),
  ],
});
