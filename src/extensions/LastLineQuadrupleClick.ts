import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

const IGNORE_SELECTOR =
  "button, input, select, textarea, a, .flow-block-content";

function textblockDepth($pos: {
  depth: number;
  node: (depth: number) => ProseMirrorNode;
}) {
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).isTextblock) return depth;
  }
  return 0;
}

/** Line containing clickPos inside its textblock.
 * Include the terminating newline only when another non-empty line follows;
 * otherwise a last-line selection would paint the trailing blank row. */
export function lineBoundsInTextblock(
  doc: ProseMirrorNode,
  clickPos: number,
): { from: number; to: number } | null {
  const $click = doc.resolve(Math.max(0, Math.min(clickPos, doc.content.size)));
  const depth = textblockDepth($click);
  if (depth === 0) return null;
  const blockStart = $click.start(depth);
  const blockEnd = $click.end(depth);
  const text = doc.textBetween(blockStart, blockEnd, "\n", "\n");
  const offset = Math.max(0, Math.min(clickPos - blockStart, text.length));
  let lineStart = offset;
  while (lineStart > 0 && text[lineStart - 1] !== "\n") lineStart -= 1;
  let lineEnd = offset;
  while (lineEnd < text.length && text[lineEnd] !== "\n") lineEnd += 1;
  if (lineEnd < text.length) {
    lineEnd += 1;
    if (text.slice(lineEnd).replace(/\n/g, "") === "") lineEnd -= 1;
  }
  return { from: blockStart + lineStart, to: blockStart + lineEnd };
}

function emptyParagraphAfter(doc: ProseMirrorNode, pos: number) {
  const $pos = doc.resolve(pos);
  if ($pos.depth < 1) return false;
  const next = doc.nodeAt($pos.after(1));
  return next?.type.name === "paragraph" && next.content.size === 0;
}

/** Browsers extend a last-line quadruple click into the following empty
 * paragraph, or through a trailing newline into a blank row in the same
 * textblock. Keep the selection on the clicked line. */
export function clampLastLineQuadrupleClick(
  doc: ProseMirrorNode,
  clickPos: number,
  from: number,
  to: number,
): { from: number; to: number } | null {
  if (from === to) return null;
  const line = lineBoundsInTextblock(doc, clickPos);
  if (!line) return null;
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const $click = doc.resolve(Math.max(0, Math.min(clickPos, doc.content.size)));
  const depth = textblockDepth($click);
  if (depth === 0) return null;
  const blockStart = $click.start(depth);
  const blockEnd = $click.end(depth);
  if (start < blockStart || start > blockEnd) return null;
  if (start === line.from && end === line.to) return null;
  if (start >= line.from && end <= line.to) return null;
  if (end > blockEnd && !emptyParagraphAfter(doc, $click.pos)) return null;
  return from <= to
    ? { from: line.from, to: line.to }
    : { from: line.to, to: line.from };
}

function nativeRange(view: EditorView) {
  const selection = view.dom.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed)
    return null;
  if (!selection.anchorNode || !selection.focusNode) return null;
  if (
    !view.dom.contains(selection.anchorNode) ||
    !view.dom.contains(selection.focusNode)
  )
    return null;
  try {
    const anchor = view.posAtDOM(selection.anchorNode, selection.anchorOffset);
    const head = view.posAtDOM(selection.focusNode, selection.focusOffset);
    return { from: anchor, to: head };
  } catch {
    return null;
  }
}

function nativeIntersectsTrailingEmptyParagraph(
  view: EditorView,
  clickPos: number,
) {
  if (!emptyParagraphAfter(view.state.doc, clickPos)) return false;
  const selection = view.dom.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const $click = view.state.doc.resolve(
    Math.max(0, Math.min(clickPos, view.state.doc.content.size)),
  );
  if ($click.depth < 1) return false;
  const dom = view.nodeDOM($click.after(1));
  if (!(dom instanceof Element)) return false;
  try {
    return selection.getRangeAt(0).intersectsNode(dom);
  } catch {
    return false;
  }
}

function applyNativeSelection(view: EditorView, from: number, to: number) {
  try {
    const start = view.domAtPos(from);
    const end = view.domAtPos(to);
    const range = view.dom.ownerDocument.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    const selection = view.dom.ownerDocument.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  } catch {
    // NodeView boundaries can reject a DOM range; the PM selection still wins.
  }
}

function clampViewSelection(view: EditorView, clickPos: number) {
  if (view.isDestroyed) return;
  const native = nativeRange(view);
  const from = native?.from ?? view.state.selection.from;
  const to = native?.to ?? view.state.selection.to;
  let next = clampLastLineQuadrupleClick(view.state.doc, clickPos, from, to);
  if (!next && nativeIntersectsTrailingEmptyParagraph(view, clickPos)) {
    const line = lineBoundsInTextblock(view.state.doc, clickPos);
    if (line) next = { from: line.from, to: line.to };
  }
  if (!next) return;
  const selection = TextSelection.create(view.state.doc, next.from, next.to);
  if (!view.state.selection.eq(selection)) {
    view.dispatch(view.state.tr.setSelection(selection));
  }
  applyNativeSelection(view, next.from, next.to);
}

export const LastLineQuadrupleClick = Extension.create({
  name: "lastLineQuadrupleClick",
  addProseMirrorPlugins() {
    let chainClicks = 0;
    let chainAt = 0;
    let chainX = 0;
    let chainY = 0;
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            mousedown(_view, event) {
              if (event.button !== 0) return false;
              const now = Date.now();
              // Match a typical macOS double-click window so synthetic and real
              // triple/quadruple presses form one chain even when detail is wrong.
              const gap = 500;
              const sameSpot =
                Math.hypot(event.clientX - chainX, event.clientY - chainY) <= 4;
              if (now - chainAt <= gap && sameSpot) chainClicks += 1;
              else chainClicks = 1;
              chainAt = now;
              chainX = event.clientX;
              chainY = event.clientY;
              return false;
            },
            mouseup(view, event) {
              // Triple+ multi-clicks expand a line. Prefer event.detail, but also
              // honor our own click chain — WKWebView does not always mirror
              // synthetic CGEvent click counts into detail.
              const multi =
                event.detail >= 3 ||
                (event.button === 0 && chainClicks >= 3);
              if (event.button !== 0 || !multi) return false;
              if (
                event.target instanceof Element &&
                event.target.closest(IGNORE_SELECTOR)
              )
                return false;
              const hit = view.posAtCoords({
                left: event.clientX,
                top: event.clientY,
              });
              if (!hit) return false;
              const clickPos = hit.pos;
              const clamp = () => clampViewSelection(view, clickPos);
              // Native multi-click selection can settle after mouseup, including WebKit.
              requestAnimationFrame(() => {
                clamp();
                requestAnimationFrame(() => {
                  clamp();
                  requestAnimationFrame(clamp);
                });
              });
              const doc = view.dom.ownerDocument;
              let remaining = 8;
              const onChange = () => {
                clamp();
                remaining -= 1;
                if (remaining <= 0)
                  doc.removeEventListener("selectionchange", onChange);
              };
              doc.addEventListener("selectionchange", onChange);
              view.dom.ownerDocument.defaultView?.setTimeout(() => {
                doc.removeEventListener("selectionchange", onChange);
                clamp();
              }, 150);
              return false;
            },
          },
        },
      }),
    ];
  },
});

