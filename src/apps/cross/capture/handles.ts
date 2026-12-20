import { clamp, type Point } from "./geometry";
import {
  constrain,
  markBox,
  sourceDelta,
  type Mark,
  type Scene,
} from "./scene";

export const handles = {
  start: "起点",
  end: "终点",
  nw: "左上角",
  n: "上边",
  ne: "右上角",
  e: "右边",
  se: "右下角",
  s: "下边",
  sw: "左下角",
  w: "左边",
};

export type Handle = keyof typeof handles;
export const edges = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;

export function handleOf(target: EventTarget | null): Handle | undefined {
  const handle = target instanceof HTMLElement && target.dataset.markHandle;
  return handle && Object.prototype.hasOwnProperty.call(handles, handle)
    ? (handle as Handle)
    : undefined;
}

export function isSegment(m: Mark) {
  return m.kind === "arrow" || m.kind === "line";
}

export function isArea(m: Mark) {
  return ["rect", "ellipse", "highlight", "mask", "mosaic", "lens"].includes(
    m.kind,
  );
}

// The handle name follows the display. Only the direction needs unrotating:
// deltas, bounds and the immutable original vertices are all in source pixels.
export function resizeMark(
  scene: Scene,
  mark: Mark,
  handle: Handle,
  delta: Point,
  snap = false,
): Mark {
  if ((!delta.x && !delta.y) || mark.points.length !== 2) return mark;
  const bounds = scene.bounds;
  if (handle === "start" || handle === "end") {
    if (!isSegment(mark)) return mark;
    const index = handle === "start" ? 0 : 1;
    const moving = mark.points[index],
      fixed = mark.points[1 - index];
    let point = {
      x: bounds.x + clamp(moving.x + delta.x - bounds.x, bounds.w),
      y: bounds.y + clamp(moving.y + delta.y - bounds.y, bounds.h),
    };
    if (snap) point = constrain(mark.kind, fixed, point, bounds);
    if (mark.points.some((p) => p.x === point.x && p.y === point.y))
      return mark;
    return { ...mark, points: index ? [fixed, point] : [point, fixed] };
  }
  if (!isArea(mark)) return mark;
  const dir = sourceDelta(scene.turn, {
    x: handle.includes("w") ? -1 : handle.includes("e") ? 1 : 0,
    y: handle.includes("n") ? -1 : handle.includes("s") ? 1 : 0,
  });
  const b = markBox(mark);
  const moving = {
    x: dir.x < 0 ? b.x : b.x + b.w,
    y: dir.y < 0 ? b.y : b.y + b.h,
  };
  const fixed = {
    x: dir.x < 0 ? b.x + b.w : b.x,
    y: dir.y < 0 ? b.y + b.h : b.y,
  };
  // Do not flip or collapse the shape when crossing the opposite edge.
  const axis = (
    sign: number,
    original: number,
    opposite: number,
    change: number,
    min: number,
    span: number,
  ) =>
    sign < 0
      ? Math.max(min, Math.min(opposite - 1, original + change))
      : sign > 0
        ? Math.min(min + span, Math.max(opposite + 1, original + change))
        : original;
  let point = {
    x: axis(dir.x, moving.x, fixed.x, delta.x, bounds.x, bounds.w),
    y: axis(dir.y, moving.y, fixed.y, delta.y, bounds.y, bounds.h),
  };
  if (snap && dir.x && dir.y) point = constrain("rect", fixed, point, bounds);
  if (point.x === moving.x && point.y === moving.y) return mark;
  return {
    ...mark,
    points: mark.points.map((p) => ({
      x: p.x === moving.x ? point.x : p.x,
      y: p.y === moving.y ? point.y : p.y,
    })),
  };
}
