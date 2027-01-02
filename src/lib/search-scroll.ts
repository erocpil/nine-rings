interface Band { top: number; bottom: number }
export interface SearchRect extends Band { left: number; right: number }

/** Floating panel over a document viewport. `dodge` is absent once the user
 * has placed the panel. */
export interface SearchObstruction { rect: SearchRect; dodge?: (top: number) => void }

const CLEARANCE = 8;

const covers = (match: SearchRect, panel: SearchRect, shift = 0) =>
  match.left < panel.right && match.right > panel.left
  && match.top - shift < panel.bottom + CLEARANCE && match.bottom - shift > panel.top - CLEARANCE;

/** Choose a scroll offset that centers `match` in `view`, using the free band
 * above or below `panel` when the centered match would be covered. */
export function searchScrollOffset(
  match: SearchRect,
  view: Band,
  scroll: { top: number; max: number },
  panel?: SearchRect,
): { top: number; clear: boolean } {
  const centerIn = (band: Band) => Math.max(0, Math.min(scroll.max,
    scroll.top + (match.top + match.bottom - band.top - band.bottom) / 2));
  const centered = centerIn(view);
  if (!panel || !covers(match, panel, centered - scroll.top)) return { top: centered, clear: true };
  const height = match.bottom - match.top;
  const bands = [
    { top: view.top, bottom: Math.min(view.bottom, panel.top - CLEARANCE) },
    { top: Math.max(view.top, panel.bottom + CLEARANCE), bottom: view.bottom },
  ].filter(band => band.bottom - band.top >= height)
    .sort((a, b) => (b.bottom - b.top) - (a.bottom - a.top));
  for (const band of bands) {
    const top = centerIn(band);
    const shift = top - scroll.top;
    if (match.top - shift >= view.top && match.bottom - shift <= view.bottom && !covers(match, panel, shift)) return { top, clear: true };
  }
  return { top: centered, clear: false };
}

/** 将命中行居中到真正可见的正文区域；首尾由滚动边界限制。 */
export function centerSearchMatch(
  root: HTMLElement,
  line: { top: number; bottom: number; left?: number; right?: number },
  obscuredTop?: number,
  obstruction?: SearchObstruction,
): void {
  const bounds = root.getBoundingClientRect();
  const view = root.ownerDocument.defaultView;
  const viewport = view?.visualViewport;
  const viewportTop = viewport?.offsetTop ?? 0;
  const viewportBottom = viewportTop + (viewport?.height ?? view?.innerHeight ?? bounds.bottom);
  const top = Math.max(bounds.top, Math.min(obscuredTop ?? bounds.top, bounds.bottom), viewportTop);
  const bottom = Math.min(bounds.bottom, viewportBottom);
  if (bottom <= top) return;
  const match = { top: line.top, bottom: line.bottom, left: line.left ?? bounds.left, right: line.right ?? bounds.right };
  const scroll = { top: root.scrollTop, max: root.scrollHeight - root.clientHeight };
  const target = searchScrollOffset(match, { top, bottom }, scroll, obstruction?.rect);
  root.scrollTop = target.top;
  if (target.clear || !obstruction?.dodge) return;
  // The scroll limit keeps the match under the panel, so move the panel.
  const shift = target.top - scroll.top;
  const height = obstruction.rect.bottom - obstruction.rect.top;
  const candidates = [bottom - height - CLEARANCE, top + CLEARANCE];
  const free = candidates.find(y => y >= top && y + height <= bottom
    && !covers(match, { ...obstruction.rect, top: y, bottom: y + height }, shift));
  if (free !== undefined) obstruction.dodge(free);
}
