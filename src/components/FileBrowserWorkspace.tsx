import { DirectoryLayoutProvider } from "./FileBrowserDirectorySettings";
import { recordBrowserTabEvent, repairLegacyRevealDuplicate } from "../lib/local-files/browser-tab-diagnostics";
import { FileBrowserDirectorySize } from "./FileBrowserDirectorySize";
import { BrowserDirectorySizeCache } from "../lib/local-files/browser-directory-size";
import { FileBrowserShortcuts } from "./FileBrowserShortcuts";
import { useBrowserShortcuts } from "../hooks/useBrowserShortcuts";
import { useNativeMenuActions } from "../hooks/useNativeMenuActions";
import { browserShortcutAction, browserShortcutCommands, displayBrowserShortcut, saveBrowserShortcuts } from "../lib/local-files/browser-shortcuts";
import { matchesShortcutLetter } from "../lib/shortcuts";
import { restoreNamedBrowserWorkspace } from "../lib/local-files/browser-named-workspaces";
import { FileBrowserShelf } from "./FileBrowserShelf";
import { browserShelfId, type BrowserShelfEntry, type BrowserShelfTarget } from "../lib/local-files/browser-shelf";
import { FileBrowserCommandPalette, type FileBrowserCommand } from "./FileBrowserCommandPalette";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { FileBrowserRootManager } from "./FileBrowserRootManager";
import type { BrowserToolContext } from "../lib/local-files/browser-tool-context";
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type SetStateAction, type ComponentType, type ReactNode } from "react";
import type { FileNode, FileRoot } from "../lib/local-files/file-model";
import { FILE_BROWSER_STATE_KEY, browserLocation, browserSelectionParent, navigateBrowserPane, toggleBrowserHidden, type BrowserPaneState } from "../lib/local-files/browser-state";
import { MAX_BROWSER_TABS, resetSessionBrowserTabs, openBrowserLibraryTab, browserTabAllows, browserTabAnchor, transferBrowserTab, revokeBrowserRoot, activeBrowserPanes, activateBrowserRow, browserSideRows, setBrowserRowCount, updateBrowserRow, addBrowserTab, revealBrowserFile, exchangeBrowserPanes, mirrorBrowserPath, modifyBrowserTabs, reorderBrowserTab, parseBrowserWorkspace, reconcileBrowserTabs, selectBrowserTab, updateBrowserTab } from "../lib/local-files/browser-tabs";
import type { BrowserOperation } from "../lib/local-files/browser-operation-contract";
import { browserJobSettled } from "../lib/local-files/browser-queue-core";
import { FileBrowserQueueDialog } from "./FileBrowserQueueDialog";
import { FileBrowserOperationDialog } from "./FileBrowserOperationDialog";
import { FileBrowserTabs } from "./FileBrowserTabs";
import { FileBrowserToolbar } from "./FileBrowserToolbar";
import { FileBrowserPane } from "./FileBrowserPane";
import type { FileBrowserCurrentItem, FileBrowserPaneExtension, FileBrowserPreviewSource } from "./FileBrowserPaneExtension";
import { ToolbarIcon } from "./ToolbarIcon";
import { FileBrowserQuickPreview } from "./FileBrowserQuickPreview";
import { FileBrowserToolDialog } from "./FileBrowserToolDialog";
import { FileBrowserComparison } from "./FileBrowserComparison";
import { LocalFileSearch } from "./LocalFileSearch";
import type { BrowserDirectory } from "../lib/local-files/browser-tools";
import type { BrowserFileOpen, BrowserTextLocation } from "../lib/local-files/browser-contract";
import { useOpenCreatedBrowserFile } from "../hooks/useOpenCreatedBrowserFile";
import type { BrowserWorkspaceHost } from "../lib/local-files/browser-workspace-contract";
import { FileBrowserDragContext, FileBrowserHostContext } from "./FileBrowserHost";
import "../styles/file-browser.css";
import type { BrowserPaneHandle } from "./FileBrowserPane";
import { BROWSER_DRAG_TYPE, planBrowserDrop, type BrowserDragSource } from "../lib/local-files/browser-drag";

const FileBrowserNamedWorkspaces = lazy(() => import("./FileBrowserNamedWorkspaces").then(module => ({ default: module.FileBrowserNamedWorkspaces })));
const FileBrowserArchive = lazy(() => import("./FileBrowserArchive").then(module => ({ default: module.FileBrowserArchive })));

export interface BrowserLibraryPanelProps {
  side: 0 | 1; tabBar: ReactNode; visible: boolean; revision: number;
}

interface Props { onScreenshot?: (ticket:string,rootId:string,parent:string)=>Promise<void>; libraryPanel?: ComponentType<BrowserLibraryPanelProps>; paneExtension?: FileBrowserPaneExtension; onShell?: (rootId: string, node: string) => void; workspace: BrowserWorkspaceHost; active: boolean; initialRootId?: string; revealFile?: { rootId: string; node: string; directory?: boolean; created?: boolean }; openDirectory?: { root: FileRoot; side: 0 | 1 }; onClose?: () => void; toolbarExtras?: ReactNode; commands?: FileBrowserCommand[]; onToolContext?: (context: BrowserToolContext | null) => void; onOpenCreatedFile?: (file: BrowserFileOpen) => Promise<void>; applicationMenu?: boolean }
export function FileBrowserWorkspace(props: Props) {
  return <FileBrowserHostContext.Provider value={props.workspace}><DirectoryLayoutProvider><FileBrowserWorkspaceBody {...props} /></DirectoryLayoutProvider></FileBrowserHostContext.Provider>;
}
function FileBrowserWorkspaceBody({ workspace, onScreenshot, libraryPanel: LibraryPanel, paneExtension, active, initialRootId, revealFile, openDirectory, onClose, toolbarExtras, commands = [], onToolContext, onShell, onOpenCreatedFile, applicationMenu = false }: Props) {
  const compact = workspace.presentation === "compact";
  const { shortcuts, mac } = useBrowserShortcuts(workspace.settings, compact);
  const [archive, setArchive] = useState<{ rootId: string; node: string }>();
  const [layoutsOpen, setLayoutsOpen] = useState(false);
  const [shelf, setShelf] = useState<BrowserShelfEntry[]>([]);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const shortcutsButton = useRef<HTMLButtonElement>(null);
  const reservations = workspace.shortcutReservations?.() ?? [];
  const [state, setState] = useState(() => {
    try {
      const restored = parseBrowserWorkspace(workspace.settings.getItem(FILE_BROWSER_STATE_KEY), Boolean(LibraryPanel));
      if (workspace.sessionRoots) return resetSessionBrowserTabs(restored);
      return compact ? repairLegacyRevealDuplicate(workspace.settings, restored) : restored;
    }
    catch { return parseBrowserWorkspace(null); }
  });
  const tabCause = useRef("restore");
  const tabSignature = useRef("");
  useEffect(() => {
    const signature = state.groups.map(group => group.tabs.map(tab => tab.tabId).join(",")).join("|");
    if (signature !== tabSignature.current) {
      tabSignature.current = signature;
      recordBrowserTabEvent(workspace.settings, tabCause.current, state);
    }
    tabCause.current = "other-tab-action";
  }, [state, workspace]);
  const handledReveal = useRef<typeof revealFile>();
  useEffect(() => {
    if (!revealFile || revealFile.directory || !active || handledReveal.current === revealFile) return;
    handledReveal.current = revealFile;
    tabCause.current = "reveal-file";
    setState(current => revealBrowserFile(current, revealFile.rootId, revealFile.node, revealFile.created));
  }, [revealFile, active]);
  const panes = activeBrowserPanes(state);
  const [roots, setRoots] = useState<FileRoot[]>([]);
  const [error, setError] = useState("");
  const [sizeScope, setSizeScope] = useState<{ rootId: string; node: string; name: string } | null>(null);
  const [sizeCache] = useState(() => new BrowserDirectorySizeCache());
  const { invalidation: sizeInvalidation } = useSyncExternalStore(sizeCache.subscribe, sizeCache.getSnapshot);
  const [rootsOpen, setRootsOpen] = useState(false);
  const rootRevoking = useRef(false);
  const [rootsRevision, setRootsRevision] = useState(0);
  const [opening, setOpening] = useState(false);
  const queue = workspace.queue;
  const jobs = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  const queueBusy = jobs.some(job => !browserJobSettled(job));
  const [queueOpen, setQueueOpen] = useState(false);
  useOpenCreatedBrowserFile(queue, onOpenCreatedFile && (async file => {
    await onOpenCreatedFile(file);
    setQueueOpen(false);
  }), cause => setError(`文件已创建，无法在 Editor 中打开：${String(cause)}`));
  const [operation, setOperation] = useState<BrowserOperation | null>(null);
  const [listingRevision, setListingRevision] = useState(0);
  const panelAt = (side: 0 | 1) => state.groups[side].tabs[state.groups[side].active].panel;
  const activePanel = panelAt(state.active);
  const targetPanel = panelAt(state.active === 0 ? 1 : 0);
  const oppositePane = paneExtension?.oppositePane;
  const [previewOpen, setPreviewOpen] = useState(false);
  const quickPreview = previewOpen && !oppositePane && !activePanel;
  const closeOppositePane = oppositePane?.close;
  useEffect(() => {
    if (activePanel) {
      setPreviewOpen(false);
      closeOppositePane?.();
    }
  }, [activePanel, closeOppositePane]);
  const setQuickPreview = (next: SetStateAction<boolean>) => {
    if (next !== false) oppositePane?.close();
    setPreviewOpen(next);
  };
  useEffect(() => {
    if (oppositePane?.close) setPreviewOpen(false);
  }, [oppositePane?.close]);
  const [hidePreviewList, setHidePreviewList] = useState(false);
  const paneId = useId();
  const previewWide = quickPreview && hidePreviewList;
  useEffect(() => { if (!quickPreview) setHidePreviewList(false); }, [quickPreview]);
  const shellLocation = browserLocation(panes[state.active]);
  const shellRootId = shellLocation?.rootId;
  const shellNode = shellLocation?.node;
  const shellAuthorized = roots.some(root => root.id === shellRootId && !root.remoteHost);
  useEffect(() => {
    if (!onShell || !active || quickPreview || !shellAuthorized || !shellRootId || shellNode === undefined) return;
    const openShell = (event: KeyboardEvent) => {
      if (event.key !== "!" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]') ||
        document.querySelector('dialog[open], [role="dialog"], [role="menu"]')) return;
      event.preventDefault();
      event.stopPropagation();
      onShell(shellRootId, shellNode);
    };
    // Intercept the command key before the list's filename typeahead.
    document.addEventListener("keydown", openShell, true);
    return () => document.removeEventListener("keydown", openShell, true);
  }, [active, onShell, quickPreview, shellAuthorized, shellNode, shellRootId]);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [currentRows, setCurrentRows] = useState<Partial<Record<0 | 1, {
    tabId: string; rootId: string; directory: string; item: FileBrowserCurrentItem | null; contextFallback?: string | null; selectionRevision?: number;
  }>>>({});
  const onCurrentChange = useCallback((side: 0 | 1, tabId: string, rootId: string, directory: string, item: FileBrowserCurrentItem | null, intent?: "select" | { previousSelection?: string }) => setCurrentRows(current => {
    const group = latestState.current.groups[side];
    const tab = group.tabs[group.active];
    const location = browserLocation(tab);
    if (tab.tabId !== tabId || location?.rootId !== rootId || location.node !== directory) return current;
    const row = current[side];
    const previous = row?.tabId === tabId && row.rootId === rootId && row.directory === directory ? row : undefined;
    if (intent && intent !== "select") {
      if (previous && (previous.item || previous.contextFallback !== undefined)) return current;
      return { ...current, [side]: { tabId, rootId, directory, item: null, contextFallback: intent.previousSelection ?? null, selectionRevision: previous?.selectionRevision } };
    }
    if (intent !== "select" && previous && previous.contextFallback === undefined
      && previous.item?.id === item?.id && previous.item?.directory === item?.directory && previous.item?.link === item?.link) return current;
    const selectionRevision = intent === "select" ? (previous?.selectionRevision ?? 0) + 1 : previous?.selectionRevision;
    return { ...current, [side]: { tabId, rootId, directory, item, selectionRevision } };
  }), []);
  const [tool, setTool] = useState<{ kind: "search"; scope: BrowserDirectory } | { kind: "compare"; directories: [BrowserDirectory, BrowserDirectory]; names: [string, string] } | null>(null);
  const host = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const pickSide = useRef<0 | 1>(0), pickRow = useRef(0);
  const latestState = useRef(state); latestState.current = state;
  const handledDirectory = useRef<typeof openDirectory>();

  useEffect(() => {
    if (!active || !revealFile?.directory || handledReveal.current === revealFile) return;
    handledReveal.current = revealFile;
    const { rootId, node } = revealFile;
    const snapshot = latestState.current;
    const side = snapshot.active === 0 ? 1 : 0;
    const group = snapshot.groups[side];
    const existing = group.tabs.findIndex(tab => {
      const location = browserLocation(tab);
      return location?.rootId === rootId && location.node === node;
    });
    if (existing < 0 && group.tabs.length >= MAX_BROWSER_TABS) {
      setError("对侧目录标签已满，请关闭一个标签再打开工作树。");
      return;
    }
    setPreviewOpen(false);
    setHidePreviewList(false);
    closeOppositePane?.();
    tabCause.current = "reveal-directory";
    setState(current => {
      const target = existing < 0 ? addBrowserTab(current, side) : selectBrowserTab(current, side, existing);
      return { ...updateBrowserTab(target, side, pane => navigateBrowserPane(pane, rootId, node)), active: current.active };
    });
  }, [active, revealFile, closeOppositePane]);
  useEffect(() => {
    if (!active || !openDirectory || handledDirectory.current === openDirectory) return;
    handledDirectory.current = openDirectory;
    const { root, side } = openDirectory;
    setRoots(current => [...current.filter(item => item.id !== root.id), root]);
    const group = browserSideRows(latestState.current, side)[0];
    const existing = group.tabs.findIndex(tab => browserLocation(tab)?.rootId === root.id);
    if (existing < 0 && group.tabs.length >= MAX_BROWSER_TABS) {
      setError("目录标签已满，请关闭一个标签，再从已授权目录打开远程目录。");
      return;
    }
    setHidePreviewList(false);
    setPreviewOpen(false);
    closeOppositePane?.();
    tabCause.current = "open-directory";
    setState(current => {
      const primary = activateBrowserRow(current, side, 0);
      if (existing >= 0) return selectBrowserTab(primary, side, existing);
      const next = addBrowserTab(primary, side);
      return next === primary ? primary : updateBrowserTab(next, side, pane => navigateBrowserPane({ ...pane, history: [], index: -1 }, root.id, ""));
    });
  }, [active, openDirectory, closeOppositePane]);
  const activity = useRef<AbortController | null>(null);
  const previewNavigation = useRef<[BrowserPaneHandle | null, BrowserPaneHandle | null]>([null, null]);
  const drag = useRef<{ token: string; source: BrowserDragSource } | null>(null);
  const provider = workspace.provider;
  useEffect(() => { if (!active) { setOperation(null); setTool(null); setQueueOpen(false); setShortcutsOpen(false); setPaletteOpen(false); setShelfOpen(false); setLayoutsOpen(false); setArchive(undefined); setSizeScope(null); drag.current = null; } }, [active]);
  useEffect(() => workspace.subscribeMutations(change => {
    sizeCache.invalidate(change.rootId);
    if (change.targetRootId && change.targetRootId !== change.rootId) sizeCache.invalidate(change.targetRootId);
    setSizeScope(null);
    setState(current => reconcileBrowserTabs(current, change));
    setListingRevision(value => value + 1);
  }), [sizeCache, workspace]);
  const startOperation = (kind: BrowserOperation["kind"], side: 0 | 1 = state.active, selection?: readonly string[]) => {
    if (operationDisabled(kind, side, selection?.length, selection)) return;
    if (compact && kind === "rename" && !selection) { previewNavigation.current[side]?.rename?.(); return; }
    const source = browserLocation(panes[side]);
    const target = browserLocation(panes[side === 0 ? 1 : 0]);
    if (!source || ((!target || !workspace.canWrite(target.rootId)) && (kind === "copy" || kind === "move"))) return;
    const creating = kind === "file" || kind === "directory";
    const nodes = creating ? [] : [...(selection ?? source.selected)];
    const parent = creating ? source.node : browserSelectionParent(nodes);
    if (parent === undefined) return;
    const destination = target ?? source;
    setOperation({ kind, rootId: source.rootId, rootName: roots.find(root => root.id === source.rootId)?.name ?? source.rootId,
      parent, nodes,
      targetRootId: destination.rootId, targetRootName: roots.find(root => root.id === destination.rootId)?.name ?? destination.rootId, targetParent: destination.node });
  };
  const currentLocation = browserLocation(panes[state.active]);
  const targetLocation = browserLocation(panes[state.active === 0 ? 1 : 0]);
  // Restored tabs may refer to roots that are no longer authorized.
  const toolSource = !activePanel && roots.some(root => root.id === currentLocation?.rootId) ? currentLocation : undefined;
  const toolTarget = !targetPanel && roots.some(root => root.id === targetLocation?.rootId) ? targetLocation : undefined;
  const contextKey = onToolContext ? JSON.stringify([toolSource?.rootId, toolSource?.node, toolSource?.selected, toolTarget?.rootId, toolTarget?.node]) : "";
  useEffect(() => {
    onToolContext?.(toolSource ? {
      rootId: toolSource.rootId, node: toolSource.node, selected: toolSource.selected,
      targetRootId: toolTarget?.rootId, targetNode: toolTarget?.node,
    } : null);
  }, [contextKey, onToolContext]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { workspace.viewMenu?.update({ enabled: active && roots.some(root => root.id === currentLocation?.rootId), showHidden: panes[state.active].showHidden }); }, [workspace, active, currentLocation, panes, state.active, roots]);

  useEffect(() => () => workspace.viewMenu?.update({ enabled: false, showHidden: false }), [workspace]);
  const previewSource = (side: 0 | 1): FileBrowserPreviewSource & { contextFallback?: string | null } => {
    const group = state.groups[side];
    const { tabId } = group.tabs[group.active];
    const directory = browserLocation(panes[side]) ?? undefined;
    const current = currentRows[side];
    const row = current?.tabId === tabId && current.rootId === directory?.rootId && current.directory === directory.node ? current : undefined;
    return { tabId, directory, item: row?.item ?? undefined, contextFallback: row?.contextFallback, selectionRevision: row?.selectionRevision };
  };
  const { tabId: activeTabId, item: currentItem, contextFallback } = previewSource(state.active);
  const selectedPreviewNode = currentItem?.id ?? (contextFallback === undefined ? currentLocation?.selected[currentLocation.selected.length - 1] : contextFallback ?? undefined);
  const previewScope = compact && quickPreview && currentLocation ? JSON.stringify([state.active, activeTabId, currentLocation.rootId, currentLocation.node]) : "";
  const lastPreview = useRef<{ scope: string; node: string; directory: boolean } | null>(null);
  // A removed row can clear the list selection while its last preview is still open.
  const previewNode = selectedPreviewNode ?? (previewScope && lastPreview.current?.scope === previewScope ? lastPreview.current.node : undefined);
  const previewDirectory = compact && (currentItem ? currentItem.id === previewNode && currentItem.directory && !currentItem.link
    : lastPreview.current?.scope === previewScope && lastPreview.current.node === previewNode && lastPreview.current.directory);
  useLayoutEffect(() => {
    lastPreview.current = previewScope && previewNode ? { scope: previewScope, node: previewNode, directory: previewDirectory } : null;
  }, [previewScope, previewNode, previewDirectory]);
  const operationUnavailable = (kind: BrowserOperation["kind"], side: 0 | 1 = state.active, count = browserLocation(panes[side])?.selected.length ?? 0, selection?: readonly string[]) => {
    const source = browserLocation(panes[side]);
    const target = browserLocation(panes[side === 0 ? 1 : 0]);
    if (opening) return "正在打开文件";
    if (!source) return "请先选择目录";
    if (!workspace.canWrite(source.rootId)) return "来源目录只读";
    if (kind === "copy" || kind === "move") {
      if (!workspace.canTransfer()) return "当前工作区不支持双栏传输";
      if (!target) return "请先选择对侧的目标目录";
      if (!workspace.canWrite(target.rootId)) return "目标目录只读";
    }
    if (kind === "trash" && !workspace.canTrash()) return "系统回收站不可用";
    if (kind === "rename" && count !== 1) return "请选择一个文件或目录";
    if (["copy", "move", "trash", "batch-rename"].includes(kind) && !count) return "请先选择文件或目录";
    if (kind !== "file" && kind !== "directory") {
      const items = selection ?? source.selected;
      if (items.length && browserSelectionParent(items) === undefined) return "请从同一目录选择要操作的项目";
      if (previewNavigation.current[side]?.hasLink(items)) return "选中项含特殊链接";
    }
  };
  const operationDisabled = (kind: BrowserOperation["kind"], side?: 0 | 1, count?: number, selection?: readonly string[]) => Boolean(operationUnavailable(kind, side, count, selection));
  const restoreBrowserFocus = (selector: string) => {
    const previous = document.activeElement;
    requestAnimationFrame(() => {
      if (!active || (document.activeElement !== previous && document.activeElement !== document.body)) return;
      host.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    });
  };
  const focusList = (side: 0 | 1) => restoreBrowserFocus(`[data-browser-side="${side}"][data-browser-row="${latestState.current.activeRows?.[side] ?? 0}"] :is(.file-browser-list,[data-browser-panel-focus])`);
  const focusTab = (side: 0 | 1) => restoreBrowserFocus(`[data-browser-side="${side}"][data-browser-row="${latestState.current.activeRows?.[side] ?? 0}"] [role="tab"][aria-selected="true"]`);
  const closePreview = () => { setHidePreviewList(false); setQuickPreview(false); focusList(state.active); };
  const addToShelf = (rootId: string, rootName: string, parent: string, nodes: readonly string[]) => {
    const entries = new Map(shelf.map(entry => [browserShelfId(entry), entry]));
    for (const node of nodes) {
      const entry = { rootId, rootName, parent, node }; entries.set(browserShelfId(entry), entry);
    }
    if (entries.size > 500) throw new Error("文件暂存架最多保留 500 项，请先移除部分条目");
    setShelf([...entries.values()]);
  };
  const submitTransferPlan = (operations: readonly BrowserOperation[]) => {
    if (!workspace.canTransfer() || operations.some(operation => operation.reviewed || operation.sync
      ? !workspace.verifiedTransfers?.writable(operation.targetRootId)
      : !workspace.canWrite(operation.rootId) || !workspace.canWrite(operation.targetRootId))) throw new Error("目录权限已变化或传输不可用");
    queue.enqueueBatch(operations.map(operation => ({ operation, name: "" })));
    setTool(null); setShelfOpen(false); setQueueOpen(true);
  };
  const shelfTarget = (side: 0 | 1): BrowserShelfTarget | null => {
    const location = browserLocation(panes[side]);
    const root = roots.find(root => root.id === location?.rootId);
    return root && location ? { rootId: root.id, rootName: root.name, parent: location.node } : null;
  };
  const transferPort = tool?.kind === "compare" && tool.directories.some(directory => roots.some(root => root.id === directory.rootId && root.remoteHost))
    ? workspace.verifiedTransfers : undefined;
  const openComparison = () => {
    const locations = panes.map(browserLocation);
    if (!locations[0] || !locations[1]) return;
    const directories = locations.map(location => ({ rootId: location!.rootId, node: location!.node })) as [BrowserDirectory, BrowserDirectory];
    setTool({ kind: "compare", directories, names: directories.map(directory => `${roots.find(root => root.id === directory.rootId)?.name ?? directory.rootId}/${directory.node}`) as [string, string] });
  };
  const changePane = useCallback((side: 0 | 1, next: SetStateAction<BrowserPaneState>) => setState(current => {
    return updateBrowserTab(current, side, pane => typeof next === "function" ? next(pane) : next);
  }), []);
  useEffect(() => workspace.viewMenu?.onToggleHidden(() => {
    const current = latestState.current, side = current.active;
    if (!active || !browserLocation(activeBrowserPanes(current)[side])) return;
    changePane(side, toggleBrowserHidden);
  }), [workspace, active, changePane]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController(); activity.current = controller;
    setOpening(false);
    return () => controller.abort();
  }, [active, workspace]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    void workspace.roots().then(value => {
      if (!alive) return;
      workspace.assertActive();
      setRoots(value);
      const first = value.find(root => root.id === initialRootId) ?? value[0];
      if (first) setState(current => ({ ...current, groups: current.groups.map(group => ({ ...group, tabs: group.tabs.map(tab => tab.panel || browserLocation(tab) ? tab : { ...navigateBrowserPane(tab, first.id, ""), tabId: tab.tabId }) })) as typeof current.groups }));
    }).catch(reason => { if (alive) setError(String(reason)); });
    return () => { alive = false; };
  }, [active, workspace, initialRootId, rootsRevision]);
  useEffect(() => {
    const save = () => {
      try {
        const raw = JSON.stringify(latestState.current);
        if (raw.length > 512 * 1024) throw new Error("浏览状态过大");
        workspace.settings.setItem(FILE_BROWSER_STATE_KEY, raw);
      } catch { setError("无法记住浏览位置，本次仍可继续使用。请检查本地存储空间。"); }
    };
    const timer = window.setTimeout(save, 200);
    window.addEventListener("pagehide", save);
    return () => { clearTimeout(timer); window.removeEventListener("pagehide", save); };
  }, [state, workspace]);
  useEffect(() => () => {
    try { const raw = JSON.stringify(latestState.current); if (raw.length <= 512 * 1024) workspace.settings.setItem(FILE_BROWSER_STATE_KEY, raw); } catch { /* Last successful UI snapshot remains available. */ }
  }, [workspace]);
  const navigateDirectory = (side: 0 | 1, row: number, rootId: string, node: string) => {
    const group = browserSideRows(latestState.current, side)[row];
    if (!group) return;
    if (group.tabs[group.active].panel && group.tabs.length >= MAX_BROWSER_TABS) {
      setError("目录标签已满，请先关闭一个标签。");
      return;
    }
    setState(current => {
      const target = browserSideRows(current, side)[row];
      if (!target) return current;
      if (!target.tabs[target.active].panel) return updateBrowserRow(current, side, row, pane => navigateBrowserPane(pane, rootId, node));
      const next = addBrowserTab(activateBrowserRow(current, side, row), side);
      return updateBrowserTab(next, side, pane => navigateBrowserPane(pane, rootId, node));
    });
  };
  const addRoot = (root: FileRoot | null, side: 0 | 1, row = state.activeRows?.[side] ?? 0) => {
    if (!root) return;
    workspace.assertActive();
    setRoots(current => [...current.filter(item => item.id !== root.id), root]);
    navigateDirectory(side, row, root.id, "");
  };
  const choose = async (side: 0 | 1, row = state.activeRows?.[side] ?? 0) => {
    if (!workspace.supportsDirectoryPicker()) { pickSide.current = side; pickRow.current = row; input.current?.click(); return; }
    const controller = activity.current;
    try {
      const root = await workspace.choose();
      if (!controller?.signal.aborted) addRoot(root, side, row);
    } catch (reason) { if (!controller?.signal.aborted) setError(String(reason)); }
  };
  const open = async (rootId: string, rootName: string, node: FileNode, location?: BrowserTextLocation, siblings?: readonly FileNode[]) => {
    if (opening || !activity.current) return;
    if (workspace.zipArchive && !node.directory && !node.link && /\.zip$/i.test(node.name)) {
      setArchive({ rootId, node: node.id }); return;
    }
    const controller = activity.current;
    setOpening(true); setError("");
    try { await provider.open(rootId, rootName, node, controller.signal, location, siblings); }
    catch (reason) { if (!controller.signal.aborted) setError(String(reason)); }
    finally { if (!controller.signal.aborted) setOpening(false); }
  };
  type ListCommand = Exclude<(typeof browserShortcutCommands)[number]["id"], "address" | "filter">;
  // A workspace refresh intentionally includes the other panes. The folder menu refreshes only its row.
  const refreshWorkspace = () => { sizeCache.invalidate(); setSizeScope(null); setListingRevision(value => value + 1); };
  const runListCommand = (action: ListCommand) => {
    switch (action) {
      case "home": setState(current => modifyBrowserTabs(current, current.active, current.groups[current.active].tabs[current.groups[current.active].active].tabId, "home")); break;
      case "tree": if (compact) previewNavigation.current[state.active]?.toggleTree(); break;
      case "preview": if (!activePanel) setQuickPreview(value => !value); break;
      case "refresh": refreshWorkspace(); break;
      case "queue": setQueueOpen(true); break;
      case "compare": openComparison(); break;
      case "search": if (currentLocation) setTool({ kind: "search", scope: { rootId: currentLocation.rootId, node: currentLocation.node } }); break;
      case "exchange": setQuickPreview(false); setState(exchangeBrowserPanes); focusList(state.active === 0 ? 1 : 0); break;
      case "mirror": if (currentLocation && !targetPanel) { setQuickPreview(false); setState(mirrorBrowserPath); focusList(state.active); } break;
      case "copy": case "move": case "rename": case "batch-rename": case "file": case "directory": case "trash": startOperation(action); break;
      default: action satisfies never;
    }
  };
  const activeGroup = state.groups[state.active];
  const activeTab = activeGroup.tabs[activeGroup.active];
  const activeAnchor = browserTabAnchor(activeTab);
  const showDirectorySize = () => currentLocation && setSizeScope({ rootId: currentLocation.rootId, node: currentLocation.node, name: roots.find(root => root.id === currentLocation.rootId)?.name ?? currentLocation.rootId });
  const showRoots = () => setRootsOpen(true);
  const showShortcuts = () => setShortcutsOpen(true);
  const showLayouts = () => setLayoutsOpen(true);
  const showShelf = () => setShelfOpen(true);
  const showPalette = () => setPaletteOpen(true);
  const manageRoots = Boolean(workspace.revokeRoot) && !queueBusy && !opening && !operation;
  const commandsBusy = Boolean(operation || tool || opening || queueOpen || rootsOpen || shortcutsOpen || layoutsOpen || shelfOpen || paletteOpen || sizeScope || archive);
  // A preview owns Close even if its source tab is pinned. Only the host can
  // hide a window, and only when the active row has no other tab to return to.
  const closeTarget = () => {
    if (oppositePane) return () => { oppositePane.close(); focusList(oppositePane.source); };
    if (quickPreview) return closePreview;
    if (activeGroup.tabs.length === 1) return onClose;
    if (activeTab.pinned) return;
    return () => {
      const side = state.active;
      setState(current => {
        const group = current.groups[side];
        if (current.active !== side || group.tabs[group.active].tabId !== activeTab.tabId) return current;
        return selectBrowserTab(current, side, group.active, true);
      });
      focusTab(side);
    };
  };
  const close = commandsBusy ? undefined : closeTarget();
  useNativeMenuActions({
    "workbench.close-file": { enabled: Boolean(close), run: () => close?.() },
  }, applicationMenu && active);
  useNativeMenuActions({
    ...Object.fromEntries((["copy", "move", "rename", "batch-rename", "file", "directory", "trash"] as const).map(kind => [
      `browser.${kind}`, { enabled: !operationDisabled(kind), run: () => runListCommand(kind) },
    ])),
    "browser.authorize": { run: () => choose(state.active) },
    "browser.roots": { enabled: manageRoots, run: showRoots },
    "browser.hidden-files": {
      enabled: Boolean(currentLocation && roots.some(root => root.id === currentLocation.rootId)),
      checked: panes[state.active].showHidden,
      run: () => changePane(state.active, toggleBrowserHidden),
    },
    "browser.preview": { enabled: !activePanel, run: () => runListCommand("preview"), checked: quickPreview },
    "browser.home": { enabled: Boolean(activeAnchor && !activeAnchor.missing), run: () => runListCommand("home") },
    "browser.search": { enabled: Boolean(currentLocation), run: () => runListCommand("search") },
    "browser.compare": { enabled: Boolean(currentLocation && targetLocation), run: () => runListCommand("compare") },
    "browser.exchange": { run: () => runListCommand("exchange") },
    "browser.mirror": { enabled: Boolean(currentLocation && !targetPanel), run: () => runListCommand("mirror") },
    "browser.size": { enabled: Boolean(currentLocation) && !queueBusy, run: showDirectorySize },
    "browser.shell": { enabled: Boolean(onShell && shellAuthorized && !quickPreview), run: () => { if (shellRootId && shellNode !== undefined) onShell?.(shellRootId, shellNode); } },
    "browser.queue": { run: () => runListCommand("queue") },
    "browser.shortcuts": { run: showShortcuts },
    "browser.layouts": { run: showLayouts },
    "browser.shelf": { run: showShelf },
    "browser.palette": { run: showPalette },
  }, applicationMenu && active && !commandsBusy);
  const showLibrary = (side: 0 | 1, row: number) => {
    tabCause.current = "library";
    setState(current => openBrowserLibraryTab(activateBrowserRow(current, side, row), side));
    focusTab(side);
  };
  const paletteCommands = (): FileBrowserCommand[] => {
    const side = state.active;
    const activeTab = state.groups[side].tabs[state.groups[side].active];
    const rootNames = new Map(roots.map(root => [root.id, root.name]));
    const locationLabel = (rootId: string, node: string) => [rootNames.get(rootId) ?? rootId, node].filter(Boolean).join("/");
    const paneName = (side: 0 | 1) => side === 0 ? "左栏" : "右栏";
    const unavailable = (id: ListCommand) => {
      switch (id) {
        case "home": { const anchor = browserTabAnchor(activeTab); return !anchor || anchor.missing ? "当前标签没有可用的固定目录" : undefined; }
        case "tree": return previewNavigation.current[side]?.canToggleTree ? undefined : "当前无法切换视图";
        case "mirror": return targetPanel ? "对侧正在显示文档库" : !currentLocation ? "请先选择目录" : undefined;
        case "search": return !currentLocation ? "请先选择目录" : undefined;
        case "compare": return !currentLocation || !targetLocation ? "两栏都需要一个目录" : undefined;
        case "preview": return activePanel ? "请切换到目录标签" : undefined;
        case "refresh": case "queue": case "exchange": return undefined;
        case "copy": case "move": case "rename": case "batch-rename": case "file": case "directory": case "trash": return operationUnavailable(id);
        default: return id satisfies never;
      }
    };
    const list = browserShortcutCommands.flatMap(({ id, label }) => id === "address" || id === "filter" || (id === "tree" && !compact) ? [] : [{
      id, label, detail: paneName(side), shortcut: shortcuts[id].map(key => displayBrowserShortcut(key, mac)).join(" / "),
      unavailable: unavailable(id), run: () => runListCommand(id),
    }]);
    const fixed: FileBrowserCommand[] = [], recent: FileBrowserCommand[] = [];
    const seen = new Set<string>();
    for (const tabSide of [side, side === 0 ? 1 : 0] as const) {
      browserSideRows(state, tabSide).slice(0, state.visibleRows?.[tabSide] ?? 1).forEach((group, row) => {
        for (const tab of group.tabs) {
          const anchor = browserTabAnchor(tab);
          if (anchor && rootNames.has(anchor.rootId)) fixed.push({
            id: `fixed-${tabSide}-${tab.tabId}`, label: `固定目录 · ${anchor.label || locationLabel(anchor.rootId, anchor.node)}`,
            detail: `${paneName(tabSide)} · ${locationLabel(anchor.rootId, anchor.node)}`, unavailable: anchor.missing ? "固定位置已失效" : undefined,
            run: () => { setQuickPreview(false); setState(current => modifyBrowserTabs(activateBrowserRow(current, tabSide, row), tabSide, tab.tabId, "home")); },
          });
          for (const entry of [...tab.history.slice(0, tab.index + 1)].reverse()) {
            const id = JSON.stringify([entry.rootId, entry.node]);
            if (seen.has(id) || !rootNames.has(entry.rootId) || recent.length >= 100) continue;
            seen.add(id);
            recent.push({
              id: `recent-${id}`, label: `最近目录 · ${locationLabel(entry.rootId, entry.node)}`,
              detail: `在${paneName(side)}打开`, unavailable: activeTab.panel
                ? activeGroup.tabs.length >= MAX_BROWSER_TABS ? "目录标签已满" : undefined
                : browserTabAllows(activeTab, entry) ? undefined : "当前固定标签限制了可访问的子目录",
              run: () => { setQuickPreview(false); navigateDirectory(side, state.activeRows?.[side] ?? 0, entry.rootId, entry.node); },
            });
          }
        }
      });
    }
    return [...list, ...(LibraryPanel ? [{
      id: "library", label: "打开文档库", detail: paneName(side),
      unavailable: activeGroup.tabs.length >= MAX_BROWSER_TABS && !activeGroup.tabs.some(tab => tab.panel) ? "目录标签已满" : undefined,
      run: () => showLibrary(side, state.activeRows?.[side] ?? 0),
    }] : []), { id: "layouts", label: "命名工作区", detail: "浏览窗口", run: () => setLayoutsOpen(true) }, ...commands, ...fixed, ...recent];
  };

  const operationButton = (kind: BrowserOperation["kind"]) => {
    const label = { copy: "复制到另一栏", move: "移动到另一栏", rename: "重命名", "batch-rename": "批量重命名", file: "新建文件", directory: "新建文件夹", trash: "移入系统回收站" }[kind];
    const icons = { copy: "copy", move: "move", rename: "rename", "batch-rename": "batchRename", file: "newFile", directory: "newFolder", trash: "trash" } as const;
    const shortcut = shortcuts[kind].map(key => displayBrowserShortcut(key, mac)).join(" / ");
    const short = { copy: "复制", move: "移动", rename: "改名", "batch-rename": "批量", file: "新建", directory: "目录", trash: "回收站" }[kind];
    const unavailable = operationUnavailable(kind);
    return <button key={kind} type="button" aria-label={label} disabled={Boolean(unavailable)} aria-description={unavailable} title={unavailable ? `${label}（${unavailable}）` : `${label}${shortcut ? `（${shortcut}，列表焦点内）` : ""}`} onClick={() => startOperation(kind)}><ToolbarIcon name={icons[kind]} />{!compact && <><span>{short}</span>{shortcut && <kbd>{shortcut}</kbd>}</>}</button>;
  };
  const pendingCount = jobs.filter(job => !browserJobSettled(job)).length;
  const waitingJobs = jobs.some(job => job.status === "waiting");
  const rootsButton = workspace.revokeRoot && <button type="button" className="btn-icon" aria-label="管理授权目录" title="管理授权目录" disabled={!manageRoots} onClick={showRoots}><ToolbarIcon name="shield" /></button>;
  const queueButton = <button className="file-browser-queue-tool" type="button" aria-label="操作队列" title={waitingJobs ? "操作队列有待处理事项" : "查看操作队列与逐项结果"} aria-description={pendingCount ? `${pendingCount} 项待完成${waitingJobs ? "，有事项等待决定" : ""}` : undefined} onClick={() => setQueueOpen(true)}><ToolbarIcon name="operationQueue" />{compact && pendingCount > 0 && <span className="file-browser-queue-count" aria-hidden="true" data-waiting={waitingJobs || undefined}>{pendingCount}</span>}{!compact && <span>队列{jobs.length ? ` ${jobs.filter(job => !browserJobSettled(job)).length}/${jobs.length}` : ""}{jobs.some(job => job.status === "waiting") ? " · 等待决定" : ""}</span>}</button>;
  const previewButton = <button type="button" aria-label="快速预览" disabled={Boolean(activePanel)} title={`快速预览${shortcuts.preview.length ? `（${shortcuts.preview.map(key => displayBrowserShortcut(key, mac)).join(" / ")}，列表焦点内）` : ""}`} aria-pressed={quickPreview} onClick={() => setQuickPreview(value => !value)}><ToolbarIcon name="eye" />{!compact && <span>预览</span>}</button>;
  const searchButton = <button type="button" aria-label="搜索正文" title="搜索活动目录的正文" disabled={!currentLocation} onClick={() => runListCommand("search")}><ToolbarIcon name="search" />{!compact && <span>搜索</span>}</button>;
  const directoryButtons = <>
    <button type="button" aria-label="比较目录" title="比较两栏当前目录" disabled={!currentLocation || !targetLocation} onClick={() => runListCommand("compare")}><ToolbarIcon name="compare" />{!compact && <span>比较</span>}</button>
    <button type="button" aria-label="交换两栏" title="交换两栏及其目录标签" onClick={() => runListCommand("exchange")}><ToolbarIcon name="switchViews" /></button>
    <button type="button" aria-label="两栏同路径" title="将另一栏切换到活动栏的目录" disabled={!currentLocation || Boolean(targetPanel)} onClick={() => runListCommand("mirror")}><ToolbarIcon name="samePath" /></button>
  </>;
  const sizeButton = <button type="button" aria-label="统计当前目录大小" title="统计当前目录大小（手动递归，包含隐藏项）" disabled={!currentLocation || queueBusy} onClick={showDirectorySize}><ToolbarIcon name="folderSize" /></button>;
  const shortcutsTool = <button ref={shortcutsButton} type="button" aria-label="文件浏览快捷键" title="文件浏览快捷键" onClick={showShortcuts}><ToolbarIcon name="keyboard" /></button>;
  const hostTools = toolbarExtras && <div className="file-browser-action-group file-browser-host-tools" role="group" aria-label="工作台工具">{toolbarExtras}</div>;
  return <FileBrowserDragContext.Provider value={{
    current: () => active ? drag.current?.source ?? null : null,
    take: token => { const value = drag.current; if (!active || !value || token !== value.token) return null; drag.current = null; return value.source; },
  }}><section ref={host} className={`dual-file-browser${compact ? " file-browser-compact" : ""}`} aria-label="双栏文件浏览" data-active-pane={state.active} hidden={!active} {...(!active ? { inert: "", "aria-hidden": true } : {})} onKeyDownCapture={event => {
    if (!active || event.nativeEvent.isComposing || event.keyCode === 229 || event.getModifierState("AltGraph") || event.defaultPrevented || !(event.target instanceof HTMLElement) || !host.current?.contains(event.target)) return;
    if (compact && !event.repeat && matchesShortcutLetter(event, "p") && event.shiftKey && !event.altKey
      && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
      && !browserShortcutAction(event, shortcuts, mac, reservations)) {
      event.preventDefault(); event.stopPropagation(); setPaletteOpen(true); return;
    }
    if (!event.target.matches(".file-browser-list")) return;
    if (quickPreview && event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); closePreview(); return;
    }
    const action = browserShortcutAction(event, shortcuts, mac, workspace.shortcutReservations?.());
    if (!action || action === "address" || action === "filter") return;
    event.preventDefault(); event.stopPropagation();
    runListCommand(action);
  }} onKeyDown={event => {
    if (quickPreview && !event.defaultPrevented && event.key === "Escape" && event.target instanceof HTMLElement && event.target.closest(".file-browser-quick-preview")) { event.preventDefault(); event.stopPropagation(); closePreview(); return; }
    if (quickPreview || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.key !== "Tab" || !(event.target instanceof HTMLElement) || !event.target.matches(".file-browser-list, [data-browser-panel-focus]")) return;
    event.preventDefault(); event.stopPropagation(); const side = state.active === 0 ? 1 : 0;
    setState(current => ({ ...current, active: side }));
    requestAnimationFrame(() => host.current?.querySelector<HTMLElement>(`[data-browser-side="${side}"][data-browser-row="${latestState.current.activeRows?.[side] ?? 0}"] :is(.file-browser-list,[data-browser-panel-focus])`)?.focus({ preventScroll: true }));
  }}>
    {!compact && <header className="file-browser-heading"><ToolbarIcon name="compare" /><strong>文件浏览</strong><span>活动栏为来源 · 另一栏为目标</span>{onClose && <button type="button" className="btn-icon" title="返回原视图" aria-label="返回原视图" onClick={onClose}><ToolbarIcon name="chevronLeft" /></button>}</header>}
    {active && rootsOpen && workspace.revokeRoot && <WorkspaceDialog title="管理授权目录" onClose={() => { if (!rootRevoking.current) setRootsOpen(false); }}><FileBrowserRootManager roots={roots} displayPath={workspace.displayPath} revoke={async id => {
      if (rootRevoking.current) return;
      rootRevoking.current = true;
      try {
        await workspace.revokeRoot!(id);
        const remaining = roots.filter(root => root.id !== id);
        setRoots(remaining); setState(current => revokeBrowserRoot(current, id, remaining[0]?.id));
        setRootsRevision(value => value + 1); setQuickPreview(false); sizeCache.invalidate(id); setSizeScope(null);
      } finally { rootRevoking.current = false; }
    }} /></WorkspaceDialog>}
    <div className="file-browser-mobile-tabs" role="group" aria-label="切换目录栏">{([0, 1] as const).map(side => <button key={side} type="button" aria-pressed={state.active === side} onClick={() => { oppositePane?.close(); setQuickPreview(false); setState(current => ({ ...current, active: side })); }}>{side === 0 ? "左栏" : "右栏"}</button>)}</div>
    {compact ? <FileBrowserToolbar primary={<>
      {operationButton("copy")}{operationButton("move")}{queueButton}{previewButton}{searchButton}
      <button type="button" aria-label="命令面板" title={`命令面板（${displayBrowserShortcut("Mod+Shift+P", mac)}）`} onClick={showPalette}><ToolbarIcon name="commandPrompt" /></button>
    </>} secondary={<>
      <div className="file-browser-action-group" role="group" aria-label="文件操作">
        {rootsButton}{(["rename", "batch-rename", "file", "directory", "trash"] as const).map(operationButton)}
      </div>
      <div className="file-browser-action-group" role="group" aria-label="浏览工具">
        {directoryButtons}{sizeButton}{shortcutsTool}
        <button type="button" aria-label="命名工作区" title="命名工作区" onClick={showLayouts}><ToolbarIcon name="workspaceLayout" /></button>
        <button type="button" aria-label="文件暂存架" title={`文件暂存架（${shelf.length} 项）`} onClick={showShelf}><ToolbarIcon name="inbox" /></button>
      </div>
      {hostTools}
    </>} /> : <div className="file-browser-actions" role="group" aria-label="双栏文件操作">
      <span className="file-browser-direction" aria-label="操作方向">{state.active === 0 ? "左" : "右"} → {state.active === 0 ? "右" : "左"}</span>
      {rootsButton}
      <div className="file-browser-action-group" role="group" aria-label="文件操作">{(["copy", "move", "rename", "batch-rename", "file", "directory", "trash"] as const).map(operationButton)}</div>
      <div className="file-browser-action-group" role="group" aria-label="浏览工具">{queueButton}{previewButton}{searchButton}{directoryButtons}</div>
      {sizeButton}{shortcutsTool}{hostTools}
    </div>}
    {error && <div className="file-browser-error" role="alert">{error}<button type="button" aria-label="关闭浏览错误" onClick={() => setError("")}>×</button></div>}
    {opening && <p role="status" className="file-browser-opening">正在打开文件…</p>}
    <div className="file-browser-panes" style={{ gridTemplateColumns: previewWide ? "minmax(0, 1fr)" : `minmax(0, ${state.ratio}fr) 5px minmax(0, ${1 - state.ratio}fr)` }}>
      {([0, 1] as const).map(side => <div key={side} id={`${paneId}-${side}`} hidden={previewWide && state.active === side} className="file-browser-pane-slot" data-mobile-active={oppositePane ? oppositePane.source !== side : quickPreview ? state.active !== side : state.active === side} style={{ gridColumn: previewWide || side === 0 ? 1 : 3 }}><div className="file-browser-directory-host file-browser-stack" hidden={oppositePane ? oppositePane.source !== side : quickPreview && state.active !== side}>{browserSideRows(state, side).slice(0, compact ? state.visibleRows?.[side] ?? 1 : 1).map((group, row) => {
      const rowPane = group.tabs[group.active], location = browserLocation(rowPane), rowActive = row === (state.activeRows?.[side] ?? 0);
      const selected = state.active === side && rowActive;
      const visible = active && (oppositePane ? oppositePane.source === side : !quickPreview || state.active === side);
      const activate = (current: typeof state) => activateBrowserRow(current, side, row);
      const activateRow = () => setState(current => current.active === side && (current.activeRows?.[side] ?? 0) === row ? current : activate(current));
      const tabBar = <FileBrowserTabs compact={compact} onLibrary={LibraryPanel ? () => showLibrary(side, row) : undefined} group={group} roots={roots} side={side} targetFull={state.groups[side === 0 ? 1 : 0].tabs.length >= MAX_BROWSER_TABS} onClipboardPasteQueued={() => setQueueOpen(true)} onClipboardError={setError}
        onTransfer={(id, copy) => {
          const targetSide = side === 0 ? 1 : 0;
          setState(current => transferBrowserTab(current, side, row, id, copy));
          setQuickPreview(false);
          focusTab(targetSide);
        }}
        onSelect={(index, close, confirmed) => { setState(current => selectBrowserTab(activate(current), side, index, close, confirmed)); focusTab(side); }}
        onAdd={() => {
          // Another blank tab adds nothing; fill the current one.
          if (compact && !rowPane.panel && !location) { void choose(side, row); return; }
          tabCause.current = "new-tab-button"; setState(current => addBrowserTab(activate(current), side, roots[0]?.id)); focusTab(side); }}
        onAction={(id, action, confirmed) => { setState(current => modifyBrowserTabs(activate(current), side, id, action, confirmed)); focusTab(side); }}
        onReorder={(id, target) => setState(current => reorderBrowserTab(activate(current), side, id, target))} />;
      if (rowPane.panel === "library" && LibraryPanel) {
        return <section key={rowPane.tabId} className={`file-browser-pane${selected ? " is-active" : ""}`}
          data-browser-side={side} data-browser-row={row} aria-label={`${side === 0 ? "左侧" : "右侧"}文档库${row ? ` ${row + 1}` : ""}`}
          onFocusCapture={activateRow} onPointerDown={activateRow}>
          <Suspense fallback={<>{tabBar}<p role="status">正在加载文档库…</p></>}>
            <LibraryPanel side={side} tabBar={tabBar} visible={visible} revision={listingRevision} />
          </Suspense>
        </section>;
      }
      return <FileBrowserPane extension={paneExtension} directorySizes={compact ? sizeCache : undefined} prioritizeNames={compact && (side === 0 ? state.ratio < .5 : state.ratio > .5)} applicationMenu={applicationMenu} onShell={onShell} revealNode={revealFile && state.active === side && rowActive && location?.selected.includes(revealFile.node) && revealFile.rootId === location.rootId && revealFile.node.split("/").slice(0, -1).join("/") === location.node ? revealFile.node : undefined} target={rowActive && state.active !== side && !activePanel} row={row} rowControl={compact ? { count: state.visibleRows?.[side] ?? 1, change: count => setState(current => setBrowserRowCount(current, side, count)) } : undefined} previewRef={value => { if (rowActive) previewNavigation.current[side] = value; }} key={rowPane.tabId} tabId={rowPane.tabId} onCurrentChange={onCurrentChange} preservePreviewOnContext={compact && (quickPreview || Boolean(oppositePane))} side={side} active={selected} visible={visible} refreshPaused={Boolean(operation || tool || opening || queueOpen || queueBusy)} onExternalChange={() => { sizeCache.invalidate(location?.rootId); setSizeScope(null); if (!compact && side === state.active) setPreviewRevision(value => value + 1); }} revision={listingRevision} pane={rowPane} roots={roots} provider={provider} onChange={next => setState(current => { const currentGroup = browserSideRows(current, side)[row]; return currentGroup?.tabs[currentGroup.active]?.tabId === rowPane.tabId ? updateBrowserRow(current, side, row, pane => typeof next === "function" ? next(pane) : next) : current; })} onActivate={activateRow} onChoose={() => void choose(side, row)} onRefreshRoots={() => { sizeCache.invalidate(location?.rootId); setSizeScope(null); setRootsRevision(value => value + 1); }} onOpen={(rootId, rootName, node, siblings) => void open(rootId, rootName, node, undefined, siblings)} onShelf={compact ? addToShelf : undefined} onOperation={(kind, selection) => startOperation(kind, side, selection)} operationDisabled={(kind, count, selection) => operationDisabled(kind, side, count, selection)} onPreview={() => { setState(current => ({ ...current, active: side })); setQuickPreview(true); }} onClipboardPasteQueued={() => setQueueOpen(true)}
      onDragStart={(event, nodes, parent) => {
        if (!location || operation || tool || !workspace.canTransfer()) { event.preventDefault(); return; }
        const token = crypto.randomUUID();
        drag.current = { token, source: { rootId: location.rootId, rootName: roots.find(root => root.id === location.rootId)?.name ?? location.rootId, parent, nodes: [...nodes] } };
        event.dataTransfer.effectAllowed = "copyMove"; event.dataTransfer.setData(BROWSER_DRAG_TYPE, token);
      }} onScreenshot={onScreenshot && active && location && !operation && !tool && !opening && roots.some(root => root.id === location.rootId && !root.remoteHost)
        ? (ticket,parent) => { void onScreenshot(ticket,location.rootId,parent).then(()=>setListingRevision(value=>value+1)).catch(reason=>setError(String(reason))); } : undefined}
      onDragEnd={() => { drag.current = null; }} canDrop={(parent, moving) => {
        const target = location;
        if (!drag.current || !target || roots.some(root => root.id === target.rootId && root.remoteHost) || operation || tool || opening || !workspace.canTransfer() || !workspace.supportsDirectoryChanges(target.rootId)) return false;
        try { planBrowserDrop(drag.current.source, { rootId: target.rootId, rootName: "", parent }, moving); return true; } catch { return false; }
      }} onDrop={(event, parent) => {
        const snapshot = drag.current, target = location; drag.current = null;
        if (!snapshot || !target || roots.some(root => root.id === target.rootId && root.remoteHost) || event.dataTransfer.getData(BROWSER_DRAG_TYPE) !== snapshot.token || operation || tool || opening || !workspace.canTransfer()) return;
        try { setOperation(planBrowserDrop(snapshot.source, { rootId: target.rootId, rootName: roots.find(root => root.id === target.rootId)?.name ?? target.rootId, parent }, event.shiftKey)); } catch (reason) { setError(String(reason)); }
      }} tabBar={tabBar} />; })}</div>{oppositePane && oppositePane.source !== side && <div className="file-browser-opposite-pane">{oppositePane.content(previewSource(oppositePane.source))}</div>}{quickPreview && state.active !== side && <FileBrowserQuickPreview showMediaMetadata={compact} pinnableInfo={compact} settings={workspace.settings} rootId={currentLocation?.rootId ?? ""} node={previewNode} provider={provider} active={active} revision={compact ? 0 : listingRevision + previewRevision} onNavigate={direction => previewNavigation.current[state.active]?.step(direction) ?? false} onClose={closePreview}
      directorySize={previewDirectory ? { cache: sizeCache, invalidation: sizeInvalidation } : undefined}
      navigationAfterInfo={compact} followSide={compact ? state.active : undefined}
      watchDisk={compact && Boolean(currentLocation && workspace.supportsDirectoryChanges(currentLocation.rootId))}
      panelSide={compact ? side === 0 ? "left" : "right" : undefined}
      headerActions={compact && <button type="button" className="btn-icon file-browser-preview-list-toggle"
        aria-label={`${previewWide ? "恢复" : "收起"}${state.active === 0 ? "左侧" : "右侧"}文件列表`}
        title={`${previewWide ? "恢复" : "收起"}${state.active === 0 ? "左侧" : "右侧"}文件列表`}
        aria-controls={`${paneId}-${state.active}`} aria-expanded={!previewWide} onClick={() => setHidePreviewList(value => !value)}>
        <ToolbarIcon name={(state.active === 0) !== previewWide ? "arrowLeft" : "arrowRight"} />
      </button>} />}</div>)}
      <div className="file-browser-splitter" hidden={previewWide} role="separator" data-file-browser-splitter="true"
        onMouseDown={event => event.preventDefault()} aria-label="双栏宽度"
        title={compact && state.ratio === .5
          ? `拖动调整宽度；双击扩大${oppositePane ? "Git 审阅" : quickPreview ? "快速预览" : "左栏"}`
          : "拖动调整双栏宽度；接近中间自动等宽，双击恢复等宽"}
        onDoubleClick={() => setState(current => {
          const listSide = oppositePane?.source ?? (quickPreview ? current.active : undefined);
          const ratio = compact && current.ratio === .5 ? (listSide === 0 ? .25 : .75) : .5;
          return { ...current, ratio };
        })}
        aria-orientation="vertical" tabIndex={0} aria-valuemin={25} aria-valuemax={75} aria-valuenow={Math.round(state.ratio * 100)} onKeyDown={event => {
        if (["Home", "Enter"].includes(event.key)) { event.preventDefault(); setState(current => ({ ...current, ratio: .5 })); }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); const delta = event.key === "ArrowRight" ? .05 : -.05; setState(current => ({ ...current, ratio: Math.max(.25, Math.min(.75, current.ratio + delta)) })); }
      }} onPointerDown={event => { event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
        const x = event.clientX - bounds.left;
        const ratio = Math.abs(x - bounds.width / 2) <= 12 ? .5 : Math.max(.25, Math.min(.75, (x - 2.5) / (bounds.width - 5)));
        setState(current => ({ ...current, ratio }));
      }} onPointerUp={event => event.currentTarget.releasePointerCapture(event.pointerId)} />
    </div>
    <input ref={element => { input.current = element; element?.setAttribute("webkitdirectory", ""); }} type="file" multiple hidden aria-label="选择目录快照" onChange={event => {
      try { addRoot(workspace.addFiles(Array.from(event.target.files ?? [])), pickSide.current, pickRow.current); }
      catch (reason) { setError(String(reason)); }
      event.currentTarget.value = "";
    }} />
    {archive && workspace.zipArchive && active && <FileBrowserToolDialog title="浏览 ZIP" onClose={() => setArchive(undefined)}>
      <Suspense fallback={<p role="status">正在加载 ZIP 浏览…</p>}><FileBrowserArchive archive={archive} port={workspace.zipArchive} /></Suspense>
    </FileBrowserToolDialog>}
    {layoutsOpen && active && <Suspense fallback={null}><FileBrowserNamedWorkspaces allowLibrary={Boolean(LibraryPanel)} current={state} store={workspace.settings}
      onLoad={async (layout, signal) => {
        const allowed = await workspace.roots();
        signal.throwIfAborted();
        workspace.assertActive();
        setRoots(allowed);
        setQuickPreview(false); setSizeScope(null); setLayoutsOpen(false);
        setState(restoreNamedBrowserWorkspace(layout, allowed.map(root => root.id)));
      }} onClose={() => setLayoutsOpen(false)} /></Suspense>}
    {shelfOpen && active && <FileBrowserShelf entries={shelf} targets={[shelfTarget(0), shelfTarget(1)]} workspace={workspace}
      onRemove={id => setShelf(previous => previous.filter(entry => browserShelfId(entry) !== id))}
      onSubmit={submitTransferPlan} onClose={() => setShelfOpen(false)} />}
    {paletteOpen && active && <FileBrowserCommandPalette commands={paletteCommands()} onClose={() => setPaletteOpen(false)} />}
    {sizeScope && active && <FileBrowserToolDialog title="目录大小" onClose={() => setSizeScope(null)}><FileBrowserDirectorySize key={sizeInvalidation} {...sizeScope} provider={provider} cache={sizeCache} /></FileBrowserToolDialog>}
    {shortcutsOpen && active && <FileBrowserShortcuts compact={compact} value={shortcuts} mac={mac} reservations={reservations} restoreFocusRef={shortcutsButton} onClose={() => setShortcutsOpen(false)} onSave={next => saveBrowserShortcuts(workspace.settings, next, mac, workspace.shortcutReservations?.())} />}
    {operation && active && <FileBrowserOperationDialog operation={operation} workspace={workspace} displayPath={compact ? workspace.displayPath : undefined} allowOpenAfterCreate={Boolean(onOpenCreatedFile)} onConfirm={(snapshot, name) => { queue.enqueue(snapshot, name); setOperation(null); setQueueOpen(true); }} onClose={() => setOperation(null)} />}
    {queueOpen && active && <FileBrowserQueueDialog queue={queue} showHistory={workspace.showQueueHistory} onClose={() => { setQueueOpen(false); setListingRevision(value => value + 1); }} />}
    {tool && active && <FileBrowserToolDialog title={tool.kind === "search" ? "目录搜索" : "目录比较"} onClose={() => setTool(null)}>{tool.kind === "search" ? <LocalFileSearch search={workspace.search} embedded roots={roots} showHidden={panes[state.active].showHidden} active={active} initialScope={tool.scope} onClose={() => setTool(null)} onOpen={hit => { setTool(null); void open(hit.rootId, roots.find(root => root.id === hit.rootId)?.name ?? hit.rootId, { id: hit.node, name: hit.node.split("/").pop()!, directory: false, size: 0 }, { from: hit.from, to: hit.to, revision: hit.revision }); }} /> : <FileBrowserComparison directories={tool.directories} names={tool.names} provider={provider}
      copyPlan={workspace.canTransfer() && (transferPort || tool.directories.every(directory => workspace.canWrite(directory.rootId))) ? {
        port: transferPort, sync: workspace.verifiedTransfers,
        roots: tool.directories.map(directory => roots.find(root => root.id === directory.rootId)?.name ?? directory.rootId) as [string, string],
        submit: submitTransferPlan,
      } : undefined} onOpen={(side, node, location) => { const directory = tool.directories[side]; setTool(null); setQuickPreview(false); setState(current => ({ ...current, active: side })); if (node.directory) changePane(side, current => navigateBrowserPane(current, directory.rootId, node.id)); else if (node.link === "directory" && provider.resolveLink) { void provider.resolveLink(directory.rootId, node.id, activity.current?.signal ?? new AbortController().signal).then(target => { if (target.directory && !target.link) changePane(side, current => navigateBrowserPane(current, directory.rootId, target.id)); else void open(directory.rootId, roots.find(root => root.id === directory.rootId)?.name ?? directory.rootId, node, location); }).catch(reason => setError(String(reason))); } else void open(directory.rootId, roots.find(root => root.id === directory.rootId)?.name ?? directory.rootId, node, location); }} />}</FileBrowserToolDialog>}
  </section></FileBrowserDragContext.Provider>;
}
