import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileEntryIcon } from "../../components/FileEntryIcon";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { useLocalFileTree } from "../../hooks/useLocalFileTree";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";
import { localFileLinkLabel, type FileNode, type FileRoot } from "../../lib/local-files/file-model";
import { localFileService } from "../../lib/local-files/service";
import { appendLocalFileNodes, localFileListKey, visibleLocalFileDirectories, type ListedFilePage, type LocalFileListOptions } from "../../lib/local-files/tree";

export type TreeLocation = { rootId: string; node: string };
const expandedKey = "editor-tree-expanded";
const extentKey = "editor-tree-extent";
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

export function EditorDirectoryTree({ active, settings, selection, reveal, onOpen, onShowBrowser }: {
  active: boolean;
  settings: BrowserSettingsStore;
  selection?: TreeLocation;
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
  const [revealTarget, setRevealTarget] = useState<string>();
  const rows = useRef<HTMLUListElement>(null);
  const pending = useRef(new Set<string>());
  const consumedReveal = useRef<number>();
  const options = useMemo<LocalFileListOptions>(() => ({ sort: "name", showHidden, query: filter, includeLinks: true }), [filter, showHidden]);
  const listingKey = localFileListKey(options);
  const rootIds = useMemo(() => new Set(roots.map(root => root.id)), [roots]);
  const { readPage, reload } = useLocalFileTree({ active, ready, roots, expanded, pages, options, busy: opening, setPages, onError: setError });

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

  const fetchPage = useCallback((key: string, offset = 0) => {
    const token = `${listingKey}\0${key}`;
    if (pending.current.has(token)) return;
    pending.current.add(token);
    const colon = key.indexOf(":");
    const rootId = key.slice(0, colon), node = key.slice(colon + 1);
    const read = async () => {
      let page = await readPage(rootId, node, offset);
      const count = offset || filter ? 0 : extents.get(key) ?? 0;
      while (page.next !== null && page.nodes.length < count) {
        const next = await readPage(rootId, node, page.next);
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
  }, [extents, filter, listingKey, readPage]);

  useEffect(() => {
    if (!active || !ready) return;
    for (const key of visibleLocalFileDirectories(expanded, pages, rootIds, showHidden)) {
      if (pages[key]?.listingKey !== listingKey && !failures[`${listingKey}\0${key}`]) fetchPage(key);
    }
  }, [active, expanded, failures, fetchPage, listingKey, pages, ready, rootIds, showHidden]);

  useEffect(() => {
    if (!active || !ready || !reveal || consumedReveal.current === reveal.request) return;
    if (!rootIds.has(reveal.rootId)) {
      consumedReveal.current = reveal.request;
      setError("此文件的目录授权已失效。");
      return;
    }
    if (query || filter) { setQuery(""); setFilter(""); return; }
    let live = true;
    const parts = reveal.node.split("/");
    const directories = parts.map((_, index) => parts.slice(0, index).join("/"));
    void (async () => {
      const loaded: Record<string, ListedFilePage> = {};
      try {
        for (const [index, directory] of directories.entries()) {
          const target = parts.slice(0, index + 1).join("/");
          let page = await readPage(reveal.rootId, directory);
          while (live && !page.nodes.some(item => item.id === target) && page.next !== null) {
            const next = await readPage(reveal.rootId, directory, page.next);
            page = { ...next, nodes: appendLocalFileNodes(page.nodes, next.nodes) };
          }
          if (!live) return;
          if (!page.nodes.some(item => item.id === target)) {
            if (!showHidden) { setShowHidden(true); return; }
            throw new Error("此文件已移动，或无法在文件树中定位。");
          }
          loaded[directoryKey(reveal.rootId, directory)] = page;
        }
        consumedReveal.current = reveal.request;
        setPages(previous => ({ ...previous, ...loaded }));
        setExpanded(previous => new Set([...previous, ...Object.keys(loaded)]));
        setRevealTarget(directoryKey(reveal.rootId, reveal.node));
        setError("");
      } catch (cause) {
        if (!live || (cause instanceof DOMException && cause.name === "AbortError")) return;
        consumedReveal.current = reveal.request;
        setError(String(cause));
      }
    })();
    return () => { live = false; };
  }, [active, filter, query, ready, readPage, reveal, rootIds, showHidden]);

  useEffect(() => {
    if (!active || !revealTarget) return;
    const row = Array.from(rows.current?.querySelectorAll<HTMLButtonElement>("button[data-tree-path]") ?? [])
      .find(button => button.dataset.treePath === revealTarget);
    row?.scrollIntoView({ block: "nearest", inline: "nearest" });
    row?.focus({ preventScroll: true });
    setRevealTarget(undefined);
  }, [active, revealTarget]);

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

  const renderDirectory = (rootId: string, node: string, name: string) => {
    const key = directoryKey(rootId, node);
    const isOpen = expanded.has(key);
    const page = pages[key]?.listingKey === listingKey ? pages[key] : undefined;
    const failure = failures[`${listingKey}\0${key}`];
    return <li key={key}>
      <button type="button" className="workbench-tree-row" aria-expanded={isOpen} title={node || name} onClick={() => toggle(key)}>
        <ToolbarIcon name={isOpen ? "chevronDown" : "chevronRight"} /><FileEntryIcon item={{ directory: true }} /><span>{name}</span>
      </button>
      {isOpen && <ul>
        {page?.nodes.map(child => child.directory && !child.link ? renderDirectory(rootId, child.id, child.name) : <li key={child.id}>
          <button type="button" className="workbench-tree-row workbench-tree-file" data-tree-path={directoryKey(rootId, child.id)}
            aria-current={selection?.rootId === rootId && selection.node === child.id ? "true" : undefined}
            title={child.link ? `${child.id} · ${localFileLinkLabel[child.link]}` : child.id}
            disabled={Boolean(child.link && child.link !== "file")} onClick={() => void open(rootId, child)}>
            <FileEntryIcon item={child} /><span>{child.name}</span>
          </button>
        </li>)}
        {failure && <li role="status">{failure}</li>}
        {page?.next != null && <li><button type="button" className="workbench-tree-row" onClick={() => fetchPage(key, page.next!)}>加载更多</button></li>}
        {!page && !failure && <li className="workbench-tree-note">正在读取…</li>}
        {page && !page.nodes.length && <li className="workbench-tree-note">没有匹配项</li>}
      </ul>}
    </li>;
  };

  return <>
    <div className="workbench-tree-toolbar">
      <input type="search" aria-label="过滤文件树名称" placeholder="过滤名称" value={query} onChange={event => setQuery(event.target.value)} />
      <button type="button" className="btn-icon" aria-label="刷新文件树" title="刷新文件树" onClick={() => {
        setError("");
        setFailures({});
        setRootRefresh(value => value + 1);
        void reload().catch(cause => setError(String(cause)));
      }}><ToolbarIcon name="refresh" /></button>
    </div>
    {error && <p className="workbench-tree-note" role="status">{error}</p>}
    {ready && !roots.length && <p className="workbench-tree-note">在文件浏览中授权目录后即可查看。 <button type="button" onClick={onShowBrowser}>打开文件浏览</button></p>}
    <ul ref={rows} className="workbench-tree-list" aria-label="已授权目录">{roots.map(root => renderDirectory(root.id, "", root.name))}</ul>
  </>;
}
