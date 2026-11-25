import { expect, it } from "vitest";
import {
  readReaderPanelLayout,
  readerDockWidths,
  resetReaderDock,
  saveReaderPanelLayout,
} from "../../src/lib/local-files/reader-panel-layout";

it("migrates legacy pins, visibility and width and stores the shared dock", () => {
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
    groups: [
      { panels: ["bookmark"], active: "bookmark", weight: 1 },
      { panels: ["outline"], active: "outline", weight: 1 },
    ],
    closed: ["outline"],
    widths: { left: 600 },
  });
  saveReaderPanelLayout(store, {
    groups: [
      {
        panels: ["files", "outline", "bookmark"],
        active: "files",
        weight: 2,
        side: "right",
      },
      { panels: ["matches", "outline"], active: "outline", weight: 1 },
    ],
    closed: ["files", "outline"],
    widths: { left: 200, right: 340 },
  });
  const shared = readReaderPanelLayout(store);
  expect(shared).toEqual({
    groups: [
      {
        panels: ["outline", "bookmark"],
        active: "outline",
        weight: 2,
        side: "right",
      },
    ],
    closed: ["outline"],
    widths: { left: 200, right: 340 },
  });
  expect(resetReaderDock(shared)).toEqual({
    groups: [
      { panels: ["outline"], active: "outline", weight: 1 },
      { panels: ["bookmark"], active: "bookmark", weight: 1 },
    ],
    closed: ["outline"],
  });
  saveReaderPanelLayout(store, {
    groups: [],
    closed: [],
    widths: { left: 200 },
  });
  expect(readReaderPanelLayout(store)).toEqual({
    groups: [],
    closed: [],
    widths: { left: 200 },
  });
});

it("bounds both side widths and restores the preferred widths when space returns", () => {
  const layout = { groups: [], closed: [], widths: { left: 400, right: 290 } };
  expect(readerDockWidths(layout, ["left", "right"], 796)).toEqual({
    left: 180,
    right: 180,
  });
  expect(readerDockWidths(layout, ["left", "right"], 900)).toEqual({
    left: 249,
    right: 214,
  });
  expect(readerDockWidths(layout, ["left", "right"], 1280)).toEqual({
    left: 400,
    right: 290,
  });
  expect(readerDockWidths(layout, ["right"], 900)).toEqual({
    left: 0,
    right: 290,
  });
});

it.each([
  "{",
  '{"version":3,"dock":{"groups":[]}}',
  '{"version":2,"dock":{"groups":[],"data":"' + "x".repeat(4096) + '"}}',
])("uses defaults for invalid, newer, or oversized records", (raw) => {
  expect(
    readReaderPanelLayout({ getItem: () => raw, setItem: () => {} }),
  ).toEqual({ groups: [], closed: [] });
});
