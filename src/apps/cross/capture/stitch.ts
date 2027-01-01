import { toPNG, type Box } from "./geometry";
import type { Scene, Part } from "./scene";
import { align, type Alignment } from "./alignment";
export { overlap } from "./alignment";

export type Scope = { box: Box; screenWidth: number; screenHeight: number };
export type Candidate = {
  image: HTMLImageElement;
  suggestion: Alignment;
  overlap: number;
  trim: number;
};
export const maxHeight = 16384;
const pixelLimit = 32 * 1024 * 1024;

function signatures(image: HTMLImageElement) {
  const c = document.createElement("canvas");
  const bands = 5,
    width = 16;
  c.width = bands * width;
  c.height = image.naturalHeight;
  const ctx = c.getContext("2d")!;
  // Keep every vertical pixel. Stay clear of the scrollbar at either edge.
  const edge = Math.floor(image.naturalWidth * 0.03);
  ctx.drawImage(
    image,
    edge,
    0,
    image.naturalWidth - edge * 2,
    c.height,
    0,
    0,
    c.width,
    c.height,
  );
  const bytes = ctx.getImageData(0, 0, c.width, c.height).data;
  const result = Array.from({ length: bands }, () => new Uint32Array(c.height));
  let index = 0;
  for (let y = 0; y < c.height; y++) {
    for (const band of result) {
      let hash = 2166136261;
      for (let x = 0; x < width * 4; x++)
        hash = Math.imul(hash ^ bytes[index++], 16777619);
      band[y] = hash;
    }
  }
  c.width = 0;
  return result;
}
export function uncropped(s: Scene) {
  const b = s.bounds;
  return (
    !s.turn &&
    !b.x &&
    !b.y &&
    b.w === s.parts[0].image.naturalWidth &&
    b.h ===
      s.parts.reduce(
        (sum, p) =>
          sum + p.image.naturalHeight - p.skip - (p.trimPrevious ?? 0),
        0,
      )
  );
}

export function stitchLimit(s: Scene) {
  const { naturalWidth: w, naturalHeight: h } = s.parts[0].image;
  if (!uncropped(s)) return "请在裁剪和旋转前拼接。";
  if (s.bounds.h >= maxHeight || w * h * (s.parts.length + 1) > pixelLimit)
    return "拼接超出画布或内存上限，请分段导出。";
}

export function maxTrim(s: Scene) {
  // Marks use absolute coordinates. Never trim the image out from under one.
  const last = s.parts[s.parts.length - 1];
  return s.marks.length ? 0 : last.image.naturalHeight - last.skip - 1;
}

/** Smallest overlap that keeps the joined height within `maxHeight`. */
export function minOverlap(s: Scene, partHeight: number) {
  return Math.max(0, s.bounds.h + partHeight - maxHeight);
}

/** Raise an auto-suggested overlap that would exceed the canvas before opening the seam UI. */
export function fitCandidateOverlap(
  s: Scene,
  partHeight: number,
  overlap: number,
  trim: number,
): { overlap: number; trim: number; clamped: boolean } {
  const min = minOverlap(s, partHeight);
  if (min > partHeight - 1) throw Error("拼接超出画布或内存上限，请分段导出。");
  if (overlap >= min) return { overlap, trim, clamped: false };
  return { overlap: min, trim: Math.min(trim, min), clamped: true };
}

export function join(s: Scene, part: Part): Scene {
  const { image, skip, trimPrevious: trim = 0 } = part;
  const previous = s.parts[s.parts.length - 1].image;
  if (
    image.naturalWidth !== previous.naturalWidth ||
    image.naturalHeight !== previous.naturalHeight
  )
    throw Error("画面尺寸变化，请保持同一显示器、窗口和缩放比例。");
  const limit = stitchLimit(s);
  if (limit) throw Error(limit);
  if (
    !Number.isInteger(skip) ||
    skip < 0 ||
    !Number.isInteger(trim) ||
    trim < 0 ||
    trim > maxTrim(s) ||
    skip + trim >= image.naturalHeight
  )
    throw Error("重叠高度超出范围。");
  const h = s.bounds.h + image.naturalHeight - skip - trim;
  if (h > maxHeight) throw Error("拼接超出画布或内存上限，请分段导出。");
  return { ...s, bounds: { ...s.bounds, h }, parts: [...s.parts, part] };
}
async function decode(blob: Blob) {
  const image = new Image();
  const url = URL.createObjectURL(blob);
  try {
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function nextPart(
  s: Scene,
  png: Blob,
  scope?: Scope,
): Promise<Candidate> {
  let image = await decode(png);
  if (scope) {
    if (
      image.naturalWidth !== scope.screenWidth ||
      image.naturalHeight !== scope.screenHeight
    )
      throw Error("屏幕尺寸已变，不能沿用上次选区。");
    const { x, y, w, h } = scope.box;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d")!.drawImage(image, x, y, w, h, 0, 0, w, h);
    const slice = await toPNG(c);
    c.width = 0;
    image = await decode(slice);
  }
  const previous = s.parts[s.parts.length - 1].image;
  if (
    image.naturalWidth !== previous.naturalWidth ||
    image.naturalHeight !== previous.naturalHeight
  )
    throw Error("画面尺寸变化，请保持同一显示器、窗口和缩放比例。");
  const suggestion = align(signatures(previous), signatures(image));
  if (suggestion.trim > maxTrim(s)) {
    suggestion.kind = "manual";
    suggestion.trim = 0;
  }
  const fitted = fitCandidateOverlap(s, image.naturalHeight, suggestion.overlap, suggestion.trim);
  if (fitted.clamped) {
    suggestion.kind = "manual";
    suggestion.overlap = fitted.overlap;
    suggestion.trim = fitted.trim;
  }
  const { overlap, trim } = fitted;
  join(s, { image, skip: overlap - trim, trimPrevious: trim });
  return { image, suggestion, overlap, trim };
}
