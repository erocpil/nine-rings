import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { BrowserLibraryPanelProps } from "../../../components/FileBrowserWorkspace";
import { ToolbarIcon } from "../../../components/ToolbarIcon";
import { WorkspaceDialog } from "../../../components/WorkspaceDialog";
import { formatDocumentSize } from "../../../lib/document-size";
import { libraryBrowserPort as port, type LibraryEntry } from "./port";
import { LibraryTree } from "./LibraryTree";
import { libraryRows } from "./tree";
import "./library.css";

const LibraryImportDialog = lazy(() => import("./LibraryImportDialog").then(module => ({ default: module.LibraryImportDialog })));

function useLibraryEntries(visible: boolean, revision: number, query: string) {
  const [version, refresh] = useState(0);
  const [items, setItems] = useState<LibraryEntry[]>([]);
  const [result, setResult] = useState<{ query: string; hits: Set<string> }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [watchError, setWatchError] = useState(false);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    const listener = port.listen(() => { if (live) refresh(n => n + 1); });
    void listener.then(() => { if (live) setWatchError(false); }, () => { if (live) setWatchError(true); });
    return () => { live = false; void listener.then(stop => stop()).catch(() => {}); };
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    void port.list().then(entries => {
      if (!live) return;
      setItems(entries);
      setError("");
    }).catch(cause => { if (live) setError(String(cause)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [visible, revision, version]);
  const [searchError, setSearchError] = useState("");
  useEffect(() => {
    setSearchError("");
    if (!visible || !query) { setResult(undefined); return; }
    let live = true;
    const timer = setTimeout(() => {
      void port.search(query).then(ids => {
        if (live) setResult({ query, hits: new Set(ids) });
      }).catch(cause => { if (live) setSearchError(String(cause)); });
    }, 180);
    return () => { clearTimeout(timer); live = false; };
  }, [visible, revision, version, query]);
  const hits = useMemo(() => query ? result?.query === query ? result.hits : new Set<string>() : undefined, [query, result]);
  return { items, hits, refresh: () => refresh(n => n + 1), error: error || searchError, watchError,
    busy: loading || Boolean(visible && query && !searchError && result?.query !== query) };
}

function CreateDocument({ parent, onCreated, onClose }: {
  parent: LibraryEntry | null; onCreated: (entry: LibraryEntry) => void; onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const create = async () => {
    if (busy || !title.trim()) return;
    setBusy(true);
    try { onCreated(await port.create(title.trim(), parent?.id ?? null)); }
    catch (cause) { setBusy(false); setError(String(cause)); }
  };
  return <WorkspaceDialog className="cross-library-create" title={parent ? "新建子文档" : "新建文档"}
    initialFocusRef={input} onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); void create(); }}>
      <p><span>位置</span>{parent ? `文档库 / ${parent.title}` : "文档库顶层"}</p>
      <label>标题<input ref={input} required value={title} disabled={busy} onChange={event => setTitle(event.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" disabled={busy || !title.trim()}>创建并打开</button></footer>
    </form>
  </WorkspaceDialog>;
}

export function LibraryPanel({ tabBar, side, visible, revision }: BrowserLibraryPanelProps) {
  const [text, setText] = useState("");
  const query = text.trim();
  const { items, hits, busy, error, watchError, refresh } = useLibraryEntries(visible, revision, query);
  const [folded, setFolded] = useState(new Set<string>());
  const [searchFolded, setSearchFolded] = useState(new Set<string>());
  const [picked, setPicked] = useState<string>();
  const [searchPick, setSearchPick] = useState<string>();
  const [parent, setParent] = useState<LibraryEntry | null>();
  const [importTarget, setImportTarget] = useState<LibraryEntry | null>();
  const [imported, setImported] = useState(0);
  useEffect(() => {
    if (!imported) return;
    const timer = window.setTimeout(() => setImported(0), 4000);
    return () => clearTimeout(timer);
  }, [imported]);
  const [failure, setFailure] = useState("");
  const [opening, setOpening] = useState(false);
  const rows = useMemo(() => libraryRows(items, hits ? searchFolded : folded, hits), [items, folded, searchFolded, hits]);
  const selected = rows.find(row => row.item.id === (hits ? searchPick : picked))?.item ?? rows.find(row => !row.context)?.item ?? rows[0]?.item;
  const open = async (id: string) => {
    if (opening) return;
    setFailure("");
    setOpening(true);
    try { await port.open(id); }
    catch (cause) { setFailure(`无法在 Editor 中打开文档，文档仍在库中。${String(cause)}`); }
    finally { setOpening(false); }
  };
  const reveal = (id: string, parentId: string | null) => {
    setFailure("");
    setText("");
    setPicked(id);
    setFolded(current => {
      const next = new Set(current);
      const parentOf = new Map(items.map(item => [item.id, item.parentId]));
      let ancestor = parentId;
      while (ancestor) {
        next.delete(ancestor);
        const parent = parentOf.get(ancestor);
        parentOf.delete(ancestor);
        ancestor = parent ?? null;
      }
      return next;
    });
    refresh();
  };
  const toggle = (id: string) => (hits ? setSearchFolded : setFolded)(current => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return <>
    <header className="file-browser-path cross-library-tools" data-merged>
      <span className="file-browser-pane-badge">{side ? "右栏" : "左栏"} · 本地文档库</span>
      <input type="search" placeholder="搜索标题和正文" aria-label="搜索文档库" value={text}
        onChange={event => { setText(event.target.value); setSearchPick(undefined); setSearchFolded(new Set()); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") setText("");
          if (event.key === "Enter" && selected && !busy) void open(selected.id);
        }} />
      <button type="button" className="btn-icon" aria-label="新建文档" title="在文档库顶层新建文档" onClick={() => setParent(null)}><ToolbarIcon name="newFile" /></button>
      <button type="button" className="btn-icon" aria-label="新建子文档" title={selected ? `在「${selected.title}」下新建子文档` : "先选择上级文档"} disabled={!selected} onClick={() => setParent(selected)}><ToolbarIcon name="folderExpand" /></button>
      <button type="button" className="btn-icon" aria-label="导入 Nine Rings 文档" title="导入 Nine Rings JSON 备份中的文档" onClick={() => { setImported(0); setImportTarget(selected ?? null); }}><ToolbarIcon name="download" /></button>
      <button type="button" className="btn-icon" aria-label="刷新文档库" title="刷新文档库" onClick={() => { setFailure(""); refresh(); }}><ToolbarIcon name="refresh" /></button>
    </header>
    {tabBar}
    {(failure || error || watchError) && <p role="alert" className="cross-library-error">{failure || error || "自动刷新不可用，可手动刷新。"}</p>}
    {!busy && !rows.length && !error && <div className="cross-library-empty">
      {query ? "没有匹配的文档" : <><strong>文档库为空</strong><button type="button" onClick={() => setParent(null)}>创建第一篇文档</button></>}
    </div>}
    <LibraryTree label="文档树" rows={rows} selected={selected?.id} loading={busy} onToggle={toggle} onSelect={hits ? setSearchPick : setPicked} onOpen={open} />
    <footer className="file-browser-pane-status cross-library-status">
      <span role="status">{busy ? (query ? "正在搜索…" : "正在加载…") : hits ? `匹配 ${hits.size} / ${items.length} 篇` : imported ? `已导入 ${imported} 篇` : `共 ${items.length} 篇`}</span>
      {selected && <span>{selected.hasDraft ? "有恢复草稿 · " : ""}{formatDocumentSize(selected.size)}</span>}
      <button type="button" disabled={!selected || opening} onClick={() => selected && void open(selected.id)}
        title="双击文档或按 Enter 打开">在 Editor 中打开</button>
    </footer>
    {parent !== undefined && <CreateDocument parent={parent} onCreated={entry => {
      setParent(undefined);
      reveal(entry.id, entry.parentId);
      void open(entry.id);
    }} onClose={() => setParent(undefined)} />}
    {importTarget !== undefined && <Suspense fallback={null}><LibraryImportDialog parent={importTarget ?? undefined}
      onClose={() => setImportTarget(undefined)} onImported={(id, parentId, count) => {
        setImportTarget(undefined);
        setImported(count);
        reveal(id, parentId);
      }} /></Suspense>}
  </>;
}
