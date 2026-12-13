import { expect, it } from "vitest";
import { migrateCrossSettings } from "../../src/apps/cross/storage";

function settings(entries: [string, string][]) {
  const values = new Map(entries);
  const storage = {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  return { storage, values };
}

it("adopts browser and Editor preferences once while preserving newer Cross values", () => {
  const { storage, values } = settings([
    ["file-workbench:nr:file-browser-favorites", '["folder"]'],
    [
      "file-workbench:standalone-editor:file-workbench:typography",
      "editor-font",
    ],
    ["file-workbench:standalone-editor:nr:codeBlockHeightPercent", "80"],
    ["file-workbench:palette", "old"],
    ["cross:palette", "new"],
    ["nr:palette", "nine-rings"],
  ]);
  migrateCrossSettings(storage);
  expect(values.get("cross:nr:file-browser-favorites")).toBe('["folder"]');
  expect(values.get("cross:standalone-editor:cross:typography")).toBe(
    "editor-font",
  );
  expect(values.get("cross:standalone-editor:nr:codeBlockHeightPercent")).toBe(
    "80",
  );
  expect(values.get("cross:palette")).toBe("new");
  expect(values.get("nr:palette")).toBe("nine-rings");
  values.delete("cross:nr:file-browser-favorites");
  migrateCrossSettings(storage);
  expect(values.has("cross:nr:file-browser-favorites")).toBe(false);
});

it("can retry an interrupted copy while existing data remains readable", () => {
  const { storage, values } = settings([
    ["file-workbench:first", "old"],
    ["file-workbench:second", "kept"],
  ]);
  const failing = {
    ...storage,
    setItem(key: string, value: string) {
      if (key === "cross:second") throw new Error("quota");
      storage.setItem(key, value);
    },
  };
  expect(() => migrateCrossSettings(failing)).toThrow("quota");
  expect(values.get("file-workbench:second")).toBe("kept");
  values.set("cross:first", "new");
  migrateCrossSettings(storage);
  expect(values.get("cross:first")).toBe("new");
  expect(values.get("cross:second")).toBe("kept");
});
