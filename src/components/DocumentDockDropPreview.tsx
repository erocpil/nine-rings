import { createPortal } from "react-dom";
import type { DockTarget } from "../hooks/useDocumentDockDrag";
import { dockSides, type DockDrop } from "../lib/document-dock-layout";

export function DocumentDockEdgeTargets({ files = false }: { files?: boolean }) {
  return dockSides.map(side => (
    <div key={side} className="document-dock-side-target" data-dock-side-target={side}
      data-dock-edge-for={files ? "files" : "panels"} aria-hidden="true">
      <span>{side === "left" ? "停靠左侧" : "停靠右侧"}</span>
    </div>
  ));
}

const zones: Array<{ drop: DockDrop; label: string }> = [
  { drop: "before", label: "停靠到上方" },
  { drop: "tab", label: "合并为标签" },
  { drop: "after", label: "停靠到下方" },
];

export function DocumentDockDropPreview({ target }: { target: DockTarget }) {
  const { bounds, drop, side, tabEdge, tabPosition } = target;
  const labels = side
    ? [{ drop: "tab", label: side === "left" ? "停靠到左侧" : "停靠到右侧" }]
    : zones.filter(zone => bounds.height >= 142 || zone.drop === drop);
  return createPortal(
    <div className="document-dock-drop-preview" aria-hidden="true" data-placement={side ?? drop}
      style={{ left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height }}>
      <div className="document-dock-drop-surface" />
      {tabEdge !== undefined && <div className="document-dock-tab-insertion" style={{ left: Math.max(1, Math.min(bounds.width - 3, tabEdge - bounds.left)) }} />}
      {labels.map(zone => {
        const selected = Boolean(side) || zone.drop === drop;
        const label = selected && tabPosition ? (tabPosition === "before" ? "插入到标签前" : "插入到标签后") : zone.label;
        return <span key={zone.drop} className="document-dock-drop-label" data-zone={zone.drop} data-selected={selected || undefined}
          data-compact={bounds.height < 142 || undefined}>{label}</span>;
      })}
    </div>,
    document.body,
  );
}
