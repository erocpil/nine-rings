import { describe, it, expect } from "vitest";
import {
  adjust,
  resizeBox,
  arrowDelta,
  frame,
  pixel,
  regionMemoryKey,
  rememberedRegion,
  restoreBox,
} from "../../src/apps/cross/capture/geometry";
describe("独立截屏选区", () => {
  it("尺寸必须是有效的原图整数，靠边扩张将原点推回画面内", () => {
    const b = { x: 99, y: 78, w: 1, h: 2 };
    const size = { w: 100, h: 80 };
    expect(resizeBox(b, 50, 11, size)).toEqual({ x: 50, y: 69, w: 50, h: 11 });
    for (const invalid of [0, -1, 0.2, 101, NaN])
      expect(resizeBox(b, invalid, 1, size)).toBeUndefined();
    expect(resizeBox(b, 1, 81, size)).toBeUndefined();
    expect(arrowDelta("ArrowUp", true)).toEqual({ x: 0, y: -10 });
    expect(arrowDelta("ArrowDown", false)).toEqual({ x: 0, y: 1 });
    expect(arrowDelta("ArrowLeft", true)).toEqual({ x: -10, y: 0 });
    expect(arrowDelta("ArrowRight", false)).toEqual({ x: 1, y: 0 });
    expect(arrowDelta("z", false)).toBeUndefined();
  });
  const box = { x: 10, y: 30, w: 40, h: 20 };
  it("反向选择与越过对角的手柄仍保持正尺寸", () => {
    expect(frame({ x: 50, y: 30 }, { x: 10, y: 50 })).toEqual(box);
    expect(adjust(box, "nw", { x: 50, y: 50 }, 100, 70)).toEqual({
      x: 50,
      y: 50,
      w: 10,
      h: 20,
    });
    expect(adjust(box, "se", { x: 80, y: 80 }, 100, 70)).toEqual({
      x: 10,
      y: 30,
      w: 90,
      h: 40,
    });
    expect(adjust(box, "move", { x: -30, y: 80 }, 100, 70)).toEqual({
      ...box,
      x: 0,
      y: 50,
    });
  });
  it("忽略损坏、越界、零面积和非整数的旧选区", () => {
    expect(restoreBox(rememberedRegion(box), 50, 50)).toEqual(box);
    for (const value of [
      null,
      "{}",
      "bad",
      JSON.stringify({ ...box, w: 41, epoch: 1 }),
      JSON.stringify({ ...box, y: -1, epoch: 1 }),
      JSON.stringify({ ...box, x: 0.5, epoch: 1 }),
      JSON.stringify({ ...box, h: 0, epoch: 1 }),
    ])
      expect(restoreBox(value, 50, 50)).toBeUndefined();
  });
  it("旧尺寸键或缺少当前捕获标记的选区不能恢复到同尺寸底图", () => {
    expect(regionMemoryKey(1200, 800)).toBe("cross:capture-region:1:1200x800");
    expect(regionMemoryKey(1200, 800)).not.toBe(
      "cross:capture-region:1200x800",
    );
    expect(restoreBox(JSON.stringify(box), 50, 50)).toBeUndefined();
    expect(
      restoreBox(JSON.stringify({ ...box, epoch: 0 }), 50, 50),
    ).toBeUndefined();
    expect(restoreBox(rememberedRegion(box), 50, 50)).toEqual(box);
  });
  it("按原图像素而非 CSS 像素裁剪并约束指针越界", () => {
    const img = {
      naturalWidth: 1800,
      naturalHeight: 1200,
      getBoundingClientRect: () => ({
        left: 8,
        top: 4,
        width: 720,
        height: 480,
      }),
    } as HTMLImageElement;
    expect(pixel({ clientX: 13, clientY: 8 }, img)).toEqual({ x: 13, y: 10 });
    expect(pixel({ clientX: -5, clientY: 600 }, img)).toEqual({
      x: 0,
      y: 1200,
    });
  });
});
