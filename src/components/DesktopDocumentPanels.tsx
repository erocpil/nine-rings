import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { DesktopDocumentPanelController } from "../hooks/useDesktopDocumentPanels";
import { DOCUMENT_DOCK_HEADER, useDocumentDockDrag, type DockPlacement } from "../hooks/useDocumentDockDrag";
import { dockPanelAtSide, dockSides, isDockPanel, moveDockPanel, normalizeDocumentDock, type DockPanel, type DockSide, type DocumentDockLayout } from "../lib/document-dock-layout";
import { CustomDocumentDock } from "./CustomDocumentDock";
import { DocumentDockDropPreview } from "./DocumentDockDropPreview";
import { NotesContextMenu, type NotesMenuTarget } from "./NotesContextMenu";
import { saveWorkspaceLayout } from "../lib/workspace-layout";
export function desktopPanelStyle(
  controller: DesktopDocumentPanelController,
): CSSProperties {
  return {
    "--document-dock-width": `${controller.dockWidth}px`,
    ...Object.fromEntries(dockSides.flatMap(side => {
      const width = controller.dock?.widths?.[side];
      return width ? [[`--document-dock-width-${side}`, `${width}px`]] : [];
    })),
  } as CSSProperties;
}
export function desktopPanelClass(
  controller: DesktopDocumentPanelController,
  hasOutline: boolean,
  hasTransientPanel = false,
): string {
  if (!controller.enabled) return "";
  const defaultSide = controller.layout.panelsSide;
  const sides = controller.dockActive
    ? [...new Set(controller.dockActive.map(group => group.side ?? defaultSide))]
    : ((hasOutline && controller.pinned("outline")) || controller.pinned("bookmark") || hasTransientPanel) ? [defaultSide] : [];
  return [
    "desktop-document-panels",
    `document-workspace-${controller.mode}`,
    ...(sides.length ? ["document-panels-pinned", ...sides.map(side => `document-panels-${side}`)] : []),
  ].join(" ");
}

function visibleChromeElement(root: HTMLElement, selector: string): HTMLElement | null {
  return [...root.querySelectorAll<HTMLElement>(selector)].find((element) => {
    const style = getComputedStyle(element);
    return element.getClientRects().length > 0 && style.display !== "none" && style.visibility !== "hidden";
  }) ?? null;
}

function dockHeader(target: EventTarget | null) {
  if (!(target instanceof Element)) return;
  const header = target.closest<HTMLElement>(DOCUMENT_DOCK_HEADER);
  const control = target.closest("button, input, select, textarea");
  if (header && (!control || control.matches(".document-panel-title"))) return header;
}

export function DesktopDocumentPanels({
  controller,
  outline,
  bookmark,
  matches,
  matchesOpen = false,
  bookmarkEmpty = false,
  outlineLabel = "目录",
}: {
  controller: DesktopDocumentPanelController;
  outline: ReactNode;
  bookmark: ReactNode;
  matches?: ReactNode;
  matchesOpen?: boolean;
  bookmarkEmpty?: boolean;
  outlineLabel?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const cleanup = useRef<() => void>();
  const [ratio, setRatio] = useState(controller.layout.panelRatio);
  const [matchesRatio, setMatchesRatio] = useState(controller.layout.matchesRatio);
  const [error, setError] = useState("");
  const [placementMenu, setPlacementMenu] = useState<{ source: DockPanel; target: NotesMenuTarget }>();
  useEffect(
    () => setRatio(controller.layout.panelRatio),
    [controller.layout.panelRatio],
  );
  useEffect(() => setMatchesRatio(controller.layout.matchesRatio), [controller.layout.matchesRatio]);
  useEffect(() => () => cleanup.current?.(), []);
  useEffect(() => { cleanup.current?.(); }, [controller.mode]);
  useLayoutEffect(() => {
    const dock = root.current, owner = dock?.closest<HTMLElement>(".note-editor");
    if (!dock?.querySelector(".document-panel-dock") || !owner) return;
    const observed = new WeakSet<Element>();
    const titleSelector = ".note-title-row, .markdown-source-title-row, .local-file-titlebar, .vr-title";
    const noticeSelector = "[data-document-dock-chrome]";
    const chromeSelector = `${titleSelector}, ${noticeSelector}`;
    const chromeHost = owner.closest<HTMLElement>(".local-file-view, .vr-note") ?? owner;
    let dockTitle: HTMLElement | null = null;
    const measure = () => {
      const title = dock.querySelector(".document-panel-dock") && dock.getClientRects().length
        ? visibleChromeElement(owner, titleSelector) ?? visibleChromeElement(chromeHost, titleSelector)
        : null;
      // The title and any full-width notice sit above the fixed dock.
      if (dockTitle !== title) {
        dockTitle?.removeAttribute("data-document-dock-title");
        title?.setAttribute("data-document-dock-title", "");
        dockTitle = title;
      }
      const ownerTop = owner.getBoundingClientRect().top;
      const notice = title ? visibleChromeElement(chromeHost, noticeSelector) : null;
      const noticeBottom = notice ? notice.getBoundingClientRect().bottom + (parseFloat(getComputedStyle(notice).marginBlockEnd) || 0) : ownerTop;
      const top = Math.max(title?.getBoundingClientRect().bottom ?? ownerTop, noticeBottom);
      dock.style.setProperty("--document-dock-top", `${Math.max(0, top - ownerTop)}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(owner);
    const bindChrome = () => {
      for (const child of chromeHost.querySelectorAll<HTMLElement>(chromeSelector)) {
        if (!observed.has(child)) { observed.add(child); observer.observe(child); }
      }
      measure();
    };
    // Lazy/retained editors can mount their title after the dock. Resolve the
    // current title on every measurement instead of retaining a missing node.
    const mounted = new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element && (node.matches(chromeSelector) || node.querySelector(chromeSelector))))) bindChrome();
    });
    mounted.observe(chromeHost, { childList: true, subtree: true });
    bindChrome();
    return () => {
      mounted.disconnect();
      observer.disconnect();
      dockTitle?.removeAttribute("data-document-dock-title");
      dock.style.removeProperty("--document-dock-top");
    };
  });
  const horizontal = controller.layout.panelsArrangement === "horizontal";
  const first = controller.pinned("outline") && outline;
  const second = controller.pinned("bookmark") && bookmark;
  const hasPinned = Boolean(first || second);
  const compactBookmarks = Boolean(second && bookmarkEmpty);
  const compactMain = compactBookmarks && !first;
  const showMatches = controller.enabled && matchesOpen && matches;
  const fileTree = controller.fileTree;
  const defaultSide = controller.layout.panelsSide;
  const columnGroups = (side: DockSide) => controller.dockActive?.filter(group => (group.side ?? defaultSide) === side) ?? [];
  const twoColumns = columnGroups("left").length > 0 && columnGroups("right").length > 0;
  // Seed the first move from the panels actually docked in the old layout.
  const legacyDock = (): DocumentDockLayout => {
    const mainWeight = showMatches && hasPinned ? 1 - controller.layout.matchesRatio : 1;
    const groups: DocumentDockLayout["groups"] = [];
    if (first) groups.push({ panels: ["outline"], active: "outline", weight: second ? mainWeight * ratio : mainWeight });
    if (second) groups.push({ panels: ["bookmark"], active: "bookmark", weight: first ? mainWeight * (1 - ratio) : mainWeight });
    if (showMatches) groups.push({ panels: ["matches"], active: "matches", weight: hasPinned ? controller.layout.matchesRatio : 1 });
    return { groups, closed: [] };
  };
  const planMove = (current: DocumentDockLayout | undefined, source: DockPanel, destination: DockPlacement) => {
    let layout = current ?? legacyDock();
    if (destination.side) {
      const next = dockPanelAtSide(layout, source, destination.side, defaultSide);
      return next === layout ? current : next;
    }
    if (fileTree && (source === "files" || destination.panel === "files")
      && !layout.groups.some(group => group.panels.includes("files"))) {
      layout = { ...layout, groups: [...layout.groups, { panels: ["files"], active: "files", weight: 1, side: fileTree.side }] };
    }
    const next = moveDockPanel(layout, source, destination.panel, destination.drop, destination.tabPosition);
    return next === layout ? current : next;
  };
  const movePanel = (source: DockPanel, destination: DockPlacement) => {
    controller.dismiss();
    if (source === "files" && destination.side && fileTree) {
      const detached = !controller.dock?.groups.some(group => group.panels.includes("files")) || controller.changeDock(layout => layout && normalizeDocumentDock({
        ...layout,
        groups: layout.groups.map(group => ({ ...group, panels: group.panels.filter(panel => panel !== "files") })),
        closed: layout.closed.filter(panel => panel !== "files"),
      }));
      if (detached) fileTree.moveStandalone(destination.side);
      return;
    }
    controller.changeDock(current => planMove(current, source, destination));
  };
  const canPlace = (source: DockPanel, destination: DockPlacement) => destination.side && source === "files"
    ? Boolean(fileTree && (controller.fileTreeDocked || fileTree.side !== destination.side))
    : planMove(controller.dock, source, destination) !== controller.dock;
  const sideBounds = (source: DockPanel, side: DockSide) => {
    const standalone = source === "files" && fileTree;
    const frame = standalone ? standalone.scope.current : root.current;
    if (!frame) return;
    const body = frame.getBoundingClientRect();
    const css = getComputedStyle(frame);
    const width = standalone
      ? Math.min(body.width * 0.42, parseFloat(css.getPropertyValue("--workbench-tree-width")) || 240)
      : Math.min(body.width * (columnGroups(side === "left" ? "right" : "left").some(group => group.panels.some(panel => panel !== source)) ? 0.26 : 0.5), controller.dock?.widths?.[side] ?? controller.dockWidth);
    const top = standalone ? 0 : parseFloat(css.getPropertyValue("--document-dock-top")) || 0;
    return new DOMRect(side === "left" ? body.left : body.right - width, body.top + top, width, body.height - top);
  };
  const { begin, target } = useDocumentDockDrag(root, controller.enabled && !controller.fixedSide, movePanel, () => {
    setPlacementMenu(undefined);
    controller.dismiss();
  }, sideBounds, fileTree?.scope, canPlace);
  const panelLabels = { outline: outlineLabel, bookmark: "书签", matches: "同词匹配", files: "文件树" };
  const placementActions = (source: DockPanel) => {
    const rows = (fileTree?.scope.current ?? root.current)?.querySelectorAll<HTMLElement>("[data-dock-target]") ?? [];
    const actions = Array.from(rows).flatMap(row => {
      if (!row.getClientRects().length) return [];
      const panel = row.dataset.dockTarget === source ? row.dataset.dockPeer : row.dataset.dockTarget;
      if (!isDockPanel(panel)) return [];
      const label = panelLabels[panel];
      const placements: Array<{ drop: NonNullable<DockPlacement["drop"]>; label: string }> = [
        { drop: "before", label: `停靠到「${label}」上方` },
        { drop: "tab", label: `与「${label}」合并为标签` },
        { drop: "after", label: `停靠到「${label}」下方` },
      ];
      return placements.filter(({ drop }) => canPlace(source, { panel, drop }))
        .map(({ drop, label }) => ({ label, run: () => movePanel(source, { panel, drop }) }));
    });
    return [
      ...dockSides.filter(side => canPlace(source, { side })).map(side => ({
        label: side === "left" ? "停靠到正文左侧" : "停靠到正文右侧",
        run: () => movePanel(source, { side }),
      })),
      ...(source === "files" && fileTree && controller.fileTreeDocked ? [{
        label: "文件树恢复独立侧栏",
        run: () => movePanel(source, { side: fileTree.side }),
      }] : []),
      ...actions,
    ];
  };
  const openPlacementMenu = (source: DockPanel, event: MouseEvent, trigger: HTMLElement) => {
    if (!controller.enabled || controller.fixedSide || !placementActions(source).length) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = trigger.getBoundingClientRect();
    const x = event.clientX || bounds.left;
    const y = event.clientY || bounds.bottom;
    setPlacementMenu({ source, target: { id: source, title: panelLabels[source], trigger, x, y } });
  };
  const openPlacementMenuRef = useRef(openPlacementMenu);
  openPlacementMenuRef.current = openPlacementMenu;
  useEffect(() => {
    const owner = root.current?.closest<HTMLElement>(".note-editor");
    if (!controller.enabled || !owner) return;
    const previewPanel = (target: EventTarget | null) => {
      const header = dockHeader(target);
      const preview = header?.closest("[data-document-preview]");
      if (!header || !preview) return;
      const panel = preview.matches(".document-source-matches-panel") ? "matches"
        : preview.matches('.document-bookmark-panel, [data-document-kind="bookmarks"]') ? "bookmark" : "outline";
      return { panel, header } as const;
    };
    const down = (event: globalThis.PointerEvent) => {
      const source = previewPanel(event.target);
      if (source) begin(source.panel, event);
    };
    const menu = (event: MouseEvent) => {
      const source = previewPanel(event.target);
      if (source) openPlacementMenuRef.current(source.panel, event, source.header);
    };
    owner.addEventListener("pointerdown", down);
    owner.addEventListener("contextmenu", menu);
    return () => {
      owner.removeEventListener("pointerdown", down);
      owner.removeEventListener("contextmenu", menu);
    };
  }, [begin, controller.enabled]);
  const { connectDockDrag } = controller;
  useLayoutEffect(() => {
    connectDockDrag(begin);
    return () => connectDockDrag();
  }, [begin, connectDockDrag]);
  useLayoutEffect(() => {
    if (!fileTree) return;
    fileTree.connectDrag(event => begin("files", event), (event, trigger) => openPlacementMenuRef.current("files", event, trigger));
    return () => fileTree.connectDrag();
  }, [begin, fileTree]);
  useLayoutEffect(() => {
    if (!fileTree || controller.fileTreeDocked) return;
    fileTree.showDropTarget(target?.row === "files" ? target.drop : undefined);
    return () => fileTree.showDropTarget(undefined);
  }, [controller.fileTreeDocked, fileTree, target]);
  const hint = (panel: DockPanel) => target?.row === panel ? target.drop : undefined;

  const saveRatio = (value: number) => {
    setError("");
    if (!saveWorkspaceLayout({ panelRatio: value })) {
      setRatio(controller.layout.panelRatio);
      setError("面板比例保存失败，请重试。");
    }
  };
  const drag = (event: PointerEvent<HTMLDivElement>, mode: "panel" | "width" | "matches" = "panel") => {
    if (event.button !== 0 || !root.current) return;
    event.preventDefault();
    event.stopPropagation();
    setError("");
    cleanup.current?.();
    controller.cancel();
    const handle = event.currentTarget;
    const pointer = event.pointerId;
    const dock = handle.closest<HTMLElement>(".document-panel-dock");
    if (!dock) return;
    const side = dock.classList.contains("dock-left") ? "left" : "right";
    const rect = dock.getBoundingClientRect();
    const liveWidth = `--document-dock-live-width-${side}`;
    // The outline/bookmark split occupies only the main grid when matches
    // are open. Preserve the grab offset instead of snapping to the pointer.
    const mainRect = handle.parentElement!.getBoundingClientRect();
    const startRatio = mode === "matches" ? matchesRatio : ratio;
    const owner = root.current.closest<HTMLElement>(".note-editor");
    const oldCursor = document.body.style.cursor,
      oldSelect = document.body.style.userSelect,
      oldWebkitSelect = document.body.style.webkitUserSelect;
    document.body.style.cursor =
      (horizontal && mode === "panel") || mode === "width" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    document.body.style.webkitUserSelect = "none";
    let nextRatio = mode === "matches" ? matchesRatio : ratio,
      nextWidth = rect.width;
    try {
      handle.setPointerCapture(pointer);
    } catch {
      /* older WebViews */
    }
    const move = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointer) return;
      if (mode === "width") {
        nextWidth = Math.min(
          (owner?.clientWidth ?? 1200) * (twoColumns ? 0.26 : 0.5),
          Math.max(
            horizontal ? 280 : 180,
            Math.min(
              horizontal ? 900 : 600,
              rect.width +
                (e.clientX - event.clientX) *
                  (side === "left" ? 1 : -1),
            ),
          ),
        );
        owner?.style.setProperty(liveWidth, `${nextWidth}px`);
      } else if (mode === "matches") {
        nextRatio = Math.max(0.15, Math.min(0.85, startRatio - (e.clientY - event.clientY) / Math.max(1, rect.height - 6)));
        setMatchesRatio(nextRatio);
      } else {
        nextRatio = Math.max(
          0.15,
          Math.min(
            0.85,
            startRatio + (horizontal
              ? (e.clientX - event.clientX) / Math.max(1, mainRect.width - 6)
              : (e.clientY - event.clientY) / Math.max(1, mainRect.height - 6)),
          ),
        );
        setRatio(nextRatio);
      }
    };
    const finish = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("blur", finish);
      document.body.style.cursor = oldCursor;
      document.body.style.userSelect = oldSelect;
      document.body.style.webkitUserSelect = oldWebkitSelect;
      if (handle.hasPointerCapture(pointer))
        handle.releasePointerCapture(pointer);
      cleanup.current = undefined;
      if (mode === "width") {
        const saved = controller.dock && (controller.dock.widths || controller.dock.groups.some(group => group.side))
          ? controller.changeDock(layout => layout && { ...layout, widths: { ...layout.widths, [side]: nextWidth } })
          : controller.saveWidth(nextWidth);
        owner?.style.removeProperty(liveWidth);
        if (!saved) {
          setError("面板宽度保存失败，请重试。");
        }
      } else if (mode === "matches") {
        if (!saveWorkspaceLayout({ matchesRatio: nextRatio })) {
          setMatchesRatio(controller.layout.matchesRatio);
          setError("匹配列表高度保存失败，请重试。");
        }
      } else saveRatio(nextRatio);
    };
    const up = (e: globalThis.PointerEvent) => {
      if (e.pointerId === pointer) finish();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("blur", finish);
    cleanup.current = finish;
  };
  const edgeScope = fileTree?.scope.current;
  const edgeTargets = (files = false) => controller.enabled && dockSides.map(side => <div key={side}
    className="document-dock-side-target" data-dock-side-target={side} data-dock-edge-for={files ? "files" : "panels"} aria-hidden="true">
    <span>{side === "left" ? "停靠左侧" : "停靠右侧"}</span>
  </div>);
  return (
    <>
      {target && <DocumentDockDropPreview target={target} />}
      {controller.enabled && placementMenu && <NotesContextMenu label="移动面板" target={placementMenu.target}
        close={() => setPlacementMenu(undefined)} actions={placementActions(placementMenu.source)} />}
      {!controller.pinned("outline") && outline}
      {!controller.pinned("bookmark") && bookmark}
      <div ref={root} className="document-dock-layer">
        {edgeTargets()}
        {edgeScope && createPortal(edgeTargets(true), edgeScope)}
        {dockSides.map(side => {
          const groups = columnGroups(side);
          if (controller.dock ? !groups.length : side !== defaultSide || !(hasPinned || showMatches)) return null;
          return (
        <aside
          key={side}
          className={`document-panel-dock dock-${side} dock-${horizontal ? "horizontal" : "vertical"}`}
          data-dock-side={side}
          aria-label={twoColumns ? `固定阅读面板（${side === "left" ? "左侧" : "右侧"}）` : "固定阅读面板"}
          onPointerDown={event => {
            if (!(event.target instanceof Element) || event.target.closest(".document-dock-tabs")) return;
            const header = dockHeader(event.target);
            if (!header) return;
            const panel = header.closest<HTMLElement>("[data-panel]")?.dataset.panel;
            if (isDockPanel(panel)) begin(panel, event.nativeEvent);
          }}
          onContextMenu={event => {
            if (!(event.target instanceof Element)) return;
            const tab = event.target.closest<HTMLElement>(".document-dock-tabs [data-dock-panel]");
            const header = dockHeader(event.target);
            if (!tab && !header) return;
            const panel = tab?.dataset.dockPanel ?? header?.closest<HTMLElement>("[data-panel]")?.dataset.panel;
            const trigger = tab ?? header?.querySelector<HTMLElement>(".document-panel-title") ?? header;
            if (trigger && isDockPanel(panel)) openPlacementMenu(panel, event.nativeEvent, trigger);
          }}
          onKeyDown={event => {
            if (!event.altKey || !(event.target instanceof HTMLElement)) return;
            const key = event.key;
            if (key !== "ArrowUp" && key !== "ArrowDown" && key !== "Enter") return;
            const row = event.target.closest<HTMLElement>("[data-dock-target]");
            const source = event.target.dataset.dockPanel ?? event.target.closest<HTMLElement>("[data-panel]")?.dataset.panel;
            if (!row || !isDockPanel(source) || !event.target.closest(`.document-dock-tabs, ${DOCUMENT_DOCK_HEADER}`)) return;
            const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-dock-target]")];
            const index = rows.indexOf(row);
            const adjacent = rows[index + (key === "ArrowDown" ? 1 : -1)] ?? (key === "Enter" ? rows[index + 1] : undefined);
            const peer = row.dataset.dockTarget === source ? row.dataset.dockPeer : row.dataset.dockTarget;
            const panel = key !== "Enter" && isDockPanel(peer) ? peer : adjacent?.dataset.dockTarget;
            if (!isDockPanel(panel)) return;
            event.preventDefault();
            event.stopPropagation();
            movePanel(source, { panel, drop: key === "Enter" ? "tab" : key === "ArrowUp" ? "before" : "after" });
            requestAnimationFrame(() => {
              if (document.activeElement !== document.body) return;
              root.current?.querySelector<HTMLElement>(`[data-dock-panel="${source}"], [data-panel="${source}"] .document-panel-title`)?.focus();
            });
          }}
        >
          <div
            className="document-dock-width-handle"
            role="separator"
            aria-label="调整阅读面板宽度"
            aria-orientation="vertical"
            onPointerDown={(event) => drag(event, "width")}
          />
          {controller.dock ? <CustomDocumentDock
            controller={controller} layout={controller.dock} groups={groups} showReset={!twoColumns || side === defaultSide}
            panels={{ outline: first, bookmark: second, matches: showMatches, files: controller.fileTreeDocked && fileTree && <div className="workbench-docked-tree" ref={fileTree.mount} /> }}
            labels={panelLabels}
            hint={hint}
          /> : <>
          {hasPinned && <div
            className={`document-panel-dock-main dock-${horizontal ? "horizontal" : "vertical"}${showMatches ? " has-matches" : ""}`}
            style={{
              [horizontal ? "gridTemplateColumns" : "gridTemplateRows"]:
              first && second
                ? compactBookmarks && !horizontal ? "minmax(0, 1fr) 6px max-content" : `${ratio}fr 6px ${1 - ratio}fr`
                : compactMain ? "max-content" : "minmax(0, 1fr)",
              ...(compactMain ? { flex: "0 0 auto" } : showMatches ? { flex: `0 0 calc(${(1 - matchesRatio) * 100}% - 3px)` } : {}),
            }}
          >
          {first && (
            <div className="document-panel-slot" data-panel="outline" data-dock-target="outline" data-dock-drop={hint("outline")}>
              {first}
            </div>
          )}
          {first && second && (
            <div
              className="document-panel-divider"
              role="separator"
              tabIndex={0}
              aria-label="调整目录与书签比例"
              aria-orientation={horizontal ? "vertical" : "horizontal"}
              aria-valuemin={15}
              aria-valuemax={85}
              aria-valuenow={Math.round(ratio * 100)}
              onPointerDown={(event) => drag(event)}
              onKeyDown={(event) => {
                const delta =
                  event.key === (horizontal ? "ArrowRight" : "ArrowDown")
                    ? 0.05
                    : event.key === (horizontal ? "ArrowLeft" : "ArrowUp")
                      ? -0.05
                      : 0;
                if (!delta && event.key !== "Home" && event.key !== "End")
                  return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? 0.15
                    : event.key === "End"
                      ? 0.85
                      : Math.max(0.15, Math.min(0.85, ratio + delta));
                setRatio(next);
                saveRatio(next);
              }}
            />
          )}
          {second && (
            <div className={`document-panel-slot${compactBookmarks ? " is-empty-bookmark" : ""}`} data-panel="bookmark" data-dock-target="bookmark" data-dock-drop={hint("bookmark")}>
              {second}
            </div>
          )}
          </div>}
          {showMatches && <>
            {hasPinned && <div
              className="document-panel-matches-divider"
              role="separator"
              tabIndex={0}
              aria-label="调整匹配列表高度"
              aria-orientation="horizontal"
              aria-valuemin={15}
              aria-valuemax={85}
              aria-valuenow={Math.round(matchesRatio * 100)}
              onPointerDown={(event) => drag(event, "matches")}
              onKeyDown={(event) => {
                const delta = event.key === "ArrowUp" ? 0.05 : event.key === "ArrowDown" ? -0.05 : 0;
                if (!delta && event.key !== "Home" && event.key !== "End") return;
                event.preventDefault();
                const next = event.key === "Home" ? 0.15 : event.key === "End" ? 0.85 : Math.max(0.15, Math.min(0.85, matchesRatio + delta));
                setMatchesRatio(next);
                if (!saveWorkspaceLayout({ matchesRatio: next })) setError("匹配列表高度保存失败，请重试。");
              }}
            />}
            <div className={`document-panel-matches-slot${hasPinned ? " has-pinned-panels" : ""}`} data-panel="matches" data-dock-target="matches" data-dock-drop={hint("matches")} style={hasPinned && !compactMain ? { flex: `0 0 calc(${matchesRatio * 100}% - 3px)` } : undefined}>{matches}</div>
          </>}
          </>}
        </aside>
          );
        })}
      </div>
      {(controller.error || error) && (
        <div role="alert" className="document-panel-error">
          {controller.error || error}
          <button
            type="button"
            aria-label="关闭布局提示"
            onClick={() => {
              setError("");
              controller.clearError();
            }}
          >
            ×
          </button>
        </div>
      )}
    </>
  );
}
