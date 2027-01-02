import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  isDockPanel,
  isDockSide,
  type DockDrop,
  type DockPanel,
  type DockSide,
  type DockTabPosition,
} from "../lib/document-dock-layout";

export const DOCUMENT_DOCK_HEADER =
  ".document-outline-header, .document-bookmark-header, .vr-panel > h3, .workbench-tree-heading, [data-dock-header]";

export type DockPlacement = {
  panel: DockPanel;
  drop: DockDrop;
  tabPosition?: DockTabPosition;
  side?: never;
} | { side: DockSide; panel?: never; drop?: never; tabPosition?: never };

export type DockTarget = DockPlacement & {
  row?: DockPanel;
  bounds: DOMRect;
  tabEdge?: number;
};

function dockTarget(
  root: HTMLElement,
  source: DockPanel,
  x: number,
  y: number,
  sideBounds: (source: DockPanel, side: DockSide) => DOMRect | undefined,
): DockTarget | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !root.contains(hit)) return null;
  const side = hit.closest<HTMLElement>("[data-dock-side-target]")?.dataset.dockSideTarget;
  if (isDockSide(side)) {
    const bounds = sideBounds(source, side);
    return bounds ? { side, bounds } : null;
  }
  let row = hit.closest<HTMLElement>("[data-dock-target]");
  if (!row && source === "files" && !hit.closest(".document-panel-divider")) {
    // The whole column the file tree would occupy accepts the drop.
    for (const candidate of ["left", "right"] as const) {
      const bounds = sideBounds(source, candidate);
      if (bounds && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom)
        return { side: candidate, bounds };
    }
  }
  if (!row && hit.closest(".document-panel-divider")) {
    // A splitter belongs to the two panels beside it. Give the gap a
    // destination as well, without accepting drops in the document itself.
    row = Array.from(root.querySelectorAll<HTMLElement>("[data-dock-target]")).find(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.height > 0 && x >= bounds.left && x <= bounds.right
        && y >= bounds.bottom && y <= bounds.bottom + 10;
    }) ?? null;
    if (row) {
      const bounds = row.getBoundingClientRect();
      y = bounds.bottom;
    }
  }
  if (!row || !root.contains(row) || !isDockPanel(row.dataset.dockTarget))
    return null;
  const bounds = row.getBoundingClientRect();
  const position = (y - bounds.top) / Math.max(1, bounds.height);
  const edge = Math.min(8, bounds.height / 6);
  const header = row
    .querySelector<HTMLElement>(`.document-dock-tabs, ${DOCUMENT_DOCK_HEADER}`)
    ?.getBoundingClientRect();
  const drop =
    y <= bounds.top + edge
      ? "before"
      : y >= bounds.bottom - edge
        ? "after"
        : header && y >= header.top && y <= header.bottom
          ? "tab"
          : position < 1 / 3
            ? "before"
            : position > 2 / 3 ? "after" : "tab";
  const rowPanel = row.dataset.dockTarget;
  const tab = drop === "tab" ? hit.closest<HTMLElement>("[data-dock-panel]") : null;
  if (tab && row.contains(tab) && isDockPanel(tab.dataset.dockPanel)) {
    if (tab.dataset.dockPanel === source) return null;
    const tabBounds = tab.getBoundingClientRect();
    const rightHalf = x > tabBounds.left + tabBounds.width / 2;
    const tabPosition = rightHalf !== (getComputedStyle(tab).direction === "rtl") ? "after" : "before";
    return { panel: tab.dataset.dockPanel, row: rowPanel, drop, bounds, tabPosition, tabEdge: rightHalf ? tabBounds.right : tabBounds.left };
  }
  if (rowPanel !== source) return { panel: rowPanel, row: rowPanel, drop, bounds };
  const peer = row.dataset.dockPeer;
  return drop !== "tab" && isDockPanel(peer)
    ? { panel: peer, row: rowPanel, drop, bounds }
    : null;
}

export function useDocumentDockDrag(
  root: RefObject<HTMLElement>,
  enabled: boolean,
  movePanel: (source: DockPanel, target: DockPlacement) => void,
  onDragStart: () => void,
  sideBounds: (source: DockPanel, side: DockSide) => DOMRect | undefined,
  scope?: RefObject<HTMLElement>,
  canPlace?: (source: DockPanel, target: DockPlacement) => boolean,
  onDragEnd?: () => void,
) {
  const dragEnd = useRef(onDragEnd);
  dragEnd.current = onDragEnd;
  const [target, setTarget] = useState<DockTarget | null>(null);
  const stop = useRef<() => void>();
  const clearClick = useRef<() => void>();
  const moveRef = useRef(movePanel);
  moveRef.current = movePanel;
  const dragStart = useRef(onDragStart);
  dragStart.current = onDragStart;
  const canPlaceRef = useRef(canPlace);
  canPlaceRef.current = canPlace;
  const sideBoundsRef = useRef(sideBounds);
  sideBoundsRef.current = sideBounds;

  const begin = useCallback(
    (source: DockPanel, down: PointerEvent) => {
      if (!enabled || down.button !== 0 || down.ctrlKey || down.pointerType === "touch" || !(scope?.current ?? root.current))
        return;
      stop.current?.();
      clearClick.current?.();
      const pointer = down.pointerId;
      let dragging = false;
      let point = down;
      const from = down.target instanceof Element ? down.target : null;
      const swallow = (click: MouseEvent) => {
        if (!click.detail) return;
        if (
          click.target instanceof Node &&
          (from?.contains(click.target) || click.target.contains(from))
        ) {
          click.preventDefault();
          click.stopImmediatePropagation();
        }
        releaseClick();
      };
      const releaseClick = () => {
        window.removeEventListener("click", swallow, true);
        window.removeEventListener("pointerdown", releaseClick, true);
        window.removeEventListener("blur", releaseClick);
        clearClick.current = undefined;
      };
      const findTarget = (event: PointerEvent) => {
        const container = scope?.current ?? root.current;
        if (!container) return null;
        const found = dockTarget(container, source, event.clientX, event.clientY, sideBoundsRef.current);
        return found && canPlaceRef.current?.(source, found) !== false ? found : null;
      };
      const refreshTarget = () => {
        if (!dragging) return;
        const found = findTarget(point);
        setTarget((current) =>
          current?.row === found?.row &&
          current?.panel === found?.panel &&
          current?.drop === found?.drop &&
          current?.tabPosition === found?.tabPosition &&
          current?.side === found?.side &&
          current?.tabEdge === found?.tabEdge &&
          current?.bounds.x === found?.bounds.x &&
          current?.bounds.y === found?.bounds.y &&
          current?.bounds.width === found?.bounds.width &&
          current?.bounds.height === found?.bounds.height
            ? current
            : found,
        );
      };
      const move = (event: PointerEvent) => {
        if (event.pointerId !== pointer) return;
        if (
          !dragging &&
          Math.hypot(
            event.clientX - down.clientX,
            event.clientY - down.clientY,
          ) < 6
        )
          return;
        if (!dragging) {
          dragStart.current();
          document.documentElement.setAttribute("data-document-dock-dragging", source);
          clearClick.current = releaseClick;
          window.addEventListener("click", swallow, true);
          window.addEventListener("pointerdown", releaseClick, true);
          window.addEventListener("blur", releaseClick);
          window.addEventListener("resize", refreshTarget);
          window.addEventListener("scroll", refreshTarget, true);
        }
        dragging = true;
        point = event;
        event.preventDefault();
        refreshTarget();
      };
      const finish = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        window.removeEventListener("blur", finish);
        window.removeEventListener("resize", refreshTarget);
        window.removeEventListener("scroll", refreshTarget, true);
        if (dragging) {
          document.documentElement.removeAttribute("data-document-dock-dragging");
          dragEnd.current?.();
        }
        setTarget(null);
        stop.current = undefined;
      };
      const up = (event: PointerEvent) => {
        if (event.pointerId !== pointer) return;
        const destination = dragging && findTarget(event);
        finish();
        if (destination) moveRef.current(source, destination);
      };
      const cancel = (event: PointerEvent) => {
        if (event.pointerId === pointer) finish();
      };
      const key = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || !dragging) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        finish();
      };
      stop.current = finish;
      window.addEventListener("pointermove", move, { passive: false });
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
      window.addEventListener("blur", finish);
    },
    [enabled, root, scope],
  );
  useEffect(
    () => () => {
      stop.current?.();
      clearClick.current?.();
    },
    [enabled, scope],
  );
  return { begin, target };
}
