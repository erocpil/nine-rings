import { describe, expect, it } from "vitest";
import {
  stepZoom,
  zoomScroll,
  zoomSteps,
} from "../../src/apps/cross/capture/zoom";

describe("标注画布缩放", () => {
  it("从适应尺寸进入相邻级别，限制边界并可返回长截图", () => {
    expect(stepZoom(0, 0.623, 1)).toBe(0.75);
    expect(stepZoom(0, 0.623, -1)).toBe(0.5);
    expect(stepZoom(0, 0.7498, 1)).toBe(1);
    expect(stepZoom(0, 0.75, -1)).toBe(0.5);
    expect(stepZoom(0, 0.02, -1)).toBe(0);
    expect(stepZoom(0.05, 0.02, -1)).toBe(0);
    expect(stepZoom(0.05, 0.1, -1)).toBe(0.05);
    expect(stepZoom(8, 1, 1)).toBe(8);
    for (let i = 1; i < zoomSteps.length; i++) {
      expect(stepZoom(zoomSteps[i - 1], 1, 1)).toBe(zoomSteps[i]);
      expect(stepZoom(zoomSteps[i], 1, -1)).toBe(zoomSteps[i - 1]);
    }
  });
  it("指针位置转换会计入两侧留白、已滚动量和可见边界", () => {
    expect(zoomScroll(800, 800, 600, 1800, 0, 350)).toBe(400);
    expect(zoomScroll(800, 800, 1800, 3600, 400, 350)).toBe(1150);
    expect(zoomScroll(800, 800, 1800, 3600, 400, 0)).toBe(800);
    expect(zoomScroll(800, 800, 600, 1800, 0, 0)).toBe(0);
    expect(zoomScroll(800, 800, 600, 1800, 0, 790)).toBe(1000);
    expect(zoomScroll(800, 800, 1800, 600, 400, 350)).toBe(0);
    expect(zoomScroll(800, 800, 0, 1800, 0, 350)).toBe(0);
  });
  it("键盘缩放以及窗口放大、还原保持中心", () => {
    expect(zoomScroll(800, 800, 600, 1800, 0)).toBe(500);
    expect(zoomScroll(800, 1200, 1800, 1800, 500)).toBe(300);
    expect(zoomScroll(1200, 800, 1800, 1800, 300)).toBe(500);
  });
});
