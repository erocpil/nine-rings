import { expect, it } from "vitest";
import { columnNumber } from "../../src/lib/epub-frame-pagination";
import {
  readEpubAnchor,
  readReaderPreviewState,
  saveReaderPreviewState,
} from "../../src/lib/local-files/reader-preview-state";
import {
  readReaderExtras,
  saveReaderBookmarks,
  saveReaderExtras,
} from "../../src/lib/local-files/reader-extras";

it("rounds column drift and bounds requested pages including empty chapters", () => {
  expect(columnNumber(-2, 0)).toBe(1);
  expect(columnNumber(1.8, 4)).toBe(2);
  expect(columnNumber(2.2, 4)).toBe(2);
  expect(columnNumber(1e6, 5)).toBe(5);
});
it("keeps valid text positions and rejects invalid or unbounded anchors", () => {
  expect(readEpubAnchor({ textOffset: 0, column: 1 })).toEqual({
    textOffset: 0,
    column: 1,
  });
  for (const value of [-1, 1.5, Infinity, NaN, 1e9])
    expect(readEpubAnchor({ column: value, textOffset: value })).toEqual({});
  expect(readEpubAnchor({ column: 0 })).toEqual({});
  expect(readEpubAnchor()).toEqual({});
});
it("restores chapter and bookmark anchors only for the same publication", () => {
  const storage = new Map<string, string>();
  const store = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
  };
  const layout = readReaderExtras(store, "b", "f");
  expect(layout.paged).toBe(false);
  const anchor = { textOffset: 120, column: 3 };
  saveReaderExtras(store, "b", {
    ...layout,
    paged: true,
    chapterAnchors: { 0: anchor, other: anchor, 1: { textOffset: -1 } },
  });
  const mark = { page: 1, top: 600, label: "book", ...anchor };
  saveReaderBookmarks(store, "b", "f", [mark]);
  const position = { ...readReaderPreviewState(store, "b", "f"), ...anchor };
  saveReaderPreviewState(store, "b", position);
  expect(readReaderExtras(store, "b", "f")).toMatchObject({
    paged: true,
    bookmarks: [mark],
    chapterAnchors: { 0: anchor, 1: {} },
  });
  expect(
    readReaderExtras(store, "b", "f").chapterAnchors.other,
  ).toBeUndefined();
  expect(readReaderExtras(store, "b", "g").chapterAnchors).toEqual({});
  expect(readReaderPreviewState(store, "b", "f")).toEqual(position);
  expect(readReaderPreviewState(store, "b", "g").textOffset).toBeUndefined();
});
