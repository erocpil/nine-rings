import { createPortal } from "react-dom";
import { isMacPlatform } from "../../lib/shortcuts";
import { useNativeMenuActions } from "../../hooks/useNativeMenuActions";
import { FileBrowserContextMenu, type FileBrowserMenuAction } from "../../components/FileBrowserContextMenu";
import type { NotesMenuTarget } from "../../components/NotesContextMenu";
import { FileBrowserDragContext } from "../../components/FileBrowserHost";
import { BROWSER_DRAG_TYPE } from "../../lib/local-files/browser-drag";
import { useCallback, useContext, useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { ToolbarIcon, TOOLBAR_ICON_NAMES } from "../../components/ToolbarIcon";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";
import type { BrowserToolContext } from "../../lib/local-files/browser-tool-context";
import { isTauriRuntime } from "../../lib/runtime";
import { serializeWorkbenchTools, workbenchDropInvocation, TOOLS_KEY, validateWorkbenchTool, type WorkbenchTool } from "./custom-tools";
const categories = {
  "文件与目录": ["folder", "document", "book", "image", "code", "codeBlock", "table", "save", "download", "export", "link", "tag", "trash"],
  "编辑与操作": ["copy", "cut", "paste", "edit", "rename", "move", "bold", "italic", "strike", "color", "palette", "erase", "formatDocument", "formatSelection"],
  "浏览与布局": ["search", "filter", "refresh", "compare", "panel", "tableRow", "tableColumn", "focus", "expand", "compress", "chevronLeft", "chevronRight", "pageTop", "pageBottom", "pageMiddle"],
  "状态与标记": ["star", "pin", "check", "warning", "info", "lock", "unlock", "eye", "shield", "plus", "minus", "close"],
};
function ToolIcon({ tool }: { tool: WorkbenchTool }) {
  return tool.icon.kind === "image" && tool.icon.value ? <img src={tool.icon.value} alt="" /> : tool.icon.kind === "unicode" ? <span aria-hidden="true">{tool.icon.value}</span> : <ToolbarIcon name={TOOLBAR_ICON_NAMES.find(name => name === tool.icon.value) ?? "plus"} />;
}
const blank = (): WorkbenchTool => ({ id: crypto.randomUUID(), name: "", command: "", arguments: "", hint: "", icon: { kind: "preset", value: "plus" } });
type ToolSurface = "toolbar" | "dialog";
type ToolDrop = { id: string; after: boolean; surface: ToolSurface };
type ToolPointer = { id: number; row: HTMLElement; surface: ToolSurface; startX: number; startY: number; x: number; y: number };

function locateToolDrop(pointer: ToolPointer): ToolDrop | null {
  const { row, surface, x, y, startX, startY } = pointer;
  if (Math.hypot(x - startX, y - startY) < 6) return null;
  const hit = document.elementFromPoint(x, y);
  const list = row.parentElement;
  if (surface === "dialog" && list && hit === list) {
    const next = Array.from(list.children).find(child => child.getBoundingClientRect().top > y);
    const target = (next ?? list.lastElementChild) as HTMLElement | null;
    if (!target?.dataset.workbenchToolId || target === row) return null;
    return { id: target.dataset.workbenchToolId, after: !next, surface };
  }
  const target = hit?.closest<HTMLElement>("[data-workbench-tool-id]");
  if (!target?.dataset.workbenchToolId || target === row || target.parentElement !== list) return null;
  const bounds = target.getBoundingClientRect();
  const after = surface === "dialog"
    ? y >= bounds.top + bounds.height / 2
    : (x >= bounds.left + bounds.width / 2) !== (getComputedStyle(target).direction === "rtl");
  return { id: target.dataset.workbenchToolId, after, surface };
}

export function CustomTools({ settings, context, onRun, onShowResult, hasResult, tools, onToolsChange, menuActive }: { settings: BrowserSettingsStore; context: BrowserToolContext | null; onRun: (tool: WorkbenchTool, context: BrowserToolContext | null, direct?: boolean) => void; onShowResult: () => void; hasResult: boolean; tools: WorkbenchTool[]; onToolsChange: (tools: WorkbenchTool[]) => void; menuActive: boolean }) {
  const [menu, setMenu] = useState<NotesMenuTarget | null>(null);
  const dragging = useContext(FileBrowserDragContext);
  const [dropTool, setDropTool] = useState<string | null>(null);
  const [movingTool, setMovingTool] = useState<string | null>(null);
  const [dialogMovingTool, setDialogMovingTool] = useState<string | null>(null);
  const [insertion, setInsertion] = useState<ToolDrop | null>(null);
  const pointer = useRef<ToolPointer>();
  const suppressClick = useRef(false);
  const suppressDialogClick = useRef(false);
  const formId = useId();
  const toolForm = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(blank), [error, setError] = useState(""), [notice, setNotice] = useState(""), [category, setCategory] = useState("文件与目录");

  const imageReader = useRef<FileReader | null>(null);
  useEffect(() => () => imageReader.current?.abort(), []);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);
  const message = (text: string) => { clearTimeout(noticeTimer.current); setNotice(text); noticeTimer.current = setTimeout(() => setNotice(""), 5000); };
  const change = (value: Partial<WorkbenchTool>) => setDraft(current => ({ ...current, ...value }));
  const persist = (next: WorkbenchTool[]) => { try { settings.setItem(TOOLS_KEY, serializeWorkbenchTools(next)); onToolsChange(next); setError(""); return true; } catch (cause) { setError(`无法保存工具：${String(cause)}`); message(`无法保存工具：${String(cause)}`); return false; } };
  const configure = (tool?: WorkbenchTool) => { cancelMove(); imageReader.current?.abort(); if (toolForm.current) toolForm.current.scrollTop = 0; setDraft(tool ? { ...tool, icon: { ...tool.icon } } : blank()); setError(""); setOpen(true); };
  const closeConfig = () => { cancelMove(); setOpen(false); };
  const showMenu = (event: React.MouseEvent<HTMLElement>, tool: WorkbenchTool) => { event.preventDefault(); event.stopPropagation(); cancelMove(); setMenu({ id: tool.id, title: tool.name, x: event.clientX, y: event.clientY, trigger: event.currentTarget }); };
  const move = (id: string, direction: number) => { const next = [...tools], at = next.findIndex(tool => tool.id === id), to = at + direction; if (at >= 0 && to >= 0 && to < next.length) { [next[at], next[to]] = [next[to], next[at]]; persist(next); } };
  const cancelMove = useCallback(() => {
    pointer.current = undefined;
    setInsertion(null);
    setMovingTool(null);
    setDialogMovingTool(null);
  }, []);
  useEffect(() => {
    if (!movingTool && !dialogMovingTool) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || menu) return;
      event.preventDefault();
      event.stopPropagation();
      cancelMove();
    };
    window.addEventListener("keydown", dismiss, true);
    window.addEventListener("blur", cancelMove);
    return () => {
      window.removeEventListener("keydown", dismiss, true);
      window.removeEventListener("blur", cancelMove);
    };
  }, [movingTool, dialogMovingTool, menu, cancelMove]);
  const updateInsertion = useCallback((drag: ToolPointer) => {
    const next = locateToolDrop(drag);
    setInsertion(previous => previous?.id === next?.id && previous?.after === next?.after && previous?.surface === next?.surface ? previous : next);
  }, []);
  useEffect(() => {
    if (!dialogMovingTool) return;
    let frame = requestAnimationFrame(function scrollAtEdge() {
      const drag = pointer.current;
      const list = drag?.row.parentElement;
      if (!drag || drag.surface !== "dialog" || !list) return;
      const bounds = list.getBoundingClientRect();
      if (drag.x >= bounds.left && drag.x < bounds.right && drag.y >= bounds.top && drag.y < bounds.bottom) {
        const edge = 24;
        const speed = Math.max(0, edge - (bounds.bottom - drag.y)) - Math.max(0, edge - (drag.y - bounds.top));
        if (speed) {
          const before = list.scrollTop;
          list.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed) / 3);
          if (list.scrollTop !== before) updateInsertion(drag);
        }
      }
      frame = requestAnimationFrame(scrollAtEdge);
    });
    return () => cancelAnimationFrame(frame);
  }, [dialogMovingTool, updateInsertion]);
  const reorder = (id: string, drop: ToolDrop) => {
    const tool = tools.find(item => item.id === id);
    if (!tool) return;
    const next = tools.filter(item => item.id !== id);
    const target = next.findIndex(item => item.id === drop.id);
    if (target < 0) return;
    next.splice(target + (drop.after ? 1 : 0), 0, tool);
    if (next.some((item, index) => item !== tools[index])) persist(next);
  };
  const reorderProps = (tool: WorkbenchTool, surface: ToolSurface = "toolbar") => ({
    "data-workbench-tool-id": tool.id,
    "data-tool-moving": (surface === "toolbar" ? movingTool : dialogMovingTool) === tool.id || undefined,
    "data-tool-insertion": insertion?.surface === surface && insertion.id === tool.id ? insertion.after ? "after" : "before" : undefined,
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0 || !event.isPrimary) return;
      if (surface === "toolbar") {
        suppressClick.current = movingTool !== null;
        if (movingTool !== tool.id) return;
      } else {
        suppressDialogClick.current = false;
        // Touch can scroll the list by swiping the labels. The grip starts a drag.
        if (tools.length < 2 || (event.pointerType === "touch" && !(event.target as Element).closest(".workbench-tool-reorder-grip"))) return;
      }
      if (event.ctrlKey && isMacPlatform()) return;
      if (surface === "toolbar") event.preventDefault();
      pointer.current = { id: event.pointerId, row: event.currentTarget, surface, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const drag = pointer.current;
      if (drag?.id !== event.pointerId || drag.row !== event.currentTarget) return;
      drag.x = event.clientX; drag.y = event.clientY;
      if (surface === "dialog" && !suppressDialogClick.current) {
        if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
        suppressDialogClick.current = true;
        setDialogMovingTool(tool.id);
      }
      updateInsertion(drag);
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const drag = pointer.current;
      if (drag?.id !== event.pointerId || drag.row !== event.currentTarget) return;
      drag.x = event.clientX; drag.y = event.clientY;
      const drop = locateToolDrop(drag);
      if (surface === "dialog" && drop) suppressDialogClick.current = true;
      cancelMove();
      if (drop) reorder(tool.id, drop);
    },
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      if (pointer.current?.id === event.pointerId) cancelMove();
    },
  });
  const selectedTool = tools.find(tool => tool.id === menu?.id);
  const menuActions = (tool: WorkbenchTool): FileBrowserMenuAction[] => {
    const at = tools.findIndex(item => item.id === tool.id), separator = tool.kind === "separator", native = isTauriRuntime();
    return [
      ...(!separator ? [
        { label: tool.execution === "capture" ? "运行（不带参数）" : "打开应用", disabled: !native, run: () => onRun({ ...tool, arguments: "" }, context, true) },
        { label: "打开当前选中文件", disabled: !native || !context?.selected.length, run: () => { if (!context?.selected.length) return; const invocation = workbenchDropInvocation(tool, context, { rootId: context.rootId, rootName: "", parent: context.node, nodes: context.selected }); onRun(invocation.tool, invocation.context); } },
        { label: "使用配置参数运行", disabled: !native, run: () => onRun(tool, context) },
      ] : []),
      { label: separator ? "编辑分隔符" : "编辑工具", separator: !separator, run: () => configure(tool) },
      ...(!separator ? [{ label: "复制工具", run: () => persist([...tools.slice(0, at + 1), { ...tool, id: crypto.randomUUID(), name: `${tool.name.slice(0, 75)} 副本`, icon: { ...tool.icon } }, ...tools.slice(at + 1)]) }] : []),
      { label: "拖动调整位置", separator: true, disabled: tools.length < 2, run: () => setMovingTool(tool.id) },
      { label: "向左移动", disabled: at === 0, run: () => move(tool.id, -1) },
      { label: "向右移动", disabled: at === tools.length - 1, run: () => move(tool.id, 1) },
      ...(!separator ? [{ label: "在此前插入分隔符", run: () => persist([...tools.slice(0, at), { ...blank(), kind: "separator" as const, name: "分隔符" }, ...tools.slice(at)]) }] : []),
      { label: separator ? "删除分隔符" : "删除此工具", separator: true, danger: true, run: () => persist(tools.filter(item => item.id !== tool.id)) },
    ];
  };
  const iconNames = category === "其它" ? TOOLBAR_ICON_NAMES.filter(name => !Object.values(categories).flat().includes(name)) : TOOLBAR_ICON_NAMES.filter(name => categories[category as keyof typeof categories]?.includes(name));
  const showResult = () => { cancelMove(); onShowResult(); };
  useNativeMenuActions({
    "browser.custom": { run: () => configure() },
    "browser.tool-result": { run: showResult, enabled: hasResult },
  }, menuActive && !open);
  return <>
    {tools.map(tool => tool.kind === "separator" ? <span key={tool.id} {...reorderProps(tool)} role="separator" aria-orientation="vertical" aria-label={tool.name} className="workbench-tool-separator" tabIndex={0} title={`${tool.name} · 右键菜单 · Enter 修改`} onContextMenu={event => showMenu(event, tool)} onKeyDown={event => { if (event.key === "Enter" && !movingTool) configure(tool); }} /> : <button key={tool.id} {...reorderProps(tool)} type="button" aria-label={tool.name} title={!isTauriRuntime() ? `${tool.hint || tool.name}（命令仅桌面版可运行）` : !context ? `${tool.hint || tool.name}（当前未选择目录）` : tool.hint || tool.name} aria-disabled={!isTauriRuntime() || undefined} data-tool-drop={dropTool === tool.id || undefined} onDragOver={event => {
      if (!isTauriRuntime() || movingTool || !dragging?.current() || !event.dataTransfer.types.includes(BROWSER_DRAG_TYPE)) return;
      event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDropTool(tool.id);
    }} onDragLeave={() => setDropTool(null)} onDrop={event => {
      if (!isTauriRuntime() || movingTool) return;
      event.preventDefault(); setDropTool(null);
      const source = dragging?.take(event.dataTransfer.getData(BROWSER_DRAG_TYPE));
      if (!source) return;
      const invocation = workbenchDropInvocation(tool, context, source); onRun(invocation.tool, invocation.context);
    }} onClick={event => {
      const blocked = movingTool || (event.detail > 0 && suppressClick.current);
      suppressClick.current = false;
      if (blocked) return;
      if (event.ctrlKey && isMacPlatform()) {
        if (menu?.id !== tool.id) showMenu(event, tool);
        return;
      }
      if (!isTauriRuntime()) return;
      onRun({ ...tool, arguments: "" }, context, true);
    }} onContextMenu={event => showMenu(event, tool)} onDragStart={event => event.preventDefault()}><ToolIcon tool={tool} /></button>)}
    <button type="button" aria-label="添加工具" title="添加或配置工具栏工具" onClick={() => configure()}><ToolbarIcon name="addTool" /></button>
    {hasResult && <button type="button" aria-label="查看上次工具执行" title="查看正在运行或上次执行的工具" onClick={showResult}><ToolbarIcon name="toolOutput" /></button>}
    {movingTool && createPortal(<div className="workbench-tool-notice">
      <span role="status">拖动「{tools.find(tool => tool.id === movingTool)?.name}」调整位置。</span>
      <button className="btn-icon workbench-compact-dismiss" type="button" aria-label="取消移动工具" title="取消移动工具（Esc）" onClick={cancelMove}><ToolbarIcon name="close" /></button>
    </div>, document.body)}
    {notice && createPortal(<div className="workbench-tool-notice"><span role="status">{notice}</span><button className="btn-icon workbench-compact-dismiss" type="button" aria-label="关闭工具结果" onPointerDown={event => event.preventDefault()} onClick={() => setNotice("")}><ToolbarIcon name="close" /></button></div>, document.body)}
    {menu && selectedTool && <FileBrowserContextMenu target={menu} actions={menuActions(selectedTool)} close={() => setMenu(null)} />}
    {open && <WorkspaceDialog title="工具栏工具" onClose={closeConfig} className="workbench-tools-dialog" previewBackdrop><div className="workbench-tool-config">
      <aside aria-label="已配置工具">
        <button type="button" onClick={() => configure()}>新建工具</button>
        <div className="workbench-tool-config-list">
          {tools.map(tool => <button key={tool.id} type="button" {...reorderProps(tool, "dialog")} aria-pressed={draft.id === tool.id}
            onDragStart={event => event.preventDefault()} onClick={event => {
              const dragged = event.detail > 0 && suppressDialogClick.current;
              suppressDialogClick.current = false;
              if (!dragged) configure(tool);
            }}>
            {tool.kind === "separator" ? <span aria-hidden="true">│</span> : <ToolIcon tool={tool} />}
            <span>{tool.name}{tool.kind === "separator" ? "（分隔符）" : ""}</span>
            {tools.length > 1 && <span className="workbench-tool-reorder-grip" aria-hidden="true" title="拖动调整位置" />}
          </button>)}
        </div>
      </aside>
      <form ref={toolForm} id={formId} onSubmit={event => { event.preventDefault(); try { validateWorkbenchTool(draft); const next = tools.some(tool => tool.id === draft.id) ? tools.map(tool => tool.id === draft.id ? draft : tool) : [...tools, draft]; if (persist(next)) message("工具已保存"); } catch (cause) { setError(String(cause)); } }}>
        <label>名称<input aria-label="工具名称" value={draft.name} maxLength={80} required onChange={event => change({ name: event.target.value })} /></label>
        <label>工具类型<select aria-label="工具类型" value={draft.kind ?? "command"} onChange={event => change({ kind: event.target.value as WorkbenchTool["kind"], ...(event.target.value === "separator" && !draft.name ? { name: "分隔符" } : {}) })}><option value="command">命令按钮</option><option value="separator">竖线分隔符</option></select></label>
        {draft.kind !== "separator" && <>
        <label>执行方式<select aria-label="工具执行方式" value={draft.execution ?? "launch"} onChange={event => change({ execution: event.target.value as WorkbenchTool["execution"] })}><option value="launch">启动应用（独立运行）</option><option value="capture">命令行（捕获输出与退出码）</option></select></label>
        <label>命令<input aria-label="工具命令" value={draft.command} placeholder="程序名称或完整路径" required onChange={event => change({ command: event.target.value })} /></label>
        <label>配置运行及拖放参数<textarea aria-label="工具参数" value={draft.arguments} rows={4} placeholder="每行一个参数，无需引号" onChange={event => change({ arguments: event.target.value })} /></label>
        <p className="workbench-tool-help">{'单击：不带参数启动；右键可使用配置参数运行或打开选中文件；拖放：使用配置参数并传入拖入的文件，已有文件占位符时不重复追加。{path} 当前目录 · {file} 首个选中项完整路径 · {name} 名称 · {target} 另一栏目录 · {files} 选中路径（独占一行）。程序直接执行，不自动解析 shell；命令使用磁盘上的已保存文件。'}</p>
        <label>提示信息<input aria-label="工具提示" value={draft.hint} maxLength={256} onChange={event => change({ hint: event.target.value })} /></label>
        <label>图标来源<select aria-label="图标来源" value={draft.icon.kind} onChange={event => change({ icon: { kind: event.target.value as WorkbenchTool["icon"]["kind"], value: event.target.value === "preset" ? "plus" : event.target.value === "unicode" ? "⚙" : "" } })}><option value="preset">预置图标</option><option value="unicode">Unicode / Emoji</option><option value="image">导入图片</option></select></label>
        {draft.icon.kind === "preset" && <><select aria-label="图标分组" value={category} onChange={event => setCategory(event.target.value)}>{[...Object.keys(categories), "其它"].map(name => <option key={name}>{name}</option>)}</select><div className="workbench-icon-grid" role="group" aria-label="预置图标">{iconNames.map(name => <button type="button" key={name} aria-label={`使用图标 ${name}`} title={name} aria-pressed={draft.icon.value === name} onClick={() => change({ icon: { kind: "preset", value: name } })}><ToolbarIcon name={name} /></button>)}</div></>}
        {draft.icon.kind === "unicode" && <input aria-label="Unicode 图标" value={draft.icon.value} onChange={event => change({ icon: { kind: "unicode", value: event.target.value } })} />}
        {draft.icon.kind === "image" && <input type="file" aria-label="导入工具图标" accept="image/png,image/jpeg,image/gif,image/webp" onChange={event => { const file = event.target.files?.[0]; if (!file) return; if (file.size > 128 * 1024 || !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type)) { setError("请选择不超过 128 KiB 的 PNG/JPEG/GIF/WebP 图片。"); return; } imageReader.current?.abort(); const reader = new FileReader(), identity = draft.id; imageReader.current = reader; reader.onload = () => setDraft(current => current.id === identity ? { ...current, icon: { kind: "image", value: String(reader.result) } } : current); reader.onerror = () => setError("无法读取图标图片。"); reader.readAsDataURL(file); }} />}
        <div className="workbench-tool-icon-preview" aria-label="工具图标预览"><ToolIcon tool={draft} /></div>
        </>}
        {error && <p role="alert">{error}</p>}
      </form>
    </div><footer className="workbench-tool-config-actions">
      {tools.some(tool => tool.id === draft.id) && <>
        <button type="button" aria-label="工具向左移动" disabled={tools[0].id === draft.id} onClick={() => move(draft.id, -1)}>←</button>
        <button type="button" aria-label="工具向右移动" disabled={tools[tools.length - 1].id === draft.id} onClick={() => move(draft.id, 1)}>→</button>
        <button type="button" onClick={() => { if (persist(tools.filter(tool => tool.id !== draft.id))) setDraft(blank()); }}>删除工具</button>
      </>}
      <button type="button" onClick={closeConfig}>关闭</button><button type="submit" form={formId}>保存工具</button>
    </footer></WorkspaceDialog>}
  </>;
}
