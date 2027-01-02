import { canOpenTextInEditor } from "../../lib/local-files/browser-preview";
import { createPortal } from "react-dom";
import type { EditorFavorite } from "./editor-favorites";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { FileEntryIcon } from "../../components/FileEntryIcon";
import { NotesContextMenu, type NotesMenuTarget } from "../../components/NotesContextMenu";
import { FileBrowserOperationDialog } from "../../components/FileBrowserOperationDialog";
import { useOpenCreatedBrowserFile } from "../../hooks/useOpenCreatedBrowserFile";
import { FileBrowserQueueDialog } from "../../components/FileBrowserQueueDialog";
import { ParentDirectoryButton } from "../../components/ParentDirectoryButton";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { useLocalFileTree } from "../../hooks/useLocalFileTree";
import { clearMatchingAutoRefreshError } from "../../lib/local-files/auto-refresh-errors";
import { useTransientMessage } from "../../hooks/useTransientMessage";
import { copyToClipboard } from "../../lib/clipboard";
import { isLocalFileReadOnly, isLocalFileTreeReadOnly, setLocalFileReadOnly } from "../../lib/local-files/access";
import type { BrowserOperation } from "../../lib/local-files/browser-operation-contract";
import { browserFullPath } from "../../lib/local-files/browser-preferences";
import { browserLocation, emptyBrowserPane, moveBrowserHistory, navigateBrowserPane, reconcileBrowserPaneMutation, type BrowserPaneState } from "../../lib/local-files/browser-state";
import type { BrowserSettingsStore, BrowserWorkspaceHost } from "../../lib/local-files/browser-workspace-contract";
import { localFileLinkLabel, type FileNode, type FileRoot } from "../../lib/local-files/file-model";
import { directoryPermissionDenied, directoryReadError } from "../../lib/local-files/directory-read-error";
import { isRemoteRoot, workbenchFiles } from "./remote-files";
import { appendLocalFileNodes, extendLocalFilePage, localFileListKey, visibleLocalFileDirectories, type ListedFilePage, type LocalFileListOptions } from "../../lib/local-files/tree";
import { EditorTreeDirectoryPath } from "./EditorTreeDirectoryPath";
import { EditorTreeMoveDialog } from "./EditorTreeMoveDialog";
import { InlineFileRename } from "../../components/InlineFileRename";
import { useInlineFileRename } from "../../hooks/useInlineFileRename";
import { useBrowserFileClipboard } from "../../hooks/useBrowserFileClipboard";

export type TreeLocation = { rootId: string; node: string };
type TreeMenuEntry = { rootId: string; item: FileNode; inlineDirectory?: boolean };
const expandedKey = "editor-tree-expanded";
const extentKey = "editor-tree-extent";
const autoRevealPageLimit = 8;
const noExpandedDirectories = new Set<string>();
const directoryKey = (rootId: string, node: string) => `${rootId}:${node}`;

function readExpanded(settings: BrowserSettingsStore): Set<string> {
  try {
    const stored: unknown = JSON.parse(settings.getItem(expandedKey) ?? "null");
    if (Array.isArray(stored)) return new Set(stored.filter((value): value is string => typeof value === "string").slice(-300));
  } catch { /* The file tree also works with session-only state. */ }
  return new Set();
}

function readExtents(settings: BrowserSettingsStore) {
  const result = new Map<string, number>();
  try {
    const stored: unknown = JSON.parse(settings.getItem(extentKey) ?? "null");
    if (stored && typeof stored === "object") {
      for (const [key, value] of Object.entries(stored).slice(-300)) {
        if (Number.isInteger(value) && value > 0) result.set(key, Math.min(value, 10000));
      }
    }
  } catch { /* Fall back to the first page of each directory. */ }
  return result;
}

function TreeRenameField({ rename }: { rename: ReturnType<typeof useInlineFileRename> }) {
  const slot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const label = slot.current;
    const viewport = label?.closest<HTMLElement>(".workbench-tree-list");
    if (!label || !viewport) return;
    // The original name still sets the scroll extent. Fit the input to the
    // part in view, including when the start of a long name is offscreen.
    const position = () => {
      const box = label.getBoundingClientRect();
      const left = viewport.getBoundingClientRect().left + viewport.clientLeft;
      const end = left + viewport.clientWidth - 5;
      const start = Math.max(left + 5, Math.min(box.left, end - 64));
      label.style.setProperty("--rename-left", `${start - box.left}px`);
      label.style.setProperty("--rename-width", `${Math.max(0, end - start)}px`);
    };
    position();
    const resize = new ResizeObserver(position);
    resize.observe(viewport);
    resize.observe(label);
    viewport.addEventListener("scroll", position, { passive: true });
    return () => { resize.disconnect(); viewport.removeEventListener("scroll", position); };
  }, []);
  return <span ref={slot} className="workbench-tree-rename">
    <span aria-hidden="true">{rename.entry!.item.name}</span>
    <InlineFileRename rename={rename} />
  </span>;
}

export function EditorDirectoryTree({ active, locating, settings, workspace, activeDocument, selection, directoryPath, reveal, browse, favoriteAction, headingActions, directoryFooter, onOpen, onShowBrowser, onTrash }: {
  active: boolean;
  locating: boolean;
  settings: BrowserSettingsStore;
  workspace: BrowserWorkspaceHost;
  activeDocument: string | null;
  selection?: TreeLocation;
  directoryPath?: string;
  headingActions?: HTMLElement | null;
  directoryFooter?(location: TreeLocation, path: string | undefined, revision: number): ReactNode;
  reveal?: TreeLocation & { request: number };
  browse?: TreeLocation & { request: number };
  favoriteAction(item: EditorFavorite): { label: string; run(): void };
  onOpen(rootId: string, node: FileNode, replace?: boolean): Promise<void>;
  onShowBrowser(): void;
  /** May close clean tabs before calling `enqueue`. */
  onTrash?(operation: BrowserOperation, enqueue: () => number): void;
}) {
  const [roots, setRoots] = useState<FileRoot[]>([]);
  const [ready, setReady] = useState(false);
  const [rootRefresh, setRootRefresh] = useState(0);
  const [listingRefresh, setListingRefresh] = useState(0);
  const expandRequest = useRef<AbortController>();
  const [expanding, setExpanding] = useState(false);
  const [expanded, setExpanded] = useState(() => readExpanded(settings));
  const [extents] = useState(() => readExtents(settings));
  const unfilteredPages = useState<Record<string, ListedFilePage>>({});
  const filteredTreePages = useState<Record<string, ListedFilePage>>({});
  const filteredDirectoryPages = useState<Record<string, ListedFilePage>>({});
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [queries, setQueries] = useState({ tree: "", directory: "" });
  const [filters, setFilters] = useState({ tree: "", directory: "" });
  const [directoryFilterOpen, setDirectoryFilterOpen] = useState(false);
  const directoryFilterButton = useRef<HTMLButtonElement>(null);
  const directoryFilterInput = useRef<HTMLInputElement>(null);
  const directoryPathRow = useRef<HTMLDivElement>(null);
  const focusDirectoryPath = useRef(false);
  const [showHidden, setShowHidden] = useState(false);
  const [opening, setOpening] = useState(false);
  const openingRef = useRef(false);
  const [revealTarget, setRevealTarget] = useState<{ path: string; focus: boolean }>();
  const [browsing, setBrowsing] = useState<{ anchor: string; pane: BrowserPaneState }>();
  const [browsedPath, setBrowsedPath] = useState<{ key: string; path: string }>();
  const [menu, setMenu] = useState<{ target: NotesMenuTarget; entry?: TreeMenuEntry; path?: string }>();
  const [operation, setOperation] = useState<BrowserOperation>();
  const [queueOpen, setQueueOpen] = useState(false);
  useOpenCreatedBrowserFile(workspace.queue, async file => {
    await onOpen(file.rootId, file.node);
    setQueueOpen(false);
  }, cause => setError(`文件已创建，无法在 Editor 中打开：${String(cause)}`));
  const { message, showMessage } = useTransientMessage();
  const clipboard = useBrowserFileClipboard(workspace, () => setQueueOpen(true), showMessage);
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const listId = useId();
  const filterId = useId();
  const rows = useRef<HTMLUListElement>(null);
  const treeScroll = useRef({ left: 0, top: 0 });
  const consumedReveal = useRef<number>();
  const consumedBrowse = useRef<number>();
  const rootIds = useMemo(() => new Set(roots.map(root => root.id)), [roots]);
  const currentFile = selection && (!ready || rootIds.has(selection.rootId)) ? selection : undefined;
  const lastSeparator = currentFile?.node.lastIndexOf("/") ?? -1;
  const parentNode = currentFile?.node.slice(0, Math.max(0, lastSeparator)) ?? "";
  const parentKey = currentFile && directoryKey(currentFile.rootId, parentNode);
  const anchor = JSON.stringify([activeDocument, currentFile?.rootId, currentFile?.node]);
  const rootId = currentFile?.rootId;
  const directoryMode = Boolean(browsing);
  const pane = useMemo(() => {
    if (browsing && browsing.anchor !== anchor && rootId)
      return navigateBrowserPane(emptyBrowserPane(), rootId, parentNode);
    return browsing?.pane;
  }, [anchor, browsing, parentNode, rootId]);
  useLayoutEffect(() => {
    if (pane && browsing && browsing.anchor !== anchor)
      setBrowsing(previous => previous === browsing ? { anchor, pane } : previous);
  }, [anchor, browsing, pane]);
  const scopeLocation = pane && browserLocation(pane);
  const browsed = scopeLocation && (!ready || rootIds.has(scopeLocation.rootId)) ? scopeLocation : undefined;
  const browsedKey = browsed && directoryKey(browsed.rootId, browsed.node);
  const mode = directoryMode ? "directory" : "tree";
  const query = queries[mode];
  const filter = filters[mode];
  const rename = useInlineFileRename(workspace.queue, active && locating ? JSON.stringify([mode, browsedKey, filter, showHidden]) : "", entry => {
    const key = CSS.escape(directoryKey(entry.rootId, entry.item.id));
    const row = rows.current?.querySelector<HTMLElement>(`button[data-tree-path="${key}"]`);
    (row ?? rows.current?.closest<HTMLElement>(".workbench-tree-body"))?.focus({ preventScroll: true });
  });
  const scopedFilter = Boolean(browsed && filter);
  const [pages, setPages] = !filter ? unfilteredPages : scopedFilter ? filteredDirectoryPages : filteredTreePages;
  const { options, pending, pendingReads } = useMemo(() => {
    const options: LocalFileListOptions = { sort: "name", showHidden, query: filter, includeLinks: true, filterDirectories: scopedFilter };
    return { options, pending: new Set<string>(), pendingReads: new Map<string, Promise<ListedFilePage>>() };
  }, [filter, scopedFilter, showHidden]);
  const listingKey = localFileListKey(options);
  const directory = browsed ?? (currentFile && { rootId: currentFile.rootId, node: parentNode });
  const directoryName = directory && (directory.node.split("/").pop() || roots.find(root => root.id === directory.rootId)?.name || "当前目录");
  const absoluteDirectoryPath = browsedKey && browsedPath?.key === browsedKey ? browsedPath.path
    : !browsed || browsedKey === parentKey ? directoryPath : undefined;
  const directoryTitle = directory && (absoluteDirectoryPath ?? [roots.find(root => root.id === directory.rootId)?.name, directory.node].filter(Boolean).join("/"));
  const extraDirectory = browsedKey && pages[browsedKey]?.listingKey === listingKey ? browsedKey : undefined;
  const { readPage, reload } = useLocalFileTree({
    directory: workbenchFiles, active, ready, roots, expanded: directoryMode ? noExpandedDirectories : expanded, pages, options, busy: opening, extraDirectory, setPages,
    onError: setError,
    onAutoRefreshRecovered: () => setError(current => clearMatchingAutoRefreshError(current)),
  });
  const readTreePage = useCallback((rootId: string, node: string, offset = 0) => {
    const key = `${listingKey}\0${directoryKey(rootId, node)}\0${offset}`;
    const existing = pendingReads.get(key);
    if (existing) return existing;
    const request = readPage(rootId, node, offset).finally(() => {
      if (pendingReads.get(key) === request) pendingReads.delete(key);
    });
    pendingReads.set(key, request);
    return request;
  }, [listingKey, pendingReads, readPage]);
  useEffect(() => () => expandRequest.current?.abort(), [active, filter, showHidden]);
  const latestPages = useRef(pages);
  latestPages.current = pages;

  useLayoutEffect(() => {
    if (!directoryMode) rows.current?.scrollTo(treeScroll.current);
  }, [directoryMode, active]);
  useLayoutEffect(() => {
    if (!focusDirectoryPath.current) return;
    focusDirectoryPath.current = false;
    directoryPathRow.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [browsedKey]);
  useLayoutEffect(() => {
    if (directoryFilterOpen) directoryFilterInput.current?.focus();
  }, [directoryFilterOpen]);

  useEffect(() => {
    if (!active || !browsed || !browsedKey || browsedKey === parentKey) return;
    let live = true;
    void workbenchFiles.displayPath(browsed.rootId, browsed.node).then(path => {
      if (live) setBrowsedPath({ key: browsedKey, path });
    }).catch(() => { /* The authorized root and relative path remain visible. */ });
    return () => { live = false; };
  }, [active, browsed, browsedKey, parentKey]);

  useEffect(() => { closeMenu(); }, [active, browsedKey, closeMenu, locating]);
  useEffect(() => workspace.subscribeMutations(change => {
    expandRequest.current?.abort();
    setBrowsing(current => {
      if (!current || change.kind === "refresh") return current;
      const location = browserLocation(current.pane);
      let pane = reconcileBrowserPaneMutation(current.pane, change);
      if (change.kind === "trash" && location?.rootId === change.rootId &&
        (location.node === change.node || location.node.startsWith(`${change.node}/`))) {
        pane = navigateBrowserPane(pane, change.rootId, change.node.split("/").slice(0, -1).join("/"));
      }
      return { ...current, pane };
    });
    setFailures({});
    setListingRefresh(value => value + 1);
  }), [workspace]);
  const seenListingRefresh = useRef(0);
  useEffect(() => {
    if (!active || seenListingRefresh.current === listingRefresh) return;
    seenListingRefresh.current = listingRefresh;
    void reload().catch(cause => setError(String(cause)));
  }, [active, listingRefresh, reload]);

  useEffect(() => {
    if (!active) return;
    let live = true, sequence = 0;
    const refreshRoots = () => {
      const request = ++sequence;
      void workbenchFiles.roots().then(value => {
        if (!live || request !== sequence) return;
        setRoots(value.sort((left, right) => left.name.localeCompare(right.name)));
      }, cause => {
        if (live && request === sequence) setError(String(cause));
      }).finally(() => { if (live && request === sequence) setReady(true); });
    };
    refreshRoots();
    window.addEventListener("focus", refreshRoots);
    return () => { live = false; window.removeEventListener("focus", refreshRoots); };
  }, [active, rootRefresh]);

  useEffect(() => {
    try { settings.setItem(expandedKey, JSON.stringify([...expanded].slice(-300))); }
    catch { /* Keep the current layout usable if storage is unavailable. */ }
  }, [expanded, settings]);
  useEffect(() => {
    if (filter) return;
    for (const key of expanded) {
      const page = pages[key];
      if (page?.listingKey === listingKey) extents.set(key, Math.max(extents.get(key) ?? 0, page.nodes.length));
    }
    try { settings.setItem(extentKey, JSON.stringify(Object.fromEntries([...extents].slice(-300)))); }
    catch { /* Page extent is a display preference. */ }
  }, [expanded, extents, filter, listingKey, pages, settings]);
  useEffect(() => {
    const value = query.trim();
    if (filter === value) return;
    const timer = window.setTimeout(() => setFilters(previous => ({ ...previous, [mode]: value })), 160);
    return () => window.clearTimeout(timer);
  }, [filter, mode, query]);

  const fetchPage = useCallback((key: string, offset = 0, restoreExtent = true) => {
    const token = `${listingKey}\0${key}`;
    if (pending.has(token)) return;
    pending.add(token);
    const colon = key.indexOf(":");
    const rootId = key.slice(0, colon), node = key.slice(colon + 1);
    const restorePageExtent = async () => {
      const page = await readTreePage(rootId, node, offset);
      if (offset || filter || !restoreExtent) return page;
      const count = extents.get(key) ?? 0;
      return extendLocalFilePage(page, cursor => readTreePage(rootId, node, cursor), current => current.nodes.length < count);
    };
    void restorePageExtent().then(page => {
      setFailures(previous => {
        if (!(token in previous)) return previous;
        const next = { ...previous };
        delete next[token];
        return next;
      });
      setPages(previous => {
        const before = previous[key];
        if (restoreExtent && offset === 0 && before?.listingKey === page.listingKey && before.nodes.length >= page.nodes.length) return previous;
        if (offset > 0 && (before?.listingKey !== page.listingKey || before.next !== offset)) return previous;
        return { ...previous, [key]: offset ? { ...page, nodes: appendLocalFileNodes(before!.nodes, page.nodes) } : page };
      });
    }).catch(cause => {
      if (!(cause instanceof DOMException && cause.name === "AbortError")) setFailures(previous => ({ ...previous, [token]: directoryReadError(cause) }));
    }).finally(() => pending.delete(token));
  }, [extents, filter, listingKey, pending, readTreePage, setPages]);

  useEffect(() => {
    if (!active || !ready) return;
    if (directoryMode) {
      if (browsedKey && pages[browsedKey]?.listingKey !== listingKey && !failures[`${listingKey}\0${browsedKey}`]) fetchPage(browsedKey, 0, false);
      return;
    }
    for (const key of visibleLocalFileDirectories(expanded, pages, rootIds, showHidden)) {
      if (pages[key]?.listingKey !== listingKey && !failures[`${listingKey}\0${key}`]) fetchPage(key);
    }
  }, [active, browsedKey, directoryMode, expanded, failures, fetchPage, listingKey, pages, ready, rootIds, showHidden]);

  const selectedRoot = selection?.rootId;
  const selectedNode = selection?.node;
  const locationRoot = reveal && consumedReveal.current !== reveal.request ? reveal.rootId : selectedRoot;
  const locationAuthorized = locationRoot !== undefined && rootIds.has(locationRoot);
  useEffect(() => {
    if (!active || !locating || !ready) return;
    const explicit = reveal && consumedReveal.current !== reveal.request ? reveal : undefined;
    const rootId = explicit?.rootId ?? selectedRoot;
    const node = explicit?.node ?? selectedNode;
    if (!rootId || !node) return;
    if (!locationAuthorized) {
      if (explicit) {
        consumedReveal.current = explicit.request;
        setError("此文件的目录授权已失效。");
      }
      return;
    }
    const targetParent = node.slice(0, Math.max(0, node.lastIndexOf("/")));
    if (explicit) {
      if (directoryMode && directoryKey(rootId, targetParent) !== browsedKey) {
        setBrowsing(previous => previous && { anchor, pane: navigateBrowserPane(previous.pane, rootId, targetParent) });
        return;
      }
      if (query || filter) {
        setQueries(previous => ({ ...previous, [mode]: "" }));
        setFilters(previous => ({ ...previous, [mode]: "" }));
        return;
      }
    } else if ((directoryMode && directoryKey(rootId, targetParent) !== browsedKey) || query || filter) return;
    let live = true;
    let remaining = explicit ? Infinity : autoRevealPageLimit;
    const parts = node.split("/");
    const directories = directoryMode ? [targetParent] : parts.map((_, index) => parts.slice(0, index).join("/"));
    const locate = async () => {
      const loaded: Record<string, ListedFilePage> = {};
      let closest = directoryKey(rootId, "");
      try {
        for (const [index, directory] of directories.entries()) {
          if (!live) return;
          const target = directoryMode ? node : parts.slice(0, index + 1).join("/");
          if (!showHidden && !explicit && parts[index].startsWith(".")) break;
          const key = directoryKey(rootId, directory);
          const cached = latestPages.current[key];
          let page = cached?.listingKey === listingKey ? cached : undefined;
          const contains = (page: ListedFilePage) => page.nodes.some(item => item.id === target);
          if (!page || (explicit && page.next === null && !contains(page))) {
            if (remaining-- <= 0) break;
            page = await readTreePage(rootId, directory);
          }
          page = await extendLocalFilePage(page, offset => {
            remaining--;
            return readTreePage(rootId, directory, offset);
          }, current => live && remaining > 0 && !contains(current));
          if (!live) return;
          loaded[key] = page;
          if (!contains(page)) {
            if (!explicit) break;
            if (!showHidden) { setShowHidden(true); return; }
            throw new Error("此文件已移动，或无法在文件树中定位。");
          }
          closest = directoryKey(rootId, target);
        }
        if (explicit) {
          consumedReveal.current = explicit.request;
          setError("");
        }
        setPages(previous => {
          const next = { ...previous };
          for (const [key, page] of Object.entries(loaded)) {
            const before = previous[key];
            if (before?.listingKey !== page.listingKey || before.nodes.length < page.nodes.length || (explicit && page.next === null)) next[key] = page;
          }
          return next;
        });
        if (!directoryMode) setExpanded(previous => Object.keys(loaded).every(key => previous.has(key)) ? previous : new Set([...previous, ...Object.keys(loaded)]));
        setRevealTarget({ path: closest, focus: Boolean(explicit) });
      } catch (cause) {
        if (!live || !explicit || (cause instanceof DOMException && cause.name === "AbortError")) return;
        consumedReveal.current = explicit.request;
        setError(String(cause));
      }
    };
    // Coalesce rapid tab switches before requesting any directory pages.
    const timer = explicit ? undefined : window.setTimeout(() => void locate(), 120);
    if (explicit) void locate();
    return () => { live = false; window.clearTimeout(timer); };
  }, [active, locating, anchor, browsedKey, directoryMode, filter, listingKey, locationAuthorized, mode, query, ready, readTreePage, reveal, selectedNode, selectedRoot, setPages, showHidden]);

  useLayoutEffect(() => {
    const list = rows.current;
    if (!active || !locating || !revealTarget || !list) return;
    const row = Array.from(list.querySelectorAll<HTMLButtonElement>("button[data-tree-path]"))
      .find(button => button.dataset.treePath === revealTarget.path);
    setRevealTarget(undefined);
    if (!row) return;
    const viewport = list.getBoundingClientRect();
    const bottom = viewport.top + list.clientHeight;
    const position = row.getBoundingClientRect();
    if (position.top < viewport.top) list.scrollTop += position.top - viewport.top;
    else if (position.bottom > bottom) list.scrollTop += position.bottom - bottom;
    if (!directoryMode) treeScroll.current = { left: list.scrollLeft, top: list.scrollTop };
    if (revealTarget.focus) row.focus({ preventScroll: true });
  }, [active, directoryMode, locating, revealTarget]);

  const setVisibleExpansion = (next: Set<string>) => {
    expandRequest.current?.abort();
    setRevealTarget(undefined);
    setExpanded(next);
  };
  const expandAll = async () => {
    if (expandRequest.current && !expandRequest.current.signal.aborted) {
      expandRequest.current.abort();
      return;
    }
    const operation = new AbortController();
    expandRequest.current = operation;
    setExpanding(true);
    setError("");
    const visited: Record<string, ListedFilePage> = {};
    const attempted = new Set<string>();
    const failed: Record<string, string> = {};
    const opened = new Set<string>();
    const queue = roots.map(root => ({ rootId: root.id, node: "" }));
    // Avoid scanning an unbounded filesystem from a single toolbar action.
    let remainingPages = 300;
    const read = (rootId: string, node: string, offset: number) => {
      operation.signal.throwIfAborted();
      remainingPages--;
      return readTreePage(rootId, node, offset);
    };
    try {
      for (let index = 0; index < queue.length && remainingPages > 0; index++) {
        const { rootId, node } = queue[index];
        const key = directoryKey(rootId, node);
        const token = `${listingKey}\0${key}`;
        attempted.add(token);
        opened.add(key);
        let offset: number | null = 0;
        let nodes: FileNode[] = [];
        while (offset !== null && remainingPages > 0) {
          const cursor: number = offset;
          let page: ListedFilePage;
          try {
            page = await read(rootId, node, cursor).catch(cause => {
              // A privacy prompt can resolve between the first request and its retry.
              if (!remainingPages || !directoryPermissionDenied(cause)) throw cause;
              return read(rootId, node, cursor);
            });
          } catch (cause) {
            if (operation.signal.aborted || (cause instanceof DOMException && cause.name === "AbortError")) return;
            failed[token] = directoryReadError(cause);
            break;
          }
          operation.signal.throwIfAborted();
          nodes = appendLocalFileNodes(nodes, page.nodes);
          visited[key] = { ...page, nodes };
          offset = page.next;
        }
        for (const child of nodes) if (child.directory && !child.link) queue.push({ rootId, node: child.id });
      }
      setPages(current => {
        const next = { ...current, ...visited };
        for (const key of opened) {
          const previous = current[key];
          if (failed[`${listingKey}\0${key}`] && previous?.listingKey === listingKey &&
              (!visited[key] || previous.nodes.length > visited[key].nodes.length)) next[key] = previous;
        }
        return next;
      });
      setFailures(previous => ({ ...Object.fromEntries(Object.entries(previous).filter(([key]) => !attempted.has(key))), ...failed }));
      setExpanded(opened);
      if (!remainingPages) showMessage("已展开可读取的目录，可继续逐个展开其余目录。");
    } catch (cause) {
      if (!operation.signal.aborted) setError(String(cause));
    } finally {
      if (expandRequest.current === operation) {
        expandRequest.current = undefined;
        setExpanding(false);
      }
    }
  };
  const collapseOthers = () => {
    const path = (browsed ?? directory)?.node;
    const rootId = (browsed ?? directory)?.rootId;
    if (rootId && path !== undefined) {
      const segments = path ? path.split("/") : [];
      setVisibleExpansion(new Set(["", ...segments.map((_, index) => segments.slice(0, index + 1).join("/"))].map(node => directoryKey(rootId, node))));
    }
  };
  const toggle = (key: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const expandResolvedDirectory = (nextRootId: string, node: string) => {
    const parts = node ? node.split("/") : [];
    setExpanded(previous => {
      const next = new Set(previous);
      next.add(directoryKey(nextRootId, ""));
      for (let index = 0; index < parts.length; index++)
        next.add(directoryKey(nextRootId, parts.slice(0, index + 1).join("/")));
      return next;
    });
  };
  const open = async (rootId: string, node: FileNode, mode: "open" | "replace" | "newWindow") => {
    if (openingRef.current || (node.link && node.link !== "file" && node.link !== "directory")) return;
    openingRef.current = true;
    setOpening(true);
    setError("");
    try {
      if (node.link === "directory") {
        const target = await workbenchFiles.resolveLink(rootId, node.id);
        if (target.directory && !target.link) {
          if (browsed) browseDirectory(rootId, target.id);
          else expandResolvedDirectory(rootId, target.id);
          return;
        }
        if (mode === "newWindow") await workspace.openInNewEditor?.(rootId, target);
        else await onOpen(rootId, target, mode === "replace");
        return;
      }
      if (mode === "newWindow") await workspace.openInNewEditor?.(rootId, node);
      else await onOpen(rootId, node, mode === "replace");
    }
    catch (cause) { setError(`无法打开：${String(cause)}`); }
    finally { openingRef.current = false; setOpening(false); }
  };

  const browseDirectory = useCallback((rootId: string, node: string) => {
    expandRequest.current?.abort();
    setBrowsing(current => {
      return { anchor, pane: navigateBrowserPane(current?.pane ?? emptyBrowserPane(), rootId, node) };
    });
    const suffix = `\0${directoryKey(rootId, node)}`;
    setFailures(previous => {
      const tokens = Object.keys(previous).filter(token => token.endsWith(suffix));
      if (!tokens.length) return previous;
      const next = { ...previous };
      for (const token of tokens) delete next[token];
      return next;
    });
  }, [anchor]);
  useLayoutEffect(() => {
    if (!active || !browse || consumedBrowse.current === browse.request) return;
    consumedBrowse.current = browse.request;
    if (ready && !rootIds.has(browse.rootId)) setRootRefresh(value => value + 1);
    browseDirectory(browse.rootId, browse.node);
  }, [active, browse, browseDirectory, ready, rootIds]);
  const moveDirectoryHistory = (direction: -1 | 1) => setBrowsing(current => {
    if (!current || current.anchor !== anchor) return current;
    return { ...current, pane: moveBrowserHistory(current.pane, direction) };
  });
  const navigateDirectoryPath = async ({ rootId, node }: TreeLocation, signal: AbortSignal) => {
    const key = directoryKey(rootId, node);
    const page = { ...await workbenchFiles.list(rootId, node, 0, options), listingKey };
    signal.throwIfAborted();
    setPages(previous => {
      const cached = previous[key];
      if (cached?.listingKey === page.listingKey && cached.nodes.length > page.nodes.length) return previous;
      return { ...previous, [key]: page };
    });
    focusDirectoryPath.current = key !== browsedKey;
    browseDirectory(rootId, node);
  };

  const refreshTree = () => {
    expandRequest.current?.abort();
    setError("");
    setFailures({});
    setRootRefresh(value => value + 1);
    if (browsedKey && !extraDirectory) fetchPage(browsedKey, 0, false);
    void reload().catch(cause => setError(String(cause)));
  };
  const changeQuery = (value: string) => setQueries(previous => ({ ...previous, [mode]: value }));
  const copy = (value: string, label: string) => {
    void copyToClipboard(value, { reportFailure: true }).then(() => showMessage(`已复制${label}`)).catch(cause => showMessage(`复制失败：${String(cause)}`));
  };
  const openMenu = (trigger: HTMLElement, entry?: TreeMenuEntry, point?: { x: number; y: number }) => {
    const selected = window.getSelection();
    const tree = trigger.closest(".workbench-tree-panel");
    if (tree && selected?.anchorNode && selected.focusNode && tree.contains(selected.anchorNode) && tree.contains(selected.focusNode)) {
      selected.removeAllRanges();
    }
    const bounds = trigger.getBoundingClientRect();
    const title = entry?.item.name ?? "文件树";
    const target = { id: entry ? directoryKey(entry.rootId, entry.item.id) : "tree", title, x: point?.x ?? bounds.left, y: point?.y ?? bounds.bottom, trigger };
    setMenu({ target, entry });
    if (!entry) return;
    const { rootId, item } = entry;
    const pathNode = item.directory ? item.id : item.id.slice(0, Math.max(0, item.id.lastIndexOf("/")));
    void workbenchFiles.displayPath(rootId, pathNode).then(directoryPath => {
      const path = item.directory ? directoryPath : browserFullPath(directoryPath, item.name);
      setMenu(previous => previous?.target === target ? { ...previous, path } : previous);
    }).catch(() => { if (trigger.isConnected) showMessage("无法读取完整路径"); });
  };
  const canRenameEntry = ({ rootId, item }: TreeMenuEntry) => Boolean(item.id && !item.link && workspace.canWrite(rootId) && !isLocalFileTreeReadOnly(rootId, item.id));
  const beginRename = (entry: TreeMenuEntry) => canRenameEntry(entry)
    && rename.start(entry.rootId, roots.find(root => root.id === entry.rootId)?.name ?? entry.rootId, entry.item);
  const slowRename = (event: MouseEvent, entry: TreeMenuEntry) =>
    rename.scheduleRename(event, directoryKey(entry.rootId, entry.item.id), canRenameEntry(entry) ? () => beginRename(entry) : undefined);
  const editingRow = (entry: TreeMenuEntry, icons: React.ReactNode) =>
    rename.entry?.rootId === entry.rootId && rename.entry.item.id === entry.item.id
      ? <div className={`workbench-tree-row${entry.item.directory ? "" : " workbench-tree-file"}`}>{icons}<TreeRenameField rename={rename} /></div>
      : null;
  const clipboardDirectory = (rootId: string, parent: string) => {
    const root = roots.find(root => root.id === rootId);
    return root && !root.remoteHost ? { rootId, rootName: root.name, parent } : null;
  };
  const parentOf = (node: string) => node.slice(0, Math.max(0, node.lastIndexOf("/")));
  const clipboardSource = ({ rootId, item }: TreeMenuEntry) => {
    const parent = clipboardDirectory(rootId, parentOf(item.id));
    return parent && item.id && !item.link ? { ...parent, nodes: [item.id] } : null;
  };
  const clipboardTarget = ({ rootId, item }: TreeMenuEntry) =>
    clipboardDirectory(rootId, item.directory && !item.link ? item.id : parentOf(item.id));
  const currentClipboardTarget = directory ? clipboardDirectory(directory.rootId, directory.node) : null;
  const rowMenu = (entry: TreeMenuEntry) => {
    const clipboardEvent = (event: ClipboardEvent<HTMLButtonElement>) => clipboard.keys(event, clipboardSource(entry), clipboardTarget(entry));
    return {
      "data-file-cut": clipboard.isCut(entry.rootId, entry.item.id) || undefined,
      onCopy: clipboardEvent,
      onCut: clipboardEvent,
      onPaste: clipboardEvent,
      onPointerDown: rename.pointerDown,
      onContextMenu: (event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        openMenu(event.currentTarget, entry, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined);
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.getModifierState("AltGraph")) return;
        if (clipboard.enabled && (event.ctrlKey || event.metaKey) && clipboard.keys(event, clipboardSource(entry), clipboardTarget(entry))) return;
        if (event.key === "F2" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          if (beginRename(entry)) { event.preventDefault(); event.stopPropagation(); }
          return;
        }
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        event.stopPropagation();
        openMenu(event.currentTarget, entry);
      },
    };
  };

  const renderDirectory = (rootId: string, node: string, name: string) => {
    const key = directoryKey(rootId, node);
    const isOpen = expanded.has(key);
    const entry = { rootId, item: { id: node, name, directory: true, size: 0 }, inlineDirectory: true };
    const icons = <><ToolbarIcon name={isOpen ? "chevronDown" : "chevronRight"} />{!node && isRemoteRoot(rootId) ? <ToolbarIcon name="remoteConnection" /> : <FileEntryIcon item={entry.item} />}</>;
    return <li key={key}>
      {editingRow(entry, icons) ?? <button type="button" className="workbench-tree-row" data-tree-path={key} data-remote={isRemoteRoot(rootId) || undefined} aria-expanded={isOpen} title={node || name} onClick={event => {
        // Every click toggles a directory; renaming stays on F2 and the menu.
        // Still record the click so it breaks a pending slow rename elsewhere.
        rename.scheduleRename(event, key);
        rename.cancel(); toggle(key);
      }} {...rowMenu(entry)}>
        {icons}<span>{name}</span>
      </button>}
      {isOpen && <ul>{renderEntries(rootId, node)}</ul>}
    </li>;
  };
  const renderEntries = (rootId: string, node: string, scoped = false) => {
    const key = directoryKey(rootId, node);
    const page = pages[key]?.listingKey === listingKey ? pages[key] : undefined;
    const failure = failures[`${listingKey}\0${key}`];
    return <>
      {scoped && node && <li>
        <ParentDirectoryButton className="workbench-tree-row" onUp={() => browseDirectory(rootId, node.slice(0, Math.max(0, node.lastIndexOf("/"))))} />
      </li>}
      {page?.nodes.map(child => {
        const entry = { rootId, item: child };
        const path = directoryKey(rootId, child.id);
        const icon = <FileEntryIcon item={child} />;
        if (child.directory && !child.link) {
          if (!scoped) return renderDirectory(rootId, child.id, child.name);
          return <li key={child.id}>
            {editingRow(entry, icon) ?? <button type="button" className="workbench-tree-row" data-tree-path={path} data-remote={isRemoteRoot(rootId) || undefined} title={child.id} onClick={() => browseDirectory(rootId, child.id)}
              {...rowMenu(entry)}>
              {icon}<span>{child.name}</span>
            </button>}
          </li>;
        }
        return <li key={child.id}>
          {editingRow(entry, icon) ?? <button type="button" className="workbench-tree-row workbench-tree-file" data-tree-path={path} data-remote={isRemoteRoot(rootId) || undefined}
            aria-current={selection?.rootId === rootId && selection.node === child.id ? "true" : undefined}
            title={child.link ? `${child.id} · ${localFileLinkLabel[child.link]}` : child.id}
            aria-disabled={child.link && child.link !== "file" && child.link !== "directory" ? true : undefined}
            onClick={event => {
              if (slowRename(event, entry)) return;
              rename.cancel();
              const replace = event.button === 0 && event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;
              void open(rootId, child, replace ? "replace" : "open");
            }}
            {...rowMenu(entry)}>
            {icon}<span data-file-rename-name>{child.name}</span>
          </button>}
        </li>;
      })}
      {failure && <li className="workbench-tree-note"><p role="status">{failure}</p>
        <button type="button" onClick={() => fetchPage(key, page?.next ?? 0, false)}>重试读取目录</button></li>}
      {!failure && page?.next != null && <li><button type="button" className="workbench-tree-row" onClick={() => fetchPage(key, page.next!)}>加载更多</button></li>}
      {!page && !failure && <li className="workbench-tree-note" role="status">正在读取…</li>}
      {page && !page.nodes.length && !failure && <li className="workbench-tree-note">没有匹配项</li>}
    </>;
  };

  const entry = menu?.entry;
  const locked = entry && isLocalFileReadOnly(entry.rootId, entry.item.id);
  const writable = entry && workspace.canWrite(entry.rootId) && !locked && !entry.item.link;
  const canRelocate = writable && entry && !isLocalFileTreeReadOnly(entry.rootId, entry.item.id);
  const startOperation = (kind: BrowserOperation["kind"], { rootId, item }: TreeMenuEntry) => {
    const rootName = roots.find(root => root.id === rootId)?.name ?? rootId;
    const creating = kind === "directory" || kind === "file";
    const parent = creating ? item.id : item.id.split("/").slice(0, -1).join("/");
    setOperation({ kind, parent, rootId, rootName, nodes: creating ? [] : [item.id], targetRootId: rootId, targetRootName: rootName, targetParent: parent });
  };
  const confirmOperation = (operation: BrowserOperation, name: string) => {
    const enqueue = () => {
      const id = workspace.queue.enqueue(operation, name);
      setQueueOpen(true);
      setRootRefresh(current => current + 1);
      return id;
    };
    if (operation.kind === "trash" && onTrash) onTrash(operation, enqueue);
    else enqueue();
    setOperation(undefined);
  };
  const menuKey = entry && directoryKey(entry.rootId, entry.item.id);
  const directoryAction = directoryMode ? "返回完整文件树" : "浏览此目录";
  const clipboardBackgroundEvent = (event: ClipboardEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget || event.target === rows.current) clipboard.keys(event, null, currentClipboardTarget);
  };
  return <div className="workbench-tree-body" tabIndex={-1}
    onCopy={clipboardBackgroundEvent} onCut={clipboardBackgroundEvent} onPaste={clipboardBackgroundEvent}
    onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && (event.target === event.currentTarget || event.target === rows.current))
        clipboard.keys(event, null, currentClipboardTarget);
    }} onMouseDown={event => {
    if ((event.button === 2 || (event.button === 0 && event.ctrlKey && /Mac/.test(navigator.platform))) && event.target instanceof Element &&
      !event.target.closest("input, textarea")) event.preventDefault();
  }} onContextMenu={event => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    const trigger = event.target instanceof HTMLElement && event.target.closest<HTMLElement>("button, input");
    openMenu(trigger || event.currentTarget, undefined, { x: event.clientX, y: event.clientY });
  }}>
    {headingActions && createPortal(<>
      <button type="button" className="btn-icon" aria-label={expanding ? "停止展开目录" : !directoryMode && expanded.size ? "折叠所有目录" : "展开所有目录"}
        title={expanding ? "停止展开目录" : !directoryMode && expanded.size ? "折叠所有目录" : "展开所有目录"} disabled={!roots.length || directoryMode}
        onClick={() => { if (!expanding && expanded.size) setVisibleExpansion(new Set()); else void expandAll(); }}>
        <ToolbarIcon name={expanding ? "stop" : !directoryMode && expanded.size ? "folderCollapse" : "folderExpand"} />
      </button>
      <button type="button" className="btn-icon" aria-label="折叠其它目录" title="折叠其它目录，保留当前路径" disabled={!directory || directoryMode}
        onClick={collapseOthers}><ToolbarIcon name="folderKeep" /></button>
    </>, headingActions)}
    <div className="workbench-tree-toolbar" role="group" aria-label="文件树导航" data-directory-scope={directoryMode || undefined}>
      {(!directoryMode || (browsed && directoryFilterOpen)) && <input ref={browsed ? directoryFilterInput : undefined} id={browsed ? filterId : undefined}
        type="search" aria-label={browsed ? "过滤此目录" : "过滤文件树名称"} placeholder={browsed ? "过滤此目录" : "过滤文件树"}
        value={query} onChange={event => changeQuery(event.target.value)} onKeyDown={event => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || (!browsed && !query)) return;
          event.preventDefault();
          event.stopPropagation();
          changeQuery("");
          if (browsed) { setDirectoryFilterOpen(false); directoryFilterButton.current?.focus({ preventScroll: true }); }
        }} />}
      {browsed && <button ref={directoryFilterButton} type="button" className="btn-icon workbench-tree-filter-button"
        aria-label="过滤此目录" title={query ? `过滤此目录：${query}` : "过滤此目录"} aria-expanded={directoryFilterOpen}
        aria-controls={directoryFilterOpen ? filterId : undefined} aria-pressed={Boolean(query)}
        onClick={() => setDirectoryFilterOpen(open => !open)}><ToolbarIcon name="filter" /></button>}
      <button type="button" className="btn-icon" aria-label="刷新文件树" title="刷新文件树" onClick={refreshTree}><ToolbarIcon name="refresh" /></button>
      {browsed && pane && <>
        <button type="button" className="btn-icon" aria-label="后退目录" title="后退目录"
          disabled={pane.index <= 0} onClick={() => moveDirectoryHistory(-1)}><ToolbarIcon name="chevronLeft" /></button>
        <button type="button" className="btn-icon" aria-label="前进目录" title="前进目录"
          disabled={pane.index >= pane.history.length - 1} onClick={() => moveDirectoryHistory(1)}><ToolbarIcon name="chevronRight" /></button>
      </>}
      <button type="button" className="btn-icon workbench-tree-scope" aria-label={directoryAction}
        aria-pressed={directoryMode} aria-controls={listId}
        title={directoryTitle ? `${directoryAction}\n${directoryTitle}` : directoryMode ? directoryAction : "打开文件后可浏览其所在目录"}
        disabled={!directoryMode && (!directory || !rootIds.has(directory.rootId))}
        onClick={() => { if (directoryMode) setBrowsing(undefined); else if (directory) browseDirectory(directory.rootId, directory.node); }}
        {...(directory && directoryTitle ? rowMenu({ rootId: directory.rootId, item: { id: directory.node, name: directory.node.slice(directory.node.lastIndexOf("/") + 1) || directoryTitle, directory: true, size: 0 } }) : {})}>
        <ToolbarIcon name={directoryMode ? "treeReturn" : "folderScope"} />
      </button>
    </div>
    {browsed && directoryName && active && locating && <div ref={directoryPathRow}>
      <EditorTreeDirectoryPath key={browsedKey} directory={browsed} name={directoryName} path={absoluteDirectoryPath}
        roots={roots} navigate={navigateDirectoryPath} homeDirectory={workspace.homeDirectory} />
    </div>}
    {error && <p className="workbench-tree-note" role="status">{error}</p>}
    {ready && !roots.length && <div className="workbench-tree-note workbench-tree-empty">
      <p>在文件浏览中授权目录后即可查看。</p>
      <button type="button" onClick={onShowBrowser}>打开文件浏览</button>
    </div>}
    {directoryMode ? <ul key={browsedKey} id={listId} ref={rows} className="workbench-tree-list" aria-label="此目录内容" tabIndex={clipboard.enabled ? 0 : undefined}>
      {browsed ? renderEntries(browsed.rootId, browsed.node, true) : <li className="workbench-tree-note">当前没有可浏览的授权目录。</li>}
    </ul> : <ul key="tree" id={listId} ref={rows} className="workbench-tree-list" aria-label="已授权目录" tabIndex={clipboard.enabled ? 0 : undefined} onScroll={event => {
      const { scrollLeft, scrollTop } = event.currentTarget;
      treeScroll.current = { left: scrollLeft, top: scrollTop };
    }}>
      {roots.map(root => renderDirectory(root.id, "", root.name))}
    </ul>}
    {message && <p role="status" className="workbench-tree-note">{message}</p>}
    {rename.entry?.error && <p id={rename.errorId} role="alert" className="workbench-tree-note">{rename.entry.error}</p>}
    {browsed && active && locating && directoryFooter?.(browsed, absoluteDirectoryPath, rootRefresh)}
    {operation && (operation.kind === "move"
      ? <EditorTreeMoveDialog operation={operation} roots={roots} workspace={workspace} onConfirm={confirmOperation} onClose={() => setOperation(undefined)} />
      : <FileBrowserOperationDialog operation={operation} workspace={workspace} allowOpenAfterCreate onConfirm={confirmOperation} onClose={() => setOperation(undefined)} requireClosed trashNotice={onTrash ? "确认后会自动关闭当前窗口中没有未保存修改的相关标签。存在未保存修改、恢复草稿或其他窗口打开的相关文件时，请先处理。" : undefined} />)}
    {queueOpen && <FileBrowserQueueDialog queue={workspace.queue} showHistory={workspace.showQueueHistory} onClose={() => setQueueOpen(false)} />}
    {menu && active && locating && <NotesContextMenu label="文件树菜单" target={menu.target} close={closeMenu} actions={entry ? [
      ...(entry.item.directory ? [
        ...(entry.inlineDirectory && menuKey ? [{ label: expanded.has(menuKey) ? "折叠目录" : "展开目录", run: () => toggle(menuKey) }] : []),
        { label: "浏览此目录", run: () => browseDirectory(entry.rootId, entry.item.id) },
        { label: "新建目录", separator: true, disabled: !writable, run: () => startOperation("directory", entry) },
        { label: "新建文件", disabled: !writable, run: () => startOperation("file", entry) },
        { label: locked ? "取消只读" : "设置为只读", run: () => {
          setLocalFileReadOnly(entry.rootId, entry.item.id, !locked);
          showMessage(isLocalFileReadOnly(entry.rootId, entry.item.id) !== locked ? (locked ? "已取消目录只读" : "已设为目录只读") : "无法保存目录只读设置");
        } },
      ] : [
        { label: "复制文件名", run: () => copy(entry.item.name, "文件名") },
      ]),
      { label: "复制完整路径", disabled: !menu.path, run: () => { if (menu.path) copy(menu.path, "完整路径"); } },
      ...(workspace.openInNewEditor && canOpenTextInEditor(entry.item) ? [
        { label: "在新编辑器窗口打开", separator: true, run: () => { void open(entry.rootId, entry.item, "newWindow"); } },
      ] : []),
      ...(!entry.item.link || entry.item.link === "file" ? [favoriteAction({
        rootId: entry.rootId, node: entry.item.id, directory: entry.item.directory,
        rootLabel: roots.find(root => root.id === entry.rootId)?.name,
        link: entry.item.link === "file" ? true : undefined,
      })] : []),
      ...clipboard.actions(clipboardSource(entry), clipboardTarget(entry), entry.item.directory && !entry.item.link ? "粘贴到此目录" : "粘贴", menu.target.trigger),
      ...(entry.item.id ? [
        { label: "重命名", separator: true, disabled: !canRenameEntry(entry), run: () => beginRename(entry) },
        ...(!entry.item.directory ? [{ label: "移动到…", disabled: !canRelocate || !workspace.canTransfer(), run: () => startOperation("move", entry) }] : []),
        { label: entry.item.directory ? "删除本目录及所有子文件" : "删除", danger: true, disabled: !canRelocate || !workspace.canTrash(), run: () => startOperation("trash", entry) },
      ] : []),
    ] : [
      { label: "刷新文件树", run: refreshTree },
      ...clipboard.pasteAction(currentClipboardTarget, "粘贴", menu.target.trigger),
      { label: "显示隐藏项", checked: showHidden, run: () => setShowHidden(value => !value) },
      ...(query ? [{ label: "清除过滤", run: () => changeQuery("") }] : []),
      { label: "查看文件操作队列", run: () => setQueueOpen(true) },
      { label: "打开文件浏览", run: onShowBrowser, separator: true },
    ]} />}
  </div>;
}
