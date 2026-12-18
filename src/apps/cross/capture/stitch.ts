import { toPNG, type Box } from "./geometry";
import type { Scene, Part } from "./scene";

export type Scope = { box: Box; screenWidth: number; screenHeight: number };

// A row signature only locates candidate seams. Always preview the result.
// Match the suffix of the previous image against the new prefix in linear time.
export function overlap(before: Uint32Array, next: Uint32Array): number {
  if (!next.length || !before.length) return 0;
  const border = new Uint32Array(next.length);
  const advance = (i: number, row: number) => {
    while (i > 0 && (i === next.length || next[i] !== row)) i = border[i - 1];
    return i + (next[i] === row ? 1 : 0);
  };
  for (let i = 1; i < next.length; i++)
    border[i] = advance(border[i - 1], next[i]);
  let length = 0;
  for (const row of before) length = advance(length, row);
  if (
    length < 8 ||
    length === next.length ||
    new Set(next.subarray(0, length)).size < 3
  )
    return 0;
  return length;
}
function signatures(image: HTMLImageElement) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = image.naturalHeight;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(image, 0, 0, c.width, c.height);
  const bytes = ctx.getImageData(0, 0, c.width, c.height).data;
  const result = new Uint32Array(c.height);
  let index = 0;
  for (let y = 0; y < result.length; y++) {
    let hash = 2166136261;
    for (let x = 0; x < 256; x++)
      hash = Math.imul(hash ^ bytes[index++], 16777619);
    result[y] = hash;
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
    b.h === s.parts.reduce((sum, p) => sum + p.image.naturalHeight - p.skip, 0)
  );
}
export function join(s: Scene, part: Part): Scene {
  const { image, skip } = part;
  const previous = s.parts[s.parts.length - 1].image;
  if (
    !uncropped(s) ||
    image.naturalWidth !== previous.naturalWidth ||
    image.naturalHeight !== previous.naturalHeight
  )
    throw Error("画面尺寸变化，请保持同一显示器、窗口和缩放比例。");
  if (!Number.isInteger(skip) || skip < 0 || skip >= image.naturalHeight)
    throw Error("重叠高度超出范围。");
  const h = s.bounds.h + image.naturalHeight - skip;
  if (
    h > 16384 ||
    image.naturalWidth * image.naturalHeight * (s.parts.length + 1) >
      32 * 1024 * 1024
  )
    throw Error("拼接超出画布或内存上限，请分段导出。");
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
): Promise<Part> {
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
  const skip = overlap(signatures(previous), signatures(image));
  const part = { image, skip };
  join(s, part);
  return part;
}
