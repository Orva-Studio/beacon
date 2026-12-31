// Usage reports to Better Stack Logs: each finished day's counts of what was used, by command id, the user's and
// agents' apart. Nothing else leaves: no names, paths, prompts or text (core keeps only ids). Release builds only,
// unless turned off in Settings › General or on the first-run notice; nothing is sent until a source is set below.
import type { UsageDay } from "@beacon/core";

/** Better Stack Logs' source for usage: its ingesting host and token (BEACON_USAGE_URL and BEACON_USAGE_TOKEN to try another). */
export const USAGE_SOURCE = {
  url: process.env.BEACON_USAGE_URL ?? "",
  token: process.env.BEACON_USAGE_TOKEN ?? "",
};

export interface UsageContext {
  version: string;
  channel: string;
  macos: string;
  arch: string;
}

/** One day's report: the counts, and the app's version, channel, macOS and chip. */
export function usageEvent(day: UsageDay, ctx: UsageContext): Record<string, unknown> {
  return {
    dt: `${day.day}T12:00:00Z`,
    message: "usage",
    day: day.day,
    version: ctx.version,
    channel: ctx.channel,
    macos: ctx.macos,
    arch: ctx.arch,
    clicks: day.clicks,
    agents: day.agents,
    apps: day.apps,
  };
}

/**
 * Sends the finished days, oldest first, each removed once Better Stack has it; stops at the first that can't go
 * (offline: tried again next time). Nothing when there's no source. Resolves to how many were sent.
 */
export async function sendUsage(opts: {
  days: UsageDay[];
  context: UsageContext;
  sent(day: string): void;
  source?: { url: string; token: string };
  send?: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;
}): Promise<number> {
  const source = opts.source ?? USAGE_SOURCE;
  if (!source.url || !source.token) return 0;
  const send = opts.send ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }));
  let n = 0;
  for (const day of opts.days) {
    try {
      const r = await send(source.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${source.token}` },
        body: JSON.stringify(usageEvent(day, opts.context)),
      });
      if (!r.ok) break;
      opts.sent(day.day);
      n++;
    } catch {
      break;
    }
  }
  return n;
}
