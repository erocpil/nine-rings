import { expect, it } from "vitest";
import { speechSlices } from "../../src/lib/epub-frame-speech";
import { MAX_SPEECH_LENGTH } from "../../src/lib/epub-frame-protocol";

it("preserves offsets across punctuation, newlines and CJK quotes", () => {
  const source = "  甲。 「你好！」\nEnglish 3.14. Done?\r\n  乙  ";
  const pieces = [...speechSlices(source)];
  expect(pieces.map((x) => x.text)).toEqual([
    "甲。",
    "「你好！」",
    "English 3.14.",
    "Done?",
    "乙",
  ]);
  for (const { text, start, end } of pieces)
    expect(source.slice(start, end)).toBe(text);
  expect([...speechSlices("  \n\t")]).toEqual([]);
});

it("bounds requests and leaves surrogate pairs intact in long paragraphs", () => {
  const source = "x".repeat(MAX_SPEECH_LENGTH - 1) + "🌙".repeat(300);
  const parts = [...speechSlices(source)];
  expect(parts.map((x) => x.text).join("")).toBe(source);
  for (const item of parts) {
    expect(item.text.length).toBeLessThanOrEqual(MAX_SPEECH_LENGTH);
    expect(item.text).not.toMatch(/[\ud800-\udbff]$/);
  }
  const words = "word ".repeat(145);
  expect([...speechSlices(words)].map((x) => x.text).join(" ")).toBe(
    words.trim(),
  );
});
