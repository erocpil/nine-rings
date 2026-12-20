import { clamp, frame, type Box } from "./geometry";
import { dimensions, markBox, toSource, viewBox, type Scene } from "./scene";

export const previewPixels = 3_500_000;

// The viewport and the returned rectangle use image pixels *after* rotation.
// Reuse a small margin when panning, without ever allocating a zoom-sized PNG.
export function detailRegion(scene: Scene, visible: Box): Box | undefined {
  const { w, h } = dimensions(scene);
  const width = Math.min(w, Math.ceil(visible.w) + 1);
  const height = Math.min(h, Math.ceil(visible.h) + 1);
  if (width * height > previewPixels) return;
  let padding = 128;
  while ((width + 2 * padding) * (height + 2 * padding) > previewPixels)
    padding = Math.floor(padding / 2);
  const region = {
    x: 0,
    y: 0,
    w: Math.min(w, width + 2 * padding),
    h: Math.min(h, height + 2 * padding),
  };
  region.x = clamp(Math.floor(visible.x) - padding, w - region.w);
  region.y = clamp(Math.floor(visible.y) - padding, h - region.h);

  // A lens or mosaic samples marks painted before it. Walk backwards so an
  // earlier effect needed by a later one has its full input too. Fall back
  // to the whole-image preview if that dependency chain exceeds the budget.
  for (let i = scene.marks.length - 1; i >= 0; i--) {
    const mark = scene.marks[i];
    if (mark.kind !== "lens" && mark.kind !== "mosaic") continue;
    const b = viewBox(scene, markBox(mark));
    if (
      b.x >= region.x + region.w ||
      b.x + b.w <= region.x ||
      b.y >= region.y + region.h ||
      b.y + b.h <= region.y
    )
      continue;
    const right = Math.max(region.x + region.w, Math.min(w, b.x + b.w));
    const bottom = Math.max(region.y + region.h, Math.min(h, b.y + b.h));
    region.x = Math.min(region.x, Math.max(0, b.x));
    region.y = Math.min(region.y, Math.max(0, b.y));
    region.w = right - region.x;
    region.h = bottom - region.y;
    if (region.w * region.h > previewPixels) return;
  }
  return region;
}

// Reuse the painter's existing crop transform. Never change the actual crop,
// the original mark coordinates or the scene used by undo and export.
export function detailScene(scene: Scene, region: Box): Scene {
  const end = { x: region.x + region.w, y: region.y + region.h };
  return {
    ...scene,
    bounds: frame(toSource(scene, region), toSource(scene, end)),
  };
}
