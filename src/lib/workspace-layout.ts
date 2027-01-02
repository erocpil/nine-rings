import { editorDisplayKey } from "./local-files/editor-display-storage";

export const WORKSPACE_LAYOUT_KEY = "nr:workspaceLayout";
const LEGACY_OUTLINE_DOCK = "nr:documentOutlineDock";
const LEGACY_OUTLINE_WIDTH = "nr:documentOutlineWidth";
export const WORKSPACE_LAYOUT_STORAGE_KEYS = [WORKSPACE_LAYOUT_KEY, LEGACY_OUTLINE_DOCK, LEGACY_OUTLINE_WIDTH] as const;
export const WORKSPACE_LAYOUT_EVENT = "nr:workspace-layout-change";
export interface WorkspaceLayout {
  fullscreenQuietChrome: boolean;
  quietChromeScope: "always" | "fullscreen" | "windowed";
  summaryInteraction: "sidebar" | "click" | "hover";
  summaryVisibleRows: number;
  sidebarSide: "left" | "right";
  panelsSide: "left" | "right";
  panelsArrangement: "vertical" | "horizontal";
  panelRatio: number;
  matchesRatio: number;
  panelWidth: number;
  horizontalPanelWidth: number;
  outlinePinned: boolean;
  bookmarkPinned: boolean;
}
export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayout = {
  fullscreenQuietChrome: false,
  quietChromeScope: "fullscreen",
  summaryInteraction: "click",
  summaryVisibleRows: 16,
  sidebarSide: "left",
  panelsSide: "left",
  panelsArrangement: "vertical",
  panelRatio: 2 / 3,
  matchesRatio: 1 / 3,
  panelWidth: 280,
  horizontalPanelWidth: 520,
  outlinePinned: false,
  bookmarkPinned: false,
};
// A host window may choose its own default dock side. Records written before
// that choice carry the shared default even when the user never picked it,
// so only marked records keep an explicit side.
let hostPanelsSide: WorkspaceLayout["panelsSide"] | undefined;
const HOST_SIDE_MARK = "panelsSideChosen";
export function setDefaultPanelsSide(side: WorkspaceLayout["panelsSide"] | undefined) {
  hostPanelsSide = side;
}
const defaultPanelsSide = () => hostPanelsSide ?? DEFAULT_WORKSPACE_LAYOUT.panelsSide;
const number = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
export function normalizeWorkspaceLayout(value: unknown): WorkspaceLayout {
  const v =
    value && typeof value === "object"
      ? (value as Partial<WorkspaceLayout>)
      : {};
  return {
    fullscreenQuietChrome: v.fullscreenQuietChrome === true,
    quietChromeScope: v.quietChromeScope === "always" || v.quietChromeScope === "windowed" ? v.quietChromeScope : "fullscreen",
    summaryInteraction: v.summaryInteraction === "click" || v.summaryInteraction === "hover" ? v.summaryInteraction : v.summaryInteraction === "sidebar" ? "sidebar" : "click",
    summaryVisibleRows: Math.round(number(v.summaryVisibleRows, DEFAULT_WORKSPACE_LAYOUT.summaryVisibleRows, 1, 50)),
    sidebarSide: v.sidebarSide === "right" ? "right" : "left",
    panelsSide: v.panelsSide === "right" || v.panelsSide === "left" ? v.panelsSide : defaultPanelsSide(),
    panelsArrangement:
      v.panelsArrangement === "horizontal" ? "horizontal" : "vertical",
    panelRatio: number(v.panelRatio, 2 / 3, 0.15, 0.85),
    matchesRatio: number(v.matchesRatio, 1 / 3, 0.15, 0.85),
    panelWidth: number(v.panelWidth, 280, 180, 600),
    horizontalPanelWidth: number(v.horizontalPanelWidth, 520, 280, 900),
    outlinePinned: v.outlinePinned === true,
    bookmarkPinned: v.bookmarkPinned === true,
  };
}
export function readWorkspaceLayout(): WorkspaceLayout {
  try {
    const raw = localStorage.getItem(editorDisplayKey(WORKSPACE_LAYOUT_KEY));
    if (raw) {
      const stored = JSON.parse(raw);
      const layout = normalizeWorkspaceLayout(stored);
      return hostPanelsSide && stored?.[HOST_SIDE_MARK] !== true && layout.panelsSide === DEFAULT_WORKSPACE_LAYOUT.panelsSide
        ? { ...layout, panelsSide: hostPanelsSide } : layout;
    }
    const oldDock = localStorage.getItem(editorDisplayKey(LEGACY_OUTLINE_DOCK));
    const legacySide = oldDock === "left" || oldDock === "right" ? oldDock : undefined;
    return normalizeWorkspaceLayout({
      outlinePinned: legacySide !== undefined,
      panelsSide: legacySide ?? defaultPanelsSide(),
      panelWidth:
        Number(localStorage.getItem(editorDisplayKey(LEGACY_OUTLINE_WIDTH))) || 280,
    });
  } catch {
    return { ...DEFAULT_WORKSPACE_LAYOUT, panelsSide: defaultPanelsSide() };
  }
}
export function saveWorkspaceLayout(patch: Partial<WorkspaceLayout>): boolean {
  try {
    localStorage.setItem(
      editorDisplayKey(WORKSPACE_LAYOUT_KEY),
      JSON.stringify({
        ...normalizeWorkspaceLayout({ ...readWorkspaceLayout(), ...patch }),
        ...(hostPanelsSide ? { [HOST_SIDE_MARK]: true } : {}),
      }),
    );
    window.dispatchEvent(new Event(WORKSPACE_LAYOUT_EVENT));
    return true;
  } catch {
    return false;
  }
}
