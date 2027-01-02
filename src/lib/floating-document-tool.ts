import { anchoredMenuPosition } from "./anchored-menu-position";
import type { CommandAnchor } from "./editor-command-surface";
import type { SearchObstruction } from "./search-scroll";

const tools = new WeakMap<HTMLElement, () => SearchObstruction>();

/** Current geometry of the floating tool mounted over `viewport`. */
export function floatingDocumentToolObstruction(viewport: HTMLElement): SearchObstruction | undefined {
  return tools.get(viewport)?.();
}

/** Shared viewport geometry for React portals and CodeMirror-owned panels.
 * CodeMirror keeps DOM ownership using the native top layer; React supplies a
 * portal, avoiding editor clipping without remounting the editor itself. */
export function mountFloatingDocumentTool(
  element: HTMLElement,
  viewport: HTMLElement,
  anchor?: CommandAnchor | null,
  topLayer = true,
) {
  const width = element.getBoundingClientRect().width;
  Object.assign(element.style, {
    position: "fixed",
    margin: "0",
    inset: "auto",
    boxSizing: "border-box",
    width: `${width}px`,
    maxWidth: "calc(100vw - 16px)",
    maxHeight: "calc(100dvh - 16px)",
    overflowY: "auto",
  });
  let frame = 0;
  let moved: { x: number; y: number } | undefined;
  let dodgedTop: number | undefined;
  let drag: { pointerId: number; x: number; y: number } | undefined;
  const grip = element.querySelector<HTMLElement>("[data-document-tool-grip]");
  const position = () => {
    if (moved) {
      const panel = element.getBoundingClientRect();
      const visual = window.visualViewport;
      const left = (visual?.offsetLeft ?? 0) + 8;
      const top = (visual?.offsetTop ?? 0) + 8;
      const right = left + (visual?.width ?? window.innerWidth) - 16;
      const bottom = top + (visual?.height ?? window.innerHeight) - 16;
      element.style.left = `${Math.max(left, Math.min(moved.x, right - panel.width))}px`;
      element.style.top = `${Math.max(top, Math.min(moved.y, bottom - panel.height))}px`;
      return;
    }
    const bounds = viewport.getBoundingClientRect();
    const toolbar = Array.from(
      viewport.querySelectorAll<HTMLElement>(".document-toolbar"),
    ).find((item) => item.getClientRects().length > 0);
    const top = Math.max(
      bounds.top,
      toolbar?.getBoundingClientRect().bottom ?? bounds.top,
    );
    const fallback = {
      left: bounds.left + 6,
      right: bounds.left + 6,
      top: top + 6,
      bottom: top,
    };
    const rect = anchor?.trigger?.isConnected
      ? anchor.trigger.getClientRects().length
        ? anchor.trigger.getBoundingClientRect()
        : fallback
      : (anchor?.rect ?? fallback);
    const point = anchoredMenuPosition(
      rect,
      element.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight },
      anchor?.placement ?? "below",
    );
    element.style.left = `${point.x}px`;
    const lowest = Math.max(8, Math.min(bounds.bottom, window.innerHeight) - element.getBoundingClientRect().height - 8);
    element.style.top = `${dodgedTop === undefined ? point.y : Math.min(dodgedTop, lowest)}px`;
  };
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(position);
  };
  const startDrag = (event: PointerEvent) => {
    if (event.button !== 0 || drag || (event.target instanceof Element && event.target.closest("button,input,label"))) return;
    const rect = element.getBoundingClientRect();
    drag = { pointerId: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
    grip?.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const moveDrag = (event: PointerEvent) => {
    if (drag?.pointerId !== event.pointerId) return;
    moved = { x: event.clientX - drag.x, y: event.clientY - drag.y };
    position();
  };
  const endDrag = (event: PointerEvent) => {
    if (drag?.pointerId === event.pointerId) drag = undefined;
  };
  grip?.addEventListener("pointerdown", startDrag);
  grip?.addEventListener("pointermove", moveDrag);
  grip?.addEventListener("lostpointercapture", endDrag);
  // Position before entering the top layer so native focus steps never use
  // the panel's old absolute position above a scrolled document.
  position();
  if (topLayer && typeof element.showPopover === "function") {
    element.setAttribute("popover", "manual");
    element.showPopover();
    position();
  }
  const obstruction = (): SearchObstruction => {
    const { top, bottom, left, right } = element.getBoundingClientRect();
    return {
      rect: { top, bottom, left, right },
      dodge: moved ? undefined : y => { dodgedTop = y; position(); },
    };
  };
  tools.set(viewport, obstruction);
  const observer = new ResizeObserver(schedule);
  observer.observe(element);
  observer.observe(viewport);
  window.addEventListener("resize", schedule);
  window.addEventListener("scroll", schedule, true);
  window.visualViewport?.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("scroll", schedule);
  return () => {
    if (tools.get(viewport) === obstruction) tools.delete(viewport);
    cancelAnimationFrame(frame);
    observer.disconnect();
    window.removeEventListener("resize", schedule);
    window.removeEventListener("scroll", schedule, true);
    window.visualViewport?.removeEventListener("resize", schedule);
    window.visualViewport?.removeEventListener("scroll", schedule);
    grip?.removeEventListener("pointerdown", startDrag);
    grip?.removeEventListener("pointermove", moveDrag);
    grip?.removeEventListener("lostpointercapture", endDrag);
    if (drag && grip?.hasPointerCapture(drag.pointerId)) grip.releasePointerCapture(drag.pointerId);
    if (element.hasAttribute("popover")) {
      if (element.isConnected && element.matches(":popover-open"))
        element.hidePopover();
      element.removeAttribute("popover");
    }
    element.removeAttribute("style");
  };
}
