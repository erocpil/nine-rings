import { expect, it } from "vitest";
import {
  directoryButtonSlots,
  fitDirectoryButtons,
  parseDirectoryLayout,
  moveDirectoryTool,
  DEFAULT_DIRECTORY_LAYOUT,
} from "../../src/lib/local-files/browser-directory-tools";

it("reserves a path independently in wide and narrow rows", () => {
  expect(directoryButtonSlots(638, 133, 25)).toBe(4);
  expect(directoryButtonSlots(319, 133, 25)).toBe(1);
  expect(directoryButtonSlots(200, 133, 25)).toBe(0);
  expect(directoryButtonSlots(320, 133, 0)).toBe(0);
});
it("keeps navigation order and partitions all commands without mutating the row", () => {
  const tools = ["back", "forward", "parent", "home"].map((id) => ({ id }));
  expect(fitDirectoryButtons(tools, 2)).toEqual({
    visible: tools.slice(2),
    overflow: tools.slice(0, 2),
  });
  expect(fitDirectoryButtons(tools, 0).overflow).toEqual(tools);
  expect(fitDirectoryButtons(tools, 5).visible).toEqual(tools);
  const optional = [{ id: "copyPath" }, { id: "refresh" }];
  expect(fitDirectoryButtons([...optional, ...tools], 5).overflow).toEqual([
    optional[1],
  ]);
});

it("validates known commands and keeps the path fixed even for stale layouts", () => {
  for (const raw of [
    null,
    "{",
    " ".repeat(4097),
    '{"order":[]}',
    '{"order":["path"],"dividers":[]}',
  ]) {
    expect(parseDirectoryLayout(raw)).toEqual(DEFAULT_DIRECTORY_LAYOUT);
  }
  const config = {
    order: [
      "tree",
      "tree",
      "path",
      "path",
      "constructor",
      "obsolete",
      "refresh",
    ],
    dividers: ["back", "tree", "tree", "path"],
    filter: false,
  };
  expect(parseDirectoryLayout(JSON.stringify(config))).toEqual({
    order: ["tree", "path", "refresh"],
    dividers: ["tree"],
    filter: false,
  });
});
it("moves across the path without losing inactive entries", () => {
  const order = DEFAULT_DIRECTORY_LAYOUT.order;
  expect(moveDirectoryTool(order, "tree", 0)[0]).toBe("tree");
  expect(moveDirectoryTool(order, "tree", -1)).toBe(order);
  expect(moveDirectoryTool(order, "roots", 0)).toBe(order);
  expect(moveDirectoryTool(order, "back", order.length)).toBe(order);
  expect(moveDirectoryTool(order, "back", 0)).toBe(order);
});
