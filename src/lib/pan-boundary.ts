/** Stop outward motion at a boundary, but let old out-of-range positions move
 * inward without jumping. Each axis is independent. */
export function constrainPanAxis(
  previous: number,
  requested: number,
  limit: number,
): number {
  if (![previous, requested, limit].every(Number.isFinite)) return previous;
  limit = Math.max(0, limit);
  if (previous > limit) return Math.min(previous, Math.max(-limit, requested));
  if (previous < -limit) return Math.max(previous, Math.min(limit, requested));
  return Math.max(-limit, Math.min(limit, requested));
}
/** Same inward recovery as `constrainPanAxis`, with independent start and end. */
export function constrainPanRange(
  previous: number,
  requested: number,
  min: number,
  max: number,
): number {
  if (![previous, requested, min, max].every(Number.isFinite)) return previous;
  if (min > max) [min, max] = [max, min];
  if (previous > max) return Math.min(previous, Math.max(min, requested));
  if (previous < min) return Math.max(previous, Math.min(max, requested));
  return Math.max(min, Math.min(max, requested));
}
/** Rest-layout pan range after `translate(...) scale(scale)` around the viewport center.
 * Smaller diagrams stay at the origin. Taller or wider diagrams can move until
 * either edge meets the viewport, including a top-aligned overflow. */
export function contentPanRange(
  contentStart: number,
  contentSize: number,
  viewportSize: number,
  scale: number,
  origin = viewportSize / 2,
): { min: number; max: number } {
  if (![contentStart, contentSize, viewportSize, scale, origin].every(Number.isFinite) || scale <= 0 || contentSize <= 0 || viewportSize <= 0) {
    return { min: 0, max: 0 };
  }
  if (contentSize * scale <= viewportSize) return { min: 0, max: 0 };
  const visualStart = origin + (contentStart - origin) * scale;
  const visualEnd = origin + (contentStart + contentSize - origin) * scale;
  const startAligned = -visualStart;
  const endAligned = viewportSize - visualEnd;
  return { min: Math.min(startAligned, endAligned) + 0, max: Math.max(startAligned, endAligned) + 0 };
}
export function visiblePanLimit(
  contentSize: number,
  viewportSize: number,
  visible = 24,
): number {
  return Math.max(
    0,
    (contentSize + viewportSize) / 2 -
      Math.min(visible, contentSize, viewportSize),
  );
}
