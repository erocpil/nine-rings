import { useId, useLayoutEffect, useRef, useState } from "react";
import { ToolbarIcon } from "../../../components/ToolbarIcon";
import { libraryTreeAction, type LibraryNode, type LibraryRow } from "./tree";

interface TreeProps {
  label: string;
  rows: readonly LibraryRow<LibraryNode>[];
  selected?: string;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onOpen?: (id: string) => void;
  loading?: boolean;
  selection?: {
    checked: ReadonlyMap<string, boolean | "mixed">;
    change(id: string): void;
    disabled: boolean;
  };
}

export function LibraryTree({ label, rows, selected, onSelect, onToggle, onOpen, loading, selection }: TreeProps) {
  const tree = useRef<HTMLDivElement>(null);
  const id = useId();
  const index = rows.findIndex(row => row.item.id === selected);
  const [viewport, setViewport] = useState({ top: 0, height: 500, row: 30 });
  useLayoutEffect(() => {
    const el = tree.current!;
    const measure = () => {
      const row = Math.max(26, Math.ceil(parseFloat(getComputedStyle(el).fontSize) * 2));
      setViewport({ top: el.scrollTop, height: el.clientHeight, row });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);
  const height = viewport.row;
  const start = Math.max(0, Math.floor(viewport.top / height) - 6);
  const end = Math.min(rows.length, Math.ceil((viewport.top + viewport.height) / height) + 6);
  useLayoutEffect(() => {
    const el = tree.current;
    if (!el || index < 0 || !el.clientHeight) return;
    const top = index * height;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + height > el.scrollTop + el.clientHeight) el.scrollTop = top + height - el.clientHeight;
    setViewport(prev => prev.top === el.scrollTop ? prev : { ...prev, top: el.scrollTop });
  }, [index, selected, height]);
  return <div className="cross-library-tree" data-browser-panel-focus={selection ? undefined : ""} ref={tree} role="tree" tabIndex={0}
    aria-label={label} aria-busy={loading} aria-activedescendant={index >= start && index < end ? id + index : undefined}
    onScroll={event => {
      const top = event.currentTarget.scrollTop;
      setViewport(prev => ({ ...prev, top }));
    }}
    onKeyDown={event => {
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === " " && selection && selected) {
        event.preventDefault();
        if (!selection.disabled && !event.repeat) selection.change(selected);
        return;
      }
      const action = libraryTreeAction(rows, index, event.key, Math.max(1, Math.floor(viewport.height / height) - 1));
      if (!action) return;
      event.preventDefault();
      if (action === "toggle") onToggle(rows[index].item.id);
      else if (action === "open") onOpen?.(rows[index].item.id);
      else onSelect(action.id);
    }}>
    <div role="presentation" style={{ height: height * rows.length, position: "relative" }}>
      {rows.slice(start, end).map(({ item, depth, context, expanded }, offset) =>
        <div role="treeitem" className="cross-library-row" key={item.id} id={id + (start + offset)}
          style={{ height, top: (start + offset) * height, paddingInlineStart: `min(45%, ${4 + depth * 15}px)` }}
          aria-level={depth + 1} aria-selected={selected === item.id} aria-expanded={expanded} data-context={context || undefined}
          aria-label={item.title} aria-description={item.hasDraft ? "有恢复草稿" : undefined} title={item.title}
          onClick={() => { onSelect(item.id); tree.current?.focus({ preventScroll: true }); }}
          onDoubleClick={() => onOpen?.(item.id)}>
          {expanded !== undefined ? <button type="button" tabIndex={-1} className="btn-icon"
            aria-label={`${expanded ? "折叠" : "展开"} ${item.title}`} onDoubleClick={event => event.stopPropagation()}
            onClick={() => onToggle(item.id)}><ToolbarIcon name={expanded ? "chevronDown" : "chevronRight"} /></button>
            : <span className="cross-library-indent" />}
          {selection && <input type="checkbox" tabIndex={-1} aria-label={`选择 ${item.title}`}
            ref={element => { if (element) element.indeterminate = selection.checked.get(item.id) === "mixed"; }}
            checked={selection.checked.get(item.id) === true} disabled={selection.disabled}
            onChange={() => selection.change(item.id)} />}
          <ToolbarIcon name={selection && expanded !== undefined ? "folder" : "document"} /><span className="cross-library-title">{item.title}</span>
          {item.hasDraft && <span className="cross-library-draft">草稿</span>}
        </div>)}
    </div>
  </div>;
}
