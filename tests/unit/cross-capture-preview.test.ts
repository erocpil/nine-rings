import { describe, expect, it } from "vitest";
import {
  detailRegion,
  detailScene,
  previewPixels,
} from "../../src/apps/cross/capture/preview";
import {
  dimensions,
  initial,
  toSource,
  viewBox,
  type Mark,
} from "../../src/apps/cross/capture/scene";

const original = initial({
  naturalWidth: 3456,
  naturalHeight: 2234,
} as HTMLImageElement).now;
const effect = (kind: Mark["kind"], x: number, w: number): Mark => ({
  kind,
  points: [
    { x, y: 20 },
    { x: x + w, y: 415 },
  ],
  color: "#ed4141",
  width: 5,
});

describe("高分辨率标注预览", () => {
  it("不同缩放和滚动位置都覆盖完整视区，边缘不超出原图或预览预算", () => {
    for (const scale of [1, 1.25, 1.5, 2, 4, 8]) {
      for (const size of [
        [1728, 820],
        [1140, 690],
        [2320, 1500],
      ]) {
        const w = size[0] / scale,
          h = size[1] / scale;
        for (const offset of [0, 0.31, 0.5, 0.77, 1]) {
          const x = (3456 - w) * offset,
            y = (2234 - h) * (1 - offset);
          const result = detailRegion(original, { x, y, w, h })!;
          expect(result.x).toBeGreaterThanOrEqual(0);
          expect(result.y).toBeGreaterThanOrEqual(0);
          expect(result.x).toBeLessThanOrEqual(x);
          expect(result.y).toBeLessThanOrEqual(y);
          expect(result.x + result.w).toBeGreaterThanOrEqual(x + w);
          expect(result.y + result.h).toBeGreaterThanOrEqual(y + h);
          expect(result.x + result.w).toBeLessThanOrEqual(3456);
          expect(result.y + result.h).toBeLessThanOrEqual(2234);
          expect(result.w * result.h).toBeLessThanOrEqual(previewPixels);
          expect(Object.values(result).every(Number.isInteger)).toBe(true);
        }
      }
    }
    const tall = { ...original, bounds: { x: 0, y: 0, w: 900, h: 16384 } };
    const end = detailRegion(tall, { x: 0, y: 15884, w: 900, h: 500 })!;
    expect(end.x).toBe(0);
    expect(end.w).toBe(900);
    expect(end.y + end.h).toBe(16384);
  });

  it("四个旋转方向均复用原图与标注，预览坐标对应同一裁剪落点", () => {
    const bounds = { x: 217, y: 62, w: 2814, h: 1996 };
    for (let turn = 0; turn < 4; turn++) {
      const scene = { ...original, bounds, turn };
      const region = detailRegion(scene, { x: 428, y: 777, w: 610, h: 415 })!;
      const part = detailScene(scene, region);
      expect(viewBox(scene, part.bounds)).toEqual(region);
      expect(dimensions(part)).toEqual({ w: region.w, h: region.h });
      expect(toSource(part, { x: 81, y: 103 })).toEqual(
        toSource(scene, { x: region.x + 81, y: region.y + 103 }),
      );
      expect(part.parts).toBe(original.parts);
      expect(part.marks).toBe(scene.marks);
      expect(scene.bounds).toEqual({ x: 217, y: 62, w: 2814, h: 1996 });
    }
  });

  it("跨视区的放大镜和马赛克沿绘制顺序包含依赖，支持边缘裁剪与超限回退", () => {
    const visible = { x: 1010, y: 200, w: 320, h: 180 };
    const marks = [
      effect("mosaic", -42, 580),
      effect("lens", 500, 500),
      effect("rect", 0, 3456),
      effect("mosaic", 2400, 300),
    ];
    const region = detailRegion({ ...original, marks }, visible)!;
    expect(region.x).toBe(0);
    expect(region.y).toBe(20);
    expect(region.w).toBeLessThan(2400);
    expect(
      detailRegion(original, { ...visible, w: 2800, h: 1600 }),
    ).toBeUndefined();
    const giant = {
      ...effect("lens", 0, 3310),
      points: [
        { x: 0, y: 0 },
        { x: 3310, y: 2100 },
      ],
    };
    expect(
      detailRegion({ ...original, marks: [giant] }, visible),
    ).toBeUndefined();
  });
});
