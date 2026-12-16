import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from "react";

const content = ".file-browser-pdf-scroll, .reader-pdf-continuous-scroll";
const interactive = "a,button,input,textarea,select,[role=link],[contenteditable=true],.linkAnnotation";
type Drag = {
  viewport: HTMLElement;
  pointerId: number;
  left: number;
  top: number;
  x: number;
  y: number;
};

export function usePdfHand(continuous: boolean) {
  const [enabled, setEnabled] = useState(false);
  const [temporary, setTemporary] = useState(false);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag>();
  const active = enabled || temporary;
  const release = useCallback(() => {
    const current = drag.current;
    if (!current) return;
    drag.current = undefined;
    const { viewport, pointerId } = current;
    if (viewport.hasPointerCapture(pointerId)) viewport.releasePointerCapture(pointerId);
    setDragging(false);
  }, []);
  const reset = useCallback(() => {
    release();
    setTemporary(false);
  }, [release]);
  useLayoutEffect(() => reset, [continuous, reset]);
  useEffect(() => {
    if (!dragging && !temporary) return;
    window.addEventListener("blur", reset);
    return () => window.removeEventListener("blur", reset);
  }, [dragging, temporary, reset]);

  const end = (event: PointerEvent) => {
    if (drag.current?.pointerId === event.pointerId) release();
  };
  return {
    active,
    toggle() {
      reset();
      setEnabled(value => !value);
    },
    handlers: {
      "data-pdf-hand": dragging ? "dragging" : active ? "ready" : undefined,
      onKeyDownCapture(event: KeyboardEvent) {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.key !== " " ||
          event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return;
        const target = event.target as Element;
        if (!target.closest(content) || target.closest(interactive)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!enabled) setTemporary(true);
      },
      onKeyUpCapture(event: KeyboardEvent) {
        if (event.key === " " && temporary) {
          event.preventDefault();
          event.stopPropagation();
          reset();
        }
      },
      onBlurCapture() {
        if (temporary || drag.current) reset();
      },
      onPointerDownCapture(event: PointerEvent) {
        if (!active || event.defaultPrevented || drag.current || event.button !== 0 ||
          event.pointerType === "touch" || !event.isPrimary || event.ctrlKey || event.metaKey) return;
        const target = event.target as Element;
        if (target.closest(interactive)) return;
        const viewport = target.closest<HTMLElement>(content);
        if (!viewport) return;
        const rect = viewport.getBoundingClientRect();
        if (event.clientX >= rect.left + viewport.clientWidth || event.clientY >= rect.top + viewport.clientHeight) return;
        event.preventDefault();
        event.stopPropagation();
        viewport.focus({ preventScroll: true });
        viewport.setPointerCapture(event.pointerId);
        drag.current = { viewport, pointerId: event.pointerId, left: viewport.scrollLeft, top: viewport.scrollTop,
          x: event.clientX, y: event.clientY };
        setDragging(true);
      },
      onPointerMoveCapture(event: PointerEvent) {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        if (!(event.buttons & 1)) { release(); return; }
        event.preventDefault();
        event.stopPropagation();
        current.viewport.scrollLeft = current.left + current.x - event.clientX;
        current.viewport.scrollTop = current.top + current.y - event.clientY;
      },
      onPointerUpCapture: end,
      onPointerCancelCapture: end,
      onLostPointerCapture: end,
    },
  };
}
