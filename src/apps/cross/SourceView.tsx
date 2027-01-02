import { createLibrarySource } from "./library/source";
import { FileSaveSchedule, fileAutosaveMode } from "../../lib/local-files/file-autosave";
import { useFileAutosave } from "../../lib/local-files/useFileAutosave";
import { ScreenshotButton } from "./ScreenshotButton";
import { SCREENSHOT_DRAG_TYPE } from "../../lib/local-files/browser-drag";
import { acceptCapture, receiveCapture, pictureFolder } from "./screenshot";
import { preparePictureInsertion } from "./markdown-picture";
import { isRemoteRoot } from "./remote-files";
import { useLibraryAutosave } from "./library/useLibraryAutosave";
import { isLocalFileReadOnly, subscribeLocalFileAccess } from "../../lib/local-files/access";
import { MarkdownLinkCheckDialog } from "./MarkdownLinkCheckDialog";
import { applyMarkdownLinkEdits } from "../../lib/local-files/markdown-link-repair";
import { canFollowMarkdownLink, localAuthorizedFileLink, type LocalMarkdownLink } from "../../lib/local-files/markdown-links";
import { markdownAnchorOffsets } from "../../lib/local-files/markdown-link-anchors";
import type { WorkbenchRelocationRequest, WorkbenchEditorPort } from "./editor-window";
import type { LinkViewPosition, LinkRequest } from "./link-navigation";
import { setNavigationSelection } from "../../hooks/useEditorNavigation";
import { TOOLBAR_PREFERENCES_ERROR } from "./toolbar-preferences";
import { BufferSaveCancelled, hasUnsavedSource, type BufferTarget, type BufferSourceHost } from "./buffer-documents";
import { MoreToolsButton } from "../../components/MoreToolsButton";
import { useFocusEditorTools } from "../../stores/useFocusEditorTools";
import { isInputMethodKey, isPrimaryShortcutModifier, SELECT_FOCUSED_CONTENT_EVENT } from "../../lib/shortcuts";
import { isTauriRuntime } from "../../lib/runtime";
import { WorkbenchEditorSettingsDialog } from "./EditorSettings";
import { useWorkbenchTypography, workbenchTypographyVariables } from "./typography";
import { blockFontFamily } from "../../lib/editor-appearance";
import { useLocalFileDetails } from "../../hooks/useLocalFileDetails";
import { useDiskChange } from "../../hooks/useDiskChange";
import { DiskChangeNotice } from "../../components/DiskChangeNotice";
import { GitLineBlame, type LineBlamePort } from "./git/GitLineBlame";
import { useGitQuery } from "../../features/git-review/useGitQuery";
import { EditorStatusBar } from "../../components/EditorStatusBar";
import { DiskChanges } from "../../lib/local-files/disk-changes";
import { useLocalMarkdownImages } from "../../hooks/useLocalMarkdownImages";
import { useNativeMenuActions } from "../../hooks/useNativeMenuActions";
import { useDocumentPreview } from "../../hooks/useDocumentPreview";
import { useMobileViewport } from "../../hooks/useEdgeDrawer";
import { DocumentPreviewControls } from "../../components/DocumentPreviewControls";
import { MarkdownSplitPreview } from "../../components/MarkdownSplitPreview";
import { localFileInfoTimes } from "../../lib/local-files/file-info-times";
import { DocumentTitleField } from "../../components/DocumentTitleField";
import { createPortal } from "react-dom";
import { DocumentNavigationWorkspace } from "../../components/DocumentNavigationWorkspace";
import { SourceNavigationDocument, type SourceEditRange } from "../../lib/markdown-source-navigation";
import { remapLocalFileBookmarks } from "../../lib/local-files/bookmark-positions";
import { useMarkdownViewPosition } from "../../hooks/useMarkdownViewPosition";
import { prepareLocalMarkdownView } from "../../lib/local-files/markdown-view-switch";
import { DocumentImageLibraryContext, DocumentResourceContext } from "../../components/DocumentResourceContext";
import { handoffReadingAnchor, type VirtualReadingHandle } from "../../lib/readonly-rendering";
import type { Editor } from "@tiptap/core";
import type { LocalRenderedFlush } from "../../components/LocalMarkdownWorkspace";
import { EditorTitleMore } from "../../components/EditorTitleMore";
import { EditorFoldIconContext } from "../../components/EditorFoldIconContext";
import { readWorkbenchEditorSettings, saveWorkbenchEditorSettings, readWorkbenchFileLanguage, saveWorkbenchFileLanguage, readWorkbenchFileView, saveWorkbenchFileView, useWorkbenchEditorSettings } from "./editor-settings";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";
import { FileBrowserMarkdownMode } from "../../components/FileBrowserMarkdownMode";
import { FileBrowserFileDetails } from "../../components/FileBrowserFileDetails";
import type { BrowserDirectoryProvider } from "../../lib/local-files/browser-contract";
import { registerCloseRequest, type CloseComparison, type WorkbenchCloseAction, type WorkbenchCloseDecision, type WorkbenchCloseRef, type WorkbenchCloseRequest, type WorkbenchCloseStatus, type WorkbenchDiscardPlan } from "./native-lifecycle";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { EditorState } from "@codemirror/state";
import { selectAll as selectCodeMirrorDocument } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { DocumentSourceSurface } from "../../components/DocumentSourceSurface";
import { DocumentTitleBar, DocumentAccessToggle } from "../../components/DocumentChrome";
import { DocumentActiveBoundary } from "../../components/RetainedDocument";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { TextDiffView } from "../../components/TextDiffView";
import { AUTO_DOCUMENT_LANGUAGE, DOCUMENT_LANGUAGE_OPTIONS, documentHasPreview, documentLanguageCommand, documentLanguageViewOptions, documentLanguageFromFilename } from "../../lib/document-language";
import type { SourceEditorHandle } from "../../lib/source-editor-handle";
import type { BrowserFileOpen } from "../../lib/local-files/browser-contract";
import type { FileDecodeMode, LocalFileSnapshot } from "../../lib/local-files/file-model";
import { FileEncodingDialog, encodingName } from "./FileEncodingDialog";
import type { LocalSourceHost } from "../../lib/local-files/source-host";
import { saveLocalSource } from "../../lib/local-files/source-save";
import { checkpointLocalSource } from "../../lib/local-files/source-checkpoint";
import { useEditorDraftCheckpoint } from "./useEditorDraftCheckpoint";
import { exportLocalSource } from "../../lib/local-files/source-download";
import type { LocalDraftPosition, LocalFileDraft } from "../../lib/local-files/recovery";
import "../../styles/local-files.css";

const MarkdownWorkspace = lazy(() => import("../../components/LocalMarkdownWorkspace").then(module => ({ default: module.LocalMarkdownWorkspace })));
const SourceDocumentPreview = lazy(() => import("../../components/SourceDocumentPreview").then(module => ({ default: module.SourceDocumentPreview })));
const batchDiskConflict = "磁盘版本已变化，请逐项处理或保留草稿。";

function matchesDraftBase(draft: LocalFileDraft, identity: string, disk: LocalFileSnapshot) {
  return draft.identity === identity && draft.baseRevision === disk.revision
    && draft.baseSource === disk.source && (draft.encoding ?? "utf-8") === (disk.encoding ?? "utf-8") && draft.bom === disk.bom && draft.lineEnding === disk.lineEnding;
}

export function WorkbenchSourceView({ file, host: sourceHost, provider, settings, preferences = settings, onClose, closeRequest, onNavigate, headerActions, previous = false, next = false, active = true, tabSelected = active, closingTabs = false, closeLabel = "返回文件浏览", onCloseCancelled, onDirtyChange, navigationRequest, beforeCloseActions, secondaryActions, onCreateDocument, untitled = false, initialReadonly = !file.libraryDocumentId, documentPath, persistDocument = Boolean(file.libraryDocumentId), onFollowFile, linkRequest, onLinkHistory, linkHistory, linkOrigin, relocation, relocationReply, diskChanges, diskChangeId, diskChangePending = false, closingReview = false, replacementPending = false, restoreDraftOnOpen = false, initialDraftPosition, titleProperties, onInspectProperties, gitStatus, gitLineBlame }: {
  tabSelected?: boolean;
  closingTabs?: boolean;
  closingReview?: boolean;
  diskChangePending?: boolean;
  replacementPending?: boolean;
  restoreDraftOnOpen?: boolean;
  initialDraftPosition?: LocalDraftPosition;
  titleProperties?: import("../../components/DocumentTitlePreview").DocumentTitleProperties;
  onInspectProperties?: (id: string, info: import("../../components/DocumentInfoCard").DocumentInfoCardProps) => void;
  diskChanges?: DiskChanges;
  diskChangeId?: string;
  relocation?: WorkbenchRelocationRequest;
  relocationReply?: WorkbenchEditorPort["relocationReply"];
  linkOrigin?: { rootId: string; node: string; read: LocalSourceHost["read"] };
  onFollowFile?: (target: LocalMarkdownLink & { sameFile: boolean; rootId: string }, origin: LinkViewPosition, leave: (next: () => void) => void) => Promise<void>;
  linkRequest?: LinkRequest;
  onLinkHistory?: (direction: -1 | 1, origin: LinkViewPosition, leave: (next: () => void) => void) => void;
  linkHistory?: { back: boolean; forward: boolean };
  beforeCloseActions?: ReactNode;
  secondaryActions?: ReactNode;
  onCreateDocument?: () => void;
  untitled?: boolean; initialReadonly?: boolean; documentPath?: string; persistDocument?: boolean;
  navigationRequest?: number;
  active?: boolean; closeLabel?: string; onCloseCancelled?: () => void; onDirtyChange?: (dirty: boolean) => void;
  settings: BrowserSettingsStore;
  preferences?: BrowserSettingsStore;
  headerActions?: ReactNode;
  gitStatus?: ReactNode;
  gitLineBlame?: LineBlamePort;
  file: BrowserFileOpen & { relocatedFrom?: string; libraryDocumentId?: string }; host: BufferSourceHost; provider: BrowserDirectoryProvider; onClose: (decision?: WorkbenchCloseDecision) => void;
  closeRequest: WorkbenchCloseRef;
  onNavigate?: (direction: -1 | 1) => void; previous?: boolean; next?: boolean;
}) {
  const libraryId = file.libraryDocumentId;
  const library = Boolean(libraryId);
  const host: BufferSourceHost = useMemo(() => libraryId ? createLibrarySource(libraryId, sourceHost) : sourceHost, [libraryId, sourceHost]);
  const libraryEdited = useRef(false);
  const savedLabel = library ? "已自动保存到 Cross 文档库" : untitled ? "空白文档，尚未选择保存位置" : "保存到原文件；不参与数据库备份";
  const typography = useWorkbenchTypography(preferences);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const editorSettings = useWorkbenchEditorSettings(preferences);
  const updateEditorSettings = async (patch: Parameters<typeof saveWorkbenchEditorSettings>[2]) => {
    saveWorkbenchEditorSettings(preferences, readWorkbenchEditorSettings(preferences), patch);
  };
  const identity = `${file.rootId}:${file.node.id}`;
  const autosaveMode = fileAutosaveMode(editorSettings, isRemoteRoot(file.rootId) || Boolean(file.remoteHost), untitled, library);
  const automaticDrafts = library || untitled || editorSettings.automatic_drafts;
  const schedule = useMemo(() => new FileSaveSchedule(identity), [identity]);
  const initialView = useMemo(() => readWorkbenchFileView(settings, identity), [settings, identity]);
  const supportsEncoding = Boolean(host.canChooseEncoding?.(file.rootId));
  const decoding = useRef<FileDecodeMode | undefined>(supportsEncoding ? initialView.encoding ?? "auto" : undefined);
  const [choosingEncoding, setChoosingEncoding] = useState(false);
  const [source, setSource] = useState(""), sourceRef = useRef("");
  const [languageOverride, setLanguageOverride] = useState(() => readWorkbenchFileLanguage(settings, identity));
  const renderedSession = useRef(identity);
  const detectedLanguage = documentLanguageFromFilename(file.node.name, source);
  const language = library ? "markdown" : languageOverride ?? detectedLanguage;
  const markdown = language === "markdown";
  const previewAvailable = documentHasPreview(language);
  const diagramFormat = language === "flow" ? "Flow" : "Mermaid";
  const startsRendered = markdown && !file.location && initialView.rendered !== false;
  const [renderRequested, setRenderMarkdown] = useState(startsRendered);
  const renderMarkdown = markdown && renderRequested;
  const [diagramPreview, setDiagramPreview] = useState(!markdown && previewAvailable && !file.location && initialView.rendered === true);
  const showDiagram = !markdown && previewAvailable && diagramPreview;
  const showSource = !renderMarkdown && !showDiagram;
  const split = useDocumentPreview();
  const mobile = useMobileViewport();
  const splitAvailable = previewAvailable && !mobile && showSource;
  const splitVisible = active && splitAvailable && split.preview;
  const [renderMounted, setRenderMounted] = useState(startsRendered);
  const [sourceMounted, setSourceMounted] = useState(!startsRendered);
  useLayoutEffect(() => {
    if (!markdown && renderRequested) {
      setRenderMarkdown(false);
      setSourceMounted(true);
    }
  }, [markdown, renderRequested]);
  const previewRoot = useRef<HTMLElement>(null);
  const [readonlyFeedback, setReadonlyFeedback] = useState(false);
  const readonlyFeedbackTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(readonlyFeedbackTimer.current), []);
  const position = useMarkdownViewPosition(`workbench:${identity}`, !renderMarkdown, false, previewRoot, `local-file:workbench:${identity}`);
  const { area: handle, onSourceReady } = position;
  const positionRef = useRef(position); positionRef.current = position;
  const session = useRef<EditorState | null>(null);
  const reloadPosition = useRef<LinkViewPosition>();
  const parkedScroll = useRef<{ rendered?: { top: number; left: number }; source?: { top: number; left: number } }>({});
  const renderedScroller = useCallback(() => previewRoot.current?.querySelector<HTMLElement>(".workbench-rendered-session .note-editor-scroll"), []);
  const renderedEditor = useRef<Editor | null>(null);
  const virtualReader = useRef<VirtualReadingHandle | null>(null);
  const readonlyCurrent = useRef(true);
  const activeCurrent = useRef(active); activeCurrent.current = active;
  const renderedFlush = useRef<LocalRenderedFlush | null>(null);
  const [renderPending, setRenderPending] = useState(false);
  const [renderEpoch, setRenderEpoch] = useState(0);
  const resourceNode = linkOrigin?.node ?? (persistDocument ? undefined : file.node.id);
  const resolveResource = useLocalMarkdownImages(provider, linkOrigin?.rootId ?? file.rootId, active && markdown && (renderMarkdown || splitVisible) ? resourceNode : undefined, renderEpoch);
  const renderMode = useRef(renderMarkdown); renderMode.current = renderMarkdown;
  const registerRenderedFlush = useCallback((value: LocalRenderedFlush | null) => { renderedFlush.current = value; }, []);
  const restoreReloadPosition = useCallback(() => {
    const saved = reloadPosition.current;
    if (!saved || !activeCurrent.current || saved.rendered !== renderMode.current) return;
    const rendered = renderedEditor.current;
    const source = handle.current;
    if (saved.rendered && virtualReader.current) {
      reloadPosition.current = undefined;
      virtualReader.current.reveal(saved.anchor?.position ?? saved.from, saved.anchor?.offset);
      return;
    }
    if (saved.rendered ? !rendered || rendered.isDestroyed : !source) return;
    reloadPosition.current = undefined;
    if (saved.rendered && rendered) {
      const end = rendered.state.doc.content.size;
      setNavigationSelection(rendered, { from: Math.max(1, Math.min(saved.from, end)), to: Math.max(1, Math.min(saved.to, end)) });
      renderedScroller()?.scrollTo({ top: saved.top, left: saved.left });
    } else if (source) {
      source.setSelectionRange(Math.min(saved.from, source.value.length), Math.min(saved.to, source.value.length));
      const view = source.view;
      const offset = { top: saved.top, left: saved.left };
      view.scrollDOM.scrollTo(offset);
      view.requestMeasure({
        read: () => view.scrollDOM,
        write: scroll => {
          // CodeMirror can adjust the initial scroll anchor after measuring new lines.
          queueMicrotask(() => {
            if (handle.current?.view === view && activeCurrent.current && !renderMode.current) scroll.scrollTo(offset);
          });
        },
      });
    }
  }, [handle, renderedScroller]);
  const bindVirtualReader = useCallback((reader: VirtualReadingHandle | null) => {
    virtualReader.current = reader;
    if (reader && reloadPosition.current) requestAnimationFrame(restoreReloadPosition);
  }, [restoreReloadPosition]);
  useEffect(() => {
    if (!active || !reloadPosition.current) return;
    const frame = requestAnimationFrame(restoreReloadPosition);
    return () => cancelAnimationFrame(frame);
  }, [active, renderEpoch, restoreReloadPosition]);
  const bindRendered = useCallback((editor: Editor | null) => {
    renderedEditor.current = editor; positionRef.current.onRenderedReady(editor);
    if (editor && reloadPosition.current) requestAnimationFrame(restoreReloadPosition);
    if (editor && activeCurrent.current && renderMode.current && !document.querySelector("dialog[open]")) {
      if (readonlyCurrent.current) editor.view.dom.focus({ preventScroll: true });
      else requestAnimationFrame(() => { if (activeCurrent.current && renderMode.current && renderedEditor.current === editor && !editor.isDestroyed && !document.querySelector("dialog[open]")) editor.view.focus(); });
    }
  }, [restoreReloadPosition]);
  const capturePosition = useCallback((): LinkViewPosition => {
    if (renderMode.current) {
      const selection = renderedEditor.current?.state.selection;
      const anchor = virtualReader.current?.capture();
      const scroll = renderedScroller();
      const offset = scroll?.isConnected ? { top: scroll.scrollTop, left: scroll.scrollLeft } : parkedScroll.current.rendered;
      return { rendered: true, from: selection?.from ?? anchor?.position ?? 0, to: selection?.to ?? anchor?.position ?? 0, top: offset?.top ?? 0, left: offset?.left ?? 0, anchor };
    }
    const editor = handle.current;
    const selection = editor?.view.state.selection.main;
    const scroll = editor?.view.scrollDOM;
    const offset = scroll?.getClientRects().length ? { top: scroll.scrollTop, left: scroll.scrollLeft } : parkedScroll.current.source;
    return { rendered: false, from: selection?.anchor ?? 0, to: selection?.head ?? 0, top: offset?.top ?? 0, left: offset?.left ?? 0 };
  }, [handle, renderedScroller]);
  useEffect(() => {
    const root = previewRoot.current;
    if (!root || !active) return;
    const selectAll = (event: Event) => {
      if (!(event.target instanceof HTMLElement)) return;
      const target = event.target;
      const source = target.closest<HTMLElement>(".cm-content");
      const view = source ? EditorView.findFromDOM(source) : null;
      if (view) {
        view.focus();
        selectCodeMirrorDocument(view);
      } else if (renderMode.current) {
        const editor = renderedEditor.current;
        if (!editor || editor.isDestroyed || !editor.view.dom.contains(target)) return;
        editor.view.focus();
        editor.commands.selectAll();
        if (!editor.isEditable) root.ownerDocument.getSelection()?.selectAllChildren(editor.view.dom);
      }
    };
    root.addEventListener(SELECT_FOCUSED_CONTENT_EVENT, selectAll);
    return () => root.removeEventListener(SELECT_FOCUSED_CONTENT_EVENT, selectAll);
  }, [active]);
  const current = useCallback(() => { renderedFlush.current?.flush(); return sourceRef.current; }, []);
  const changePreviewMode = (value: boolean) => {
    if (value === renderMode.current) return;
    try {
      prepareLocalMarkdownView({
        rendered: value, readSource: current, position,
        readRenderedSelection: () => renderedEditor.current?.state.selection.from ?? virtualReader.current?.capture().position,
        prepareSource: text => {
          const editor = handle.current;
          if (editor && editor.value !== text) editor.insertIsolated(0, editor.view.state.doc.length, text);
        },
        persist: () => saveWorkbenchFileView(settings, identity, { rendered: value }),
      });
      if (value) setRenderMounted(true); else setSourceMounted(true);
      renderMode.current = value;
      setRenderMarkdown(value);
    } catch (cause) { setError(String(cause)); }
  };
  const changeDiagramPreview = (value: boolean) => {
    try {
      saveWorkbenchFileView(settings, identity, { rendered: value });
      setDiagramPreview(value);
    } catch (cause) { setError(String(cause)); }
  };
  const [lineBookmarks, setLineBookmarks] = useState<{ id: string; position: number; label: string; preview: string }[]>(() => {
    try { const value: unknown = JSON.parse(settings.getItem(`bookmarks:${identity}`) ?? "[]"); return Array.isArray(value) ? value.filter(item => item && typeof item.id === "string" && Number.isSafeInteger(item.position) && item.position >= 0 && typeof item.label === "string" && typeof item.preview === "string") : []; } catch { return []; }
  });
  const sourceNavigation = useMemo(() => new SourceNavigationDocument(source, [], { sourceLanguage: language }), [source, language]);
  const sourceProjection = useRef("");
  if (!renderMarkdown || !sourceMounted) sourceProjection.current = source;
  const [base, setBase] = useState<LocalFileSnapshot | null>(null), baseRef = useRef<LocalFileSnapshot | null>(null);
  const [preferredReadonly, setReadonlyState] = useState(initialView.readonly ?? initialReadonly), [loading, setLoading] = useState(true);
  const accessRoot = linkOrigin?.rootId ?? file.rootId;
  const accessNode = linkOrigin?.node ?? file.node.id;
  const accessLocked = useSyncExternalStore(subscribeLocalFileAccess, () => Boolean(file.remoteReadOnly) || isLocalFileReadOnly(accessRoot, accessNode));
  const readonly = preferredReadonly || accessLocked || diskChangePending || replacementPending;
  const setReadonly = useCallback((value: boolean | ((previous: boolean) => boolean)) => {
    const next = typeof value === "function" ? value(preferredReadonly) : value;
    try { saveWorkbenchFileView(settings, identity, { readonly: next }); readonlyCurrent.current = next; setReadonlyState(next); }
    catch (cause) { setError(`无法保存只读状态：${String(cause)}`); }
  }, [settings, identity, preferredReadonly]);
  const [draftAvailable, setDraftAvailable] = useState(true);
  const [candidate, setCandidate] = useState<LocalFileDraft | null>(null);
  // Remembered editable preference must not unlock typing before a pending draft
  // is restored, discarded, or confirmed unavailable.
  const awaitingDraftGate = Boolean(candidate) || !draftAvailable;
  readonlyCurrent.current = readonly || Boolean(relocation) || awaitingDraftGate;
  const previousReadonly = useRef(readonly);
  useEffect(() => {
    const unlocked = previousReadonly.current && !readonly;
    previousReadonly.current = readonly;
    if (!unlocked || !active) return;
    const frame = requestAnimationFrame(() => {
      if (readonlyCurrent.current || !activeCurrent.current || document.querySelector("dialog[open], [role=dialog]")) return;
      if (renderMode.current) {
        const editor = renderedEditor.current;
        if (editor && !editor.isDestroyed && editor.isEditable) editor.view.focus();
      } else if (handle.current?.view.dom.getClientRects().length) handle.current.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [readonly, active, handle]);

  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  useEffect(() => {
    const failed = (event: Event) => { if (activeCurrent.current) setError(String((event as CustomEvent<string>).detail)); };
    window.addEventListener(TOOLBAR_PREFERENCES_ERROR, failed);
    return () => window.removeEventListener(TOOLBAR_PREFERENCES_ERROR, failed);
  }, []);
  const [saving, setSaving] = useState(false), busy = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const reading = useRef(false);
  const loadedFile = useRef<{ identity: string; host: LocalSourceHost }>();
  const movePosition = useRef<LinkViewPosition>();
  const acknowledgedRelocation = useRef<number>();
  const [diskNoticeTarget, setDiskNoticeTarget] = useState<HTMLDivElement | null>(null);
  const [diskStatusTarget, setDiskStatusTarget] = useState<HTMLSpanElement | null>(null);
  const [diskResolutionRequest, setDiskResolutionRequest] = useState(0);
  const diskNoticeSlot = active && !diskChanges ? <div className="disk-change-slot" ref={setDiskNoticeTarget} /> : null;
  const [diskIssue, setDiskIssue] = useState("");
  const changeId = diskChangeId ?? identity;
  const [leave, setLeave] = useState<"close" | "reload" | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [draftComparison, setDraftComparison] = useState<{ draft: LocalFileDraft; disk: LocalFileSnapshot }>();
  const comparingDraft = draftComparison?.draft === candidate ? draftComparison : undefined;
  const draftConflicts = Boolean(candidate && base && !matchesDraftBase(candidate, identity, base));
  const dirty = Boolean(base && (renderPending || hasUnsavedSource(untitled, source, base.source)));
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  const change = useCallback((text: string, range?: SourceEditRange, edit = true) => {
    const before = sourceRef.current;
    if (!edit) {
      schedule.reset();
      libraryEdited.current = false;
    } else if (before !== text) {
      if (library) libraryEdited.current = true;
      if (autosaveMode !== "off") schedule.input(true);
    }
    setLineBookmarks(items => remapLocalFileBookmarks(items, before, text, (item, mapOffset) => ({ ...item, position: mapOffset(item.position) }), range));
    sourceRef.current = text; setSource(text);
  }, [autosaveMode, library, schedule]);
  useEffect(() => {
    try { settings.setItem(`bookmarks:${identity}`, JSON.stringify(lineBookmarks)); }
    catch { setNotice("书签未能保存到本机，请检查存储空间。 "); }
  }, [identity, lineBookmarks, settings]);
  const renderedPending = () => {
    if (autosaveMode !== "off") schedule.input(false);
    setRenderPending(true);
  };
  const renderedChange = (text: string) => { change(text); setRenderPending(false); };
  const applyBase = (snapshot: LocalFileSnapshot) => { baseRef.current = snapshot; setBase(snapshot); };
  const resetSource = useCallback((snapshot: LocalFileSnapshot) => {
    sourceRef.current = snapshot.source;
    sourceProjection.current = snapshot.source;
    setSource(snapshot.source);
    session.current = null;
    setRenderEpoch(value => value + 1);
    setRenderPending(false);
  }, []);
  const checkpoint = useCallback(() => {
    if (candidate || !draftAvailable) {
      return Promise.reject(new Error(candidate ? "请先处理已有恢复草稿。" : "恢复草稿不可用，无法写入新的草稿。"));
    }
    return checkpointLocalSource({
      identity, drafts: host.drafts, retainClean: persistDocument,
      read: () => ({ source: current(), base: baseRef.current }),
      isSaving: () => busy.current,
      capturePosition: () => reloadPosition.current ?? capturePosition(),
    });
  }, [candidate, capturePosition, current, draftAvailable, host, identity, persistDocument]);
  const [previewDiskChanges] = useState(() => new DiskChanges());
  const changeStore = diskChanges ?? previewDiskChanges;
  const hasDiskChanges = useSyncExternalStore(changeStore.subscribe, () => Boolean(diskChanges && changeStore.snapshot().length));
  const diskAlert = active && hasDiskChanges ? <span className="disk-change-status-slot" ref={setDiskStatusTarget} /> : undefined;
  const encodingControl = supportsEncoding && editorSettings.editor_show_status_bar && base && !loading
    ? <button type="button" className="workbench-encoding" aria-label="文件编码" title={`文件编码 · ${encodingName(base.encoding)}${base.bom ? " BOM" : ""} · ${base.lineEnding.toUpperCase()}`}
        onClick={() => setChoosingEncoding(true)}>{encodingName(base.encoding)}</button>
    : null;
  const statusActions = active ? encodingControl ? <>{encodingControl}{gitStatus}</> : gitStatus : undefined;
  const blameBlocked = diskChangePending ? "Reload the disk version before checking attribution."
    : dirty || saving ? "Save the file before checking attribution."
    : candidate || relocation || replacementPending ? "Finish the pending file operation before checking attribution."
    : base?.encoding && base.encoding !== "utf-8" ? "Line attribution requires UTF-8 text."
    : base?.lineEnding === "cr" || base?.lineEnding === "mixed" ? "Line attribution requires LF or CRLF line endings."
    : undefined;
  const markRevision = base?.revision;
  const readMarks = gitLineBlame?.marks;
  const loadMarks = useCallback(() => readMarks!(markRevision!), [readMarks, markRevision]);
  const lineMarks = useGitQuery(active && showSource && !blameBlocked && markRevision && readMarks ? loadMarks : null)?.value;
  const jumpToChange = (direction: number) => {
    const editor = handle.current;
    if (!editor || !lineMarks?.length) return;
    const { doc, selection } = editor.view.state;
    const line = doc.lineAt(selection.main.head).number;
    const previous = [...lineMarks].reverse();
    const next = direction > 0 ? lineMarks.find(mark => mark.start > line) ?? lineMarks[0]
      : previous.find(mark => mark.start < line) ?? previous[0];
    editor.revealOffset(doc.line(Math.min(next.start, doc.lines)).from);
    editor.focus();
  };
  const sourceStatusActions = active && showSource && base && gitLineBlame ? <>{statusActions}
    {!!lineMarks?.length && <>
      <button type="button" className="btn-icon" title="Previous Git Change" aria-label="Previous Git Change" onClick={() => jumpToChange(-1)}><ToolbarIcon name="arrowUp" /></button>
      <button type="button" className="btn-icon" title="Next Git Change" aria-label="Next Git Change" onClick={() => jumpToChange(1)}><ToolbarIcon name="arrowDown" /></button>
    </>}
    <GitLineBlame key={`${identity}:${base.revision}:${blameBlocked ?? ""}`} port={gitLineBlame} revision={base.revision} blocked={blameBlocked} line={() => {
      const state = handle.current?.view.state;
      if (!state || !state.doc.length) return null;
      const line = state.doc.lineAt(state.selection.main.head);
      return line.from === state.doc.length ? null : line.number;
    }} /></> : statusActions;
  const read = useCallback(async (discardEdits = false) => {
    if (reading.current || busy.current) return false;
    reading.current = true;
    const anchor = virtualReader.current?.capture();
    if (!discardEdits) setLoading(true);
    setError("");
    try {
      const baseline = baseRef.current;
      const buffered = discardEdits ? current() : undefined;
      const snapshot = await host.read(file.rootId, file.node.id, decoding.current);
      let draft: LocalFileDraft | null = null;
      if (discardEdits) {
        const verify = () => {
          if (!mounted.current || baseRef.current !== baseline || current() !== buffered) {
            throw new Error("编辑内容已变化，请重新确认后再放弃修改。");
          }
        };
        verify();
        await host.drafts.remove(identity);
        verify();
        setDraftAvailable(true);
      } else {
        try { draft = await host.drafts.read(identity); setDraftAvailable(true); }
        catch (cause) { setDraftAvailable(false); setNotice(`恢复草稿不可用，暂时只读：${String(cause)}`); }
      }
      setCandidate(draft?.source !== snapshot.source ? draft : null);
      if (anchor) handoffReadingAnchor(`local-file:workbench:${identity}`, anchor);
      resetSource(snapshot);
      baseRef.current = snapshot;
      setBase(snapshot);
      changeStore.clear(changeId); setDiskIssue(""); setReadonlyState(readWorkbenchFileView(settings, identity).readonly ?? initialReadonly);
      return true;
    } catch (cause) {
      setError(discardEdits ? `未能放弃修改并重新载入，当前修改已保留。${String(cause)}` : String(cause));
      return false;
    }
    finally { reading.current = false; if (!discardEdits) setLoading(false); }
  }, [file.rootId, file.node.id, host, identity, initialReadonly, settings, changeStore, changeId, resetSource, current]);
  useEffect(() => {
    let live = true;
    if (loadedFile.current?.identity === identity && loadedFile.current.host === host) return;
    if (file.relocatedFrom && loadedFile.current?.identity === file.relocatedFrom && loadedFile.current.host === host && baseRef.current) {
      loadedFile.current = { identity, host };
      const saved = movePosition.current;
      movePosition.current = undefined;
      if (!saved) return;
      const frame = requestAnimationFrame(() => {
        if (saved.rendered) {
          const reader = virtualReader.current;
          if (reader) {
            reader.reveal(saved.anchor?.position ?? saved.from, saved.anchor?.offset);
            return;
          }
          const editor = renderedEditor.current;
          if (editor && !editor.isDestroyed) setNavigationSelection(editor, { from: saved.from, to: saved.to });
          renderedScroller()?.scrollTo({ top: saved.top, left: saved.left });
        } else {
          handle.current?.setSelectionRange(saved.from, saved.to);
          handle.current?.view.scrollDOM.scrollTo({ top: saved.top, left: saved.left });
        }
      });
      return () => cancelAnimationFrame(frame);
    }
    void host.read(file.rootId, file.node.id, decoding.current).then(async snapshot => {
      const recovery = await host.drafts.read(identity).then(draft => ({ draft, issue: "" })).catch(cause => ({ draft: null, issue: String(cause) }));
      if (!live) return;
      const draft = recovery.draft?.source !== snapshot.source ? recovery.draft : null;
      const resume = restoreDraftOnOpen && draft && typeof draft.source === "string" && matchesDraftBase(draft, identity, snapshot);
      const text = resume ? draft.source : snapshot.source;
      const savedPosition = resume ? draft.position : restoreDraftOnOpen ? initialDraftPosition : undefined;
      if (savedPosition?.rendered === renderMode.current
        && [savedPosition.from, savedPosition.to, savedPosition.top, savedPosition.left].every(value => Number.isFinite(value) && value >= 0)
        && Number.isInteger(savedPosition.from) && Number.isInteger(savedPosition.to)) {
        reloadPosition.current = savedPosition;
      }
      loadedFile.current = { identity, host };
      setDraftAvailable(!recovery.issue);
      if (recovery.issue) setNotice(`恢复草稿不可用，暂时只读：${recovery.issue}`);
      sourceRef.current = text; sourceProjection.current = text; setSource(text);
      baseRef.current = snapshot; setBase(snapshot); setCandidate(resume ? null : draft); setLoading(false);
    }).catch(cause => { if (live) { setError(String(cause)); setLoading(false); } });
    return () => { live = false; };
  }, [host, identity, file.rootId, file.node.id, file.relocatedFrom, handle, renderedScroller, restoreDraftOnOpen, initialDraftPosition]);
  useEffect(() => {
    if (!relocation || !relocationReply || acknowledgedRelocation.current === relocation.token) return;
    let live = true;
    const respond = async () => {
      let revision: string | undefined;
      let reason: string | undefined;
      try {
        const baseline = baseRef.current;
        if (diskChangePending || changeStore.snapshot().some(change => change.id === changeId) || changeStore.conflict()?.id === changeId) {
          throw new Error("磁盘版本已变化，请先处理后再重命名或移动。");
        }
        if (!baseline || loading || busy.current || reading.current || candidate || !draftAvailable || leave || replacementPending ||
            handle.current?.view.composing || renderedEditor.current?.view.composing ||
            document.querySelector("dialog[open]:not(.file-browser-queue-dialog), [role=dialog]:not(.file-browser-queue-dialog)")) {
          throw new Error("请先处理恢复草稿或完成当前编辑操作，再重命名或移动。");
        }
        if ((handle.current && !handle.current.view.state.readOnly) || renderedEditor.current?.isEditable) {
          throw new Error("无法暂停标签写入，请稍后重试。");
        }
        const text = current();
        const draft = await host.drafts.read(identity);
        if (draft && !matchesDraftBase(draft, identity, baseline)) throw new Error("请先处理原文件的恢复草稿。");
        const target = `${relocation.targetRootId ?? file.rootId}:${relocation.targetNode}`;
        if (await host.drafts.read(target)) throw new Error("新路径已有恢复草稿，请先处理。");
        if (!live) return;
        const saved = capturePosition();
        if (text !== baseline.source) {
          // Keep the old key valid until the native journal confirms the move.
          await host.drafts.write({
            identity, renameTarget: target, source: text, baseSource: baseline.source,
            baseRevision: baseline.revision, encoding: baseline.encoding, bom: baseline.bom, lineEnding: baseline.lineEnding,
            savedAt: Date.now(), position: saved,
          });
        } else if (draft) {
          throw new Error("请先处理原文件的恢复草稿。");
        }
        if (!live) return;
        if (baseRef.current !== baseline || current() !== text || busy.current || reading.current) {
          throw new Error("编辑或磁盘版本已发生变化，请重新移动。");
        }
        movePosition.current = saved;
        revision = baseline.revision;
      } catch (cause) { reason = String(cause); }
      if (!live) return;
      acknowledgedRelocation.current = relocation.token;
      await relocationReply(relocation.token, revision, reason);
    };
    // Wait until the retained source and rendered surfaces have applied their
    // readonly effects. A backend lease already blocks writes to both paths.
    queueMicrotask(() => { if (live) void respond().catch(cause => { if (live) setError(String(cause)); }); });
    return () => { live = false; };
  }, [relocation, relocationReply, loading, candidate, draftAvailable, leave, changeStore, changeId, diskChangePending, replacementPending, host, identity, file.node.id, file.rootId, current, capturePosition, handle]);
  useDiskChange({
    store: changeStore,
    id: changeId,
    name: file.node.name,
    path: documentPath ?? diskChangeId ?? file.node.id,
    active,
    dirty,
    enabled: !library && (active || Boolean(diskChanges)) && !relocation && !untitled && !loading && Boolean(base) && !candidate && !leave,
    baseline: () => baseRef.current,
    canCheck: () => mounted.current && !busy.current && !reading.current && !handle.current?.view.composing && !renderedEditor.current?.view.composing,
    stat: host.stat?.bind(host, file.rootId, file.node.id),
    watch: host.watch && {
      key: JSON.stringify([file.rootId, file.node.id, documentPath]),
      subscribe: (signal, notify) => host.watch!(file.rootId, file.node.id, signal, notify),
    },
    read: () => host.read(file.rootId, file.node.id, decoding.current),
    readCurrent: current,
    saveCopy: () => { void copy(); },
    canDiscard: true,
    apply(next, baseline) {
      if (next.source !== baseline.source) {
        const position = capturePosition();
        if (position.anchor) handoffReadingAnchor(`local-file:workbench:${identity}`, position.anchor);
        else reloadPosition.current = position;
        session.current = null;
        setRenderEpoch(value => value + 1);
      }
      baseRef.current = next; setBase(next);
      sourceProjection.current = next.source; change(next.source, undefined, false);
      setRenderPending(false); setDiskIssue("");
      if (persistDocument) {
        void host.drafts.write({ identity, source: next.source, baseSource: next.source, baseRevision: next.revision, encoding: next.encoding, bom: next.bom, lineEnding: next.lineEnding, savedAt: Date.now() })
          .catch(cause => { if (mounted.current) setNotice(`本机编辑记录更新失败：${String(cause)}`); });
      }
    },
    onRead() { setDiskIssue(""); },
    onError(cause) { if (active) setDiskIssue(`暂时无法重新读取磁盘文件，当前内容已保留。${String(cause)}`); },
  });
  const composing = useRef(false);
  const canFlushEditor = useCallback(() => !composing.current && !busy.current && !reading.current &&
    !handle.current?.view.composing && !renderedEditor.current?.view.composing, [handle]);
  // A failed disk write pauses autosave, but must not disable independent
  // recovery storage while the user is reading the error dialog.
  useEditorDraftCheckpoint({
    identity, base, source, dirty, delay: untitled ? 150 : 500,
    blocked: library || (!automaticDrafts && dirty) || loading || !draftAvailable || saving || discarding || Boolean(candidate || leave || relocation),
    canFlush: canFlushEditor, checkpoint, onError: setError,
  });
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (busy.current || renderedFlush.current?.pending() || (baseRef.current && sourceRef.current !== baseRef.current.source)) {
        event.preventDefault(); event.returnValue = "";
        if (automaticDrafts && !busy.current && !relocation) void checkpoint().catch(() => {});
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [automaticDrafts, current, checkpoint, relocation]);
  const pendingClose = useRef<{ finish: (decision: WorkbenchCloseDecision) => void; allowDiscard: boolean } | null>(null);
  const finishClose = useCallback((decision: WorkbenchCloseDecision = "keep") => {
    const pending = pendingClose.current;
    pendingClose.current = null;
    pending?.finish(decision);
  }, []);
  const cancelLeave = () => {
    if (discarding || busy.current) return;
    pendingClose.current = null; setLeave(null); setError(""); setNotice(""); onCloseCancelled?.();
  };
  const save = useCallback(async (batchFailure?: (message: string) => void, target?: BufferTarget, reviewed?: LocalFileSnapshot, automatic = false) => {
    if (isLocalFileReadOnly(accessRoot, accessNode)) { (batchFailure ?? setNotice)("此目录被设置为只读。未保存编辑仍保留。"); return false; }
    const baseline = baseRef.current;
    if (relocation || busy.current || !baseline) return false;
    if (candidate) { (batchFailure ?? setNotice)("请先处理已有恢复草稿，未执行保存。"); return false; }
    let submitted: string;
    try { submitted = current(); }
    catch (cause) { (batchFailure ?? setError)(String(cause)); return false; }
    const edited = schedule.edited;
    schedule.reset();
    if (automatic && (!edited || loadedFile.current?.identity !== schedule.identity || pendingClose.current ||
        readonlyCurrent.current || changeStore.conflict()?.id === changeId || submitted === baseline.source)) return false;
    const reportConflict = (snapshot: LocalFileSnapshot | null) => {
      if (batchFailure) {
        if (snapshot) changeStore.record({
          id: changeId, name: file.node.name, path: documentPath ?? diskChangeId ?? file.node.id,
          disk: snapshot, dirty: submitted !== baseline.source,
        });
        batchFailure(batchDiskConflict);
        return;
      }
      if (pendingClose.current || leave) {
        pendingClose.current = null;
        setLeave(null);
        onCloseCancelled?.();
      }
      if (mounted.current && changeStore.actions.has(changeId)) {
        changeStore.reportSaveConflict({ id: changeId, name: file.node.name, path: documentPath ?? diskChangeId ?? file.node.id }, snapshot);
      }
    };
    const pendingChange = changeStore.snapshot().find(item => item.id === changeId);
    if (pendingChange && pendingChange.disk.revision !== reviewed?.revision) {
      if (submitted !== baseline.source) reportConflict(pendingChange.disk);
      else {
        changeStore.resume(changeId);
        setDiskResolutionRequest(request => request + 1);
      }
      return false;
    }
    if (!untitled && submitted === baseline.source) return true;
    if (!host.canSaveOriginal(file.rootId)) { (batchFailure ?? setNotice)("目录快照不能保存原文件，请导出副本。"); return false; }
    busy.current = true; setSaving(true); setError("");
    try {
      const result = await saveLocalSource({ saveDestination: library ? "文档库" : undefined, submitted, base: reviewed ?? baseline, currentSource: current,
        write: (text, snapshot) => {
          if (!target) return host.write(file.rootId, file.node.id, text, snapshot);
          if (!untitled || !host.writeNew) throw new Error("此文档无法使用批量首次保存。");
          return host.writeNew(target, text, snapshot);
        },
        committed: saved => { baseRef.current = saved; setBase(saved); changeStore.clear(changeId); changeStore.dismissSaveConflict(changeId); setDiskIssue(""); },
        clearDraft: () => host.drafts.remove(identity),
        keepDraft: (text, saved) => automaticDrafts
          ? host.drafts.write({ identity, source: text, baseSource: saved.source, baseRevision: saved.revision, encoding: saved.encoding, bom: saved.bom, lineEnding: saved.lineEnding, savedAt: Date.now(), position: capturePosition() })
          : host.drafts.remove(identity),
      });
      if (result.recoveryIssue) (batchFailure ?? setError)(result.recoveryIssue);
      else setNotice("");
      return result.clean && !result.recoveryIssue;
    } catch (cause) {
      if (cause instanceof BufferSaveCancelled) return false;
      if (String(cause).includes("STALE_REVISION")) {
        reportConflict(await host.read(file.rootId, file.node.id, decoding.current).catch(() => null));
      } else (batchFailure ?? setError)(String(cause));
      return false;
    } finally { busy.current = false; setSaving(false); }
  }, [accessRoot, accessNode, automaticDrafts, library, capturePosition, current, host, file.rootId, file.node.id, identity, candidate, untitled, relocation, changeStore, schedule, changeId, file.node.name, documentPath, diskChangeId, leave, onCloseCancelled]);
  const canSaveOriginal = host.canSaveOriginal(file.rootId);
  const autosave = useCallback((failure: (message: string) => void) =>
    save(failure, undefined, undefined, true), [save]);
  const { saved: autoSaved, failure: autoFailure, running: autoWrite } = useFileAutosave({
    schedule, mode: autosaveMode, seconds: editorSettings.autosave_seconds, selected: tabSelected,
    dirty, source, pending: renderPending, canFlush: canFlushEditor, save: autosave, baseRef, saving,
    blocked: readonly || !canSaveOriginal || loading || discarding || !draftAvailable ||
      Boolean(candidate || leave || error || relocation || closingReview || closingTabs || diskIssue),
  });
  const autoPaused = autosaveMode !== "off" && dirty && (diskChangePending || diskIssue);
  const autoAlert = autoPaused ? <span role="status" className="workbench-autosave-warning">自动保存已暂停</span>
    : autoFailure ? <button type="button" className="workbench-autosave-warning" title={autoFailure}
      onClick={() => setError(autoFailure)}>自动保存异常</button>
    : autoSaved && !dirty && editorSettings.editor_show_status_bar ? <span className="workbench-autosave-success" role="status">已自动保存</span>
    : null;
  const statusAlert = active && (diskAlert || autoAlert) ? <>{diskAlert}{autoAlert}</> : undefined;
  const { flush: flushLibrary, running: libraryWrite } = useLibraryAutosave({
    enabled: library, edited: libraryEdited, source, pending: renderPending, dirty,
    blocked: loading || saving || Boolean(error || leave || candidate || closingReview || replacementPending),
    canFlush: canFlushEditor, save, checkpoint, onFailure: setError,
  });
  const saveCurrent = library ? flushLibrary : save;
  const requestClose = useCallback<WorkbenchCloseRequest>((afterLeave, allowDiscard = !afterLeave, reason) => {
    const ongoing = library ? libraryWrite.current : autoWrite.current;
    if (ongoing) {
      void ongoing.then(() => closeRequest.current?.(afterLeave, allowDiscard, reason));
      return;
    }
    if (relocation || busy.current || loading || handle.current?.view.composing || renderedEditor.current?.view.composing) {
      setNotice("文件正在加载、编辑或保存，请等待完成后再关闭。"); onCloseCancelled?.(); return;
    }
    const proceed = () => {
      let text: string;
      try {
        text = current();
        if (typeof reason === "object" && reason.prepared()) {
          (afterLeave ?? onClose)("keep");
          return;
        }
      } catch (cause) { setError(String(cause)); onCloseCancelled?.(); return; }
      const next = afterLeave ?? onClose;
      pendingClose.current = {
        finish: afterLeave && allowDiscard ? afterLeave : decision => {
          if (typeof decision === "function") void decision().then(() => next("keep"), cause => setError(String(cause)));
          else next(decision);
        },
        allowDiscard,
      };
      if (library && libraryEdited.current && baseRef.current && text !== baseRef.current.source && !candidate && !error) {
        void flushLibrary().then(clean => {
          try {
            if (clean && current() === baseRef.current?.source) finishClose();
            else setLeave("close");
          } catch (cause) {
            pendingClose.current = null;
            setError(String(cause));
            onCloseCancelled?.();
          }
        });
      } else if (baseRef.current && hasUnsavedSource(untitled, text, baseRef.current.source)) setLeave("close");
      // Use the normal deferred removal path. A cancelled batch must keep the
      // blank tab, while a completed close must not leave a recovery record.
      else if (untitled && baseRef.current && allowDiscard && !candidate && draftAvailable) finishClose("discard");
      else if (candidate || !draftAvailable) finishClose();
      else void checkpoint().then(() => {
        if (baseRef.current && current() !== baseRef.current.source) setLeave("close");
        else finishClose();
      }).catch(cause => { pendingClose.current = null; setError(String(cause)); onCloseCancelled?.(); });
    };
    if (library || reason !== "replace") { proceed(); return; }
    const baseline = baseRef.current;
    if (reading.current || leave || !baseline || handle.current?.view.composing || renderedEditor.current?.view.composing) {
      setNotice("当前文件尚未就绪，请完成手头操作后再替换标签。");
      onCloseCancelled?.();
      return;
    }
    if (untitled) { proceed(); return; }
    reading.current = true;
    void host.read(file.rootId, file.node.id, decoding.current).then(disk => {
      if (baseRef.current !== baseline) throw new Error("原文件版本已变化，请重新操作。");
      if (disk.revision !== baseline.revision) {
        changeStore.record({ id: changeId, name: file.node.name, path: documentPath ?? diskChangeId ?? file.node.id, disk, dirty: current() !== baseline.source });
        changeStore.resume(changeId);
        setDiskResolutionRequest(request => request + 1);
        onCloseCancelled?.();
        return;
      }
      changeStore.clear(changeId);
      changeStore.dismissSaveConflict(changeId);
      proceed();
    }).catch(cause => {
      setNotice(`无法核对当前文件的磁盘版本，已保留标签。${String(cause)}`);
      onCloseCancelled?.();
    }).finally(() => { reading.current = false; });
  }, [candidate, checkpoint, current, draftAvailable, finishClose, library, libraryWrite, autoWrite, closeRequest, flushLibrary, error, onClose, loading, onCloseCancelled, untitled, relocation, leave, handle, host, file.rootId, file.node.id, file.node.name, documentPath, diskChangeId, changeStore, changeId]);
  const planDiscard = useCallback((): WorkbenchDiscardPlan => {
    const baseline = baseRef.current;
    if (!baseline || candidate || loading || relocation) throw new Error("请先处理恢复草稿或等待文件就绪。");
    const text = current();
    const stillCurrent = () => mounted.current && baseRef.current === baseline && current() === text;
    const valid = () => !busy.current && !reading.current && !handle.current?.view.composing
      && !renderedEditor.current?.view.composing && stillCurrent();
    if (!valid()) throw new Error("文件尚未就绪，请稍后重试。");
    if (untitled) return { decision: "discard", valid };
    return { valid, decision: async () => {
      if (!valid()) throw new Error("编辑内容已变化，请重新确认后再放弃修改。");
      busy.current = true;
      setSaving(true);
      try {
        await host.drafts.remove(identity);
        if (!stillCurrent()) throw new Error("编辑内容已变化，请重新确认后再放弃修改。");
        resetSource(baseline);
      } finally {
        busy.current = false;
        setSaving(false);
      }
    } };
  }, [candidate, current, handle, host, identity, loading, relocation, resetSource, untitled]);
  useEffect(() => {
    if (untitled && loading) return;
    const inspect = (): WorkbenchCloseStatus | null => {
      if (!baseRef.current) return null;
      const waiting = loading || busy.current || reading.current || relocation || candidate || leave
        || handle.current?.view.composing || renderedEditor.current?.view.composing;
      if (waiting) return hasUnsavedSource(untitled, sourceRef.current, baseRef.current.source) || renderedFlush.current?.pending() ? "waiting" : null;
      try {
        if (!hasUnsavedSource(untitled, current(), baseRef.current.source)) return null;
      } catch {
        return "waiting";
      }
      if (!draftAvailable) return "waiting";
      if (untitled) return "untitled";
      if (changeStore.snapshot().some(item => item.id === changeId) || changeStore.conflict()?.id === changeId) return "conflict";
      if (isLocalFileReadOnly(accessRoot, accessNode) || !host.canSaveOriginal(file.rootId)) return "readonly";
      return "save";
    };
    const prepare = async (action: WorkbenchCloseAction, target?: BufferTarget) => {
      const status = inspect();
      if (status === "waiting") throw new Error("文件尚未就绪，请逐项处理或稍后重试。");
      if (target && status !== "untitled") throw new Error("保存位置已变化，请重新核对。");
      if (action === "save") {
        // A watcher may detect the external change after the close checklist
        // opens but before this row reaches the write and revision check.
        if (status === "conflict") throw new Error(batchDiskConflict);
        if (status === "readonly") throw new Error("文件只读或无法写入，请逐项处理或保留草稿。");
        if (status === "untitled" && !target) throw new Error("请先为未命名文件选择保存位置。");
      }
      const before = current();
      if (status && action === "draft") await checkpoint();
      if (status && action === "save") {
        let failure = "保存尚未完成，请检查文件后重试。";
        if (!await save(message => { failure = message; }, target)) throw new Error(failure);
      }
      if (current() !== before) throw new Error("编辑内容已变化，请重新核对。");
      const baseAtPreparation = baseRef.current;
      return () => {
        if (!mounted.current || baseRef.current !== baseAtPreparation || busy.current
          || handle.current?.view.composing || renderedEditor.current?.view.composing) return false;
        try { return current() === before; }
        catch { return false; }
      };
    };
    const prepareClean = async () => {
      const baseline = baseRef.current;
      const clean = () => {
        if (!baseline || !mounted.current || baseRef.current !== baseline || library || untitled || !draftAvailable
          || loading || busy.current || reading.current || autoWrite.current || relocation || candidate || leave
          || pendingClose.current || diskIssue || handle.current?.view.composing || renderedEditor.current?.view.composing
          || changeStore.snapshot().some(item => item.id === changeId) || changeStore.conflict()?.id === changeId) return false;
        try { return !hasUnsavedSource(false, current(), baseline.source); }
        catch { return false; }
      };
      if (!clean()) return null;
      await checkpoint();
      return clean() ? clean : null;
    };
    const compare = async (): Promise<CloseComparison> => {
      const baseline = baseRef.current;
      if (!baseline || untitled || inspect() === "waiting") throw new Error("无法比较此文件，请稍后重试。");
      const source = current();
      const valid = () => mounted.current && baseRef.current === baseline && inspect() !== "waiting" && current() === source;
      const readDisk = async () => {
        const disk = await host.read(file.rootId, file.node.id, decoding.current);
        if (!valid()) throw new Error("编辑内容已变化，请重新比较。");
        if (disk.revision === baseline.revision) {
          changeStore.clear(changeId);
          changeStore.dismissSaveConflict(changeId);
        } else {
          changeStore.record({ id: changeId, name: file.node.name, path: documentPath ?? diskChangeId ?? file.node.id, disk, dirty: source !== baseline.source });
        }
        return disk;
      };
      const disk = await readDisk();
      const comparison: CloseComparison = { source, disk: disk.source };
      if (disk.revision !== baseline.revision && source !== baseline.source && disk.lineEnding !== "mixed" &&
        !isLocalFileReadOnly(accessRoot, accessNode) && host.canSaveOriginal(file.rootId)) {
        comparison.overwrite = async () => {
          if ((await readDisk()).revision !== disk.revision) throw new Error("磁盘版本又发生了变化，请重新比较。");
          let failure = "保存未完成，请重新检查磁盘版本。";
          if (!await save(message => { failure = message; }, undefined, disk)) throw new Error(failure);
          const saved = baseRef.current;
          return () => mounted.current && !busy.current && baseRef.current === saved && current() === source;
        };
      }
      return comparison;
    };
    const close: WorkbenchCloseRequest = (...args) => requestClose(...args);
    close.batch = { inspect, prepare, prepareClean, planDiscard, compare };
    return registerCloseRequest(closeRequest, close);
  }, [accessRoot, accessNode, autoWrite, candidate, changeId, changeStore, checkpoint, closeRequest, current, diskIssue, library,
    draftAvailable, file.rootId, file.node.id, file.node.name, documentPath, diskChangeId, handle, host, leave, loading, planDiscard, relocation, requestClose, save, untitled]);
  const copy = async () => { try { await exportLocalSource(file.node.name, current(), baseRef.current, host.saveCopy); } catch (cause) { setError(String(cause)); } };
  const keepAndLeave = async () => {
    if (candidate || !draftAvailable) {
      setError(candidate ? "请先处理已有恢复草稿，当前未覆盖该草稿。" : "恢复草稿不可用，无法写入新的草稿。");
      return;
    }
    const pending = pendingClose.current;
    try {
      await checkpoint();
      if (leave === "close" && pendingClose.current !== pending) return;
      setLeave(null);
      if (leave === "close") finishClose();
      else await read();
    }
    catch (cause) { setError(String(cause)); }
  };
  const discardAndLeave = async () => {
    if (busy.current || reading.current || handle.current?.view.composing || renderedEditor.current?.view.composing) {
      setError("文件尚未就绪，请稍后重试。");
      return;
    }
    if (leave === "reload") {
      setDiscarding(true);
      try { if (await read(true)) setLeave(null); }
      finally { setDiscarding(false); }
      return;
    }
    if (!pendingClose.current) return;
    try {
      const { decision } = planDiscard();
      setLeave(null);
      finishClose(decision);
    } catch (cause) { setError(String(cause)); }
  };
  const searchLocation = useRef(file.location), appliedSearch = useRef(false);
  useEffect(() => {
    if (navigationRequest === undefined || !file.location) return;
    const location = file.location;
    searchLocation.current = location; appliedSearch.current = false;
    if (!baseRef.current) return; // Initial load is handled by bindHandle.
    if (baseRef.current.revision !== location.revision || current() !== baseRef.current.source) return;
    if (renderMode.current) changePreviewMode(false);
    if (showDiagram) setDiagramPreview(false);
    const frame = requestAnimationFrame(() => {
      const editor = handle.current;
      if (!editor) return;
      editor.setSelectionRange(Math.min(location.from, editor.value.length), Math.min(location.to, editor.value.length));
      editor.scrollToOffset(Math.min(location.from, editor.value.length), true); appliedSearch.current = true;
    });
    return () => cancelAnimationFrame(frame);
    // A retained session receives a new navigation token only for an explicit open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigationRequest]);
  // Source surface owns the live editor/session. A changing callback would
  // recreate it on every keystroke and restore obsolete compartments/history.
  const bindHandle = useCallback((editor: SourceEditorHandle | null) => {
    const location = searchLocation.current, snapshot = baseRef.current;
    onSourceReady(editor);
    if (editor && reloadPosition.current) requestAnimationFrame(restoreReloadPosition);
    if (editor && activeCurrent.current && !renderMode.current && !readonlyCurrent.current) {
      requestAnimationFrame(() => {
        if (handle.current === editor && activeCurrent.current && !renderMode.current && !readonlyCurrent.current && editor.view.dom.getClientRects().length && !document.querySelector("dialog[open], [role=dialog]")) editor.focus();
      });
    }
    if (!editor || appliedSearch.current || !location || !snapshot) return;
    appliedSearch.current = true;
    if (snapshot.revision !== location.revision || current() !== snapshot.source) return;
    editor.setSelectionRange(Math.min(location.from, editor.value.length), Math.min(location.to, editor.value.length));
    editor.scrollToOffset(Math.min(location.from, editor.value.length), true);
  }, [current, onSourceReady, handle, restoreReloadPosition]);
  const discardUntitled = untitled && leave === "close" && pendingClose.current?.allowDiscard;
  const discardDiskEdits = !untitled && !candidate && Boolean(base);
  const editable = !relocation && !loading && Boolean(base) && !candidate && draftAvailable;
  const editorLocked = readonly || Boolean(relocation) || !editable;
  const isLockedBody = (target: EventTarget) => active && editorLocked && target instanceof Element &&
    !target.closest("input, textarea, select, button, a, [role=dialog]") && Boolean(target.closest(".cm-content, .ProseMirror"));
  const signalReadonlyEdit = () => {
    if (readonlyFeedbackTimer.current !== undefined) return;
    setReadonlyFeedback(true);
    readonlyFeedbackTimer.current = setTimeout(() => {
      readonlyFeedbackTimer.current = undefined;
      setReadonlyFeedback(false);
    }, 650);
  };
  const canSave = !accessLocked && editable && !saving && (diskChangePending || ((dirty || untitled) && canSaveOriginal));
  const toolsPreference = useFocusEditorTools(state => state.expanded);
  const setMoreTools = useFocusEditorTools(state => state.setExpanded);
  const moreTools = toolsPreference ?? false;
  const canToggleReadonly = editable && !accessLocked && !diskChangePending && !replacementPending;
  const toggleReadonly = () => setReadonly(value => !value);
  const showSettings = () => setSettingsOpen(true);
  const canReload = !library && !relocation && !diskChangePending && !untitled && !loading && !saving;
  const reload = () => { if (dirty) setLeave("reload"); else void read(); };
  const changeFileLanguage = (value: string) => {
    try { saveWorkbenchFileLanguage(settings, identity, value); setLanguageOverride(value === AUTO_DOCUMENT_LANGUAGE ? null : value); }
    catch (cause) { setError(String(cause)); }
  };
  useNativeMenuActions({
    ...Object.fromEntries(documentLanguageViewOptions(detectedLanguage).map(option => [
      option.value === AUTO_DOCUMENT_LANGUAGE ? "format.language.auto" : documentLanguageCommand(option.value),
      { run: () => changeFileLanguage(option.value), enabled: showSource && !library, checked: (languageOverride ?? AUTO_DOCUMENT_LANGUAGE) === option.value },
    ])),
    "document.save": { run: () => saveCurrent(), enabled: canSave },
    "workbench.export-copy": { run: copy },
    "document.source": { run: () => markdown ? changePreviewMode(!renderMarkdown) : changeDiagramPreview(!showDiagram), enabled: previewAvailable, checked: showSource },
    "view.tools": { run: () => setMoreTools(!moreTools), enabled: !showDiagram, checked: moreTools },
    "document.readonly": { run: toggleReadonly, enabled: canToggleReadonly, checked: readonly },
    "document.properties": { run: () => {
      const anchor = previewRoot.current?.querySelector<HTMLElement>(renderMarkdown ? ".workbench-rendered-session .note-title" : ".local-file-titlebar .note-title");
      if (anchor) titleProperties?.toggle(anchor);
    }, enabled: Boolean(titleProperties), checked: titleProperties?.open },
    "workbench.settings": { run: showSettings },
    "workbench.reload": { run: reload, enabled: canReload },
    "workbench.disk-changes": { run: () => setDiskResolutionRequest(request => request + 1), enabled: diskChangePending },
    "workbench.split-preview": { run: () => split.setPreview(!split.preview), enabled: splitAvailable, checked: splitAvailable && split.preview },
    "workbench.sync-preview": { run: () => split.setSync(!split.sync), enabled: splitVisible, checked: splitVisible && split.sync },
  }, active && Boolean(base) && !loading);
  const [navigationTarget, setNavigationTarget] = useState<HTMLSpanElement | null>(null);
  const [primaryToolsTarget, setPrimaryToolsTarget] = useState<HTMLSpanElement | null>(null);
  const accessToggle = <DocumentAccessToggle readonly={readonly} aria-label={readonly ? "允许编辑" : "设为只读"} title={readonly ? "允许编辑" : "设为只读"} disabled={!canToggleReadonly} onClick={toggleReadonly} />;
  const unsupported = !base && /TEXT_ENCODING:|UTF-8|二进制/.test(error);
  const cannotReinterpret = dirty || candidate || !draftAvailable ? "请先保存未提交的修改或处理草稿，再切换读取编码。"
    : loading || saving || relocation || leave || replacementPending || diskChangePending || closingReview ? "请先完成正在进行的操作，再切换编码。" : undefined;
  const reopenEncoded = async (mode: FileDecodeMode) => {
    if (!supportsEncoding || cannotReinterpret || reading.current || busy.current) throw new Error(cannotReinterpret ?? "暂时无法切换编码。");
    const before = baseRef.current;
    if (before && current() !== before.source) throw new Error("请先保存当前修改。");
    reading.current = true;
    try {
      const snapshot = await host.read(file.rootId, file.node.id, mode);
      const draft = await host.drafts.read(identity);
      if (!mounted.current || before !== baseRef.current || busy.current || (before && current() !== before.source)) throw new Error("文档已变化，请重新核对。");
      if (before && snapshot.revision !== before.revision) throw new Error("磁盘版本已变化，请先核对文件。");
      if (before && draft && draft.source !== before.source) throw new Error("存在待恢复的草稿，请核对后再切换编码。");
      saveWorkbenchFileView(settings, identity, { encoding: mode === "auto" ? undefined : mode });
      decoding.current = mode;
      if (before) reloadPosition.current = capturePosition();
      loadedFile.current = { identity, host };
      setDraftAvailable(true);
      setCandidate(draft && draft.source !== snapshot.source ? draft : null);
      setError(""); setDiskIssue(""); setNotice("");
      resetSource(snapshot); applyBase(snapshot);
    } finally { reading.current = false; }
  };
  const loadFileDetails=useCallback((signal:AbortSignal)=>provider.details ? provider.details(file.rootId,file.node.id,signal) : provider.properties(file.rootId,file.node.id,signal),[provider,file.rootId,file.node.id]);
  const fileDetails = useLocalFileDetails(identity, loadFileDetails, base, !library && (active || Boolean(onInspectProperties)));
  const titleInfo = useMemo(() => ({
    title: file.node.name, tags: [], path: library ? undefined : documentPath ?? fileDetails?.path ?? file.node.id,
    readonly: preferredReadonly || accessLocked || diskChangePending,
    contentBytes: base?.size ?? fileDetails?.size ?? file.node.size,
    ...localFileInfoTimes(fileDetails, base),
    format: library ? "Markdown · Cross 文档库" : DOCUMENT_LANGUAGE_OPTIONS.find(option => option.value === language)?.label ?? language,
  }), [base, library, documentPath, accessLocked, diskChangePending, fileDetails, file.node.id, file.node.name, file.node.size, language, preferredReadonly]);
  useLayoutEffect(() => {
    if (diskChangeId) onInspectProperties?.(diskChangeId, titleInfo);
  }, [diskChangeId, onInspectProperties, titleInfo]);
  const renderedNavigation = useRef<((fragment: string) => boolean) | null>(null);
  const [renderedLinkReady, setRenderedLinkReady] = useState(false);
  const bindHeadingNavigation = useCallback((navigate: ((fragment: string) => boolean) | null) => {
    renderedNavigation.current = navigate;
    setRenderedLinkReady(Boolean(navigate));
  }, []);
  const [linkNotice, setLinkNotice] = useState<{ message: string; offerStart?: boolean }>();
  const goToFileStart = () => {
    if (renderMarkdown && virtualReader.current) virtualReader.current.reveal(0);
    else if (renderMarkdown) renderedScroller()?.scrollTo({ top: 0, left: 0 });
    else if (showDiagram) previewRoot.current?.querySelector(".standalone-document-preview")?.scrollTo({ top: 0, left: 0 });
    else handle.current?.revealOffset(0);
  };
  const followingLink = useRef(false);
  const followLink = async (href: string) => {
    if (followingLink.current || !activeCurrent.current) return;
    followingLink.current = true;
    setLinkNotice(undefined);
    try {
      if (persistDocument && !linkOrigin && !href.startsWith("#")) throw new Error("当前文档没有可用于跳转的授权目录");
      const from = linkOrigin?.node ?? file.node.id;
      const target = localAuthorizedFileLink(from, href);
      if (target.node !== from && !onFollowFile) throw new Error("当前文档没有可用于跳转的授权目录");
      if (onFollowFile) await onFollowFile({ ...target, sameFile: target.node === from, rootId: linkOrigin?.rootId ?? file.rootId }, capturePosition(), next => {
        if (mounted.current && activeCurrent.current) requestClose(next);
      });
      else if (!target.fragment) goToFileStart();
      else if (!jumpToFragment(target.fragment)) showMissingFragment(target.fragment);
    } catch (cause) {
      if (mounted.current && activeCurrent.current) setLinkNotice({ message: cause instanceof Error ? cause.message : String(cause) });
    } finally { followingLink.current = false; }
  };
  const jumpToFragment = (fragment: string) => {
    if (renderMode.current) return renderedNavigation.current?.(fragment) ?? false;
    const editor = handle.current;
    if (!editor) return false;
    const offset = markdownAnchorOffsets(editor.value).get(fragment);
    if (offset === undefined) return false;
    editor.revealOffset(offset);
    return true;
  };
  const showMissingFragment = (fragment: string) => setLinkNotice({ message: `找不到标题或锚点“${fragment}”。`, offerStart: true });
  const consumedLink = useRef<number>();
  const consumedOpenFragment = useRef<string>();
  const applyLinkRequest = useRef<() => void>(() => {});
  applyLinkRequest.current = () => {
    if (!active || !base) return;
    const ready = renderMarkdown ? renderedLinkReady : Boolean(handle.current);
    if (!linkRequest || consumedLink.current === linkRequest.serial) {
      if (!ready || !file.headingFragment) return;
      const token = `${navigationRequest ?? 0}\0${file.headingFragment}`;
      if (consumedOpenFragment.current === token) return;
      consumedOpenFragment.current = token;
      setLinkNotice(undefined);
      if (!jumpToFragment(file.headingFragment)) showMissingFragment(file.headingFragment);
      return;
    }
    const saved = linkRequest.position;
    if (saved && saved.rendered !== renderMarkdown) { changePreviewMode(saved.rendered); return; }
    if (!ready) return;
    consumedLink.current = linkRequest.serial;
    if (saved) {
      if (renderMarkdown) {
        if (virtualReader.current) virtualReader.current.reveal(saved.anchor?.position ?? saved.from, saved.anchor?.offset);
        else {
          const editor = renderedEditor.current;
          if (editor) setNavigationSelection(editor, { from: Math.max(1, Math.min(saved.from, editor.state.doc.content.size)), to: Math.max(1, Math.min(saved.to, editor.state.doc.content.size)) });
          renderedScroller()?.scrollTo({ top: saved.top, left: saved.left });
        }
      } else {
        const editor = handle.current!;
        editor.setSelectionRange(Math.min(saved.from, editor.value.length), Math.min(saved.to, editor.value.length));
        editor.view.scrollDOM.scrollTo({ top: saved.top, left: saved.left });
      }
    } else if (linkRequest.start) {
      goToFileStart();
    } else if (linkRequest.fragment && !jumpToFragment(linkRequest.fragment)) {
      showMissingFragment(linkRequest.fragment);
    }
  };
  const linkSourceReady = position.sourceHandle;
  useEffect(() => {
    const frame = requestAnimationFrame(() => applyLinkRequest.current());
    return () => cancelAnimationFrame(frame);
  }, [active, base, linkRequest, renderMarkdown, renderedLinkReady, linkSourceReady, file.headingFragment, navigationRequest]);
  const stepLinkHistory = (direction: -1 | 1) => onLinkHistory?.(direction, capturePosition(), requestClose);
  const historyControls = onLinkHistory && linkHistory ? <span className="workbench-link-navigation">
    <button type="button" className="btn-icon" title="链接后退" aria-label="链接后退" disabled={!linkHistory.back} onClick={() => stepLinkHistory(-1)}><ToolbarIcon name="arrowLeft" /></button>
    <button type="button" className="btn-icon" title="链接前进" aria-label="链接前进" disabled={!linkHistory.forward} onClick={() => stepLinkHistory(1)}><ToolbarIcon name="arrowRight" /></button>
  </span> : null;
  const [linkCheck, setLinkCheck] = useState<string | null>(null);
  const readLinkTarget = useCallback((node: string) => linkOrigin ? linkOrigin.read(linkOrigin.rootId, node) : host.read(file.rootId, node), [host, file.rootId, linkOrigin]);
  const checkLinks = () => {
    try { setLinkCheck(current()); } catch (cause) { setLinkNotice({ message: String(cause) }); }
  };
  const canCheckLinks = markdown && (!persistDocument || Boolean(linkOrigin));
  useNativeMenuActions({
    "workbench.link-back": { run: () => stepLinkHistory(-1), enabled: Boolean(onLinkHistory && linkHistory?.back) },
    "workbench.link-forward": { run: () => stepLinkHistory(1), enabled: Boolean(onLinkHistory && linkHistory?.forward) },
    "workbench.check-links": { run: checkLinks, enabled: canCheckLinks },
  }, active && Boolean(base) && !loading);
  const remotePicture = isRemoteRoot(accessRoot) || Boolean(file.remoteHost);
  const pictureDocument = resourceNode && !library && !untitled && !remotePicture ? { rootId: accessRoot, node: resourceNode } : undefined;
  const folder = pictureDocument && pictureFolder(pictureDocument.node, editorSettings.screenshot_storage);
  const allowPicture = markdown && active && isTauriRuntime() && !editorLocked && editable && !leave && !closingReview && !closingTabs;
  const [remoteInsertion, setRemoteInsertion] = useState<() => Promise<void>>();
  const prepareImage = () => preparePictureInsertion({
    rendered: renderMarkdown ? renderedEditor.current : null,
    source: renderMarkdown ? null : handle.current?.view,
    current, document: pictureDocument, folder,
    valid: () => mounted.current && activeCurrent.current && !readonlyCurrent.current && !pendingClose.current &&
      renderMode.current === renderMarkdown && loadedFile.current?.identity === identity && !composing.current,
  });
  const prepareImageReceiver = () => {
    const insert = prepareImage();
    return async (png: Blob) => {
      if (remotePicture) setRemoteInsertion(() => () => insert(png));
      else await insert(png);
    };
  };
  const titleActions = <>
    {onNavigate && <><button className="btn-icon" type="button" aria-label="上一文件" title="上一文件（←，只读预览）" disabled={!previous} onClick={() => requestClose(() => onNavigate(-1))}><ToolbarIcon name="filePrevious" /></button><button className="btn-icon" type="button" aria-label="下一文件" title="下一文件（→，只读预览）" disabled={!next} onClick={() => requestClose(() => onNavigate(1))}><ToolbarIcon name="fileNext" /></button></>}
    <button className="btn-icon" type="button" aria-label={library ? "保存到文档库" : "保存文件"} title={library ? "保存到 Cross 文档库（⌘/Ctrl+S）" : accessLocked ? "此目录已设置为只读" : diskChangePending ? "保存前处理磁盘变更（⌘/Ctrl+S）" : "保存文件（⌘/Ctrl+S）"} disabled={!canSave} onClick={() => void saveCurrent()}><ToolbarIcon name="save" /></button>
    {headerActions}
    <EditorTitleMore>
      {allowPicture && <ScreenshotButton key={identity} prepare={prepareImageReceiver}
        destination={folder ? `保存到 ${folder}/ 并插入相对链接` : "内嵌到 Markdown · 文档上限 4 MiB"} />}
      <button className="btn-icon" type="button" aria-label="编辑器设置" title="编辑器设置" onClick={showSettings}><ToolbarIcon name="sliders" /></button>
      {historyControls}
      {canCheckLinks && <button type="button" className="btn-icon" aria-label="检查文档链接" title="检查文档链接" disabled={!base || loading} onClick={checkLinks}><ToolbarIcon name="linkCheck" /></button>}
      <button className="btn-icon" type="button" aria-label="导出副本" title="导出副本" disabled={loading || !base} onClick={() => void copy()}><ToolbarIcon name="download" /></button>
      {!library && <button className="btn-icon" type="button" aria-label="重新读取原文件" title="重新读取原文件" disabled={!canReload} onClick={reload}><ToolbarIcon name="refresh" /></button>}
      {beforeCloseActions}
      {secondaryActions}
    </EditorTitleMore>
    <button className="btn-icon workbench-file-close" type="button" aria-label={closeLabel} title={closeLabel === "返回文件浏览" ? "关闭预览，返回文件浏览" : closeLabel} onClick={() => requestClose()}><ToolbarIcon name="close" /></button>
  </>;
  return <EditorFoldIconContext.Provider value={editorSettings}><section ref={previewRoot} style={workbenchTypographyVariables(typography) as React.CSSProperties} tabIndex={-1} className="local-file-view workbench-source-view" data-link-history-active={active && Boolean(onLinkHistory) || undefined} data-library-document={library || undefined} data-remote={file.remoteHost} data-source-tools-hidden={!moreTools || undefined} data-readonly-edit-attempt={active && editorLocked && readonlyFeedback || undefined} aria-label="文件源码工作区"
    onDragOverCapture={event=>{
      if (allowPicture && event.dataTransfer.types.includes(SCREENSHOT_DRAG_TYPE)) {
        event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect="copy";
      }
    }}
    onDropCapture={event=>{
      const ticket=event.dataTransfer.getData(SCREENSHOT_DRAG_TYPE);
      if (!ticket) return;
      event.preventDefault(); event.stopPropagation();
      if (allowPicture) {
        const insert=prepareImageReceiver();
        void receiveCapture(ticket)
          .then(async png => {
            await insert(png);
            await acceptCapture(ticket);
          })
          .catch(reason=>setNotice(String(reason)));
      } else signalReadonlyEdit();
    }}
    onCompositionStartCapture={event => { if ((event.target as Element).closest(".cm-content, .ProseMirror")) composing.current = true; }}
    onCompositionEndCapture={() => { composing.current = false; }}
    onScrollCapture={event => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.isConnected) return;
    if (target === renderedScroller()) parkedScroll.current.rendered = { top: target.scrollTop, left: target.scrollLeft };
    if (target === handle.current?.view.scrollDOM) parkedScroll.current.source = { top: target.scrollTop, left: target.scrollLeft };
  }} onClickCapture={event => {
    if (!(event.target instanceof Element) || event.target.closest(".document-image-actions")) return;
    const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
    const href = anchor?.getAttribute("href");
    if (!markdown || !href || !canFollowMarkdownLink(href) || !event.currentTarget.contains(event.target as Node)) return;
    const inSplit = Boolean(anchor?.closest(".markdown-preview-scroll"));
    if (inSplit && href.startsWith("#")) return;
    event.preventDefault();
    if (!inSplit && !readonly && !isPrimaryShortcutModifier(event)) return;
    event.stopPropagation();
    void followLink(href);
  }} onPasteCapture={event => {
    if (allowPicture && event.target instanceof Element && event.target.closest(".cm-content, .ProseMirror") &&
      !event.target.closest("input, textarea, [role=dialog]") && !event.clipboardData.getData("text/html")) {
      const images = Array.from(event.clipboardData.files);
      if (images.length === 1 && images[0].type === "image/png") {
        event.preventDefault();
        event.stopPropagation();
        void Promise.resolve().then(() => prepareImageReceiver()(images[0])).catch(cause => setNotice(String(cause)));
        return;
      }
    }
    if (!isLockedBody(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    signalReadonlyEdit();
  }} onBeforeInputCapture={event => {
    if (!isLockedBody(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    signalReadonlyEdit();
  }} onKeyDownCapture={event => {
    if (!event.nativeEvent.isComposing && isLockedBody(event.target)) {
      const key = event.key;
      const vim = (event.target as Element).closest<HTMLElement>("[data-source-vim-mode]")?.dataset.sourceVimMode;
      const unmodified = !event.metaKey && !event.ctrlKey || event.getModifierState("AltGraph");
      const text = vim && vim !== "INSERT" ? /^[iIaAoOrRsSxXdcCpPuU]$/.test(key) : Array.from(key).length === 1;
      const editingKey = unmodified && (text || key === "Delete" || (!vim && (key === "Backspace" || key === "Enter")));
      if (editingKey || (isPrimaryShortcutModifier(event) && key.toLowerCase() === "v")) signalReadonlyEdit();
    }
    if (!active || !readonly || !onNavigate || event.defaultPrevented || isInputMethodKey(event.nativeEvent) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !["ArrowLeft", "ArrowRight"].includes(event.key) || (event.target as Element).closest("input, textarea, select, dialog, [role=dialog]")) return;
    event.preventDefault(); event.stopPropagation();
    if (event.key === "ArrowLeft" ? previous : next) requestClose(() => onNavigate(event.key === "ArrowLeft" ? -1 : 1));
  }}>
    <span className="workbench-readonly-announcement" role="status">{active && editorLocked && readonlyFeedback ? "文件处于只读状态" : ""}</span>
    {!renderMarkdown && <DocumentTitleBar className="local-files-toolbar local-file-titlebar">{accessToggle}<DocumentTitleField title={file.node.name} modified={dirty} preview revealOnClick={false} readonly={readonly} properties={titleProperties} info={titleProperties ? undefined : titleInfo} />
      {markdown && <FileBrowserMarkdownMode rendered={renderMarkdown} disabled={!base} onChange={changePreviewMode} />}
      {!markdown && previewAvailable && <FileBrowserMarkdownMode format={diagramFormat} rendered={showDiagram} disabled={!base} onChange={changeDiagramPreview} />}
      {base && splitAvailable && <DocumentPreviewControls state={split} iconButtons />}
      <span ref={setNavigationTarget} className="workbench-navigation-actions" />
      {showSource && !moreTools && <span ref={setPrimaryToolsTarget} className="document-primary-tools" />}
      {showSource && <MoreToolsButton className="btn-icon" expanded={moreTools} onToggle={() => setMoreTools(!moreTools)} />}
      {titleActions}
    </DocumentTitleBar>}
    {!renderMarkdown && diskNoticeSlot}
    {loading && <p role="status">正在读取文件…</p>}
    {active && !closingReview && <DiskChangeNotice store={changeStore} active={!diskChanges || !(leave || (error && !unsupported) || notice || settingsOpen || linkNotice || linkCheck !== null || relocation || comparingDraft)}
      activeId={changeId} target={diskNoticeTarget} statusTarget={diskStatusTarget} activeFileOnly={Boolean(diskChanges)} reopenRequest={diskResolutionRequest} />}
    {diskIssue && <div className="workbench-source-notice"><span role="status">{diskIssue}</span><button className="btn-icon workbench-compact-dismiss" type="button" aria-label="关闭磁盘读取提示" onClick={() => setDiskIssue("")}><ToolbarIcon name="close" /></button></div>}
    {active && choosingEncoding && <FileEncodingDialog filename={file.node.name} base={base} mode={decoding.current ?? "auto"} disabledReason={cannotReinterpret}
      onRead={reopenEncoded} onClose={() => setChoosingEncoding(false)}
      onCopy={() => exportLocalSource(file.node.name, current(), { encoding: "utf-8", bom: false, lineEnding: base?.lineEnding ?? "lf" }, host.saveCopy)} />}
    {error && !base && !library && <>{unsupported && (supportsEncoding ? <div className="workbench-encoding-error">
      <span role="status">{error.replace(/^(?:Error: )?TEXT_ENCODING: /, "")}</span>
      <button type="button" onClick={() => setChoosingEncoding(true)}>选择文件编码</button>
    </div> : <p>此文件暂时无法内置预览，可使用其它应用打开。</p>)}<FileBrowserFileDetails grouped rootId={file.rootId} node={file.node.id} provider={provider} /></>}
    {!loading && library && !base && <button type="button" className="workbench-source-action" onClick={() => void read()}>重新读取文档库文档</button>}
    {error && !unsupported && !leave && active && <WorkspaceDialog title={library ? "文档库操作异常" : "文件操作异常"} onClose={() => setError("")}><p role="alert">{error}</p></WorkspaceDialog>}
    {linkCheck !== null && active && <MarkdownLinkCheckDialog key={renderMarkdown ? "rendered" : "source"} node={linkOrigin?.node ?? file.node.id} rootId={linkOrigin?.rootId ?? file.rootId}
      source={linkCheck} provider={provider} read={readLinkTarget} onClose={() => setLinkCheck(null)}
      onPrepareRepair={!readonly && editable && renderMarkdown ? () => changePreviewMode(false) : undefined}
      onRepair={!readonly && editable && !renderMarkdown ? edit => {
        if (current() !== linkCheck) throw new Error("文档已变化，请关闭后重新检查");
        const editor = handle.current;
        if (!editor || editor.value !== linkCheck || !edit.link.range) throw new Error("源码仍在同步，请稍后重试");
        const { from, to } = edit.link.range;
        const updated = applyMarkdownLinkEdits(linkCheck, [edit]);
        editor.insertIsolated(from, to, updated.slice(from, updated.length - (linkCheck.length - to)));
        setLinkCheck(null);
      } : undefined} />}
    {linkNotice && active && <WorkspaceDialog title="文档链接" onClose={() => setLinkNotice(undefined)}>
      <p role="alert">{linkNotice.message}</p>
      {linkNotice.offerStart && <button type="button" onClick={() => { setLinkNotice(undefined); goToFileStart(); }}>打开文件开头</button>}
    </WorkspaceDialog>}
    {remoteInsertion && active && <WorkspaceDialog title="插入远程文档" className="workbench-leave-dialog" onClose={() => setRemoteInsertion(undefined)}>
      <p>截图将内嵌到 {file.node.name}，保存时会发送到 SSH 主机。自动保存也会发送此图片。</p>
      <div className="workbench-dialog-actions">
        <button type="button" data-dialog-cancel="" onClick={() => setRemoteInsertion(undefined)}>取消</button>
        <button type="button" className="workbench-close-batch-primary" disabled={!allowPicture} onClick={() => {
          setRemoteInsertion(undefined);
          void remoteInsertion().catch(cause => setNotice(String(cause)));
        }}>确认插入</button>
      </div>
    </WorkspaceDialog>}
    {notice && active && <WorkspaceDialog title="文件提示" onClose={() => setNotice("")}><p role="status">{notice}</p></WorkspaceDialog>}
    {candidate && <div role="status" className="workbench-draft-notice">
      <span><span>发现此会话未保存草稿。</span>{draftConflicts && "磁盘版本已变化。"}</span>
      {draftConflicts && <button type="button" onClick={() => {
        void host.read(file.rootId, file.node.id, decoding.current).then(disk => {
          if (mounted.current) setDraftComparison({ draft: candidate, disk });
        }).catch(cause => { if (mounted.current) setError(String(cause)); });
      }}>比较草稿与磁盘版本</button>}
      <button type="button" onClick={() => { change(candidate.source, undefined, false); applyBase({ ...base!, source: candidate.baseSource, revision: candidate.baseRevision, encoding: candidate.encoding, bom: candidate.bom, lineEnding: candidate.lineEnding }); setCandidate(null); setReadonly(false); setSourceMounted(true); renderMode.current = false; setRenderMarkdown(false); }}>恢复草稿</button>
      <button type="button" onClick={() => { void exportLocalSource(file.node.name, candidate.source, candidate, host.saveCopy).catch(cause => setError(String(cause))); }}>下载草稿</button>
      <button type="button" onClick={() => { void host.drafts.remove(identity).then(() => setCandidate(null)).catch(cause => setError(String(cause))); }}>删除草稿</button>
    </div>}
    {!loading && base && showDiagram && <>
      <Suspense fallback={<p role="status">正在加载预览…</p>}>
        <SourceDocumentPreview language={language} source={source} fontSize={typography.note_font_size} className="local-file-preview" />
      </Suspense>
      <EditorStatusBar enabled={editorSettings.editor_show_status_bar} saveStatus={saving ? "saving" : dirty ? "dirty" : "clean"} statusAlert={statusAlert} statusActions={statusActions} savedLabel={savedLabel} />
    </>}
    {active && candidate && comparingDraft && <WorkspaceDialog title="草稿与磁盘版本比较" className="disk-change-comparison" onClose={() => setDraftComparison(undefined)}>
      <TextDiffView left={candidate.source} right={comparingDraft.disk.source} leftLabel="未保存草稿" rightLabel="磁盘版本" />
    </WorkspaceDialog>}
    {!loading && base && markdown && renderMounted && <div className="workbench-rendered-session" hidden={!renderMarkdown}>
      <DocumentImageLibraryContext.Provider value={false}>
        <Suspense fallback={<p role="status">正在加载 Markdown 编辑器…</p>}><MarkdownWorkspace key={renderEpoch} savedLabel={library || untitled ? savedLabel : undefined} allowVirtualReading={preferredReadonly && !dirty && !untitled && !candidate && draftAvailable} bindVirtualReader={bindVirtualReader} toolbarPreference={{ expanded: toolsPreference, setExpanded: setMoreTools }} identity={`workbench:${identity}`} editorSessionId={renderedSession.current} onCreateDocument={onCreateDocument} createDocumentLabel="新建文件" onError={setError} modified={dirty} source={source} title={file.node.name} active={active && renderMarkdown} readonly={readonly || !editable || !renderMarkdown || !active} focusMode={false} fontSize={typography.note_font_size} vimModeEnabled={false} useCustomContextMenu={editorSettings.use_custom_context_menu} showStatusBlockNumber={editorSettings.editor_show_status_block_number} highlightActiveLine={editorSettings.highlight_active_line} showLineNumbers={editorSettings.editor_show_line_numbers} onEditorConfigChange={updateEditorSettings} showStatusBar={editorSettings.editor_show_status_bar} defaultCodeBlockWrap cjkLatinSpacing={typography.editor_cjk_spacing} readonlyHeadingFoldInFocusMode={false}
          bookmarks={lineBookmarks.map(item => ({ id: item.id, offset: item.position, line: source.slice(0, item.position).split("\n").length, label: item.label || item.preview }))} onBookmarksChange={items => setLineBookmarks(items.map(item => ({ id: item.id, position: item.offset, label: item.label, preview: item.label })))} onSourceChange={renderedChange} onPending={renderedPending} onRegisterFlush={registerRenderedFlush} onEditorReady={bindRendered} separateTitle afterTitle={renderMarkdown ? diskNoticeSlot : null} statusAlert={renderMarkdown ? statusAlert : undefined} statusActions={renderMarkdown ? statusActions : undefined} titleRevealOnClick={false} onExportMarkdown={copy} onClick={() => {}} onOpenLink={href => void followLink(href)} canOpenLink={canFollowMarkdownLink} bindHeadingNavigation={bindHeadingNavigation} onReadonlyChange={editable && !accessLocked && !diskChangePending && !replacementPending ? setReadonly : undefined} resolveResource={resolveResource} saveStatus={saving ? "saving" : dirty ? "dirty" : "clean"}
          info={titleProperties ? undefined : titleInfo} titleProperties={titleProperties} titleActions={titleActions} panelSideToggle={false} viewToggle={<FileBrowserMarkdownMode rendered onChange={changePreviewMode} />} />
        </Suspense>
      </DocumentImageLibraryContext.Provider>
    </div>}
    {!loading && base && sourceMounted && <div className="local-file-editor-shell workbench-source-session" style={{ "--editor-font-family": blockFontFamily(typography.source_font_family), "--editor-source-font-family": blockFontFamily(typography.source_font_family) } as React.CSSProperties} hidden={!showSource}><DocumentNavigationWorkspace origin="local" active={active && showSource} revision={sourceNavigation} bookmarkItems={lineBookmarks.map(item => ({ ...item, offset: item.position, blockNumber: source.slice(0, item.position).split("\n").length }))} sourceHandle={position.sourceHandle} onJump={offset => { handle.current?.setSelectionRange(offset, offset); handle.current?.scrollToOffset(offset, true); }} onToggleBookmark={offset => setLineBookmarks(items => items.some(item => item.position === offset) ? items.filter(item => item.position !== offset) : [...items, { id: crypto.randomUUID(), position: offset, label: "", preview: source.slice(offset, offset + 80) }])} onRemoveBookmark={id => setLineBookmarks(items => items.filter(item => item.id !== id))} onRenameBookmark={(id, label) => setLineBookmarks(items => items.map(item => item.id === id ? { ...item, label } : item))}>{controls => <>{showSource && navigationTarget && createPortal(controls, navigationTarget)}<DocumentActiveBoundary active={active && showSource}><DocumentSourceSurface key={renderEpoch} primaryToolsTarget={primaryToolsTarget} editor={{ value: sourceProjection.current, readonly: readonly || Boolean(relocation) || !editable || !showSource || !active, areaRef: handle, session, onChange: change, fontSize: typography.source_font_size, highlightActiveLine: editorSettings.highlight_active_line, showLineNumbers: editorSettings.editor_show_line_numbers, onEditorConfigChange: updateEditorSettings, showStatusBar: editorSettings.editor_show_status_bar, contextMenuEnabled: editorSettings.use_custom_context_menu, onCreateDocument, createDocumentLabel: "新建文件", documentLanguage: language, documentLanguageValue: languageOverride ?? AUTO_DOCUMENT_LANGUAGE, documentLanguageOptions: library ? undefined : documentLanguageViewOptions(detectedLanguage), onDocumentLanguageChange: library ? undefined : changeFileLanguage, saveStatus: saving ? "saving" : dirty ? "dirty" : "clean", savedLabel, navigation: null, statusAlert: showSource ? statusAlert : undefined, statusActions: showSource ? sourceStatusActions : undefined, lineMarks,
      onReady: bindHandle, onOpenLink: href => void followLink(href), canOpenLink: canFollowMarkdownLink,
    }} renderContent={editor => <DocumentImageLibraryContext.Provider value={false}><DocumentResourceContext.Provider value={resolveResource}>
      <MarkdownSplitPreview enabled={splitVisible} sync={split.sync} revision={sourceNavigation} sourceEditor={position.sourceHandle}
        fontSize={typography.note_font_size} highlightActiveLine={editorSettings.highlight_active_line} previewStyle={{ "--editor-font-family": blockFontFamily(typography.editor_font_family) } as React.CSSProperties}>
        {editor}
      </MarkdownSplitPreview>
    </DocumentResourceContext.Provider></DocumentImageLibraryContext.Provider>} /></DocumentActiveBoundary></>}</DocumentNavigationWorkspace></div>}
    {(statusAlert || statusActions) && (loading || !base) && <EditorStatusBar enabled={false} className="workbench-disk-status-fallback" statusAlert={statusAlert} statusActions={statusActions} />}
    {settingsOpen && active && <WorkbenchEditorSettingsDialog typography={typography} config={editorSettings} standalone={preferences !== settings} store={preferences} workspaceSettings={settings} onClose={() => setSettingsOpen(false)} />}
    {leave && <WorkspaceDialog title={library ? "未保存的文档库编辑" : "未保存的文件编辑"} className="workbench-leave-dialog" onClose={cancelLeave}>
      {leave === "close" && <p className="workbench-leave-file"><strong>{file.node.name}</strong>{!untitled && documentPath && documentPath !== file.node.name && <><br />{documentPath}</>}</p>}
      {discardUntitled && <p>丢弃后，本机草稿也会删除。</p>}
      {error && <p role="alert">{error}</p>}
      <p>{library ? "保存会更新 Cross 文档库，保留草稿可稍后继续编辑。放弃修改会清除当前草稿。" : untitled ? "首次保存时选择文件位置。保留草稿后，可以在本机继续编辑。" : "保存会写入原文件。保留草稿可在本机继续编辑。放弃修改会清除本次未保存内容和对应草稿。"}</p>
      <div className="workbench-dialog-actions">
        {diskChangePending && <p>磁盘版本有变更。可以保留草稿或放弃本次修改。保存前请先处理磁盘变更。</p>}
        <button type="button" data-dialog-cancel="" disabled={discarding || saving} onClick={cancelLeave}>取消</button>
        <button type="button" className="workbench-close-batch-primary" disabled={discarding || diskChangePending || saving || !host.canSaveOriginal(file.rootId)} onClick={() => {
          void save(leave === "close" && !active ? setError : undefined).then(clean => {
            if (!clean) return;
            setLeave(null);
            if (leave === "close") finishClose();
            else void read();
          });
        }}>保存后继续</button>
        <button type="button" disabled={discarding || saving} onClick={() => void keepAndLeave()}>保留草稿后继续</button>
        {discardDiskEdits && <button type="button" className="workbench-discard-edits" disabled={discarding || saving} onClick={() => void discardAndLeave()}>
          {leave === "reload" ? "放弃未保存修改并重新载入" : "放弃未保存修改"}
        </button>}
        {discardUntitled && <button type="button" className="workbench-discard-untitled" disabled={saving} onClick={() => {
          setLeave(null);
          finishClose("discard");
        }}>丢弃内容并继续</button>}
      </div>
    </WorkspaceDialog>}
  </section></EditorFoldIconContext.Provider>;
}
