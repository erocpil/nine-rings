import type { BrowserSettingsStore } from "./browser-workspace-contract";
import { browserSettings } from "./browser-settings";
import { fileSegments } from "./file-model";
export interface BrowserColumns { name: number; type: number; size: number; modified: number; autoName: boolean; autoModified: boolean }
export const DEFAULT_BROWSER_COLUMNS: BrowserColumns = { name: 110, type: 90, size: 72, modified: 145, autoName: true, autoModified: true };
export type BrowserColumn = "name" | "type" | "size" | "modified";
export const BROWSER_COLUMN_LABELS: Record<BrowserColumn, string> = { name: "名称", type: "类型", size: "大小", modified: "修改时间" };
export const OPTIONAL_BROWSER_COLUMNS = ["type", "size", "modified"] as const;
export const BROWSER_COLUMN_ACTION_WIDTH = 28;
const columnPadding = 10;
const columnGap = 8;
export const browserColumnInsets = (count: number) => columnPadding * 2 + (count - 1) * columnGap;
// The header action uses the row's end padding and part of the last header.
// Leave half a gap for the resize handle on the button's leading edge.
export const BROWSER_LAST_HEADER_INSET = BROWSER_COLUMN_ACTION_WIDTH - columnPadding + columnGap / 2;

export function fitNarrowBrowserColumns(columns: BrowserColumns, visible: readonly BrowserColumn[], width: number): BrowserColumns {
  const details = visible.filter(column => column !== "name");
  const available = width - browserColumnInsets(visible.length);
  const preferred = details.reduce((sum, column) => sum + columns[column], 0);
  const minimum = (column: BrowserColumn) => 26 + (column === details[details.length - 1] ? BROWSER_LAST_HEADER_INSET : 0);
  const detailsFloor = details.reduce((sum, column) => sum + minimum(column), 0);
  if (available >= columns.name + preferred && available - preferred >= available * 0.6) {
    return columns.autoName ? columns : { ...columns, autoName: true };
  }
  // Leave an absolute floor for the file name and keep the remaining columns
  // accessible by horizontal scrolling in exceptionally narrow views.
  const rowWidth = Math.max(available, DEFAULT_BROWSER_COLUMNS.name + detailsFloor);
  const name = Math.min(rowWidth - detailsFloor, Math.max(columns.name, Math.ceil(rowWidth * .6), rowWidth - preferred));
  const extra = rowWidth - name - detailsFloor;
  const fitted = { ...columns, name, autoName: true };
  for (const column of details) {
    const floor = minimum(column);
    fitted[column] = floor + Math.floor(extra * (columns[column] - floor) / Math.max(1, preferred - detailsFloor));
  }
  return fitted;
}
export function clampBrowserColumn(column: BrowserColumn, width: number) { const min = { name: 110, type: 64, size: 56, modified: 100 }[column]; return Number.isFinite(width) ? Math.round(Math.max(min, Math.min(column === "name" ? 1000 : 400, width))) : DEFAULT_BROWSER_COLUMNS[column]; }
export function parseBrowserColumns(raw: string | null): BrowserColumns {
  try { const value = JSON.parse(raw ?? "{}"); return { name: clampBrowserColumn("name", value.name), type: clampBrowserColumn("type", value.type), size: clampBrowserColumn("size", value.size), modified: clampBrowserColumn("modified", value.modified), autoName: value.autoName !== false, autoModified: typeof value.autoModified === "boolean" ? value.autoModified : value.modified === undefined || value.modified === DEFAULT_BROWSER_COLUMNS.modified }; }
  catch { return { ...DEFAULT_BROWSER_COLUMNS }; }
}
export const BROWSER_FAVORITES_KEY = "nr:file-browser-favorites";
export const BROWSER_FAVORITES_EVENT = "nr:file-browser-favorites-change";
export const BROWSER_FILE_FAVORITES_KEY = "nr:file-browser-file-favorites";
export interface BrowserFavorite { rootId: string; node: string; rootLabel?: string; link?: true }
type FavoriteKind = "directory" | "file";
const favoriteKey = (kind: FavoriteKind) => kind === "file" ? BROWSER_FILE_FAVORITES_KEY : BROWSER_FAVORITES_KEY;
const favoriteLimit = 40;
export const browserFavoriteId = ({ rootId, node }: BrowserFavorite) => JSON.stringify([rootId, node]);
export const isBrowserFavoriteStorageKey = (key: string | null) => key === null || key.endsWith(BROWSER_FAVORITES_KEY) || key.endsWith(BROWSER_FILE_FAVORITES_KEY);
export function parseBrowserFavorites(raw: string | null, kind: FavoriteKind = "directory"): BrowserFavorite[] {
  try {
    if (!raw || raw.length > 256 * 1024) return [];
    const value = JSON.parse(raw); if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    return value.slice(0, favoriteLimit).flatMap(item => {
      if (!item || typeof item.rootId !== "string" || !item.rootId || item.rootId.length > 4096 || typeof item.node !== "string" || item.node.length > 4096 || (kind === "file" && !item.node)) return [];
      try { fileSegments(item.node); } catch { return []; }
      const key = browserFavoriteId(item);
      if (seen.has(key)) return [];
      seen.add(key);
      const rootLabel = typeof item.rootLabel === "string" ? item.rootLabel.slice(0, 512) : "";
      return [{ rootId: item.rootId, node: item.node, ...(rootLabel && { rootLabel }), ...(kind === "file" && item.link === true ? { link: true as const } : {}) }];
    });
  } catch { return []; }
}
export function readBrowserFavorites(store: BrowserSettingsStore = browserSettings(), kind: FavoriteKind = "directory") {
  try { return parseBrowserFavorites(store.getItem(favoriteKey(kind)), kind); } catch { return []; }
}
export function saveBrowserFavorites(values: BrowserFavorite[], store: BrowserSettingsStore = browserSettings(), kind: FavoriteKind = "directory") {
  if (values.length > favoriteLimit) throw new Error(`最多收藏 ${favoriteLimit} 个${kind === "file" ? "文件" : "目录"}，请先移除不再使用的项目`);
  const serialized = JSON.stringify(values);
  if (parseBrowserFavorites(serialized, kind).length !== values.length) throw new Error("收藏路径无效或超过存储限制");
  store.setItem(favoriteKey(kind), serialized);
  window.dispatchEvent(new Event(BROWSER_FAVORITES_EVENT));
}
export function browserFullPath(parent: string, name: string) {
  return `${parent.replace(/[\\/]+$/, "")}${parent.includes("\\") ? "\\" : "/"}${name}`;
}
export const isHomeDirectoryInput = (value: string) => /^~(?:[\\/]|$)/.test(value.trim());

/** Undefined leaves `~` to the resolver's existing rejection. */
export async function homeForDirectoryInput(value: string, rootId: string, roots: readonly { id: string; remoteHost?: string }[], homeDirectory?: () => Promise<string>) {
  if (!homeDirectory || !isHomeDirectoryInput(value)) return undefined;
  if (roots.find(root => root.id === rootId)?.remoteHost) throw new Error("远端目录不支持展开 ~，请输入授权根内相对路径");
  return homeDirectory();
}

/** Resolve pasted paths only against host-provided authorized root paths. The
 * resulting relative node is still checked by the existing directory service. */
export function resolveBrowserDirectoryInput(value: string, currentRootId: string, roots: Array<{ id: string; path: string }>, home?: string) {
  let input = value.trim().replace(/\\/g, "/");
  if (home !== undefined && isHomeDirectoryInput(input)) {
    const base = home.replace(/\\/g, "/");
    if (!/^(?:\/|[a-z]:\/)/i.test(base)) throw new Error("无法确定本机主目录");
    // The expanded path takes the same authorized-root matching below.
    input = base.replace(/\/+$/, "") + "/" + input.slice(2).replace(/^\/+/, "");
  }
  if (input.startsWith("~/")) throw new Error("请使用完整路径或授权根内相对路径，不展开 ~");
  const absolute = input.startsWith("/") || /^[a-z]:\//i.test(input);
  if (!absolute) { const node = input.replace(/\/+$/, ""); fileSegments(node); return { rootId: currentRootId, node }; }
  const path = input.replace(/\/+$/, "") || "/";
  const windows = /^[a-z]:(?:\/|$)/i.test(path) || path.startsWith("//");
  const fold = (value: string) => windows ? value.toLowerCase() : value;
  for (const root of [...roots].sort((a, b) => b.path.length - a.path.length)) {
    const base = root.path.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
    if (fold(path) !== fold(base) && !(base === "/" ? path.startsWith("/") && !windows : fold(path).startsWith(`${fold(base)}/`))) continue;
    const node = path === base || fold(path) === fold(base) ? "" : path.slice(base === "/" ? 1 : base.length + 1);
    fileSegments(node); return { rootId: root.id, node };
  }
  throw new Error("路径不在已授权目录内，请先明确授权对应目录");
}
