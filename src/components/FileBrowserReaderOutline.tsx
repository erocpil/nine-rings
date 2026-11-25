import { useMemo, useRef, useState } from "react";
import { ToolbarIcon } from "./ToolbarIcon";

export interface PreviewOutlineEntry {
  label: string;
  depth: number;
  navigate?: () => void;
}

export function FileBrowserReaderOutline({
  format,
  entries,
  currentIndex,
  onNavigate,
}: {
  format: "PDF" | "EPUB";
  entries: readonly PreviewOutlineEntry[];
  currentIndex?: number;
  onNavigate(): void;
}) {
  const rows = useMemo(() => {
    const parents: string[] = [];
    return entries.map((entry, index) => {
      const id = String(index);
      const parent = parents[entry.depth - 1] ?? null;
      parents[entry.depth] = id;
      parents.length = entry.depth + 1;
      return {
        ...entry,
        id,
        parent,
        branch: (entries[index + 1]?.depth ?? 0) > entry.depth,
      };
    });
  }, [entries]);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const filterRef = useRef<HTMLInputElement>(null);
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
      return rows.filter((row) => included.has(row.id));
    }
    for (const row of rows) {
      if (
        row.parent === null ||
        (included.has(row.parent) && !collapsed.has(row.parent))
      )
        included.add(row.id);
    }
    return rows.filter((row) => included.has(row.id));
  }, [rows, needle, collapsed]);
  const go = (row: (typeof rows)[number]) => {
    row.navigate?.();
    onNavigate();
  };
  return (
    <div
      className="file-browser-reader-outline"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !query) return;
        // Clear the filter before dismissing the panel.
        event.preventDefault();
        event.stopPropagation();
        setQuery("");
        filterRef.current?.focus();
      }}
    >
      <div className="file-browser-reader-outline-tools">
        <input
          ref={filterRef}
          type="search"
          aria-label={`筛选 ${format} 目录`}
          placeholder="筛选目录标题"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              const first = visible.find(
                (row) =>
                  row.navigate &&
                  (!needle || row.label.toLowerCase().includes(needle)),
              );
              if (first) {
                event.preventDefault();
                go(first);
              }
            }
          }}
        />
        <button
          type="button"
          className="btn-icon"
          aria-label={`展开全部 ${format} 目录`}
          disabled={Boolean(needle) || !collapsed.size}
          onClick={() => setCollapsed(new Set())}
        >
          +
        </button>
        <button
          type="button"
          className="btn-icon"
          aria-label={`折叠全部 ${format} 目录`}
          disabled={
            Boolean(needle) ||
            !rows.some((row) => row.branch && !collapsed.has(row.id))
          }
          onClick={() =>
            setCollapsed(
              new Set(rows.filter((row) => row.branch).map((row) => row.id)),
            )
          }
        >
          −
        </button>
      </div>
      <ul className="file-browser-reader-outline-list">
        {visible.map((row) => (
          <li
            key={row.id}
            style={{ paddingInlineStart: `${Math.min(8, row.depth) * 12}px` }}
          >
            {row.branch && (
              <button
                type="button"
                className="btn-icon"
                disabled={Boolean(needle)}
                aria-expanded={Boolean(needle) || !collapsed.has(row.id)}
                aria-label={`${collapsed.has(row.id) ? "展开" : "折叠"} ${row.label}`}
                onClick={() =>
                  setCollapsed((previous) => {
                    const next = new Set(previous);
                    if (next.has(row.id)) next.delete(row.id);
                    else next.add(row.id);
                    return next;
                  })
                }
              >
                <ToolbarIcon
                  name={
                    needle || !collapsed.has(row.id)
                      ? "chevronDown"
                      : "chevronRight"
                  }
                />
              </button>
            )}
            {!row.navigate ? (
              <span>{row.label}</span>
            ) : (
              <button
                type="button"
                className="file-browser-reader-outline-link"
                aria-current={
                  currentIndex === Number(row.id) ? "location" : undefined
                }
                title={row.label}
                onClick={() => go(row)}
              >
                {row.label}
              </button>
            )}
          </li>
        ))}
      </ul>
      {!visible.length && <p role="status">没有匹配的章节标题。</p>}
    </div>
  );
}
