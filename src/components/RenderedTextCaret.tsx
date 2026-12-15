import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useRef } from "react";

/** Desktop WebKit paints wrapped lines' insertion points at full line height.
 * Keep the actual selection with WebKit and paint only its text rectangle. */
export function RenderedTextCaret({ editor }: { editor: Editor }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const caret = ref.current;
    const shell = caret?.parentElement;
    if (!caret || !shell || navigator.maxTouchPoints || !CSS.supports("-webkit-nbsp-mode", "space")
      || !CSS.supports("selector(:has(*))")) return;
    const root = editor.view.dom;
    let frame = 0;
    let composing = false;

    const hide = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      caret.hidden = true;
    };
    const paint = () => {
      frame = 0;
      const selection = window.getSelection();
      const node = selection?.anchorNode;
      const parent = node?.parentElement;
      const vim = root.dataset.vimMode;
      if (editor.isDestroyed || !editor.isEditable || document.activeElement !== root || !document.hasFocus()
        || composing || editor.view.composing || (vim && vim !== "off" && vim !== "insert")
        || !selection?.isCollapsed || !editor.state.selection.empty || node?.nodeType !== Node.TEXT_NODE
        || !parent || !root.contains(parent) || parent.closest("[contenteditable]") !== root
        || !parent.closest("p,h1,h2,h3,h4,h5,h6") || parent.closest("pre,table,code")) return hide();

      const range = selection.getRangeAt(0);
      const rects = range.getClientRects();
      if (rects.length !== 1 || !rects[0].height || rects[0].width) return hide();
      const rect = rects[0];
      // End and Home can represent opposite sides of a wrap with the same
      // DOM offset. Only WebKit knows the native caret's affinity there.
      if (range.startOffset === 0) {
        if (node.previousSibling || !parent.matches("p,h1,h2,h3,h4,h5,h6")) return hide();
      } else {
        const previous = range.cloneRange();
        previous.setStart(node, range.startOffset - 1);
        const before = previous.getBoundingClientRect();
        if (before.bottom <= rect.top || before.top >= rect.bottom) return hide();
      }
      const bounds = shell.getBoundingClientRect();
      const x = rect.left - bounds.left - shell.clientLeft;
      const y = rect.top - bounds.top - shell.clientTop;
      if (x < 0 || x > shell.clientWidth || y < 0 || y + rect.height > shell.clientHeight) return hide();

      if (!caret.hidden) {
        for (const animation of caret.getAnimations()) animation.currentTime = 0;
      }
      caret.style.left = `${Math.max(0, Math.min(x - 1, shell.clientWidth - 2))}px`;
      caret.style.top = `${y}px`;
      caret.style.height = `${rect.height}px`;
      caret.hidden = false;
    };
    const schedule = () => {
      if (!frame && !composing && document.activeElement === root) frame = requestAnimationFrame(paint);
    };
    const start = () => { composing = true; hide(); };
    const end = () => { composing = false; schedule(); };

    const controller = new AbortController();
    const options = { signal: controller.signal };
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    observer.observe(shell);
    editor.on("transaction", schedule);
    document.addEventListener("selectionchange", schedule, options);
    document.fonts.addEventListener("loadingdone", schedule, options);
    root.addEventListener("compositionstart", start, options);
    root.addEventListener("compositionend", end, options);
    root.addEventListener("focus", schedule, options);
    root.addEventListener("blur", hide, options);
    window.addEventListener("blur", hide, options);
    window.addEventListener("focus", schedule, options);
    schedule();
    return () => {
      hide();
      observer.disconnect();
      editor.off("transaction", schedule);
      controller.abort();
    };
  }, [editor]);
  return <span ref={ref} className="rendered-text-caret" aria-hidden="true" hidden />;
}
