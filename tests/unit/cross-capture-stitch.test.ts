import { describe, expect, it } from "vitest";
import {
  fitCandidateOverlap,
  join,
  maxTrim,
  minOverlap,
  overlap,
  stitchLimit,
  uncropped,
} from "../../src/apps/cross/capture/stitch";
import { align } from "../../src/apps/cross/capture/alignment";
import { initial, record, travel } from "../../src/apps/cross/capture/scene";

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

describe("接拍内容定位", () => {
  const bands = (row: (y: number, band: number) => number, h = 200) =>
    Array.from({ length: 5 }, (_, i) =>
      Uint32Array.from({ length: h }, (_, y) => row(y, i)),
    );
  const scroll = (dy: number, top = 0, bottom = 0) =>
    bands((y, i) =>
      y < top || y >= 200 - bottom ? 5000 + y : 1000 * i + y + dy,
    );
  it("原始像素对齐，忽略固定顶栏、底栏、侧栏和局部动态内容", () => {
    for (const dy of [1, 10, 67, 125]) {
      expect(align(scroll(0), scroll(dy))).toEqual({
        kind: "matched",
        overlap: 200 - dy,
        trim: 0,
      });
      for (const [top, bottom] of [
        [20, 0],
        [0, 21],
        [18, 24],
      ]) {
        const a = scroll(0, top, bottom),
          b = scroll(dy, top, bottom);
        a[1] = b[1] = Uint32Array.from({ length: 200 }, (_, y) => y * 7);
        a[0].fill(71);
        b[0].fill(71);
        b[4].fill(5, 30, 140);
        expect(align(a, b)).toEqual({
          kind: "matched",
          overlap: 200 - dy,
          trim: bottom,
        });
      }
    }
  });
  it("少量重复文字和动态侧栏不干扰定位", () => {
    const text = (dy: number) =>
      bands((y, i) =>
        i === 0 ? dy : (y + dy) % 20 >= 12 ? 0 : (y + dy) * 5 + i,
      );
    expect(align(text(0), text(63))).toEqual({
      kind: "matched",
      overlap: 137,
      trim: 0,
    });
  });
  it("区分重复、上滚和没有可靠匹配的图像，不把平铺图案误判为滚动", () => {
    expect(align(scroll(1), scroll(1)).kind).toBe("same");
    const caret = scroll(1);
    caret[3].fill(10, 101, 110);
    expect(align(scroll(1), caret).kind).toBe("same");
    expect(align(scroll(70, 10, 20), scroll(10, 10, 20)).kind).toBe("reverse");
    for (const [a, b] of [
      [scroll(0), scroll(195)],
      [scroll(10), scroll(500)],
      [scroll(0), bands((y) => y, 5)],
      [bands((y) => y % 5), bands((y) => (y + 1) % 5)],
      [bands(() => 0), bands(() => 9)],
      [[], []],
    ])
      expect(align(a, b)).toEqual({ kind: "manual", overlap: 0, trim: 0 });
    const unsteady = scroll(30);
    unsteady[0] = unsteady[1] = unsteady[2] = new Uint32Array(200);
    expect(align(scroll(0), unsteady).kind).toBe("manual");
    const mixed = bands((y, i) =>
      i === 4 ? 42 : y + 1000 * i + (i < 2 ? 41 : 43),
    );
    expect(align(scroll(0), mixed).kind).toBe("manual");
  });
  it("高分辨率滚动时只裁最后一段，撤销后恢复上段底部，保留标注区域", () => {
    const image = {
      naturalWidth: 600,
      naturalHeight: 1000,
    } as HTMLImageElement;
    const first = initial(image);
    const second = record(
      first,
      join(first.now, { image, skip: 600, trimPrevious: 50 }),
    );
    const third = record(
      second,
      join(second.now, { image, skip: 750, trimPrevious: 50 }),
    );
    expect(third.now.bounds.h).toBe(1550);
    expect(uncropped(third.now)).toBe(true);
    expect(maxTrim(third.now)).toBe(249);
    expect(travel(third, false).now).toBe(second.now);
    expect(second.now.bounds.h).toBe(1350);
    expect(first.now.parts[0].trimPrevious).toBeUndefined();
    for (const trimPrevious of [-1, 0.5, 250, NaN])
      expect(() => join(third.now, { image, skip: 0, trimPrevious })).toThrow(
        /重叠/,
      );
    expect(() =>
      join(third.now, { image, skip: 800, trimPrevious: 200 }),
    ).toThrow(/重叠/);
    const marked = {
      ...second.now,
      marks: [
        {
          kind: "step" as const,
          color: "red",
          width: 1,
          points: [{ x: 10, y: 10 }],
        },
      ],
    };
    expect(maxTrim(marked)).toBe(0);
    expect(() => join(marked, { image, skip: 20, trimPrevious: 10 })).toThrow(
      /重叠/,
    );
    expect(join(marked, { image, skip: 30 }).marks).toBe(marked.marks);
    expect(() =>
      join(first.now, { image: { ...image, naturalWidth: 599 }, skip: 0 }),
    ).toThrow(/尺寸/);
  });
  it("高度与解码像素数分别设限，恰好触顶时仍可导出", () => {
    const image = {
      naturalWidth: 100,
      naturalHeight: 8192,
    } as HTMLImageElement;
    const initialScene = initial(image).now;
    const scene = join(initialScene, { image, skip: 0 });
    expect(scene.bounds.h).toBe(16384);
    expect(stitchLimit(scene)).toMatch(/上限/);
    expect(() =>
      join(join(initialScene, { image, skip: 1 }), { image, skip: 8000 }),
    ).toThrow(/上限/);
    const large = { ...image, naturalWidth: 2048 };
    expect(stitchLimit(initial(large).now)).toBeUndefined();
    expect(
      stitchLimit(join(initial(large).now, { image: large, skip: 8000 })),
    ).toMatch(/上限/);
  });
  it("接近高度上限时把不可行的自动重叠夹到合法下限，无解时仍拒绝", () => {
    const image = {
      naturalWidth: 100,
      naturalHeight: 1000,
    } as HTMLImageElement;
    const tall = {
      ...initial(image).now,
      bounds: { ...initial(image).now.bounds, h: 16000 },
      parts: Array.from({ length: 16 }, () => ({ image, skip: 0 })),
    };
    expect(minOverlap(tall, 1000)).toBe(616);
    expect(fitCandidateOverlap(tall, 1000, 0, 0)).toEqual({
      overlap: 616,
      trim: 0,
      clamped: true,
    });
    expect(fitCandidateOverlap(tall, 1000, 700, 10)).toEqual({
      overlap: 700,
      trim: 10,
      clamped: false,
    });
    expect(join(tall, { image, skip: 616 }).bounds.h).toBe(16384);
    const full = { ...tall, bounds: { ...tall.bounds, h: 16384 } };
    expect(() => fitCandidateOverlap(full, 1000, 0, 0)).toThrow(/上限/);
  });
});
