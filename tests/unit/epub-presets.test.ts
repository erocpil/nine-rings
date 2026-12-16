import { expect, it } from "vitest";
import {
  EPUB_PRESETS_KEY,
  EPUB_PRESET_LIMIT,
  addEpubPreset,
  readEpubPresets,
  removeEpubPreset,
  type EpubPreset,
} from "../../src/lib/local-files/epub-presets";

const book: EpubPreset = {
  name: "  夜间  ",
  font: 150,
  lineHeight: 1.6,
  margin: 8,
  theme: "dark",
  background: "#132435",
};
function memory() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}
it("shares named typography only, without file identity, bookmarks or locations", () => {
  const store = memory();
  expect(readEpubPresets(store)).toEqual([]);
  const data = {
    ...book,
    path: "/file",
    bookmarks: ["skip"],
    column: 5,
    fingerprint: "secret",
  };
  const [saved] = addEpubPreset(store, data);
  expect(saved).toEqual({ ...book, name: "夜间" });
  expect(readEpubPresets(store)).toEqual([saved]);
  expect(() => addEpubPreset(store, book)).toThrow("同名");
  expect(() => removeEpubPreset(store, { ...book, theme: "light" })).toThrow(
    "变化",
  );
  expect(removeEpubPreset(store, book)).toEqual([]);
  addEpubPreset(store, { ...book, name: "e\u0301", background: undefined });
  expect(() => addEpubPreset(store, { ...book, name: "é" })).toThrow("同名");
});
it("rejects unsupported values and bounds saved presets", () => {
  const store = memory();
  for (const invalid of [
    { name: "  " },
    { name: "x".repeat(41) },
    { font: 93 },
    { margin: 17 },
    { lineHeight: 1.3 },
    { background: "red" },
  ])
    expect(() => addEpubPreset(store, { ...book, ...invalid })).toThrow();
  for (let i = 0; i < EPUB_PRESET_LIMIT; i++)
    addEpubPreset(store, { ...book, name: String(i) });
  expect(() => addEpubPreset(store, book)).toThrow("最多");
  expect(readEpubPresets(store)).toHaveLength(EPUB_PRESET_LIMIT);
});
it("does not overwrite unreadable or duplicate records or report a refused write as success", () => {
  const store = memory();
  for (const raw of [
    "{",
    "null",
    " ".repeat(9000),
    "[null]",
    JSON.stringify([book, book]),
  ]) {
    store.setItem(EPUB_PRESETS_KEY, raw);
    expect(() => addEpubPreset(store, book)).toThrow();
    expect(store.getItem(EPUB_PRESETS_KEY)).toBe(raw);
  }
  expect(() =>
    addEpubPreset(
      {
        ...memory(),
        setItem: () => {
          throw new Error("quota");
        },
      },
      book,
    ),
  ).toThrow("quota");
});
