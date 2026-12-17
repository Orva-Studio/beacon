/**
 * The messages between Beacon's read-only timeline (review/view.tsx, in an iframe) and the Beacon Cloud page around
 * it, each under this key so other messages are told apart. Times are timeline seconds.
 */
export const REVIEW = "beaconReview";

/** A comment as Beacon Cloud keeps it. */
export interface CloudComment {
  id: string;
  time: number;
  end?: number;
  text: string;
  resolved?: boolean;
}

/** From the page around it. */
export type ToPage =
  | { type: "load"; name: string; project: import("@beacon/model").Project; comments: CloudComment[] }
  | { type: "comments"; comments: CloudComment[] }
  | { type: "time"; time: number }
  /** Its sound, by asset and audio stream: a peak every 10 ms, 0-255. */
  | { type: "waveforms"; waveforms: Record<string, Record<number, number[]>> }
  /** Sections marked to be cut, shaded across the tracks as Remove Silences shades its own; sent once, cuts can be made. */
  | { type: "cuts"; cuts: { start: number; end: number }[] }
  /** Layers marked hidden or muted on the page, by track id, shown so until the next version is made (as it will be). */
  | { type: "layers"; layers: Record<string, { hidden?: boolean; muted?: boolean }> }
  /** Esc pressed on the page around it: the timeline lets go of its range and selection too. */
  | { type: "escape" };

/** To the page around it. */
export type FromPage =
  | { type: "ready" }
  | { type: "seek"; time: number }
  | { type: "play" }
  | { type: "pause" }
  /** The in/out range, as it changes: none when it is cleared. */
  | { type: "range"; range?: { start: number; end: number } }
  /** ⌫ with an in/out range: that section cut, or with a shaded one clicked, put back. */
  | { type: "cut"; start: number; end: number }
  | { type: "uncut"; index: number }
  /** The one clip picked on the timeline, for the page to say what it is; none when it is let go or more are picked. */
  | { type: "pick"; clip?: string }
  /** A layer's eye or speaker clicked where changes can be made: the page marks it to be hidden or muted. */
  | { type: "layer"; track: string; hidden?: boolean; muted?: boolean }
  /** ⌘Z and ⇧⌘Z, for the page's list of cuts. */
  | { type: "undo" }
  | { type: "redo" }
  | { type: "comment.add"; time: number; end?: number; text: string }
  | { type: "comment.set"; id: string; text?: string; time?: number; end?: number | null }
  | { type: "comment.remove"; id: string }
  /** A review key pressed in the timeline (Space, J/K/L, arrows, I/O, C, Esc), for the page's player. */
  | { type: "key"; key: string; shift: boolean };
