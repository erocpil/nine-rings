import { FileBrowserDirectorySettings, useDirectoryLayout } from "./FileBrowserDirectorySettings";
import { DirectoryButton, type DirectoryAction, useDirectoryButtonSlots, type DirectoryTool } from "./FileBrowserDirectoryTools";
import { fitDirectoryButtons } from "../lib/local-files/browser-directory-tools";
import { useBrowserShortcuts } from "../hooks/useBrowserShortcuts";
import { useNativeMenuActions } from "../hooks/useNativeMenuActions";
import { browserShortcutAction, displayBrowserShortcut } from "../lib/local-files/browser-shortcuts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useId, type ReactNode } from "react";
import { useFileBrowserHost } from "./FileBrowserHost";
import type { FileRoot } from "../lib/local-files/file-model";
import { BROWSER_FAVORITES_EVENT, BROWSER_FAVORITES_KEY, homeForDirectoryInput, readBrowserFavorites, resolveBrowserDirectoryInput, saveBrowserFavorites } from "../lib/local-files/browser-preferences";
import { browserLocation, type BrowserPaneState } from "../lib/local-files/browser-state";
import { NotesContextMenu, type NotesMenuTarget } from "./NotesContextMenu";
import { FileBrowserContextMenu } from "./FileBrowserContextMenu";
import { FileBrowserFilterSettings } from "./FileBrowserFilterSettings";
import type { FileListFilterInput } from "../lib/local-files/file-list-filter";
import { ToolbarIcon } from "./ToolbarIcon";
import type { BrowserDirectoryProvider } from "../lib/local-files/browser-contract";

export function FileBrowserLocations({ pane, roots, visible, provider, onNavigate, onHistory, onError, breadcrumbs, filter, leading, navigation, directoryTools, compact, applicationMenu = false }: {
  navigation?: DirectoryTool[];
  breadcrumbs?: ReactNode; leading?: ReactNode; directoryTools?: DirectoryAction[]; compact?: boolean; filter?: { value: string; settings: FileListFilterInput; active: boolean; onChange(value: string): void; onSettings(settings: FileListFilterInput): void; onClear(): void };
  pane: BrowserPaneState; roots: FileRoot[]; visible: boolean; provider: BrowserDirectoryProvider; applicationMenu?: boolean;
  onNavigate: (rootId: string, node: string) => void; onHistory: (index: number) => void; onError: (message: string) => void;
}) {
  const workspace = useFileBrowserHost();
  const { shortcuts, mac } = useBrowserShortcuts(workspace.settings, compact);
  const location = browserLocation(pane), rootId = location?.rootId ?? "", node = location?.node ?? "";
  const [value, setValue] = useState(node), [busy, setBusy] = useState(false), [favorites, setFavorites] = useState(() => readBrowserFavorites(workspace.settings));
  const [menu, setMenu] = useState<{ kind: "history" | "favorites"; target: NotesMenuTarget } | null>(null);
  const [tools, setTools] = useState<NotesMenuTarget | null>(null);
  const [editing, setEditing] = useState(false), [filterOpen, setFilterOpen] = useState(false);
  const [filterSettingsOpen, setFilterSettingsOpen] = useState(false);
  const pathInput = useRef<HTMLInputElement>(null), filterInput = useRef<HTMLInputElement>(null);
  const address = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null), filterButton = useRef<HTMLButtonElement>(null), filterHost = useRef<HTMLDivElement>(null);
  const filterId = useId();
  const form = useRef<HTMLFormElement>(null);
  const { layout } = useDirectoryLayout();
  const [customizing, setCustomizing] = useState(false);
  const filterVisible = Boolean(filter && (layout.filter || filter.active || filterOpen || filterSettingsOpen));
  const { slots, more } = useDirectoryButtonSlots(form, compact, filterVisible);
  const hasBreadcrumbs = Boolean(breadcrumbs), hasFilter = Boolean(filter);
  const editPath = useCallback(() => { setMenu(null); setFilterOpen(false); setEditing(true); pathInput.current?.focus(); pathInput.current?.select(); }, []);
  const showFilter = useCallback(() => {
    setMenu(null); setFilterOpen(true);
    const input = filterInput.current ?? form.current?.closest(".file-browser-pane")?.querySelector<HTMLInputElement>('input[aria-label="过滤文件名称"]');
    input?.focus(); input?.select();
  }, []);
  useEffect(() => {
    const paneElement = form.current?.closest(".file-browser-pane");
    if (!paneElement || !visible || !rootId) return;
    const shortcut = (event: Event) => {
      const key = event as KeyboardEvent;
      if (key.keyCode === 229 || key.getModifierState("AltGraph")) return;
      const action = browserShortcutAction(key, shortcuts, mac, workspace.shortcutReservations?.());
      if (action === "address") {
        key.preventDefault(); key.stopPropagation(); editPath();
      } else if (action === "filter") {
        key.preventDefault(); key.stopPropagation(); showFilter();
      }
    };
    // Scope shortcuts to this pane, before they reach browser/app handlers.
    paneElement.addEventListener("keydown", shortcut);
    return () => paneElement.removeEventListener("keydown", shortcut);
  }, [visible, rootId, hasBreadcrumbs, hasFilter, shortcuts, mac, workspace, editPath, showFilter]);
  useLayoutEffect(() => { if (editing) { pathInput.current?.focus(); pathInput.current?.select(); } }, [editing]);
  useLayoutEffect(() => {
    if (!filterOpen || !filterHost.current || !filterInput.current) return;
    const pane = filterHost.current.closest(".file-browser-pane");
    const measure = () => {
      if (!filterHost.current || !filterInput.current) return;
      const anchor = filterHost.current.getBoundingClientRect(), bounds = pane?.getBoundingClientRect();
      filterInput.current.style.width = `${Math.max(70, Math.min(230, anchor.left - (bounds?.left ?? 0) - 12))}px`;
    };
    measure(); filterInput.current.focus();
    const observer = new ResizeObserver(measure);
    if (pane) observer.observe(pane);
    return () => observer.disconnect();
  }, [filterOpen, slots]);
  useEffect(() => {
    if (!filterOpen) return;
    const outside = (event: PointerEvent) => { if (!filterHost.current?.contains(event.target as Node)) setFilterOpen(false); };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [filterOpen]);
  const controller = useRef<AbortController | null>(null);
  useLayoutEffect(() => { setValue(node); setEditing(false); }, [rootId, node]);
  useEffect(() => { controller.current?.abort(); setBusy(false); setMenu(null); setTools(null); setFilterOpen(false); setFilterSettingsOpen(false); return () => controller.current?.abort(); }, [rootId, node, visible]);
  useEffect(() => {
    const changed = () => setFavorites(readBrowserFavorites(workspace.settings));
    const storage = (event: StorageEvent) => { if (event.key === null || event.key.endsWith(BROWSER_FAVORITES_KEY)) changed(); };
    window.addEventListener(BROWSER_FAVORITES_EVENT, changed); window.addEventListener("storage", storage);
    return () => { window.removeEventListener(BROWSER_FAVORITES_EVENT, changed); window.removeEventListener("storage", storage); };
  }, [workspace]);
  const starred = favorites.some(item => item.rootId === rootId && item.node === node);
  const pathName = (id: string, path: string) => `${roots.find(root => root.id === id)?.name ?? "需重新授权"}/${path}`;
  const openMenu = (kind: "history" | "favorites", trigger: HTMLElement) => {
    if (menu?.kind === kind) { setMenu(null); return; }
    const rect = trigger.getBoundingClientRect(); setMenu({ kind, target: { id: kind, title: kind, x: rect.left, y: rect.bottom, trigger } });
  };
  const submit = async () => {
    controller.current?.abort(); const operation = new AbortController(); controller.current = operation; setBusy(true);
    try {
      const home = await homeForDirectoryInput(value, rootId, roots, workspace.homeDirectory);
      operation.signal.throwIfAborted();
      const absolute = home !== undefined || /^(?:\/|\\|[a-z]:[\\/])/i.test(value.trim());
      let paths: Array<{ id: string; path: string }> = [];
      if (absolute) {
        if (!workspace.absolutePaths) throw new Error("浏览器不能获取本机完整目录路径，请输入授权根内相对路径");
        const results = await Promise.allSettled(roots.map(async root => ({ id: root.id, path: await workspace.displayPath(root.id, "") })));
        paths = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
      }
      operation.signal.throwIfAborted();
      const target = resolveBrowserDirectoryInput(value, rootId, paths, home);
      await provider.page(target.rootId, target.node, 0, { sort: "name", showHidden: true, query: "" }, operation.signal);
      operation.signal.throwIfAborted(); setEditing(false); onNavigate(target.rootId, target.node);
    } catch (error) { if (!operation.signal.aborted) onError(String(error)); }
    finally { if (!operation.signal.aborted) setBusy(false); }
  };
  const save = (next: typeof favorites) => { try { saveBrowserFavorites(next, workspace.settings); } catch (error) { onError(String(error)); } };
  const historyActions = pane.history.map((entry, index) => ({ label: `${index === pane.index ? "✓ " : ""}${pathName(entry.rootId, entry.node)} · ${index + 1}`, disabled: !roots.some(root => root.id === entry.rootId), run: () => onHistory(index) })).reverse();
  const favoriteActions = [
    ...favorites.map(item => ({ label: pathName(item.rootId, item.node), disabled: !roots.some(root => root.id === item.rootId), run: () => onNavigate(item.rootId, item.node) })),
    { label: "清理已撤销授权的常用目录", disabled: !favorites.some(item => !roots.some(root => root.id === item.rootId)), run: () => save(favorites.filter(item => roots.some(root => root.id === item.rootId))) },
  ];
  const toggleFavorite = () => {
    const current = readBrowserFavorites(workspace.settings);
    const other = current.filter(item => item.rootId !== rootId || item.node !== node);
    save(other.length !== current.length ? other : [...current, { rootId, node, rootLabel: roots.find(root => root.id === rootId)?.name }]);
  };
  const closeFilter = () => { setFilterOpen(false); if (filter?.active) filter.onClear(); (layout.filter ? filterButton.current : more.current)?.focus({ preventScroll: true }); };
  useNativeMenuActions({
    "browser.address": { run: editPath, enabled: !busy },
    "browser.filter": { run: showFilter, enabled: hasFilter },
    "browser.path-history": { run: () => { if (address.current) openMenu("history", address.current); }, enabled: pane.history.length > 0 },
    "browser.favorites": { run: () => { if (address.current) openMenu("favorites", address.current); }, enabled: favorites.length > 0 },
    "browser.favorite": { run: toggleFavorite, checked: starred },
  }, applicationMenu && visible && Boolean(rootId) && !filterSettingsOpen);
  const additional: DirectoryAction[] = [
    ...directoryTools ?? [],
    { id: "history", label: "路径历史", disabled: !pane.history.length, children: historyActions, separator: true },
    { id: "favorite", label: "收藏当前目录", disabled: !rootId, checked: starred, run: toggleFavorite },
    { id: "favorites", label: "常用目录", disabled: !favorites.length, children: favoriteActions },
  ];
  const commands = [...navigation ?? [], ...additional];
  const candidates = layout.order.flatMap(id => {
    const command = commands.find(action => action.id === id);
    return command?.id ? [{ ...command, id: command.id }] : [];
  });
  const { visible: shown } = fitDirectoryButtons(candidates, slots);
  const inline = new Set(shown.map(item => item.id));
  const renderGroup = (beforePath: boolean) => shown.filter(tool =>
    (layout.order.indexOf(tool.id) < layout.order.indexOf("path")) === beforePath
  ).map((tool, index) => <DirectoryButton key={tool.id} tool={tool} divider={index > 0 && layout.dividers.includes(tool.id)}
    expanded={tools?.id === tool.id} onOpen={trigger => {
      const bounds = trigger.getBoundingClientRect();
      setTools(tools?.id === tool.id ? null : { id: tool.id, title: tool.label, x: bounds.left, y: bounds.bottom, trigger });
    }} />);
  const popup = tools && tools.id !== "directory-tools" ? additional.find(item => item.id === tools.id) : null;
  useLayoutEffect(() => {
    if (tools && !tools.trigger.isConnected) {
      setTools(null);
      more.current?.focus({ preventScroll: true });
    }
  }, [tools, slots, layout, more]);
  const openSettings = () => { setTools(null); setCustomizing(true); };
  const actions: DirectoryAction[] = [
    ...additional,
    ...(navigation ?? []).filter(tool => !inline.has(tool.id)),
    ...(!filterVisible && filter ? [{ label: "过滤名称", disabled: !rootId, run: showFilter }] : []),
    { label: "自定义目录工具栏", separator: true, run: openSettings },
  ];
  return <form ref={form} onContextMenu={event => {
    if (!compact || !(event.target instanceof Element) || !form.current?.contains(event.target)
      || event.target.closest(".file-browser-address, input, textarea")) return;
    event.preventDefault(); event.stopPropagation(); openSettings();
  }} className="file-browser-path" data-merged={compact || undefined} onSubmit={event => { event.preventDefault(); void submit(); }}>
    {leading}
    {renderGroup(true)}
    <div ref={address} tabIndex={compact && !editing ? 0 : undefined} className={breadcrumbs ? "file-browser-address" : "file-browser-path-input"} onDoubleClick={event => { if (breadcrumbs && !editing && !(event.target as Element).closest("button")) setEditing(true); }}>
      {breadcrumbs && !editing ? <div className="file-browser-address-breadcrumbs" onClick={event => { if (!(event.target as Element).closest("button")) setEditing(true); }}>{breadcrumbs}</div> : <input ref={pathInput} aria-label="根内相对路径" value={value} disabled={!rootId} aria-busy={busy} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (compact && event.key === "Enter") { event.preventDefault(); if (!busy) void submit(); } if (breadcrumbs && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); controller.current?.abort(); setBusy(false); setValue(node); setEditing(false); (editButton.current ?? address.current)?.focus({ preventScroll: true }); } }} onChange={event => { controller.current?.abort(); setBusy(false); setValue(event.target.value); }} placeholder="相对路径；桌面版也可粘贴已授权目录的完整路径" />}
    </div>
    {!compact && <button ref={editButton} type={breadcrumbs && !editing ? "button" : "submit"} className="btn-icon" aria-label={breadcrumbs && !editing ? "编辑路径" : "前往路径"} title={breadcrumbs && !editing ? `编辑路径${shortcuts.address.length ? `（${shortcuts.address.map(key => displayBrowserShortcut(key, mac)).join(" / ")}）` : ""}` : "验证并前往路径"} disabled={!rootId || busy} onClick={event => { if (breadcrumbs && !editing) { event.preventDefault(); setMenu(null); setEditing(true); } }}><ToolbarIcon name={breadcrumbs && !editing ? "edit" : "check"} /></button>}
    {renderGroup(false)}
    {filterVisible && filter && <div ref={filterHost} className="file-browser-filter-tool">
      <button ref={filterButton} type="button" className="btn-icon" aria-label="过滤名称" title={`过滤名称${filter.value ? `：${filter.value}` : ""}${shortcuts.filter.length ? `（${shortcuts.filter.map(key => displayBrowserShortcut(key, mac)).join(" / ")}）` : ""}`} aria-expanded={filterOpen} aria-controls={filterId} aria-pressed={filter.active} disabled={!rootId} onClick={() => { setMenu(null); if (filterOpen) closeFilter(); else setFilterOpen(true); }}><ToolbarIcon name="filter" /></button>
      {filterOpen && <><button type="button" className="btn-icon" aria-label="筛选选项" title="筛选选项" aria-haspopup="dialog"
        onClick={() => { setFilterOpen(false); setFilterSettingsOpen(true); }}><ToolbarIcon name="sliders" /></button>
      <input ref={filterInput} id={filterId} className="file-browser-filter-input" type="search" aria-label="过滤文件名称" placeholder="过滤名称" value={filter.value} onChange={event => filter.onChange(event.target.value)} onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeFilter(); }
        if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); setFilterOpen(false); form.current?.closest(".file-browser-pane")?.querySelector<HTMLElement>(".file-browser-list")?.focus({ preventScroll: true }); }
      }} /></>}
      {filterSettingsOpen && <FileBrowserFilterSettings value={filter.settings} onApply={filter.onSettings}
        onClose={() => setFilterSettingsOpen(false)} restoreFocusRef={filterButton} /> }
    </div>}
    {compact ? <>
      <button ref={more} type="button" className="btn-icon" aria-label="目录工具" title="目录工具" aria-haspopup="menu" aria-expanded={tools?.id === "directory-tools"} onClick={event => {
        const trigger = event.currentTarget, bounds = trigger.getBoundingClientRect();
        setTools(tools?.id === "directory-tools" ? null : { id: "directory-tools", title: "目录工具", x: bounds.left, y: bounds.bottom, trigger });
      }}><ToolbarIcon name="chevronDown" /></button>
      {tools && visible && <FileBrowserContextMenu key={tools.id} label={tools.title} target={tools} ignoreTrigger
        close={() => { setTools(null); if (!tools.trigger.isConnected) more.current?.focus(); }} actions={popup?.children ?? actions} />}
      {customizing && visible && <FileBrowserDirectorySettings restore={more} onClose={() => setCustomizing(false)} />}
    </> : <>
      <button type="button" className="btn-icon" aria-label="路径历史" title="当前标签的路径历史" disabled={!pane.history.length} onClick={event => openMenu("history", event.currentTarget)}><ToolbarIcon name="history" /></button>
      <button type="button" className="btn-icon" aria-label="收藏当前目录" title={starred ? "移除当前常用目录" : "收藏当前目录"} aria-pressed={starred} disabled={!rootId} onClick={toggleFavorite}><ToolbarIcon name="star" /></button>
      <button type="button" className="btn-icon" aria-label="常用目录" title="打开常用目录" disabled={!favorites.length} onClick={event => openMenu("favorites", event.currentTarget)}><ToolbarIcon name="chevronDown" /></button>
    </>}
    {menu && visible && <NotesContextMenu ignoreTrigger label={menu.kind === "history" ? "路径历史" : "常用目录"} target={menu.target} close={() => setMenu(null)} actions={menu.kind === "history" ? historyActions : favoriteActions} />}
  </form>;
}
