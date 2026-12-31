import { expect, test } from "bun:test";
import { readingLines } from "@beacon/features";

const word = (text: string, start: number, end = start + 0.3) => ({ text, start, end });

test("a medium's transcript reads as lines: ended by a full stop, a pause or 15 s, in the preview's seconds", () => {
  expect(readingLines([word("Hello", 1), word("there.", 1.4), word("So", 1.8), word("then", 3)], 0.5)).toEqual([
    { start: 0.5, end: 1.2, text: "Hello there." },
    { start: 1.3, end: 1.6, text: "So" },
    { start: 2.5, end: 2.8, text: "then" },
  ]);
  const run = Array.from({ length: 100 }, (_, i) => word("on", i * 0.4));
  const lines = readingLines(run);
  expect(lines.length).toBeGreaterThan(1);
  expect(Math.max(...lines.map((l) => l.end - l.start))).toBeLessThan(16);
  expect(lines.map((l) => l.text).join(" ").split(" ")).toHaveLength(100);
});
