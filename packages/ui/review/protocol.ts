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
  | { type: "time"; time: number };

/** To the page around it. */
export type FromPage =
  | { type: "ready" }
  | { type: "seek"; time: number }
  | { type: "play" }
  | { type: "pause" }
  | { type: "comment.add"; time: number; end?: number; text: string }
  | { type: "comment.set"; id: string; text?: string; time?: number; end?: number | null }
  | { type: "comment.remove"; id: string };
