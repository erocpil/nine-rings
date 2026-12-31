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

function emptyParagraphAfter(doc: ProseMirrorNode, pos: number) {
  const $pos = doc.resolve(pos);
  if ($pos.depth < 1) return false;
  const next = doc.nodeAt($pos.after(1));
  return next?.type.name === "paragraph" && next.content.size === 0;
}

/** Browsers extend a last-line quadruple click into the following empty paragraph.
 * Keep the selection inside the clicked textblock when that overflow happens. */
export function clampLastLineQuadrupleClick(
  doc: ProseMirrorNode,
  clickPos: number,
  from: number,
  to: number,
): { from: number; to: number } | null {
  if (from === to) return null;
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const $click = doc.resolve(Math.max(0, Math.min(clickPos, doc.content.size)));
  const depth = textblockDepth($click);
  if (depth === 0) return null;
  const blockStart = $click.start(depth);
  const blockEnd = $click.end(depth);
  if (start < blockStart || start > blockEnd) return null;
  if (end <= blockEnd) return null;
  if (!emptyParagraphAfter(doc, $click.pos)) return null;
  return from <= to
    ? { from: start, to: blockEnd }
    : { from: blockEnd, to: start };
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

function applyNativeSelection(view: EditorView, from: number, to: number) {
  const start = view.domAtPos(from);
  const end = view.domAtPos(to);
  const range = view.dom.ownerDocument.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const selection = view.dom.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function clampViewSelection(view: EditorView, clickPos: number) {
  if (view.isDestroyed) return;
  const native = nativeRange(view);
  const from = native?.from ?? view.state.selection.from;
  const to = native?.to ?? view.state.selection.to;
  const next = clampLastLineQuadrupleClick(view.state.doc, clickPos, from, to);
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
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            mouseup(view, event) {
              if (event.button !== 0 || event.detail !== 4) return false;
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
                requestAnimationFrame(clamp);
              });
              return false;
            },
          },
        },
      }),
    ];
  },
});
