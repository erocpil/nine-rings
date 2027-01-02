import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useRef } from "react";
import { activeLinePluginKey } from "../extensions/EditorHighlights";

/** Must match the blocks kept `position: static` in editor-content.css. */
const UNPOSITIONED_BLOCKS = "p, h1, h2, h3, h4, h5, h6, ul, ol";

/** Paints the current-block wash outside ProseMirror. WebKit can split an
 * emptied, positioned text block while committing macOS IME composition, so
 * these blocks cannot be the containing block of their own wash. */
export function ActiveBlockWash({ editor }: { editor: Editor }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const wash = ref.current;
    const shell = wash?.parentElement;
    if (!wash || !shell || editor.isDestroyed) return;
    const root = editor.view.dom;
    let frame = 0;
    let observed: Element | null = null;

    const paint = () => {
      frame = 0;
      if (editor.isDestroyed) return;
      const position = activeLinePluginKey.getState(editor.state)?.activePosition ?? null;
      const block = position === null ? null : editor.view.nodeDOM(position);
      const target = block instanceof HTMLElement && block.parentElement === root && block.matches(UNPOSITIONED_BLOCKS) ? block : null;
      if (target !== observed) {
        if (observed) observer.unobserve(observed);
        if (target) observer.observe(target);
        observed = target;
      }
      const rect = target?.getBoundingClientRect();
      if (!rect || !rect.height) { wash.hidden = true; return; }
      const bounds = shell.getBoundingClientRect();
      wash.style.left = `${rect.left - bounds.left - shell.clientLeft}px`;
      wash.style.top = `${rect.top - bounds.top - shell.clientTop}px`;
      wash.style.width = `${rect.width}px`;
      wash.style.height = `${rect.height}px`;
      wash.hidden = false;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    observer.observe(shell);
    editor.on("transaction", schedule);
    root.addEventListener("load", schedule, true);
    document.fonts?.addEventListener("loadingdone", schedule);
    paint();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      editor.off("transaction", schedule);
      root.removeEventListener("load", schedule, true);
      document.fonts?.removeEventListener("loadingdone", schedule);
    };
  }, [editor]);
  return <div ref={ref} className="active-block-wash" aria-hidden="true" data-pdf-exclude="" hidden />;
}
