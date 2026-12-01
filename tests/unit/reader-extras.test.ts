import { expect, it } from "vitest";
import {
  readReaderExtras,
  READER_BOOKMARKS_KEY,
  READER_EXTRAS_KEY,
  saveReaderBookmarks,
  saveReaderExtras,
} from "../../src/lib/local-files/reader-extras";
it("uses the format default until the file has a saved reading mode", () => {
  const store = {
    getItem: (key: string) =>
      key === READER_EXTRAS_KEY
        ? JSON.stringify({
            single: { fingerprint: "h", continuous: false },
            scroll: { fingerprint: "h", continuous: true },
            legacy: { fingerprint: "h", rotation: 90 },
          })
        : null,
    setItem: () => {},
  };
  expect(readReaderExtras(store, "new", "h", true).continuous).toBe(true);
  expect(readReaderExtras(store, "legacy", "h", true).continuous).toBe(true);
  expect(readReaderExtras(store, "single", "h", true).continuous).toBe(false);
  expect(readReaderExtras(store, "single", "changed", true).continuous).toBe(
    true,
  );
  expect(readReaderExtras(store, "scroll", "h").continuous).toBe(true);
});
it("preserves independent bookmarks when the fingerprint changes or view preferences are evicted", () => {
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  const state = {
    ...readReaderExtras(store, "a", "hash"),
    rotation: 90,
    continuous: true,
    fitPage: true,
    lineHeight: 2.2,
    margin: 8,
    theme: "dark" as const,
    bookmarks: [
      { page: 3, top: 200, label: "End", chapterPath: "chapter.xhtml" },
    ],
    chapters: { 2: 200 },
  };
  store.setItem(READER_EXTRAS_KEY, JSON.stringify({ a: state }));
  saveReaderExtras(store, "recent", { ...state, bookmarks: [] });
  expect(readReaderExtras(store, "a", "hash")).toEqual(state);
  const stale = [{ ...state.bookmarks[0], previousRevision: "hash" }];
  expect(readReaderExtras(store, "a", "changed").bookmarks).toEqual(stale);
  expect(readReaderExtras(store, "b", "hash").continuous).toBe(false);
  for (let i = 0; i < 40; i++) saveReaderExtras(store, String(i), state);
  expect(Object.keys(JSON.parse(values.get(READER_EXTRAS_KEY)!))).toHaveLength(
    32,
  );
  expect(Object.keys(JSON.parse(values.get(READER_BOOKMARKS_KEY)!))).toEqual([
    "a",
  ]);
  expect(readReaderExtras(store, "a", "hash").bookmarks).toEqual(
    state.bookmarks,
  );
  const newMark = { page: 1, top: 0, label: "New" };
  saveReaderBookmarks(store, "a", "changed", [...stale, newMark]);
  expect(readReaderExtras(store, "a", "changed").bookmarks).toEqual([
    ...stale,
    newMark,
  ]);
  expect(() =>
    saveReaderBookmarks(store, "a", "changed", Array(101).fill(newMark)),
  ).toThrow("存储上限");
  saveReaderBookmarks(store, "a", "changed", []);
  expect(readReaderExtras(store, "a", "changed").bookmarks).toEqual([]);
});
it("bounds corrupt bookmarks, layout values and chapter offsets; read failure does not prevent opening", () => {
  const store = {
    getItem: (key: string) =>
      key === READER_EXTRAS_KEY
        ? JSON.stringify({
            a: {
              fingerprint: "h",
              rotation: 42,
              lineHeight: 100,
              margin: -1,
              theme: "bad",
              bookmarks: [
                { page: -1, top: 0 },
                { page: 2, top: 10, label: "a".repeat(300) },
              ],
              chapters: { evil: 20, 0: -4, 2: 1e10 },
            },
          })
        : null,
    setItem: () => {
      throw Error("quota");
    },
  };
  const state = readReaderExtras(store, "a", "h");
  expect(state).toMatchObject({
    rotation: 0,
    lineHeight: 2.4,
    margin: 1,
    theme: "light",
    chapters: { 0: 0, 2: 10000000 },
  });
  expect(state.bookmarks).toEqual([
    { page: 2, top: 10, label: "a".repeat(120) },
  ]);
  expect(() => saveReaderExtras(store, "a", state)).toThrow("quota");
  expect(
    readReaderExtras(
      {
        ...store,
        getItem: () => {
          throw Error("denied");
        },
      },
      "a",
      "h",
    ).bookmarks,
  ).toEqual([]);
});
