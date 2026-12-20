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
export type Part = {
  image: HTMLImageElement;
  skip: number;
  trimPrevious?: number;
};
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
export const fontUnit = 5;
export const mosaicUnit = 4;
export const fontSize = (m: Mark) => Math.max(14, m.width * fontUnit);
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

// Input is in source pixels. Restrict the length along the chosen ray,
// so a screen edge cannot distort the snapped angle or the aspect ratio.
export function constrain(kind: Tool, start: Point, end: Point, b: Box): Point {
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const roomX = dx < 0 ? start.x - b.x : b.x + b.w - start.x;
  const roomY = dy < 0 ? start.y - b.y : b.y + b.h - start.y;
  if (kind === "arrow" || kind === "line") {
    const step = Math.PI / 12;
    const angle = Math.round(Math.atan2(dy, dx) / step) * step;
    const x = Math.cos(angle),
      y = Math.sin(angle);
    const length = Math.min(
      Math.hypot(dx, dy),
      Math.abs(x) < 1e-8 ? Infinity : roomX / Math.abs(x),
      Math.abs(y) < 1e-8 ? Infinity : roomY / Math.abs(y),
    );
    return {
      x: start.x + Math.round(length * x),
      y: start.y + Math.round(length * y),
    };
  }
  if (["rect", "ellipse", "lens", "crop"].includes(kind)) {
    const size = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), roomX, roomY);
    return {
      x: start.x + (dx < 0 ? -size : size),
      y: start.y + (dy < 0 ? -size : size),
    };
  }
  return end;
}
export function sourceDelta(turn: number, { x, y }: Point): Point {
  return [
    { x, y },
    { x: y, y: -x },
    { x: -x, y: -y },
    { x: -y, y: x },
  ][turn];
}
export function nextNumber(scene: Scene) {
  return String(
    1 +
      scene.marks.reduce(
        (n, m) => (m.kind === "step" ? Math.max(n, Number(m.text)) : n),
        0,
      ),
  );
}
