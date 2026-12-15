import { expect, it } from "vitest";
import { directoryButtonSlots, fitDirectoryButtons } from "../../src/lib/local-files/browser-directory-tools";

it("reserves a path independently in wide and narrow rows", () => {
  expect(directoryButtonSlots(638, 133, 25)).toBe(4);
  expect(directoryButtonSlots(319, 133, 25)).toBe(1);
  expect(directoryButtonSlots(200, 133, 25)).toBe(0);
  expect(directoryButtonSlots(320, 133, 0)).toBe(0);
});
it("keeps navigation order and partitions all commands without mutating the row", () => {
  const tools = ["back", "forward", "parent", "home"].map(id => ({ id }));
  expect(fitDirectoryButtons(tools, 2)).toEqual({ visible: tools.slice(2), overflow: tools.slice(0, 2) });
  expect(fitDirectoryButtons(tools, 0).overflow).toEqual(tools);
  expect(fitDirectoryButtons(tools, 5).visible).toEqual(tools);
});
