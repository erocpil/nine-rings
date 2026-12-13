import { PanelPreferencesContext } from "../../components/PanelPreferencesContext";
import { DocumentImageViewerProvider } from "../../components/DocumentImageViewerProvider";
import { browserPanelPreferences } from "../../lib/browser-panel-preferences";
import type { MarkdownMoveBatch } from "./MarkdownLinkUpdateDialog";
import type { FileRoot, LocalFileSnapshot } from "../../lib/local-files/file-model";
import { LinkHistory, type LinkDestination, type LinkRequest, type LinkViewPosition } from "./link-navigation";
import type { LocalMarkdownLink } from "../../lib/local-files/markdown-links";
import { installWorkbenchToolbarPreferences, TOOLBAR_PREFERENCES_ERROR, TOOLBAR_PREFERENCES_KEY } from "./toolbar-preferences";
import { bufferDocumentPort, reopenBufferDocuments } from "./buffer-documents";
import { useEdgeScrollbars } from "../../hooks/useEdgeScrollbars";
import { openWorkbenchEditor, showWorkbenchEditor, showWorkbenchManual, workbenchWindowRole, notifyEditorSaved, readEditorPresence, type WorkbenchEditorPresence } from "./editor-window";
import { useDirectoryShell } from "./DirectoryShell";
import { useToolExecution } from "./ToolExecution";
import { CustomTools } from "./CustomTools";
import { parseWorkbenchTools, TOOLS_KEY } from "./custom-tools";
import type { BrowserToolContext } from "../../lib/local-files/browser-tool-context";
import { isWorkbenchMedia, nextWorkbenchPreview } from "./preview-navigation";
import { APPEARANCE_STORAGE_KEYS, WorkbenchAppearanceButton, useWorkbenchAppearance } from "./Palette";
import { useBrowserGit } from "./git/BrowserGit";
import { RemoteConnectionDialog } from "./RemoteConnectionDialog";
import { isRemoteRoot } from "./remote-files";
import { GitSettingsField } from "./git/settings";
import { SelectionHoverToolbar } from "../../components/SelectionHoverToolbar";
import { QuickTooltips } from "../../components/QuickTooltips";
import { WorkbenchMenuBar } from "./WorkbenchMenuBar";
import { installWorkbenchApplicationMenu, installWorkbenchViewMenu } from "./native-view-menu";
import { workbenchMenuShortcuts } from "./menu-catalog";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { FileBrowserWorkspace } from "../../components/FileBrowserWorkspace";
import { FileBrowserQuickPreview } from "../../components/FileBrowserQuickPreview";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import type { BrowserFileOpen } from "../../lib/local-files/browser-contract";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import type { LocalFileDraft } from "../../lib/local-files/recovery";
import { exportLocalSource } from "../../lib/local-files/source-download";
import { isMacPlatform, isPrimaryShortcutModifier, SELECT_FOCUSED_CONTENT_EVENT } from "../../lib/shortcuts";
import { isTauriRuntime } from "../../lib/runtime";
import { hasWorkbenchModal, installWorkbenchClose, type WorkbenchCloseRequest } from "./native-lifecycle";
import { createWorkbenchHost } from "./host";
import type { WorkbenchDraftBlock } from "./operations";
import { useEditorCommandShortcuts } from "../../hooks/useEditorCommandShortcuts";
import { useNativeMenuActions } from "../../hooks/useNativeMenuActions";
import { useReopenClosedTab } from "./useReopenClosedTab";
import { scopeEditorDisplayStorage } from "../../lib/local-files/editor-display-storage";
import { BLOCK_DISPLAY_STORAGE_KEYS } from "../../lib/block-display-settings";
import { DOCUMENT_WORKSPACE_STORAGE_KEYS } from "../../lib/document-workspace-layout";
import { WORKSPACE_LAYOUT_STORAGE_KEYS } from "../../lib/workspace-layout";
import { browserSettings } from "../../lib/local-files/browser-settings";
import { CROSS_SETTINGS_PREFIX, migrateCrossSettings } from "./storage";
import { EDITOR_SETTINGS_KEY } from "./editor-settings";
import { TYPOGRAPHY_KEY } from "./typography";
import "../../styles.css";
import "./workbench.css";

const SourceView = lazy(() => import("./SourceView").then(module => ({ default: module.WorkbenchSourceView })));
// A single host lifetime survives React renders; no builtin app bootstrap runs.
let nativeClose: ((confirm: () => void) => void) | null = null;
let nativeHint: ((message: string) => void) | null = null;
let nativeError: ((cause: unknown) => void) | null = null;
type DirectoryReveal = { rootId: string; node: string; directory?: boolean };
let revealFile: ((file: DirectoryReveal) => void) | undefined;
let nativeViewMenuAvailable = false;
let removeNativeViewMenu: (() => void) | undefined;
let removeNativeApplicationMenu: (() => void) | undefined;
let removeNativeClose: (() => void) | undefined;
const removeNativeFileEvents: Array<() => void> = [];
let editorPresent = false, editorPresenceRevision = -1;
let updateEditorPresence: ((value: boolean) => void) | undefined;
let nativeRole: "browser" | "editor" | undefined;
let showFile: (file: BrowserFileOpen) => void | Promise<void>;
const host = createWorkbenchHost(file => showFile(file), async (rootId, node) => { if (nativeRole === "editor") await notifyEditorSaved(rootId, node); }, () => nativeRole !== "browser" || !editorPresent, () => nativeRole !== "editor");
let removeToolbarPreferences: (() => void) | undefined;
window.addEventListener("pagehide", event => { if (!event.persisted) { removeToolbarPreferences?.(); removeNativeViewMenu?.(); removeNativeApplicationMenu?.(); removeNativeClose?.(); removeNativeFileEvents.forEach(stop => stop()); host.dispose(); } });
const MarkdownLinkUpdateDialog = lazy(() => import("./MarkdownLinkUpdateDialog").then(module => ({ default: module.MarkdownLinkUpdateDialog })));
function Cross() {
  useEdgeScrollbars();
  const showManual = () => showWorkbenchManual().catch(cause => setNativeNotice(`无法打开用户手册：${String(cause)}`));
  const [editorOpen, setEditorOpen] = useState(editorPresent);
  updateEditorPresence = setEditorOpen;
  useWorkbenchAppearance(host.workspace.settings);
  const execution = useToolExecution(host.operations.assertIdle);
  const shell = useDirectoryShell(host.workspace.displayPath, host.operations.assertIdle);
  const [toolContext, setToolContext] = useState<BrowserToolContext | null>(null);
  const [customTools, setCustomTools] = useState(() => { try { return parseWorkbenchTools(host.workspace.settings.getItem(TOOLS_KEY)); } catch { return []; } });
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (host.operations.busy()) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, []);
  const [reveal, setReveal] = useState<DirectoryReveal>();
  revealFile = setReveal;
  const [file, setFile] = useState<BrowserFileOpen | null>(null);
  const [remoteDialog, setRemoteDialog] = useState(false);
  const [remoteDirectory, setRemoteDirectory] = useState<{ root: FileRoot; side: 0 | 1 }>();
  const remoteAvailable = nativeRole === "browser" && !file;
  const showRemote = () => { if (remoteAvailable && !hasWorkbenchModal()) setRemoteDialog(true); };
  const returnTarget = useRef<HTMLElement | null>(null), restoreList = useRef(false);
  const returnScroll = useRef({ top: 0, left: 0 });
  showFile = request => {
    if (nativeRole === "browser" && !isWorkbenchMedia(request.node.name)) return openWorkbenchEditor(request);
    const active = document.activeElement;
    returnTarget.current = active instanceof HTMLElement ? active.closest<HTMLElement>(".file-browser-list") : null;
    returnTarget.current ??= document.querySelector<HTMLElement>(".file-browser-pane.is-active .file-browser-list");
    returnScroll.current = { top: returnTarget.current?.scrollTop ?? 0, left: returnTarget.current?.scrollLeft ?? 0 };
    setLinkRequest(undefined);
    setFile(request);
  };
  const linkHistory = useRef(new LinkHistory<BrowserFileOpen>());
  const linkSerial = useRef(0);
  const [linkRequest, setLinkRequest] = useState<LinkRequest>();
  const sameLinkFile = (a: BrowserFileOpen, b: BrowserFileOpen) => a.rootId === b.rootId && a.node.id === b.node.id;
  const presentLink = (target: BrowserFileOpen, destination: LinkDestination) => {
    setFile(target);
    setLinkRequest({ ...destination, serial: ++linkSerial.current });
  };
  const followLink = async (target: LocalMarkdownLink, position: LinkViewPosition, leave: (next: () => void) => void) => {
    if (!file) return;
    if (file.node.id === target.node) {
      const destination = { file, fragment: target.fragment, start: !target.fragment };
      linkHistory.current.record({ file, position }, destination, sameLinkFile);
      presentLink(file, destination);
      return;
    }
    const snapshot = await host.source.read(file.rootId, target.node);
    const next = { rootId: file.rootId, rootName: file.rootName, node: {
      id: target.node, name: target.node.slice(target.node.lastIndexOf("/") + 1), directory: false,
      size: snapshot.size, modifiedMs: snapshot.modifiedMs,
    } };
    leave(() => {
      const destination = { file: next, fragment: target.fragment };
      linkHistory.current.record({ file, position }, destination, sameLinkFile);
      presentLink(next, destination);
    });
  };
  const traverseLinks = (direction: -1 | 1, position: LinkViewPosition, leave: (next: () => void) => void) => {
    if (!file) return;
    const target = linkHistory.current.target(direction);
    if (!target) return;
    const navigate = () => {
      linkHistory.current.commit(direction, { file, position }, sameLinkFile);
      presentLink(target.file, target);
    };
    if (sameLinkFile(file, target.file)) navigate();
    else leave(navigate);
  };
  const closeFile = useCallback(() => { restoreList.current = true; setLinkRequest(undefined); setFile(null); }, []);
  useLayoutEffect(() => {
    if (file || !restoreList.current) return;
    restoreList.current = false;
    const target = returnTarget.current;
    const frame = requestAnimationFrame(() => {
      if (!target?.isConnected || target.closest("[hidden], [inert]") || document.querySelector("dialog[open]")) return;
      const active = document.activeElement;
      // A new dialog or user-focused control takes precedence over restoration.
      if (active instanceof HTMLElement && active !== document.body && active !== target && active.isConnected) return;
      target.focus({ preventScroll: true });
      // WebKit can still adjust an aria-activedescendant list during hide/show.
      // Restore the actual two-axis position, not only the browser focus option.
      target.scrollTop = returnScroll.current.top;
      target.scrollLeft = returnScroll.current.left;
    });
    return () => cancelAnimationFrame(frame);
  }, [file]);
  const closeSource = useRef<WorkbenchCloseRequest | null>(null);
  const [quitHint, setQuitHint] = useState("");
  nativeHint = setQuitHint;
  const [nativeNotice, setNativeNotice] = useState("");
  const git = useBrowserGit(host.workspace);
  const reopenClosedTab = useReopenClosedTab(() => false, cause => setNativeNotice(String(cause)));
  nativeError = cause => setNativeNotice(`桌面窗口操作失败：${String(cause)}`);
  nativeClose = confirm => {
    try { host.operations.assertIdle(); } catch (cause) { setNativeNotice(String(cause)); return; }
    if (file && !isWorkbenchMedia(file.node.name)) {
      if (closeSource.current) closeSource.current(confirm);
      else setNativeNotice("文件工作区正在加载，请稍后再关闭窗口。");
    } else confirm();
  };
  const stepPreview = (direction: -1 | 1) => {
    if (!file?.siblings) return false;
    const next = nextWorkbenchPreview(file.siblings, file.node.id, direction);
    if (!next) return false;
    setLinkRequest(undefined);
    setFile({ rootId: file.rootId, rootName: file.rootName, node: next, siblings: file.siblings });
    return true;
  };
  const previous = Boolean(file?.siblings && nextWorkbenchPreview(file.siblings, file.node.id, -1)), next = Boolean(file?.siblings && nextWorkbenchPreview(file.siblings, file.node.id, 1));
  const mediaPreview = Boolean(file && isWorkbenchMedia(file.node.name));
  const menuRole = file && !mediaPreview ? "editor" : "browser";
  useEditorCommandShortcuts(cause => setNativeNotice(String(cause)), workbenchMenuShortcuts(menuRole));
  useEffect(() => {
    if (!mediaPreview) return;
    const closePreview = () => { if (!hasWorkbenchModal()) closeFile(); };
    if (isTauriRuntime()) {
      let live = true, unlisten: (() => void) | undefined;
      void import("@tauri-apps/api/event").then(({ listen }) => listen("workbench:close-file", () => {
        if (live) closePreview();
      })).then(stop => { if (live) unlisten = stop; else stop(); })
        .catch(cause => { if (live) setNativeNotice(String(cause)); });
      return () => { live = false; unlisten?.(); };
    }
    const closeWithKeyboard = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.keyCode === 229 ||
        event.altKey || event.shiftKey || event.key.toLowerCase() !== "w" ||
        !isPrimaryShortcutModifier(event) || hasWorkbenchModal()) return;
      event.preventDefault();
      closeFile();
    };
    window.addEventListener("keydown", closeWithKeyboard);
    return () => window.removeEventListener("keydown", closeWithKeyboard);
  }, [closeFile, mediaPreview]);
  const [draftToDelete, setDraftToDelete] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<LocalFileDraft[]>([]), [draftsOpen, setDraftsOpen] = useState(false), [draftError, setDraftError] = useState("");
  const [blockedDraft, setBlockedDraft] = useState<WorkbenchDraftBlock>();
  const [focusedDraft, setFocusedDraft] = useState<WorkbenchDraftBlock>();
  const visibleDrafts = focusedDraft ? drafts.filter(draft => draft.identity === focusedDraft.identity) : drafts;
  const openDrafts = (draft?: WorkbenchDraftBlock) => {
    setFocusedDraft(draft);
    setDraftToDelete(null);
    setDraftsOpen(true);
  };
  useEffect(() => {
    let live = true, generation = 0;
    const refresh = () => {
      const revision = ++generation;
      void host.source.drafts.list().then(values => {
        if (!live || revision !== generation) return;
        setDrafts(values);
        setBlockedDraft(previous => previous && values.some(draft => draft.identity === previous.identity) ? previous : undefined);
      }).catch(cause => { if (live && revision === generation) setDraftError(`恢复草稿不可用：${String(cause)}`); });
    };
    const storage = (event: StorageEvent) => { if (event.key === "cross:drafts-revision" || event.key === null) refresh(); };
    refresh(); window.addEventListener("cross:drafts", refresh); window.addEventListener("storage", storage);
    const unsubscribe = host.operations.subscribeDraftBlocks(block => { setBlockedDraft(block); refresh(); });
    return () => { live = false; unsubscribe(); window.removeEventListener("cross:drafts", refresh); window.removeEventListener("storage", storage); };
  }, []);
  const [markdownMoves, setMarkdownMoves] = useState<MarkdownMoveBatch>();
  const [reviewMoves, setReviewMoves] = useState<MarkdownMoveBatch>();
  useEffect(() => host.workspace.subscribeMutations(change => {
    if (change.kind !== "move" || change.targetRootId !== change.rootId || !change.targetNode) return;
    const move = { from: change.node, to: change.targetNode };
    setMarkdownMoves(previous => ({
      rootId: change.rootId,
      moves: previous?.rootId === change.rootId && !previous.updated.size ? [...previous.moves, move].slice(-100) : [move],
      updated: new Set(),
    }));
  }), []);
  const writeMarkdownLinks = useCallback(async (rootId: string, node: string, source: string, base: LocalFileSnapshot) => {
    await host.operations.assertPathClean(rootId, node);
    await host.source.write(rootId, node, source, base);
  }, []);
  const showEditor = () => showWorkbenchEditor().catch(cause => setNativeNotice(String(cause)));
  const reviewMarkdownLinks = () => {
    try { host.operations.assertIdle(); setReviewMoves(markdownMoves); } catch (cause) { nativeError?.(cause); }
  };
  const closeActiveFile = () => { if (mediaPreview) closeFile(); else closeSource.current?.(); };
  useNativeMenuActions({
    "workbench.manual": { run: showManual },
    "workbench.close-file": { run: closeActiveFile, enabled: Boolean(file) },
    "workbench.reopen-closed-tab": { run: reopenClosedTab, enabled: isTauriRuntime() },
    ...(nativeRole === "browser" ? { "workbench.new-file": { run: () => bufferDocumentPort.create() } } : {}),
    "workbench.switch-window": { run: showEditor, enabled: nativeRole === "browser" && editorOpen },
    "browser.drafts": { run: () => openDrafts() },
    "browser.remote-connect": { run: showRemote, enabled: remoteAvailable },
    "browser.update-links": { run: reviewMarkdownLinks, enabled: Boolean(markdownMoves && !file) },
  });
  const activeToolContext = file ? { ...toolContext, rootId: file.rootId, node: file.node.id.split("/").slice(0, -1).join("/"), selected: [file.node.id] } : toolContext;
  const tools = <>
    <CustomTools settings={host.workspace.settings} menuActive={!file} tools={customTools} onToolsChange={setCustomTools} context={activeToolContext?.rootId && isRemoteRoot(activeToolContext.rootId) ? null : activeToolContext} onRun={(tool, context, direct) => void execution.request(tool, context, direct)} onShowResult={execution.showLast} hasResult={execution.hasResult} />
    <button type="button" aria-label={`恢复草稿（${drafts.length}）`} title={`恢复草稿（${drafts.length}）`} onClick={() => openDrafts()}><ToolbarIcon name="draftRecovery" /></button>
    {nativeRole === "browser" && <button type="button" aria-label="显示编辑器窗口" title="显示独立编辑器窗口" onClick={showEditor}><ToolbarIcon name="editorWindow" /></button>}
    {remoteAvailable && <button type="button" aria-label="远程连接" title="连接 SSH 主机" onClick={showRemote}><ToolbarIcon name="remoteConnection" /></button>}
    {markdownMoves && <button type="button" aria-label="更新 Markdown 引用" title="预览最近改名或移动涉及的 Markdown 引用" onClick={reviewMarkdownLinks}><ToolbarIcon name="link" /></button>}
    <WorkbenchAppearanceButton settings={host.workspace.settings} menuActive={menuRole === "browser"}
      extraFields={onError => <GitSettingsField settings={host.workspace.settings} onError={onError} />} />
    <button type="button" aria-label="用户手册" title="Cross 用户手册" onClick={showManual}><ToolbarIcon name="book" /></button>
  </>;
  const externalEditor = file && !isRemoteRoot(file.rootId) && host.workspace.externalOpen && <button type="button" className="btn-icon" aria-label="使用默认应用打开" title="使用此文件类型的系统默认应用打开磁盘原文件" onClick={() => {
    void host.workspace.externalOpen!.open(file.rootId, file.node.id, false).catch(cause => setNativeNotice(`外部打开失败：${String(cause)}`));
  }}><ToolbarIcon name="externalOpen" /></button>;
  return <main className="cross-app" onDoubleClick={event => {
    if (!isTauriRuntime() || !(event.target instanceof Element)) return;
    if (!event.target.closest(".local-file-titlebar, .workbench-rendered-session .note-title-row, .file-browser-quick-preview > header, .file-browser-reader-bar") || (event.target.closest("button, input, textarea, select, a, [contenteditable]") && !event.target.closest(".document-title-preview"))) return;
    event.preventDefault(); event.stopPropagation();
    window.getSelection()?.removeAllRanges();
    void import("@tauri-apps/api/core").then(({ invoke }) => invoke("workbench_toggle_maximize")).catch(cause => setNativeNotice(`窗口缩放失败：${String(cause)}`));
  }} onKeyDownCapture={event => {
    if (!mediaPreview || !file?.siblings || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !["ArrowLeft", "ArrowRight"].includes(event.key) || (event.target as Element).closest("input, textarea, select, dialog, [role=dialog], [role=separator], [data-dock-panel]")) return;
    event.preventDefault(); event.stopPropagation(); stepPreview(event.key === "ArrowLeft" ? -1 : 1);
  }}>
    {!nativeViewMenuAvailable && <WorkbenchMenuBar role={menuRole} onError={cause => setNativeNotice(String(cause))} />}
    {quitHint && <div className="workbench-quit-overlay">
      <div className="workbench-quit-card" role="status" aria-live="polite" aria-atomic="true">
        <kbd aria-hidden="true">⌘Q</kbd>
        <strong>{quitHint}</strong>
        <span>继续使用则无需操作</span>
      </div>
    </div>}
    {execution.element}
    {shell.dialog}
    {remoteDialog && <RemoteConnectionDialog onClose={() => setRemoteDialog(false)} onConnect={(root, side) => {
      setRemoteDirectory({ root, side }); setRemoteDialog(false);
    }} />}
    <div className="cross-content"><FileBrowserWorkspace paneExtension={git} applicationMenu onOpenCreatedFile={nativeRole === "browser" ? openWorkbenchEditor : undefined} onShell={isTauriRuntime() ? shell.show : undefined} workspace={host.workspace} active={!file} revealFile={reveal} openDirectory={remoteDirectory} toolbarExtras={tools} commands={[{ id: "workbench-manual", label: "用户手册", detail: "帮助", run: showManual }, ...customTools.filter(tool => tool.kind !== "separator").map(tool => ({
      id: `tool-${tool.id}`, label: tool.name, detail: `自定义工具${tool.hint ? ` · ${tool.hint}` : ""}`,
      unavailable: !isTauriRuntime() ? "命令仅桌面版可执行" : toolContext?.rootId && isRemoteRoot(toolContext.rootId) ? "此工具仅适用于本地目录" : undefined,
      run: () => void execution.request(tool, toolContext),
    }))]} onToolContext={setToolContext} />
    {file && (mediaPreview ? <FileBrowserQuickPreview allowReaderDock settings={host.workspace.settings} rootId={file.rootId} node={file.node.id} provider={host.workspace.provider} active autoFocus navigationAfterInfo navigationAxis="horizontal" previous={previous} next={next} onNavigate={file.siblings ? stepPreview : undefined} revision={0} closeLabel="返回文件浏览" headerActions={externalEditor} onClose={closeFile} /> : <Suspense fallback={<p role="status">正在加载共享源码工作区…</p>}><SourceView key={`${file.rootId}:${file.node.id}`} file={file} linkRequest={linkRequest} onFollowFile={followLink} onLinkHistory={traverseLinks} linkHistory={{ back: linkHistory.current.back, forward: linkHistory.current.forward }} settings={host.workspace.settings} headerActions={externalEditor} host={host.source} provider={host.workspace.provider} onNavigate={file.siblings ? stepPreview : undefined} previous={previous} next={next} onClose={closeFile} closeRequest={closeSource} /></Suspense>)}</div>
    {(shell.status || nativeNotice || draftError) && <footer>{shell.status}{nativeNotice && <span role="alert">{nativeNotice}</span>}{draftError && <span role="alert">{draftError}</span>}</footer>}
    {blockedDraft && <div className="workbench-draft-block">
      <span role="status">{blockedDraft.unresolved ? "无法核验草稿所属路径" : "恢复草稿阻止文件操作"} · {blockedDraft.path}</span>
      <button type="button" onClick={() => openDrafts(blockedDraft)}>处理受阻草稿</button>
      <button type="button" className="btn-icon" aria-label="关闭草稿占用提示" onClick={() => setBlockedDraft(undefined)}><ToolbarIcon name="close" /></button>
    </div>}
    {reviewMoves && <Suspense fallback={<p role="status">正在加载引用检查…</p>}><MarkdownLinkUpdateDialog batch={reviewMoves} provider={host.workspace.provider} read={host.source.read} write={writeMarkdownLinks}
      onClose={() => setReviewMoves(undefined)} onComplete={() => { setMarkdownMoves(value => value === reviewMoves ? undefined : value); }} /></Suspense>}
    {draftsOpen && <WorkspaceDialog title="恢复草稿" onClose={() => { setDraftsOpen(false); setFocusedDraft(undefined); setDraftToDelete(null); }}>{draftError && <p role="alert">{draftError}</p>}{nativeRole === "browser" && <p><button type="button" onClick={() => { void reopenBufferDocuments().then(count => { if (count) setDraftsOpen(false); else setDraftError("没有已关闭的编辑草稿；仍打开的文件会在启动时恢复。"); }).catch(cause => setDraftError(String(cause))); }}>恢复已关闭的编辑草稿</button> 主动关闭的未命名内容不会自动重新打开，可在这里恢复后保存或删除。</p>}<p>草稿独立保存在本机。重新授权会生成新的目录身份，请下载草稿，再核对路径后手动恢复；不会自动覆盖重新授权的文件。最多保留 5 份草稿，不自动删除；满额时请先下载并处理旧草稿。</p>{focusedDraft && <button type="button" onClick={() => { setFocusedDraft(undefined); setDraftToDelete(null); }}>查看全部草稿</button>}{!visibleDrafts.length && <p>{focusedDraft ? "此草稿已处理。" : "没有未保存草稿。"}</p>}{visibleDrafts.map(draft => <article key={draft.identity}><strong>{focusedDraft?.path ?? draft.identity.slice(draft.identity.indexOf(":") + 1)}</strong><time>{new Date(draft.savedAt).toLocaleString()}</time><button type="button" onClick={() => { void exportLocalSource(draft.identity.split("/").pop()!.split(":").pop()!, draft.source, draft, host.source.saveCopy).catch(cause => setDraftError(String(cause))); }}>下载草稿</button><button type="button" onClick={() => setDraftToDelete(draft.identity)}>删除草稿</button>{draftToDelete === draft.identity && <div><p>确认删除这份恢复草稿？请先核对或下载其内容。</p><button type="button" onClick={() => { void host.source.drafts.remove(draft.identity).then(() => setDraftToDelete(null)).catch(cause => setDraftError(String(cause))); }}>确认删除草稿</button><button type="button" onClick={() => setDraftToDelete(null)}>取消</button></div>}<pre>{draft.source.slice(0, 2000)}{draft.source.length > 2000 ? "…" : ""}</pre></article>)}</WorkspaceDialog>}
  </main>;
}
function selectFocusedContent() {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || focused.closest("[inert], [hidden]")) return;
  if (focused instanceof HTMLTextAreaElement ||
      (focused instanceof HTMLInputElement && ["text", "search", "password", "email", "url", "tel", "number"].includes(focused.type))) {
    focused.select();
    return;
  }
  focused.dispatchEvent(new Event(SELECT_FOCUSED_CONTENT_EVENT, { bubbles: true }));
}

function handleSelectAll(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey ||
      event.key.toLowerCase() !== "a" || !isPrimaryShortcutModifier(event)) return;
  event.preventDefault();
  event.stopPropagation();
  selectFocusedContent();
}
window.addEventListener("keydown", handleSelectAll, true);

async function bootstrap() {
  try { migrateCrossSettings(); }
  catch (cause) { console.error("Could not migrate Cross settings", cause); }
  if (isTauriRuntime()) {
    try { nativeRole = await workbenchWindowRole(); } catch (cause) { console.error("Editor window capability unavailable", cause); }
  }
  const editorNamespace = `${CROSS_SETTINGS_PREFIX}standalone-editor:`;
  const preferences = nativeRole === "editor" ? browserSettings(editorNamespace + CROSS_SETTINGS_PREFIX) : host.workspace.settings;
  if (nativeRole === "editor") {
    scopeEditorDisplayStorage(editorNamespace, [
      ...[...APPEARANCE_STORAGE_KEYS, EDITOR_SETTINGS_KEY, TYPOGRAPHY_KEY, TOOLBAR_PREFERENCES_KEY].map(key => CROSS_SETTINGS_PREFIX + key),
      ...BLOCK_DISPLAY_STORAGE_KEYS, ...DOCUMENT_WORKSPACE_STORAGE_KEYS, ...WORKSPACE_LAYOUT_STORAGE_KEYS,
    ]);
  }
  removeToolbarPreferences = installWorkbenchToolbarPreferences(preferences, cause => {
    window.dispatchEvent(new CustomEvent(TOOLBAR_PREFERENCES_ERROR, { detail: `无法保存工具栏状态：${String(cause)}` }));
  });
  if (isTauriRuntime()) {
    const { listen } = await import("@tauri-apps/api/event");
    try { removeNativeFileEvents.push(await listen("workbench:select-all", selectFocusedContent)); }
    catch (cause) { console.error("Select All menu unavailable", cause); }
    const clipboard = host.workspace.fileClipboard;
    if (clipboard) {
      const refresh = () => { void clipboard.refresh().catch(() => { /* A manual paste reads the native state again. */ }); };
      try { removeNativeFileEvents.push(await listen("workbench:file-clipboard-changed", refresh)); }
      catch (cause) { console.error("File clipboard notifications unavailable", cause); }
      window.addEventListener("focus", refresh);
      removeNativeFileEvents.push(() => window.removeEventListener("focus", refresh));
      refresh();
    }
    if (nativeRole === "editor") {
      const { WorkbenchEditorWindow } = await import("./EditorWindow");
      if (isMacPlatform()) {
        try { removeNativeApplicationMenu = await installWorkbenchApplicationMenu("editor"); }
        catch (cause) { console.error("Editor menu unavailable", cause); }
      }
      createRoot(document.getElementById("root")!).render(<PanelPreferencesContext.Provider value={browserPanelPreferences}><ErrorBoundary><DocumentImageViewerProvider><QuickTooltips /><SelectionHoverToolbar /><WorkbenchEditorWindow host={host} preferences={preferences} nativeApplicationMenu={Boolean(removeNativeApplicationMenu)} /></DocumentImageViewerProvider></ErrorBoundary></PanelPreferencesContext.Provider>);
      return;
    }
    if (nativeRole === "browser") {
      removeNativeFileEvents.push(await listen("workbench:new-file", () => {
        if (!hasWorkbenchModal()) void bufferDocumentPort.create().catch(cause => nativeError?.(cause));
      }));
      const applyPresence = (value: WorkbenchEditorPresence) => {
        if (!value || typeof value.present !== "boolean" || !Number.isSafeInteger(value.revision) || value.revision < editorPresenceRevision) return;
        editorPresenceRevision = value.revision; editorPresent = value.present; updateEditorPresence?.(value.present);
      };
      removeNativeFileEvents.push(await listen<WorkbenchEditorPresence>("workbench:editor-presence", event => applyPresence(event.payload)));
      try { applyPresence(await readEditorPresence()); } catch (cause) { console.error("Editor presence unavailable", cause); }
    }
    removeNativeFileEvents.push(await listen<{ rootId: string; node: string }>("workbench:reveal-file", event => { revealFile?.(event.payload); }));
    removeNativeFileEvents.push(await listen<{ rootId: string; node: string }>("workbench:reveal-directory", event => { revealFile?.({ ...event.payload, directory: true }); }));
    removeNativeFileEvents.push(await listen<import("../../lib/local-files/browser-operation-contract").BrowserMutation>("workbench:files-changed", event => { host.receiveMutation(event.payload); }));
  }
  if (isTauriRuntime()) {
    try {
      removeNativeClose = await installWorkbenchClose(confirm => nativeClose ? nativeClose(confirm) : confirm(), cause => nativeError ? nativeError(cause) : console.error(cause), undefined, message => nativeHint?.(message));
    } catch (cause) {
      // Do not mount an editable UI if the native close barrier is unavailable.
      document.getElementById("root")!.textContent = `无法建立桌面关闭保护：${String(cause)}`;
      return;
    }
  }
  if (isTauriRuntime()) {
    try { removeNativeViewMenu = await installWorkbenchViewMenu(host.viewMenu, cause => nativeError ? nativeError(cause) : console.error(cause)); }
    catch (cause) { console.error("View menu unavailable", cause); }
    if (isMacPlatform()) {
      try { removeNativeApplicationMenu = await installWorkbenchApplicationMenu("browser"); nativeViewMenuAvailable = true; }
      catch (cause) { console.error("Cross menu unavailable", cause); }
    }
  }
  createRoot(document.getElementById("root")!).render(<PanelPreferencesContext.Provider value={browserPanelPreferences}><ErrorBoundary><DocumentImageViewerProvider><QuickTooltips pathHoverDelay={350} /><SelectionHoverToolbar /><Cross /></DocumentImageViewerProvider></ErrorBoundary></PanelPreferencesContext.Provider>);
}
void bootstrap();
