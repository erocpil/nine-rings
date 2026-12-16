import type { DiskChange } from "../../lib/local-files/disk-changes";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { NotesContextMenu, type NotesMenuTarget } from "../../components/NotesContextMenu";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { copyToClipboard } from "../../lib/clipboard";
import { containingDirectory } from "./file-path-state";
import { documentTabLocations } from "../../lib/document-tab-locations";

export type EditorTab = { id: string; name: string; path?: string; remoteHost?: string; draft?: boolean; library?: boolean; directoryReview?: boolean; gitTooltip?: string; locationHint?: string };

export function distinguishEditorTabs(files: readonly EditorTab[]): EditorTab[] {
  const locations = documentTabLocations(files.map(file => {
    const directory = containingDirectory(file.path);
    const normalized = directory?.split(/[\\/]/).filter(Boolean).join("/");
    return { id: file.id, name: file.name, directory, fallback: file.library ? "文档库" : file.remoteHost ?? (normalized || (file.path ? "/" : "草稿")) };
  }));
  return files.map(file => locations.has(file.id) ? { ...file, locationHint: locations.get(file.id) } : file);
}

type Drop = { anchor: string; after: boolean };
type Drag = { id: string; pointerId: number; startX: number; startY: number; x: number; y: number; moved: boolean; drop?: Drop };

export function EditorFileTabs({ files, current, previous, dirty, changed, processing, widthChars, shrinkShortTabs, select, close, closeMany, discard, reorder, reveal, report, favoriteAction, onHoverProperties, onLeaveProperties, onDismissProperties, onOpenProperties, openSwitcher, switcherOpen }: {
  files: EditorTab[]; current: string | null; previous?: string; dirty: Record<string, boolean>; changed: DiskChange[];
  processing?: string;
  widthChars: number;
  shrinkShortTabs: boolean;
  select: (id: string) => void; close: (id: string) => void; closeMany: (ids: string[]) => void;
  discard: (id: string) => void; reorder: (id: string, anchor: string, after: boolean) => void;
  reveal: (id: string) => void; report: (error: unknown) => void;
  favoriteAction(id: string): { label: string; run(): void } | undefined;
  onHoverProperties(id: string, anchor: HTMLElement): void;
  onLeaveProperties(): void;
  onDismissProperties(): void;
  onOpenProperties(id: string, anchor: HTMLElement): void;
  openSwitcher(trigger: HTMLElement): void;
  switcherOpen: boolean;
}) {
  const [menu, setMenu] = useState<NotesMenuTarget | null>(null);
  const [move, setMove] = useState<{ id: string; address: string; error?: string }>();
  const moveInput = useRef<HTMLInputElement>(null);
  const moveTrigger = useRef<HTMLElement | null>(null);
  const [focusedTab, setFocusedTab] = useState<string>();
  const [overflow, setOverflow] = useState<string[]>([]);
  const hidden = new Set(overflow);
  const tabStop = files.some(file => file.id === focusedTab && !hidden.has(file.id)) ? focusedTab : current;
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = root.current;
    if (!list) return;
    const tabs = Array.from(list.querySelectorAll<HTMLElement>(":scope > [data-editor-tab-id]"));
    const measure = () => {
      const width = list.clientWidth;
      if (!width) return;
      const widths = tabs.map(tab => tab.getBoundingClientRect().width);
      const available = width - 36;
      const active = tabs.findIndex(tab => tab.dataset.editorTabId === current);
      let remaining = available - (widths[active] ?? 0);
      const next = widths.reduce<string[]>((result, size, index) => {
        if (index === active) return result;
        if (size <= remaining + 0.5) remaining -= size;
        else result.push(tabs[index].dataset.editorTabId!);
        return result;
      }, []);
      const overflow = widths.reduce((sum, size) => sum + size, 0) <= width + 0.5 ? [] : next;
      setOverflow(previous => previous.length === overflow.length && previous.every((id, index) => id === overflow[index]) ? previous : overflow);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    for (const tab of tabs) observer.observe(tab);
    return () => observer.disconnect();
  }, [current, files, widthChars, shrinkShortTabs]);
  const drag = useRef<Drag | null>(null);
  const [drop, setDrop] = useState<Drop>();
  const suppressClick = useRef(false);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(clickTimer.current), []);

  const locateDrop = (pointer: Drag, list: HTMLDivElement) => {
    const target = document.elementFromPoint(pointer.x, pointer.y)?.closest<HTMLElement>("[data-editor-tab-id]");
    let next: Drop | undefined;
    if (target?.parentElement === list && !target.hasAttribute("data-directory-review") && target.dataset.editorTabId && target.dataset.editorTabId !== pointer.id) {
      const bounds = target.getBoundingClientRect();
      const rightHalf = pointer.x >= bounds.left + bounds.width / 2;
      next = { anchor: target.dataset.editorTabId, after: rightHalf !== (getComputedStyle(list).direction === "rtl") };
    }
    if (next?.anchor !== pointer.drop?.anchor || next?.after !== pointer.drop?.after) {
      pointer.drop = next;
      setDrop(next);
    }
  };
  const finishDrag = (event: PointerEvent<HTMLButtonElement>, commit: boolean) => {
    const pointer = drag.current;
    if (!pointer || pointer.pointerId !== event.pointerId) return;
    if (pointer.moved && commit && root.current) {
      pointer.x = event.clientX; pointer.y = event.clientY;
      locateDrop(pointer, root.current);
      if (pointer.drop) reorder(pointer.id, pointer.drop.anchor, pointer.drop.after);
    }
    drag.current = null;
    setDrop(undefined);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    clickTimer.current = setTimeout(() => { suppressClick.current = false; }, 0);
  };
  const menuIndex = files.findIndex(file => file.id === menu?.id);
  const menuFile = files[menuIndex];
  const documentTabs = files.filter(file => !file.directoryReview);
  const documentIndex = documentTabs.findIndex(file => file.id === menuFile?.id);
  const path = menuFile?.path;
  const directory = containingDirectory(path);
  const copy = (text: string) => { void copyToClipboard(text, { reportFailure: true }).catch(report); };
  const recentOther = (id: string) => {
    const other = id === current ? previous : current;
    return documentTabs.find(file => file.id === other)?.id;
  };
  const moveTo = (id: string, address: string): boolean => {
    const index = documentTabs.findIndex(file => file.id === id);
    if (index < 0) return false;
    const value = address.trim();
    let anchor: string | undefined | null;
    let after = true;
    if (value === "#") {
      anchor = recentOther(id);
    } else if (value === "." || value === "$" || value === "" || /^\d+$/.test(value)) {
      const position = value === "." ? index + 1 : value === "$" || value === "" ? documentTabs.length : Number(value);
      after = position !== 0;
      anchor = documentTabs[Math.max(0, position - 1)]?.id;
    } else if (/^[+-]\d*$/.test(value)) {
      after = value.startsWith("+");
      const distance = value.length === 1 ? 1 : Number(value.slice(1));
      anchor = documentTabs[Math.max(0, Math.min(documentTabs.length - 1, index + (after ? distance : -distance)))]?.id;
    }
    if (!anchor) return false;
    if (anchor !== id) reorder(id, anchor, after);
    return true;
  };
  const overflowFiles = files.filter(file => hidden.has(file.id));
  const overflowProcessing = overflowFiles.find(file => file.id === processing);
  const favorite = menuFile && favoriteAction(menuFile.id);
  return <>
    <div className="workbench-editor-tab-strip">
    <div className="workbench-editor-tabs" ref={root} role="tablist" aria-label="编辑文件标签"
      data-shrink-short-tabs={shrinkShortTabs || undefined}
      style={{ "--editor-tab-name-width": `${widthChars}ch` } as CSSProperties} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTab(undefined);
    }} onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey ||
          !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.workbench-editor-tab:not([data-overflow]) > [role="tab"]'));
      const index = tabs.findIndex(tab => tab === event.target);
      if (index < 0) return;
      const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      event.preventDefault();
      tabs[next].focus();
    }}>
      {files.map(file => {
        const hasDiskChange = changed.some(item => item.id === file.id);
        return <div className="workbench-editor-tab" key={file.id} data-editor-tab-id={file.id}
          data-library={file.library || undefined} data-remote={file.remoteHost} data-directory-review={file.directoryReview || undefined} data-overflow={hidden.has(file.id) || undefined} aria-hidden={hidden.has(file.id) || undefined}
          data-disk-changed={hasDiskChange || undefined} data-active={file.id === current || undefined} data-close-processing={file.id === processing || undefined} data-drop-edge={drop?.anchor === file.id ? (drop.after ? "after" : "before") : undefined}>
          <button role="tab" type="button" aria-selected={file.id === current} tabIndex={file.id === tabStop ? 0 : -1} onFocus={() => setFocusedTab(file.id)}
            aria-description={[file.library && !file.locationHint && "文档库", file.remoteHost && `SSH · ${file.remoteHost}`, file.locationHint, hasDiskChange && "磁盘版本有变更", file.id === processing && "正在处理关闭"].filter(Boolean).join(" · ") || undefined}
            aria-label={`${dirty[file.id] ? "未保存 " : ""}${file.name}`}
            data-tooltip-label={file.gitTooltip ? file.directoryReview ? file.name : `Git Review · ${file.name}` : undefined}
            data-tooltip-detail={file.gitTooltip} data-tooltip-align={file.gitTooltip ? "start" : undefined}
            onPointerEnter={event => {
              if (file.gitTooltip) onDismissProperties();
              else if (!file.directoryReview && !drag.current && event.pointerType === "mouse") onHoverProperties(file.id, event.currentTarget);
            }}
            onPointerLeave={onLeaveProperties}
            onPointerDown={event => {
              onDismissProperties();
              if (file.directoryReview || event.button !== 0 || event.pointerType === "touch") return;
              clearTimeout(clickTimer.current);
              suppressClick.current = false;
              drag.current = { id: file.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moved: false };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => {
              const pointer = drag.current;
              if (!pointer || pointer.pointerId !== event.pointerId || !(event.buttons & 1)) return;
              pointer.x = event.clientX; pointer.y = event.clientY;
              if (!pointer.moved && Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) >= 6) {
                pointer.moved = true;
                suppressClick.current = true;
              }
              if (pointer.moved && root.current) locateDrop(pointer, root.current);
            }}
            onPointerUp={event => finishDrag(event, true)}
            onPointerCancel={event => finishDrag(event, false)}
            onLostPointerCapture={event => finishDrag(event, false)}
            onClick={event => { if (suppressClick.current && event.detail > 0) { event.preventDefault(); return; } select(file.id); }}
            onAuxClick={event => { if (event.button === 1) { event.preventDefault(); close(file.id); } }}
            onKeyDown={event => {
              if (file.directoryReview || event.nativeEvent.isComposing || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              const shortcuts: Record<string, string> = { ArrowLeft: "-", ArrowRight: "+", Home: "0", End: "$" };
              const address = shortcuts[event.key];
              if (!address) return;
              event.preventDefault();
              moveTo(file.id, address);
            }}
            onContextMenu={event => { onDismissProperties(); event.preventDefault(); setMenu({ id: file.id, x: event.clientX, y: event.clientY, title: file.name, trigger: event.currentTarget }); }}>
            {file.library && <ToolbarIcon name="book" />}{file.remoteHost && <ToolbarIcon name="remoteConnection" />}{dirty[file.id] && <span aria-hidden="true">●</span>}{hasDiskChange && <span className="disk-change-badge" aria-hidden="true">↻</span>}
            <span className="workbench-editor-tab-label">
              <span className="workbench-editor-tab-name">{file.name}</span>
              {file.locationHint && <small className="workbench-editor-tab-location">{file.locationHint}</small>}
            </span>
          </button>
          <button type="button" className="btn-icon" aria-label={`关闭 ${file.name}`} onClick={() => close(file.id)}><ToolbarIcon name="close" /></button>
        </div>;
      })}
    </div>
      {overflowFiles.length > 0 && <button type="button" className="btn-icon workbench-tab-overflow" aria-label="更多文件标签" title={`更多文件标签（${overflowFiles.length}）`}
        data-close-processing={Boolean(overflowProcessing) || undefined} aria-description={overflowProcessing ? `正在处理 ${overflowProcessing.name}` : undefined}
        aria-haspopup="dialog" aria-expanded={switcherOpen} onClick={event => openSwitcher(event.currentTarget)}><ToolbarIcon name="chevronDown" /></button>}
    </div>
    {menu && menuFile && <NotesContextMenu label="编辑文件标签菜单" target={menu} close={() => setMenu(null)} actions={[
      ...(!menuFile.directoryReview ? [
        { label: "文档属性", run: () => { if (menu.trigger) onOpenProperties(menuFile.id, menu.trigger); } },
        ...(menuFile.library ? [{ label: "复制标题", run: () => copy(menuFile.name) }] : [
          { label: "在文件浏览中显示", disabled: !path, run: () => reveal(menuFile.id) },
          { label: "复制文件名", run: () => copy(menuFile.name) },
          { label: "复制路径", disabled: !directory, run: () => { if (directory) copy(directory); } },
          { label: "复制完整路径", disabled: !path, run: () => { if (path) copy(path); } },
          ...(favorite ? [favorite] : []),
        ]),
        { label: "向左移动标签", separator: true, disabled: documentIndex === 0, run: () => { moveTo(menuFile.id, "-"); } },
        { label: "向右移动标签", disabled: documentIndex === documentTabs.length - 1, run: () => { moveTo(menuFile.id, "+"); } },
        { label: "移动到最前", disabled: documentIndex === 0, run: () => { moveTo(menuFile.id, "0"); } },
        { label: "移动到最后", disabled: documentIndex === documentTabs.length - 1, run: () => { moveTo(menuFile.id, "$"); } },
        { label: "移动到最近访问的标签之后", disabled: !recentOther(menuFile.id) || documentTabs[documentIndex - 1]?.id === recentOther(menuFile.id), run: () => { moveTo(menuFile.id, "#"); } },
        { label: "指定移动位置…", disabled: documentTabs.length < 2, run: () => { moveTrigger.current = menu.trigger; setMove({ id: menuFile.id, address: "" }); } },
      ] : path ? [{ label: "复制目录路径", run: () => copy(path) }] : []),
      { label: menuFile.directoryReview || menuFile.library ? "关闭此标签" : "关闭此文件", separator: true, run: () => close(menuFile.id) },
      { label: "关闭其它标签", disabled: files.length <= 1, run: () => closeMany(files.filter(file => file.id !== menuFile.id).map(file => file.id)) },
      { label: "关闭右侧标签", disabled: menuIndex === files.length - 1, run: () => closeMany(files.slice(menuIndex + 1).map(file => file.id)) },
      ...(menuFile.draft ? [{ label: "删除本机编辑草稿…", separator: true, danger: true, run: () => discard(menuFile.id) }] : []),
    ]} />}
    {move && <WorkspaceDialog title="移动文件标签" initialFocusRef={moveInput} restoreFocusRef={moveTrigger} onClose={() => setMove(undefined)}>
      <form onSubmit={event => {
        event.preventDefault();
        if (moveTo(move.id, move.address)) setMove(undefined);
        else setMove({ ...move, error: "位置无效，或最近访问的标签已关闭。" });
      }}>
        <label>移动位置<input ref={moveInput} value={move.address} onChange={event => setMove({ id: move.id, address: event.target.value })} /></label>
        <p>输入 0 移到最前，$ 移到最后，N 移到第 N 个标签之后。+N 和 -N 向右或向左移 N 位，# 移到最近访问的标签之后。</p>
        {move.error && <p role="alert">{move.error}</p>}
        <footer><button type="button" onClick={() => setMove(undefined)}>取消</button><button type="submit">移动</button></footer>
      </form>
    </WorkspaceDialog>}
  </>;
}
