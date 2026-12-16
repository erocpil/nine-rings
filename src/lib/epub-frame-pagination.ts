/** CSS columns live entirely in the opaque chapter frame. Only a page number
 * and an offset within the sanitized text are sent to the reading controls. */
export function columnNumber(value: number, count: number) {
  return Math.min(Math.max(1, count), Math.max(1, Math.round(value)));
}

export function pageState() {
  const stride = Math.max(1, innerWidth);
  const count = Math.max(1, Math.round(document.body.scrollWidth / stride));
  const page = columnNumber(Math.abs(document.body.scrollLeft) / stride + 1, count);
  return { page, count };
}

const rtl = () => getComputedStyle(document.body).direction === "rtl";

export function turnToPage(target: number) {
  const page = columnNumber(target, pageState().count);
  document.body.scrollLeft = (rtl() ? -1 : 1) * (page - 1) * innerWidth;
}

export function revealInColumns(target: Element | Range) {
  const rect = target.getClientRects()[0];
  if (!rect) return;
  const x = rtl() ? innerWidth - rect.right : rect.left;
  turnToPage(1 + Math.floor((Math.abs(document.body.scrollLeft) + x + 1) / Math.max(1, innerWidth)));
}

function caret(x: number, y: number) {
  const range = document.caretRangeFromPoint?.(x, y);
  if (range) return { node: range.startContainer, offset: range.startOffset };
  const point = (document as Document & {
    caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null;
  }).caretPositionFromPoint?.(x, y);
  return point && { node: point.offsetNode, offset: point.offset };
}

export function visibleTextOffset(): number | undefined {
  const body = document.body;
  for (const y of [38, 72, 110, innerHeight / 3]) {
    for (const x of [.18, .45, .8]) {
      const point = caret(innerWidth * x, y);
      if (!point || point.node.nodeType !== Node.TEXT_NODE || !body.contains(point.node)) continue;
      const text = point.node as Text;
      if (!text.data.trim()) continue;
      const offset = Math.min(point.offset, text.length - 1);
      const range = document.createRange();
      range.setStart(text, offset);
      range.setEnd(text, offset + 1);
      const rect = range.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth || !rect.height) continue;
      range.selectNodeContents(body);
      range.setEnd(text, offset);
      return range.toString().length;
    }
  }
}

export function rangeForTextOffset(start: number, end = start + 1) {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0, found = false;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const next = offset + node.length;
    if (!found && start < next) {
      range.setStart(node, start - offset);
      found = true;
    }
    if (found && end <= next) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
  return null;
}

export function revealTextOffset(offset: number, paged: boolean) {
  const target = rangeForTextOffset(offset);
  if (!target || !target.getClientRects().length) return false;
  if (paged) revealInColumns(target);
  else scrollBy(0, target.getBoundingClientRect().top - 38);
  return true;
}
