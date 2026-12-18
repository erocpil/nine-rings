import { adjust, clamp, frame, type Box, type Point } from "./geometry";

export const tools = {
  select: "选择",
  arrow: "箭头",
  line: "直线",
  rect: "矩形",
  ellipse: "椭圆",
  text: "文字",
  pen: "画笔",
  highlight: "高亮",
  step: "编号",
  mask: "遮盖",
  mosaic: "马赛克",
  lens: "放大镜",
  crop: "裁剪",
};
export type Tool = keyof typeof tools;
export type Mark = {
  kind: Exclude<Tool, "select" | "crop">;
  points: Point[];
  color: string;
  width: number;
  text?: string;
  createdTurn?: number;
};
export type Part = { image: HTMLImageElement; skip: number };
export type Scene = { parts: Part[]; bounds: Box; turn: number; marks: Mark[] };
export type History = { past: Scene[]; now: Scene; future: Scene[] };
export function initial(image: HTMLImageElement): History {
  return {
    past: [],
    now: {
      parts: [{ image, skip: 0 }],
      bounds: { x: 0, y: 0, w: image.naturalWidth, h: image.naturalHeight },
      marks: [],
      turn: 0,
    },
    future: [],
  };
}
export function record(h: History, now: Scene): History {
  return { past: [...h.past.slice(-79), h.now], now, future: [] };
}
export function travel(h: History, redo: boolean): History {
  const source = redo ? h.future : h.past;
  const now = source[source.length - 1];
  if (!now) return h;
  return redo
    ? { now, past: [...h.past, h.now], future: source.slice(0, -1) }
    : { now, past: source.slice(0, -1), future: [...h.future, h.now] };
}
export function dimensions({ turn, bounds: { w, h } }: Scene) {
  return turn % 2 ? { w: h, h: w } : { w, h };
}
// Coordinates of marks always refer to the original, unrotated image.
export function toSource({ bounds: b, turn }: Scene, p: Point): Point {
  const [x, y] = [
    [p.x, p.y],
    [p.y, b.h - p.x],
    [b.w - p.x, b.h - p.y],
    [b.w - p.y, p.x],
  ][turn];
  return { x: b.x + clamp(x, b.w), y: b.y + clamp(y, b.h) };
}
export function toView({ bounds: b, turn }: Scene, p: Point): Point {
  const x = p.x - b.x,
    y = p.y - b.y;
  return [
    { x, y },
    { x: b.h - y, y: x },
    { x: b.w - x, y: b.h - y },
    { x: y, y: b.w - x },
  ][turn];
}
export function viewBox(s: Scene, b: Box): Box {
  return frame(toView(s, b), toView(s, { x: b.x + b.w, y: b.y + b.h }));
}
export const fontSize = (m: Mark) => Math.max(14, m.width * 5);
export function markBox(m: Mark): Box {
  const p = m.points[0];
  if (m.kind === "text") {
    const size = fontSize(m);
    const w = Math.ceil(
      Array.from(m.text ?? "").reduce(
        (n, c) => n + (c.charCodeAt(0) > 255 ? 1 : 0.62),
        0,
      ) * size,
    );
    const h = Math.ceil(size * 1.3);
    const { x, y } = p;
    return [
      { x, y, w, h },
      { x, y: y - w, w: h, h: w },
      { x: x - w, y: y - h, w, h },
      { x: x - h, y, w: h, h: w },
    ][m.createdTurn ?? 0];
  }
  if (m.kind === "step") {
    const r = fontSize(m);
    return { x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 };
  }
  let x = p.x,
    y = p.y,
    right = x,
    bottom = y;
  for (const q of m.points) {
    x = Math.min(x, q.x);
    y = Math.min(y, q.y);
    right = Math.max(right, q.x);
    bottom = Math.max(bottom, q.y);
  }
  return { x, y, w: right - x, h: bottom - y };
}
export function hit(m: Mark, p: Point, tolerance: number) {
  const b = markBox(m),
    r = tolerance + m.width / 2;
  if (
    p.x < b.x - r ||
    p.x > b.x + b.w + r ||
    p.y < b.y - r ||
    p.y > b.y + b.h + r
  )
    return false;
  if (!["line", "arrow", "pen"].includes(m.kind)) return true;
  return m.points.some((a, i) => {
    const q = m.points[i + 1] ?? a;
    const dx = q.x - a.x,
      dy = q.y - a.y;
    const t = clamp(
      ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1),
      1,
    );
    return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y) <= r;
  });
}
export function moveMark(m: Mark, delta: Point, bounds: Box): Mark {
  const b = markBox(m);
  const moved = adjust(
    { ...b, x: b.x - bounds.x, y: b.y - bounds.y },
    "move",
    delta,
    bounds.w,
    bounds.h,
  );
  return {
    ...m,
    points: m.points.map((p) => ({
      x: p.x + moved.x + bounds.x - b.x,
      y: p.y + moved.y + bounds.y - b.y,
    })),
  };
}
export function replace(s: Scene, index: number, m?: Mark): Scene {
  const marks = s.marks.slice();
  if (m) marks[index] = m;
  else marks.splice(index, 1);
  return { ...s, marks };
}
