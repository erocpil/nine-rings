import { describe, expect, it } from "vitest";
import { fontSize, tools, type Tool } from "../../src/apps/cross/capture/scene";
import {
  defaultStyle,
  swatches,
  toolFromKey,
  toolKeys,
  toolSize,
} from "../../src/apps/cross/capture/tool-settings";

describe("截图标注工具设置", () => {
  it("工具快捷键唯一，忽略功能键、空键和非拉丁字母", () => {
    for (const key of Object.keys(tools) as Tool[]) {
      expect(toolFromKey(toolKeys[key])).toBe(key);
      expect(toolFromKey(toolKeys[key].toLowerCase())).toBe(key);
    }
    for (const key of ["", "Escape", "Delete", " ", "中", "1", "Unidentified"])
      expect(toolFromKey(key)).toBeUndefined();
    expect(new Set(Object.values(swatches)).size).toBe(8);
    expect(defaultStyle("arrow").color).toBe(swatches.红色);
    expect(defaultStyle("highlight").color).toBe(swatches.黄色);
  });
  it("只展示能影响当前图形的设置，实际字号与画布一致", () => {
    for (const key of ["select", "crop", "mask", "highlight"] as const)
      expect(toolSize(key)).toBeUndefined();
    for (const kind of ["text", "step"] as const) {
      const size = toolSize(kind)!;
      expect(size.label).toBe("字号");
      for (const value of size.values) {
        const mark = {
          kind,
          color: "#134456",
          points: [{ x: 1, y: 5 }],
          width: value / size.unit,
        };
        expect(fontSize(mark)).toBe(value);
      }
    }
    for (const key of Object.keys(tools) as Tool[]) {
      const size = toolSize(key);
      if (size)
        expect(size.values).toContain(size.unit * defaultStyle(key).width);
    }
    expect(toolSize("mosaic")?.unit).toBe(4);
    expect(toolSize("rect")?.unit).toBe(1);
  });
});
