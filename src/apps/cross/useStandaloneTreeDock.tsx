import type { RefObject } from "react";
import { DocumentDockDropPreview, DocumentDockEdgeTargets } from "../../components/DocumentDockDropPreview";
import { NotesContextMenu } from "../../components/NotesContextMenu";
import { useDocumentDockPlacement } from "../../hooks/useDocumentDockPlacement";
import type { DockSide } from "../../lib/document-dock-layout";

/** Side placement for the file tree when no document workspace hosts docking,
 * such as an empty window or a document that is still loading. */
export function useStandaloneTreeDock(scope: RefObject<HTMLElement>, enabled: boolean, side: DockSide, move: (side: DockSide) => void) {
  const { begin, target, openPlacementMenu, placementMenu } = useDocumentDockPlacement({
    root: scope,
    scope,
    enabled,
    labels: { files: "文件树" },
    movePanel: (_, destination) => { if (destination.side) move(destination.side); },
    canPlace: (_, destination) => Boolean(destination.side && destination.side !== side),
    sideBounds: (_, destination) => {
      if (!scope.current) return;
      const body = scope.current.getBoundingClientRect();
      const width = Math.min(body.width * 0.42, parseFloat(getComputedStyle(scope.current).getPropertyValue("--workbench-tree-width")) || 240);
      return new DOMRect(destination === "left" ? body.left : body.right - width, body.top, width, body.height);
    },
  });
  return {
    begin: (event: PointerEvent) => begin("files", event),
    openMenu: (event: MouseEvent, trigger: HTMLElement) => openPlacementMenu("files", event, trigger),
    overlay: enabled && <>
      {target && <DocumentDockDropPreview target={target} />}
      {placementMenu && <NotesContextMenu label="移动面板" {...placementMenu} />}
      <DocumentDockEdgeTargets files />
    </>,
  };
}
