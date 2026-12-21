import { Plugin } from "@tiptap/pm/state";
import { CellSelection, tableEditingKey } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

// prosemirror-tables stops guarding the DOM selection at document mouseup.
// A browser can still report part of the head cell's native range afterwards.
// Only protect that same selection through the next paint, never a new gesture.
export function releasedCellSelection() {
  const settling = new WeakSet<CellSelection>();
  const clear = (view: EditorView) => {
    const { selection } = view.state;
    if (selection instanceof CellSelection) settling.delete(selection);
    return false;
  };
  return new Plugin({
    props: {
      handleDOMEvents: {
        pointerdown: clear,
        keydown: clear,
        blur: clear,
        mouseup(view, event) {
          const { selection } = view.state;
          if (
            event.button === 0 &&
            selection instanceof CellSelection &&
            tableEditingKey.getState(view.state) != null
          ) {
            settling.add(selection);
            requestAnimationFrame(() =>
              requestAnimationFrame(() => settling.delete(selection)),
            );
          }
          return false;
        },
      },
      createSelectionBetween(view, anchor, head) {
        const { selection } = view.state;
        if (
          !(selection instanceof CellSelection) ||
          !settling.has(selection) ||
          anchor.pos === head.pos
        )
          return null;
        return Math.min(anchor.pos, head.pos) >= selection.from &&
          Math.max(anchor.pos, head.pos) <= selection.to
          ? selection
          : null;
      },
    },
  });
}
