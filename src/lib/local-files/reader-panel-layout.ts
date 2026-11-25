import {
  normalizeDocumentDock,
  type DockPanel,
  type DockSide,
  type DocumentDockLayout,
} from "../document-dock-layout";
import type { BrowserSettingsStore } from "./browser-workspace-contract";

export const READER_DOCK_SIDE = "left";
export const DEFAULT_READER_PANEL_WIDTH = 280;
export const MIN_READER_PANEL_WIDTH = 180;
export const MAX_READER_PANEL_WIDTH = 600;
export const MIN_READING_WIDTH = 420;
export const READER_SEPARATOR_WIDTH = 8;
const key = "reader-panel-layout";
const budget = 4096;

export const readerPanels = ["outline", "bookmark"] as const;
export type PinnedReaderPanel = (typeof readerPanels)[number];

export function isPinnedReaderPanel(
  panel: unknown,
): panel is PinnedReaderPanel {
  return panel === "outline" || panel === "bookmark";
}

function normalizeReaderDock(dock: unknown) {
  return (
    normalizeDocumentDock(dock, {
      accepts: isPinnedReaderPanel,
      allowEmpty: true,
    }) ?? { groups: [], closed: [] }
  );
}

function migrateReaderDock(value: {
  panels: unknown[];
  hiddenPanels?: unknown;
  width?: unknown;
}) {
  const mapPanel = (panel: unknown) =>
    panel === "bookmarks" ? "bookmark" : panel;
  return normalizeReaderDock({
    groups: value.panels.map((item) => ({
      panels: [mapPanel(item)],
      weight: 1,
    })),
    closed: Array.isArray(value.hiddenPanels)
      ? value.hiddenPanels.map(mapPanel)
      : [],
    widths: { left: value.width },
  });
}

export function readReaderPanelLayout(
  store?: BrowserSettingsStore,
): DocumentDockLayout {
  try {
    const raw = store?.getItem(key);
    if (
      raw &&
      raw.length <= budget &&
      new TextEncoder().encode(raw).length <= budget
    ) {
      const value = JSON.parse(raw);
      if (value?.version === 2) return normalizeReaderDock(value.dock);
      if (value?.version === 1 && Array.isArray(value.panels))
        return migrateReaderDock(value);
    }
  } catch {
    // Invalid or inaccessible preferences use the default arrangement.
  }
  return { groups: [], closed: [] };
}

export function saveReaderPanelLayout(
  store: BrowserSettingsStore,
  dock: DocumentDockLayout,
) {
  store.setItem(
    key,
    JSON.stringify({ version: 2, dock: normalizeReaderDock(dock) }),
  );
}

export function readerDockWidthBudget(available: number, columns: number) {
  return available - MIN_READING_WIDTH - columns * READER_SEPARATOR_WIDTH;
}

export function readerDockWidths(
  layout: DocumentDockLayout,
  sides: DockSide[],
  available: number,
) {
  const budget = readerDockWidthBudget(available, sides.length);
  const preferred = sides.map(
    (side) =>
      (layout.widths?.[side] ?? DEFAULT_READER_PANEL_WIDTH) -
      MIN_READER_PANEL_WIDTH,
  );
  const extra = preferred.reduce((sum, width) => sum + width, 0);
  const ratio = extra
    ? Math.min(
        1,
        Math.max(0, budget - sides.length * MIN_READER_PANEL_WIDTH) / extra,
      )
    : 1;
  const widths: Record<DockSide, number> = { left: 0, right: 0 };
  sides.forEach((side, index) => {
    widths[side] =
      MIN_READER_PANEL_WIDTH + Math.floor(preferred[index] * ratio);
  });
  return widths;
}

export function resetReaderDock(
  layout: DocumentDockLayout,
): DocumentDockLayout {
  const pinned = new Set<DockPanel>(
    layout.groups.flatMap((group) => group.panels),
  );
  return {
    groups: readerPanels
      .filter((panel) => pinned.has(panel))
      .map((panel) => ({ panels: [panel], active: panel, weight: 1 })),
    closed: layout.closed,
  };
}
