import { useState, type HTMLAttributes, type RefObject } from "react";
import type { NotesMenuTarget } from "../components/NotesContextMenu";
import {
  dockSides,
  isDockPanel,
  type DockPanel,
  type DockSide,
} from "../lib/document-dock-layout";
import {
  DOCUMENT_DOCK_HEADER,
  useDocumentDockDrag,
  type DockPlacement,
} from "./useDocumentDockDrag";

const panelTitle = ".document-panel-title, [data-dock-title]";

export function dockHeader(target: EventTarget | null) {
  if (!(target instanceof Element)) return;
  const header = target.closest<HTMLElement>(DOCUMENT_DOCK_HEADER);
  const control = target.closest("button, input, select, textarea");
  if (header && (!control || control.matches(panelTitle))) return header;
}

type DockMenuAction = { label: string; run(): void };

interface Options {
  root: RefObject<HTMLElement>;
  enabled: boolean;
  scope?: RefObject<HTMLElement>;
  labels: Partial<Record<DockPanel, string>>;
  movePanel(source: DockPanel, target: DockPlacement): void;
  canPlace(source: DockPanel, target: DockPlacement): boolean;
  sideBounds(source: DockPanel, side: DockSide): DOMRect | undefined;
  onDragStart?(): void;
  extraActions?(source: DockPanel): DockMenuAction[];
}

export function useDocumentDockPlacement({
  root,
  enabled,
  scope,
  labels,
  movePanel,
  canPlace,
  sideBounds,
  onDragStart,
  extraActions,
}: Options) {
  const [menu, setMenu] = useState<{
    source: DockPanel;
    target: NotesMenuTarget;
  }>();
  const closeMenu = () => setMenu(undefined);
  const [dragging, setDragging] = useState(false);
  const { begin, target } = useDocumentDockDrag(
    root,
    enabled,
    movePanel,
    () => {
      closeMenu();
      setDragging(true);
      onDragStart?.();
    },
    sideBounds,
    scope,
    canPlace,
    () => setDragging(false),
  );
  const placementActions = (source: DockPanel) => {
    const rows =
      (scope?.current ?? root.current)?.querySelectorAll<HTMLElement>(
        "[data-dock-target]",
      ) ?? [];
    const actions = Array.from(rows).flatMap((row) => {
      if (!row.getClientRects().length) return [];
      const panel =
        row.dataset.dockTarget === source
          ? row.dataset.dockPeer
          : row.dataset.dockTarget;
      if (!isDockPanel(panel)) return [];
      const label = labels[panel];
      const placements: Array<{
        drop: NonNullable<DockPlacement["drop"]>;
        label: string;
      }> = [
        { drop: "before", label: `停靠到「${label}」上方` },
        { drop: "tab", label: `与「${label}」合并为标签` },
        { drop: "after", label: `停靠到「${label}」下方` },
      ];
      return placements
        .filter(({ drop }) => canPlace(source, { panel, drop }))
        .map(({ drop, label }) => ({
          label,
          run: () => movePanel(source, { panel, drop }),
        }));
    });
    return [
      ...dockSides
        .filter((side) => canPlace(source, { side }))
        .map((side) => ({
          label: side === "left" ? "停靠到正文左侧" : "停靠到正文右侧",
          run: () => movePanel(source, { side }),
        })),
      ...(extraActions?.(source) ?? []),
      ...actions,
    ];
  };
  const openPlacementMenu = (
    source: DockPanel,
    event: MouseEvent | KeyboardEvent,
    trigger: HTMLElement,
  ) => {
    if (!enabled || !placementActions(source).length) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = trigger.getBoundingClientRect();
    const x = ("clientX" in event && event.clientX) || bounds.left;
    const y = ("clientY" in event && event.clientY) || bounds.bottom;
    setMenu({
      source,
      target: { id: source, title: labels[source] ?? source, trigger, x, y },
    });
  };
  const bindColumn: Pick<
    HTMLAttributes<HTMLElement>,
    "onPointerDown" | "onContextMenu" | "onKeyDown"
  > = {
    onPointerDown: (event) => {
      if (
        !(event.target instanceof Element) ||
        event.target.closest(".document-dock-tabs")
      )
        return;
      const header = dockHeader(event.target);
      if (!header) return;
      const panel = header.closest<HTMLElement>("[data-panel]")?.dataset.panel;
      if (isDockPanel(panel)) begin(panel, event.nativeEvent);
    },
    onContextMenu: (event) => {
      if (!(event.target instanceof Element)) return;
      const tab = event.target.closest<HTMLElement>(
        ".document-dock-tabs [data-dock-panel]",
      );
      const header = dockHeader(event.target);
      if (!tab && !header) return;
      const panel =
        tab?.dataset.dockPanel ??
        header?.closest<HTMLElement>("[data-panel]")?.dataset.panel;
      const trigger =
        tab ?? header?.querySelector<HTMLElement>(panelTitle) ?? header;
      if (trigger && isDockPanel(panel))
        openPlacementMenu(panel, event.nativeEvent, trigger);
    },
    onKeyDown: (event) => {
      if (!enabled || !(event.target instanceof HTMLElement)) return;
      if (
        event.key === "ContextMenu" ||
        (event.shiftKey && event.key === "F10")
      ) {
        const trigger = event.target;
        const source =
          trigger.dataset.dockPanel ??
          trigger.closest<HTMLElement>("[data-panel]")?.dataset.panel;
        if (
          isDockPanel(source) &&
          trigger.matches(`[data-dock-panel], ${panelTitle}`)
        )
          openPlacementMenu(source, event.nativeEvent, trigger);
        return;
      }
      if (!event.altKey) return;
      const key = event.key;
      if (key !== "ArrowUp" && key !== "ArrowDown" && key !== "Enter") return;
      const row = event.target.closest<HTMLElement>("[data-dock-target]");
      const source =
        event.target.dataset.dockPanel ??
        event.target.closest<HTMLElement>("[data-panel]")?.dataset.panel;
      if (
        !row ||
        !isDockPanel(source) ||
        !event.target.closest(`.document-dock-tabs, ${DOCUMENT_DOCK_HEADER}`)
      )
        return;
      const rows = [
        ...event.currentTarget.querySelectorAll<HTMLElement>(
          "[data-dock-target]",
        ),
      ];
      const index = rows.indexOf(row);
      const adjacent =
        rows[index + (key === "ArrowDown" ? 1 : -1)] ??
        (key === "Enter" ? rows[index + 1] : undefined);
      const peer =
        row.dataset.dockTarget === source
          ? row.dataset.dockPeer
          : row.dataset.dockTarget;
      const panel =
        key !== "Enter" && isDockPanel(peer)
          ? peer
          : adjacent?.dataset.dockTarget;
      if (!isDockPanel(panel)) return;
      event.preventDefault();
      event.stopPropagation();
      movePanel(source, {
        panel,
        drop: key === "Enter" ? "tab" : key === "ArrowUp" ? "before" : "after",
      });
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        root.current
          ?.querySelector<HTMLElement>(
            `[data-dock-panel="${source}"], [data-panel="${source}"] :is(${panelTitle})`,
          )
          ?.focus();
      });
    },
  };
  return {
    begin,
    /** A drag or placement menu is in progress. */
    interacting: enabled && (dragging || Boolean(menu)),
    target,
    openPlacementMenu,
    bindColumn,
    hint: (panel: DockPanel) =>
      target?.row === panel ? target.drop : undefined,
    placementMenu:
      enabled && menu
        ? {
            target: menu.target,
            close: closeMenu,
            actions: placementActions(menu.source),
          }
        : undefined,
  };
}
