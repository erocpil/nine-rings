export type Point = { x: number; y: number };
export type Box = Point & { w: number; h: number };
export const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
export function frame(a: Point, b: Point): Box {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
}
export function adjust(
  box: Box,
  edge: string,
  delta: Point,
  width: number,
  height: number,
): Box {
  if (edge === "move")
    return {
      ...box,
      x: clamp(box.x + delta.x, width - box.w),
      y: clamp(box.y + delta.y, height - box.h),
    };
  const right = box.x + box.w,
    bottom = box.y + box.h;
  return frame(
    {
      x: edge.includes("w") ? clamp(box.x + delta.x, width) : box.x,
      y: edge.includes("n") ? clamp(box.y + delta.y, height) : box.y,
    },
    {
      x: edge.includes("e") ? clamp(right + delta.x, width) : right,
      y: edge.includes("s") ? clamp(bottom + delta.y, height) : bottom,
    },
  );
}
export function pixel(
  e: { clientX: number; clientY: number },
  image: HTMLImageElement,
): Point {
  const r = image.getBoundingClientRect();
  return {
    x: clamp(
      Math.round(((e.clientX - r.left) * image.naturalWidth) / r.width),
      image.naturalWidth,
    ),
    y: clamp(
      Math.round(((e.clientY - r.top) * image.naturalHeight) / r.height),
      image.naturalHeight,
    ),
  };
}
// Bump when a still's layout contract changes so a box drawn on an older
// capture of the same pixel size cannot restore onto a later image.
// The key is format version × pixel size only; it does not identify a display,
// so same-resolution monitors share one remembered region.
export const REGION_MEMORY_EPOCH = 1;
export function regionMemoryKey(width: number, height: number) {
  return (
    "cross:capture-region:" + REGION_MEMORY_EPOCH + ":" + width + "x" + height
  );
}
export function rememberedRegion(box: Box) {
  return JSON.stringify({ ...box, epoch: REGION_MEMORY_EPOCH });
}
export function restoreBox(
  raw: string | null,
  width: number,
  height: number,
): Box | undefined {
  try {
    const b = JSON.parse(raw ?? "null");
    if (
      b &&
      b.epoch === REGION_MEMORY_EPOCH &&
      [b.x, b.y, b.w, b.h].every(Number.isSafeInteger) &&
      b.x >= 0 &&
      b.y >= 0 &&
      b.w > 0 &&
      b.h > 0 &&
      b.x + b.w <= width &&
      b.y + b.h <= height
    )
      return { x: b.x, y: b.y, w: b.w, h: b.h };
  } catch {
    /* corrupt preference */
  }
}
export const toPNG = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("无法生成 PNG"))),
      "image/png",
    ),
  );

export function arrowDelta(key: string, fast: boolean): Point | undefined {
  const n = fast ? 10 : 1;
  switch (key) {
    case "ArrowLeft":
      return { x: -n, y: 0 };
    case "ArrowRight":
      return { x: n, y: 0 };
    case "ArrowUp":
      return { x: 0, y: -n };
    case "ArrowDown":
      return { x: 0, y: n };
  }
}

// A numeric size is exact. Slide the box back inside the image when needed.
export function resizeBox(
  b: Box,
  w: number,
  h: number,
  size: { w: number; h: number },
): Box | undefined {
  if (
    !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) ||
    w <= 0 ||
    h <= 0 ||
    w > size.w ||
    h > size.h
  )
    return;
  return { x: Math.min(b.x, size.w - w), y: Math.min(b.y, size.h - h), w, h };
}
