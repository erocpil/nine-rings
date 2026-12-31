import { describe, expect, it } from "vitest";
import {
  CAPTURE_BAR_HEIGHT,
  CAPTURE_OPTIONS_FALLBACK_HEIGHT,
  capturePanelHeight,
  measureCaptureOptionsHeight,
} from "../../src/apps/cross/capture/toolbar-size";

describe("截屏选项窗口高度", () => {
  it("按正文、工具栏和内边距向上取整，且不低于收起高度", () => {
    expect(capturePanelHeight(188, 62, 22, 9)).toBe(281);
    expect(capturePanelHeight(10, 20, 4, 2)).toBe(CAPTURE_BAR_HEIGHT);
    expect(capturePanelHeight(188.2, 62, 22, 9)).toBe(282);
  });

  it("缺少工具栏节点时回退到原先的展开高度", () => {
    const root = { querySelector: () => null } as unknown as ParentNode;
    expect(measureCaptureOptionsHeight(root)).toBe(
      CAPTURE_OPTIONS_FALLBACK_HEIGHT,
    );
  });
});
