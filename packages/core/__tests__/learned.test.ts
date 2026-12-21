import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@beacon/features";
import { DEFAULT_LEADER, keysLabel, type ShortcutInfo } from "@beacon/model";
import type { AppEvent } from "../src";
import { AppConfig } from "../src/config";
import { dayOf, pickKeys } from "../src/learned";

const dir = mkdtempSync(join(tmpdir(), "beacon-learned-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const DAY = 24 * 3600 * 1000;
/** Noon on the nth day from a fixed start, so days don't depend on when the test runs. */
const day = (n: number, minute = 0) => new Date(2026, 10, 2 + n, 12, minute).getTime();

// Asked, never added by itself (the user, 2026-10-31); panel items only; asked about, not removed, when unused (2026-12-12).
test("learned shortcuts: offered after 5 uses over 2 days, keys from the name where free, added only when the user says so; not now waits for 5 more uses; new until used 3 times; they follow the leader, yield to the user's own keys, are never removed by themselves (removed when asked, put back from Memory), and one removed in Memory is never offered again", () => {
  const events: AppEvent[] = [];
  const config = new AppConfig(join(dir, "config"), createRegistry(), { get: async () => undefined, set: async () => {} }, (e) => events.push(e));
  const offers = (now: number) => config.memory(now).shortcuts.offers.map((o) => [o.item, keysLabel(o.keys)]);
  const learned = () => config.shortcuts().filter((s) => s.learned);
  const SHADOW = "effect:drop-shadow";

  // Five uses in one sitting: a burst, not a habit.
  for (let i = 0; i < 5; i++) config.itemUsed(SHADOW, day(0, i));
  expect(offers(day(0, 10))).toEqual([]);
  // On a second day: offered, D from its name. Nothing is added by itself.
  config.itemUsed(SHADOW, day(1));
  expect(offers(day(1, 1))).toEqual([[SHADOW, ": D"]]);
  expect(events.some((e) => e.kind === "memory" && e.memory.shortcuts.offers.length === 1)).toBe(true);
  expect(learned()).toEqual([]);

  // Not now: not offered again until used as often again.
  config.memoryChange({ shortcut: { decline: SHADOW } }, day(1, 2));
  for (let i = 0; i < 4; i++) config.itemUsed(SHADOW, day(2, i));
  expect(offers(day(2, 10))).toEqual([]);
  config.itemUsed(SHADOW, day(3));
  expect(offers(day(3, 1))).toEqual([[SHADOW, ": D"]]);

  // Added: in the shortcut list as its tile's double-click, "new" until used 3 times by its keys.
  config.memoryChange({ shortcut: { add: SHADOW } }, day(3, 2));
  const [shadow] = learned() as [ShortcutInfo];
  expect(shadow).toMatchObject({ id: `learned:${SHADOW}`, name: "Drop Shadow", command: "edit.addEffect", args: { type: "drop-shadow" }, fresh: true });
  expect(shadow.keys.map(keysLabel)).toEqual([": D"]);
  expect(offers(day(3, 3))).toEqual([]);
  for (let i = 0; i < 3; i++) config.itemUsed(SHADOW, day(3, 10 + i));
  expect(learned()[0]!.fresh).toBeUndefined();
  expect(config.memory(day(3, 20)).shortcuts.learned).toMatchObject([{ item: SHADOW, name: "Drop Shadow", uses: 3 }]);

  // Another leader key moves it; keys of Beacon's own given to it make it yield.
  config.shortcutSet("app.leader", [{ key: "\\", modifiers: [] }]);
  expect(learned()[0]!.keys.map(keysLabel)).toEqual(["\\ D"]);
  config.shortcutReset("app.leader");
  config.shortcutSet("edit.split", [{ key: ":", modifiers: [], then: [{ key: "d", modifiers: [] }] }]);
  expect(learned()).toEqual([]);
  config.shortcutReset("edit.split");
  expect(learned()).toHaveLength(1);

  // Unused for weeks of editing: never removed by itself (Beacon asks); removed when asked, it can be put back from Memory.
  for (const n of [5, 6, 9, 10, 12, 13, 14, 15, 16, 17, 18, 19]) config.memory(day(n));
  expect(learned()).toHaveLength(1);
  const asked = config.memoryChange({ leader: { remove: [`learned:${SHADOW}`] } }, day(20));
  expect(learned()).toEqual([]);
  expect(asked.shortcuts.removed).toMatchObject([{ item: SHADOW, name: "Drop Shadow", at: day(20) }]);
  config.memoryChange({ shortcut: { restore: SHADOW } }, day(20, 1));
  expect(learned()).toHaveLength(1);

  // Removed by the user: gone for good, however often it is used.
  config.memoryChange({ shortcut: { remove: SHADOW } }, day(21));
  for (let i = 0; i < 6; i++) config.itemUsed(SHADOW, day(22 + (i % 2), i));
  expect(learned()).toEqual([]);
  expect(offers(day(24))).toEqual([]);

  // Another item: T starts Beacon's own sequences (Toggle), so its name's next letter leads.
  for (let i = 0; i < 5; i++) config.itemUsed("annotation:text", day(25 + (i % 2), i));
  expect(offers(day(27))).toEqual([["annotation:text", ": E"]]);
  expect(DAY).toBeGreaterThan(0);
});

// One key where free, so the leader popup runs it rather than opening a group (the user, 2026-11-24).
test("a learned shortcut's keys are one letter of its name where free, else two, else the next free pair, never the start of another sequence or one starting with its keys, nor in a group of Beacon's own", () => {
  const seq = (...k: string[]) => ({ key: ":", modifiers: [], then: k.map((key) => ({ key, modifiers: [] })) });
  expect(keysLabel(pickKeys("Drop Shadow", DEFAULT_LEADER, [])!)).toBe(": D");
  expect(keysLabel(pickKeys("Drop Shadow", DEFAULT_LEADER, [seq("d")])!)).toBe(": S");
  // ": d s" is one: ": d" would cut it off.
  expect(keysLabel(pickKeys("Drop Shadow", DEFAULT_LEADER, [seq("d", "s")])!)).toBe(": S");
  const letters = [..."abcdefghijklmnopqrstuvwxyz"].map((l) => seq(l, "z"));
  // Every letter starts a pair already: two keys, from the name.
  expect(keysLabel(pickKeys("Drop Shadow", DEFAULT_LEADER, letters)!)).toBe(": D S");
  expect(keysLabel(pickKeys("Drop Shadow", DEFAULT_LEADER, [...letters, seq("d", "s")])!)).toBe(": D R");
  // C, M, R and T start Beacon's groups: CRT Monitor goes elsewhere.
  expect(keysLabel(pickKeys("CRT Monitor", DEFAULT_LEADER, [], new Set(["c", "m", "r", "t"]))!)).toBe(": O");
});

test("learned shortcuts from before one key was offered become their first key where it is free, and stay two where it isn't", () => {
  const config = new AppConfig(join(dir, "shorten"), createRegistry(), { get: async () => undefined, set: async () => {} }, () => {});
  const seq = (...k: string[]) => ({ key: ":", modifiers: [], then: k.map((key) => ({ key, modifiers: [] })) });
  const at = day(0);
  const learned = (item: string, ...k: string[]) => ({ item, keys: seq(...k), added: at, uses: 5, last: "2026-11-02" });
  mkdirSync(join(dir, "shorten"), { recursive: true });
  writeFileSync(
    join(dir, "shorten", "learned.json"),
    JSON.stringify({ shortcuts: [learned("effect:drop-shadow", "o", "m"), learned("visual:clip-speed", "i", "c"), learned("annotation:text", "i", "t")], declined: {}, stopped: [], removed: [], days: ["2026-11-02"] }),
  );
  const keys = () => Object.fromEntries(config.shortcuts().filter((s) => s.learned).map((s) => [s.id, s.keys.map(keysLabel)[0]]));
  config.memory(day(0, 1));
  // Two share I: either alone would cut the other off, so both keep their pairs.
  expect(keys()).toMatchObject({ "learned:effect:drop-shadow": ": O" });
  const k = keys();
  expect([k["learned:visual:clip-speed"], k["learned:annotation:text"]]).toEqual([": I C", ": I T"]);
});

test("a learned pair removed when asked, whose partner was cut to their shared first key meanwhile, comes back from Memory with other keys", () => {
  const config = new AppConfig(join(dir, "restore"), createRegistry(), { get: async () => undefined, set: async () => {} }, () => {});
  const seq = (...k: string[]) => ({ key: ":", modifiers: [], then: k.map((key) => ({ key, modifiers: [] })) });
  const days = Array.from({ length: 8 }, (_, n) => dayOf(day(n)));
  mkdirSync(join(dir, "restore"), { recursive: true });
  writeFileSync(
    join(dir, "restore", "learned.json"),
    JSON.stringify({
      shortcuts: [
        { item: "effect:drop-shadow", keys: seq("o", "s"), added: day(0), uses: 5, last: days[0] },
        { item: "visual:clip-speed", keys: seq("o", "c"), added: day(0), uses: 5, last: days[7] },
      ],
      declined: {},
      stopped: [],
      removed: [],
      days,
    }),
  );
  const keys = () => Object.fromEntries(config.shortcuts().filter((s) => s.learned).map((s) => [s.id, s.keys.map(keysLabel)[0]]));
  const removed = config.memoryChange({ leader: { remove: ["learned:effect:drop-shadow"] } }, day(8));
  expect(removed.shortcuts.removed.map((r) => r.item)).toEqual(["effect:drop-shadow"]);
  config.memory(day(8, 1));
  expect(keys()).toEqual({ "learned:visual:clip-speed": ": O" });
  config.memoryChange({ shortcut: { restore: "effect:drop-shadow" } }, day(8, 2));
  const back = keys()["learned:effect:drop-shadow"]!;
  expect(back).toBeDefined();
  expect(back.startsWith(": O")).toBe(false);
  expect(keys()["learned:visual:clip-speed"]).toBe(": O");
});

// Asked, never removed by itself; Beacon's own and the user's too (the user, 2026-12-12).
test("a leader shortcut of Beacon's or the user's unused for 14 days of editing is asked about from when uses were first counted, as the group its first key opens (Color Label's colours as one); Remove takes its leader keys and leaves its action; Keep never asks again", () => {
  const config = new AppConfig(join(dir, "ask"), createRegistry(), { get: async () => undefined, set: async () => {} }, () => {});
  const onLeader = () => config.shortcuts().filter((s) => s.keys.some((k) => k.key === ":" && k.then?.length));
  const colours = onLeader().filter((s) => s.name.startsWith("Color Label")).map((s) => s.id);
  expect(colours.length).toBeGreaterThan(1);
  // Counting starts on the first day: nothing is asked about before it has had its 14 days.
  config.memory(day(0));
  for (const s of onLeader()) if (!colours.includes(s.id)) config.memoryChange({ leader: { used: s.id } }, day(1));
  for (let n = 2; n <= 13; n++) config.memory(day(n));
  expect(config.memory(day(13, 1)).shortcuts.ask).toBeUndefined();
  // Days 1–14 without a colour: asked, as one.
  const ask = config.memory(day(14)).shortcuts.ask!;
  expect(ask).toMatchObject({ name: "Color Label", keys: { key: ":", then: [{ key: "c" }] } });
  expect(ask.ids.toSorted()).toEqual(colours.toSorted());
  // Removed: off the leader, the actions still there (the palette, Settings › Shortcuts).
  config.memoryChange({ leader: { remove: ask.ids } }, day(14, 1));
  const after = config.shortcuts().filter((s) => colours.includes(s.id));
  expect(after).toHaveLength(colours.length);
  expect(after.every((s) => !s.keys.some((k) => k.key === ":" && k.then?.length))).toBe(true);
  // Next day, the rest have gone 14 days unused too: one at a time, never the colours again; Keep, and it's not asked again.
  const next = config.memory(day(15)).shortcuts.ask!;
  expect(next.ids.some((id) => colours.includes(id))).toBe(false);
  config.memoryChange({ leader: { keep: next.ids } }, day(15, 1));
  const third = config.memory(day(15, 2)).shortcuts.ask!;
  expect(third.ids).not.toEqual(next.ids);
  // Used again: not asked about.
  for (const id of third.ids) config.memoryChange({ leader: { used: id } }, day(15, 3));
  expect(config.memory(day(15, 4)).shortcuts.ask?.ids).not.toEqual(third.ids);
});

// The leader popup shows at most 12 rows, those used latest (the user, 2026-12-20): it needs each one's last day.
test("a leader shortcut's use gives it the day it was last used, once a day, and the shortcut list is sent again", () => {
  const sent: string[] = [];
  const config = new AppConfig(join(dir, "last-used"), createRegistry(), { get: async () => undefined, set: async () => {} }, (e) => {
    if (e.kind === "shortcuts") sent.push(e.shortcuts.find((s) => s.id === "edit.deleteAudio")?.lastUsed ?? "");
  });
  const lastUsed = () => config.shortcuts().find((s) => s.id === "edit.deleteAudio")!.lastUsed;
  expect(lastUsed()).toBeUndefined();
  config.memoryChange({ leader: { used: "edit.deleteAudio" } }, day(3));
  config.memoryChange({ leader: { used: "edit.deleteAudio" } }, day(3, 1));
  expect(lastUsed()).toBe(dayOf(day(3)));
  expect(sent).toEqual([dayOf(day(3))]);
});
