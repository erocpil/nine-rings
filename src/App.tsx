import { DiskChangeNotice } from "./components/DiskChangeNotice";
import { useDiskChanges } from "./hooks/useDiskChange";
import { NineRingsDiskChanges, NineRingsDiskTabs } from "./components/NineRingsDiskChanges";
import { useBrowserSidebarSession } from "./hooks/useBrowserSidebarSession";
import { useNativeMenuHost } from "./hooks/useNativeMenuHost";
import { useNativeMenuActions } from "./hooks/useNativeMenuActions";
import { useDocumentSequence } from "./hooks/useDocumentSequence";
import { adjacentDocuments } from "./lib/plugin-system/document-navigation";
import { VOCABULARY_VIEW, vocabularyDocuments } from "./lib/plugin-system/builtin-vocabulary";
import { documentAfterDelete } from "./lib/document-after-delete";
import { readRecentNoteIds } from "./lib/quick-switcher";
import { workspaceDocuments } from "./lib/workspace-summary";
import { FocusDocumentTabs } from "./components/FocusDocumentTabs";
import { FocusAppearanceMenu } from "./components/FocusAppearanceMenu";
import { SelectionHoverToolbar } from "./components/SelectionHoverToolbar";
import { mainViews } from "./lib/plugin-system/main-view-registry";
import { usePluginMainView } from "./hooks/usePluginMainView";
import { IMAGE_INSERT_EVENT } from "./lib/image-library/viewer-request";
import { documentToolEnabled } from "./lib/plugin-system/builtin-tool-preferences";
import { workspacePanels } from "./lib/plugin-system/panel-registry";
import { PLUGINS_ENABLED_KEY } from "./lib/plugin-system/runtime";
import { imageViewerEnabled } from "./lib/plugin-system/builtin-image-viewer";
import { localFilesEnabled } from "./lib/plugin-system/builtin-local-files";
import { openFileBrowser } from "./lib/plugin-system/builtin-file-browser";
import { openLocalFileView } from "./lib/plugin-system/local-file-view";
import { announceLocalFileOpened, LOCAL_FILE_REVEAL_EVENT, localFileIdentity, readRecentLocalFiles, rememberRecentLocalFile, type RecentLocalFile } from "./lib/local-files/recent";
import { checkpointLocalFile } from "./lib/local-files/session";
import { focusTabIds, localFocusTabIds, readFocusTabs, readLocalFocusTabs, saveFocusTabs, saveLocalFocusTabs } from "./lib/focus-tabs";

import { suspendPluginWork } from "./lib/plugin-system/runtime";
import { DesktopRecoveryNotice } from "./components/DesktopRecoveryStatus";
import { useQuitConfirmation } from "./hooks/useQuitConfirmation";
import type { DocumentOpenOptions } from "./lib/document-open";
import { useDocumentOpenStore } from "./stores/useDocumentOpenStore";
import { effectiveWorkspaceLayout } from "./lib/interface-style";
import "./components/QuitConfirmation.css";
import { mergeDocumentMetadata } from "./lib/document-metadata";
import { preserveReadingPositions } from "./lib/reading-position";
import { ReadingTypographyProvider } from "./components/ReadingTypographyProvider";
import { RetainedDocument } from "./components/RetainedDocument";
import { useWorkspaceLayout } from "./hooks/useWorkspaceLayout";
import { readDesktopSidebarState, saveDesktopSidebarState, normalizeSidebarOrder, sidebarPanelLabel } from "./lib/desktop-sidebar-state";
import { readWorkspaceLayout, saveWorkspaceLayout, type WorkspaceLayout } from "./lib/workspace-layout";
import { useDocumentNavigation } from "./hooks/useDocumentNavigation";
import { NavigationButtons } from "./components/NavigationButtons";
import { EditorFoldIconContext } from "./components/EditorFoldIconContext";
import { useEdgeScrollbars } from "./hooks/useEdgeScrollbars";
import { useWorkspaceSidebar } from "./hooks/useWorkspaceSidebar";
import { useSidebarPresentation } from "./hooks/useSidebarPresentation";
import { useSidebarHoverPreview } from "./hooks/useSidebarHoverPreview";
import { useEditorStartup } from "./hooks/useEditorStartup";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent } from "react";
import { useNoteSessionBoundary } from "./hooks/useNoteSessionBoundary";
import { flushSync } from "react-dom";
import { useNotes } from "./hooks/useNotes";
import { isEncrypted, documentSessionKey, decryptDocument } from "./lib/document-crypto";
import { sealContent, setDocumentPassword, setPathPassword, removeEmptyProtectedPath } from "./lib/document-protection";
import { ToolbarIcon } from "./components/ToolbarIcon";
import type { ReadingLibrarySession } from "./components/ReadingLibrary";
import { WorkspaceSwitch } from "./components/WorkspaceSwitch";
import { WorkspacePanelHeading } from "./components/WorkspacePanelHeading";
import { WorkspaceDialog } from "./components/WorkspaceDialog";
import { PasswordRequestCancelled } from "./lib/password-request";
import "./components/ReadingLibrary.css";
import { UndoToast } from "./components/UndoToast";
import type { UndoState } from "./components/UndoToast";
import { useSearch } from "./hooks/useSearch";
import { useDevImport } from "./hooks/useDevImport";
import { useNotesStore } from "./stores/useNotesStore";
import { api } from "./lib/api";
import { localDateKey } from "./lib/local-date";
import { bindViewportEdgeSwipe, swipeViewport } from "./lib/edge-swipe";
import { MOBILE_VIEWPORT_QUERY, useEdgeDrawer, useMobileViewport } from "./hooks/useEdgeDrawer";
import { useAutoSave } from "./hooks/useAutoSave";
import { useSettings } from "./hooks/useSettings";
import DocTree from "./components/DocTree";
import { NotesPanel, type NotesPanelSession } from "./components/NotesPanel";
import { DocumentBrowser, type DocumentBrowserSession, type DocumentBrowserRequest } from "./components/DocumentBrowser";
import { DocMOC } from "./components/DocMOC";
import type { DeltaOps, DocumentMetadata, ExternalMarkdownSource, Note, DocType, SearchNavigationTarget } from "./types/models";
import { untitledDocumentName } from "./lib/untitled-document";
import { pushSnapshotBusy, useGitHubPushJob } from "./lib/sync/push-job";
import { ExhibitionWorkspace, ExhibitionWelcome } from "./components/ExhibitionWorkspace";
import { isTauriRuntime } from "./lib/runtime";
import { hideTauriWindowToTray } from "./lib/fullscreen";
import { useAppKeyboardShortcuts } from "./hooks/useAppKeyboardShortcuts";
import { editorAppearanceVariables } from "./lib/editor-appearance";
import { isPathUnder } from "./lib/storage/core";
import { normalizeStoragePath } from "./lib/storage/core";
import { documentSourceLanguage } from "./lib/document-language";
import { getPathAncestors } from "./lib/move-to";
import { resolveFolderRename } from "./lib/folder-rename";
import { useWebPlatform } from "./hooks/useWebPlatform";
import { WebStatusBanner } from "./components/WebStatusBanner";
import { PullRecoveryStatus } from "./components/PullRecoveryStatus";
import { PublicationRecoveryStatus } from "./components/PublicationRecoveryStatus";
import { BackupRestoreStatus } from "./components/BackupRestoreStatus";
import { withBackupRestoreReadLock } from "./lib/backup-restore-coordination";
import { SearchResultsPanel } from "./components/SearchResultsPanel";
import { subscribeToDataChanges } from "./lib/tab-coordination";
import { rememberRecentNote, markRecentNoteEdited, markRecentNoteAccessed } from "./lib/quick-switcher";
import {
  cacheEditorDocument,
  promoteCachedEditorDocument,
} from "./lib/editor-session-cache";
import { deltaToProseMirrorAsync } from "./lib/data-transform-client";

const WORKSPACE_TARGET_KEY = "nr:workspaceTarget";
const DOC_TREE_COLLAPSED_KEY = "nr:docTreeCollapsed";
const PDF_DOC_TYPE_LABELS: Record<DocType, string> = {
  explanation: "解释",
  "how-to": "指南",
  reference: "参考",
  tutorial: "教程",
};

const LocalFilesPanel = lazy(() => import("./components/LocalFilesPanel").then(module => ({ default: module.LocalFilesPanel })));
const LocalFileView = lazy(() => import("./components/LocalFileView").then(module => ({ default: module.LocalFileView })));
const DualPaneFileBrowser = lazy(() => import("./components/DualPaneFileBrowser").then(module => ({ default: module.DualPaneFileBrowser })));
const ImageLibraryPanel = lazy(() => import("./components/ImageLibraryPanel").then(module => ({ default: module.ImageLibraryPanel })));
const ImageViewer = lazy(() => import("./components/ImageViewerDialog").then(module => ({ default: module.ImageViewer })));
const ImageViewerHost = lazy(() => import("./components/ImageViewerDialog").then(module => ({ default: module.ImageViewerHost })));
const RecycleBin = lazy(() => import("./components/RecycleBin").then((module) => ({ default: module.RecycleBin })));
const VersionHistory = lazy(() => import("./components/VersionHistory").then((module) => ({ default: module.VersionHistory })));
const SettingsPanel = lazy(() => import("./components/SettingsPanel").then((module) => ({ default: module.SettingsPanel })));
const VocabularyPanel = lazy(() => import("./components/VocabularyPanel").then(module => ({ default: module.VocabularyPanel })));
const VocabularyLearningView = lazy(() => import("./components/VocabularyLearningView").then(module => ({ default: module.VocabularyLearningView })));
const TitleBar = lazy(() => import("./components/TitleBar"));
const PropertiesPanel = lazy(() => import("./components/PropertiesPanel"));
const FolderPropertiesPanel = lazy(() => import("./components/FolderPropertiesPanel"));
const DocCreateDialog = lazy(() => import("./components/DocCreateDialog"));
const QuickSwitcher = lazy(() => import("./components/QuickSwitcher"));
const SearchBar = lazy(() => import("./components/SearchBar").then(module => ({ default: module.SearchBar })));
const PdfReader = lazy(() => import("./components/PdfReader"));
const ReadingLibrary = lazy(() => import("./components/ReadingLibrary"));
const EpubReader = lazy(() => import("./components/EpubReader"));
const loadNoteEditor = () => import("./components/NoteEditor")
  .then((module) => ({ default: module.NoteEditor }));
const NoteEditor = lazy(loadNoteEditor);

type WorkspaceTarget =
  | { kind: "note"; noteId: string }
  | { kind: "folder"; path: string }
  | { kind: "concept"; concept: string };

function readWorkspaceTarget(): WorkspaceTarget | null {
  try {
    const raw = localStorage.getItem(WORKSPACE_TARGET_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<WorkspaceTarget>;
    if (value.kind === "note" && typeof value.noteId === "string" && value.noteId) {
      return { kind: "note", noteId: value.noteId };
    }
    if (value.kind === "folder" && typeof value.path === "string" && value.path) {
      return { kind: "folder", path: value.path };
    }
    if (value.kind === "concept" && typeof value.concept === "string" && value.concept) {
      return { kind: "concept", concept: value.concept };
    }
  } catch { /* ignore malformed legacy state */ }
  return null;
}

function saveWorkspaceTarget(target: WorkspaceTarget): void {
  localStorage.setItem(WORKSPACE_TARGET_KEY, JSON.stringify(target));
}

function App() {
  useEdgeScrollbars();
  const webPlatform = useWebPlatform();
  const [applyingWebUpdate, setApplyingWebUpdate] = useState(false);
  const webUpdateInFlight = useRef(false);

  // 先提交轻量应用外壳，再并行下载编辑器。这样低性能手机不必等待 TipTap
  // 解析完成才看到界面，同时通常能在 IndexedDB 恢复文档前完成代码预热。
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => { void loadNoteEditor(); });
    return () => window.cancelAnimationFrame(frame);
  }, []);
  const startupWorkspaceTargetRef = useRef<WorkspaceTarget | null>(readWorkspaceTarget());
  const startupLastNoteIdRef = useRef(localStorage.getItem("nr:lastNote"));
  const startupNoteIdRef = useRef(
    startupWorkspaceTargetRef.current?.kind === "note"
      ? startupWorkspaceTargetRef.current.noteId
      : startupWorkspaceTargetRef.current
        ? undefined
        : startupLastNoteIdRef.current ?? undefined,
  );
  const restoreWorkspaceInsteadOfNote =
    startupWorkspaceTargetRef.current?.kind === "folder"
    || startupWorkspaceTargetRef.current?.kind === "concept";
  const {
    loading,
    startupReady,
    selectedNote,
    refreshNotes,
    selectNote,
    updateNote,
    deleteNote,
  } = useNotes(startupNoteIdRef.current, !restoreWorkspaceInsteadOfNote);

  const batchDelete = useNotesStore((s) => s.batchDelete);
  const { search, results, query, setQuery, error: searchError, clear: clearSearch } = useSearch();
  const [docResults, setDocResults] = useState<Awaited<ReturnType<typeof api.docs.searchSummaries>> | null>(null);
  const [searchCancelRequestId, setSearchCancelRequestId] = useState(0);
  const [docSearchText, setDocSearchText] = useState("");
  const [docSearching, setDocSearching] = useState(false);
  const [docSearchError, setDocSearchError] = useState("");
  const docSearchRequestIdRef = useRef(0);
  const [editorSearchTarget, setEditorSearchTarget] = useState<SearchNavigationTarget | null>(null);
  const [externalNoteConflict, setExternalNoteConflict] = useState(false);
  const [externalReloading, setExternalReloading] = useState(false);
  const [externalReloadKey, setExternalReloadKey] = useState(0);
  const searchRequestIdRef = useRef(0);

  const [startupRestoreComplete, setStartupRestoreComplete] = useState(false);
  const selectedNoteId = selectedNote?.id ?? null;
  const [selectedNoteLastAccessedAt, setSelectedNoteLastAccessedAt] = useState<string | null>(null);
  const selectedNoteRef = useRef(selectedNote);
  selectedNoteRef.current = selectedNote;
  const { editorReadyNoteId, secondaryUiReady } = useEditorStartup({
    selectedNoteId, selectedNoteRef, startupRestoreComplete,
  });

  // ── 自动保存 Hook ──
  const autoSave = useAutoSave({
    onSave: async (noteId, data) => {
      if (typeof data.title === "string" && !data.title.trim()) {
        const [note, documents] = await Promise.all([api.notes.get(noteId), api.docs.summaries()]);
        if (!note) throw new Error("文档已不存在，无法保存标题");
        // Preserve the queue-owned snapshot identity: copying it would route
        // this save back through the coordinator and wait on its own job.
        data.title = untitledDocumentName(documents, note.storagePath ?? "", noteId, note.title);
      }
      const updated = await updateNote(noteId, data);
      promoteCachedEditorDocument(noteId, updated.updated_at);
      markRecentNoteEdited(noteId);
    },
  });
  const flushAutoSave = autoSave.flush;
  const pluginViewState = usePluginMainView(async () => {
    const current = mainViews.getSnapshot().current;
    if (current?.renderer === "local-file") await checkpointLocalFile(localFileIdentity(current.data));
    await flushAutoSave();
  }, saveError => {
    useNotesStore.setState({ error: `无法切换视图，当前内容已保留：${saveError instanceof Error ? saveError.message : String(saveError)}` });
  });
  const pluginMainView = pluginViewState.current;
  const [diskNoticeTarget, setDiskNoticeTarget] = useState<HTMLDivElement | null>(null);
  const [diskChanges] = useState(() => new NineRingsDiskChanges());
  const pendingDiskChanges = useDiskChanges(diskChanges);
  const mountedDiskId = pluginMainView?.renderer === "local-file" ? localFileIdentity(pluginMainView.data) : undefined;
  const pluginMainActive = Boolean(pluginMainView && !pluginViewState.suspended);
  const fileBrowserMainActive = pluginMainActive && pluginMainView?.renderer === "file-browser";
  const pluginViewDocument = useRef(selectedNote?.id ?? null);
  useEffect(() => {
    const id = selectedNote?.id ?? null;
    if (pluginViewDocument.current !== id) { pluginViewDocument.current = id; mainViews.close(); }
  }, [selectedNote?.id]);
  const quitHint = useQuitConfirmation(flushAutoSave);
  const { getPendingData, discardPending, setNoteId: setAutoSaveNoteId } = autoSave;
  const applyWebUpdate = useCallback(() => {
    if (webUpdateInFlight.current) return;
    webUpdateInFlight.current = true;
    setApplyingWebUpdate(true);
    const resumePlugins = suspendPluginWork();
    void flushAutoSave()
      .then(webPlatform.applyUpdate)
      .catch((error) => {
        resumePlugins();
        useNotesStore.setState({ error: `更新未完成，已保留本地数据：${error instanceof Error ? error.message : String(error)}` });
      })
      .finally(() => {
        webUpdateInFlight.current = false;
        setApplyingWebUpdate(false);
      });
  }, [flushAutoSave, webPlatform.applyUpdate]);

  const exportEmergencyBackup = useCallback(async () => {
    try {
      const json = await withBackupRestoreReadLock(() => api.export.data());
      const pending = getPendingData();
      let backup = json;
      if (pending) {
        const parsed = JSON.parse(json) as { notes?: Array<Record<string, unknown>> };
        const target = parsed.notes?.find((note) => note.id === pending.noteId);
        if (target) {
          const changes = { ...pending.changes };
          const stored = typeof target.content === "string" ? JSON.parse(target.content) : target.content;
          if (isEncrypted(stored) && changes.content && !isEncrypted(changes.content)) {
            const key = documentSessionKey(pending.noteId);
            if (!key) throw new Error("加密文档的恢复导出需要当前编辑会话的密钥");
            changes.content = await sealContent(changes.content, key);
          }
          Object.assign(target, changes);
        }
        backup = JSON.stringify(parsed, null, 2);
      }
      const { saveJsonBackup } = await import("./lib/local-backup-export");
      await saveJsonBackup(backup, `nine-rings-recovery-${localDateKey()}.json`);
    } catch (backupError) {
      console.error("[Recovery] 紧急导出失败:", backupError);
      useNotesStore.setState({
        error: `恢复文件导出失败：${backupError instanceof Error ? backupError.message : String(backupError)}`,
      });
    }
  }, [getPendingData]);

  const retryFailedSave = useCallback(() => {
    void flushAutoSave()
      .then(() => useNotesStore.getState().clearError())
      .catch((saveError) => console.error("[Recovery] 重试保存失败:", saveError));
  }, [flushAutoSave]);

  useEffect(() => {
    let active = true;
    let request = 0;
    const unsubscribe = subscribeToDataChanges((event) => {
      const current = useNotesStore.getState().selectedNote;
      if (!current || (event.type !== "data-imported" && event.noteId !== current.id)) return;
      const generation = ++request;
      if (event.type === "note-deleted" || getPendingData()) {
        setExternalNoteConflict(true);
        return;
      }
      void api.notes.get(current.id).then(async (note) => {
        if (!active || generation !== request) return;
        const latest = useNotesStore.getState().selectedNote;
        if (latest?.id !== current.id) return;
        // Read pending state synchronously again: React's status at the time
        // of the broadcast cannot protect edits made while this read awaits.
        // Also reject an old snapshot after a local save or another selection.
        if (getPendingData() || latest !== current || !note) {
          setExternalNoteConflict(true);
          return;
        }
        await discardPending();
        if (!active || generation !== request || useNotesStore.getState().selectedNote !== current) return;
        if (getPendingData()) { setExternalNoteConflict(true); return; }
        selectNote(note);
        setExternalReloadKey((key) => key + 1);
      }).catch(() => {
        if (active && generation === request && useNotesStore.getState().selectedNote?.id === current.id) {
          setExternalNoteConflict(true);
        }
      });
    });
    return () => { active = false; unsubscribe(); };
  }, [discardPending, getPendingData, selectNote, selectedNoteId]);

  const loadExternalNote = useCallback(async () => {
    const noteId = useNotesStore.getState().selectedNote?.id;
    if (!noteId) return;
    setExternalReloading(true);
    try {
    await discardPending();
    const note = await api.notes.get(noteId);
    if (useNotesStore.getState().selectedNote?.id !== noteId) return;
    setExternalNoteConflict(false);
    if (note) {
      selectNote(note);
      setExternalReloadKey((key) => key + 1);
    } else {
      selectNote(null);
      void refreshNotes();
    }
    } catch (error) {
      useNotesStore.setState({ error: `载入外部版本失败：${error instanceof Error ? error.message : String(error)}` });
    } finally { setExternalReloading(false); }
  }, [discardPending, selectNote, refreshNotes]);

  const keepLocalNote = useCallback(() => {
    void flushAutoSave().then(() => setExternalNoteConflict(false)).catch((saveError) => {
      useNotesStore.setState({ error: `覆盖未完成，待保存修改仍保留：${saveError instanceof Error ? saveError.message : String(saveError)}` });
    });
  }, [flushAutoSave]);

  const [workspaceHomeRequested, setWorkspaceHomeRequested] = useState(false);
  const [homeOverviewCollapseRequest, setHomeOverviewCollapseRequest] = useState(0);
  const [docTreeReveal, setDocTreeReveal] = useState<{ id: string; sequence: number } | null>(null);
  const [exhibitionReaderActive, setExhibitionReaderActive] = useState(false);

  const handleSelectNote = useCallback((note: Note | null, options?: DocumentOpenOptions, preserveMainView = false) => {
    setDocTreeReveal(null);
    if (!preserveMainView) mainViews.close();
    if (note) {
      const focusTabs = readFocusTabs();
      if (focusTabs.closed.includes(note.id)) {
        saveFocusTabs({ closed: focusTabs.closed.filter(id => id !== note.id) });
      }
    }
    useDocumentOpenStore.getState().open(note?.id ?? null, options);
    setWorkspaceHomeRequested(false);
    setExhibitionReaderActive(false);
    if (note) {
      setWorkspaceHomeChromeHidden(false);
      setExhibitionReturnTarget(null);
      setSelectedFolderPath(null);
      setSelectedConcept(null);
    }
    selectNote(note);
  }, [selectNote]);

  useNoteSessionBoundary(selectedNote?.id ?? null, setAutoSaveNoteId);

  const handleDocSearch = useCallback(async (q: import("./components/SearchBar").GlobalSearchQuery) => {
    const requestId = ++docSearchRequestIdRef.current;
    clearSearch();
    setDocSearchError("");
    if (!q.text && !q.storagePath && !q.docType && !q.concept) {
      setDocResults(null);
      setDocSearchText("");
      setDocSearching(false);
      return;
    }
    setDocSearchText(q.text || "");
    setDocResults([]);
    setDocSearching(true);
    try {
      // 搜索索引来自持久化内容；先冲刷 600ms 防抖中的编辑，避免
      // 用户刚修改正文就重新搜索时读到旧的 search_text。
      await flushAutoSave();
      if (requestId !== docSearchRequestIdRef.current) return;
      // Search all documents unless explicit document filters are active.
      if (!q.storagePath && !q.docType && !q.concept) {
        await search(q.text, q.options);
        if (requestId === docSearchRequestIdRef.current) setDocResults(null);
        return;
      }
      const notes = await api.docs.searchSummaries({
        text: q.text || undefined,
        storagePath: q.storagePath,
        docType: q.docType,
        concept: q.concept,
        options: q.options,
      });
      if (requestId === docSearchRequestIdRef.current) {
        setDocResults(notes);
      }
    } catch (error) {
      if (requestId === docSearchRequestIdRef.current) {
        setDocResults([]);
        setDocSearchError(`搜索失败：${String(error)}`);
        console.error("[App] 搜索前保存或文档搜索失败:", error);
      }
    } finally {
      if (requestId === docSearchRequestIdRef.current) {
        setDocSearching(false);
      }
    }
  }, [clearSearch, flushAutoSave, search]);

  const [recycleOpen, setRecycleOpen] = useState(false);
  const [readingLibraryOpen, setReadingLibraryOpen] = useState(false);
  const [exhibitionReturnTarget, setExhibitionReturnTarget] = useState<{
    noteId: string | null;
    folder: string | null;
    concept: string | null;
    desktopSidebar: ReturnType<typeof readDesktopSidebarState>;
    sidebarWidthOverride?: number;
    workspaceLayout: WorkspaceLayout;
    editorViewportWidth: number | null;
    editorViewportHeight: number | null;
    readingLibraryOpen: boolean;
    pdfReaderDocumentId: string | null;
    epubReaderDocumentId: string | null;
    activeReaderFormat: "pdf" | "epub" | null;
    exhibitionReaderActive: boolean;
    homeOpenedReader: { format: "pdf" | "epub"; documentId: string } | null;
  } | null>(null);
  const [workspaceHomeChromeHidden, setWorkspaceHomeChromeHidden] = useState(false);
  const [workspaceHomePanelActivated, setWorkspaceHomePanelActivated] = useState(false);
  const [readingLibraryError, setReadingLibraryError] = useState<string | null>(null);
  const readingLibrarySession = useRef<ReadingLibrarySession>({ format: "all", query: "", scrollTop: 0 });
  const [pdfReaderDocumentId, setPdfReaderDocumentId] = useState<string | null>(null);
  const [activeReaderFormat, setActiveReaderFormat] = useState<"pdf" | "epub" | null>(null);
  const [pdfReaderTargetHighlightId, setPdfReaderTargetHighlightId] = useState<string | null>(null);
  const [pdfReaderTargetRange, setPdfReaderTargetRange] = useState<{ page: number; start: number; end: number } | null>(null);
  const [pdfReaderFullscreen, setPdfReaderFullscreen] = useState(false);
  const [epubReaderDocumentId, setEpubReaderDocumentId] = useState<string | null>(null);
  const [epubReaderTargetHighlightId, setEpubReaderTargetHighlightId] = useState<string | null>(null);
  const [epubReaderFullscreen, setEpubReaderFullscreen] = useState(false);
  const [docTreePopupOpen, setDocTreePopupOpen] = useState(false);
  const documentBrowserSession = useRef<DocumentBrowserSession>({});
  const [documentBrowserRequest, setDocumentBrowserRequest] = useState<DocumentBrowserRequest>();
  const [activeWorkspaceSummary, setActiveWorkspaceSummary] = useState<import("./lib/workspace-summary").WorkspaceSummaryKind | null>(null);
  const summarySidebarSnapshot = useRef<{
    kind: import("./lib/workspace-summary").WorkspaceSummaryKind;
    layout: import("./lib/desktop-sidebar-state").DesktopSidebarState;
    width?: number;
    browser: DocumentBrowserSession;
    popup: boolean;
    homeActivated: boolean;
    homeChromeHidden: boolean;
  } | null>(null);

  const notesPanelSession = useRef<NotesPanelSession>({});
  const [browserToolbarHost, setBrowserToolbarHost] = useState<HTMLDivElement | null>(null);
  const contributedPanels = useSyncExternalStore(workspacePanels.subscribe, workspacePanels.getSnapshot);
  const [desktopPanel, setDesktopPanel] = useState(() => readDesktopSidebarState().panel);
  useEffect(() => {
    // The saved panel is read during render, but startPluginRuntime runs in a
    // later effect. Consult persisted intent here; runtime activation can lag
    // this effect on a cold start and must not erase a valid files-panel choice.
    let pluginPreferenceEnabled = false;
    try {
      pluginPreferenceEnabled = localStorage.getItem(PLUGINS_ENABLED_KEY) === "true";
    } catch {
      /* A missing preference means the optional plugin panel is unavailable. */
    }
    if (((desktopPanel === "images" && (!pluginPreferenceEnabled || !imageViewerEnabled())) || desktopPanel === "vocabulary" || (desktopPanel === "files" && (!pluginPreferenceEnabled || !localFilesEnabled()))) && !contributedPanels.some(panel => panel.id === desktopPanel)) {
      setDesktopPanel("tree");
      setSidebarHidden(true);
    }
  }, [contributedPanels, desktopPanel]);
  const [sidebarBrowserToolbarHost, setSidebarBrowserToolbarHost] = useState<HTMLDivElement | null>(null);
  const [docTreeToolbarHost, setDocTreeToolbarHost] = useState<HTMLDivElement | null>(null);
  const [undo, setUndo] = useState<UndoState | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const [versionOpen, setVersionOpen] = useState(false);
  const [pdfExportRequestId, setPdfExportRequestId] = useState(0);
  const [syncUiBusy, setSyncBusy] = useState(false);
  const snapshotBusy = useGitHubPushJob(pushSnapshotBusy);
  const syncBusy = syncUiBusy || snapshotBusy;
  const [protectionBusy, setProtectionBusy] = useState(false);
  useEffect(() => {
    if (!(protectionBusy || syncBusy)) return;
    const { current, pending } = mainViews.getSnapshot();
    if (current?.renderer === "vocabulary" || pending?.renderer === "vocabulary") mainViews.close();
  }, [protectionBusy, syncBusy]);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const { config, settingsOpen, setSettingsOpen, handleConfigChange } = useSettings();
  const selectedDocumentMetadata = selectedNote?.content.metadata;
  const pdfDocumentInfo = selectedNote ? {
    author: selectedDocumentMetadata?.author || config?.user_name,
    organization: selectedDocumentMetadata?.organization || config?.user_organization,
    email: selectedDocumentMetadata?.email || config?.user_email,
    website: selectedDocumentMetadata?.website || config?.user_website,
    summary: selectedDocumentMetadata?.summary,
    keywords: selectedDocumentMetadata?.keywords,
    language: selectedDocumentMetadata?.language || config?.user_default_language,
    version: selectedDocumentMetadata?.version,
    copyright: selectedDocumentMetadata?.copyright || config?.user_copyright,
    license: selectedDocumentMetadata?.license || config?.user_default_license,
    documentType: selectedNote.docType ? PDF_DOC_TYPE_LABELS[selectedNote.docType] : undefined,
    path: selectedNote.storagePath,
    tags: selectedNote.tags,
    concepts: selectedNote.concepts,
    createdAt: selectedNote.created_at,
    updatedAt: selectedNote.updated_at,
  } : undefined;
  const handleEditorFontSizeChange = useCallback((size: number) => {
    if (config && config.interface_style !== "classic") return;
    void api.config.set({ note_font_size: Math.min(32, Math.max(12, size)) })
      .then(handleConfigChange)
      .catch((error) => console.error("[App] 保存编辑器字号失败:", error));
  }, [handleConfigChange, config]);
  const FOCUS_KEY = "nr:focusMode";
  const [focusMode, setFocusMode] = useState(() => {
    return localStorage.getItem(FOCUS_KEY) === "true";
  });
  const HIDDEN_KEY = "nr:sidebarHidden";
  const [searchExpanded, setSearchExpanded] = useState(false);
  const globalSearchQueryRef = useRef<import("./components/SearchBar").GlobalSearchQuery>({ text: "" });
  const headerSearchInputRef = useRef<HTMLInputElement>(null);
  const globalSearchRestoreFocusRef = useRef<HTMLElement | null>(null);
  const openGlobalSearch = useCallback((event?: ReactMouseEvent<HTMLElement>) => {
    const active = event?.currentTarget ?? document.activeElement;
    globalSearchRestoreFocusRef.current =
      active instanceof HTMLElement && active !== document.body
        ? active
        : null;
    flushSync(() => {
      setDocTreePopupOpen(false);
      setQuickSwitcherOpen(false);
      setSearchExpanded(true);
    });
  }, []);
  const [sidebarHidden, setSidebarHidden] = useState(() => {
    if (!window.matchMedia(MOBILE_VIEWPORT_QUERY).matches) return readDesktopSidebarState().hidden;
    const persisted = localStorage.getItem(HIDDEN_KEY);
    if (persisted !== null) return persisted === "true";
    return typeof window !== "undefined" && window.matchMedia(MOBILE_VIEWPORT_QUERY).matches;
  });
  const autoCleanDaysRef = useRef<number | null>(null);
  const configuredAutoCleanDays = config?.auto_clean_days;
  useEffect(() => {
    const days = configuredAutoCleanDays;
    if (!days || autoCleanDaysRef.current === days) return;
    autoCleanDaysRef.current = days;
    void api.recycle.cleanOld(days).catch((error) => {
      autoCleanDaysRef.current = null;
      console.error("[App] 自动清理回收站失败:", error);
    });
  }, [configuredAutoCleanDays]);
  const closeSidebarOnNarrowScreen = useCallback(() => {
    if (window.matchMedia(MOBILE_VIEWPORT_QUERY).matches) {
      setSidebarHidden(true);
    }
  }, []);

  const handleQuickSwitch = useCallback(async (note: Note, options?: DocumentOpenOptions) => {
    setQuery("");
    setDocResults(null);
    setDocSearchText("");
    setDocSearching(false);
    setQuickSwitcherOpen(false);
    handleSelectNote(note, options);
    closeSidebarOnNarrowScreen();
  }, [closeSidebarOnNarrowScreen, handleSelectNote, setQuery]);
  const [docCreateOpen, setDocCreateOpen] = useState(false);
  const [docTreeKey, setDocTreeKey] = useState(0);
  const [docTreeCollapsed, setDocTreeCollapsed] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(DOC_TREE_COLLAPSED_KEY);
      return raw ? new Set(JSON.parse(raw)) : new Set<string>();
    } catch {
      return new Set<string>();
    }
  });
  const refreshNoteViews = useCallback(() => {
    setDocTreeKey((key) => key + 1);
  }, []);
  const [selectedFolderPath, setSelectedFolderPath] = useState<string | null>(() => {
    const target = startupWorkspaceTargetRef.current;
    return target?.kind === "folder" ? target.path : null;
  });
  const [selectedConcept, setSelectedConcept] = useState<string | null>(() => {
    const target = startupWorkspaceTargetRef.current;
    return target?.kind === "concept" ? target.concept : null;
  });
  const [propertiesOpen, setPropertiesOpen] = useState(false);

  const revealDocTreePath = useCallback((targetPath: string, sourcePath?: string) => {
    setDocTreeCollapsed((previous) => {
      const next = new Set(previous);
      if (sourcePath) {
        for (const path of next) {
          if (isPathUnder(path, sourcePath)) next.delete(path);
        }
      }
      for (const path of getPathAncestors(targetPath)) next.delete(path);
      return next;
    });
  }, []);

  useEffect(() => {
    const documentPath = selectedNote?.storagePath;
    if (!documentPath) return;
    // 文档可能从快速切换、搜索或冷启动恢复，需要定位到所属目录。
    // 选择文档时统一准备好文档树及其完整祖先路径；侧栏即使当前隐藏，
    // 用户在手机上再次打开时也会直接看到当前文档所在位置。
    revealDocTreePath(documentPath);
  }, [revealDocTreePath, selectedNote?.id, selectedNote?.storagePath]);

  const createQuickDocument = useCallback(async (storagePath: string, language = "") => {
    if (syncBusy) return;
    try {
      await flushAutoSave();
      const normalizedPath = normalizeStoragePath(storagePath || "ideas");
      const existing = await api.notes.all();
      const title = untitledDocumentName(existing, normalizedPath);
      const metadata: DocumentMetadata = language
        ? { sourceLanguage: language }
        : { sourceFormat: "text", sourceLanguage: "" };
      const note = await api.notes.create({
        date: localDateKey(),
        title,
        storagePath: normalizedPath,
        content: { ops: [], metadata },
      });
      setDocTreeKey(key => key + 1);
      revealDocTreePath(normalizedPath);
      handleSelectNote(note);
      refreshNotes();
    } catch (error) {
      useNotesStore.setState({ error: `新建文档失败：${error instanceof Error ? error.message : String(error)}` });
    }
  }, [syncBusy, flushAutoSave, revealDocTreePath, handleSelectNote, refreshNotes]);

  const handleMoveDocument = useCallback(async (id: string, targetPath: string) => {
    const currentSelected = useNotesStore.getState().selectedNote;
    if (currentSelected?.id === id) await flushAutoSave();
    await api.docs.moveDocument(id, targetPath);

    // 移动 API 有意不改 updated_at；重新读取完整对象，让属性面板、后续新建
    // 文档的建议路径和启动恢复状态立即使用新位置。
    if (currentSelected?.id === id) {
      const updated = await api.notes.get(id);
      if (updated) selectNote(updated);
    }
    revealDocTreePath(targetPath);
    setDocTreeKey((key) => key + 1);
  }, [flushAutoSave, revealDocTreePath, selectNote]);

  const handleDocumentMetadataUpdate = useCallback(async (metadata: DocumentMetadata) => {
    const currentSelected = useNotesStore.getState().selectedNote;
    if (!currentSelected) throw new Error("当前没有打开的文档");
    await flushAutoSave();
    const latest = await api.notes.get(currentSelected.id);
    if (!latest) throw new Error("文档不存在或已被删除");
    const nextContent: DeltaOps = { ...latest.content };
    const mergedMetadata = mergeDocumentMetadata(currentSelected.content.metadata, metadata, latest.content.metadata);
    if (Object.keys(mergedMetadata).length > 0) nextContent.metadata = mergedMetadata;
    else delete nextContent.metadata;
    const updated = await api.notes.update(latest.id, { content: nextContent });
    selectNote(updated);
  }, [flushAutoSave, selectNote]);

  const handleExternalMarkdownApply = useCallback(async (
    content: DeltaOps,
    source: ExternalMarkdownSource,
  ) => {
    const currentSelected = useNotesStore.getState().selectedNote;
    if (!currentSelected) throw new Error("当前没有打开的文档");
    await flushAutoSave();
    const latest = await api.notes.get(currentSelected.id);
    if (!latest) throw new Error("文档不存在或已被删除");

    // 外部更新是显式替换操作。先保存当前版本，再合并远端正文与本地元信息；
    // 任一步失败都不会删除当前正文或未冲刷的编辑内容。
    await api.versions.checkpoint(latest.id);
    const nextContent: DeltaOps = {
      ...content,
      metadata: {
        ...(latest.content.metadata ?? {}),
        externalSource: { ...source, syncedAt: new Date().toISOString() },
      },
    };
    const updated = await api.notes.replaceContent(latest.id, nextContent);
    const editorDocument = await deltaToProseMirrorAsync(nextContent);
    cacheEditorDocument(updated.id, updated.updated_at, editorDocument);
    selectNote(updated);
    setExternalReloadKey((key) => key + 1);
  }, [flushAutoSave, selectNote]);

  const handleExternalMarkdownDetach = useCallback(async () => {
    const currentSelected = useNotesStore.getState().selectedNote;
    if (!currentSelected) throw new Error("当前没有打开的文档");
    await flushAutoSave();
    const latest = await api.notes.get(currentSelected.id);
    if (!latest) throw new Error("文档不存在或已被删除");
    const metadata = { ...(latest.content.metadata ?? {}) };
    delete metadata.externalSource;
    const nextContent: DeltaOps = { ...latest.content };
    if (Object.keys(metadata).length > 0) nextContent.metadata = metadata;
    else delete nextContent.metadata;
    const updated = await api.notes.update(latest.id, { content: nextContent });
    selectNote(updated);
  }, [flushAutoSave, selectNote]);

  const handleBatchMoveDocuments = useCallback(async (ids: string[], targetPath: string) => {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return;
    const currentSelected = useNotesStore.getState().selectedNote;
    if (currentSelected && uniqueIds.includes(currentSelected.id)) await flushAutoSave();

    await api.docs.batchMoveDocuments(uniqueIds, targetPath);

    if (currentSelected && uniqueIds.includes(currentSelected.id)) {
      const updated = await api.notes.get(currentSelected.id);
      if (updated) selectNote(updated);
    }
    revealDocTreePath(targetPath);
    setDocTreeKey((key) => key + 1);
  }, [flushAutoSave, revealDocTreePath, selectNote]);

  const handleBatchSetReadonly = useCallback(async (ids: string[], readonly: boolean) => {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return;
    const currentSelected = useNotesStore.getState().selectedNote;
    if (currentSelected && uniqueIds.includes(currentSelected.id)) await flushAutoSave();
    await api.recycle.batch.setReadonly(uniqueIds, readonly);
    if (currentSelected && uniqueIds.includes(currentSelected.id)) {
      const updated = await api.notes.get(currentSelected.id);
      if (updated && useNotesStore.getState().selectedNote?.id === currentSelected.id) selectNote(updated);
    }
    await refreshNotes();
    refreshNoteViews();
  }, [flushAutoSave, refreshNoteViews, refreshNotes, selectNote]);

  const showUndo = useCallback((nextUndo: UndoState) => {
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    setUndo(nextUndo);
    undoTimerRef.current = window.setTimeout(() => {
      setUndo((current) => current?.key === nextUndo.key ? null : current);
      undoTimerRef.current = null;
    }, 5000);
  }, []);

  useEffect(() => () => {
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
  }, []);

  const handleDeleteWithUndo = useCallback(async (id: string) => {
    const current = useNotesStore.getState();
    const note = current.notes.find((item) => item.id === id)
      ?? (current.selectedNote?.id === id ? current.selectedNote : null);
    if (current.selectedNote?.id === id) await flushAutoSave();
    try {
      const replacing = current.selectedNote?.id === id;
      const next = replacing ? await documentAfterDelete([id], readRecentNoteIds(), api.notes.get, async () => workspaceDocuments(await api.docs.tree())) : null;
      await deleteNote(id, next);
      if (replacing && useNotesStore.getState().selectedNote === next) handleSelectNote(next);
    } catch (error) {
      console.error("[App] 删除笔记失败:", error);
      useNotesStore.setState({ error: `删除失败：${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    refreshNoteViews();
    const key = `delete-${id}-${Date.now()}`;
    showUndo({
      key,
      message: `已删除「${note?.title || "无标题"}」`,
      onUndo: async () => {
        await api.recycle.restore(id);
        await refreshNotes();
        refreshNoteViews();
      },
    });
  }, [deleteNote, flushAutoSave, refreshNoteViews, refreshNotes, showUndo, handleSelectNote]);

  const handleBatchDeleteWithUndo = useCallback(async (ids: string[], folderPath?: string) => {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return;
    const current = useNotesStore.getState().selectedNote;
    if (current && uniqueIds.includes(current.id)) await flushAutoSave();
    try {
      const replacing = Boolean(current && uniqueIds.includes(current.id));
      const next = replacing ? await documentAfterDelete(uniqueIds, readRecentNoteIds(), api.notes.get, async () => workspaceDocuments(await api.docs.tree())) : null;
      await batchDelete(uniqueIds, next);
      if (replacing && useNotesStore.getState().selectedNote === next) handleSelectNote(next);
    } catch (error) {
      console.error("[App] 批量删除笔记失败:", error);
      useNotesStore.setState({ error: `批量删除失败：${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    refreshNoteViews();
    const folderName = folderPath ? folderPath.split("/").pop() || "选中" : "选中";
    showUndo({
      key: `batch-delete-${Date.now()}`,
      message: uniqueIds.length > 1
        ? `已删除「${folderName}」及其下 ${uniqueIds.length} 篇文档`
        : `已删除「${folderName}」`,
      onUndo: async () => {
        await Promise.all(uniqueIds.map((id) => api.recycle.restore(id)));
        await refreshNotes();
        refreshNoteViews();
      },
    });
  }, [batchDelete, flushAutoSave, refreshNoteViews, refreshNotes, showUndo, handleSelectNote]);

  const handleMoveFolder = useCallback(async (sourcePath: string, targetPath: string) => {
    const currentSelected = useNotesStore.getState().selectedNote;
    if (currentSelected?.storagePath && isPathUnder(currentSelected.storagePath, sourcePath)) {
      await flushAutoSave();
    }
    await api.docs.relocateFolder(sourcePath, targetPath);

    if (currentSelected?.storagePath && isPathUnder(currentSelected.storagePath, sourcePath)) {
      const updated = await api.notes.get(currentSelected.id);
      if (updated) selectNote(updated);
    }
    setSelectedFolderPath((currentPath) => {
      if (!currentPath || !isPathUnder(currentPath, sourcePath)) return currentPath;
      return currentPath === sourcePath
        ? targetPath
        : targetPath + currentPath.slice(sourcePath.length);
    });
    revealDocTreePath(targetPath, sourcePath);
    setDocTreeKey((key) => key + 1);
  }, [flushAutoSave, revealDocTreePath, selectNote]);

  const handleRenameFolder = useCallback(async (path: string, name: string) => {
    const target = resolveFolderRename(path, name);
    if (target === path) return;
    const tree = await api.docs.tree();
    if (tree.some(node => node.type === "folder" && node.path === target)) {
      throw new Error("同级路径已存在，请使用其他名称");
    }
    await handleMoveFolder(path, target);
  }, [handleMoveFolder]);

  // 主侧栏和弹出文档树共享同一个折叠集合，并统一持久化。
  useEffect(() => {
    localStorage.setItem(DOC_TREE_COLLAPSED_KEY, JSON.stringify([...docTreeCollapsed]));
  }, [docTreeCollapsed]);

  const error = useNotesStore((s) => s.error);
  const [errorDetailsOpen, setErrorDetailsOpen] = useState(false);
  const [failedSaveNoteId, setFailedSaveNoteId] = useState<string | null>(null);
  const [errorCopyNotice, setErrorCopyNotice] = useState("");
  useEffect(() => {
    if (autoSave.status === "error") setFailedSaveNoteId(getPendingData()?.noteId ?? null);
    else if (autoSave.status === "clean" || autoSave.status === "saved") setFailedSaveNoteId(null);
  }, [autoSave.status, getPendingData]);

  // 属性面板是工作区级开关，切换文档沿用用户最后选择的显示状态。
  const LAST_NOTE_KEY = "nr:lastNote";
  const startupRestoreCompleteRef = useRef(false);
  useEffect(() => {
    // 启动恢复完成前不写回选择，避免回退数据覆盖真正的跨日期/文档 lastNote。
    if (!selectedNoteId || !startupRestoreCompleteRef.current) return;
    localStorage.setItem(LAST_NOTE_KEY, selectedNoteId);
    rememberRecentNote(selectedNoteId);
    setSelectedNoteLastAccessedAt(markRecentNoteAccessed(selectedNoteId));
  }, [selectedNoteId, startupRestoreComplete]);

  useEffect(() => {
    if (!startupRestoreCompleteRef.current) return;
    if (selectedNote) {
      saveWorkspaceTarget({ kind: "note", noteId: selectedNote.id });
    } else if (selectedConcept) {
      saveWorkspaceTarget({ kind: "concept", concept: selectedConcept });
    } else if (selectedFolderPath) {
      saveWorkspaceTarget({ kind: "folder", path: selectedFolderPath });
    }
  }, [selectedConcept, selectedFolderPath, selectedNote]);

  // ── 持久化侧栏隐藏状态 ──
  useEffect(() => {
    if (fileBrowserMainActive && !window.matchMedia(MOBILE_VIEWPORT_QUERY).matches) return;
    localStorage.setItem(HIDDEN_KEY, String(sidebarHidden));
  }, [sidebarHidden, fileBrowserMainActive]);

  // ── 持久化专注模式 ──
  useEffect(() => {
    localStorage.setItem(FOCUS_KEY, String(focusMode));
  }, [focusMode]);

  // ── 禁用双指缩放（浏览器忽略 viewport user-scalable=no）
  useEffect(() => {
    const prevent = (e: Event) => e.preventDefault();
    const preventWheel = (e: WheelEvent) => {
      if (e.ctrlKey) e.preventDefault();
    };
    document.addEventListener("gesturestart", prevent);
    document.addEventListener("gesturechange", prevent);
    document.addEventListener("gestureend", prevent);
    document.addEventListener("wheel", preventWheel, { passive: false });
    return () => {
      document.removeEventListener("gesturestart", prevent);
      document.removeEventListener("gesturechange", prevent);
      document.removeEventListener("gestureend", prevent);
      document.removeEventListener("wheel", preventWheel);
    };
  }, []);

  // 启动主键查询完成后恢复工作区。最后文档已由 useNotes.initialize 优先加载；
  // 这里仅处理目录/概念视图并开启持久化，避免再次扫描列表或重复查询正文。
  useEffect(() => {
    if (!startupReady || startupRestoreCompleteRef.current) return;
    const workspaceTarget = startupWorkspaceTargetRef.current;
    if (workspaceTarget?.kind === "folder") {
      handleSelectNote(null);
      setSelectedConcept(null);
      setSelectedFolderPath(workspaceTarget.path);
      saveWorkspaceTarget(workspaceTarget);
    } else if (workspaceTarget?.kind === "concept") {
      handleSelectNote(null);
      setSelectedFolderPath(null);
      setSelectedConcept(workspaceTarget.concept);
      saveWorkspaceTarget(workspaceTarget);
    } else if (selectedNote) {
      localStorage.setItem(LAST_NOTE_KEY, selectedNote.id);
      saveWorkspaceTarget({ kind: "note", noteId: selectedNote.id });
    }
    startupRestoreCompleteRef.current = true;
    setStartupRestoreComplete(true);
  }, [handleSelectNote, selectedNote, startupReady]);

  const { sidebarPanelRef, sidebarWidth, sidebarWidthHint, sidebarResizing, readerCompanionCollapsed, setSidebarPanel, summarySidebarWidth, sidebarWidthOverride, handleSidePointerDown } = useWorkspaceSidebar({ desktopPanel, setDesktopPanel, sidebarHidden, setSidebarHidden });
  const sidebarPresentation = useSidebarPresentation();
  const openReadingLibrary = useCallback(async () => {
    if (syncBusy) return;
    try {
      await flushAutoSave();
      setSettingsOpen(false);
      setQuickSwitcherOpen(false);
      setDocTreePopupOpen(false);
      closeSidebarOnNarrowScreen();
      setReadingLibraryError(null);
      setReadingLibraryOpen(true);
      setSidebarPanel("reader");
    } catch (error) {
      setReadingLibraryError(`打开阅读资料库前保存失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, [syncBusy, flushAutoSave, setSettingsOpen, closeSidebarOnNarrowScreen, setSidebarPanel]);

  // 首次访问创建示例笔记
  useEffect(() => {
    const SEED_KEY = "nr:seeded";
    // 延迟一下确保存储就绪
    const timer = setTimeout(async () => {
      try {
        // Sample text and migrations are background work, not part of the startup bundle.
        const [
          { ensureAestheticStyleSample },
          { ensureFlowPresentationSample },
          { ensureMarkdownDemo, MARKDOWN_DEMO_KEY },
          { migrateBuiltinDemoLocations },
        ] = await Promise.all([
          import("./lib/aesthetic-style-sample"),
          import("./lib/flow-presentation-sample"),
          import("./lib/markdown-demo"),
          import("./lib/builtin-demo-location"),
        ]);
        const upgradeMarkdownDemo = async () => {
          if (!await ensureMarkdownDemo()) return;
          refreshNoteViews();
          const current = useNotesStore.getState().selectedNote;
          if (current?.readonly && current.id === localStorage.getItem(MARKDOWN_DEMO_KEY)) {
            // Retained editors deliberately ignore external body replacements.
            // This guarded, readonly sample upgrade must replace that instance.
            setExternalReloadKey(key => key + 1);
          }
        };
        const today = new Date();
        const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
        // 检查整个工作区，避免误判为全新数据库。
        // 即使 IndexedDB 被清空但 localStorage 仍有标记，也能重新播种。
        const documents = await api.notes.all();
        if (documents.length > 0) {
          // 已有笔记，标记已播种
          localStorage.setItem(SEED_KEY, "1");
          if (await ensureAestheticStyleSample()) refreshNoteViews();
          if (await ensureFlowPresentationSample()) refreshNoteViews();
          await upgradeMarkdownDemo();
          if (await migrateBuiltinDemoLocations()) refreshNoteViews();
          return;
        }
        // 整个工作区为空 → 写入示例笔记
        const { DEMO_CONTENT, DEMO_TITLE, DEMO_TAGS } = await import("./lib/demo-content");
        const seeded = await api.notes.create({
          date: dateStr,
          title: DEMO_TITLE,
          content: DEMO_CONTENT as unknown as DeltaOps,
          tags: DEMO_TAGS,
          ...({ storagePath: "references" }),
        });
        localStorage.setItem(SEED_KEY, "1");
        if (!useNotesStore.getState().selectedNote) {
          selectNote(seeded);
          refreshNoteViews();
        }
        refreshNotes(); // 刷新
        if (await ensureAestheticStyleSample()) refreshNoteViews();
        if (await ensureFlowPresentationSample()) refreshNoteViews();
        await upgradeMarkdownDemo();
        if (await migrateBuiltinDemoLocations()) refreshNoteViews();
      } catch {
        // 静默忽略——非首次运行或环境问题
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [refreshNotes, selectNote, refreshNoteViews]);

  useDocumentSequence({
    preload: false,
    active: Boolean(selectedNote) && !workspaceHomeRequested && !pluginMainActive && !settingsOpen && !quickSwitcherOpen && !protectionBusy && !syncBusy && !applyingWebUpdate,
    current: selectedNote?.id ?? "",
    resolve: async () => adjacentDocuments((await api.docs.summaries({ storagePath: selectedNote?.storagePath || undefined }))
      .sort((a, b) => (a.title || "无标题").localeCompare(b.title || "无标题") || a.id.localeCompare(b.id))
      .map(note => ({ id: note.id, title: note.title || "无标题", scope: note.storagePath || "" })), selectedNote?.id ?? ""),
    open: async (id, isCurrent) => {
      await flushAutoSave();
      const note = await api.notes.get(id);
      if (note && isCurrent() && useNotesStore.getState().selectedNote?.id === selectedNote?.id && (!mainViews.getSnapshot().current || mainViews.getSnapshot().suspended)) handleSelectNote(note);
    },
    onError: reason => useNotesStore.setState({ error: `切换文档失败：${String(reason)}` }),
  });

  const activateSidebarPanel = async (panel: typeof desktopPanel) => {
    markBrowserSidebarChanged();
    const resumesLocalView = panel === "files" && (pluginMainView?.renderer === "local-file" || Boolean(pluginViewState.browser));
    if (!workspaceHome && (panel === "images" || panel === "vocabulary" || panel === "files") && pluginViewState.suspended && ((panel === "images" && pluginMainView?.renderer === "image") || (panel === "vocabulary" && pluginMainView?.renderer === "vocabulary") || resumesLocalView)) {
      try { await flushAutoSave(); }
      catch (saveError) { useNotesStore.setState({ error: `保存失败，未切换主区域视图：${String(saveError)}` }); return; }
    }
    if (workspaceHome) {
      setWorkspaceHomePanelActivated(true);
      setWorkspaceHomeChromeHidden(false);
    } else setExhibitionReaderActive(false);
    summarySidebarSnapshot.current = null;
    setActiveWorkspaceSummary(null);
    // Switching navigation panels parks the plugin view rather than closing
    // it, so its panel button can restore the current position.
    if (!workspaceHome) {
      if (panel === "tree") mainViews.suspend();
      else if ((panel === "images" && pluginMainView?.renderer === "image") || (panel === "vocabulary" && pluginMainView?.renderer === "vocabulary") || resumesLocalView) mainViews.resume();
    }
    sidebarHover.click(panel);
  };
  const openRecentLocalFile = async (file: RecentLocalFile) => {
    try {
      await flushAutoSave();
      openLocalFileView({
        rootId: file.rootId,
        nodeId: file.nodeId,
        name: file.name,
      });
      announceLocalFileOpened(file);
      rememberRecentLocalFile({ rootId: file.rootId, rootName: file.rootName, nodeId: file.nodeId, name: file.name });
    } catch (reason) {
      useNotesStore.setState({ error: `无法打开本地文件：${String(reason)}` });
      throw reason;
    }
  };
  const closingFile = useRef(false);
  const closeCurrentFile = async () => {
    if (closingFile.current) return;
    const initialView = mainViews.getSnapshot();
    if (initialView.pending) return;
    const local = !initialView.suspended && initialView.current?.renderer === "local-file" ? initialView.current : null;
    const note = useNotesStore.getState().selectedNote;
    if (!local && (workspaceHomeRequested || selectedFolderPath || selectedConcept || readingLibraryOpen)) return;
    if (!local && (initialView.current && !initialView.suspended || !note)) return;
    const neighbors = (ids: string[], current: string) => {
      const index = ids.indexOf(current);
      return index < 0 ? ids.filter(id => id !== current) : [...ids.slice(index + 1), ...ids.slice(0, index).reverse()];
    };
    closingFile.current = true;
    try {
      if (local) {
        const identity = localFileIdentity(local.data);
        await flushAutoSave();
        await checkpointLocalFile(identity);
        if (mainViews.getSnapshot().current?.id !== local.id || mainViews.getSnapshot().pending) return;
        const state = readLocalFocusTabs();
        const files = readRecentLocalFiles();
        const ids = localFocusTabIds(files.map(localFileIdentity), { ...state, closed: state.closed.filter(id => id !== identity) }, readFocusTabs().limit);
        const neighborId = neighbors(ids, identity)[0];
        const neighbor = files.find(file => localFileIdentity(file) === neighborId);
        if (neighbor) {
          mainViews.close(local.id);
          openLocalFileView({ rootId: neighbor.rootId, nodeId: neighbor.nodeId, name: neighbor.name });
          announceLocalFileOpened(neighbor);
          rememberRecentLocalFile(neighbor);
        } else {
          mainViews.close(local.id);
          handleSelectNote(null);
          setSelectedFolderPath(null);
          setSelectedConcept(null);
          setHomeOverviewCollapseRequest(request => request + 1);
        }
        const current = readLocalFocusTabs();
        saveLocalFocusTabs({ closed: [...new Set([...current.closed, identity])], order: current.order.filter(id => id !== identity) });
      } else if (note) {
        await flushAutoSave();
        const view = mainViews.getSnapshot();
        if (useNotesStore.getState().selectedNote?.id !== note.id || view.pending || view.current && !view.suspended) return;
        const state = readFocusTabs();
        const ids = focusTabIds(readRecentNoteIds(), { ...state, closed: state.closed.filter(id => id !== note.id) });
        let next: Note | null = null;
        for (const id of neighbors(ids, note.id)) {
          next = await api.notes.get(id);
          if (next) break;
        }
        await flushAutoSave();
        const latestView = mainViews.getSnapshot();
        if (useNotesStore.getState().selectedNote?.id !== note.id || latestView.pending || latestView.current && !latestView.suspended) return;
        setQuery(""); setDocResults(null);
        handleSelectNote(next);
        setSelectedFolderPath(null); setSelectedConcept(null);
        if (!next) setHomeOverviewCollapseRequest(request => request + 1);
        const current = readFocusTabs();
        saveFocusTabs({ closed: [...new Set([...current.closed, note.id])], order: current.order.filter(id => id !== note.id) });
      }
    } finally { closingFile.current = false; }
  };
  const closeLocalFiles = async (identities: string[]) => {
    const closing = new Set(identities);
    if (!closing.size) return;
    const state = readLocalFocusTabs();
    saveLocalFocusTabs({
      closed: [...new Set([...state.closed, ...closing])],
      order: state.order.filter(id => !closing.has(id)),
    });
    const view = mainViews.getSnapshot();
    const activeLocal = view.current?.renderer === "local-file" ? view.current : null;
    if (activeLocal && closing.has(localFileIdentity(activeLocal.data))) {
      await closeCurrentFile();
    }
    const pendingLocal = view.pending?.renderer === "local-file" ? view.pending : null;
    if (pendingLocal && closing.has(localFileIdentity(pendingLocal.data))) {
      mainViews.reject(pendingLocal.id);
    }
  };
  useNativeMenuHost(searchExpanded || errorDetailsOpen || settingsOpen || quickSwitcherOpen || docCreateOpen || versionOpen || protectionBusy || syncBusy || applyingWebUpdate || recycleOpen, error => useNotesStore.setState({ error }));
  useNativeMenuActions({
    "workspace.new": { run: () => setDocCreateOpen(true) },
    "workspace.settings": { run: () => setSettingsOpen(true) },
    "workspace.search": { run: openGlobalSearch },
    "workspace.switch": { run: () => setQuickSwitcherOpen(true) },
    "workspace.recycle": { run: () => setRecycleOpen(true) },
    "document.save": { run: flushAutoSave, enabled: Boolean(selectedNote) },
    "document.close": { run: closeCurrentFile, enabled: !pluginViewState.pending && (pluginMainActive ? pluginMainView?.renderer === "local-file" : !workspaceHomeRequested && !selectedFolderPath && !selectedConcept && !readingLibraryOpen && Boolean(selectedNote)) },
    "window.hide": { run: hideTauriWindowToTray, enabled: isTauriRuntime() },
    "document.properties": { run: () => setPropertiesOpen(value => !value), checked: propertiesOpen, enabled: !workspaceHomeRequested && !pluginMainActive && Boolean(selectedNote || selectedFolderPath) },
    "document.history": { run: () => setVersionOpen(true), enabled: Boolean(selectedNote) && !workspaceHomeRequested && !pluginMainActive },
    "view.focus": { run: () => preserveReadingPositions(() => setFocusMode(value => !value)), checked: focusMode },
    "sidebar.tree": { run: () => activateSidebarPanel("tree"), checked: !sidebarHidden && desktopPanel === "tree" },
    "sidebar.list": { run: () => activateSidebarPanel("list"), checked: !sidebarHidden && desktopPanel === "list" },
    "sidebar.notes": { run: () => activateSidebarPanel("notes"), checked: !sidebarHidden && desktopPanel === "notes" },
    "sidebar.readers": { run: () => activateSidebarPanel("reader"), checked: !sidebarHidden && desktopPanel === "reader" },
    ...Object.fromEntries((["images", "vocabulary"] as const).map(panel => [`sidebar.${panel}`, { run: () => activateSidebarPanel(panel), checked: !sidebarHidden && desktopPanel === panel, enabled: contributedPanels.some(item => item.id === panel) }])),
  });

  // ── 键盘快捷键（浏览器 keydown + Tauri 全局热键）──
  useAppKeyboardShortcuts({
    workspaceActive: (!readingLibraryOpen || !window.matchMedia(MOBILE_VIEWPORT_QUERY).matches) && !protectionBusy && !applyingWebUpdate,
    setSettingsOpen,
    setQuickSwitcherOpen,
    openSearch: openGlobalSearch,
    hotkeys: config?.hotkeys,
  });

  // ── 移动端滑动手势：左边缘右滑打开；侧栏或遮罩内左滑关闭 ──
  const sidebarBackdropRef = useRef<HTMLDivElement>(null);
  const popupPanelRef = useRef<HTMLDivElement>(null);
  const popupBackdropRef = useRef<HTMLDivElement>(null);
  const mobileDrawerViewport = useMobileViewport();
  // All platforms use the editor title row. Desktop retains an activity rail;
  // mobile retains edge drawers and its full-title preview interaction.
  const desktopWorkspace = !mobileDrawerViewport;
  useEffect(() => {
    if (pluginMainActive && mobileDrawerViewport) setSidebarHidden(true);
  }, [pluginMainView?.id, pluginMainActive, mobileDrawerViewport]);
  const workspaceLayout = useWorkspaceLayout();
  const sidebarOnRight = desktopWorkspace && workspaceLayout.sidebarSide === "right";
  const activeReaderFullscreen = activeReaderFormat === "epub"
    ? Boolean(epubReaderDocumentId && epubReaderFullscreen)
    : activeReaderFormat === "pdf"
      ? Boolean(pdfReaderDocumentId && pdfReaderFullscreen)
      : Boolean(pdfReaderDocumentId ? pdfReaderFullscreen : epubReaderDocumentId && epubReaderFullscreen);
  const readerFocus = desktopWorkspace && desktopPanel === "reader" && !sidebarHidden
    && activeReaderFullscreen;
  const sidebarHoverEnabled = desktopWorkspace && (sidebarPresentation === "overlay" || focusMode);
  const sidebarHover = useSidebarHoverPreview({ enabled: sidebarHoverEnabled, panel: desktopPanel, hidden: sidebarHidden, resizing: sidebarResizing || readerFocus, openPanel: setSidebarPanel, setHidden: setSidebarHidden });
  const focusSidebarReturn = useRef<ReturnType<typeof readDesktopSidebarState> | null>(null);
  const previousFocusSidebar = useRef(desktopWorkspace && focusMode);
  useLayoutEffect(() => {
    const enabled = desktopWorkspace && focusMode;
    if (enabled && !previousFocusSidebar.current) {
      focusSidebarReturn.current = { panel: desktopPanel, hidden: sidebarHidden, pinned: sidebarHover.pinned };
      sidebarHover.restore({ panel: desktopPanel, hidden: true, pinned: false });
    } else if (!enabled && previousFocusSidebar.current && focusSidebarReturn.current) {
      sidebarHover.restore(focusSidebarReturn.current);
      focusSidebarReturn.current = null;
    }
    previousFocusSidebar.current = enabled;
  }, [desktopWorkspace, focusMode, desktopPanel, sidebarHidden, sidebarHover]);
  const markBrowserSidebarChanged = useBrowserSidebarSession({
    active: desktopWorkspace && fileBrowserMainActive,
    mode: `${sidebarPresentation}:${workspaceLayout.sidebarSide}`,
    layout: { panel: desktopPanel, hidden: sidebarHidden, pinned: sidebarHover.pinned },
    width: sidebarWidthOverride(),
    restore: (layout, width, options) => {
      const unavailable = ["files", "images", "vocabulary"].includes(layout.panel) && !contributedPanels.some(panel => panel.id === layout.panel);
      const target = unavailable ? { ...layout, panel: "tree" as const } : layout;
      if (target.hidden) setDesktopPanel(target.panel);
      sidebarHover.restore(target, width, options);
    },
  });
  const workspaceHome = workspaceHomeRequested || (!selectedNote && !selectedFolderPath && !selectedConcept);
  useEffect(() => { summarySidebarSnapshot.current = null; setActiveWorkspaceSummary(null); }, [workspaceHome]);
  const closeHomeReaderSidebar = useCallback((format: "pdf" | "epub", documentId: string) => {
    markBrowserSidebarChanged();
    mainViews.close();
    if (!desktopWorkspace || !workspaceHome) return;
    // The home reader takes over the main area. Cancel both pinned and hover
    // sidebar state so neither an empty split nor a delayed hover remains.
    sidebarHover.restore({ panel: "reader", hidden: true, pinned: false });
    setWorkspaceHomePanelActivated(false);
    setWorkspaceHomeChromeHidden(true);
    setExhibitionReturnTarget(current => current
      ? { ...current, homeOpenedReader: { format, documentId } }
      : current);
  }, [desktopWorkspace, sidebarHover, workspaceHome, markBrowserSidebarChanged]);
  const sidebarOverlay = sidebarHoverEnabled && !sidebarHover.pinned;
  const previousDesktopWorkspace = useRef(desktopWorkspace);
  useEffect(() => {
    const returningToDesktop = desktopWorkspace && !previousDesktopWorkspace.current;
    previousDesktopWorkspace.current = desktopWorkspace;
    if (returningToDesktop) {
      const saved = readDesktopSidebarState();
      setDesktopPanel(saved.panel);
      setSidebarHidden(saved.hidden);
      return;
    }
    if (desktopWorkspace && !sidebarHoverEnabled && !fileBrowserMainActive)
      saveDesktopSidebarState({ panel: desktopPanel, hidden: sidebarHidden });
  }, [desktopWorkspace, sidebarHoverEnabled, desktopPanel, sidebarHidden, fileBrowserMainActive]);
  const announcedErrorRef = useRef<string | null>(null);
  useEffect(() => {
    const message = error || (autoSave.status === "error" ? "保存失败" : null);
    if (message && message !== announcedErrorRef.current) setErrorDetailsOpen(true);
    announcedErrorRef.current = message;
  }, [error, autoSave.status]);
  useEdgeDrawer(mobileDrawerViewport && !sidebarHidden, "left", sidebarPanelRef, sidebarBackdropRef, () => setSidebarHidden(true));
  useEdgeDrawer(docTreePopupOpen, "left", popupPanelRef, popupBackdropRef, () => setDocTreePopupOpen(false));
  useEffect(() => bindViewportEdgeSwipe("left", (touch) => {
    if (!sidebarHidden || docTreePopupOpen || readingLibraryOpen || !mobileDrawerViewport) return null;
    const fallback = ["tree", "list", "reader"] as const;
    const saved = localStorage.getItem("nr:sidebarOrder")?.split(",") ?? [];
    const order = [
      ...saved.filter((panel): panel is typeof fallback[number] => fallback.includes(panel as typeof fallback[number])),
      ...fallback.filter((panel) => !saved.includes(panel)),
    ];
    const viewport = swipeViewport();
    const viewportHeight = Math.max(1, viewport.bottom - viewport.top);
    const relativeY = Math.max(0, Math.min(viewportHeight - 1, touch.clientY - viewport.top));
    const target = order[Math.min(order.length - 1, Math.floor((relativeY / viewportHeight) * order.length))];
    return () => {
      setSettingsOpen(false);
      setDocTreePopupOpen(false);
      if (target === "tree") {
        setReadingLibraryOpen(false);
        setSidebarPanel("tree");
        setSidebarHidden(false);
      } else if (target === "list") {
        setReadingLibraryOpen(false);
        setSidebarHidden(true);
        setDocTreePopupOpen(true);
      } else {
        void openReadingLibrary();
      }
    };
  }), [mobileDrawerViewport, sidebarHidden, docTreePopupOpen, readingLibraryOpen, setSettingsOpen, setSidebarPanel, openReadingLibrary]);

  // Settings belong to the application, including home and source-only views.
  // Document-owned recognizers handle only the upper edge (reading panels).
  useEffect(() => bindViewportEdgeSwipe("right", touch => {
    if (!mobileDrawerViewport || settingsOpen || touch.clientY < swipeViewport().middleY) return null;
    return () => setSettingsOpen(true);
  }), [mobileDrawerViewport, settingsOpen, setSettingsOpen]);

  // ── 开发模式后台导入 ──
  const refreshView = useCallback(() => {
    refreshNotes();
    setDocTreeKey(k => k + 1);
  }, [refreshNotes]);
  useDevImport(refreshView);

  const handleTitleChange = (title: string) => {
    autoSave.markTitleDirty(title);
    // 自动保存仍负责持久化；这里先乐观更新受控标题和侧栏，避免防抖期间
    // 文档树重新查询数据库后显示旧名称。Web 与 Tauri 共用这条状态链路。
    if (selectedNote) {
      useNotesStore.setState((state) => ({
        selectedNote: state.selectedNote?.id === selectedNote.id
          ? { ...state.selectedNote, title }
          : state.selectedNote,
        notes: state.notes.map((note) => note.id === selectedNote.id ? { ...note, title } : note),
      }));
    }
  };

  const handleContentChange = (readContent: () => DeltaOps, batch?: object) => {
    autoSave.markContentDirty(readContent, batch);
  };

  const handleTagsChange = (tags: string[]) => {
    autoSave.markTagsDirty(tags);
  };

  // ── 清除搜索状态（搜索结果点击 / 侧栏选择时调用）──
  const clearSearchAndSelect = useCallback((note: Note, keepSearch = false, searchTerm = "", options?: import("./lib/search-matching").SearchOptions, openOptions?: DocumentOpenOptions) => {
    if (options?.regex ? searchTerm : searchTerm.trim()) {
      searchRequestIdRef.current += 1;
      setEditorSearchTarget({
        noteId: note.id,
        query: options?.regex ? searchTerm : searchTerm.trim(),
        requestId: searchRequestIdRef.current,
        options,
      });
    } else {
      // A normal tree/list navigation cancels an outstanding search jump too.
      searchRequestIdRef.current += 1;
      setEditorSearchTarget(null);
    }
    if (!keepSearch) {
      setSearchExpanded(false);
      docSearchRequestIdRef.current += 1;
      setDocSearching(false);
      setQuery("");           // 仅清 query 状态，保留 SearchBar 输入框值
      setDocResults(null);    // 清除文档搜索
      setDocSearchText("");
    }
    if (note.storagePath) {

      // 再次搜索当前文档也要展开其路径，但无需重新加载或重建整棵树。
      revealDocTreePath(note.storagePath);
    }
    handleSelectNote(note, openOptions);
  }, [
    setQuery,
    handleSelectNote,
    revealDocTreePath,
  ]);

  useDocumentNavigation({
    noteId: selectedNoteId,
    enabled: !pluginMainActive && !workspaceHomeRequested && !settingsOpen && !readingLibraryOpen && !protectionBusy && !applyingWebUpdate && !syncBusy,
    flush: flushAutoSave,
    select: note => clearSearchAndSelect(note),
  });

  const handleSearchTargetConsumed = useCallback((requestId: number) => {
    setEditorSearchTarget((current) => current?.requestId === requestId ? null : current);
  }, []);

  const dismissSearchResults = useCallback(() => {
    setSearchExpanded(false);
    searchRequestIdRef.current += 1;
    setSearchCancelRequestId(id => id + 1);
    // 让仍在飞行中的请求失效；SearchBar 自己保留关键词和筛选条件。
    docSearchRequestIdRef.current += 1;
    clearSearch();
    setDocResults(null);
    setDocSearchText("");
    setDocSearching(false);
  }, [clearSearch]);

  const handlePathSecurity = useCallback(async (path: string, action: "set" | "remove" | "delete") => {
    if (syncBusy || protectionBusy) return false;
    setProtectionBusy(true);
    try {
      await flushAutoSave();
      if (action === "delete") await removeEmptyProtectedPath(path);
      else await setPathPassword(path, action === "remove");
      const id = useNotesStore.getState().selectedNote?.id;
      if (id) selectNote(await api.notes.get(id));
      setExternalReloadKey(key => key + 1);
      refreshNoteViews();
      dismissSearchResults();
      return true;
    } catch (reason) {
      if (!(reason instanceof PasswordRequestCancelled)) {
        useNotesStore.setState({ error: reason instanceof Error ? reason.message : String(reason) });
      }
      return false;
    } finally {
      setProtectionBusy(false);
    }
  }, [syncBusy, protectionBusy, flushAutoSave, selectNote, refreshNoteViews, dismissSearchResults]);

  const handleFolderFilter = useCallback((path: string, docType?: DocType) => {
    void handleDocSearch({
      text: "",
      storagePath: path,
      ...(docType ? { docType } : {}),
    });
  }, [handleDocSearch]);

  const handleDocumentSecurity = useCallback(async (noteId: string, remove = false) => {
    if (syncBusy || protectionBusy) return false;
    const selected = useNotesStore.getState().selectedNote;
    if (!selected || selected.id !== noteId) return false;
    setProtectionBusy(true);
    try {
      await flushAutoSave();
      await setDocumentPassword(noteId, remove);
      const note = await api.notes.get(noteId);
      if (note) {
        selectNote(note);
      }
      setExternalReloadKey((key) => key + 1);
      refreshNoteViews();
      dismissSearchResults();
      return true;
    } catch (reason) {
      if (!(reason instanceof PasswordRequestCancelled)) {
        useNotesStore.setState({ error: reason instanceof Error ? reason.message : String(reason) });
      }
      return false;
    } finally {
      setProtectionBusy(false);
    }
  }, [syncBusy, protectionBusy, flushAutoSave, selectNote, refreshNoteViews, dismissSearchResults]);

  useEffect(() => {
    if (!query && docResults === null) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      dismissSearchResults();
      setSearchExpanded(false);
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [dismissSearchResults, docResults, query]);

  const pdfReaderPanel = pdfReaderDocumentId ? (
      <div className="pdf-reader-app">
        {mobileDrawerViewport && isTauriRuntime() && !pdfReaderFullscreen && (
          <Suspense fallback={null}>
            <TitleBar />
          </Suspense>
        )}
        <Suspense fallback={<div className="pdf-reader-boot">正在加载 PDF 阅读器…</div>}>
          <PdfReader
            key={pdfReaderDocumentId}
            documentId={pdfReaderDocumentId}
            resizing={sidebarResizing && !mobileDrawerViewport}
            initialHighlightId={pdfReaderTargetHighlightId}
            initialTargetRange={pdfReaderTargetRange}
            onFullscreenChange={setPdfReaderFullscreen}
            onCreateExcerpt={async ({ pdfId, pdfName, page, selectedText, highlightId, start, end }) => {
              await flushAutoSave();
              const excerpt = await api.notes.create({
                date: localDateKey(),
                title: `PDF 摘录 · ${pdfName} · 第 ${page} 页`,
                storagePath: "resources/pdf-excerpts",
                docType: "reference",
                concepts: ["PDF 摘录"],
                content: {
                  metadata: { pdfExcerpt: { pdfId, pdfName, page, selectedText, highlightId, anchorStart: start, anchorEnd: end } },
                  ops: [
                    { insert: selectedText },
                    { insert: "\n", attributes: { blockquote: true } },
                    { insert: `来源：${pdfName} · 第 ${page} 页` },
                    { insert: "\n" },
                  ],
                },
              });
              setPdfReaderFullscreen(false);
              setReadingLibraryOpen(false);
              if (mobileDrawerViewport) setPdfReaderDocumentId(null);
              setPdfReaderTargetHighlightId(null);
              setPdfReaderTargetRange(null);
              revealDocTreePath("resources/pdf-excerpts");
              setDocTreeKey((key) => key + 1);
              selectNote(excerpt);
            }}
            onClose={() => {
              setPdfReaderFullscreen(false);
              setPdfReaderDocumentId(null);
              setActiveReaderFormat(epubReaderDocumentId ? "epub" : null);
              setPdfReaderTargetHighlightId(null);
              setPdfReaderTargetRange(null);
            }}
          />
        </Suspense>
      </div>
    ) : null;

  const epubReaderPanel = epubReaderDocumentId ? (
      <div className="pdf-reader-app epub-reader-app">
        {mobileDrawerViewport && isTauriRuntime() && !epubReaderFullscreen && (
          <Suspense fallback={null}>
            <TitleBar />
          </Suspense>
        )}
        <Suspense fallback={<div className="pdf-reader-boot">正在加载 EPUB 阅读器…</div>}>
          <EpubReader
            key={epubReaderDocumentId}
            embedded={!mobileDrawerViewport}
            documentId={epubReaderDocumentId}
            fullscreen={epubReaderFullscreen}
            initialHighlightId={epubReaderTargetHighlightId}
            onFullscreenChange={setEpubReaderFullscreen}
            onCreateExcerpt={async ({ epubId, epubName, chapter, chapterTitle, selectedText, highlightId, anchor }) => {
              await flushAutoSave();
              const excerpt = await api.notes.create({
                date: localDateKey(),
                title: `EPUB 摘录 · ${epubName} · ${chapterTitle}`,
                storagePath: "resources/epub-excerpts",
                docType: "reference",
                concepts: ["EPUB 摘录"],
                content: {
                  metadata: { epubExcerpt: { epubId, epubName, chapter, chapterTitle, selectedText, highlightId, anchor } },
                  ops: [
                    { insert: selectedText },
                    { insert: "\n", attributes: { blockquote: true } },
                    { insert: `来源：${epubName} · ${chapterTitle}` },
                    { insert: "\n" },
                  ],
                },
              });
              setEpubReaderFullscreen(false);
              setReadingLibraryOpen(false);
              if (mobileDrawerViewport) setEpubReaderDocumentId(null);
              setEpubReaderTargetHighlightId(null);
              revealDocTreePath("resources/epub-excerpts");
              setDocTreeKey((key) => key + 1);
              selectNote(excerpt);
            }}
            onClose={() => {
              setEpubReaderFullscreen(false);
              setEpubReaderDocumentId(null);
              setActiveReaderFormat(pdfReaderDocumentId ? "pdf" : null);
              setEpubReaderTargetHighlightId(null);
            }}
          />
        </Suspense>
      </div>
    ) : null;

  const settingsPanel = <SettingsPanel
    open={settingsOpen}
    webStorageStatus={isTauriRuntime() ? undefined : webPlatform.storage}
    webUpdate={!isTauriRuntime() && import.meta.env.PROD ? {
      ...webPlatform.updateStatus,
      onCheck: webPlatform.checkUpdate,
      onApply: applyWebUpdate,
    } : undefined}
    onClose={() => setSettingsOpen(false)}
    onConfigChange={handleConfigChange}
    onOpenBookmark={async (noteId, bookmarkId) => {
      await flushAutoSave();
      const note = await api.notes.get(noteId);
      if (!note || !note.content.metadata?.bookmarks?.some(bookmark => bookmark.id === bookmarkId)) {
        throw new Error("文档或书签已不存在，请重新加载书签列表。");
      }
      clearSearchAndSelect(note);
      setEditorSearchTarget({ noteId, bookmarkId, query: "", requestId: ++searchRequestIdRef.current });
    }}
    libraryError={readingLibraryError}
    onBeforeBookmarkNoteUpdate={async (noteId) => {
      if (selectedNoteRef.current?.id === noteId) await autoSave.flush();
    }}
    onBookmarkNoteUpdated={(updated) => {
      if (selectedNoteRef.current?.id === updated.id) {
        handleSelectNote(updated);
        setExternalReloadKey((key) => key + 1);
      }
    }}
    onNotesChanged={refreshNoteViews}
    onSyncBusy={setSyncBusy}
    onBeforePush={flushAutoSave}
    onImport={() => {
      // Restore replaces both database and local workspace configuration.
      window.setTimeout(() => window.location.reload(), 1000);
    }}
    onMarkdownImport={async firstNoteId => {
      setDocTreeKey((key) => key + 1);
      await refreshNotes();
      if (firstNoteId) {
        await flushAutoSave();
        const imported = await api.notes.get(firstNoteId);
        if (!imported) throw new Error("导入的首份文档已不存在，无法打开");
        handleSelectNote(imported);
      }
    }}
    onPullDone={async () => {
      try {
        const { migrateBuiltinDemoLocations } = await import("./lib/builtin-demo-location");
        await migrateBuiltinDemoLocations({ force: true });
      } catch (error) {
        // Pull has already committed; keep its recovery behavior and leave a diagnostic.
        console.warn("Could not reconcile built-in demo paths after Pull", error);
      }
      window.location.reload();
    }}
  />;

  const mobileReadingLibraryOpen = mobileDrawerViewport && readingLibraryOpen;
  const mobileReaderOpen = mobileDrawerViewport && Boolean(pdfReaderPanel || epubReaderPanel);
  const mobileReadingLibraryPanel = mobileReadingLibraryOpen ? (
    <div className="pdf-reader-app mobile-reading-library-layer" role="dialog" aria-modal="true" aria-label="阅读分栏">
      {isTauriRuntime() && <Suspense fallback={null}><TitleBar /></Suspense>}
      <div style={{ display: "flex", flex: 1, minHeight: 0 }} {...(settingsOpen ? { inert: "" } : {})}>
        <Suspense fallback={<div className="pdf-reader-boot">正在加载阅读资料库…</div>}>
          <ReadingLibrary session={readingLibrarySession.current}
            showWorkspaceSwitch
            onClose={() => setReadingLibraryOpen(false)}
            onOpenPdf={id => { if (mobileDrawerViewport) setReadingLibraryOpen(false); closeHomeReaderSidebar("pdf", id); setActiveReaderFormat("pdf"); setPdfReaderTargetHighlightId(null); setPdfReaderTargetRange(null); setPdfReaderDocumentId(id); }}
            onOpenEpub={id => { if (mobileDrawerViewport) setReadingLibraryOpen(false); closeHomeReaderSidebar("epub", id); setActiveReaderFormat("epub"); setEpubReaderTargetHighlightId(null); setEpubReaderDocumentId(id); }}
          />
        </Suspense>
      </div>
      <Suspense fallback={null}>{settingsPanel}</Suspense>
    </div>
  ) : null;

  const effectiveFocusMode = focusMode;
  const [focusActivityRevealed, setFocusActivityRevealed] = useState(false);
  useEffect(() => {
    setFocusActivityRevealed(false);
    if (!effectiveFocusMode || mobileDrawerViewport) return;
    // Wordmark and rail form one hover interaction. A short exit delay lets
    // the pointer cross the titlebar/body boundary without collapsing the rail.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const inside = event.target instanceof Element && Boolean(event.target.closest(".titlebar-wordmark, .desktop-activity-bar, #workspace-sidebar, [data-sidebar-owned]"));
      if (inside) { clearTimeout(timer); timer = undefined; setFocusActivityRevealed(true); setWorkspaceHomeChromeHidden(false); }
      else if (!timer) timer = setTimeout(() => { timer = undefined; setFocusActivityRevealed(false); }, 300);
    };
    document.addEventListener("pointermove", move, { passive: true });
    return () => { clearTimeout(timer); document.removeEventListener("pointermove", move); };
  }, [effectiveFocusMode, mobileDrawerViewport]);

  const exhibitionEnabled = Boolean(config && effectiveWorkspaceLayout(config) === "exhibition");
  const readerWasOpenBeforeHome = Boolean(
    exhibitionReturnTarget?.pdfReaderDocumentId || exhibitionReturnTarget?.epubReaderDocumentId,
  );
  const homeReaderOpen = desktopWorkspace && workspaceHome
    && Boolean(exhibitionReturnTarget?.homeOpenedReader || (!readerWasOpenBeforeHome && (pdfReaderPanel || epubReaderPanel)));
  const activeReaderPanel = activeReaderFormat === "epub"
    ? epubReaderPanel ?? pdfReaderPanel
    : pdfReaderPanel ?? epubReaderPanel;
  const readerPrimaryView = desktopWorkspace && !workspaceHome && exhibitionReaderActive && Boolean(activeReaderPanel);
  const retainEditorLayoutAtHome = desktopWorkspace && exhibitionEnabled && workspaceHome && Boolean(selectedNote);
  const hideEditorSplit = pluginMainActive || homeReaderOpen || readerPrimaryView || (exhibitionEnabled && workspaceHome) || (!selectedNote && Boolean(selectedConcept || selectedFolderPath));
  return (
    <ReadingTypographyProvider config={config}><EditorFoldIconContext.Provider value={config}>
    <ExhibitionWorkspace home={workspaceHome} desktop={desktopWorkspace} enabled={exhibitionEnabled && !mobileReaderOpen} focus={effectiveFocusMode} onFocusChange={next => preserveReadingPositions(() => setFocusMode(next))} config={config} homeOverviewCollapseRequest={homeOverviewCollapseRequest}
      latestNote={selectedNote} activeSummary={activeWorkspaceSummary}
      localFilesAvailable={contributedPanels.some(panel => panel.id === "files" || panel.id === "browser")}
      onOpenLocalFile={file => { void openRecentLocalFile(file).catch(() => {}); }}
      onSummary={kind => {
        markBrowserSidebarChanged();
        const saved = summarySidebarSnapshot.current;
        if (saved?.kind === kind) {
          summarySidebarSnapshot.current = null;
          setActiveWorkspaceSummary(null);
          setDocumentBrowserRequest(previous => ({ sequence: (previous?.sequence ?? 0) + 1, view: "all", restore: saved.browser }));
          setDocTreePopupOpen(saved.popup);
          setWorkspaceHomePanelActivated(saved.homeActivated);
          setWorkspaceHomeChromeHidden(saved.homeChromeHidden);
          setSidebarPanel(saved.layout.panel, false, saved.width);
          sidebarHover.restore(saved.layout, saved.width);
          return;
        }
        setActiveWorkspaceSummary(kind);
        summarySidebarSnapshot.current = saved ? { ...saved, kind } : {
          kind, layout: { panel: desktopPanel, hidden: sidebarHidden, pinned: sidebarHover.pinned },
          width: sidebarWidthOverride(), browser: { ...documentBrowserSession.current, scrollPositions: { ...documentBrowserSession.current.scrollPositions } },
          popup: docTreePopupOpen, homeActivated: workspaceHomePanelActivated, homeChromeHidden: workspaceHomeChromeHidden,
        };
        if (kind !== "notes") setDocumentBrowserRequest(previous => ({ sequence: (previous?.sequence ?? 0) + 1, view: kind === "recent" ? "recent-edited" : kind }));
        const panel = kind === "notes" ? "notes" : "list";
        setDocTreePopupOpen(false);
        if (desktopWorkspace) {
          if (workspaceHome) { setWorkspaceHomePanelActivated(true); setWorkspaceHomeChromeHidden(false); }
          const fixed = !sidebarHidden && (!sidebarHoverEnabled || sidebarHover.pinned);
          sidebarHover.restore({ panel, hidden: false, pinned: true }, fixed ? sidebarWidth : summarySidebarWidth());
        } else if (kind !== "notes") { setSidebarHidden(true); setDocTreePopupOpen(true); }
        else { setDesktopPanel(panel); setSidebarHidden(false); }
      }}
      blocked={protectionBusy || applyingWebUpdate || syncBusy || searchExpanded || errorDetailsOpen || settingsOpen || mobileReadingLibraryOpen || docCreateOpen || quickSwitcherOpen || (mobileDrawerViewport && !sidebarHidden)}
      path={workspaceHome ? "" : selectedFolderPath ?? selectedNote?.storagePath ?? ""} noteId={workspaceHome ? undefined : selectedNote?.id} refreshKey={docTreeKey}
      onAppearance={async patch => handleConfigChange(await api.config.set(patch))}
      onOpen={async (note, options) => { await flushAutoSave(); setQuery(""); setDocResults(null); handleSelectNote(note, options); closeSidebarOnNarrowScreen(); }}
      canReturn={workspaceHome && Boolean(exhibitionReturnTarget || (pluginMainView && pluginViewState.suspended))}
      onHome={async () => {
        const editorViewport = !workspaceHome && desktopWorkspace
          ? document.querySelector<HTMLElement>(".app-main-split")?.getBoundingClientRect() ?? null
          : null;
        await flushAutoSave();
        markBrowserSidebarChanged();
        if (workspaceHome) {
          if (!exhibitionReturnTarget) {
            if (pluginViewState.suspended) mainViews.resume();
            else mainViews.suspend();
            return;
          }
          const target = exhibitionReturnTarget;
          const note = target.noteId ? await api.notes.get(target.noteId) : null;
          if (target.noteId && !note) {
            setExhibitionReturnTarget(null);
            throw new Error("之前的文档已不存在，请从工作区选择其他文档。");
          }
          handleSelectNote(note, undefined, true);
          mainViews.resume();
          setSelectedFolderPath(target.folder);
          setSelectedConcept(target.concept);
          if (desktopWorkspace) {
            saveWorkspaceLayout({ ...target.workspaceLayout, summaryInteraction: workspaceLayout.summaryInteraction, summaryVisibleRows: workspaceLayout.summaryVisibleRows });
            if (target.homeOpenedReader) {
              setDesktopPanel("reader");
              sidebarHover.restore({ panel: "reader", hidden: true, pinned: false });
            } else if (!pluginMainActive) {
              setDesktopPanel(target.desktopSidebar.panel);
              sidebarHover.restore(target.desktopSidebar, target.sidebarWidthOverride);
            }
          }
          setExhibitionReaderActive(target.homeOpenedReader ? true : target.exhibitionReaderActive);
          setReadingLibraryOpen(target.homeOpenedReader ? false : target.readingLibraryOpen);
          setPdfReaderDocumentId(target.homeOpenedReader?.format === "pdf"
            ? target.homeOpenedReader.documentId
            : target.pdfReaderDocumentId);
          setEpubReaderDocumentId(target.homeOpenedReader?.format === "epub"
            ? target.homeOpenedReader.documentId
            : target.epubReaderDocumentId);
          setActiveReaderFormat(target.homeOpenedReader?.format ?? target.activeReaderFormat);
          setWorkspaceHomeChromeHidden(false);
          setWorkspaceHomePanelActivated(false);
          setExhibitionReturnTarget(null);
          closeSidebarOnNarrowScreen();
          return;
        }
        mainViews.suspend();
        setExhibitionReturnTarget({
          noteId: selectedNote?.id ?? null,
          folder: selectedFolderPath,
          concept: selectedConcept,
          desktopSidebar: readDesktopSidebarState(),
          sidebarWidthOverride: sidebarWidthOverride(),
          workspaceLayout: readWorkspaceLayout(),
          editorViewportWidth: editorViewport?.width ?? null,
          editorViewportHeight: editorViewport?.height ?? null,
          readingLibraryOpen,
          pdfReaderDocumentId,
          epubReaderDocumentId,
          activeReaderFormat,
          exhibitionReaderActive,
          homeOpenedReader: null,
        });
        if (desktopWorkspace) {
          saveWorkspaceLayout({ outlinePinned: false, bookmarkPinned: false });
          sidebarHover.restore({ panel: desktopPanel, hidden: true, pinned: false });
        }
        setWorkspaceHomeChromeHidden(desktopWorkspace);
        setWorkspaceHomePanelActivated(false);
        setWorkspaceHomeRequested(true);
        setReadingLibraryOpen(false);
        // Keep an already-open reader mounted in the hidden sidebar. This preserves
        // its scroll/selection state and prevents the reader from animating/remounting
        // when returning from the workspace home page.
        setPdfReaderFullscreen(false);
        setEpubReaderFullscreen(false);
      }}
      onCreate={() => setDocCreateOpen(true)} onSearch={openGlobalSearch} onSettings={() => setSettingsOpen(true)}>

      <div
      className={`app app-unified-workspace ${effectiveFocusMode ? "app-focus-mode" : ""}${pluginMainActive && focusMode ? " app-image-focus" : ""}${desktopWorkspace ? " app-desktop-workspace" : " app-mobile-workspace"}${homeReaderOpen || readerPrimaryView ? " app-home-reader" : ""}${readerCompanionCollapsed ? " reader-companion-collapsed" : ""}${mobileReaderOpen ? " app-mobile-reader" : ""}`}
      style={editorAppearanceVariables(config ?? undefined)}
      data-hierarchy-path-mode={config?.hierarchy_path_mode ?? "default"}
      data-hierarchy-outline-mode={config?.hierarchy_outline_mode ?? "default"}
      {...(mobileReadingLibraryOpen ? { inert: "", "aria-hidden": true } : {})}
      {...(protectionBusy || applyingWebUpdate || externalReloading || autoSave.storageBusy ? { inert: "", "aria-busy": true } : {})}
      {...(searchExpanded || errorDetailsOpen ? { inert: "" } : {})}
    >
      {/* 展陈桌面窗口操作位于外围；专注模式恢复紧凑标题栏。 */}
      {((isTauriRuntime() || desktopWorkspace) && !(exhibitionEnabled && desktopWorkspace && !effectiveFocusMode)) && (
        <Suspense fallback={null}>
          <TitleBar focus={focusMode} focusAppearance={desktopWorkspace && effectiveFocusMode ? <FocusAppearanceMenu config={config} disabled={protectionBusy || applyingWebUpdate || externalReloading} onChange={async patch => handleConfigChange(await api.config.set(patch))} /> : undefined} onFocusChange={desktopWorkspace ? next => preserveReadingPositions(() => setFocusMode(next)) : undefined} wordmark={desktopWorkspace && effectiveFocusMode} focusTabs={desktopWorkspace && effectiveFocusMode ? <FocusDocumentTabs
            noteId={workspaceHome || pluginMainActive ? undefined : selectedNote?.id} noteTitle={workspaceHome || pluginMainActive ? undefined : selectedNote?.title ?? undefined} refreshKey={docTreeKey}
            localFilesAvailable={contributedPanels.some(panel => panel.id === "files" || panel.id === "browser")}
            activeLocalIdentity={!workspaceHome && pluginMainActive && pluginMainView?.renderer === "local-file" ? localFileIdentity(pluginMainView.data) : undefined}
            diskChanges={pendingDiskChanges}
            onOpenLocal={openRecentLocalFile}
            onCloseCurrent={closeCurrentFile}
            onRevealLocal={async file => {
              if (!contributedPanels.some(panel => panel.id === "files")) throw new Error("请先启用本地文件插件，再在文件树中定位。");
              markBrowserSidebarChanged();
              sidebarHover.restore({ panel: "files", hidden: false, pinned: true });
              window.dispatchEvent(new CustomEvent(LOCAL_FILE_REVEAL_EVENT, { detail: file }));
            }}
            onOpen={async note => { await flushAutoSave(); setQuery(""); setDocResults(null); handleSelectNote(note); }}
            onReveal={async (id, path) => {
              setDocTreeKey(key => key + 1);
              revealDocTreePath(path); setDocTreeReveal(previous => ({ id, sequence: (previous?.sequence ?? 0) + 1 }));
              setDocTreePopupOpen(false);
              markBrowserSidebarChanged();
              sidebarHover.restore({ panel: "tree", hidden: false, pinned: true });
            }}
            onCloseLast={async () => { await flushAutoSave(); handleSelectNote(null); setSelectedFolderPath(null); setSelectedConcept(null); }}
          /> : undefined} />
        </Suspense>
      )}
      {!isTauriRuntime() && (
        <WebStatusBanner
          online={webPlatform.online}
          storagePressure={webPlatform.storagePressure}
          onExportBackup={() => void exportEmergencyBackup()}
        />
      )}

      <DesktopRecoveryNotice />
      {quitHint && <div className="quit-confirmation-hint" role="status" aria-live="polite">{quitHint}</div>}
      {externalNoteConflict && (
        <div className="tab-conflict-banner" role="alert">
          <span>此文档已在另一个标签页修改或恢复。载入前可先导出本页待保存修改。</span>
          <button type="button" onClick={() => void loadExternalNote()}>载入其他标签页版本</button>
          <button type="button" onClick={keepLocalNote} disabled={!autoSave.canOverwriteExternal()} title={!autoSave.canOverwriteExternal() ? "工作区已恢复，请先导出本页修改，再载入新版本" : undefined}>保留本页并覆盖</button>
          <button type="button" onClick={() => void exportEmergencyBackup()}>导出本页待保存修改</button>
        </div>
      )}

      <PublicationRecoveryStatus compact onOpenSettings={() => setSettingsOpen(true)} />
      <PullRecoveryStatus compact onOpenSettings={() => setSettingsOpen(true)} />
      <BackupRestoreStatus compact onOpenSettings={() => setSettingsOpen(true)} />
      {readingLibraryError && <div role="alert" className="reading-library-message">{readingLibraryError}</div>}

      <div className={`app-body${sidebarOnRight ? " workspace-sidebar-right" : ""}${readerFocus ? " app-reader-focus" : ""}${sidebarHoverEnabled ? " sidebar-hover-enabled" : ""}${sidebarOverlay ? " sidebar-presentation-overlay" : ""}`} style={sidebarHoverEnabled ? { "--sidebar-pane-width": `${sidebarWidth}px` } as React.CSSProperties : undefined}>
        {contributedPanels.length > 0 && <Suspense fallback={null}><ImageViewerHost /></Suspense>}
        {sidebarWidthHint && <div className="sidebar-width-hint" role="status" aria-live="polite">{sidebarWidthHint}</div>}
        {!mobileDrawerViewport && <nav
          className={`desktop-activity-bar${effectiveFocusMode ? " desktop-activity-bar-focus-overlay" : ""}${effectiveFocusMode && (sidebarHidden || !sidebarHover.pinned) && !focusActivityRevealed ? " desktop-activity-bar-focus-hidden" : ""}${workspaceHomeChromeHidden ? " desktop-activity-bar-home-hidden" : ""}`}
          aria-label="工作区面板"
          onPointerEnter={() => { if (workspaceHomeChromeHidden) setWorkspaceHomeChromeHidden(false); }}
          onPointerMove={() => { if (workspaceHomeChromeHidden) setWorkspaceHomeChromeHidden(false); }}
          onPointerLeave={() => {
            if (workspaceHome && !workspaceHomePanelActivated && sidebarHidden) setWorkspaceHomeChromeHidden(true);
          }}
        >
          {(error || autoSave.status === "error") && <button type="button" className="btn-icon workspace-error-indicator" aria-label="查看错误详情" title="查看错误详情" onClick={() => setErrorDetailsOpen(true)}><ToolbarIcon name="warning" /></button>}
          {((() => {
            return normalizeSidebarOrder(localStorage.getItem('nr:sidebarOrder')?.split(',') ?? [], contributedPanels.filter(panel => panel.id !== "browser").map(panel => panel.id)).map((panel) => [panel,
              sidebarPanelLabel(panel),
              panel === 'files' ? 'disk' : panel === 'tree' ? 'folder' : panel === 'list' ? 'bullet' : panel === 'notes' ? 'note' : panel === 'vocabulary' ? 'book' : panel === 'images' ? 'image' : 'document'] as const);
          })()).map(([panel, label, icon]) => <button key={panel} type="button" className="btn-icon"
            title={`${label}${sidebarHoverEnabled ? sidebarHover.pinned && !sidebarHidden && desktopPanel === panel ? "（已固定并排，点击收起）" : "（悬停预览，点击固定，方向键进入）" : ""}`} aria-label={label} aria-pressed={!sidebarHidden && desktopPanel === panel}
            data-sidebar-panel={panel} data-pinned={sidebarHoverEnabled && sidebarHover.pinned && !sidebarHidden && desktopPanel === panel || undefined}
            aria-expanded={!sidebarHidden && desktopPanel === panel} aria-controls="workspace-sidebar"
            onKeyDown={event => sidebarHover.keyDown(panel, event)}
            onPointerEnter={event => sidebarHover.enterButton(panel, event.pointerType)} onPointerLeave={sidebarHover.leave}
            onClick={() => void activateSidebarPanel(panel)}>
            <ToolbarIcon name={icon} />
          </button>)}
          {contributedPanels.some(panel => panel.id === "browser") && <button type="button" className="btn-icon" title="双栏浏览" aria-label="双栏浏览" aria-pressed={pluginMainActive && pluginMainView?.renderer === "file-browser"} onClick={() => { try { openFileBrowser(); } catch (reason) { useNotesStore.setState({ error: String(reason) }); } }}><ToolbarIcon name="compare" /></button>}
          <div className="desktop-activity-footer">
            <button type="button" className="btn-icon" title="全局搜索" aria-label="全局搜索" onClick={openGlobalSearch}><ToolbarIcon name="search" /></button>
            <button type="button" className="btn-icon desktop-activity-recycle" title="回收站" aria-label="回收站"
              onClick={() => setRecycleOpen(true)}><ToolbarIcon name="trash" /></button>
            <button type="button" className="btn-icon desktop-activity-settings" title="设置" aria-label="设置"
              onClick={() => setSettingsOpen(true)}>
              <ToolbarIcon name="sliders" />
            </button>
          </div>
        </nav>}
        {sidebarHoverEnabled && <div className="sidebar-pin-spacer" aria-hidden="true" style={{ width: sidebarHover.pinned && !sidebarHidden ? sidebarWidth + (effectiveFocusMode ? 48 : 4) : 0 }} />}
        <aside id="workspace-sidebar" tabIndex={-1} ref={sidebarPanelRef} className={`app-sidebar ${sidebarHidden ? "sidebar-hidden" : ""}`} style={{ width: sidebarHidden ? 0 : sidebarWidth }}
          onPointerEnter={sidebarHover.enterPanel} onPointerLeave={sidebarHover.leave}
          role={mobileDrawerViewport && !mobileReaderOpen ? "dialog" : undefined} aria-label={mobileDrawerViewport && !mobileReaderOpen ? "文档侧栏" : undefined}
          aria-modal={mobileDrawerViewport && !mobileReaderOpen && !sidebarHidden || undefined}
          aria-hidden={(mobileDrawerViewport || sidebarOverlay) && sidebarHidden && !mobileReaderOpen || undefined}
          {...((mobileDrawerViewport || sidebarOverlay) && sidebarHidden && !mobileReaderOpen ? { inert: "" } : {})}>
          <div className="desktop-panel-content" style={mobileDrawerViewport ? { display: desktopPanel === 'notes' || desktopPanel === 'images' || desktopPanel === 'vocabulary' || desktopPanel === 'files' ? 'none' : 'contents' } : undefined} hidden={desktopPanel === 'notes' || desktopPanel === 'images' || desktopPanel === 'vocabulary' || desktopPanel === 'files' || (!mobileDrawerViewport && desktopPanel !== 'tree')}>
          <WorkspacePanelHeading className="sidebar-tabs" title={mobileDrawerViewport ? <WorkspaceSwitch mode="documents" disabled={syncBusy} onSwitch={() => void openReadingLibrary()} /> : null}>
            <div className="doc-tree-toolbar-host" ref={setDocTreeToolbarHost} />
            {mobileDrawerViewport && contributedPanels.some(panel => panel.id === "browser") && <button type="button" className="btn-icon" aria-label="双栏浏览" title="双栏浏览" onClick={() => { openFileBrowser(); setSidebarHidden(true); }}><ToolbarIcon name="compare" /></button>}
            {mobileDrawerViewport && contributedPanels.some(panel => panel.id === "files") && <button type="button" className="btn-icon" aria-label="本地文件" title="本地文件" onClick={() => setDesktopPanel("files")}><ToolbarIcon name="disk" /></button>}
            {mobileDrawerViewport && contributedPanels.some(panel => panel.id === "images") && <button type="button" className="btn-icon" aria-label="图片" title="图片" onClick={() => setDesktopPanel("images")}><ToolbarIcon name="image" /></button>}
            {mobileDrawerViewport && contributedPanels.some(panel => panel.id === "vocabulary") && <button type="button" className="btn-icon" aria-label="词汇学习" title="词汇学习" onClick={() => setDesktopPanel("vocabulary")}><ToolbarIcon name="book" /></button>}
            {mobileDrawerViewport && <button type="button" className="btn-icon" aria-label="随记" title="随记（Notes）" onClick={() => setDesktopPanel("notes")}><ToolbarIcon name="note" /></button>}
            {!desktopWorkspace && <button data-drawer-close type="button" className="btn-icon sidebar-tab-hide" onClick={() => setSidebarHidden(true)} title="隐藏侧栏" aria-label="隐藏侧栏">
              <ToolbarIcon name="chevronLeft" />
            </button>}
          </WorkspacePanelHeading>



          {!secondaryUiReady ? (
            <div className="doc-tree-loading">正在加载列表...</div>
          ) : (
            <DocTree
              beforeExport={flushAutoSave}
              onPathSecurity={handlePathSecurity}
              collapsed={docTreeCollapsed}
              setCollapsed={setDocTreeCollapsed}
              disabled={syncBusy}
              toolbarHost={docTreeToolbarHost}
              onSelect={(note, options) => {
                setQuery("");
                setDocResults(null);
                handleSelectNote(note, options);
                closeSidebarOnNarrowScreen();
              }}
              onFolderSelect={(path) => {
                dismissSearchResults();
                setSelectedFolderPath(path);
                setSelectedConcept(null);
                handleSelectNote(null);
                closeSidebarOnNarrowScreen();
              }}
              revealId={docTreeReveal?.id} revealSequence={docTreeReveal?.sequence}
              selectedId={workspaceHome ? null : selectedNote?.id ?? null}
              selectedTitle={workspaceHome ? undefined : selectedNote?.title ?? undefined}
              selectedFolderPath={workspaceHome ? null : selectedFolderPath}
              onCreate={path => path === undefined ? setDocCreateOpen(true) : void createQuickDocument(path, "")}
              refreshKey={docTreeKey}
              onRename={(id, title) => updateNote(id, { title })}
              onRenameFolder={handleRenameFolder}
              onDelete={handleDeleteWithUndo}
              onToggleReadonly={async (id, readonly) => {
                await updateNote(id, { readonly });
                setDocTreeKey(k => k + 1);
              }}
              onMoveDocument={handleMoveDocument}
              onBatchMoveDocuments={handleBatchMoveDocuments}
              onMoveFolder={handleMoveFolder}
              onBatchDelete={handleBatchDeleteWithUndo}
              onBatchSetReadonly={async (ids, readonly) => {
                await handleBatchSetReadonly(ids, readonly);
              }}
              propertiesAutoShow={propertiesOpen}
              onTogglePropertiesAuto={() => {
                setPropertiesOpen((open) => !open);
              }}
            />
          )}
          </div>
          {contributedPanels.some(panel => panel.renderer === "local-files") && <div style={{ height: "100%", minHeight: 0 }} hidden={desktopPanel !== "files"} {...(desktopPanel !== "files" ? { inert: "", "aria-hidden": true } : {})}><Suspense fallback={<p>正在加载文件分栏…</p>}><LocalFilesPanel active={desktopPanel === "files" && !sidebarHidden} onBack={mobileDrawerViewport ? () => setDesktopPanel("tree") : undefined} onCloseFiles={closeLocalFiles} /></Suspense></div>}
          {contributedPanels.some(panel => panel.renderer === "image-library") && <div className="image-library-retained" hidden={desktopPanel !== "images"} {...(desktopPanel !== "images" ? { inert: "", "aria-hidden": true } : {})}><Suspense fallback={desktopPanel === "images" ? <p>正在加载图片分栏…</p> : null}><ImageLibraryPanel active={desktopPanel === "images" && !sidebarHidden} onClose={() => { markBrowserSidebarChanged(); setSidebarHidden(true); }} onBack={mobileDrawerViewport ? () => setDesktopPanel("tree") : undefined} /></Suspense></div>}
          {contributedPanels.some(panel => panel.renderer === "vocabulary-library") && <div className="vocabulary-panel-retained" style={{ height: "100%", minHeight: 0 }} hidden={desktopPanel !== "vocabulary"} {...(desktopPanel !== "vocabulary" ? { inert: "", "aria-hidden": true } : {})}><Suspense fallback={<p>正在加载词汇分栏…</p>}><VocabularyPanel selectedDocumentId={selectedNote?.id} active={desktopPanel === "vocabulary" && !sidebarHidden} refreshKey={docTreeKey} onBack={mobileDrawerViewport ? () => setDesktopPanel("tree") : undefined} onOpen={async id => {
            await flushAutoSave();
            const data = await vocabularyDocuments.read(id);
            mainViews.bind(workspacePanels.assert("vocabulary")).open(VOCABULARY_VIEW, data);
          }} /></Suspense></div>}
          {desktopPanel === 'notes' && <NotesPanel
            session={notesPanelSession.current}
            selectedNote={selectedNote}
            refreshKey={docTreeKey}
            disabled={syncBusy}
            beforeChange={flushAutoSave}
            onSelect={(note, options) => { setQuery(""); setDocResults(null); handleSelectNote(note, options); closeSidebarOnNarrowScreen(); }}
            onChanged={() => { void refreshNotes(); setDocTreeKey(key => key + 1); }}
            onMove={handleBatchMoveDocuments}
            onRenameGroup={handleRenameFolder}
            onRename={(id, title) => updateNote(id, { title })}
            onDelete={handleDeleteWithUndo}
            onClose={() => { markBrowserSidebarChanged(); setSidebarHidden(true); }}
          />}
          {!mobileDrawerViewport && desktopPanel === 'list' && <section className="sidebar-document-list is-open" aria-label="文档列表分区">
            <WorkspacePanelHeading className="sidebar-document-list-heading" title={null}>
              <div className="doc-tree-toolbar-host" ref={setSidebarBrowserToolbarHost} />
              {!desktopWorkspace && <button type="button" className="btn-icon" aria-label="隐藏侧栏" onClick={() => setSidebarHidden(true)}><ToolbarIcon name="chevronLeft" /></button>}
            </WorkspacePanelHeading>
            <div id="sidebar-document-browser" className="sidebar-document-list-body">
              <div className="sidebar-document-list-search">
              <button type="button" className="btn-icon" aria-label="快速切换笔记" onClick={() => setQuickSwitcherOpen(true)}><ToolbarIcon name="switchViews" /></button>
              <button type="button" className="btn-icon" aria-label="全局搜索" onClick={openGlobalSearch}><ToolbarIcon name="search" /></button>
              </div>
              <DocumentBrowser
                latestNote={selectedNote}
                request={documentBrowserRequest}
                session={documentBrowserSession.current}
                toolbarHost={sidebarBrowserToolbarHost}
                disabled={syncBusy}
                initialPath={selectedFolderPath ?? ""}
                onSelect={(note, options) => {
                  setQuery("");
                  setDocResults(null);
                  handleSelectNote(note, options);
                  }}
                selectedId={selectedNote?.id ?? null}
                onCreate={(path) => { setSelectedFolderPath(path); setDocCreateOpen(true); }}
                refreshKey={docTreeKey}
              />
            </div>
          </section>}
          <section className="desktop-reader-panel" hidden={!mobileReaderOpen && desktopPanel !== 'reader'} aria-label="侧栏阅读" tabIndex={-1}
            onPointerDownCapture={event => {
              if (event.target instanceof Element && !event.target.closest('button, input, textarea, select, a, [contenteditable=true]')) event.currentTarget.focus({ preventScroll: true });
            }}>
            {!homeReaderOpen && !readerPrimaryView && (activeReaderPanel ?? (!mobileDrawerViewport && desktopPanel === 'reader' && <Suspense fallback={<div className="doc-tree-loading">正在加载阅读资料…</div>}>
              <ReadingLibrary session={readingLibrarySession.current}
                showWorkspaceSwitch={false}
                autoFocusOnOpen={!sidebarOverlay}
                onHide={desktopWorkspace ? undefined : () => setSidebarHidden(true)}
                onClose={() => { markBrowserSidebarChanged(); if (sidebarOverlay) sidebarHover.dismiss(); else setSidebarPanel('tree'); }}
                onOpenPdf={id => { closeHomeReaderSidebar("pdf", id); setActiveReaderFormat("pdf"); setPdfReaderTargetHighlightId(null); setPdfReaderTargetRange(null); setPdfReaderDocumentId(id); }}
                onOpenEpub={id => { closeHomeReaderSidebar("epub", id); setActiveReaderFormat("epub"); setEpubReaderTargetHighlightId(null); setEpubReaderDocumentId(id); }} />
            </Suspense>))}
          </section>
          {mobileDrawerViewport && <div className="sidebar-footer">
            <button type="button" className="sidebar-recycle-btn" onClick={() => setRecycleOpen(true)}>
              🗑 回收站
            </button>
          </div>}
        </aside>



        {!sidebarHidden && <div className="sidebar-divider" style={sidebarHoverEnabled ? { [sidebarOnRight ? "right" : "left"]: 44 + sidebarWidth } : undefined} onPointerEnter={sidebarHover.enterPanel} onPointerLeave={sidebarHover.leave} onPointerDown={handleSidePointerDown} />}

        <main className={`app-main${pluginMainView ? " plugin-main-view-container" : ""}${!mobileDrawerViewport && !sidebarOverlay && !sidebarHidden && desktopPanel === "reader" ? " reader-companion-editor" : ""}${retainEditorLayoutAtHome ? " app-main-retaining-editor" : ""}`}>
          {mobileDrawerViewport && !selectedNote && !selectedFolderPath && !selectedConcept && <div className="mobile-workspace-empty-actions" aria-label="工作区工具">
            <button type="button" className="btn-icon" aria-label="全局搜索" onClick={openGlobalSearch}><ToolbarIcon name="search" /></button>
            <button type="button" className="btn-icon" aria-label="设置" onClick={() => setSettingsOpen(true)}><ToolbarIcon name="sliders" /></button>
          </div>}
          <div className={`plugin-main-view-underlay${pluginMainActive ? " is-parked" : ""}`} style={{ display: "contents" }} {...(pluginMainActive ? { inert: "", "aria-hidden": true } : {})}>
          {homeReaderOpen || readerPrimaryView ? activeReaderPanel : exhibitionEnabled && workspaceHome ? (
            !pluginMainActive && <ExhibitionWelcome disabled={syncBusy} onCreate={() => setDocCreateOpen(true)} onSearch={openGlobalSearch} />
          ) : selectedConcept && !selectedNote ? (
            <DocMOC
              concept={selectedConcept}
              refreshKey={docTreeKey}
              onSelect={(note, options) => {
                setQuery(""); setDocResults(null); handleSelectNote(note, options); setSelectedConcept(null);
              }}
              onOpenConcept={(c) => setSelectedConcept(c)} selectedId={null}
            />
          ) : selectedFolderPath && !selectedNote ? (
            <DocMOC
              storagePath={selectedFolderPath}
              refreshKey={docTreeKey}
              onSelect={(note, options) => {
                setQuery("");
                setDocResults(null);
                handleSelectNote(note, options);
                setSelectedFolderPath(null);
              }}
              onOpenConcept={(c) => {
                setSelectedConcept(c);
                setSelectedFolderPath(null);
              }}
              selectedId={null}
            />
          ) : null}
          </div>
          <DiskChangeNotice store={diskChanges} active={!pluginViewState.pending} activeId={pluginMainActive ? mountedDiskId : undefined} target={diskNoticeTarget} />
          <NineRingsDiskTabs store={diskChanges} mountedId={mountedDiskId} />
          {pluginMainView && <div className="plugin-main-view-host" hidden={!pluginMainActive} {...(!pluginMainActive ? { inert: "", "aria-hidden": true } : {})}>
            <Suspense fallback={<div className="empty-state">正在打开视图…</div>}>
              {pluginViewState.browser && <DualPaneFileBrowser key={`${pluginViewState.browser.owner.generation}:${pluginViewState.browser.view.id}`} request={pluginViewState.browser} active={pluginMainActive && pluginMainView.renderer === "file-browser"} onClose={() => mainViews.close(pluginViewState.browser!.id)} />}
              {pluginMainView.renderer === "file-browser" ? null : pluginMainView.renderer === "local-file" ? <LocalFileView diskChanges={diskChanges} onDiskNoticeTarget={setDiskNoticeTarget} key={`${pluginMainView.owner.generation}:${pluginMainView.data.rootId}:${pluginMainView.data.nodeId}`} data={pluginMainView.data} active={pluginMainActive} focusMode={focusMode} vimModeEnabled={config?.editor_vim_mode ?? false} useCustomContextMenu={config?.use_custom_context_menu ?? true} showStatusBlockNumber={config?.editor_show_status_block_number ?? true} readonlyHeadingFoldInFocusMode={config?.editor_readonly_heading_fold ?? true} defaultCodeBlockWrap={config?.editor_code_wrap_default ?? true} cjkLatinSpacing={config?.editor_cjk_spacing ?? true} fontSize={config?.note_font_size ?? 16} highlightActiveLine={config?.highlight_active_line ?? true} showLineNumbers={config?.editor_show_line_numbers ?? false} showStatusBar={config?.editor_show_status_bar ?? true} onEditorConfigChange={async patch => handleConfigChange(await api.config.set(patch))} onClose={() => mainViews.close(pluginMainView.id)} /> : pluginMainView.renderer === "vocabulary" ? <VocabularyLearningView key={`${pluginMainView.owner.generation}:${pluginMainView.view.id}:${pluginMainView.data.documentId}`} data={pluginMainView.data} active={pluginMainActive} focus={focusMode} onFocus={next => preserveReadingPositions(() => setFocusMode(next))} onClose={() => mainViews.close(pluginMainView.id)} onDocument={async id => { await flushAutoSave(); const note = await api.notes.get(id); if (!note) throw new Error("词汇文档已不存在"); handleSelectNote(note); }} /> : <ImageViewer key={`${pluginMainView.owner.generation}:${pluginMainView.view.id}`} presentation="main" focusMode={focusMode} onFocusChange={next => preserveReadingPositions(() => setFocusMode(next))} active={pluginMainActive} initial={pluginMainView.data.image} images={pluginMainView.data.images}
                canInsert={Boolean(!pluginViewState.browser && selectedNote && !selectedNote.readonly && !syncBusy && documentToolEnabled("image"))}
                onClose={() => mainViews.close(pluginMainView.id)}
                onInsert={image => {
                  mainViews.close(pluginMainView.id);
                  setWorkspaceHomeRequested(false);
                  requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(IMAGE_INSERT_EVENT, { detail: image })));
                }} />}
            </Suspense>
          </div>}
            <div
              className="app-main-split"
              style={{
                display: hideEditorSplit && (!retainEditorLayoutAtHome || pluginMainActive) ? "none" : undefined,
                ...(retainEditorLayoutAtHome && exhibitionReturnTarget?.editorViewportWidth ? {
                  width: exhibitionReturnTarget.editorViewportWidth,
                  height: exhibitionReturnTarget.editorViewportHeight ?? undefined,
                  maxWidth: "100%",
                  left: exhibitionReturnTarget.workspaceLayout.sidebarSide === "right" ? 0 : "auto",
                  right: exhibitionReturnTarget.workspaceLayout.sidebarSide === "right" ? "auto" : 0,
                } : {}),
              }}
              {...(retainEditorLayoutAtHome ? { inert: "", "aria-hidden": true } : {})}
            >


              <div
                className="app-main-editor"
                style={{ flex: 1 }}
              >
                <RetainedDocument key={externalReloadKey} ready={editorReadyNoteId === selectedNote?.id || !isTauriRuntime()} revision={selectedNote?.updated_at ?? ""} sessionKey={!workspaceHome && !pluginMainActive && selectedNote ? `${selectedNote.id}:${externalReloadKey}` : null} sensitive={selectedNote ? isEncrypted(selectedNote.content) : false}>
                {!workspaceHome && !pluginMainActive && (selectedNote && (editorReadyNoteId === selectedNote.id || !isTauriRuntime()) ? (
                  <Suspense fallback={<div className="empty-state">正在打开文档...</div>}>
                    <NoteEditor
                    documentSessions={autoSave.documentSessions}
                      onOpenProperties={() => setPropertiesOpen(open => !open)}
                      onOpenSettings={() => setSettingsOpen(true)}
                      onEditorConfigChange={async patch => handleConfigChange(await api.config.set(patch))}
                      key={`${selectedNote.id}:${externalReloadKey}`}
                      onFlush={flushAutoSave}
                      onOpenLinkedNote={async (note, referenceId, options) => {
                        await flushAutoSave();
                        handleSelectNote(await api.notes.get(note.id) ?? note, options);
                        closeSidebarOnNarrowScreen();
                        if (referenceId || options?.headingFragment) setEditorSearchTarget({ noteId: note.id, referenceId, headingFragment: options?.headingFragment, query: "", requestId: ++searchRequestIdRef.current });
                      }}
                      onProtectionBusy={setProtectionBusy}
                      onSecurityError={message => useNotesStore.setState({ error: message })}
                      hideDocumentPasswordControls
                      unifiedTitleBar
                      mobileTitleBar={mobileDrawerViewport}
                      saveIssue={failedSaveNoteId === selectedNote.id ? autoSave.status === "error" ? "error" : "warning" : undefined}
                      onOpenSaveIssue={() => setErrorDetailsOpen(true)}
                      securityDisabled={syncBusy}
                      onSecurityChanged={async () => {
                        const note = await api.notes.get(selectedNote.id);
                        selectNote(note);
                        setExternalReloadKey(key => key + 1);
                        refreshNoteViews();
                        dismissSearchResults();
                      }}
                      noteId={selectedNote.id}
                      focusMode={focusMode}
                      readonly={selectedNote.readonly || syncBusy}
                      documentCreatedAt={selectedNote.created_at}
                      documentUpdatedAt={selectedNote.updated_at}
                      documentLastAccessedAt={selectedNoteLastAccessedAt}
                      documentType={selectedNote.docType}
                      documentPath={selectedNote.storagePath}
                      onReadonlyChange={!syncBusy ? async (readonly) => {
                        // Persist pending text and block folds before switching
                        // renderers, so the readonly view never mounts old content.
                        await flushAutoSave();
                        // 只读切换后必须同步更新当前选中对象；否则 NoteEditor 仍
                        // 持有旧的 readonly prop，取消只读时工具栏（包括查找）
                        // 会继续按只读状态隐藏。
                        const updated = await updateNote(selectedNote.id, { readonly });
                        selectNote(updated);
                        setDocTreeKey(k => k + 1);
                      } : undefined}
                      title={selectedNote.title}
                      onCreateDocument={() => void createQuickDocument(
                        selectedNote.storagePath ?? "",
                        documentSourceLanguage(selectedNote.content.metadata),
                      )}
                      content={selectedNote.content}
                      pdfExcerptSource={selectedNote.content.metadata?.pdfExcerpt}
                      onOpenPdfExcerpt={async (source) => {
                        try {
                          await flushAutoSave();
                          const { getLocalPdf, updateLocalPdfProgress } = await import("./lib/pdf-library");
                          const stored = await getLocalPdf(source.pdfId);
                          if (!stored) throw new Error("原 PDF 已被删除");
                          await updateLocalPdfProgress(source.pdfId, {
                            page: source.page,
                            zoom: stored.entry.zoom,
                            fitWidth: stored.entry.fitWidth,
                            pageCount: stored.entry.pageCount,
                          });
                          setPdfReaderTargetHighlightId(source.highlightId ?? null);
                          setPdfReaderTargetRange(
                            source.anchorStart !== undefined && source.anchorEnd !== undefined
                              ? { page: source.page, start: source.anchorStart, end: source.anchorEnd }
                              : null,
                          );
                          setPdfReaderDocumentId(source.pdfId);
                          setEpubReaderDocumentId(null);
                          setActiveReaderFormat("pdf");
                          setSidebarPanel("reader");
                        } catch (reason) {
                          window.alert(`无法打开 PDF 来源：${reason instanceof Error ? reason.message : String(reason)}`);
                        }
                      }}
                      epubExcerptSource={selectedNote.content.metadata?.epubExcerpt}
                      onOpenEpubExcerpt={async (source) => {
                        try {
                          await flushAutoSave();
                          const { getLocalEpub } = await import("./lib/epub-library");
                          if (!await getLocalEpub(source.epubId)) throw new Error("原 EPUB 已被删除");
                          setEpubReaderTargetHighlightId(source.highlightId ?? null);
                          setEpubReaderDocumentId(source.epubId);
                          setPdfReaderDocumentId(null);
                          setActiveReaderFormat("epub");
                          setSidebarPanel("reader");
                        } catch (reason) {
                          window.alert(`无法打开 EPUB 来源：${reason instanceof Error ? reason.message : String(reason)}`);
                        }
                      }}
                      contentVersion={selectedNote.updated_at}
                      pdfDocumentInfo={pdfDocumentInfo}
                      pdfExportRequestId={pdfExportRequestId}
                      tags={selectedNote.tags}
                      showLineNumbers={config?.editor_show_line_numbers ?? false}
                      showStatusBlockNumber={config?.editor_show_status_block_number ?? true}
                      showStatusBar={config?.editor_show_status_bar ?? true}
                      readonlyHeadingFoldInFocusMode={config?.editor_readonly_heading_fold ?? true}
                      vimModeEnabled={config?.editor_vim_mode ?? false}
                      defaultCodeBlockWrap={config?.editor_code_wrap_default ?? true}
                      highlightActiveLine={config?.highlight_active_line ?? true}
                      useCustomContextMenu={config?.use_custom_context_menu ?? true}
                      cjkLatinSpacing={config?.editor_cjk_spacing ?? true}
                      editorFontSize={config?.note_font_size ?? 16}
                      onEditorFontSizeChange={handleEditorFontSizeChange}
                      searchTarget={editorSearchTarget?.noteId === selectedNote.id ? editorSearchTarget : null}
                      onSearchTargetConsumed={handleSearchTargetConsumed}
                      onTitleChange={title => { if (useNotesStore.getState().selectedNote?.id === selectedNote.id) handleTitleChange(title); }}
                      onContentChange={(read, options) => { if (useNotesStore.getState().selectedNote?.id === selectedNote.id) handleContentChange(read, options?.batch); }}
                      onTagsChange={tags => { if (useNotesStore.getState().selectedNote?.id === selectedNote.id) handleTagsChange(tags); }}
                      onVersionOpen={() => setVersionOpen(true)}
                      onFocusModeChange={next => preserveReadingPositions(() => setFocusMode(next))}
                      saveStatus={autoSave.status}
                    />
                  </Suspense>
                ) : (
                  <div className="empty-state">
                    <NavigationButtons />
                    {selectedNote ? "正在打开文档..." : loading ? "加载中..." : "选择或新建一篇笔记"}
                  </div>
                ))}
                </RetainedDocument>
              </div>
            </div>
        </main>

        {secondaryUiReady && !workspaceHome && !pluginMainActive && selectedNote?.storagePath && propertiesOpen && (
          <Suspense fallback={null}>
            <PropertiesPanel
              onRename={async title => {
                handleTitleChange(title);
                await autoSave.flush();
                refreshNoteViews();
              }}
              readonly={selectedNote.readonly || syncBusy}
              readonlyChangeDisabled={syncBusy}
              securityDisabled={syncBusy || protectionBusy}
              note={selectedNote}
              lastAccessedAt={selectedNoteLastAccessedAt}
              onMetadataUpdate={handleDocumentMetadataUpdate}
              onTagsUpdate={async tags => {
                autoSave.markTagsDirty(tags);
                await autoSave.flush();
              }}
              onMoveDocument={handleMoveDocument}
              onExportPdf={() => setPdfExportRequestId((requestId) => requestId + 1)}
              onExportMarkdown={async () => {
                const noteId = selectedNote.id;
                await autoSave.flush();
                const note = await api.notes.get(noteId);
                if (!note) throw new Error("文档已不存在，无法导出");
                let content = note.content;
                if (isEncrypted(content)) {
                  const key = documentSessionKey(noteId);
                  if (!key) throw new Error("请先解锁文档再导出 Markdown");
                  content = await decryptDocument(content, key);
                }
                const { exportDocumentMarkdown } = await import("./lib/markdown-export");
                await exportDocumentMarkdown(note.title, content);
              }}
              onExternalMarkdownApply={handleExternalMarkdownApply}
              onExternalMarkdownDetach={handleExternalMarkdownDetach}
              externalSourceActionsDisabled={syncBusy}
              onDocumentSecurityAction={async (remove = false) => {
                return handleDocumentSecurity(selectedNote.id, remove);
              }}
              onPathSecurity={handlePathSecurity}
              onNoteUpdate={(updated) => {
                handleSelectNote(updated);
                refreshNoteViews();
              }}
              onClose={() => setPropertiesOpen(false)}
              onOpenConcept={(concept) => {
                setSelectedConcept(concept);
                setSelectedFolderPath(null);
                handleSelectNote(null);
                setQuery("");
                setDocResults(null);
                setPropertiesOpen(false);
              }}
            />
          </Suspense>
        )}

        {secondaryUiReady && !pluginMainActive && !selectedNote?.storagePath && selectedFolderPath && propertiesOpen && (
          <Suspense fallback={null}>
            <FolderPropertiesPanel
              path={selectedFolderPath}
              onRename={name => handleRenameFolder(selectedFolderPath, name)}
              securityDisabled={syncBusy || protectionBusy}
              onPathSecurity={handlePathSecurity}
              onFilterByPath={handleFolderFilter}
              onCreateDocument={() => {
                setSelectedFolderPath(selectedFolderPath);
                setDocCreateOpen(true);
              }}
              onClose={() => setPropertiesOpen(false)}
            />
          </Suspense>
        )}
      </div>

      <Suspense fallback={null}>
        <QuickSwitcher
          open={quickSwitcherOpen}
          activeNoteId={selectedNote?.id ?? null}
          onClose={() => setQuickSwitcherOpen(false)}
          onSelect={handleQuickSwitch}
        />
        {!mobileReadingLibraryOpen && settingsPanel}
      </Suspense>
      {docTreePopupOpen && (
        <div className="doc-tree-popup-overlay" onClick={() => setDocTreePopupOpen(false)}>
          <div ref={popupBackdropRef} className="doc-tree-popup-backdrop" aria-hidden="true" />
          <div ref={popupPanelRef} className="doc-tree-popup" role="dialog" aria-modal="true" aria-label="文档视图" onClick={(e) => e.stopPropagation()}>
            <WorkspacePanelHeading className="sidebar-tabs" title={<WorkspaceSwitch mode="documents" disabled={syncBusy} onSwitch={() => void openReadingLibrary()} />}>
              {mobileDrawerViewport && <button className="btn-icon" type="button" aria-label="随记" title="随记（Notes）" onClick={() => {
                setDocTreePopupOpen(false);
                setDesktopPanel("notes");
                setSidebarHidden(false);
              }}><ToolbarIcon name="note" /></button>}
              <button className="btn-icon btn-quick-switcher" type="button" aria-label="快速切换笔记" title="快速切换笔记 (Ctrl+P)" onClick={() => {
                flushSync(() => { setDocTreePopupOpen(false); setQuickSwitcherOpen(true); });
                document.querySelector<HTMLInputElement>('.quick-switcher-search input')?.focus({ preventScroll: true });
              }}><ToolbarIcon name="switchViews" /></button>
              <button className="btn-icon btn-search-toggle" type="button" aria-label="全局搜索" title="全局搜索" onClick={openGlobalSearch}><ToolbarIcon name="search" /></button>
              <div className="doc-tree-toolbar-host" ref={setBrowserToolbarHost} />
              <button data-drawer-close type="button" className="btn-icon sidebar-tab-hide" title="收起文档视图" aria-label="关闭文档视图" onClick={() => setDocTreePopupOpen(false)}><ToolbarIcon name="chevronLeft" /></button>
            </WorkspacePanelHeading>
            <div className="doc-tree-popup-body">
              <DocumentBrowser
                latestNote={selectedNote}
                request={documentBrowserRequest}
                session={documentBrowserSession.current}
                toolbarHost={browserToolbarHost}
                disabled={syncBusy}
                initialPath={selectedFolderPath ?? ""}
                onSelect={(note, options) => {
                  setQuery("");
                  setDocResults(null);
                  handleSelectNote(note, options);
                    setDocTreePopupOpen(false);
                }}
                selectedId={selectedNote?.id ?? null}
                onCreate={(path) => {
                  setSelectedFolderPath(path);
                  setDocTreePopupOpen(false);
                  setDocCreateOpen(true);
                }}
                refreshKey={docTreeKey}
              />
            </div>
          </div>
        </div>
      )}
      <Suspense fallback={null}>
        <RecycleBin
          open={recycleOpen}
          onClose={() => setRecycleOpen(false)}
          onRestored={() => {
            void refreshNotes();
            refreshNoteViews();
          }}
        />
      </Suspense>
      <UndoToast undo={undo} onDismiss={() => setUndo(null)} />
      <Suspense fallback={null}>
        <VersionHistory
          open={versionOpen}
          noteId={selectedNote?.id ?? null}
          onBeforeRestore={flushAutoSave}
          onClose={() => setVersionOpen(false)}
          onRestore={(restored) => {
            if (useNotesStore.getState().selectedNote?.id === restored.id) {
              selectNote(restored);
              setExternalReloadKey((key) => key + 1);
            }
            useNotesStore.setState((state) => ({ notes: state.notes.map((note) => note.id === restored.id ? restored : note) }));
            refreshNoteViews();
          }}
        />
      </Suspense>
      {docCreateOpen && (
        <Suspense fallback={null}>
          <DocCreateDialog
            suggestedPath={selectedFolderPath ?? selectedNote?.storagePath ?? undefined}
            onClose={() => setDocCreateOpen(false)}
            onCreated={(note) => {
              setDocCreateOpen(false);
              setDocTreeKey((k) => k + 1);  // 刷新文档树
              handleSelectNote(note);
              refreshNotes();
            }}
          />
        </Suspense>
      )}

      {/* 移动端：侧栏遮罩层（点击关闭侧栏） */}
      <div
        ref={sidebarBackdropRef}
        className={`sidebar-overlay${!sidebarHidden ? " active" : ""}`}
        onPointerDown={event => event.stopPropagation()}
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          setSidebarHidden(true);
        }}
      />

    </div>
    </ExhibitionWorkspace>
    {mobileReadingLibraryPanel}
    {searchExpanded && <WorkspaceDialog title="全局搜索" onClose={dismissSearchResults} initialFocusRef={headerSearchInputRef} restoreFocusRef={globalSearchRestoreFocusRef}>
      <Suspense fallback={<div className="workspace-dialog-empty" role="status">正在加载搜索…</div>}>
        <SearchBar inputRef={headerSearchInputRef} cancelRequestId={searchCancelRequestId}
          initialQuery={globalSearchQueryRef.current} onQueryChange={query => { globalSearchQueryRef.current = query; }}
          onSearch={search} onDocSearch={handleDocSearch} onEscape={dismissSearchResults} />
      </Suspense>
      {(searchError || docSearchError) && <p className="search-pattern-error" role="alert">{searchError || docSearchError}</p>}
      {query || docResults ? <SearchResultsPanel notes={docResults ?? results.notes}
        searchTerm={docResults ? docSearchText : query} options={globalSearchQueryRef.current.options} searching={docSearching} onClose={dismissSearchResults}
        onSelectNote={(summary, keepSearch, term, openOptions) => {
          if (!keepSearch) { setSearchCancelRequestId(id => id + 1); docSearchRequestIdRef.current += 1; }
          const request = ++searchRequestIdRef.current;
          const options = { ...globalSearchQueryRef.current.options };
          void api.notes.get(summary.id).then(note => {
            if (note && searchRequestIdRef.current === request) clearSearchAndSelect(note, keepSearch, term, options, openOptions);
          }).catch(reason => useNotesStore.setState({ error: `打开搜索结果失败：${String(reason)}` }));
        }} />
        : <p className="workspace-dialog-empty">搜索全部文档；加密正文不会出现在结果中。</p>}
    </WorkspaceDialog>}
    {errorDetailsOpen && <WorkspaceDialog title="错误详情" onClose={() => { setErrorDetailsOpen(false); setErrorCopyNotice(""); }}>
      <div className="workspace-error-details">
        <p role="alert">{error || (autoSave.status === "error" ? "保存失败，本次修改尚未保存。" : "当前没有未解决的错误。")}</p>
        {failedSaveNoteId && <p>关闭此窗口不会清除未保存的修改。请重试保存，或先导出恢复文件。</p>}
        <div className="workspace-error-actions">
          {autoSave.status === "error" && <button type="button" className="settings-btn" onClick={retryFailedSave}>重试保存</button>}
          <button type="button" className="settings-btn" onClick={() => void exportEmergencyBackup()}>导出恢复文件</button>
          <button type="button" className="settings-btn" onClick={() => {
            void Promise.resolve().then(() => navigator.clipboard.writeText(error || "保存失败")).then(() => setErrorCopyNotice("已复制详情"), () => setErrorCopyNotice("复制失败，请手动选择错误信息复制"));
          }}>复制错误详情</button>
        </div>
        <p role="status">{errorCopyNotice}</p>
      </div>
    </WorkspaceDialog>}
    <SelectionHoverToolbar />
    </EditorFoldIconContext.Provider></ReadingTypographyProvider>
  );
}

export default App;
