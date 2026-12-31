import { expect, test } from "bun:test";
import { sendUsage, usageEvent } from "../src/bun/usage-reports";

const ctx = { version: "0.30.0", channel: "stable", macos: "27.2", arch: "arm64" };
const day = (d: string) => ({ day: d, clicks: { "clip.split": 3 }, agents: { "effect.add": 2 }, apps: { "claude-code": 2 } });

// Usage reports (the user, 2026-12-21): only counts by id and the app's version leave the Mac.
test("a usage report holds the day's counts by id and the app's version, channel, macOS and chip, nothing else", () => {
  expect(usageEvent(day("2026-12-20"), ctx)).toEqual({
    dt: "2026-12-20T12:00:00Z",
    message: "usage",
    day: "2026-12-20",
    ...ctx,
    clicks: { "clip.split": 3 },
    agents: { "effect.add": 2 },
    apps: { "claude-code": 2 },
  });
});

test("usage is sent day by day to the source with its token, each removed once taken; stops at the first that fails; nothing without a source", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const sent: string[] = [];
  let fail = "";
  const send = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return { ok: !String(init.body).includes(fail) || !fail, status: 200 };
  };
  const source = { url: "https://in.example.com", token: "t0k" };
  expect(await sendUsage({ days: [day("2026-12-19"), day("2026-12-20")], context: ctx, sent: (d) => sent.push(d), source, send })).toBe(2);
  expect(sent).toEqual(["2026-12-19", "2026-12-20"]);
  expect(calls[0]!.url).toBe("https://in.example.com");
  expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer t0k");
  fail = "2026-12-21";
  expect(await sendUsage({ days: [day("2026-12-21"), day("2026-12-22")], context: ctx, sent: (d) => sent.push(d), source, send })).toBe(0);
  expect(sent).toHaveLength(2);
  calls.length = 0;
  expect(await sendUsage({ days: [day("2026-12-23")], context: ctx, sent: (d) => sent.push(d), source: { url: "", token: "" }, send })).toBe(0);
  expect(calls).toHaveLength(0);
});
