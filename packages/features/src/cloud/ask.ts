import { call, needCredential, type Secrets } from "./auth";

/** Beacon Cloud, as an AI worker, a motion graphic's maker and the author of its changes. */
export const CLOUD = "beacon-cloud";

export interface CloudAnswer {
  message: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments?: string } }[] };
  /** What it was charged. */
  credits: number;
}

/**
 * One request to Beacon Cloud's model, on the user's credits (`POST /mcp/app/ai`, a chat request without its model):
 * an edit's (`ask`) or a motion graphic's. Charged by what it used; one that fails costs nothing.
 */
export async function askCloud(secrets: Secrets, what: "ask" | "motion", body: object): Promise<CloudAnswer> {
  const c = await needCredential(secrets);
  if (!c.signedIn) throw new Error("sign in to Beacon Cloud in Settings › AI for this (an access token can't use it)");
  // Bun gives up on an answer after five minutes; a long video's or a motion graphic's can take longer.
  return call<CloudAnswer>(c, "/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ for: what, ...body }), timeout: false } as RequestInit);
}
