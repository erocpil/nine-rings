import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ParsedEpub, EpubTocItem } from "../lib/epub-library";
import { ToolbarIcon } from "./ToolbarIcon";

interface OutlineRow {
  id: string;
  parent: string | null;
  depth: number;
  chapter?: number;
  fragment?: string;
  label: string;
  branch: boolean;
}

function outlineRows(book: ParsedEpub): OutlineRow[] {
  const chapters = new Map(book.chapters.map((chapter, index) => [chapter.path, index]));
  const rows: OutlineRow[] = [];
  const visit = (nodes: EpubTocItem[], parent: string | null, depth: number) => {
    if (depth > 12) return;
    for (const item of nodes) {
      if (rows.length >= 1000) return;
      const id = String(rows.length);
      const row = { id, parent, depth, chapter: chapters.get(item.path), fragment: item.fragment, label: item.label, branch: false };
      rows.push(row);
      visit(item.children, id, depth + 1);
      row.branch = rows[Number(id) + 1]?.parent === id;
    }
  };
  visit(book.toc, null, 0);
  if (rows.length) return rows;
  return book.chapters.slice(0, 1000).map((chapter, index) => ({
    id: String(index), parent: null, depth: 0, chapter: index, label: chapter.title, branch: false,
  }));
}

export function FileBrowserEpubOutline({ book, chapter, open, id, anchor, onNavigate, onClose }: {
  book: ParsedEpub;
  chapter: number;
  open: boolean;
  id: string;
  anchor: RefObject<HTMLButtonElement>;
  onNavigate(chapter: number, fragment?: string): void;
  onClose(): void;
}) {
  const rows = useMemo(() => outlineRows(book), [book]);
  const [query, setQuery] = useState(""), [selected, setSelected] = useState<string>();
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const filterRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (open) filterRef.current?.focus({ preventScroll: true }); }, [open]);
  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => {
    const included = new Set<string>();
    if (needle) {
      // Walk the flattened tree backwards to keep the ancestors of every match.
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i]!;
        if (included.has(row.id) || row.label.toLowerCase().includes(needle)) {
          included.add(row.id);
          if (row.parent !== null) included.add(row.parent);
        }
      }
      return rows.filter(row => included.has(row.id));
    }
    for (const row of rows) {
      if (row.parent === null || (included.has(row.parent) && !collapsed.has(row.parent))) included.add(row.id);
    }
    return rows.filter(row => included.has(row.id));
  }, [rows, needle, collapsed]);
  const current = rows.find(row => row.id === selected && row.chapter === chapter) ?? rows.find(row => row.chapter === chapter);
  const close = () => { onClose(); anchor.current?.focus({ preventScroll: true }); };
  const go = (row: OutlineRow) => {
    if (row.chapter === undefined) return;
    setSelected(row.id);
    onNavigate(row.chapter, row.fragment);
    close();
  };
  return <aside id={id} className="file-browser-epub-toc" aria-label="EPUB 目录" hidden={!open}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      // A first Escape clears the filter and a second closes the outline.
      event.preventDefault(); event.stopPropagation();
      if (query) { setQuery(""); filterRef.current?.focus(); }
      else close();
    }}>
    <div className="file-browser-epub-toc-tools">
      <input ref={filterRef} type="search" aria-label="筛选 EPUB 目录" placeholder="筛选章节标题" value={query}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            const first = visible.find(row => row.chapter !== undefined && (!needle || row.label.toLowerCase().includes(needle)));
            if (first) { event.preventDefault(); go(first); }
          }
        }} />
      <button type="button" className="btn-icon" aria-label="展开全部 EPUB 目录" disabled={Boolean(needle) || !collapsed.size} onClick={() => setCollapsed(new Set())}>+</button>
      <button type="button" className="btn-icon" aria-label="折叠全部 EPUB 目录" disabled={Boolean(needle) || !rows.some(row => row.branch && !collapsed.has(row.id))}
        onClick={() => setCollapsed(new Set(rows.filter(row => row.branch).map(row => row.id)))}>−</button>
      <button type="button" className="btn-icon" aria-label="关闭 EPUB 目录" onClick={close}><ToolbarIcon name="close" /></button>
    </div>
    <ul className="file-browser-epub-toc-list">
      {visible.map(row => <li key={row.id} style={{ paddingInlineStart: `${Math.min(8, row.depth) * 12}px` }}>
        {row.branch && <button type="button" className="btn-icon" disabled={Boolean(needle)}
          aria-expanded={Boolean(needle) || !collapsed.has(row.id)}
          aria-label={`${collapsed.has(row.id) ? "展开" : "折叠"} ${row.label}`}
          onClick={() => setCollapsed(previous => {
            const next = new Set(previous);
            if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
            return next;
          })}><ToolbarIcon name={needle || !collapsed.has(row.id) ? "chevronDown" : "chevronRight"} /></button>}
        {row.chapter === undefined ? <span>{row.label}</span> : <button type="button" className="file-browser-epub-toc-link"
          aria-current={current?.id === row.id ? "location" : undefined} title={row.label} onClick={() => go(row)}>{row.label}</button>}
      </li>)}
    </ul>
    {!visible.length && <p role="status">没有匹配的章节标题。</p>}
  </aside>;
}
