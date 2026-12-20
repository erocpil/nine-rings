import { clamp } from "./geometry";

// 0 is the live fit mode. The small steps also work for tall stitched shots.
export const zoomSteps = [
  0.05, 0.1, 0.125, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8,
];

export function stepZoom(zoom: number, fit: number, direction: 1 | -1) {
  const scale = zoom || fit;
  const steps = direction === 1 ? zoomSteps : zoomSteps.slice().reverse();
  const next = steps.find((value) => (value - scale) * direction > 0.001);
  if (direction < 0 && scale <= zoomSteps[0] && fit < scale) return 0;
  return next ?? zoom;
}

// Scroll offsets are in CSS pixels. Account for the centering margin when
// the image was smaller than the viewport along just one axis.
export function zoomScroll(
  oldView: number,
  newView: number,
  oldImage: number,
  newImage: number,
  scroll: number,
  pointer?: number,
) {
  if (!oldImage || newImage <= newView) return 0;
  const leading = Math.max(0, (oldView - oldImage) / 2);
  const fraction = clamp(
    (scroll + (pointer ?? oldView / 2) - leading) / oldImage,
    1,
  );
  return clamp(
    fraction * newImage - (pointer ?? newView / 2),
    newImage - newView,
  );
}
