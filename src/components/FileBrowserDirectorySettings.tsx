import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from "react";
import { DEFAULT_DIRECTORY_LAYOUT, DIRECTORY_LAYOUT_KEY, DIRECTORY_TOOLS, moveDirectoryTool, parseDirectoryLayout,
  type DirectoryLayout, type DirectoryToolId } from "../lib/local-files/browser-directory-tools";
import { useFileBrowserHost } from "./FileBrowserHost";
import { ToolbarIcon } from "./ToolbarIcon";
import { WorkspaceDialog } from "./WorkspaceDialog";

const LayoutContext = createContext<{layout: DirectoryLayout; save(next: DirectoryLayout): void}>({ layout: DEFAULT_DIRECTORY_LAYOUT, save() {} });
export const useDirectoryLayout = () => useContext(LayoutContext);

export function DirectoryLayoutProvider({ children }: { children: ReactNode }) {
  const { settings, presentation } = useFileBrowserHost();
  const [layout, setLayout] = useState(() => {
    try { if (presentation === "compact") return parseDirectoryLayout(settings.getItem(DIRECTORY_LAYOUT_KEY)); }
    catch { /* Reading preferences may be blocked. */ }
    return DEFAULT_DIRECTORY_LAYOUT;
  });
  const save = (next: DirectoryLayout) => {
    settings.setItem(DIRECTORY_LAYOUT_KEY, JSON.stringify(next));
    setLayout(next);
  };
  return <LayoutContext.Provider value={{ layout, save }}>{children}</LayoutContext.Provider>;
}

export function FileBrowserDirectorySettings({ onClose, restore }: { onClose(): void; restore: RefObject<HTMLButtonElement | null> }) {
  const { layout, save } = useDirectoryLayout();
  const [draft, setDraft] = useState(layout);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState<DirectoryToolId | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const move = (id: DirectoryToolId, index: number) => setDraft(current => ({
    ...current, order: moveDirectoryTool(current.order, id, index),
  }));
  const available = (Object.keys(DIRECTORY_TOOLS) as DirectoryToolId[]).filter(id => !draft.order.includes(id));
  return <WorkspaceDialog title="自定义目录工具栏" restoreFocusRef={restore} onClose={onClose} previewBackdrop>
    <div className="directory-tool-settings">
      <p>拖动手柄或使用上下箭头调整路径两侧的按钮。各栏共用排列，空间不足时自动收进目录工具。</p>
      <div className="directory-tool-settings-body">
        <div className="directory-tool-order" ref={list} aria-label="已显示的按钮" role="list" onPointerMove={event => {
          if (!dragging || !list.current) return;
          const bounds = list.current.getBoundingClientRect();
          if (event.clientY < bounds.top + 24) list.current.scrollTop -= 12;
          if (event.clientY > bounds.bottom - 24) list.current.scrollTop += 12;
          const rows = [...list.current.children];
          const before = rows.findIndex(row => {
            const rect = row.getBoundingClientRect();
            return event.clientY < rect.top + rect.height / 2;
          });
          const target = before < 0 ? rows.length : before;
          move(dragging, target > draft.order.indexOf(dragging) ? target - 1 : target);
        }} onPointerUp={() => setDragging(null)} onPointerCancel={() => setDragging(null)}
        onLostPointerCapture={() => setDragging(null)}>
          {draft.order.map((id, index) => {
            if (id === "path") return <div role="listitem" key={id} className="directory-path-marker">当前路径</div>;
            const [label, icon] = DIRECTORY_TOOLS[id];
            const divider = draft.dividers.includes(id);
            return <div role="listitem" key={id} data-moving={dragging === id || undefined}>
              <span className="directory-tool-grip" aria-hidden="true"
                onPointerDown={event => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  list.current?.setPointerCapture(event.pointerId);
                  setDragging(id);
                }}>⠿</span>
              <ToolbarIcon name={icon} /><span className="directory-tool-name">{label}</span>
              <button type="button" className="btn-icon" disabled={!index} title="上移" aria-label={`上移${label}`} onClick={() => move(id, index - 1)}><ToolbarIcon name="arrowUp" /></button>
              <button type="button" className="btn-icon" disabled={index === draft.order.length - 1} title="下移" aria-label={`下移${label}`} onClick={() => move(id, index + 1)}><ToolbarIcon name="arrowDown" /></button>
              <button type="button" className="btn-icon" title="在此按钮前加分隔线" aria-label={`${label}前的分隔线`} aria-pressed={divider}
                onClick={() => setDraft({ ...draft, dividers: divider ? draft.dividers.filter(value => value !== id) : [...draft.dividers, id] })}>│</button>
              <button type="button" className="btn-icon" title="收进目录工具" aria-label={`隐藏${label}`} onClick={() =>
                setDraft({ ...draft, order: draft.order.filter(value => value !== id), dividers: draft.dividers.filter(value => value !== id) })}>×</button>
            </div>;
          })}
        </div>
        <div className="directory-tool-available">
          <strong>可添加的按钮</strong>
          {available.map(id => <button key={id} type="button" aria-label={`添加${DIRECTORY_TOOLS[id][0]}`}
            onClick={() => setDraft({ ...draft, order: [...draft.order, id] })}><ToolbarIcon name={DIRECTORY_TOOLS[id][1]} />{DIRECTORY_TOOLS[id][0]}</button>)}
          {!available.length && <span>已全部添加</span>}
        </div>
      </div>
      <label><input type="checkbox" checked={draft.filter} onChange={event => setDraft({ ...draft, filter: event.target.checked })} /> 始终在右侧显示过滤名称</label>
      {error && <span role="alert">{error}</span>}
      <footer>
        <button type="button" onClick={() => setDraft(DEFAULT_DIRECTORY_LAYOUT)}>恢复默认</button>
        <button type="button" onClick={onClose}>取消</button>
        <button type="button" className="btn-primary" onClick={() => {
          try { save(draft); onClose(); }
          catch { setError("无法保存目录工具栏，原布局已保留。"); }
        }}>应用</button>
      </footer>
    </div>
  </WorkspaceDialog>;
}
