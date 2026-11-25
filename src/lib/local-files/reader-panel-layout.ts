import type { BrowserSettingsStore } from "./browser-workspace-contract";

export type PinnedReaderPanel = "outline" | "bookmarks";
export const MIN_READER_PANEL_WIDTH = 180;
export const MAX_READER_PANEL_WIDTH = 600;
const key = "reader-panel-layout";
const budget = 4096;

interface ReaderPanelLayout {
  version: 1;
  panels: PinnedReaderPanel[];
  hiddenPanels?: PinnedReaderPanel[];
  width: number;
}

export function normalizeReaderPanelWidth(width: number) {
  return Math.round(
    Math.min(MAX_READER_PANEL_WIDTH, Math.max(MIN_READER_PANEL_WIDTH, width)),
  );
}

export function readReaderPanelLayout(
  store?: BrowserSettingsStore,
): ReaderPanelLayout {
  const defaults: ReaderPanelLayout = { version: 1, panels: [], width: 280 };
  try {
    const raw = store?.getItem(key);
    if (
      !raw ||
      raw.length > budget ||
      new TextEncoder().encode(raw).length > budget
    )
      return defaults;
    const value = JSON.parse(raw);
    if (value?.version !== 1 || !Array.isArray(value.panels)) return defaults;
    const panels = [
      ...new Set<PinnedReaderPanel>(value.panels.filter(isPinnedReaderPanel)),
    ];
    const hiddenPanels = Array.isArray(value.hiddenPanels)
      ? panels.filter((panel) => value.hiddenPanels.includes(panel))
      : [];
    return {
      ...defaults,
      panels,
      ...(hiddenPanels.length ? { hiddenPanels } : {}),
      width: Number.isFinite(value.width)
        ? normalizeReaderPanelWidth(value.width)
        : defaults.width,
    };
  } catch {
    return defaults;
  }
}

export function isPinnedReaderPanel(
  panel: unknown,
): panel is PinnedReaderPanel {
  return panel === "outline" || panel === "bookmarks";
}

export function saveReaderPanelLayout(
  store: BrowserSettingsStore,
  layout: ReaderPanelLayout,
) {
  // The normalized record contains at most two panel IDs and one bounded width.
  store.setItem(key, JSON.stringify(layout));
}
