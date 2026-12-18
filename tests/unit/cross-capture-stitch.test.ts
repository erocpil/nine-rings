import { describe, expect, it } from "vitest";
import { join, overlap, uncropped } from "../../src/apps/cross/capture/stitch";
import { initial } from "../../src/apps/cross/capture/scene";

describe("长截图拼接", () => {
  const rows = (a: number[]) => new Uint32Array(a);
  it("对重复行、空白、重复截图和短边界采用保守结果", () => {
    const a = [0, 1, 2, 0, 1, 2, 0, 1, 3, 4, 5];
    expect(overlap(rows([11, ...a]), rows([...a, 7]))).toBe(a.length);
    expect(overlap(rows(a), rows(a))).toBe(0);
    expect(overlap(rows(a), rows([]))).toBe(0);
    expect(overlap(rows(a), rows([3, 4, 5, 6]))).toBe(0);
    expect(
      overlap(rows(Array(12).fill(1)), rows([...Array(12).fill(1), 3])),
    ).toBe(0);
  });
  it("拼接时核对原始尺寸和画布上限，已裁剪的图需先撤销", () => {
    const image = {
      naturalWidth: 1080,
      naturalHeight: 1200,
    } as HTMLImageElement;
    const scene = initial(image).now;
    const result = join(scene, { image, skip: 300 });
    expect(uncropped(result)).toBe(true);
    expect(result.bounds.h).toBe(2100);
    expect(scene.parts.length).toBe(1);
    for (const skip of [1200, -1, 1.5])
      expect(() => join(scene, { image, skip })).toThrow();
    expect(() => join({ ...scene, turn: 1 }, { image, skip: 0 })).toThrow();
    expect(() =>
      join(
        { ...scene, bounds: { ...scene.bounds, w: 800 } },
        { image, skip: 0 },
      ),
    ).toThrow();
    const huge = {
      naturalWidth: 5120,
      naturalHeight: 3600,
    } as HTMLImageElement;
    expect(() => join(initial(huge).now, { image: huge, skip: 300 })).toThrow(
      /上限/,
    );
  });
});
