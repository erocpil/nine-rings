import { useWorkbenchProtection } from "./WorkbenchProtection";
import { useEditorGit } from "./git/EditorGit";
import type { GitLocation, GitRepository } from "../../features/git-review/model";
import type { GitWorkspaceReceipt } from "../../features/git-review/GitWorkspaceActions";
import { parkGitTabs } from "./git/port";
import { EditorStatusBar } from "../../components/EditorStatusBar";
import { useDiskChanges } from "../../hooks/useDiskChange";
import { DiskChanges } from "../../lib/local-files/disk-changes";
import { LinkHistory, type LinkDestination, type LinkRequest, type LinkViewPosition } from "./link-navigation";
import { isMarkdownDocumentNode, type LocalMarkdownLink } from "../../lib/local-files/markdown-links";
import { isWorkbenchMedia } from "./preview-navigation";
import { distinguishEditorTabs, EditorFileTabs } from "./EditorFileTabs";
import { EditorCloseBatch } from "./EditorCloseBatch";
import { validateDiscardPlans, type CloseBatchDecision, type CloseBatchRow } from "./close-batch";
import { bufferDocumentPort } from "./buffer-documents";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { useEdgeScrollbars } from "../../hooks/useEdgeScrollbars";
import { useMobileViewport } from "../../hooks/useEdgeDrawer";
import { EditorFileSwitcher } from "./EditorFileSwitcher";
import { editorFavoriteId, updateEditorFavorite, useEditorFavorites, type EditorFavorite } from "./editor-favorites";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal, flushSync } from "react-dom";
import { protectedPathsOverlap } from "../../lib/local-files/workbench-path-protection";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { ParkedDocument } from "../../components/RetainedDocument";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";
import { useWorkbenchCommandShortcuts } from "./useWorkbenchCommandShortcuts";
import { useNativeMenuActions } from "../../hooks/useNativeMenuActions";
import { useReopenClosedTab } from "./useReopenClosedTab";
import { useWorkbenchAppearance } from "./Palette";
import type { createWorkbenchHost } from "./host";
import { hasWorkbenchModal, installWorkbenchClose, waitForCloseRequest, type WorkbenchCloseRef, type WorkbenchCloseDecision, type WorkbenchCloseProof, type WorkbenchDiscardEdits } from "./native-lifecycle";
import { workbenchNativeCloseBlock } from "./operations";
import { editorSessionKey, editorWindowPort, readWorkbenchLinkOrigin, showWorkbenchManual, watchWorkbenchEditor, type WorkbenchEditorPort, type WorkbenchEditorState } from "./editor-window";
import { containingDirectory, moveWorkbenchFavorites, moveWorkbenchFilePreferences } from "./file-path-state";
import { readWorkbenchFileView, useWorkbenchEditorSettings } from "./editor-settings";
import { EditorDirectoryTree, type TreeLocation } from "./EditorDirectoryTree";
import type { FileNode } from "../../lib/local-files/file-model";
import { isRemoteRoot, workbenchFiles } from "./remote-files";
import { trashReleasingTabs } from "./trash-tabs";
import { useStandaloneTreeDock } from "./useStandaloneTreeDock";
import { DocumentDockFileTreeContext } from "../../components/DocumentDockFileTree";
import { useDocumentWorkspace } from "../../hooks/useDocumentWorkspace";
import { updatePanelDock } from "../../lib/panel-preferences";
import { usePanelPreferences } from "../../components/PanelPreferencesContext";
import { openDockPanel, type DockDrop, type DockSide } from "../../lib/document-dock-layout";
import { useWorkbenchFileProperties, WorkbenchFileProperties } from "./WorkbenchFileProperties";
import { WorkbenchMenuBar } from "./WorkbenchMenuBar";
import { WorkbenchEditorSettingsDialog } from "./EditorSettings";
import { useWorkbenchTypography } from "./typography";
const BufferView = lazy(() => import("./BufferSourceView").then(module => ({ default: module.BufferSourceView })));
const SourceView = lazy(() => import("./SourceView").then(module => ({ default: module.WorkbenchSourceView })));
type CloseBatch = {
  rows: CloseBatchRow[];
  proceed(decisions: ReadonlyMap<string, CloseBatchDecision>): void;
  cancel(): void;
};
const treeLayoutKey = "editor-tree-layout";
const treeWidth = (width: number) => Math.max(168, Math.min(520, Math.round(width)));

export function WorkbenchEditorWindow({ host, preferences, port = editorWindowPort, nativeApplicationMenu = false }: { host: ReturnType<typeof createWorkbenchHost>; preferences: BrowserSettingsStore; port?: WorkbenchEditorPort; nativeApplicationMenu?: boolean }) {
  useEdgeScrollbars();
  const mobile = useMobileViewport();
  const [diskChanges] = useState(() => new DiskChanges());
  const pendingDiskChanges = useDiskChanges(diskChanges);
  const [discard, setDiscard] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [fileSwitcherOpen, setFileSwitcherOpen] = useState(false);
  const [tabOverflow, setTabOverflow] = useState({ count: 0, processing: false });
  const reportTabOverflow = useCallback((state: { count: number; processing: boolean }) => {
    setTabOverflow(previous => previous.count === state.count && previous.processing === state.processing ? previous : state);
  }, []);
  const fileSwitcherTrigger = useRef<HTMLElement | null>(null);
  const switcherButton = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<WorkbenchEditorState>({ files: [], current: null, revision: -1, closing: null });
  const [migrationError, setMigrationError] = useState("");
  const [migrationAttempt, setMigrationAttempt] = useState(0);
  const retryMigration = () => { setMigrationError(""); setMigrationAttempt(value => value + 1); };
  const previousFiles = useRef<WorkbenchEditorState["files"]>([]);
  const relocatedViews = useRef(new Map<string, string>());
  const migratedPreferences = useRef(new Map<string, string>());
  const history = useRef(new LinkHistory<string>());
  const [link, setLink] = useState<{ id: string; request: LinkRequest }>();
  const [current, setCurrent] = useState<string | null>(null), [error, setError] = useState("");
  const properties = useWorkbenchFileProperties();
  const [treeHeadingActions, setTreeHeadingActions] = useState<HTMLSpanElement | null>(null);
  const propertyTarget = properties.target;
  const propertyFile = state.files.find(file => file.id === propertyTarget?.id);
  const closeProperties = properties.close;
  useEffect(() => {
    if (propertyTarget && (!propertyFile || !propertyTarget.anchor.isConnected)) closeProperties();
  }, [closeProperties, current, propertyFile, propertyTarget]);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const closeRefs = useRef(new Map<string, WorkbenchCloseRef>());
  const container = useRef<HTMLDivElement>(null);
  const closing = useRef<{ token: number } | null>(null);
  const preparedQuit = useRef<{ token: number; apply: () => Promise<void> }>();
  const windowSurface = useRef<HTMLElement>(null);
  const quitPhase = state.closing?.phase;
  const waitingForQuit = Boolean(quitPhase && quitPhase !== "review");
  useLayoutEffect(() => {
    if (windowSurface.current) windowSurface.current.inert = waitingForQuit;
  }, [waitingForQuit]);
  const [closeBatch, setCloseBatch] = useState<CloseBatch>();
  const tabClosing = useRef(false);
  const individualClose = useRef<{ id: string; cancel: () => void }>();
  const [processingTab, setProcessingTab] = useState<string>();
  const [closingFileTabs, setClosingFileTabs] = useState(false);
  const [gitParking, setGitParking] = useState<ReadonlySet<string>>();
  const [gitSelectionRevision, setGitSelectionRevision] = useState(-1);
  const [tabVisits, setTabVisits] = useState<{ keys: string[]; cursor: number }>({ keys: [], cursor: -1 });
  const tabAccess = useRef<{ current?: string; previous?: string }>({});
  const [visitPending, setVisitPending] = useState(false);
  const visitRequest = useRef<{ key: string; cursor: number; from: string | null }>();
  const [replacingTab, setReplacingTab] = useState<string | null>(null);
  const settings = host.workspace.settings;
  const favorites = useEditorFavorites(settings);
  const [treeLayout, setTreeLayout] = useState<{ visible: boolean; width: number; side: DockSide }>(() => {
    try {
      const value = JSON.parse(settings.getItem(treeLayoutKey) ?? "null");
      if (value && typeof value.width === "number" && Number.isFinite(value.width)) return { visible: value.visible === true, width: treeWidth(value.width), side: value.side === "right" ? "right" : "left" };
    } catch { /* Fall back to the default layout. */ }
    return { visible: false, width: 240, side: "left" };
  });
  const [treeReveal, setTreeReveal] = useState<TreeLocation & { request: number; fileId: string }>();
  const [treeBrowse, setTreeBrowse] = useState<TreeLocation & { request: number }>();
  const treeBrowseSerial = useRef(0);
  const treeRevealSerial = useRef(0);
  const treeToggle = useRef<HTMLButtonElement>(null);
  const returnTreeFocus = useRef(false);
  const treeDrag = useRef<{ start: number; width: number }>();
  const body = useRef<HTMLDivElement>(null);
  const standaloneTreeHost = useRef<HTMLDivElement>(null);
  const [dockedTreeHost, setDockedTreeHost] = useState<HTMLDivElement | null>(null);
  const [treeDropTarget, setTreeDropTarget] = useState<DockDrop>();
  const [treeContent] = useState(() => {
    const element = document.createElement("div");
    element.className = "workbench-tree-content";
    return element;
  });
  const beginTreeDockDrag = useRef<(event: PointerEvent) => void>();
  const openTreeDockMenu = useRef<(event: MouseEvent, trigger: HTMLElement) => void>();
  const [treeDockHosted, setTreeDockHosted] = useState(false);
  const connectTreeDockDrag = useCallback((begin?: (event: PointerEvent) => void, openMenu?: (event: MouseEvent, trigger: HTMLElement) => void) => {
    setTreeDockHosted(Boolean(begin));
    beginTreeDockDrag.current = begin;
    openTreeDockMenu.current = openMenu;
  }, []);
  const moveStandalone = useCallback((side: DockSide) => setTreeLayout(layout => ({ ...layout, side })), []);
  const standaloneTreeDock = useStandaloneTreeDock(body, treeLayout.visible && !mobile, treeDockHosted, treeLayout.side, moveStandalone);
  const fileTreeDock = useMemo(() => ({
    visible: treeLayout.visible,
    scope: body,
    mount: setDockedTreeHost,
    connectDrag: connectTreeDockDrag,
    showDropTarget: setTreeDropTarget,
    side: treeLayout.side,
    moveStandalone,
  }), [connectTreeDockDrag, moveStandalone, treeLayout.side, treeLayout.visible]);
  const panelPreferences = usePanelPreferences();
  const savedTreeGroup = useDocumentWorkspace().docks?.local?.groups.find(group => group.panels.includes("files"));
  useLayoutEffect(() => {
    const host = dockedTreeHost ?? standaloneTreeHost.current;
    if (!host || host === treeContent.parentElement) return;
    const list = treeContent.querySelector(".workbench-tree-list");
    const position = list && { left: list.scrollLeft, top: list.scrollTop };
    host.append(treeContent);
    if (position) list.scrollTo(position);
  }, [dockedTreeHost, treeContent]);
  useEffect(() => {
    treeRevealSerial.current++;
    setTreeReveal(undefined);
  }, [current]);
  useEffect(() => {
    try { settings.setItem(treeLayoutKey, JSON.stringify(treeLayout)); }
    catch { /* Window layout remains available during this session. */ }
  }, [settings, treeLayout]);
  useLayoutEffect(() => {
    if (treeLayout.visible || !returnTreeFocus.current) return;
    returnTreeFocus.current = false;
    treeToggle.current?.focus({ preventScroll: true });
  }, [treeLayout.visible]);
  const preferencesConfig = useWorkbenchEditorSettings(preferences);
  const { tab_width_chars: tabWidth, shrink_short_tabs: shrinkShortTabs } = preferencesConfig;
  const typography = useWorkbenchTypography(preferences);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useWorkbenchAppearance(preferences);
  useWorkbenchCommandShortcuts("editor", cause => setError(String(cause)));
  const [quitHint, setQuitHint] = useState("");
  useEffect(() => {
    if (!port.listenQuit || !port.quit) return;
    let live = true, dispose: (() => void) | undefined;
    void installWorkbenchClose(confirm => { host.operations.assertQuitIdle(); confirm(); }, cause => setError(String(cause)), {
      listen: async () => () => {}, listenQuit: port.listenQuit, ready: async () => {}, confirm: port.quit,
    }, setQuitHint).then(stop => { if (live) dispose = stop; else stop(); }).catch(cause => setError(String(cause)));
    return () => { live = false; dispose?.(); };
  }, [host.operations, port]);
  const report = useCallback((cause: unknown) => setError(String(cause)), []);
  const reopenClosedTab = useReopenClosedTab(() => Boolean(closing.current || tabClosing.current || replacingTab || state.relocation), report);
  const createDocument = useCallback(() => {
    if (!closing.current && !tabClosing.current && !hasWorkbenchModal()) {
      void bufferDocumentPort.create().catch(cause => setError(String(cause)));
    }
  }, []);
  useEffect(() => {
    let live = true, dispose: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(({ listen }) => listen("workbench:new-file", createDocument))
      .then(stop => { if (live) dispose = stop; else stop(); }).catch(cause => setError(String(cause)));
    return () => { live = false; dispose?.(); };
  }, [createDocument]);

  useEffect(() => {
    let live = true, dispose: (() => void) | undefined;
    // Complete the native receipt before a retained view can checkpoint under
    // its new key, or a restored view can mistake the disk copy for the draft.
    class MigrationError extends Error {}
    const read = async () => {
      const snapshot = await port.read();
      for (const { file } of snapshot.files) {
        if (!live || !file.relocatedFrom) continue;
        try { await host.finishRenameDraft(file.relocatedFrom, `${file.rootId}:${file.node.id}`); }
        catch (cause) {
          throw new MigrationError(`文件已改名，草稿迁移尚未完成。请检查本机存储和目标路径的恢复草稿后重试。 ${String(cause)}`);
        }
      }
      if (live) setMigrationError("");
      return snapshot;
    };
    void watchWorkbenchEditor({ ...port, read }, value => {
      if (!live) return;
      const retainedIds = new Set(value.files.map(item => item.id));
      for (const id of relocatedViews.current.keys()) if (!retainedIds.has(id)) relocatedViews.current.delete(id);
      for (const item of value.files) {
        const from = item.file.relocatedFrom;
        if (!from) continue;
        const previous = previousFiles.current.find(candidate => editorSessionKey(candidate) === editorSessionKey(item));
        if (previous && previous.id !== item.id) {
          relocatedViews.current.set(item.id, from);
          setDirty(status => {
            if (status[previous.id] === undefined) return status;
            const next = { ...status, [item.id]: status[previous.id] };
            delete next[previous.id];
            return next;
          });
          history.current.relocate(previous.id, item.id);
          setLink(request => request?.id === previous.id ? { ...request, id: item.id } : request);
        }
        if (previous?.file.relocatedFrom === from) continue;
        try {
          const separator = from.indexOf(":");
          if (separator !== -1) moveWorkbenchFavorites(from.slice(0, separator), from.slice(separator + 1), item.file.rootId, item.file.node.id, settings);
          moveWorkbenchFilePreferences(from, `${item.file.rootId}:${item.file.node.id}`, previous?.id === undefined);
          migratedPreferences.current.set(item.id, from);
        } catch (cause) { report(`文件已移动，显示设置迁移待重试。 ${String(cause)}`); }
      }
      previousFiles.current = value.files;
      const active = value.files.find(file => file.id === value.current);
      const key = active && editorSessionKey(active);
      if (key !== tabAccess.current.current) {
        tabAccess.current = { current: key, previous: tabAccess.current.current };
      }
      // An acknowledgement can arrive before React paints the new location.
      // Keep the handoff on the mounted view after native clears its receipt.
      setState({ ...value, files: value.files.map(item => {
        const from = relocatedViews.current.get(item.id);
        return from && !item.file.relocatedFrom ? { ...item, file: { ...item.file, relocatedFrom: from } } : item;
      }) });
      if (!closing.current) setCurrent(value.current);
      const ids = new Set(value.files.map(file => file.id));
      for (const id of closeRefs.current.keys()) if (!ids.has(id)) closeRefs.current.delete(id);
    }, cause => {
      if (!live) return;
      if (cause instanceof MigrationError) setMigrationError(cause.message);
      else report(cause);
    }).then(stop => { if (live) dispose = stop; else stop(); }).catch(report);
    return () => { live = false; dispose?.(); };
  }, [host, port, report, settings, migrationAttempt]);
  useEffect(() => {
    for (const [id, from] of migratedPreferences.current) {
      migratedPreferences.current.delete(id);
      const item = state.files.find(file => file.id === id);
      if (!item) continue;
      try {
        // The departing rendered view may flush its old scroll key when the
        // path changes. Retire those keys after the mounted view has switched.
        moveWorkbenchFilePreferences(from, `${item.file.rootId}:${item.file.node.id}`, true);
        void port.relocationPreferencesDone?.(id, from).catch(cause => setError(String(cause)));
      } catch (cause) { setError(`文件已移动，显示设置迁移待重试。 ${String(cause)}`); }
    }
  }, [port, state]);
  const reviewClose = (ids: readonly string[], proceed: CloseBatch["proceed"], cancel: CloseBatch["cancel"]) => {
    const requested = new Set(ids);
    const rows = state.files.flatMap(item => {
      if (!requested.has(item.id)) return [];
      const status = closeRefs.current.get(item.id)?.current?.batch?.inspect();
      if (!status) return [];
      const path = item.file.remotePath ?? (item.file.bufferId ? item.file.bufferPath : item.id);
      return [{ id: item.id, name: item.file.node.name, bufferId: item.file.bufferId, directory: item.file.libraryDocumentId ? "文档库" : containingDirectory(path) ?? undefined, status }];
    });
    closeProperties();
    setFileSwitcherOpen(false);
    if (rows.length < 2) { proceed(new Map()); return; }
    setCloseBatch({ rows, proceed, cancel });
  };
  const cancelClosing = () => {
    const request = closing.current;
    if (!request) return;
    closing.current = null;
    void port.finish(request.token, true).catch(report);
  };
  const withCloseProgress = async <T,>(id: string, work: () => Promise<T>) => {
    setProcessingTab(id);
    try { return await work(); }
    finally { setProcessingTab(undefined); }
  };
  const requestFileClose = async (id: string, reason?: "replace" | { prepared: WorkbenchCloseProof }) => {
    const ref = closeRefs.current.get(id);
    if (ref && !ref.current && state.files.some(item => item.id === id && item.file.untitled)) {
      await waitForCloseRequest(ref);
      if (closeRefs.current.get(id) !== ref) return null;
    }
    const close = ref?.current;
    if (!close) throw new Error("文件仍在加载，请稍后重试。");
    try {
      return await new Promise<WorkbenchCloseDecision | null>(resolve => {
        individualClose.current = { id, cancel: () => resolve(null) };
        // Leave decisions are shown in a portal, including for a parked document.
        close(resolve, true, reason);
      });
    } finally { individualClose.current = undefined; }
  };
  useEffect(() => {
    const request = state.closing;
    if (!request) {
      preparedQuit.current = undefined;
      return;
    }
    if (closing.current) return;
    if (request.phase === "commit") {
      const plan = preparedQuit.current;
      preparedQuit.current = undefined;
      if (plan?.token !== request.token) {
        report("退出确认已过期，请重新退出。");
        void port.finish(request.token, true).catch(report);
        return;
      }
      closing.current = request;
      void plan.apply().then(() => {
        if (closing.current === request) closing.current = null;
      }, cause => { report(cause); if (closing.current === request) cancelClosing(); });
      return;
    }
    if (request.phase && request.phase !== "review") return;
    const blocked = workbenchNativeCloseBlock(tabClosing.current, host.operations.assertQuitIdle);
    if (blocked) { report(blocked); void port.finish(request.token, true).catch(report); return; }
    const ids = state.files.map(file => file.id);
    closing.current = request;
    reviewClose(ids, reviewed => {
      void (async () => {
        const discardUntitled: string[] = [];
        const discardEdits: WorkbenchDiscardEdits[] = [];
        for (const id of ids) {
          if (closing.current !== request) return;
          const confirmed = await withCloseProgress(id, async () => {
            const result = reviewed.get(id);
            const decision = result && "decision" in result ? result.decision : await requestFileClose(id, result);
            if (!decision || closing.current !== request) return false;
            if (decision === "discard") discardUntitled.push(id);
            else if (typeof decision === "function") discardEdits.push(decision);
            await port.confirm(request.token, id);
            return true;
          });
          if (!confirmed) { if (closing.current === request) cancelClosing(); return; }
        }
        const apply = async () => {
          validateDiscardPlans(reviewed);
          for (const discard of discardEdits) await discard();
          await port.finish(request.token, false, discardUntitled, request.phase === "review");
        };
        if (request.phase === "review") {
          // A later window can still cancel. Keep the exact, version-checked
          // actions in this WebView until native asks for the second pass.
          validateDiscardPlans(reviewed);
          preparedQuit.current = { token: request.token, apply };
          closing.current = null;
          await port.finish(request.token, false);
        } else {
          await apply();
          if (closing.current === request) closing.current = null;
        }
      })().catch(cause => { report(cause); if (closing.current === request) cancelClosing(); });
    }, cancelClosing);
  // Repeated snapshots within a phase must not replay a decision or discard.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.closing?.token, quitPhase, host.operations, port]);
  useLayoutEffect(() => {
    const open = new Set(state.files.map(editorSessionKey));
    const active = state.files.find(file => file.id === state.current);
    const key = active && editorSessionKey(active);
    const request = visitRequest.current;
    const confirmed = request?.key === key ? request : undefined;
    if (request && (confirmed || !open.has(request.key) || request.from !== state.current)) {
      visitRequest.current = undefined;
      setVisitPending(false);
    }
    setTabVisits(previous => {
      const cursor = confirmed?.cursor ?? previous.cursor;
      const keys: string[] = [];
      let retainedCursor = -1;
      previous.keys.forEach((entry, index) => {
        if (!open.has(entry)) return;
        if (keys[keys.length - 1] !== entry) keys.push(entry);
        if (index <= cursor) retainedCursor = keys.length - 1;
      });
      if (!key || (previous.keys[cursor] === key && keys[retainedCursor] === key)) {
        return keys.length === previous.keys.length && retainedCursor === previous.cursor ? previous : { keys, cursor: retainedCursor };
      }
      const next = [...keys.slice(0, retainedCursor + 1), key].slice(-64);
      return { keys: next, cursor: next.length - 1 };
    });
  }, [state]);
  const tabVisit = (delta: -1 | 1) => {
    const key = tabVisits.keys[tabVisits.cursor + delta];
    return state.files.find(file => editorSessionKey(file) === key);
  };
  const navigateTabVisit = (delta: -1 | 1) => {
    const file = tabVisit(delta);
    if (!file || visitRequest.current || closing.current || tabClosing.current || state.closing) return;
    const request = { key: editorSessionKey(file), cursor: tabVisits.cursor + delta, from: state.current };
    visitRequest.current = request;
    setVisitPending(true);
    closeProperties();
    void port.select(file.id).catch(cause => {
      if (visitRequest.current === request) {
        visitRequest.current = undefined;
        setVisitPending(false);
      }
      report(cause);
    });
  };
  const linkSerial = useRef(0);
  const linkInFlight = useRef(false);
  const sameFile = (a: string, b: string) => a === b;
  const navigateLink = (id: string, destination: LinkDestination) => {
    setLink({ id, request: { ...destination, serial: ++linkSerial.current } });
  };
  const followLink = async (item: typeof state.files[number], target: LocalMarkdownLink & { sameFile: boolean; rootId: string }, position: LinkViewPosition) => {
    if (closing.current) throw new Error("请先完成或取消关闭确认");
    const same = target.sameFile;
    const name = target.node.slice(target.node.lastIndexOf("/") + 1);
    if (!same && isWorkbenchMedia(name)) {
      if (isRemoteRoot(target.rootId) || !host.workspace.externalOpen) throw new Error("请在文件浏览窗口预览此类型的文件。");
      const opened = await host.workspace.externalOpen.open(target.rootId, target.node, false);
      if (!opened) throw new Error("未能使用系统应用打开附件");
      return;
    }
    if (!same && !port.followLink) throw new Error("当前窗口无法打开本地链接");
    if (linkInFlight.current) return;
    linkInFlight.current = true;
    try {
      const id = same ? item.id : await port.followLink!(item.id, target.rootId, target.node, isMarkdownDocumentNode(target.node) ? target.fragment : undefined);
      if (!id) return; // The owning window handles its own fragment and history.
      const destination = { file: id, fragment: target.fragment, start: same && !target.fragment };
      history.current.record({ file: item.id, position }, destination, sameFile);
      navigateLink(id, destination);
    } finally { linkInFlight.current = false; }
  };
  const traverseLinks = async (direction: -1 | 1, position: LinkViewPosition) => {
    if (closing.current || linkInFlight.current) return;
    const target = history.current.target(direction);
    if (!target) return;
    if (!state.files.some(item => item.id === target.file)) {
      setError("该跳转位置的文件标签已关闭");
      history.current.commit(direction, undefined, sameFile);
      setLink(undefined);
      return;
    }
    linkInFlight.current = true;
    try {
      if (current !== target.file) await port.select(target.file);
      history.current.commit(direction, current ? { file: current, position } : undefined, sameFile);
      navigateLink(target.file, target);
    } finally { linkInFlight.current = false; }
  };
  const closeFileTabs = (ids: readonly string[], onClosed: () => void) => {
    if (closing.current || tabClosing.current || !ids.length) return;
    tabClosing.current = true;
    setClosingFileTabs(true);
    void (async () => {
      try {
        const reviewed = await new Promise<ReadonlyMap<string, CloseBatchDecision> | null>(resolve => {
          reviewClose(ids, resolve, () => resolve(null));
        });
        if (!reviewed) return;
        const decisions = new Map<string, WorkbenchCloseDecision>();
        // Removing the selected tab last avoids cycling through other tabs scheduled for removal.
        const ordered = current && ids.includes(current) ? [...ids.filter(id => id !== current), current] : ids;
        for (const id of ordered) {
          const result = reviewed.get(id);
          const decision = result && "decision" in result ? result.decision : await withCloseProgress(id, () => requestFileClose(id, result));
          if (!decision) return;
          decisions.set(id, decision);
        }
        validateDiscardPlans(reviewed);
        for (const [id, decision] of decisions) {
          await withCloseProgress(id, async () => {
            if (typeof decision === "function") await decision();
            await port.remove(id, decision === "discard");
          });
        }
        onClosed();
      } catch (cause) { report(cause); }
      finally {
        tabClosing.current = false;
        setClosingFileTabs(false);
      }
    })();
  };
  const trashFromTree = (operation: { rootId: string; nodes: readonly string[] }, enqueue: () => number) => {
    if (operation.nodes.length !== 1) { enqueue(); return; }
    void trashReleasingTabs({
      port, queue: host.operations.queue,
      busy: () => Boolean(closing.current || tabClosing.current || host.operations.busy()),
      assertPathClean: host.operations.assertPathClean,
      prepare: async ({ id }) => await closeRefs.current.get(id)?.current?.batch?.prepareClean?.() ?? null,
      hold: held => { tabClosing.current = held; setClosingFileTabs(held); },
      report,
    }, operation.rootId, operation.nodes[0], enqueue).catch(report);
  };
  const reorderTab = (id: string, anchor: string, after: boolean) => {
    if (!closing.current && !tabClosing.current) void port.reorder(id, anchor, after).catch(report);
  };
  const activeFile = state.files.find(item => item.id === current);
  const savedBufferId = activeFile?.file.bufferId && activeFile.file.bufferPath ? activeFile.id : undefined;
  const savedBufferPath = activeFile?.file.bufferPath;
  const [treeBuffer, setTreeBuffer] = useState<{ id: string; path: string; location: TreeLocation | null }>();
  useEffect(() => {
    if (!treeLayout.visible || !savedBufferId || !savedBufferPath) return;
    let live = true;
    void readWorkbenchLinkOrigin(savedBufferId).then(location => {
      if (live) setTreeBuffer({ id: savedBufferId, path: savedBufferPath, location });
    }).catch(() => { if (live) setTreeBuffer(undefined); });
    return () => { live = false; };
  }, [savedBufferId, savedBufferPath, treeLayout.visible]);
  const treeSelection = activeFile && !activeFile.file.libraryDocumentId && !activeFile.file.bufferId
    ? { rootId: activeFile.file.rootId, node: activeFile.file.node.id }
    : treeBuffer && treeBuffer.id === savedBufferId && treeBuffer.path === savedBufferPath ? treeBuffer.location ?? undefined : undefined;
  const treeDirectoryPath = activeFile?.file.libraryDocumentId ? undefined : containingDirectory(activeFile?.file.bufferId ? savedBufferPath : activeFile?.file.remotePath ?? activeFile?.id);
  const revealInTree = async () => {
    if (!activeFile) return;
    const request = ++treeRevealSerial.current;
    const location = treeSelection ?? await readWorkbenchLinkOrigin(activeFile.id);
    if (request !== treeRevealSerial.current) return;
    if (!location) throw new Error("此文件没有可在文件树中定位的授权路径。");
    showTree(true);
    setTreeReveal({ ...location, request, fileId: activeFile.id });
  };
  const showTree = (visible: boolean) => {
    if (visible && savedTreeGroup) updatePanelDock(panelPreferences, "local", layout => layout && openDockPanel(layout, "files"));
    setTreeLayout(layout => ({ ...layout, visible }));
  };
  const treeBehindTab = Boolean(dockedTreeHost && savedTreeGroup?.active !== "files");
  useEffect(() => {
    const scope = body.current;
    if (!scope || !treeLayout.visible) return;
    let observed: HTMLElement | undefined;
    const update = () => {
      const title = Array.from(scope.querySelectorAll<HTMLElement>(".local-file-titlebar, .note-title-row"))
        .find(element => element.getClientRects().length > 0);
      if (title !== observed) {
        resize.disconnect();
        if (title) resize.observe(title);
        observed = title;
      }
      const height = title?.getBoundingClientRect().height;
      if (height) scope.style.setProperty("--workbench-document-title-height", `${height}px`);
    };
    const resize = new ResizeObserver(update);
    const mutation = new MutationObserver(update);
    mutation.observe(scope, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
    update();
    return () => { resize.disconnect(); mutation.disconnect(); };
  }, [current, treeLayout.visible]);
  const openTreeFile = async (rootId: string, node: FileNode, replace = false) => {
    if (closing.current || tabClosing.current) throw new Error("编辑器正在处理关闭请求，请完成后再打开文件");
    if (!port.openTreeFile) throw new Error("当前编辑器无法从文件树打开文件");
    host.operations.assertIdle();
    if (replace && activeFile) {
      const id = activeFile.id;
      tabClosing.current = true;
      setReplacingTab(id);
      try {
        const target = node.link ? await workbenchFiles.resolveLink(rootId, node.id) : node;
        if (target.directory) throw new Error("请在文件树中打开此目录");
        const path = await workbenchFiles.displayPath(rootId, target.id);
        if (path === (activeFile.file.remotePath ?? activeFile.file.bufferPath ?? activeFile.id)) return;
        if (await port.focusOtherWindow?.(rootId, target.id)) return;
        const decision = await requestFileClose(id, "replace");
        if (!decision) return;
        if (typeof decision === "function") await decision();
        await port.openTreeFile(rootId, target.id, { id, discardUntitled: decision === "discard" }, readWorkbenchFileView(settings, `${rootId}:${target.id}`).encoding);
      } finally {
        tabClosing.current = false;
        setReplacingTab(null);
      }
    } else {
      const target = node.link ? await workbenchFiles.resolveLink(rootId, node.id) : node;
      if (target.directory) throw new Error("请在文件树中打开此目录");
      await port.openTreeFile(rootId, target.id);
    }
    if (mobile) {
      treeToggle.current?.focus({ preventScroll: true });
      showTree(false);
    }
  };
  const resizeTree = (width: number) => setTreeLayout(layout => ({ ...layout, width: treeWidth(width) }));
  const treeResizeDirection = treeLayout.side === "right" ? -1 : 1;
  const closeTree = () => {
    returnTreeFocus.current = true;
    showTree(false);
  };
  const treeVisible = treeLayout.visible && !treeBehindTab;
  const toggleTree = () => showTree(!treeVisible);
  const openFileSwitcher = (trigger: HTMLElement | null) => {
    if (closing.current || tabClosing.current) return;
    fileSwitcherTrigger.current = trigger;
    closeProperties();
    setFileSwitcherOpen(true);
  };
  const favoriteAction = (item: EditorFavorite) => {
    const id = editorFavoriteId(item);
    const starred = favorites.some(favorite => editorFavoriteId(favorite) === id);
    return {
      label: starred ? "取消收藏" : "添加到收藏",
      run: () => {
        try { updateEditorFavorite(settings, item, starred ? undefined : item); }
        catch (cause) { report(cause); }
      },
    };
  };
  const openExternal = () => {
    if (activeFile && !activeFile.file.libraryDocumentId && !activeFile.file.bufferId && !isRemoteRoot(activeFile.file.rootId))
      return host.workspace.externalOpen?.open(activeFile.file.rootId, activeFile.file.node.id, false).catch(report);
  };
  const openGitFile = useCallback(async (location: GitLocation) => {
    if (!port.openTreeFile) throw new Error("This editor cannot open files from disk.");
    try { return await port.openTreeFile(location.rootId, location.node); }
    catch { throw new Error("Could not open the working copy. Check that the file still exists and is accessible."); }
  }, [port]);
  const withWorktreeTabs = useCallback(async (location: GitLocation, repository: GitRepository, run: () => Promise<GitWorkspaceReceipt>) => {
    if (closing.current || tabClosing.current || host.operations.busy()) {
      throw new Error("Finish the active Editor operation before switching branches.");
    }
    tabClosing.current = true;
    try {
      const snapshot = await port.read();
      if (snapshot.closing || snapshot.relocation) throw new Error("The Editor is handling another file operation.");
      const affected = snapshot.files.filter(({ id, file }) => {
        const path = file.libraryDocumentId ? undefined : file.bufferId ? file.bufferPath : id;
        return path && !isRemoteRoot(file.rootId) && protectedPathsOverlap(path, repository.key);
      });
      if (!affected.length) return await run();
      const pending = new Set(diskChanges.snapshot().map(change => change.id));
      const blocked = affected.filter(({ id, file }) => file.bufferId || pending.has(id) || diskChanges.conflict()?.id === id
        || closeRefs.current.get(id)?.current?.batch?.inspect() !== null);
      if (blocked.length) {
        const names = blocked.map(item => item.file.node.name).join(", ");
        throw new Error(`Resolve changes in ${names} before switching. Close any disk-bound draft tabs to release them.`);
      }
      if (!port.openTreeFile) throw new Error("This Editor cannot reopen the worktree tabs.");
      const ids = affected.map(item => item.id);
      await parkGitTabs(location, repository, snapshot.revision, ids);
      flushSync(() => setGitParking(new Set(ids)));
      const notes: string[] = [];
      let result: GitWorkspaceReceipt;
      let failure: unknown;
      try {
        result = await run();
      } catch (cause) {
        failure = cause;
        result = {};
      } finally {
        const unavailable: string[] = [];
        const reopened = new Map<string, string>();
        for (const item of affected) {
          try { reopened.set(item.id, await port.openTreeFile(item.file.rootId, item.file.node.id)); }
          catch { unavailable.push(item.file.node.name); }
        }
        try {
          let anchor: string | undefined;
          const present = (await port.read()).files.map(item => item.id);
          const restoreOrder = snapshot.files.flatMap(item => {
            const id = reopened.get(item.id) ?? item.id;
            return present.includes(id) ? [id] : [];
          });
          for (const id of restoreOrder) {
            if (anchor) await port.reorder(id, anchor, true);
            else if (present[0] && id !== present[0]) await port.reorder(id, present[0], false);
            anchor = id;
          }
          const previous = snapshot.current && (reopened.get(snapshot.current) ?? snapshot.current);
          if (previous && present.includes(previous)) await port.select(previous);
        } catch (cause) { notes.push(`Could not restore the previous tab order. ${String(cause)}`); }
        if (unavailable.length) notes.push(`Could not reopen ${unavailable.join(", ")}.`);
        // Session events can arrive after the mutation's promise has resolved.
        try { setGitSelectionRevision((await port.read()).revision); }
        catch (cause) { notes.push(`Could not verify the updated tab list. ${String(cause)}`); }
        setGitParking(undefined);
      }
      if (failure !== undefined) throw new Error([String(failure), ...notes].join(" "));
      return { ...result, notice: notes.join(" ") };
    } finally {
      tabClosing.current = false;
    }
  }, [diskChanges, host, port]);
  const git = useEditorGit({
    settings,
    assertPathClean: host.operations.assertPathClean,
    withWorktreeTabs,
    holdDirectorySelection: Boolean(gitParking) || state.revision <= gitSelectionRevision,
    activeTab: activeFile ? editorSessionKey(activeFile) : undefined,
    documentSelection: state.revision < 0 ? undefined : JSON.stringify([state.current, state.files.find(file => file.id === state.current)?.openRevision]),
    tabs: state.files.map(item => ({ id: item.id, key: editorSessionKey(item), file: item.file.bufferId || item.file.libraryDocumentId ? undefined : { rootId: item.file.rootId, node: item.file.node.id } })),
    suspended: Boolean(state.closing || closingFileTabs),
    hasUnsavedFile: Boolean(current && dirty[current]),
    openFile: openGitFile,
    returnToBrowser: async () => {
      try { await port.showBrowser(); }
      catch { throw new Error("Could not open the Cross browser window."); }
    },
  });
  const reviewingGit = git.reviewing;
  const openFavoriteFile = async (item: EditorFavorite, signal: AbortSignal) => {
    const name = item.node.split("/").pop() ?? item.node;
    const file = item.link
      ? await workbenchFiles.resolveLink(item.rootId, item.node)
      : { id: item.node, name, directory: false, size: 0 };
    signal.throwIfAborted();
    await openTreeFile(item.rootId, file);
    if (!signal.aborted) git.selectDirectory();
  };
  const showBrowser = () => port.showBrowser(git.activeDirectory || activeFile?.file.bufferId || activeFile?.file.libraryDocumentId ? undefined : activeFile?.id).catch(report);
  const editorTabs = distinguishEditorTabs([...state.files.map(item => {
    const { id, file } = item;
    if (file.libraryDocumentId) return { id, name: file.node.name, library: true };
    const path = file.bufferId ? file.bufferPath : file.remotePath ?? id;
    return { id, name: file.node.name, path, draft: Boolean(file.bufferId), remoteHost: file.remoteHost, gitTooltip: git.tabTooltip(editorSessionKey(item), path) };
  }), ...git.directoryTabs.map(tab => ({ ...tab, gitTooltip: git.tabTooltip(tab.id, tab.path) }))]);
  const selectedTab = git.activeDirectory ?? current;
  const select = (id: string) => {
    if (closing.current || tabClosing.current || visitRequest.current) return;
    closeProperties();
    if (git.directoryTabs.some(tab => tab.id === id)) {
      git.selectDirectory(id);
      return;
    }
    // The native state publishes selection only after saving the session.
    void port.select(id).then(() => git.selectDirectory(), report);
  };
  const closeTabs = (ids: readonly string[]) => {
    if (closing.current || tabClosing.current || state.closing || !ids.length) return;
    const fileIds = ids.filter(id => state.files.some(file => file.id === id));
    const closeReviews = () => git.closeDirectories(ids);
    if (fileIds.length) closeFileTabs(fileIds, closeReviews);
    else closeReviews();
  };
  useEffect(() => {
    if (git.activeDirectory) return;
    const frame = requestAnimationFrame(() => {
      if (document.querySelector("dialog[open], [role=dialog]")) return;
      const root = container.current?.querySelector<HTMLElement>(".workbench-source-view");
      const field = root && Array.from(root.querySelectorAll<HTMLElement>(".cm-content, .ProseMirror")).find(element => element.getClientRects().length > 0);
      (field || root)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [current, git.activeDirectory]);
  useLayoutEffect(() => {
    body.current?.toggleAttribute("inert", reviewingGit);
    if (reviewingGit) {
      closeProperties();
      setFileSwitcherOpen(false);
    }
  }, [closeProperties, reviewingGit]);
  useNativeMenuActions({
    "workbench.manual": { run: () => showWorkbenchManual().catch(report) },
    "workbench.new-file": { run: createDocument },
    "workbench.close-file": { run: () => selectedTab && closeTabs([selectedTab]), enabled: Boolean(selectedTab) },
    "workbench.close-other-tabs": { run: () => closeTabs(editorTabs.filter(item => item.id !== selectedTab).map(item => item.id)), enabled: Boolean(selectedTab) && editorTabs.length > 1 },
    "workbench.close-all-tabs": { run: () => closeTabs(editorTabs.map(item => item.id)), enabled: Boolean(editorTabs.length) },
    "workbench.reopen-closed-tab": { run: reopenClosedTab },
    "workbench.show-browser": { run: showBrowser },
    "workbench.switch-window": { run: () => port.showBrowser().catch(report) },
    "workbench.external-open": { run: openExternal, enabled: Boolean(!git.activeDirectory && activeFile && !activeFile.file.libraryDocumentId && !activeFile.file.bufferId && !isRemoteRoot(activeFile.file.rootId) && host.workspace.externalOpen) },
    "workbench.file-tree": { run: toggleTree, checked: treeVisible, enabled: !reviewingGit },
    "workbench.tab-back": { run: () => navigateTabVisit(-1), enabled: Boolean(tabVisit(-1)) && !visitPending },
    "workbench.tab-forward": { run: () => navigateTabVisit(1), enabled: Boolean(tabVisit(1)) && !visitPending },
    "workbench.switch-tab": { run: () => openFileSwitcher(switcherButton.current) },
    ...(!activeFile || git.activeDirectory ? { "workbench.settings": { run: () => setSettingsOpen(true) } } : {}),
  }, !state.closing && !closingFileTabs && !replacingTab);
  const protection = useWorkbenchProtection(host, "editor");
  return <main ref={windowSurface} className="cross-app workbench-editor-window">
    {waitingForQuit && createPortal(<div className="workbench-quit-overlay" role="status">
      <div className="workbench-quit-card"><strong>{quitPhase === "waiting" || quitPhase === "prepared" ? "等待其他编辑器窗口确认退出…" : "正在完成退出…"}</strong></div>
    </div>, document.body)}
    {!nativeApplicationMenu && <WorkbenchMenuBar role="editor" onError={report} />}
    {settingsOpen && <WorkbenchEditorSettingsDialog typography={typography} config={preferencesConfig} store={preferences} workspaceSettings={settings} standalone onClose={() => setSettingsOpen(false)} />}
    {quitHint && <div className="workbench-quit-overlay"><div className="workbench-quit-card" role="status"><kbd>⌘Q</kbd><strong>{quitHint}</strong><span>继续使用则无需操作</span></div></div>}
    {migrationError && <WorkspaceDialog title="草稿迁移待重试" onClose={retryMigration}><p role="alert">{migrationError}</p><button type="button" onClick={retryMigration}>重试</button></WorkspaceDialog>}
    {error && !migrationError && <WorkspaceDialog title="编辑器操作异常" onClose={() => setError("")}><p role="alert">{error}</p></WorkspaceDialog>}
    <div className="workbench-editor-tabbar">
      <button ref={treeToggle} type="button" className="btn-icon workbench-tree-toggle" aria-label="文件树" title={reviewingGit ? "Close Git Review to use the file tree" : "显示或隐藏文件树"} data-tooltip-always="true" aria-expanded={treeVisible && !reviewingGit} aria-controls="workbench-editor-tree" disabled={reviewingGit} onClick={toggleTree}><ToolbarIcon name="folderTree" /></button>
      <EditorFileTabs files={editorTabs} current={selectedTab} previous={state.files.find(file => editorSessionKey(file) === tabAccess.current.previous)?.id} dirty={dirty} changed={pendingDiskChanges} processing={processingTab} widthChars={tabWidth} shrinkShortTabs={shrinkShortTabs} select={select} close={id => closeTabs([id])} closeMany={closeTabs} discard={setDiscard} reorder={reorderTab} reveal={id => { void port.showBrowser(id).catch(report); }} report={report}
        favoriteAction={id => {
          const file = state.files.find(item => item.id === id)?.file;
          if (file && !file.bufferId && !file.libraryDocumentId) return favoriteAction({ rootId: file.rootId, node: file.node.id, directory: false, rootLabel: file.remoteHost ?? file.rootName });
        }}
        onOverflowChange={reportTabOverflow} onHoverProperties={properties.hover} onLeaveProperties={properties.leave} onDismissProperties={properties.dismissHover} onOpenProperties={properties.toggle} />
      <div className="workbench-tab-history" role="group" aria-label="文件标签导航">
        <button type="button" className="btn-icon" aria-label="上一个访问的文件" title={["上一个访问的文件", tabVisit(-1)?.file.node.name].filter(Boolean).join(" · ")}
          disabled={!tabVisit(-1) || visitPending || Boolean(state.closing)} onClick={() => navigateTabVisit(-1)}><ToolbarIcon name="filePrevious" /></button>
        <button type="button" className="btn-icon" aria-label="下一个访问的文件" title={["下一个访问的文件", tabVisit(1)?.file.node.name].filter(Boolean).join(" · ")}
          disabled={!tabVisit(1) || visitPending || Boolean(state.closing)} onClick={() => navigateTabVisit(1)}><ToolbarIcon name="fileNext" /></button>
        <button ref={switcherButton} type="button" className="btn-icon" aria-label="切换编辑文件"
          title={tabOverflow.count > 0 ? `切换编辑文件或打开收藏（另有 ${tabOverflow.count} 个标签未显示）` : "切换编辑文件或打开收藏"}
          aria-description={tabOverflow.count > 0 ? `另有 ${tabOverflow.count} 个标签未显示` : undefined}
          data-tab-overflow={tabOverflow.count || undefined}
          data-close-processing={tabOverflow.processing || undefined}
          aria-haspopup="dialog" aria-expanded={fileSwitcherOpen} onClick={event => openFileSwitcher(event.currentTarget)}><ToolbarIcon name="fileStack" /></button>
      </div>
    </div>
    {git.notice}
    {propertyTarget && propertyFile && <WorkbenchFileProperties key={propertyTarget.id} target={propertyTarget} info={properties.info} title={propertyFile.file.node.name}
      close={closeProperties} leave={properties.leave} keep={properties.cancelTimer} hold={properties.hold} />}
    <div className="workbench-editor-stage" data-git-review={reviewingGit || undefined}>
      <div ref={body} className="workbench-editor-body" data-tree-drawer={mobile || undefined} data-file-tree-side={treeLayout.side} style={{ "--workbench-tree-width": `${treeLayout.width}px` } as CSSProperties}>
        <div ref={standaloneTreeHost} className="workbench-editor-tree" data-dock-target="files" data-dock-drop={treeDropTarget}
          hidden={!treeLayout.visible || Boolean(dockedTreeHost)} />
        {createPortal(<aside id="workbench-editor-tree" className="workbench-tree-panel" aria-label="文件树"
          onContextMenu={event => event.preventDefault()}
          onKeyDown={event => {
            if (event.key !== "Escape" || !mobile || document.querySelector("dialog[open], [role=dialog]")) return;
            event.preventDefault();
            closeTree();
          }}>
          <div className="workbench-tree-heading"
            onPointerDown={event => {
              const button = event.target instanceof Element && event.target.closest("button");
              if (!button || button.matches(".document-panel-title")) (standaloneTreeDock.active ? standaloneTreeDock.begin : beginTreeDockDrag.current)?.(event.nativeEvent);
            }}
            onContextMenu={event => {
              const button = event.target instanceof Element && event.target.closest("button");
              if (!button || button.matches(".document-panel-title")) (standaloneTreeDock.active ? standaloneTreeDock.openMenu : openTreeDockMenu.current)?.(event.nativeEvent, event.currentTarget.querySelector(".document-panel-title") ?? event.currentTarget);
            }}>
            <button type="button" className="document-panel-title" aria-label="收起文件树" title={mobile ? "收起文件树" : "点击收起，拖动或右键调整停靠位置"} onClick={closeTree}><strong>文件树</strong></button>
            <span className="workbench-tree-heading-actions" ref={setTreeHeadingActions} />
            <button type="button" className="btn-icon" aria-label="在文件树中显示当前文件" title="在文件树中显示当前文件" disabled={!activeFile || Boolean(activeFile.file.libraryDocumentId) || activeFile.file.untitled} onClick={() => { void revealInTree().catch(report); }}><ToolbarIcon name="focus" /></button>
          </div>
          <EditorDirectoryTree workspace={host.workspace} onTrash={trashFromTree} headingActions={treeHeadingActions} directoryFooter={git.directoryFooter} active={treeLayout.visible} locating={!treeBehindTab} settings={settings} activeDocument={current} selection={treeSelection} directoryPath={treeDirectoryPath} reveal={treeReveal?.fileId === current ? treeReveal : undefined} browse={treeBrowse} favoriteAction={favoriteAction} onOpen={openTreeFile} onShowBrowser={() => { void port.showBrowser().catch(report); }} />
        </aside>, treeContent)}
        {treeLayout.visible && !dockedTreeHost && <div className="workbench-tree-divider" role="separator" aria-label="文件树宽度" aria-orientation="vertical"
          aria-valuemin={168} aria-valuemax={520} aria-valuenow={treeLayout.width} tabIndex={0}
          onPointerDown={event => {
            if (event.button !== 0) return;
            treeDrag.current = { start: event.clientX, width: treeLayout.width };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            if (treeDrag.current && event.currentTarget.hasPointerCapture(event.pointerId)) resizeTree(treeDrag.current.width + (event.clientX - treeDrag.current.start) * treeResizeDirection);
          }}
          onLostPointerCapture={() => { treeDrag.current = undefined; }}
          onDoubleClick={() => resizeTree(240)}
          onKeyDown={event => {
            if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
            event.preventDefault();
            resizeTree(event.key === "Home" ? 240 : treeLayout.width + (event.key === "ArrowLeft" ? -16 : 16) * treeResizeDirection);
          }} />}
        <div ref={container} className="cross-content workbench-editor-sessions" />
        {standaloneTreeDock.overlay}
      </div>
      {git.panel}
    </div>
    {reviewingGit && <EditorStatusBar enabled={false} statusActions={git.button} />}
    <DocumentDockFileTreeContext.Provider value={fileTreeDock}>{state.files.filter(item => !gitParking?.has(item.id)).map(item => {
      let closeRequest = closeRefs.current.get(item.id);
      if (!closeRequest) { closeRequest = { current: null }; closeRefs.current.set(item.id, closeRequest); }
      const library = Boolean(item.file.libraryDocumentId);
      const View = item.file.bufferId ? BufferView : SourceView;
      const activeDocument = current === item.id && (!git.activeDirectory || closingFileTabs || Boolean(state.closing));
      return <ParkedDocument key={editorSessionKey(item)} active={activeDocument} host={container}>
        <Suspense fallback={<p role="status">正在加载编辑工作区…</p>}><View tabSelected={current === item.id} closingTabs={Boolean(state.closing || closingFileTabs)} closingReview={Boolean(closeBatch)} diskChanges={diskChanges} diskChangePending={pendingDiskChanges.some(change => change.id === item.id)} diskChangeId={item.id} bufferId={item.file.bufferId!} onCreateDocument={createDocument} beforeCloseActions={!library && <><button type="button" className="btn-icon" aria-label="在文件浏览中显示" title="显示文件浏览窗口；保留当前编辑" onClick={showBrowser}><ToolbarIcon name="folder" /></button></>} secondaryActions={!library && !item.file.bufferId && !isRemoteRoot(item.file.rootId) && host.workspace.externalOpen && <button type="button" className="btn-icon" aria-label="使用默认应用打开" title="使用系统默认应用打开磁盘原文件" onClick={openExternal}><ToolbarIcon name="externalOpen" /></button>} file={item.file}
          documentPath={library ? "文档库" : item.file.bufferId ? item.file.bufferPath : item.file.remotePath ?? item.id}
          titleProperties={{ open: propertyTarget?.id === item.id && propertyTarget.mode === "click" && propertyTarget.anchor.matches(".note-title"), toggle: anchor => properties.toggle(item.id, anchor) }}
          onInspectProperties={propertyTarget?.id === item.id ? properties.publish : undefined}
          onFollowFile={(target, position) => followLink(item, target, position)}
          linkRequest={link?.id === item.id ? link.request : undefined}
          linkHistory={{ back: history.current.back, forward: history.current.forward }}
          onLinkHistory={(direction, position) => { void traverseLinks(direction, position).catch(report); }}
          relocation={state.relocation?.id === item.id ? state.relocation : undefined}
          relocationReply={port.relocationReply}
          gitStatus={!library && current === item.id && !reviewingGit ? git.button : undefined}
          gitLineBlame={!library && current === item.id && !reviewingGit ? git.lineBlame : undefined}
          restoreDraftOnOpen={state.restoredFiles?.includes(item.id)}
          navigationRequest={item.openRevision} active={activeDocument && !state.closing && !closingFileTabs} replacementPending={replacingTab === item.id} closeLabel="关闭当前文件" closeRequest={closeRequest} onClose={decision => { void port.remove(item.id, decision === "discard").catch(report); }} onCloseCancelled={() => { if (individualClose.current?.id === item.id) individualClose.current.cancel(); }} onDirtyChange={value => setDirty(previous => previous[item.id] === value ? previous : { ...previous, [item.id]: value })} host={host.source} provider={host.workspace.provider} settings={settings} preferences={preferences} /></Suspense>
      </ParkedDocument>;
    })}</DocumentDockFileTreeContext.Provider>
    {closeBatch && <EditorCloseBatch rows={closeBatch.rows}
      inspect={id => closeRefs.current.get(id)?.current?.batch?.inspect()}
      prepare={(id, action, target) => withCloseProgress(id, async () => {
        const session = closeRefs.current.get(id)?.current?.batch;
        if (!session) throw new Error("文件会话已变化，请取消后重试。");
        return action === "discard" ? session.planDiscard() : { prepared: await session.prepare(action, target) };
      })}
      compare={id => withCloseProgress(id, async () => {
        const session = closeRefs.current.get(id)?.current?.batch;
        if (!session) throw new Error("文件会话已变化，请取消后重试。");
        const result = await session.compare();
        const overwrite = result.overwrite;
        return { ...result, overwrite: overwrite && (() => withCloseProgress(id, overwrite)) };
      })}
      review={id => withCloseProgress(id, () => requestFileClose(id))}
      proceed={decisions => { setCloseBatch(undefined); closeBatch.proceed(decisions); }}
      cancel={() => { setCloseBatch(undefined); closeBatch.cancel(); }} />}
    {discard && <WorkspaceDialog title="删除本机编辑草稿" onClose={() => { if (!discarding) setDiscard(null); }}><p>删除后无法恢复此编辑文档的未保存内容，已经保存的磁盘文件不会删除。</p><button type="button" disabled={discarding} onClick={() => setDiscard(null)}>取消</button><button type="button" disabled={discarding} onClick={() => {
      const id = state.files.find(item => item.id === discard)?.file.bufferId;
      if (!id) { setDiscard(null); return; }
      setDiscarding(true); void bufferDocumentPort.discard(id).then(() => setDiscard(null), report).finally(() => setDiscarding(false));
    }}>确认删除</button></WorkspaceDialog>}
    {fileSwitcherOpen && <EditorFileSwitcher onClose={() => setFileSwitcherOpen(false)} current={selectedTab}
      favorites={favorites} settings={settings} trigger={fileSwitcherTrigger} onOpenFile={openFavoriteFile}
      onBrowseDirectory={item => {
        git.revealFileTree();
        showTree(true);
        setTreeBrowse({ rootId: item.rootId, node: item.node, request: ++treeBrowseSerial.current });
      }}
      commands={editorTabs.map(item => ({
        id: item.id, label: item.name, detail: [item.remoteHost, item.locationHint ?? (item.library ? "文档库" : containingDirectory(item.path))].filter(Boolean).join(" · "),
        keywords: item.path,
        state: [dirty[item.id] && "未保存", pendingDiskChanges.some(change => change.id === item.id) && "磁盘版本有变更", processingTab === item.id && "正在处理关闭"].filter(Boolean).join(" · "),
        run: () => select(item.id),
      }))} />}
    {!state.files.length && !reviewingGit && <div className="workbench-editor-empty">
      <span role="status">从文件浏览窗口打开现有文件。</span>
      <button type="button" onClick={createDocument}>新建文件</button>
    </div>}
    {protection.surfaces}
  </main>;
}
