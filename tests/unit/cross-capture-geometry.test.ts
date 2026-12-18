import { describe, it, expect } from "vitest";
import {
  adjust,
  frame,
  pixel,
  restoreBox,
} from "../../src/apps/cross/capture/geometry";
describe("独立截屏选区", () => {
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
    expect(restoreBox(JSON.stringify(box), 50, 50)).toEqual(box);
    for (const value of [
      null,
      "{}",
      "bad",
      JSON.stringify({ ...box, w: 41 }),
      JSON.stringify({ ...box, y: -1 }),
      JSON.stringify({ ...box, x: 0.5 }),
      JSON.stringify({ ...box, h: 0 }),
    ])
      expect(restoreBox(value, 50, 50)).toBeUndefined();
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
