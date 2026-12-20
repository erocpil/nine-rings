import { describe, expect, it } from "vitest";
import { edges, resizeMark } from "../../src/apps/cross/capture/handles";
import {
  initial,
  markBox,
  sourceDelta,
  viewBox,
  type Mark,
} from "../../src/apps/cross/capture/scene";

const base = initial({
  naturalWidth: 600,
  naturalHeight: 480,
} as HTMLImageElement).now;
const scene = { ...base, bounds: { x: 53, y: 39, w: 400, h: 320 } };
const original: Mark = {
  kind: "rect",
  color: "#ed4141",
  width: 5,
  points: [
    { x: 280, y: 90 },
    { x: 125, y: 254 },
  ],
};

describe("旋转和裁剪后的标注控制点", () => {
  it("四种方向下按屏幕边缘或角点调整，只改变对应边界且不改变原标注", () => {
    for (const kind of [
      "rect",
      "ellipse",
      "highlight",
      "mask",
      "mosaic",
      "lens",
    ] as const) {
      for (let turn = 0; turn < 4; turn++) {
        const s = { ...scene, turn };
        const m = { ...original, kind };
        const box = viewBox(s, markBox(m));
        for (const handle of edges) {
          const next = resizeMark(
            s,
            m,
            handle,
            sourceDelta(turn, { x: 7, y: 13 }),
          );
          const result = viewBox(s, markBox(next));
          expect(result).toEqual({
            x: box.x + (handle.includes("w") ? 7 : 0),
            y: box.y + (handle.includes("n") ? 13 : 0),
            w:
              box.w +
              (handle.includes("w") ? -7 : handle.includes("e") ? 7 : 0),
            h:
              box.h +
              (handle.includes("n") ? -13 : handle.includes("s") ? 13 : 0),
          });
          expect(markBox(m)).toEqual({ x: 125, y: 90, w: 155, h: 164 });
        }
      }
    }
  });
  it("越过对边时保留一个像素，Shift 和超出边界的拖动不破坏裁剪范围", () => {
    expect(
      markBox(resizeMark(scene, original, "nw", { x: 900, y: 900 })),
    ).toEqual({ x: 279, y: 253, w: 1, h: 1 });
    expect(
      markBox(resizeMark(scene, original, "se", { x: -900, y: -900 })),
    ).toEqual({ x: 125, y: 90, w: 1, h: 1 });
    expect(
      markBox(resizeMark(scene, original, "ne", { x: 900, y: -900 })),
    ).toEqual({ x: 125, y: 39, w: 328, h: 215 });
    expect(
      markBox(resizeMark(scene, original, "se", { x: 900, y: 900 }, true)),
    ).toEqual({ x: 125, y: 90, w: 269, h: 269 });
    expect(resizeMark(scene, original, "w", { x: 0, y: 25 })).toBe(original);
    expect(resizeMark(scene, original, "n", { x: 0, y: 0 })).toBe(original);
    expect(resizeMark(scene, original, "end", { x: 10, y: 20 })).toBe(original);
  });
  it("端点各自移动、吸附和限位，零长度、无效控制点以及文字笔迹不写入历史", () => {
    for (const kind of ["line", "arrow"] as const) {
      const m = { ...original, kind };
      expect(resizeMark(scene, m, "start", { x: 500, y: -800 }).points).toEqual(
        [{ x: 453, y: 39 }, m.points[1]],
      );
      expect(
        resizeMark(scene, m, "end", { x: 60, y: -161 }, true).points,
      ).toEqual([m.points[0], { x: 185, y: 90 }]);
      expect(resizeMark(scene, m, "end", { x: 155, y: -164 })).toBe(m);
      expect(resizeMark(scene, m, "nw", { x: 20, y: 20 })).toBe(m);
    }
    for (const kind of ["text", "step", "pen"] as const) {
      const m = { ...original, kind };
      expect(resizeMark(scene, m, "e", { x: 30, y: 0 })).toBe(m);
      const single = { ...m, points: [m.points[0]] };
      expect(resizeMark(scene, single, "start", { x: 30, y: 0 })).toBe(single);
    }
  });
});
