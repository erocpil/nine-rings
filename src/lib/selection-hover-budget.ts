import { EditorView } from "@codemirror/view";

/** Keep the floating selection toolbar off document-scale ranges. */
export const SELECTION_HOVER_MAX_SPAN = 2500;
export const SELECTION_HOVER_MAX_RATIO = 0.35;
export const SELECTION_HOVER_MAX_TEXT = 2500;
export const SELECTION_HOVER_MOVE_EPS = 3;

export type SelectionHoverBudget = {
  allow: boolean;
  span: number;
  docSize: number;
  reason: "ok" | "select-all" | "span" | "ratio" | "text";
};

type TipTapSurface = {
  state: {
    selection: { from: number; to: number };
    doc: { content: { size: number } };
  };
};

function tipTapEditor(editor: Element): TipTapSurface | null {
  const root = editor.classList.contains("ProseMirror")
    ? editor
    : editor.closest(".ProseMirror");
  if (!(root instanceof HTMLElement)) return null;
  const surface = (root as HTMLElement & { editor?: TipTapSurface }).editor;
  return surface?.state?.selection && surface.state.doc ? surface : null;
}

function codeMirrorEditor(editor: Element) {
  const root = editor.closest(".cm-editor") ?? (editor.classList.contains("cm-content") ? editor.parentElement : null);
  if (!(root instanceof HTMLElement)) return null;
  return EditorView.findFromDOM(root);
}

function coversEditorContents(range: Range, editor: Element): boolean {
  const full = editor.ownerDocument?.createRange();
  if (!full) return false;
  try {
    full.selectNodeContents(editor);
    return (
      range.compareBoundaryPoints(Range.START_TO_START, full) === 0
      && range.compareBoundaryPoints(Range.END_TO_END, full) === 0
    );
  } catch {
    return false;
  }
}

/** Span/doc gate shared by TipTap, CodeMirror and tests. */
export function selectionHoverBudgetFromSpan(span: number, docSize: number): SelectionHoverBudget {
  if (span > SELECTION_HOVER_MAX_SPAN) {
    return { allow: false, span, docSize, reason: "span" };
  }
  // Ratio only applies to large documents. On short notes, selecting most of a
  // paragraph is still a normal hover-toolbar target.
  if (docSize > SELECTION_HOVER_MAX_SPAN && span / docSize > SELECTION_HOVER_MAX_RATIO) {
    return { allow: false, span, docSize, reason: "ratio" };
  }
  return { allow: true, span, docSize, reason: "ok" };
}

/** Cheap gate used before caret/range geometry on every pointer frame. */
export function measureSelectionHoverBudget(range: Range, editor: Element): SelectionHoverBudget {
  if (coversEditorContents(range, editor)) {
    const tipTap = tipTapEditor(editor);
    if (tipTap) {
      const span = tipTap.state.selection.to - tipTap.state.selection.from;
      return { allow: false, span, docSize: tipTap.state.doc.content.size, reason: "select-all" };
    }
    return { allow: false, span: SELECTION_HOVER_MAX_SPAN + 1, docSize: 0, reason: "select-all" };
  }

  const tipTap = tipTapEditor(editor);
  if (tipTap) {
    return selectionHoverBudgetFromSpan(
      tipTap.state.selection.to - tipTap.state.selection.from,
      tipTap.state.doc.content.size,
    );
  }

  const codeMirror = codeMirrorEditor(editor);
  if (codeMirror) {
    const { from, to } = codeMirror.state.selection.main;
    return selectionHoverBudgetFromSpan(Math.abs(to - from), codeMirror.state.doc.length);
  }

  const textLength = range.toString().length;
  if (textLength > SELECTION_HOVER_MAX_TEXT) {
    return { allow: false, span: textLength, docSize: 0, reason: "text" };
  }
  return { allow: true, span: textLength, docSize: 0, reason: "ok" };
}

export function sameRangeBoundaries(left: Range, right: Range): boolean {
  try {
    return (
      left.compareBoundaryPoints(Range.START_TO_START, right) === 0
      && left.compareBoundaryPoints(Range.END_TO_END, right) === 0
    );
  } catch {
    return false;
  }
}

/** Anchor near the pointer only when that caret lies inside the selection. */
export function selectionHoverAnchorRect(range: Range, x: number, y: number): DOMRect | null {
  const doc = range.startContainer.ownerDocument;
  if (!doc) return null;
  const point = (
    doc as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    }
  ).caretRangeFromPoint?.(x, y);
  if (point) {
    try {
      if (range.isPointInRange(point.startContainer, point.startOffset)) {
        const rect = point.getBoundingClientRect();
        if (rect.width + rect.height > 0) return rect;
        // Collapsed carets can report an empty box; keep a 1×line hit target.
        return new DOMRect(rect.left, rect.top, 1, Math.max(rect.height, 1));
      }
    } catch {
      // Detached nodes during rapid selection updates.
    }
  }
  const caret = (
    doc as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    }
  ).caretPositionFromPoint?.(x, y);
  if (caret) {
    try {
      if (range.isPointInRange(caret.offsetNode, caret.offset)) {
        const probe = doc.createRange();
        probe.setStart(caret.offsetNode, caret.offset);
        probe.setEnd(caret.offsetNode, caret.offset);
        const rect = probe.getBoundingClientRect();
        if (rect.width + rect.height > 0) return rect;
        return new DOMRect(rect.left, rect.top, 1, Math.max(rect.height, 1));
      }
    } catch {
      // ignore
    }
  }
  return null;
}
