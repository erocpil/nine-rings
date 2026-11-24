import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FileEntryIcon } from "../../components/FileEntryIcon";
import { ParentDirectoryButton } from "../../components/ParentDirectoryButton";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { useLocalFileTree } from "../../hooks/useLocalFileTree";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";
import { localFileLinkLabel, type FileNode, type FileRoot } from "../../lib/local-files/file-model";
import { localFileService } from "../../lib/local-files/service";
import { appendLocalFileNodes, localFileListKey, visibleLocalFileDirectories, type ListedFilePage, type LocalFileListOptions } from "../../lib/local-files/tree";

export type TreeLocation = { rootId: string; node: string };
const expandedKey = "editor-tree-expanded";
const extentKey = "editor-tree-extent";
const autoRevealPageLimit = 8;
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

export function EditorDirectoryTree({ active, locating, settings, selection, directoryPath, reveal, onOpen, onShowBrowser }: {
  active: boolean;
  locating: boolean;
  settings: BrowserSettingsStore;
  selection?: TreeLocation;
  directoryPath?: string;
  reveal?: TreeLocation & { request: number };
  onOpen(rootId: string, node: FileNode): Promise<void>;
  onShowBrowser(): void;
}) {
  const [roots, setRoots] = useState<FileRoot[]>([]);
  const [ready, setReady] = useState(false);
  const [rootRefresh, setRootRefresh] = useState(0);
  const [expanded, setExpanded] = useState(() => readExpanded(settings));
  const [extents] = useState(() => readExtents(settings));
  const [pages, setPages] = useState<Record<string, ListedFilePage>>({});
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [opening, setOpening] = useState(false);
  const openingRef = useRef(false);
  const [revealTarget, setRevealTarget] = useState<{ path: string; focus: boolean }>();
  const [browsing, setBrowsing] = useState<{ parent: string; node: string }>();
  const browseListId = useId();
  const rows = useRef<HTMLUListElement>(null);
  const treeScroll = useRef({ left: 0, top: 0 });
  const pending = useRef(new Set<string>());
  const pendingReads = useRef(new Map<string, Promise<ListedFilePage>>());
  const consumedReveal = useRef<number>();
  const options = useMemo<LocalFileListOptions>(() => ({ sort: "name", showHidden, query: filter, includeLinks: true }), [filter, showHidden]);
  const listingKey = localFileListKey(options);
  const rootIds = useMemo(() => new Set(roots.map(root => root.id)), [roots]);
  const currentFile = selection && (!ready || rootIds.has(selection.rootId)) ? selection : undefined;
  const lastSeparator = currentFile?.node.lastIndexOf("/") ?? -1;
  const currentName = currentFile?.node.slice(lastSeparator + 1);
  const parentNode = currentFile?.node.slice(0, Math.max(0, lastSeparator)) ?? "";
  const currentRootName = roots.find(root => root.id === currentFile?.rootId)?.name;
  const currentDirectory = directoryPath ?? [currentRootName, parentNode].filter(Boolean).join("/");
  const parentKey = currentFile && directoryKey(currentFile.rootId, parentNode);
  const browsedNode = browsing && browsing.parent === parentKey ? browsing.node : undefined;
  const browsedKey = currentFile && browsedNode !== undefined ? directoryKey(currentFile.rootId, browsedNode) : undefined;
  const extraDirectory = browsedKey && pages[browsedKey]?.listingKey === listingKey ? browsedKey : undefined;
  const { readPage, reload } = useLocalFileTree({ active, ready, roots, expanded, pages, options, busy: opening, extraDirectory, setPages, onError: setError });
  const readTreePage = useCallback((rootId: string, node: string, offset = 0) => {
    const key = `${listingKey}\0${directoryKey(rootId, node)}\0${offset}`;
    const existing = pendingReads.current.get(key);
    if (existing) return existing;
    const request = readPage(rootId, node, offset).finally(() => {
      if (pendingReads.current.get(key) === request) pendingReads.current.delete(key);
    });
    pendingReads.current.set(key, request);
    return request;
  }, [listingKey, readPage]);
  const latestPages = useRef(pages);
  latestPages.current = pages;

  useLayoutEffect(() => {
    if (browsedKey === undefined) rows.current?.scrollTo(treeScroll.current);
  }, [browsedKey, active]);

  useEffect(() => {
    if (!active) return;
    let live = true, sequence = 0;
    const refreshRoots = () => {
      const request = ++sequence;
      void localFileService.roots().then(value => {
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
    const timer = window.setTimeout(() => setFilter(query.trim()), 160);
    return () => window.clearTimeout(timer);
  }, [query]);

  const fetchPage = useCallback((key: string, offset = 0, restoreExtent = true) => {
    const token = `${listingKey}\0${key}`;
    if (pending.current.has(token)) return;
    pending.current.add(token);
    const colon = key.indexOf(":");
    const rootId = key.slice(0, colon), node = key.slice(colon + 1);
    const read = async () => {
      let page = await readTreePage(rootId, node, offset);
      const count = offset || filter || !restoreExtent ? 0 : extents.get(key) ?? 0;
      while (page.next !== null && page.nodes.length < count) {
        const next = await readTreePage(rootId, node, page.next);
        page = { ...next, nodes: appendLocalFileNodes(page.nodes, next.nodes) };
      }
      return page;
    };
    void read().then(page => {
      setPages(previous => {
        const before = previous[key];
        if (offset === 0 && before?.listingKey === page.listingKey && before.nodes.length >= page.nodes.length) return previous;
        if (offset > 0 && (before?.listingKey !== page.listingKey || before.next !== offset)) return previous;
        return { ...previous, [key]: offset ? { ...page, nodes: appendLocalFileNodes(before!.nodes, page.nodes) } : page };
      });
    }).catch(cause => {
      if (!(cause instanceof DOMException && cause.name === "AbortError")) setFailures(previous => ({ ...previous, [token]: String(cause) }));
    }).finally(() => pending.current.delete(token));
  }, [extents, filter, listingKey, readTreePage]);

  useEffect(() => {
    if (!active || !ready) return;
    for (const key of visibleLocalFileDirectories(expanded, pages, rootIds, showHidden)) {
      if (pages[key]?.listingKey !== listingKey && !failures[`${listingKey}\0${key}`]) fetchPage(key);
    }
  }, [active, expanded, failures, fetchPage, listingKey, pages, ready, rootIds, showHidden]);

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
    if (explicit) {
      if (browsing) { setBrowsing(undefined); return; }
      if (query || filter) { setQuery(""); setFilter(""); return; }
    } else if (browsedKey || query || filter) return;
    let live = true;
    let remaining = explicit ? Infinity : autoRevealPageLimit;
    const parts = node.split("/");
    const directories = parts.map((_, index) => parts.slice(0, index).join("/"));
    const locate = async () => {
      const loaded: Record<string, ListedFilePage> = {};
      let closest = directoryKey(rootId, "");
      try {
        for (const [index, directory] of directories.entries()) {
          if (!live) return;
          const target = parts.slice(0, index + 1).join("/");
          if (!showHidden && !explicit && parts[index].startsWith(".")) break;
          const key = directoryKey(rootId, directory);
          const cached = latestPages.current[key];
          let page = cached?.listingKey === listingKey ? cached : undefined;
          const contains = (page: ListedFilePage) => page.nodes.some(item => item.id === target);
          if (!page || (explicit && page.next === null && !contains(page))) {
            if (remaining-- <= 0) break;
            page = await readTreePage(rootId, directory);
          }
          while (live && !contains(page) && page.next !== null && remaining > 0) {
            remaining--;
            const next = await readTreePage(rootId, directory, page.next);
            page = { ...next, nodes: appendLocalFileNodes(page.nodes, next.nodes) };
          }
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
        setExpanded(previous => Object.keys(loaded).every(key => previous.has(key)) ? previous : new Set([...previous, ...Object.keys(loaded)]));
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
  }, [active, locating, browsedKey, browsing, filter, listingKey, locationAuthorized, query, ready, readTreePage, reveal, selectedNode, selectedRoot, showHidden]);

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
    treeScroll.current = { left: list.scrollLeft, top: list.scrollTop };
    if (revealTarget.focus) row.focus({ preventScroll: true });
  }, [active, locating, revealTarget]);

  const toggle = (key: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const open = async (rootId: string, node: FileNode) => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setError("");
    try { await onOpen(rootId, node); }
    catch (cause) { setError(`无法打开文件：${String(cause)}`); }
    finally { openingRef.current = false; setOpening(false); }
  };

  const browseDirectory = (rootId: string, node: string) => {
    if (!parentKey) return;
    setBrowsing({ parent: parentKey, node });
    const key = directoryKey(rootId, node);
    if (pages[key]?.listingKey !== listingKey) {
      const token = `${listingKey}\0${key}`;
      setFailures(previous => {
        if (!previous[token]) return previous;
        const next = { ...previous };
        delete next[token];
        return next;
      });
      fetchPage(key, 0, false);
    }
  };

  const renderDirectory = (rootId: string, node: string, name: string) => {
    const key = directoryKey(rootId, node);
    const isOpen = expanded.has(key);
    return <li key={key}>
      <button type="button" className="workbench-tree-row" data-tree-path={key} aria-expanded={isOpen} title={node || name} onClick={() => toggle(key)}>
        <ToolbarIcon name={isOpen ? "chevronDown" : "chevronRight"} /><FileEntryIcon item={{ directory: true }} /><span>{name}</span>
      </button>
      {isOpen && <ul>{renderEntries(rootId, node)}</ul>}
    </li>;
  };
  const renderEntries = (rootId: string, node: string, scoped = false) => {
    const key = directoryKey(rootId, node);
    const page = pages[key]?.listingKey === listingKey ? pages[key] : undefined;
    const failure = failures[`${listingKey}\0${key}`];
    return <>
      {node && <li>
        <ParentDirectoryButton className="workbench-tree-row" onUp={() => {
          const parent = node.slice(0, Math.max(0, node.lastIndexOf("/")));
          if (scoped) browseDirectory(rootId, parent);
          else {
            toggle(key);
            setRevealTarget({ path: directoryKey(rootId, parent), focus: true });
          }
        }} />
      </li>}
      {scoped && <li><button type="button" className="workbench-tree-row" onClick={() => setBrowsing(undefined)}>
        <ToolbarIcon name="chevronLeft" /><span>返回完整文件树</span>
      </button></li>}
      {page?.nodes.map(child => {
        if (child.directory && !child.link) {
          if (!scoped) return renderDirectory(rootId, child.id, child.name);
          return <li key={child.id}>
            <button type="button" className="workbench-tree-row" title={child.id} onClick={() => browseDirectory(rootId, child.id)}>
              <FileEntryIcon item={child} /><span>{child.name}</span>
            </button>
          </li>;
        }
        return <li key={child.id}>
          <button type="button" className="workbench-tree-row workbench-tree-file" data-tree-path={directoryKey(rootId, child.id)}
            aria-current={selection?.rootId === rootId && selection.node === child.id ? "true" : undefined}
            title={child.link ? `${child.id} · ${localFileLinkLabel[child.link]}` : child.id}
            disabled={Boolean(child.link && child.link !== "file")} onClick={() => void open(rootId, child)}>
            <FileEntryIcon item={child} /><span>{child.name}</span>
          </button>
        </li>;
      })}
      {failure && <li role="status">{failure}</li>}
      {page?.next != null && <li><button type="button" className="workbench-tree-row" onClick={() => fetchPage(key, page.next!)}>加载更多</button></li>}
      {!page && !failure && <li className="workbench-tree-note" role="status">正在读取…</li>}
      {page && !page.nodes.length && <li className="workbench-tree-note">没有匹配项</li>}
    </>;
  };

  return <>
    {currentFile && currentName && <section className="workbench-current-file" aria-label="当前文件">
      <button type="button" className="workbench-tree-row workbench-current-directory" aria-label="浏览此目录"
        aria-expanded={browsedKey !== undefined} aria-controls={browsedKey === undefined ? undefined : browseListId} title={currentDirectory}
        disabled={!rootIds.has(currentFile.rootId) || query.trim() !== filter}
        onClick={() => { if (browsedKey === undefined) browseDirectory(currentFile.rootId, parentNode); else setBrowsing(undefined); }}>
        <ToolbarIcon name={browsedKey === undefined ? "chevronRight" : "chevronDown"} />
        <FileEntryIcon item={{ directory: true }} /><span dir="rtl"><bdi dir="ltr">{currentDirectory}</bdi></span>
      </button>
      <div className="workbench-tree-row workbench-tree-file" aria-current="location" title={currentFile.node}>
        <FileEntryIcon item={{ directory: false }} /><span>{currentName}</span>
      </div>
    </section>}
    <div className="workbench-tree-toolbar">
      <input type="search" aria-label="过滤文件树名称" placeholder="过滤名称" value={query} onChange={event => { setBrowsing(undefined); setQuery(event.target.value); }} />
      <button type="button" className="btn-icon" aria-label="刷新文件树" title="刷新文件树" onClick={() => {
        setError("");
        setFailures({});
        setRootRefresh(value => value + 1);
        if (browsedKey && !extraDirectory) fetchPage(browsedKey, 0, false);
        void reload().catch(cause => setError(String(cause)));
      }}><ToolbarIcon name="refresh" /></button>
    </div>
    {error && <p className="workbench-tree-note" role="status">{error}</p>}
    {ready && !roots.length && <p className="workbench-tree-note">在文件浏览中授权目录后即可查看。 <button type="button" onClick={onShowBrowser}>打开文件浏览</button></p>}
    {currentFile && browsedNode !== undefined ? <ul key={browsedKey} id={browseListId} className="workbench-tree-list" aria-label="此目录内容">
      {renderEntries(currentFile.rootId, browsedNode, true)}
    </ul> : <ul key="tree" ref={rows} className="workbench-tree-list" aria-label="已授权目录" onScroll={event => {
      const { scrollLeft, scrollTop } = event.currentTarget;
      treeScroll.current = { left: scrollLeft, top: scrollTop };
    }}>
      {roots.map(root => renderDirectory(root.id, "", root.name))}
    </ul>}
  </>;
}
