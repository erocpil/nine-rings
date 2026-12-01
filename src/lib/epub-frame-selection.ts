import type { EpubTextAnchor, LocalEpubHighlight, LocalEpubLineMerge } from "./epub-library";

interface ViewportTextAnchor { text: string; offsetY: number; }
const normalizedText = (value: string) => value.replace(/\s+/g, " ").trim();

export function selectionLineMergeBoundary(range: Range): Pick<LocalEpubLineMerge, "left" | "right"> | undefined {
  const elementFor = (node: Node) => (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement);
  const startElement = elementFor(range.startContainer);
  const endElement = elementFor(range.endContainer);
  const startBlock = startElement?.closest("p, div");
  const endBlock = endElement?.closest("p, div");
  if (startBlock && endBlock && startBlock !== endBlock) {
    const left = normalizedText(startBlock.textContent ?? "").slice(-48);
    const right = normalizedText(endBlock.textContent ?? "").slice(0, 48);
    return left && right ? { left, right } : undefined;
  }
  const root = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
    ? range.commonAncestorContainer as Element
    : range.commonAncestorContainer.parentElement;
  const crossedBreak = root && [...root.querySelectorAll("br")].find((node) => range.intersectsNode(node));
  if (!crossedBreak) return undefined;
  const left = normalizedText(crossedBreak.previousSibling?.textContent ?? "").slice(-48);
  const right = normalizedText(crossedBreak.nextSibling?.textContent ?? "").slice(0, 48);
  return left && right ? { left, right } : undefined;
}

export function captureViewportTextAnchor(document: Document, window: Window): ViewportTextAnchor | null {
  const caretRange = (document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null })
    .caretRangeFromPoint?.(Math.max(20, window.innerWidth / 2), 96);
  const node = caretRange?.startContainer;
  if (!node || node.nodeType !== 3 || !(node as Text).data.trim()) return null;
  const textNode = node as Text;
  const from = Math.max(0, caretRange.startOffset - 12);
  const text = textNode.data.slice(from, from + 60).trim();
  return text.length >= 8 ? { text, offsetY: 96 } : null;
}

export function restoreViewportTextAnchor(document: Document, window: Window, anchor: ViewportTextAnchor): boolean {
  const body = document.body;
  if (!body) return false;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const index = node.data.indexOf(anchor.text);
    if (index < 0) continue;
    node.parentElement?.scrollIntoView({ block: "start" });
    const range = document.createRange();
    range.setStart(node, Math.min(index, node.data.length));
    range.setEnd(node, Math.min(node.data.length, index + 1));
    window.scrollBy(0, range.getBoundingClientRect().top - anchor.offsetY);
    return true;
  }
  return false;
}

function resolveAnchor(text: string, anchor: EpubTextAnchor): { start: number; end: number } | null {
  if (text.slice(anchor.start, anchor.end) === anchor.exact) return { start: anchor.start, end: anchor.end };
  const candidates: number[] = [];
  let from = 0;
  while (from <= text.length - anchor.exact.length) {
    const index = text.indexOf(anchor.exact, from);
    if (index < 0) break;
    candidates.push(index);
    from = index + Math.max(1, anchor.exact.length);
  }
  if (candidates.length === 0) return null;
  const best = candidates.sort((left, right) => {
    const score = (index: number) => Number(text.slice(Math.max(0, index - anchor.prefix.length), index) === anchor.prefix)
      + Number(text.slice(index + anchor.exact.length, index + anchor.exact.length + anchor.suffix.length) === anchor.suffix);
    return score(right) - score(left) || Math.abs(left - anchor.start) - Math.abs(right - anchor.start);
  })[0];
  return { start: best, end: best + anchor.exact.length };
}

export function markFrameHighlights(document: Document, highlights: LocalEpubHighlight[], targetId?: string | null): HTMLElement | null {
  document.querySelectorAll("mark.epub-highlight").forEach((mark) => mark.replaceWith(document.createTextNode(mark.textContent ?? "")));
  const body = document.body;
  if (!body) return null;
  body.normalize();
  const bodyText = body.textContent ?? "";
  let target: HTMLElement | null = null;
  [...highlights].reverse().forEach((highlight) => {
    const range = resolveAnchor(bodyText, highlight.anchor);
    if (!range) return;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let offset = 0;
    const nodes: Array<{ node: Text; start: number; end: number }> = [];
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const end = offset + node.data.length;
      if (end > range.start && offset < range.end) nodes.push({ node, start: Math.max(0, range.start - offset), end: Math.min(node.data.length, range.end - offset) });
      offset = end;
    }
    nodes.reverse().forEach(({ node, start, end }) => {
      const selected = node.splitText(start);
      selected.splitText(end - start);
      const mark = document.createElement("mark");
      mark.className = `epub-highlight${highlight.id === targetId ? " epub-highlight-target" : ""}`;
      mark.dataset.highlightId = highlight.id;
      mark.style.backgroundColor = highlight.color;
      selected.replaceWith(mark);
      mark.append(selected);
      if (highlight.id === targetId) target = mark;
    });
  });
  return target;
}
