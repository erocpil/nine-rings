import { expect, it } from "vitest";
import {
  readReaderPanelLayout,
  saveReaderPanelLayout,
} from "../../src/lib/local-files/reader-panel-layout";

it("round-trips the shared dock and drops duplicate and unsupported panels", () => {
  let raw = JSON.stringify({
    version: 1,
    panels: ["bookmarks", "files", "outline", "bookmarks"],
    hiddenPanels: ["files", "outline", "outline"],
    width: 900,
  });
  const store = {
    getItem: () => raw,
    setItem: (_key: string, value: string) => {
      raw = value;
    },
  };
  const layout = readReaderPanelLayout(store);
  expect(layout).toEqual({
    version: 1,
    panels: ["bookmarks", "outline"],
    hiddenPanels: ["outline"],
    width: 600,
  });
  saveReaderPanelLayout(store, { ...layout, panels: [], width: 200 });
  expect(readReaderPanelLayout(store)).toEqual({
    version: 1,
    panels: [],
    width: 200,
  });
});

it.each([
  "{",
  '{"version":2,"panels":["outline"]}',
  '{"version":1,"panels":["outline"],"data":"' + "x".repeat(4096) + '"}',
])("uses defaults for invalid, newer, or oversized records", (raw) => {
  expect(
    readReaderPanelLayout({ getItem: () => raw, setItem: () => {} }),
  ).toEqual({ version: 1, panels: [], width: 280 });
});
