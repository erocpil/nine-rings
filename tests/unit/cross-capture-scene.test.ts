import { describe, it, expect } from "vitest";
import {
  dimensions,
  hit,
  initial,
  markBox,
  moveMark,
  record,
  replace,
  toSource,
  toView,
  travel,
  viewBox,
  type Mark,
} from "../../src/apps/cross/capture/scene";
const h = initial({
  naturalWidth: 1440,
  naturalHeight: 900,
} as HTMLImageElement);
const mark: Mark = {
  kind: "line",
  width: 2,
  points: [
    { x: 25, y: 10 },
    { x: 100, y: 95 },
  ],
  color: "#ff0000",
};
describe("截图标注原图坐标与历史", () => {
  it("裁剪和四种旋转角度的指针坐标可逆", () => {
    for (let turn = 0; turn < 4; turn++) {
      const s = { ...h.now, bounds: { x: 100, y: 22, w: 640, h: 480 }, turn };
      const p = { x: 155, y: 37 };
      expect(toSource(s, toView(s, p))).toEqual(p);
      expect(dimensions(s)).toEqual(
        turn % 2 ? { w: 480, h: 640 } : { w: 640, h: 480 },
      );
      expect(viewBox(s, s.bounds)).toEqual({ x: 0, y: 0, ...dimensions(s) });
    }
  });
  it("选中线段时忽略包围盒空白，移动不超出可见范围", () => {
    expect(hit(mark, { x: 25, y: 95 }, 1)).toBe(false);
    expect(hit(mark, { x: 50, y: 38 }, 1)).toBe(true);
    expect(hit(mark, { x: 500, y: 20 }, 1)).toBe(false);
    const moved = moveMark(mark, { x: 2000, y: -60 }, h.now.bounds);
    expect(markBox(moved)).toEqual({ x: 1365, y: 0, w: 75, h: 85 });
    expect(markBox({ ...mark, kind: "text", text: "中文a" }).w).toBeGreaterThan(
      28,
    );
    expect(markBox({ ...mark, kind: "step" }).w).toBe(28);
  });
  it("撤销后编辑废弃重做分支，历史上限不复制原图", () => {
    let history = record(h, replace(h.now, 0, mark));
    const previous = travel(history, false);
    expect(travel(previous, true).now.marks).toEqual([mark]);
    expect(travel(previous, false)).toBe(previous);
    expect(record(previous, h.now).future).toEqual([]);
    expect(replace(history.now, 0).marks).toEqual([]);
    for (let i = 0; i < 100; i++)
      history = record(history, { ...history.now, turn: i % 4 });
    expect(history.past.length).toBe(80);
    expect(history.past.every((s) => s.parts === h.now.parts)).toBe(true);
  });
});
