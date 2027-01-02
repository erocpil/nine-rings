import { DirectoryButton, type DirectoryAction, type DirectoryTool } from "./FileBrowserDirectoryTools";
import { useBrowserDisplay } from "../hooks/useBrowserDisplay";
import { useNativeMenuActions } from "../hooks/useNativeMenuActions";
import { flushSync } from "react-dom";
import { BROWSER_LIST_FONTS, browserDateText, browserDisplayColumns } from "../lib/local-files/browser-display";
import { FileBrowserDisplaySettings } from "./FileBrowserDisplaySettings";
import { useBrowserModifiedWidth } from "../hooks/useBrowserModifiedWidth";
import { isMacPlatform, isPrimaryShortcutModifier, isSelectAllShortcut, SELECT_FOCUSED_CONTENT_EVENT } from "../lib/shortcuts";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { FileBrowserFileDetails } from "./FileBrowserFileDetails";
import { browserTabAnchor, browserTabAllows, type BrowserWorkspaceTab } from "../lib/local-files/browser-tabs";
import { useCallback, useEffect, useLayoutEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Dispatch, type SetStateAction, type ReactNode, type CSSProperties, type ClipboardEvent, type DragEvent, type Ref } from "react";
import { browserItemParent, browserSelectionParent, browserLocation, moveBrowserHistory, navigateBrowserPane, selectBrowserItems, toggleBrowserHidden, updateBrowserLocation, type BrowserPaneState } from "../lib/local-files/browser-state";
import { fileSegments, localFileLinkLabel, type FileNode, type FileRoot, type LocalFileFingerprint } from "../lib/local-files/file-model";
import type { BrowserDirectoryProvider } from "../lib/local-files/browser-contract";
import { FileEntryIcon } from "./FileEntryIcon";
import { ParentDirectoryButton } from "./ParentDirectoryButton";
import type { NotesMenuTarget } from "./NotesContextMenu";
import { ToolbarIcon } from "./ToolbarIcon";
import { browserNavigationIndex, browserRowScroll, browserTypeahead, type BrowserTypeahead } from "../lib/local-files/browser-keyboard";
import { compileFileListFilter, DEFAULT_FILE_LIST_FILTER_INPUT, type FileListFilterInput } from "../lib/local-files/file-list-filter";
import { FileBrowserLocations } from "./FileBrowserLocations";
import { FileBrowserBreadcrumbs } from "./FileBrowserBreadcrumbs";
import { FileBrowserContextMenu, type FileBrowserMenuAction } from "./FileBrowserContextMenu";
import { BROWSER_COLUMN_ACTION_WIDTH, BROWSER_COLUMN_LABELS, browserColumnInsets, browserFullPath, clampBrowserColumn, DEFAULT_BROWSER_COLUMNS, fitNarrowBrowserColumns, parseBrowserColumns, type BrowserColumn } from "../lib/local-files/browser-preferences";
import { copyToClipboard } from "../lib/clipboard";
import { useTransientMessage } from "../hooks/useTransientMessage";
import { appendLocalFileNodes, sameLocalFilePage, type LocalFileSort, localFileTypeLabel } from "../lib/local-files/tree";
import { useFileBrowserHost } from "./FileBrowserHost";
import type { BrowserOperation } from "../lib/local-files/browser-operation-contract";
import { FileBrowserColumnHeaders } from "./FileBrowserColumnHeaders";
import { useFileBrowserTree } from "../hooks/useFileBrowserTree";
import { AUTO_REFRESH_ERROR_PREFIX } from "../lib/local-files/auto-refresh-errors";
import { useFileBrowserRefresh } from "../hooks/useFileBrowserRefresh";
import { browserRefreshScroll, browserRefreshSelection, readBrowserPage, readBrowserPages } from "../lib/local-files/browser-refresh";
import { SCREENSHOT_DRAG_TYPE, BROWSER_DRAG_TYPE } from "../lib/local-files/browser-drag";
import { browserPreviewIndex, browserSelectionSummary, canOpenTextInEditor, type BrowserPreviewNavigation } from "../lib/local-files/browser-preview";
import { isLocalFileTreeReadOnly } from "../lib/local-files/access";
import { useInlineFileRename } from "../hooks/useInlineFileRename";
import { useBrowserFileClipboard } from "../hooks/useBrowserFileClipboard";
import { InlineFileRename } from "./InlineFileRename";
import type { FileBrowserCurrentItem, FileBrowserPaneExtension } from "./FileBrowserPaneExtension";
import type { BrowserDirectorySizeCache } from "../lib/local-files/browser-directory-size";

const sizeText = (size: number) => size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
type Provider = BrowserDirectoryProvider;
interface Props {
  extension?: FileBrowserPaneExtension;
  applicationMenu?: boolean;
  onShell?: (rootId: string, node: string) => void;
  revealNode?: string;
  row?: number;
  target?: boolean;
  prioritizeNames?: boolean;
  rowControl?: { count: number; change(count: number): void };
  tabBar?: ReactNode;
  previewRef: Ref<BrowserPaneHandle>;
  side: 0 | 1;
  tabId: string;
  onCurrentChange: (side: 0 | 1, tabId: string, rootId: string, directory: string, item: FileBrowserCurrentItem | null, intent?: "select" | { previousSelection?: string }) => void;
  preservePreviewOnContext?: boolean;
  active: boolean;
  visible: boolean;
  refreshPaused: boolean;
  onExternalChange: () => void;
  revision: number;
  pane: BrowserPaneState;
  roots: FileRoot[];
  provider: Provider;
  directorySizes?: BrowserDirectorySizeCache;
  onChange: Dispatch<SetStateAction<BrowserPaneState>>;
  onActivate: () => void;
  onChoose: () => void;
  onRefreshRoots: () => void;
  onShelf?: (rootId: string, rootName: string, parent: string, selected: readonly string[]) => void;
  onOpen: (rootId: string, rootName: string, node: FileNode, siblings?: readonly FileNode[]) => void;
  onOperation: (kind: BrowserOperation["kind"], selection?: readonly string[]) => void;
  operationDisabled: (kind: BrowserOperation["kind"], count: number, selection?: readonly string[]) => boolean;
  onPreview: () => void;
  onClipboardPasteQueued: () => void;
  onDragStart: (event: DragEvent, nodes: readonly string[], parent: string) => void;
  onDragEnd: () => void;
  onScreenshot?: (ticket:string,parent:string)=>void;
  canDrop: (parent: string, moving: boolean) => boolean;
  onDrop: (event: DragEvent, parent: string) => void;
}
export interface BrowserPaneHandle extends BrowserPreviewNavigation {
  canToggleTree: boolean;
  toggleTree(): void;
}

export function FileBrowserPane({ extension, row = 0, rowControl, target, side, tabId, onCurrentChange, preservePreviewOnContext = false, prioritizeNames = false, active, visible, refreshPaused, onExternalChange, revision, pane, roots, provider, directorySizes, onChange, onActivate, onChoose, onRefreshRoots, onOpen, onShelf, onOperation, operationDisabled, onPreview, onClipboardPasteQueued, tabBar, onDragStart, onDragEnd, canDrop, onDrop, onScreenshot, previewRef, revealNode, onShell, applicationMenu = false }: Props) {
  const workspace = useFileBrowserHost();
  const { display, inherited, change: changeDisplay } = useBrowserDisplay(workspace.settings, side);
  const ROW = display.rowHeight;
  const [displaySettings, setDisplaySettings] = useState(false);
  const compact = workspace.presentation === "compact";
  const location = browserLocation(pane);
  const rootId = location?.rootId ?? "", node = location?.node ?? "";
  const root = roots.find(item => item.id === rootId);
  const [hintPath, setHintPath] = useState<{ rootId: string; node: string; path: string } | null>(null);
  useEffect(() => {
    if (!rootId || !visible) return;
    let live = true;
    void workspace.displayPath(rootId, node).then(path => { if (live) setHintPath({ rootId, node, path }); }).catch(() => { if (live) setHintPath(null); });
    return () => { live = false; };
  }, [workspace, rootId, node, visible]);
  const [query, setQuery] = useState("");
  const [filterSettings, setFilterSettings] = useState(DEFAULT_FILE_LIST_FILTER_INPUT);
  const hasFilterOptions = Object.keys(filterSettings).some(key => filterSettings[key as keyof FileListFilterInput] !== DEFAULT_FILE_LIST_FILTER_INPUT[key as keyof FileListFilterInput]);
  const filterActive = Boolean(query.trim()) || hasFilterOptions;
  const clearFilter = () => { setQuery(""); setFilterSettings(DEFAULT_FILE_LIST_FILTER_INPUT); };
  const resetListPosition = () => {
    setScroll(0);
    onChange(current => updateBrowserLocation(current, { scrollTop: 0, selected: [] }));
  };
  const listOptions = useMemo(() => ({
    sort: pane.sort, showHidden: pane.showHidden, query, includeLinks: true,
    ...(hasFilterOptions ? compileFileListFilter(filterSettings) : {}),
  }), [pane.sort, pane.showHidden, query, hasFilterOptions, filterSettings]);
  const [rootNodes, setNodes] = useState<FileNode[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [scroll, setScroll] = useState(location?.scrollTop ?? 0);
  const [height, setHeight] = useState(400);
  const [width, setWidth] = useState(363), [scrollLeft, setScrollLeft] = useState(0);
  const [metadata, setMetadata] = useState<Record<string, LocalFileFingerprint>>({});
  const [focused, setFocused] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ parent: string; moving: boolean } | null>(null);
  const [typeahead, setTypeahead] = useState<BrowserTypeahead>({ query: "", at: 0 });
  const [columns, setColumns] = useState(() => { try { return parseBrowserColumns(workspace.settings.getItem(`nr:file-browser-columns:${side}`)); } catch { return { ...DEFAULT_BROWSER_COLUMNS }; } });
  const [paging, setPaging] = useState(false), [autoFailed, setAutoFailed] = useState(false);
  const [menu, setMenu] = useState<{ target: NotesMenuTarget; item: FileNode; selection: string[]; path: string | null } | null>(null);
  const [backgroundMenu, setBackgroundMenu] = useState<NotesMenuTarget | null>(null);
  const { message, showMessage, clearMessage } = useTransientMessage();
  const clipboard = useBrowserFileClipboard(workspace, onClipboardPasteQueued, showMessage);
  const treeView = compact && pane.view === "tree";
  const supportsChanges = useCallback((id: string) => workspace.supportsDirectoryChanges(id), [workspace]);
  const treeMessage = useRef<string | null>(null);
  treeMessage.current = message;
  const showTreeError = useCallback((text: string) => {
    // Keep permanent authorization / missing-path failures until recovery or navigation.
    showMessage(text, /请重新授权|已不存在或无法打开|请手动刷新或关闭标签/.test(text) ? 0 : "error");
  }, [showMessage]);
  const clearTreeAutoRefreshError = useCallback(() => {
    if (treeMessage.current?.startsWith(AUTO_REFRESH_ERROR_PREFIX)) clearMessage();
  }, [clearMessage]);
  const key = JSON.stringify([rootId, node, listOptions, refresh, revision, revealNode]);
  const loadedKey = useRef("");
  const listedLocation = useRef<{ rootId: string; node: string } | null>(null);
  const tree = useFileBrowserTree({ enabled: treeView, visible: visible && Boolean(root), busy: refreshPaused || loading || loadedKey.current !== key || Boolean(menu),
    rootId, node, roots, nodes: rootNodes, options: listOptions, provider, supportsChanges, revision: `${revision}:${refresh}`, onError: showTreeError, onAutoRefreshRecovered: clearTreeAutoRefreshError });
  const nodes = tree.nodes;
  const clipboardTarget = (parent = node) => root && !root.remoteHost ? { rootId, rootName: root.name, parent } : null;
  const clipboardSource = (selection: readonly string[]) => {
    const parent = browserSelectionParent(selection);
    const location = parent === undefined ? null : clipboardTarget(parent);
    if (!location) return null;
    const transferable = new Set(nodes.filter(item => !item.link).map(item => item.id));
    if (selection.some(id => !transferable.has(id))) return null;
    return { ...location, nodes: selection };
  };
  const listId = useId();
  const rowId = (id: string) => `${listId}-${encodeURIComponent(id)}`;
  const scrollRef = useRef<HTMLDivElement>(null);
  const rename = useInlineFileRename(workspace.queue, compact && visible && active ? JSON.stringify([rootId, node, filterSettings, query]) : "",
    () => scrollRef.current?.focus({ preventScroll: true }));
  const pendingReveal = useRef<number | null>(null);
  const measuredModifiedWidth = useBrowserModifiedWidth(scrollRef, nodes, metadata, display);
  const visibleColumns = browserDisplayColumns(display, compact);
  const preferredColumns = { ...columns, modified: columns.autoModified ? measuredModifiedWidth : columns.modified };
  const namePriority = compact && (prioritizeNames || width < 520);
  const layoutColumns = namePriority ? fitNarrowBrowserColumns(preferredColumns, visibleColumns, width) : preferredColumns;
  const columnsMinWidth = visibleColumns.reduce((sum, column) => sum + layoutColumns[column], browserColumnInsets(visibleColumns.length));
  const columnStyle = { "--browser-columns": visibleColumns.map(column => column === "name" && layoutColumns.autoName ? `minmax(${layoutColumns.name}px, 1fr)` : `${layoutColumns[column]}px`).join(" "), "--browser-columns-min": `${columnsMinWidth}px`, "--browser-column-actions": compact ? `${BROWSER_COLUMN_ACTION_WIDTH}px` : undefined, "--browser-row-height": `${ROW}px`, "--browser-font-size": `${display.fontSize}px`, "--browser-list-font-family": BROWSER_LIST_FONTS.find(font => font.value === display.fontFamily)?.family ?? "inherit" } as CSSProperties;
  useLayoutEffect(() => {
    if (!namePriority || !scrollRef.current) return;
    scrollRef.current.scrollLeft = 0;
    setScrollLeft(0);
  }, [namePriority]);
  const previousRowHeight = useRef(ROW);
  useLayoutEffect(() => {
    const previous = previousRowHeight.current; previousRowHeight.current = ROW;
    if (previous === ROW || !scrollRef.current) return;
    const top = scroll / previous * ROW;
    scrollRef.current.scrollTop = top; setScroll(scrollRef.current.scrollTop);
    onChange(current => updateBrowserLocation(current, { scrollTop: scrollRef.current!.scrollTop }));
  }, [ROW, onChange, scroll]);
  const request = useRef<AbortController | null>(null);
  const metadataCache = useRef(new Map<string, LocalFileFingerprint>());
  const pageBusy = useRef<AbortController | null>(null);
  const anchor = useRef<string | null>(null);
  const cursor = useRef<string | null>(null);
  const contextCursor = useRef<{ preview?: string } | null>(null);
  const restoring = useRef(false);
  const refreshPosition = useRef<number | null>(null);
  const selected = useMemo(() => location?.selected ?? [], [location?.selected]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const linkIds = useMemo(() => new Set(nodes.filter(item => item.link).map(item => item.id)), [nodes]);
  const hasLink = (selection: readonly string[]) => selection.some(id => linkIds.has(id));
  const selectionSummary = useMemo(() => browserSelectionSummary(nodes, selected, metadata), [nodes, selected, metadata]);
  const directoryCount = nodes.filter(item => item.directory).length;
  const listingCount = `${nodes.length} 项${next !== null ? "（已加载）" : ""}`;
  const listingDetails = `${listingCount} · ${directoryCount} 目录 / ${nodes.length - directoryCount} 文件`;
  const selectionCount = selected.length ? `选中 ${selected.length} 项` : "";
  const selectedDirectorySize = selectionSummary.directories === 1 && selected.length === 1 ? directorySizes?.lastMeasured(rootId, selected[0]) : undefined;
  const selectedSize = selectedDirectorySize ? sizeText(selectedDirectorySize.bytes) : selectionSummary.files
    ? `${selectionSummary.directories || selectionSummary.unknown ? "已统计 " : ""}${sizeText(selectionSummary.bytes)}`
    : "";
  const compactStatus = selectionCount ? [selectionCount, selectedSize].filter(Boolean).join(" · ") : listingCount;
  const selectionDetails = [
    selectionCount,
    selectionSummary.files ? `已统计 ${selectionSummary.files} 个文件，共 ${selectionSummary.bytes} B` : "",
    selectedDirectorySize ? `目录逻辑大小 ${sizeText(selectedDirectorySize.bytes)}` : "",
    !selectedDirectorySize && selectionSummary.directories ? `${selectionSummary.directories} 个目录${selected.length === 1 ? "未统计内部大小" : "的大小单独显示"}` : "",
    selectionSummary.unknown ? `${selectionSummary.unknown} 项大小未知` : "",
  ].filter(Boolean);
  const visibleRows = Math.max(1, Math.ceil(height / ROW));
  // The old scroll snapshot can outlive a much shorter refreshed listing.
  // Keep a full viewport available while the DOM/state restoration commits.
  const start = Math.max(0, Math.min(Math.max(0, nodes.length - visibleRows), Math.floor(scroll / ROW) - 4));
  const end = Math.min(nodes.length, start + visibleRows + 10);
  useFileBrowserRefresh({
    enabled: visible && Boolean(root) && workspace.supportsDirectoryChanges(rootId),
    identity: key, rootId, node, options: listOptions, provider,
    canRead: () => !refreshPaused && !menu && Boolean(scrollRef.current?.getClientRects().length) && !restoring.current
      && !(document.activeElement instanceof HTMLElement && document.activeElement.matches("input, textarea, select, [contenteditable='true']"))
      && ![...document.querySelectorAll<HTMLElement>("[role='menu'], [role='dialog']")].some(element => element.getClientRects().length > 0),
    onError: text => showMessage(text, "error"),
    snapshot: {
      ready: !loading && !paging && loadedKey.current === key,
      nodes: rootNodes, visibleIds: nodes.slice(start, end).map(item => item.id),
      apply: (page, properties) => {
        const changed = !sameLocalFilePage({ nodes: rootNodes, next }, page);
        let metadataChanged = false;
        if (changed) {
          const ids = new Set(page.nodes.map(item => item.id));
          for (const id of metadataCache.current.keys()) if (!ids.has(id)) { metadataCache.current.delete(id); metadataChanged = true; }
        }
        for (const [id, value] of Object.entries(properties)) {
          const previous = metadataCache.current.get(id);
          if (previous?.size !== value.size || previous.modifiedMs !== value.modifiedMs) { metadataCache.current.set(id, value); metadataChanged = true; }
        }
        if (changed) {
          const element = scrollRef.current;
          const top = treeView ? element?.scrollTop ?? scroll
            : browserRefreshScroll(nodes, page.nodes, element?.scrollTop ?? scroll, ROW, element?.clientHeight ?? height);
          refreshPosition.current = top; restoring.current = true;
          setNodes(page.nodes); setNext(page.next);
          onChange(current => {
            const entry = browserLocation(current);
            return entry?.rootId === rootId && entry.node === node ? updateBrowserLocation(current, { scrollTop: top, selected: treeView ? entry.selected : browserRefreshSelection(entry.selected, page) }) : current;
          });
        }
        if (metadataChanged) setMetadata(Object.fromEntries(metadataCache.current));
        if (changed || metadataChanged) onExternalChange();
      },
    },
  });
  useLayoutEffect(() => {
    const top = refreshPosition.current;
    if (top === null) return;
    refreshPosition.current = null;
    const element = scrollRef.current;
    if (element) element.scrollTop = top;
    // Assigning an out-of-range scrollTop may be clamped without a scroll event.
    // The virtual window must use the actual position, not that stale request.
    setScroll(element?.scrollTop ?? top); restoring.current = false;
  }, [nodes]);
  const wasVisible = useRef(visible);
  useLayoutEffect(() => {
    const resumed = visible && !wasVisible.current;
    wasVisible.current = visible;
    const list = scrollRef.current;
    if (!resumed || !list?.clientHeight || loadedKey.current !== key) return;
    // Some engines reset a scroller when its containing browser is hidden.
    list.scrollTop = location?.scrollTop ?? 0;
    list.scrollLeft = scrollLeft;
    setScroll(list.scrollTop);
  }, [visible, key, location?.scrollTop, scrollLeft]);
  useEffect(() => {
    if (!typeahead.query) return;
    const timer = window.setTimeout(() => setTypeahead({ query: "", at: 0 }), 950);
    return () => clearTimeout(timer);
  }, [typeahead]);
  const navigateChange = (update: (pane: BrowserPaneState) => BrowserPaneState) => {
    if (!browserTabAllows(pane as BrowserWorkspaceTab, browserLocation(update(pane)))) { showMessage("此标签限制在固定目录内；可新建标签或关闭该限制后浏览其它位置。", "error"); return; }
    clearFilter(); onChange(update);
  };
  const navigate = (path: string) => {
    try { fileSegments(path); navigateChange(current => navigateBrowserPane(current, rootId, path)); }
    catch (reason) { setError(String(reason)); }
  };
  useEffect(() => { try { workspace.settings.setItem(`nr:file-browser-columns:${side}`, JSON.stringify(columns)); } catch { showMessage("无法保存列宽，本次仍可调整", "error"); } }, [columns, side, showMessage, workspace]);
  useEffect(() => { setMenu(null); setBackgroundMenu(null); }, [key, visible]);
  const menuTarget = menu?.target;
  const menuParent = menu ? browserItemParent(menu.item.id) : node;
  useEffect(() => {
    if (!menuTarget) return;
    let live = true;
    void workspace.displayPath(rootId, menuParent).then(path => { if (live) setMenu(current => current?.target === menuTarget ? { ...current, path } : current); }).catch(() => {});
    return () => { live = false; };
  }, [menuTarget, rootId, menuParent, workspace]);
  useEffect(() => { anchor.current = null; cursor.current = null; contextCursor.current = null; pendingReveal.current = null; setFocused(null); setTypeahead({ query: "", at: 0 }); onCurrentChange(side, tabId, rootId, node, null); }, [rootId, node, side, tabId, onCurrentChange]);
  useEffect(() => { setTypeahead({ query: "", at: 0 }); }, [query, pane.sort, pane.showHidden]);
  useEffect(() => {
    if (!loading && loadedKey.current === key && focused && !nodes.some(item => item.id === focused)) { cursor.current = null; setFocused(null); onCurrentChange(side, tabId, rootId, node, null); }
  }, [loading, key, focused, nodes, onCurrentChange, side, tabId, rootId, node]);
  useEffect(() => {
    if (!treeView || loading || loadedKey.current !== key) return;
    const ids = new Set(nodes.map(item => item.id));
    if (selected.some(id => !ids.has(id))) onChange(current => {
      const entry = browserLocation(current);
      return entry?.rootId === rootId && entry.node === node
        ? updateBrowserLocation(current, { selected: entry.selected.filter(id => ids.has(id)) }) : current;
    });
  }, [treeView, loading, key, selected, nodes, onChange, rootId, node]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (!element.clientHeight) return;
      setHeight(element.clientHeight);
      if (element.clientWidth) setWidth(element.clientWidth);
      if (pendingReveal.current !== null) {
        element.scrollTop = pendingReveal.current;
        pendingReveal.current = null;
        setScroll(element.scrollTop); setScrollLeft(element.scrollLeft);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !rootId) return;
    const controller = new AbortController();
    request.current?.abort(); request.current = controller;
    if (loadedKey.current === key) return () => controller.abort();
    restoring.current = true;
    setAutoFailed(false); setPaging(false);
    metadataCache.current.clear(); setMetadata({});
    setLoading(true); setError(""); setNext(null);
    // Keep the old rows inert during a same-grant directory read. This also
    // keeps the scroll viewport filled while Git scope is being revalidated.
    if (!compact || listedLocation.current?.rootId !== rootId) setNodes([]);
    const top = location?.scrollTop ?? 0;
    const sameTree = treeView && listedLocation.current?.rootId === rootId && listedLocation.current.node === node;
    const loadedRootCount = rootNodes.length;
    void readBrowserPages(provider, rootId, node, listOptions, controller.signal, found => {
      if (revealNode) return !found.has(revealNode);
      return sameTree ? found.size < loadedRootCount : found.size * ROW < top + height;
    })
      .then(({ nodes: entries, next: nextPage }) => {
        if (controller.signal.aborted) return;
        for (const item of entries) if (!item.directory && item.modifiedMs !== undefined) metadataCache.current.set(item.id, { size: item.size, modifiedMs: item.modifiedMs });
        setMetadata(Object.fromEntries(metadataCache.current));
        const viewportHeight = scrollRef.current?.clientHeight || height;
        const revealAt = revealNode ? entries.findIndex(item => item.id === revealNode) : -1;
        const restoredTop = sameTree && revealAt < 0 ? top
          : browserRefreshScroll([], entries, revealAt >= 0 ? revealAt * ROW : top, ROW, viewportHeight);
        if (revealAt >= 0) { contextCursor.current = null; cursor.current = revealNode!; setFocused(revealNode!); onCurrentChange(side, tabId, rootId, node, entries[revealAt]); }
        refreshPosition.current = restoredTop;
        listedLocation.current = { rootId, node };
        loadedKey.current = key; setNodes(entries); setNext(nextPage);
        onChange(current => {
          const entry = browserLocation(current);
          return entry?.rootId === rootId && entry.node === node ? updateBrowserLocation(current, {
            scrollTop: restoredTop,
            selected: browserRefreshSelection(entry.selected, { nodes: entries, next: nextPage }),
          }) : current;
        });
      }).catch(reason => {
        if (!controller.signal.aborted) { setError(String(reason)); setNodes([]); restoring.current = false; }
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
    // Selection and scroll updates do not enumerate the directory again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, visible, provider]);
  useEffect(() => {
    if (!visible || loadedKey.current !== key) return;
    const controller = new AbortController();
    const items = nodes.slice(start, end).filter(item => !item.directory && !metadataCache.current.has(item.id));
    let index = 0;
    void Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
      while (!controller.signal.aborted && index < items.length) {
        const item = items[index++];
        try {
          const value = await provider.properties(rootId, item.id, controller.signal);
          if (!controller.signal.aborted) metadataCache.current.set(item.id, value);
        } catch { /* A deleted/unreadable item remains listed until refresh. */ }
      }
    })).then(() => { if (!controller.signal.aborted) setMetadata(Object.fromEntries(metadataCache.current)); });
    return () => controller.abort();
  }, [key, visible, nodes, start, end, provider, rootId]);
  const more = useCallback(async (manual = false) => {
    if (next === null || !request.current || pageBusy.current === request.current || request.current.signal.aborted || (!manual && autoFailed)) return;
    const controller = request.current;
    pageBusy.current = controller; setPaging(true); if (manual) { setAutoFailed(false); setError(""); }
    try {
      const page = await readBrowserPage(provider, rootId, node, next, listOptions, controller.signal);
      if (!controller.signal.aborted) {
        for (const item of page.nodes) if (!item.directory && item.modifiedMs !== undefined) metadataCache.current.set(item.id, { size: item.size, modifiedMs: item.modifiedMs });
        setNodes(current => appendLocalFileNodes(current, page.nodes)); setNext(page.next);
      }
    } catch (reason) { if (!controller.signal.aborted) { setAutoFailed(true); setError(String(reason)); } }
    finally { if (pageBusy.current === controller) pageBusy.current = null; if (request.current === controller && !controller.signal.aborted) setPaging(false); }
  }, [next, autoFailed, rootId, node, listOptions, provider]);
  useEffect(() => { if (visible && !loading && !paging && nodes.length && scroll + height >= nodes.length * ROW - ROW * 3) void more(); }, [visible, loading, paging, nodes.length, scroll, height, more, ROW]);
  const selectAll = useCallback(() => {
    if (loading || loadedKey.current !== key) return;
    onChange(current => updateBrowserLocation(current, { selected: nodes.slice(0, 2000).map(item => item.id) }));
  }, [key, loading, nodes, onChange]);
  useLayoutEffect(() => {
    const list = scrollRef.current;
    if (!list) return;
    // The native Select All command dispatches a custom event outside React.
    // Commit it before a following clipboard shortcut can read the selection.
    const select = clipboard.enabled ? () => flushSync(selectAll) : selectAll;
    list.addEventListener(SELECT_FOCUSED_CONTENT_EVENT, select);
    return () => list.removeEventListener(SELECT_FOCUSED_CONTENT_EVENT, select);
  }, [clipboard.enabled, selectAll]);
  const chooseItem = (item: FileNode, toggle = false, range = false, follow = true) => {
    const rangeAnchor = anchor.current ?? cursor.current ?? selected[selected.length - 1] ?? item.id;
    onChange(current => updateBrowserLocation(current, { selected: selectBrowserItems(browserLocation(current)?.selected ?? [], nodes.map(value => value.id), item.id, rangeAnchor, toggle, range).slice(0, 2000) }));
    if (!range) anchor.current = item.id;
    else if (!anchor.current) anchor.current = rangeAnchor;
    cursor.current = item.id; setFocused(item.id);
    if (follow) {
      contextCursor.current = null;
      onCurrentChange(side, tabId, rootId, node, item, "select");
    }
  };
  const revealIndex = (index: number) => {
    const list = scrollRef.current;
    if (list) {
      if (!list.clientHeight) {
        pendingReveal.current = browserRowScroll(pendingReveal.current ?? scroll, height, index, ROW);
        return;
      }
      list.scrollTop = browserRowScroll(list.scrollTop, list.clientHeight, index, ROW);
      // A restored DOM position can already equal this target and emit no scroll
      // event. Keep the virtual rows synchronized even on that no-op assignment.
      setScroll(list.scrollTop); setScrollLeft(list.scrollLeft);
    }
  };
  const canRename = (item: FileNode) => compact && !item.link && workspace.canWrite(rootId) && !isLocalFileTreeReadOnly(rootId, item.id) && !operationDisabled("rename", 1, [item.id]);
  const beginRename = (item: FileNode) => {
    if (!canRename(item) || !rename.start(rootId, root?.name ?? rootId, item)) return false;
    revealIndex(nodes.indexOf(item));
    return true;
  };
  const canToggleTree = Boolean(compact && visible && root && !loading && loadedKey.current === key && !rename.entry);
  const restoreRootRows = (showTree: boolean) => {
    const ids = new Set(rootNodes.map(item => item.id));
    const top = scrollRef.current?.scrollTop ?? scroll;
    const first = Math.floor(top / ROW);
    // A long expanded subtree can fill the entire viewport. Anchor on the
    // containing root row when that subtree disappears.
    let at = first;
    while (at > 0 && nodes[at] && !ids.has(nodes[at].id)) at--;
    const scrollTop = browserRefreshScroll(nodes, rootNodes, top - (first - at) * ROW, ROW, height);
    if (anchor.current && !ids.has(anchor.current)) anchor.current = null;
    if (cursor.current && !ids.has(cursor.current)) contextCursor.current = null;
    // A nested selection must never become a file operation on an invisible item or on its parent.
    refreshPosition.current = scrollTop;
    onChange(current => {
      const entry = browserLocation(current);
      if (entry?.rootId !== rootId || entry.node !== node) return current;
      return { ...updateBrowserLocation(current, { scrollTop, selected: entry.selected.filter(id => ids.has(id)) }), view: showTree ? "tree" : undefined };
    });
  };
  const changeTreeView = (showTree: boolean) => {
    if (canToggleTree && showTree !== treeView) restoreRootRows(showTree);
  };
  const toggleTree = () => changeTreeView(!treeView);
  useImperativeHandle(previewRef, () => ({ hasLink, canToggleTree, toggleTree, rename() {
    const item = selected.length === 1 ? nodes.find(node => node.id === selected[0]) : undefined;
    if (item && !loading && loadedKey.current === key) beginRename(item);
  }, step(direction) {
    if (!visible || loading || loadedKey.current !== key) return false;
    const before = contextCursor.current ? contextCursor.current.preview : cursor.current ?? selected[selected.length - 1];
    const index = browserPreviewIndex(nodes, before, direction);
    if (index === null) return false;
    chooseItem(nodes[index]); revealIndex(index); return true;
  } }));
  const openItem = (item: FileNode, system = false) => {
    if (item.directory) { navigate(item.id); return; }
    if (item.link === "directory") {
      void (async () => {
        try {
          if (!provider.resolveLink) throw new Error("当前文件来源不支持符号链接");
          const target = await provider.resolveLink(rootId, item.id, new AbortController().signal);
          if (target.directory && !target.link) { navigate(target.id); return; }
          onOpen(rootId, root?.name ?? rootId, item, compact ? (treeView ? nodes.filter(row => browserItemParent(row.id) === browserItemParent(item.id)) : nodes) : undefined);
        } catch (reason) { setError(String(reason)); }
      })();
      return;
    }
    if (workspace.zipArchive && !item.link && /\.zip$/i.test(item.name)) { onOpen(rootId, root?.name ?? rootId, item); return; }
    if (!item.link && system && compact && workspace.externalOpen && !root?.remoteHost) {
      workspace.assertActive();
      void workspace.externalOpen.open(rootId, item.id, false).catch(cause => showMessage(`系统打开失败：${String(cause)}`, "error"));
    } else onOpen(rootId, root?.name ?? rootId, item, compact ? (treeView ? nodes.filter(row => browserItemParent(row.id) === browserItemParent(item.id)) : nodes) : undefined);
  };
  const openMenu = (item: FileNode, x: number, y: number) => {
    if (loading || loadedKey.current !== key || !scrollRef.current) return;
    const selection = selectedSet.has(item.id) ? [...selected] : [item.id];
    if (preservePreviewOnContext) {
      const previousSelection = selected[selected.length - 1];
      contextCursor.current ??= { preview: cursor.current ?? previousSelection };
      onCurrentChange(side, tabId, rootId, node, null, { previousSelection });
    }
    if (!selectedSet.has(item.id)) chooseItem(item, false, false, !preservePreviewOnContext);
    else {
      cursor.current = item.id; setFocused(item.id);
      if (!preservePreviewOnContext) { contextCursor.current = null; onCurrentChange(side, tabId, rootId, node, item); }
    }
    setBackgroundMenu(null);
    setMenu({ target: { id: `${rootId}:${item.id}`, title: item.name, x, y, trigger: scrollRef.current }, item, selection, path: null });
  };
  const openBackgroundMenu = (trigger: HTMLElement, x: number, y: number) => {
    setMenu(null);
    setBackgroundMenu({ id: `${rootId}:${node}`, title: node || root?.name || "当前目录", trigger, x, y });
  };
  const clipboardEvent = (event: ClipboardEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !loading && loadedKey.current === key)
      clipboard.keys(event, clipboardSource(selected), clipboardTarget());
  };
  const copy = (value: string, label: string) => { void copyToClipboard(value, { reportFailure: true }).then(() => showMessage(`已复制${label}`)).catch(error => showMessage(`复制失败：${String(error)}`, "error")); };
  const [propertyNode, setPropertyNode] = useState<FileNode | null>(null);
  const propertyRequest = useRef({ value: 0 });
  useEffect(() => { const pending = propertyRequest.current; setPropertyNode(null); return () => { pending.value++; }; }, [rootId, node]);
  const showProperties = () => {
    if (!menu) return;
    const item = menu.item, node = item.id, ticket = ++propertyRequest.current.value;
    workspace.assertActive();
    if (!workspace.systemProperties) { setPropertyNode(item); return; }
    void workspace.systemProperties(rootId, node).then(shown => { if (ticket !== propertyRequest.current.value) return; workspace.assertActive(); if (!shown) setPropertyNode(item); })
      .catch(() => { if (ticket === propertyRequest.current.value) setPropertyNode(item); });
  };
  const openExternal = (chooseApplication: boolean) => {
    if (!menu || !workspace.externalOpen || menu.selection.length !== 1 || menu.item.directory) return;
    try {
      workspace.assertActive();
      void workspace.externalOpen.open(rootId, menu.item.id, chooseApplication).then(opened => {
        workspace.assertActive(); if (opened) showMessage("已交给系统打开");
      }).catch(cause => showMessage(`系统打开失败：${String(cause)}`, "error"));
    } catch (cause) { showMessage(String(cause), "error"); }
  };
  const batchOpening = useRef(false);
  const selectedEditorFiles = menu ? nodes.filter(item => menu.selection.includes(item.id) && !item.link && canOpenTextInEditor(item)) : [];
  const openInNewWindow = menu && menu.selection.length === 1 && workspace.openInNewEditor && canOpenTextInEditor(menu.item)
    ? [{ label: "在新编辑器窗口打开", run: () => {
      void workspace.openInNewEditor?.(rootId, menu.item).catch(cause => showMessage(String(cause), "error"));
    } }] : [];
  const openSelectedEditors = async () => {
    if (!workspace.openEditors || batchOpening.current || !selectedEditorFiles.length) return;
    batchOpening.current = true;
    try {
      await workspace.openEditors(selectedEditorFiles.map(item => ({ rootId, rootName: root?.name ?? rootId, node: item })));
      showMessage(`已在内置编辑器中打开 ${selectedEditorFiles.length} 个文件`);
    } catch (cause) { showMessage(String(cause), "error"); }
    finally { batchOpening.current = false; }
  };
  const shelfNodes = menu ? nodes.filter(item => menu.selection.includes(item.id) && !item.directory && !item.link) : [];
  const menuSelectionParent = menu ? browserSelectionParent(menu.selection) : undefined;
  const stageFiles = () => {
    if (!onShelf || !menu || menuSelectionParent === undefined || shelfNodes.length !== menu.selection.length) return;
    try {
      onShelf(rootId, root?.name ?? rootId, menuSelectionParent, shelfNodes.map(item => item.id));
      showMessage("已加入文件暂存架");
    } catch (cause) { showMessage(String(cause), "error"); }
  };
  const menuActions: FileBrowserMenuAction[] = menu?.item.link ? [
    { label: "打开链接目标", disabled: menu.selection.length !== 1, run: () => openItem(menu.item) },
    ...openInNewWindow,
    { label: "复制名称", run: () => copy(menu.item.name, "名称") },
  ] : menu ? [
    ...(menu.selection.length > 1 && workspace.openEditors && selectedEditorFiles.length ? [{ label: `使用内置编辑器打开所选文件（${selectedEditorFiles.length}）`, run: () => { void openSelectedEditors(); } }] : []),
    ...(!compact || menu.selection.length === 1 ? [{ label: "打开", disabled: menu.selection.length !== 1, run: () => openItem(menu.item) }] : []),
    ...openInNewWindow,
    ...(!compact || (menu.selection.length === 1 && !menu.item.directory && workspace.externalOpen && !root?.remoteHost) ? [{ label: "打开方式", disabled: menu.selection.length !== 1 || menu.item.directory, children: [
      { label: workspace.zipArchive && /\.zip$/i.test(menu.item.name) ? "浏览 ZIP" : "内置编辑器", run: () => openItem(menu.item) },
      { label: "系统默认应用", disabled: !workspace.externalOpen, hint: !workspace.externalOpen ? "仅桌面版" : undefined, separator: true, run: () => openExternal(false) },
      { label: "其它应用程序…", disabled: !workspace.externalOpen, hint: !workspace.externalOpen ? "仅桌面版" : undefined, run: () => openExternal(true) },
    ] }] : []),
    ...(!compact || (menu.selection.length === 1 && !menu.item.directory) ? [{ label: "快速预览", disabled: menu.selection.length !== 1 || menu.item.directory, run: onPreview }] : []),
    ...(menu.selection.length === 1 ? [{ label: "属性", run: showProperties, separator: true }] : []),
    ...clipboard.actions(clipboardSource(menu.selection), clipboardTarget(menu.item.directory ? menu.item.id : menuParent),
      menu.item.directory ? "粘贴到此目录" : "粘贴", menu.target.trigger),
    { label: "复制名称", separator: true, run: () => copy(menu.selection.map(id => id.split("/").pop()).join("\n"), "名称") },
    { label: "复制路径", disabled: menu.path === null, run: () => menu.path !== null && copy(menu.path, "路径") },
    { label: "复制完整路径", disabled: menu.path === null || menuSelectionParent === undefined, run: () => menu.path !== null && menuSelectionParent !== undefined && copy(menu.selection.map(id => browserFullPath(menu.path!, id.split("/").pop()!)).join("\n"), "完整路径") },
    ...(menu.selection.length === 1 ? extension?.fileActions?.({ rootId, node }, menu.item, side, error => showMessage(error, "error")) ?? [] : []),
    ...(onShelf ? [{ label: "加入文件暂存架", disabled: menuSelectionParent === undefined || !shelfNodes.length || shelfNodes.length !== menu.selection.length, run: stageFiles }] : []),
    ...(["copy", "move", "rename", "batch-rename", "trash"] as const).filter(kind => !compact || (workspace.canWrite(rootId) && (!(kind === "copy" || kind === "move") || workspace.canTransfer()) && (kind !== "trash" || workspace.canTrash()) && (kind !== "rename" || menu.selection.length === 1))).map(kind => ({ label: { copy: "复制到另一栏", move: "移动到另一栏", rename: "重命名", "batch-rename": "批量重命名", trash: "移入系统回收站" }[kind], separator: kind === "copy" || kind === "trash", danger: kind === "trash", disabled: menuSelectionParent === undefined || hasLink(menu.selection) || operationDisabled(kind, menu.selection.length, menu.selection) || (compact && kind === "rename" && !canRename(menu.item)), run: () => compact && kind === "rename" ? beginRename(menu.item) : onOperation(kind, menu.selection) })),
  ] : [];
  const changeColumn = (column: BrowserColumn, value: number) => {
    setColumns(current => ({ ...current, [column]: clampBrowserColumn(column, value), autoName: column === "name" ? false : current.autoName, autoModified: column === "modified" ? false : current.autoModified }));
  };
  const resetColumn = (column: BrowserColumn) => setColumns(current => ({ ...current, [column]: DEFAULT_BROWSER_COLUMNS[column], autoName: column === "name" || current.autoName, autoModified: column === "modified" || current.autoModified }));
  const directorySize = (item: FileNode) => item.directory && !item.link ? directorySizes?.lastMeasured(rootId, item.id) : undefined;
  const itemSize = (item: FileNode, bytes?: number) => item.directory ? bytes === undefined ? "—" : sizeText(bytes) : metadata[item.id] ? sizeText(metadata[item.id].size) : item.size ? sizeText(item.size) : "…";
  const fitColumn = (column: BrowserColumn) => {
    if (column === "modified") { resetColumn(column); return; }
    const list = scrollRef.current;
    const header = list?.parentElement?.querySelector(`[data-browser-header="${column}"] > button`);
    const context = document.createElement("canvas").getContext("2d");
    if (!list || !header || !context) { resetColumn(column); return; }
    const headerStyle = getComputedStyle(header);
    context.font = headerStyle.font || `${headerStyle.fontSize} ${headerStyle.fontFamily}`;
    let widest = context.measureText(`${BROWSER_COLUMN_LABELS[column]} ↓`).width + 8;
    const sample = list.querySelector(`[data-browser-column="${column}"]`) ?? list;
    const style = getComputedStyle(sample);
    context.font = style.font || `${style.fontSize} ${style.fontFamily}`;
    const spacing = parseFloat(style.letterSpacing) || 0;
    const listingNode = listedLocation.current?.node ?? node;
    for (const item of nodes) {
      const text = column === "name" ? item.name : column === "type" ? localFileTypeLabel(item) : itemSize(item, directorySize(item)?.bytes);
      const indent = column === "name" && treeView ? (item.id.slice(listingNode ? listingNode.length + 1 : 0).split("/").length - 1) * 14 + 23 : 0;
      const decoration = column === "name" ? 23 + indent : 0;
      widest = Math.max(widest, context.measureText(text).width + spacing * Math.max(0, text.length - 1) + decoration + 8);
    }
    setColumns(current => ({ ...current, [column]: clampBrowserColumn(column, Math.ceil(widest)), autoName: column === "name" || current.autoName }));
  };
  const sortColumn = (column: BrowserColumn) => { const sort: LocalFileSort = pane.sort === column ? `${column}-desc` : column; onChange(current => ({ ...updateBrowserLocation(current, { scrollTop: 0 }), sort })); };
  const pieces = node ? node.split("/") : [];
  const parent = pieces.slice(0, -1).join("/");
  const canGoUp = Boolean(root && node && browserTabAllows(pane as BrowserWorkspaceTab, { rootId, node: parent }));
  const fixedDirectory = browserTabAnchor(pane as BrowserWorkspaceTab);
  const away = fixedDirectory && (fixedDirectory.missing || rootId !== fixedDirectory.rootId || node !== fixedDirectory.node);
  const chooseRoot = (id: string) => navigateChange(current => navigateBrowserPane(current, id, ""));
  const stepHistory = (direction: -1 | 1) => { clearFilter(); onChange(current => moveBrowserHistory(current, direction)); };
  const goUp = () => navigate(parent);
  const refreshDirectory = () => { onRefreshRoots(); setRefresh(value => value + 1); };
  const showDisplaySettings = () => setDisplaySettings(true);
  const clipboardCommands = clipboard.actions(clipboardSource(selected), clipboardTarget(), "粘贴", scrollRef.current ?? undefined);
  const navigation: DirectoryTool[] = [
    { id: "back", label: "后退目录", disabled: pane.index <= 0, run: () => stepHistory(-1) },
    { id: "forward", label: "前进目录", disabled: pane.index >= pane.history.length - 1, run: () => stepHistory(1) },
    { id: "parent", label: "上级目录", disabled: !canGoUp, run: goUp },
  ];
  const listing: DirectoryTool[] = [
    { id: "refresh", label: "刷新目录", run: refreshDirectory, disabled: !root },
    // Display preferences belong to the pane, even before a folder is opened.
    { id: "list-settings", label: "文件列表展示", run: showDisplaySettings },
  ];
  const nativeTools = [...navigation, ...listing];
  if (compact) navigation.push({ id: "tree", label: "树形视图", checked: treeView,
    hint: treeView ? "切换到列表视图" : "切换到树形视图", disabled: !canToggleTree, run: toggleTree });
  if (compact) navigation.push({ id: "hidden", label: "显示隐藏项", checked: pane.showHidden,
    hint: pane.showHidden ? "关闭隐藏项显示" : "显示隐藏项", disabled: !root || Boolean(rename.entry), run: () => onChange(toggleBrowserHidden) });
  if (compact && away) navigation.push({
    id: "home", label: "返回固定目录", disabled: fixedDirectory.missing,
    hint: fixedDirectory.missing ? "固定目录已失效" : "返回固定目录（Alt+Home）",
    run: () => navigateChange(current => navigateBrowserPane(current, fixedDirectory.rootId, fixedDirectory.node)),
  });
  useNativeMenuActions({
    ...(compact ? { "browser.tree-view": { run: toggleTree, checked: treeView, enabled: canToggleTree } } : {}),
    ...Object.fromEntries(nativeTools.map(tool => [`browser.${tool.id}`, { run: tool.run, enabled: !tool.disabled }])),
    ...Object.fromEntries(clipboardCommands.map((action, index) => [
      `browser.clipboard-${["copy", "cut", "paste"][index]}`, { run: action.run, enabled: !loading && loadedKey.current === key && !action.disabled },
    ])),
  }, applicationMenu && active && visible && !refreshPaused && !displaySettings);
  const paneTools = navigation.map(tool => <DirectoryButton key={tool.id} tool={tool} />);
  const listingTools = [...listing].reverse().map(tool => <DirectoryButton key={tool.id} tool={tool} />);
  const currentPath = root && hintPath?.rootId === rootId && hintPath.node === node ? hintPath.path : null;
  const expandDirectories = async () => {
    if (tree.expanding) { tree.stop(); return; }
    const result = await tree.expandAll();
    if (!result) return;
    const reasons = [
      result.limited && "已达到本次读取上限",
      result.failed && `${result.failed} 个目录无法读取`,
      next !== null && "当前目录仍有未加载的项目",
    ].filter(Boolean);
    if (reasons.length) showMessage(`仅部分展开，${reasons.join("，")}`, "warning");
  };
  const treeTools: DirectoryAction[] = treeView ? [
    { id: "expand", running: tree.expanding, label: tree.expanding ? "停止展开" : "展开所有目录",
      disabled: !tree.expanding && (!tree.canExpand || !canToggleTree), run: () => void expandDirectories() },
    { id: "collapse", label: "折叠所有目录", disabled: (!tree.hasExpanded && !tree.expanding) || !canToggleTree,
      run: () => { tree.collapseAll(); restoreRootRows(true); } },
  ] : [];
  const directoryTools: DirectoryAction[] = [
    { id: "roots", label: "选择已授权目录", children: [
      { label: "添加授权目录", run: onChoose },
      ...roots.map(item => ({ label: item.name + (item.transient ? "（本次授权）" : ""), checked: item.id === rootId, separator: item === roots[0], run: () => chooseRoot(item.id) })),
    ] },
    ...listing,
    ...treeTools,
    { id: "copyPath", label: "复制当前目录路径", disabled: !currentPath, run: () => currentPath && copy(currentPath, "目录路径") },
    ...(rowControl ? [{ label: "纵向目录数", children: [1, 2, 3, 4].map(value => ({
      label: `${value} 个目录`, checked: value === rowControl.count, run: () => rowControl.change(value),
    })) }] : []),
    ...(onShell && !root?.remoteHost ? [{ id: "shell" as const, label: "在当前目录执行命令", disabled: !root, run: () => onShell(rootId, node) }] : []),
  ];
  const badge = <span className="file-browser-pane-badge">{side === 0 ? "左栏" : "右栏"} · {active ? "来源" : target === false ? "待选" : "目标"}</span>;
  const breadcrumbs = <FileBrowserBreadcrumbs root={root?.name ?? "未选择目录"} parts={pieces} enabled={Boolean(rootId)} compact={compact} navigate={navigate} />;
  return <section style={columnStyle} className={`file-browser-pane${active ? " is-active" : ""}`} aria-label={`${side === 0 ? "左侧目录" : "右侧目录"}${row ? ` ${row + 1}` : ""}`} data-browser-side={side} data-browser-row={row} data-remote={root?.remoteHost}
    onPointerDown={event => { if (!preservePreviewOnContext || !(event.button === 2 || (event.ctrlKey && isMacPlatform()))) onActivate(); }}
    onFocusCapture={event => {
      if (preservePreviewOnContext && (!event.currentTarget.contains(event.target) || (contextCursor.current && event.target === scrollRef.current))) return;
      onActivate();
    }}>
    {displaySettings && <FileBrowserDisplaySettings display={display} inherited={inherited} treeView={treeView} onTreeView={compact ? changeTreeView : undefined} onChange={patch => { try { changeDisplay(patch); } catch (cause) { showMessage(`无法保存列表设置：${String(cause)}`, "error"); } }} onClose={() => setDisplaySettings(false)} />}
    {propertyNode !== null && <WorkspaceDialog title="属性" className={compact ? "file-info-dialog" : undefined} onClose={() => setPropertyNode(null)}><FileBrowserFileDetails grouped={compact} rootId={rootId} node={propertyNode.id} directory={propertyNode.directory} provider={provider} /></WorkspaceDialog>}
    {!compact && tabBar}
    {!compact && <header className="file-browser-pane-tools">
      {badge}{paneTools}
      <select aria-label="选择授权目录" value={rootId} onChange={event => chooseRoot(event.target.value)}>
        {!rootId && <option value="">选择目录</option>}
        {rootId && !root && <option value={rootId}>目录授权待恢复</option>}
        {roots.map(item => <option key={item.id} value={item.id}>{item.name}{item.transient ? "（本次授权）" : ""}</option>)}
      </select>
      <button type="button" className="btn-icon" aria-label="添加授权目录" title="添加授权目录" onClick={onChoose}><ToolbarIcon name="folder" /></button>
      {listingTools}
    </header>}
    {!compact && breadcrumbs}
    <FileBrowserLocations compact={compact} leading={compact ? badge : undefined} navigation={compact ? navigation : undefined} directoryTools={compact ? directoryTools : undefined} breadcrumbs={compact ? breadcrumbs : undefined} filter={compact ? { value: query, settings: filterSettings, active: filterActive,
      onChange: value => { setQuery(value); resetListPosition(); },
      onSettings: settings => { setFilterSettings(settings); resetListPosition(); },
      onClear: () => { clearFilter(); resetListPosition(); },
    } : undefined} pane={pane} roots={roots} visible={visible} applicationMenu={applicationMenu && active && !refreshPaused} provider={provider} onError={setError} onNavigate={(id, path) => { navigateChange(current => navigateBrowserPane(current, id, path)); }} onHistory={index => { navigateChange(current => ({ ...current, index })); }} />
    {!compact && <div className="file-browser-options">
      {!compact && <input type="search" aria-label="过滤文件名称" placeholder="过滤名称" value={query} onKeyDown={event => { if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); } }} onChange={event => { setQuery(event.target.value); setScroll(0); onChange(current => updateBrowserLocation(current, { scrollTop: 0, selected: [] })); }} />}
      <select aria-label="文件排序" title="大小/时间在完整目录中排序，会读取文件属性" value={pane.sort} onChange={event => { const sort = event.target.value as BrowserPaneState["sort"]; onChange(current => ({ ...updateBrowserLocation(current, { scrollTop: 0 }), sort })); }}><option value="name">名称 ↑</option><option value="name-desc">名称 ↓</option><option value="type">类型</option><option value="size">大小 ↑</option><option value="size-desc">大小 ↓</option><option value="modified">修改时间 ↑</option><option value="modified-desc">修改时间 ↓</option></select>
      <label><input type="checkbox" checked={pane.showHidden} onChange={() => onChange(toggleBrowserHidden)} />隐藏项</label>
    </div>}
    {compact && tabBar}
    <FileBrowserColumnHeaders visibleColumns={visibleColumns} compact={compact} columns={layoutColumns} preferredColumns={preferredColumns} sort={pane.sort} width={width} scrollLeft={scrollLeft}
      onScrollLeft={left => { if (scrollRef.current) scrollRef.current.scrollLeft = left; }} onSort={sortColumn} onResize={changeColumn} onReset={resetColumn} onFit={compact ? fitColumn : undefined}
      columnSettings={compact && visible ? { inherited, toggle: (column, shown) => {
        try { changeDisplay({ [column]: shown }); } catch (cause) { showMessage(String(cause), "error"); }
      } } : undefined} />
    {!compact && canGoUp && <ParentDirectoryButton className="file-browser-parent-directory file-browser-name" onUp={() => navigate(parent)} />}
    {drop && <div className="file-browser-drop-hint" role="status">{drop.moving ? "移动" : "复制"}到：{root?.name}/{drop.parent} · 松开后确认（Shift 切换移动）</div>}
    <div ref={scrollRef} className="file-browser-list" data-drop-target={Boolean(drop)}
      onCopy={clipboardEvent} onCut={clipboardEvent} onPaste={clipboardEvent}
      onContextMenu={event => {
        if (!clipboard.enabled || !root || loading || loadedKey.current !== key) return;
        event.preventDefault(); event.stopPropagation();
        openBackgroundMenu(event.currentTarget, event.clientX, event.clientY);
      }} onDragOver={event => {
      const screenshot = Boolean(onScreenshot && event.dataTransfer.types.includes(SCREENSHOT_DRAG_TYPE));
      if (loading || loadedKey.current !== key || (!screenshot && !event.dataTransfer.types.includes(BROWSER_DRAG_TYPE))) return;
      const row = (event.target as Element).closest<HTMLElement>("[data-node-id]");
      const id = row?.dataset.nodeId;
      const parent = id && row?.dataset.directory === "true" ? id : treeView && id ? browserItemParent(id) : node;
      if (!screenshot && !canDrop(parent, event.shiftKey)) { setDrop(null); return; }
      event.preventDefault(); event.dataTransfer.dropEffect = !screenshot && event.shiftKey ? "move" : "copy";
      setDrop(current => current?.parent === parent && current.moving === event.shiftKey ? current : { parent, moving: event.shiftKey });
    }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDrop(null); }} onDrop={event => {
      event.preventDefault(); event.stopPropagation();
      const row = (event.target as Element).closest<HTMLElement>("[data-node-id]");
      const id = row?.dataset.nodeId;
      const parent = id && row?.dataset.directory === "true" ? id : treeView && id ? browserItemParent(id) : node; setDrop(null);
      if (loading || loadedKey.current !== key) return;
      const ticket = event.dataTransfer.getData(SCREENSHOT_DRAG_TYPE);
      if (ticket && onScreenshot) onScreenshot(ticket,parent);
      else if (canDrop(parent, event.shiftKey)) onDrop(event, parent);
    }} role={treeView ? "tree" : "listbox"} aria-label={treeView ? "目录树形视图" : "文件列表"} aria-busy={loading} aria-multiselectable="true" aria-activedescendant={focused && nodes.slice(start, end).some(item => item.id === focused) ? rowId(focused) : undefined} tabIndex={0} onFocus={event => {
      if (event.target !== event.currentTarget) return;
      if (loading || loadedKey.current !== key || contextCursor.current) return;
      const item = nodes.find(item => item.id === cursor.current) ?? nodes.find(item => item.id === selected[selected.length - 1]) ?? nodes[0];
      if (item) { cursor.current = item.id; setFocused(item.id); onCurrentChange(side, tabId, rootId, node, item); if (!selected.length) chooseItem(item); }
    }} onPointerDown={() => { restoring.current = false; }} onWheel={() => { restoring.current = false; }} onScroll={event => {
      if (!visible || !event.currentTarget.clientHeight) return;
      const top = event.currentTarget.scrollTop; setScroll(top); setScrollLeft(event.currentTarget.scrollLeft);
      // Do not persist the browser's temporary clamp while a previous position
      // is being restored against a newly fetched/virtualized list.
      if (!restoring.current && !loading && loadedKey.current === key) onChange(current => updateBrowserLocation(current, { scrollTop: top }));
    }} onKeyDown={event => {
      if (event.target !== event.currentTarget) return;
      if (loading || loadedKey.current !== key) return;
      if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey) return;
      if (clipboard.enabled && (event.ctrlKey || event.metaKey) && clipboard.keys(event, clipboardSource(selected), clipboardTarget())) return;
      if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) { event.preventDefault(); event.stopPropagation(); const item = nodes.find(item => item.id === cursor.current); if (item) { const rect = document.getElementById(rowId(item.id))?.getBoundingClientRect() ?? event.currentTarget.getBoundingClientRect(); openMenu(item, rect.left + 20, rect.top + 20); } else if (clipboard.enabled && root) { const rect = event.currentTarget.getBoundingClientRect(); openBackgroundMenu(event.currentTarget, rect.left + 20, rect.top + 20); } return; }
      if (treeView && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        const item = nodes.find(value => value.id === cursor.current);
        if (!item) return;
        event.preventDefault();
        const open = tree.branch(item).open;
        if (item.directory && !item.link && open !== (event.key === "ArrowRight")) { tree.toggle(item); return; }
        const id = event.key === "ArrowLeft" ? browserItemParent(item.id) : open ? nodes.find(value => browserItemParent(value.id) === item.id)?.id : undefined;
        const index = nodes.findIndex(value => value.id === id);
        if (index >= 0) { chooseItem(nodes[index]); revealIndex(index); }
        return;
      }
      if (event.key === "Enter") { const item = nodes.find(value => value.id === (cursor.current ?? selected[selected.length - 1])); if (item) { event.preventDefault(); openItem(item); } }
      else if (event.key === "Backspace" && node) { event.preventDefault(); navigate(pieces.slice(0, -1).join("/")); }
      else if (isSelectAllShortcut(event.nativeEvent)) { event.preventDefault(); selectAll(); }
      else if (["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        const current = nodes.findIndex(item => item.id === (cursor.current ?? selected[selected.length - 1]));
        const index = browserNavigationIndex(event.key, current, nodes.length, height / ROW);
        if (index !== null) { chooseItem(nodes[index], false, event.shiftKey); revealIndex(index); }
      } else if (event.key === "Insert" || (event.key === " " && (event.ctrlKey || event.metaKey))) {
        event.preventDefault(); event.stopPropagation(); const item = nodes.find(item => item.id === cursor.current); if (item) chooseItem(item, true);
      } else if (event.key === "Escape" && filterActive) {
        event.preventDefault(); event.stopPropagation(); clearFilter(); resetListPosition();
      } else if (event.key === "Escape" && typeahead.query) {
        event.preventDefault(); event.stopPropagation(); setTypeahead({ query: "", at: 0 });
      } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && event.key !== " ") {
        event.preventDefault(); event.stopPropagation();
        const result = browserTypeahead(nodes.map(item => item.name), nodes.findIndex(item => item.id === cursor.current), typeahead, event.key, performance.now());
        setTypeahead({ query: result.query, at: result.at });
        if (result.index >= 0) { chooseItem(nodes[result.index]); revealIndex(result.index); }
      }
    }}>
      <div style={{ height: start * ROW }} aria-hidden="true" />
      {nodes.slice(start, end).map(item => {
        const listingNode = listedLocation.current?.node ?? node;
        const depth = treeView ? item.id.slice(listingNode ? listingNode.length + 1 : 0).split("/").length : 0;
        const branch = treeView && item.directory && !item.link ? tree.branch(item) : undefined;
        const measured = directorySize(item);
        return <div key={item.id} id={rowId(item.id)} className="file-browser-row" role={treeView ? "treeitem" : "option"} aria-level={depth || undefined} aria-expanded={branch?.open} aria-busy={branch?.loading || undefined} aria-selected={selectedSet.has(item.id)} aria-description={item.link ? localFileLinkLabel[item.link] : undefined} data-current={focused === item.id} data-node-id={item.id} data-directory={item.directory} data-file-cut={clipboard.isCut(rootId, item.id) || undefined} onPointerDown={rename.pointerDown} draggable={rename.entry?.item.id !== item.id && !item.link && !loading && !root?.remoteHost && workspace.canTransfer()} onDragStart={event => {
        if (loading || loadedKey.current !== key) { event.preventDefault(); return; }
        const selection = selectedSet.has(item.id) ? selected : [item.id];
        const parent = browserSelectionParent(selection);
        if (parent === undefined || hasLink(selection)) { event.preventDefault(); return; }
        if (!selectedSet.has(item.id)) chooseItem(item);
        onDragStart(event, selection, parent);
      }} onDragEnd={() => { setDrop(null); onDragEnd(); }} data-tooltip-path={!loading && loadedKey.current === key && !rename.entry && hintPath?.rootId === rootId && hintPath.node === node ? item.id.slice(node ? node.length + 1 : 0).split("/").reduce(browserFullPath, hintPath.path) : undefined}
        data-tooltip-detail={measured ? `目录逻辑大小 ${measured.bytes.toLocaleString()} bytes\n统计时间 ${new Date(measured.measuredAt).toLocaleString()}` : undefined}
        onMouseDown={event => { if (event.button === 2 || (event.ctrlKey && isMacPlatform())) event.preventDefault(); }} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); openMenu(item, event.clientX, event.clientY); }} onClick={event => {
        if (loading || loadedKey.current !== key) return;
        // On macOS some engines emit only click for Control-click, others
        // also deliver contextmenu first. Open once, without following the row.
        if (event.ctrlKey && isMacPlatform()) {
          event.preventDefault(); event.stopPropagation();
          if (menu?.item.id !== item.id) openMenu(item, event.clientX, event.clientY);
          return;
        }
        const singleSelection = selected.length === 1 && selected[0] === item.id;
        if (rename.scheduleRename(event, item.id, singleSelection && canRename(item) ? () => beginRename(item) : undefined)) return;
        rename.cancel();
        chooseItem(item, event.ctrlKey || event.metaKey, event.shiftKey); scrollRef.current?.focus({ preventScroll: true });
      }} onDoubleClick={event => { if (!loading && loadedKey.current === key && !(event.ctrlKey && isMacPlatform())) openItem(item, !isPrimaryShortcutModifier(event)); }}>
        <span className={`file-browser-name${item.directory || item.link === "directory" ? " is-directory" : ""}`} style={depth ? { paddingInlineStart: (depth - 1) * 14 } : undefined}>
          {treeView && (branch ? <button type="button" className="file-browser-tree-toggle" tabIndex={-1}
            aria-label={`${branch.open ? "折叠" : "展开"} ${item.name}`} title={branch.empty ? "空目录" : undefined}
            disabled={loading || loadedKey.current !== key} onClick={event => { event.stopPropagation(); tree.toggle(item); scrollRef.current?.focus({ preventScroll: true }); }}
            onDoubleClick={event => event.stopPropagation()}>
            <ToolbarIcon name={branch.open ? "chevronDown" : "chevronRight"} />
          </button> : <span className="file-browser-tree-toggle-space" aria-hidden="true" />)}
          <FileEntryIcon item={item} />{rename.entry?.item.id === item.id ? <InlineFileRename rename={rename} /> : <span className="file-browser-name-text" data-browser-column="name" data-file-rename-name>{item.name}</span>}{extension?.fileBadge?.({ rootId, node }, item)}
          {branch?.more && <button type="button" className="file-browser-tree-more" aria-label={`加载更多 ${item.name}`}
            disabled={loading || loadedKey.current !== key} onClick={event => { event.stopPropagation(); branch.more?.(); }} onDoubleClick={event => event.stopPropagation()}>…</button>}
        </span>
        {compact && display.type && <span className="file-browser-type" data-browser-column="type">{localFileTypeLabel(item)}</span>}
        {display.size && <span data-browser-column="size"
          aria-label={measured ? `目录逻辑大小 ${sizeText(measured.bytes)}` : item.directory ? "目录内部大小尚未统计" : undefined}>
          {itemSize(item, measured?.bytes)}
        </span>}
        {display.modified && <span data-browser-column="modified">{browserDateText(metadata[item.id]?.modifiedMs ?? item.modifiedMs, display.dateFormat)}</span>}
      </div>; })}
      <div style={{ height: Math.max(0, nodes.length - end) * ROW }} aria-hidden="true" />
      {!nodes.length && <p className="file-browser-empty">{loading ? "正在读取目录…" : rootId ? error ? "目录暂不可用，可返回上级或重新授权" : filterActive ? "没有匹配的文件或目录" : "空目录" : "选择或添加一个本地目录"}</p>}
    </div>
    {rename.entry?.error && <p id={rename.errorId} className="file-browser-error" role="alert">{rename.entry.error}</p>}
    {error && <div className="file-browser-error" role="alert">{error}<button type="button" aria-label="关闭目录错误" onClick={() => setError("")}>×</button></div>}
    <footer className="file-browser-pane-status">
      <div className="file-browser-pane-status-details" data-compact={compact || undefined}>
        {filterActive && <span className="file-browser-active-filter" title={query ? `名称过滤：${query}` : "已应用筛选选项"}>
          <span>{query ? `过滤：${query}` : "已筛选"}</span>
          <button type="button" aria-label="清除名称过滤" title="清除名称过滤（Esc）" onClick={() => { clearFilter(); resetListPosition(); scrollRef.current?.focus({ preventScroll: true }); }}>×</button>
        </span>}
        {compact
          ? <span className="file-browser-status-count" tabIndex={0} data-tooltip-label="文件列表统计"
              data-tooltip-detail={[listingDetails, ...selectionDetails, "选择操作最多 2000 项"].join("\n")}>{compactStatus}</span>
          : <>
            <span title="选择操作最多 2000 项；目录数量不包含其内部文件">{selectionCount && `${selectionCount} · `}{listingDetails}</span>
            {selected.length > 0 && <span className="file-browser-selection-size" aria-label="选中大小" title={`已知 ${selectionSummary.files} 个文件，共 ${selectionSummary.bytes} bytes；不扫描目录正文或子项`}>
              已知文件 {sizeText(selectionSummary.bytes)}{selectionSummary.directories ? ` · ${selectionSummary.directories} 目录未统计内部` : ""}{selectionSummary.unknown ? ` · ${selectionSummary.unknown} 项大小未知` : ""}
            </span>}
          </>}
        {typeahead.query && <span className="file-browser-typeahead" role="status">定位：{typeahead.query}（已加载）</span>}
        {next !== null && <button type="button" disabled={paging} onClick={() => void more(true)}>{paging ? "加载中…" : "加载更多"}</button>}
      </div>
      {visible && root && extension?.directory({ rootId, node }, `${revision}:${refresh}`, side, showMessage)}
    </footer>
    {menu && visible && <FileBrowserContextMenu target={menu.target} close={() => setMenu(null)} actions={menuActions} />}
    {backgroundMenu && visible && <FileBrowserContextMenu target={backgroundMenu} close={() => setBackgroundMenu(null)} label="当前目录菜单" actions={clipboard.pasteAction(clipboardTarget(), "粘贴", backgroundMenu.trigger)} />}
    {tree.expanding ? <div className="file-browser-notice" role="status">
      正在展开目录… <button type="button" onClick={tree.stop}>停止展开</button>
    </div> : message && <div className="file-browser-notice" role="status">{message}</div>}
  </section>;
}
