import { useEffect, useRef, useState } from "react";
import { BROWSER_COLUMN_ACTION_WIDTH, BROWSER_COLUMN_LABELS, BROWSER_LAST_HEADER_INSET, OPTIONAL_BROWSER_COLUMNS, browserColumnInsets, type BrowserColumn, type BrowserColumns } from "../lib/local-files/browser-preferences";
import type { LocalFileSort } from "../lib/local-files/tree";
import { FileBrowserContextMenu, type FileBrowserMenuAction } from "./FileBrowserContextMenu";
import type { NotesMenuTarget } from "./NotesContextMenu";
import { ToolbarIcon } from "./ToolbarIcon";

export function FileBrowserColumnHeaders({ columns, preferredColumns, sort, width, scrollLeft, onScrollLeft, onSort, onResize, onReset, onFit, compact, visibleColumns, columnSettings }: {
  visibleColumns: readonly BrowserColumn[]; compact: boolean; columns: BrowserColumns; preferredColumns: BrowserColumns; sort: LocalFileSort; width: number; scrollLeft: number;
  onSort: (column: BrowserColumn) => void; onResize: (column: BrowserColumn, width: number) => void; onReset: (column: BrowserColumn) => void;
  onFit?: (column: BrowserColumn) => void;
  onScrollLeft: (left: number) => void;
  columnSettings?: { inherited: boolean; toggle: (column: Exclude<BrowserColumn, "name">, shown: boolean) => void };
}) {
  const drag = useRef<{ column: BrowserColumn; x: number; width: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<NotesMenuTarget | null>(null);
  const settingsAvailable = Boolean(columnSettings);
  useEffect(() => { if (!settingsAvailable) setMenu(null); }, [settingsAvailable]);
  const minWidth = visibleColumns.reduce((sum, column) => sum + columns[column], browserColumnInsets(visibleColumns.length));
  const trailingSpace = columns.autoName ? 0 : Math.max(0, width - minWidth);
  const headerInset = (column: BrowserColumn) => columnSettings && column === visibleColumns[visibleColumns.length - 1]
    ? Math.max(0, BROWSER_LAST_HEADER_INSET - trailingSpace) : 0;
  const resizeWidth = (handle: HTMLElement, column: BrowserColumn) =>
    handle.parentElement!.getBoundingClientRect().width + headerInset(column) + (column === "name" ? 0 : preferredColumns[column] - columns[column]);
  const actions: FileBrowserMenuAction[] = columnSettings ? [
    { label: "名称", checked: true, disabled: true, hint: "始终显示" },
    ...OPTIONAL_BROWSER_COLUMNS.map(column => ({
      label: BROWSER_COLUMN_LABELS[column], checked: visibleColumns.includes(column), keepOpen: true,
      hint: !visibleColumns.includes(column) && (sort === column || sort === `${column}-desc`) ? `当前按${BROWSER_COLUMN_LABELS[column]}${sort.endsWith("-desc") ? "降序" : "升序"}` : undefined,
      run: () => columnSettings.toggle(column, !visibleColumns.includes(column)),
    })),
    { label: "按内容调整列宽", separator: true, run: () => { for (const column of visibleColumns) onFit?.(column); } },
    { label: "恢复默认列宽", run: () => { for (const column of visibleColumns) onReset(column); } },
  ] : [];
  const openMenu = () => {
    const button = trigger.current;
    if (!button) return;
    const box = button.getBoundingClientRect();
    setMenu({ id: "visible-columns", title: "显示列", x: box.left, y: box.bottom, trigger: button });
  };
  return <div className="file-browser-column-viewport" onFocus={compact ? event => {
    const focused = event.target as HTMLElement;
    if (!event.currentTarget.contains(focused) || focused === trigger.current || !focused.matches(":focus-visible")) return;
    const box = focused.getBoundingClientRect();
    const left = event.currentTarget.getBoundingClientRect().left;
    const right = left + width - BROWSER_COLUMN_ACTION_WIDTH;
    if (box.left < left || box.width > right - left) onScrollLeft(scrollLeft + box.left - left);
    else if (box.right > right) onScrollLeft(scrollLeft + box.right - right);
  } : undefined} onContextMenu={columnSettings && (event => {
    event.preventDefault(); event.stopPropagation(); openMenu();
  })}><div className="file-browser-columns" style={{ width: Math.max(minWidth, width), transform: `translateX(${-scrollLeft}px)` }}>
    {visibleColumns.map(column => <span key={column} className="file-browser-column" data-browser-header={column} style={{ marginInlineEnd: headerInset(column) }}>
      <button type="button" title={BROWSER_COLUMN_LABELS[column]} aria-label={`按${BROWSER_COLUMN_LABELS[column]}排序`} aria-pressed={sort === column || sort === `${column}-desc`} onClick={() => onSort(column)}>{BROWSER_COLUMN_LABELS[column]}{sort === column ? " ↑" : sort === `${column}-desc` ? " ↓" : ""}</button>
      <span role="separator" tabIndex={0} aria-orientation="vertical" aria-label={`调整${BROWSER_COLUMN_LABELS[column]}列宽`}
        aria-valuenow={column === "name" && columns.autoName ? Math.max(columns.name, width - (minWidth - columns.name)) : columns[column]}
        title={onFit ? "拖动或方向键调整；双击或 Enter 按内容调整；Home 恢复默认" : "拖动或方向键调整；双击恢复默认"}
        onDoubleClick={() => (onFit ?? onReset)(column)}
        onPointerDown={event => {
          if (event.button !== 0 || event.ctrlKey) return;
          event.preventDefault(); event.stopPropagation();
          drag.current = { column, x: event.clientX, width: resizeWidth(event.currentTarget, column) };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => { if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId)) onResize(drag.current.column, drag.current.width + event.clientX - drag.current.x); }}
        onPointerUp={event => { drag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
        onPointerCancel={() => { drag.current = null; }}
        onKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey || !["ArrowLeft", "ArrowRight", "Home", "Enter"].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation();
          if (event.key === "Home") onReset(column);
          else if (event.key === "Enter") (onFit ?? onReset)(column);
          else onResize(column, resizeWidth(event.currentTarget, column) + (event.key === "ArrowLeft" ? -8 : 8));
        }} />
    </span>)}
  </div>
    {columnSettings && <button ref={trigger} type="button" className="btn-icon file-browser-column-actions" aria-label="显示列" title="显示列" aria-haspopup="menu" aria-expanded={Boolean(menu)}
      onClick={() => { if (menu) setMenu(null); else openMenu(); }}><ToolbarIcon name="visibleColumns" /></button>}
    {columnSettings && menu && <FileBrowserContextMenu target={menu} actions={actions} close={() => setMenu(null)} label="显示列" ignoreTrigger
      description={columnSettings.inherited ? "应用于使用统一默认设置的栏" : "仅应用于当前一侧"} />}
  </div>;
}
