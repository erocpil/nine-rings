import { markdownAnchorOffsets } from "../lib/local-files/markdown-link-anchors";
import { canFollowMarkdownLink, localMarkdownLink } from "../lib/local-files/markdown-links";
import { isPrimaryShortcutModifier } from "../lib/shortcuts";
import { MoreToolsButton } from "./MoreToolsButton";
import { useLocalFileDetails } from "../hooks/useLocalFileDetails";
import { useDiskChange } from "../hooks/useDiskChange";
import type { NineRingsDiskChanges } from "./NineRingsDiskChanges";
import { localFileInfoTimes } from "../lib/local-files/file-info-times";
import { saveLocalSource } from "../lib/local-files/source-save";
import { checkpointLocalSource } from "../lib/local-files/source-checkpoint";
import { downloadLocalSource } from "../lib/local-files/source-download";
import { activeLinePluginKey } from "../extensions/EditorHighlights";
import { DocumentResourceContext } from "./DocumentResourceContext";
import { handoffReadingAnchor, type ReadingAnchor, type VirtualReadingHandle } from "../lib/readonly-rendering";
import { isDirectMarkdownImageSource } from "../lib/local-files/browser-preview";
import { localMarkdownImageNode } from "../lib/local-files/markdown-images";
import { DocumentTitleField } from "./DocumentTitleField";
import { useDocumentTitleDraft } from "../hooks/useDocumentTitleDraft";
import { consumeRenamedFileFocus, renameLocalDocument } from "../lib/local-files/rename";
import { DocumentPreviewControls } from "./DocumentPreviewControls";
import { MarkdownSplitPreview } from "./MarkdownSplitPreview";
import { useDocumentPreview } from "../hooks/useDocumentPreview";
import { setNavigationSelection } from "../hooks/useEditorNavigation";
import { useMarkdownViewPosition } from "../hooks/useMarkdownViewPosition";
import { useMobileViewport } from "../hooks/useEdgeDrawer";
import { prepareLocalMarkdownView } from "../lib/local-files/markdown-view-switch";
import type { Editor } from "@tiptap/core";
import { patchReadingState, readReadingState } from "../lib/reading-state";
import { LocalMarkdownWorkspace, type LocalLineBookmark, type LocalRenderedFlush } from "./LocalMarkdownWorkspace";
import { DocumentTitleBar, DocumentAccessToggle } from "./DocumentChrome";
import { EditorTitleMore } from "./EditorTitleMore";
import { NavigationButtons } from "./NavigationButtons";
import { LocalFilePropertiesPanel } from "./LocalFilePropertiesPanel";
import { DocumentNavigationWorkspace } from "./DocumentNavigationWorkspace";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { isLocalOperationLocked, subscribeLocalOperationLocks } from "../lib/local-files/operation-lock";
import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { localFileService, resolveRelativeNode, type LocalFileSnapshot } from "../lib/local-files/service";
import { readLocalDraft, removeLocalDraft, writeLocalDraft } from "../lib/local-files/recovery";
import { localFileSessions, localFileSessionEpoch, registerLocalFileCheckpoint, registerLocalFileSaver, setLocalFileDirty } from "../lib/local-files/session";
import { localFileIdentity, readRecentLocalFiles } from "../lib/local-files/recent";
import { readLocalFilePosition, saveLocalFilePosition } from "../lib/local-files/position";
import { isLocalFileReadOnly, LOCAL_FILE_ACCESS_CHANGED_EVENT, setLocalFileReadOnly } from "../lib/local-files/access";
import type { LocalFileViewData } from "../lib/plugin-system/main-view-registry";
import { AUTO_DOCUMENT_LANGUAGE, DOCUMENT_LANGUAGE_OPTIONS, documentLanguageFromFilename, documentLanguageViewOptions, saveSourceViewLanguageOverride, sourceViewLanguageOverride } from "../lib/document-language";
import type { SourceEditorHandle } from "../lib/source-editor-handle";
import type { AppConfig } from "../types/models";
import { DocumentSourceSurface } from "./DocumentSourceSurface";
import { ToolbarIcon } from "./ToolbarIcon";
import { SourceDocumentPreview } from "./SourceDocumentPreview";
import { openLocalFileView } from "../lib/plugin-system/local-file-view";
import { useFocusEditorTools } from "../stores/useFocusEditorTools";
import { useNativeMenuActions } from "../hooks/useNativeMenuActions";
import { SourceNavigationDocument, type SourceEditRange } from "../lib/markdown-source-navigation";
import { remapLocalFileBookmarks } from "../lib/local-files/bookmark-positions";
import { shortcutTitle } from "../lib/editor-shortcuts";
import { navigationKey } from "../lib/document-navigation";
import "../styles/local-files.css";

function bookmarkStorageKey(identity: string) { return `nr:local-file-bookmarks:${identity}`; }
function symbolFoldsStorageKey(identity: string) { return `nr:local-file-symbol-folds:${identity}`; }
function localFilePosition(handle: SourceEditorHandle) {
  const view = handle.view, scrollTop = view.scrollDOM.scrollTop;
  const block = view.lineBlockAtHeight(scrollTop);
  return { offset: handle.selectionStart, scrollTop, scrollLeft: view.scrollDOM.scrollLeft, anchor: block.from, topOffset: block.top - scrollTop };
}
function loadBookmarks(identity: string): LocalLineBookmark[] {
  try {
    const value = JSON.parse(localStorage.getItem(bookmarkStorageKey(identity)) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value
      .filter(item => Number.isSafeInteger(item?.offset) && item.offset >= 0 && Number.isSafeInteger(item.line) && typeof item.label === "string")
      .map((item, index) => ({
        id: typeof item.id === "string" && item.id ? item.id : `legacy:${index}`,
        offset: item.offset, line: item.line, label: item.label,
      }));
  } catch { return []; }
}
function loadSymbolFolds(identity: string) {
  try {
    const value = JSON.parse(localStorage.getItem(symbolFoldsStorageKey(identity)) ?? "[]");
    return new Set<string>(Array.isArray(value) ? value.filter(item => typeof item === "string") : []);
  } catch { return new Set<string>(); }
}

export function LocalFileView({ data, diskChanges, onDiskNoticeTarget, onClose, fontSize, vimModeEnabled = false, useCustomContextMenu = true, showStatusBlockNumber = true, highlightActiveLine, showLineNumbers, showStatusBar, onEditorConfigChange, active, focusMode, readonlyHeadingFoldInFocusMode = true, defaultCodeBlockWrap = true, cjkLatinSpacing = true }: {
  data: Readonly<LocalFileViewData>;
  diskChanges: NineRingsDiskChanges;
  onDiskNoticeTarget: (node: HTMLDivElement | null) => void;
  onClose: () => void;
  fontSize: number;
  vimModeEnabled?: boolean;
  useCustomContextMenu?: boolean;
  showStatusBlockNumber?: boolean;
  highlightActiveLine: boolean;
  showLineNumbers: boolean;
  showStatusBar: boolean;
  onEditorConfigChange?: (patch: Partial<AppConfig>) => Promise<void>;
  active: boolean;
  focusMode: boolean;
  readonlyHeadingFoldInFocusMode?: boolean;
  defaultCodeBlockWrap?: boolean;
  cjkLatinSpacing?: boolean;
}) {
  const moreToolsPreference = useFocusEditorTools(state => state.expanded);
  const setMoreTools = useFocusEditorTools(state => state.setExpanded);
  const moreTools = moreToolsPreference ?? !focusMode;
  const identity = localFileIdentity(data);
  const diskPath = useMemo(() => {
    const rootName = readRecentLocalFiles().find(file => file.rootId === data.rootId)?.rootName;
    return rootName ? `${rootName}/${data.nodeId}` : data.nodeId;
  }, [data.rootId, data.nodeId]);
  const renameFocus = useRef(consumeRenamedFileFocus(identity));
  const editorSession = useRef<EditorState | null>(null);
  const sourceHandle = useRef<SourceEditorHandle | null>(null);
  const localViewRef = useRef<HTMLElement>(null);
  const sourceRef = useRef("");
  const renderedFlush = useRef<LocalRenderedFlush | null>(null);
  const registerRenderedFlush = useCallback((value: LocalRenderedFlush | null) => { renderedFlush.current = value; }, []);
  const [renderEpoch, setRenderEpoch] = useState(0);
  const [retainedRenderEpoch, setRetainedRenderEpoch] = useState<number>();
  const sessionEpochRef = useRef(localFileSessionEpoch);
  const [editorHandle, setEditorHandle] = useState<SourceEditorHandle | null>(null);
  const restoredScroll = useRef(false);
  const restoringPosition = useRef(false);
  const restorePositionCleanup = useRef<(() => void) | null>(null);
  const appliedSearchLocation = useRef<LocalFileViewData["location"]>();
  const searchLocation = useRef(data.location);
  searchLocation.current = data.location;
  const positionSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [source, setSource] = useState("");
  const [baseSnapshot, setBaseSnapshot] = useState<LocalFileSnapshot | null>(null);
  const diskNoticeSlot = active ? <div className="disk-change-slot" ref={onDiskNoticeTarget} /> : null;
  const [accessReadOnly, setReadOnly] = useState(() => isLocalFileReadOnly(data.rootId, data.nodeId));
  const operationLocked = useSyncExternalStore(subscribeLocalOperationLocks, () => isLocalOperationLocked(data.rootId, data.nodeId));
  const readOnly = accessReadOnly || operationLocked;
  const editing = !readOnly;
  const [preview, setPreview] = useState(() => readReadingState(`local-file:${identity}`).view === "rendered");
  const previewState = useDocumentPreview();
  const mobile = useMobileViewport();
  const viewPosition = useMarkdownViewPosition<HTMLElement>(`local-file:${identity}`, !preview, false, localViewRef);
  const renderedEditor = useRef<Editor | null>(null);
  const virtualReader = useRef<VirtualReadingHandle | null>(null);
  const bindVirtualReader = useCallback((reader: VirtualReadingHandle | null) => {
    virtualReader.current = reader;
  }, []);
  const manualReloadAnchor = useRef<ReadingAnchor>();
  const renderedReloadPosition = useRef<{ from: number; to: number; top: number; left: number }>();
  const sourceReloadSelection = useRef<{ anchor: number; head: number }>();
  const bindRendered = (next: Editor | null) => {
    renderedEditor.current = next;
    viewPosition.onRenderedReady(next);
    if (!next) return;
    if (renameFocus.current) { renameFocus.current = false; next.view.focus(); }
    const position = renderedReloadPosition.current;
    if (!position || !active) return;
    renderedReloadPosition.current = undefined;
    requestAnimationFrame(() => {
      if (renderedEditor.current !== next || next.isDestroyed) return;
      const end = next.state.doc.content.size;
      setNavigationSelection(next, { from: Math.min(position.from, end), to: Math.min(position.to, end) });
      localViewRef.current?.querySelector(".note-editor-scroll")?.scrollTo({ top: position.top, left: position.left });
    });
  };
  const sourceHandoff = useRef(false);
  const { onSourceReady, area: handoffArea } = viewPosition;
  const [saveState, setSaveState] = useState<"clean" | "dirty" | "saving" | "saved" | "error">("clean");
  const [recoveryNotice, setRecoveryNotice] = useState("");
  const [viewSwitchError, setViewSwitchError] = useState("");
  const [bookmarkSaveFailed, setBookmarkSaveFailed] = useState(false);
  const [symbolFoldsSaveFailed, setSymbolFoldsSaveFailed] = useState(false);
  const latestDraft = useRef<{ source: string; base: LocalFileSnapshot | null }>({ source: "", base: null });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [foldedSymbols, setFoldedSymbols] = useState<Set<string>>(() => loadSymbolFolds(identity));
  const [activeOffset, setActiveOffset] = useState(0);
  const [bookmarks, setBookmarks] = useState<LocalLineBookmark[]>(() => loadBookmarks(identity));
  const changeSource = (next: string, range?: SourceEditRange) => {
    const previous = sourceRef.current;
    setBookmarks(items => remapLocalFileBookmarks(items, previous, next, (item, mapOffset) => {
      const offset = mapOffset(item.offset);
      return { ...item, offset, line: next.slice(0, offset).split("\n").length };
    }, range));
    sourceRef.current = next;
    latestDraft.current.source = next;
    setSource(next);
  };
  const [reload, setReload] = useState(0);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const history = useRef<Array<{ from: number; to: number }>>([]);
  const historyIndex = useRef(-1);
  const restoringHistory = useRef(false);
  const [, refreshHistory] = useState(0);
  const detectedLanguage = documentLanguageFromFilename(data.name, source);
  const languageOverrideIdentity = `local-file:${identity}`;
  const [languageOverride, setLanguageOverride] = useState<string | null>(() => sourceViewLanguageOverride(languageOverrideIdentity));
  const language = languageOverride ?? detectedLanguage;
  const titleInput = useRef<HTMLInputElement>(null);
  const titleDraft = useDocumentTitleDraft(data.name, titleInput);
  const canRename = localFileService.canRename(data.rootId);
  const rename = async (name: string) => { renderedFlush.current?.flush(); await renameLocalDocument(data.rootId, data.nodeId, name); };
  const loadFileDetails=useCallback(async(signal:AbortSignal)=>{const value=await localFileService.fileProperties(data.rootId,data.nodeId);signal.throwIfAborted();return value;},[data.rootId,data.nodeId]);
  const fileDetails=useLocalFileDetails(identity,loadFileDetails,baseSnapshot,active);
  const fileInfo = { title: data.name, contentBytes: baseSnapshot?.size ?? fileDetails?.size ?? 0, ...localFileInfoTimes(fileDetails,baseSnapshot),
    readonly: readOnly, tags: [], path: data.nodeId, format: DOCUMENT_LANGUAGE_OPTIONS.find(item => item.value === language)?.label ?? language };


  const recordHistory = useCallback((from: number, to: number, explicit = false) => {
    const next = { from: Math.max(0, from), to: Math.max(0, to) };
    const entries = history.current;
    const current = entries[historyIndex.current];
    if (current?.from === next.from && current.to === next.to) return;
    if (!explicit && current && Math.abs(current.from - next.from) < 800) return;
    const prefix = entries.slice(0, historyIndex.current + 1);
    prefix.push(next);
    history.current = prefix.slice(-100);
    historyIndex.current = history.current.length - 1;
    refreshHistory(value => value + 1);
  }, []);
  const navigateHistory = useCallback((direction: -1 | 1) => {
    const nextIndex = historyIndex.current + direction;
    const target = history.current[nextIndex];
    if (!target) return;
    historyIndex.current = nextIndex;
    restoringHistory.current = true;
    const handle = sourceHandle.current;
    if (handle) {
      handle.setSelectionRange(Math.min(target.from, handle.value.length), Math.min(target.to, handle.value.length));
      handle.scrollToOffset(Math.min(target.from, handle.value.length), true);
      setActiveOffset(Math.min(target.from, handle.value.length));
    } else if (renderedEditor.current) {
      const revision = new SourceNavigationDocument(sourceRef.current, [], { sourceLanguage: "markdown" });
      const block = revision.blockAt(Math.min(target.from, sourceRef.current.length));
      if (block) {
        renderedEditor.current.commands.setTextSelection(block.position + 1);
        renderedEditor.current.commands.scrollIntoView();
      }
    }
    requestAnimationFrame(() => { restoringHistory.current = false; });
    refreshHistory(value => value + 1);
  }, []);
  const navigationControls = <NavigationButtons
    availability={{ back: historyIndex.current > 0, forward: historyIndex.current >= 0 && historyIndex.current < history.current.length - 1 }}
    onNavigate={navigateHistory}
  />;
  useEffect(() => {
    if (!active) return;
    const blocked = () => Boolean(document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], .settings-overlay'));
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || blocked()) return;
      const direction = navigationKey(event);
      if (direction === null) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) navigateHistory(direction);
    };
    const mouse = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "mouseup" && !blocked()) navigateHistory(event.button === 3 ? -1 : 1);
    };
    window.addEventListener("keydown", key, true);
    for (const name of ["mousedown", "mouseup", "auxclick"] as const) window.addEventListener(name, mouse, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      for (const name of ["mousedown", "mouseup", "auxclick"] as const) window.removeEventListener(name, mouse, true);
    };
  }, [active, navigateHistory]);

  latestDraft.current = { source, base: baseSnapshot };
  const saveBusy = useRef(false);
  const savingOperation = useRef(false);
  const currentSource = useCallback(() => {
    renderedFlush.current?.flush();
    return sourceRef.current;
  }, []);
  saveBusy.current = saveState === "saving";
  useEffect(() => registerLocalFileCheckpoint(identity, async () => {
    renderedFlush.current?.flush();
    const handle = sourceHandle.current;
    if (handle && !restoringPosition.current && handle.view.scrollDOM.clientHeight > 0) {
      saveLocalFilePosition(identity, localFilePosition(handle));
      localFileSessions.set(identity, { state: handle.view.state, scrollTop: handle.view.scrollDOM.scrollTop, scrollLeft: handle.view.scrollDOM.scrollLeft, source: handle.value, scrollSnapshot: handle.view.scrollSnapshot() });
    }
    await checkpointLocalSource({
      identity,
      drafts: { write: writeLocalDraft, remove: removeLocalDraft },
      read: () => ({ source: currentSource(), base: latestDraft.current.base }),
      isSaving: () => savingOperation.current,
    });
  }), [identity, currentSource]);
  useEffect(() => {
    setLocalFileDirty(identity, Boolean(baseSnapshot && source !== baseSnapshot.source) || saveState === "saving" || Boolean(renderedFlush.current?.pending()));
    return () => setLocalFileDirty(identity, false);
  }, [identity, saveState, baseSnapshot, source]);

  useEffect(() => {
    const sync = (event: Event) => {
      const changed = (event as CustomEvent<{ rootId?: string; nodeId?: string }>).detail;
      if (changed?.rootId !== data.rootId) return;
      const changedNode = changed.nodeId ?? "";
      const prefix = changedNode ? `${changedNode}/` : "";
      if (data.nodeId === changedNode || data.nodeId.startsWith(prefix) || changedNode.startsWith(`${data.nodeId}/`)) {
        const next = isLocalFileReadOnly(data.rootId, data.nodeId);
        setReadOnly(next);
        if (next && sourceRef.current !== baseSnapshot?.source)
          setRecoveryNotice("此路径已设为只读；未保存的编辑仍保留在本机草稿中。取消只读后可继续保存。");
      }
    };
    window.addEventListener(LOCAL_FILE_ACCESS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(LOCAL_FILE_ACCESS_CHANGED_EVENT, sync);
  }, [baseSnapshot?.source, data.nodeId, data.rootId]);

  useEffect(() => {
    setBookmarks(loadBookmarks(identity));
    setActiveOffset(0);
    setFoldedSymbols(loadSymbolFolds(identity));
    setLanguageOverride(sourceViewLanguageOverride(languageOverrideIdentity));
    history.current = [];
    historyIndex.current = -1;
    restoringHistory.current = false;
    refreshHistory(value => value + 1);
  }, [identity, languageOverrideIdentity]);
  useEffect(() => {
    try {
      localStorage.setItem(bookmarkStorageKey(identity), JSON.stringify(bookmarks));
      setBookmarkSaveFailed(false);
    } catch {
      setBookmarkSaveFailed(true);
    }
  }, [bookmarks, identity]);
  useEffect(() => {
    try {
      localStorage.setItem(symbolFoldsStorageKey(identity), JSON.stringify([...foldedSymbols]));
      setSymbolFoldsSaveFailed(false);
    } catch {
      setSymbolFoldsSaveFailed(true);
    }
  }, [foldedSymbols, identity]);
  useEffect(() => {
    let disposed = false;
    const cached = localFileSessions.get(identity);
    const previous = reload ? undefined : diskChanges.baselines.get(identity)?.snapshot;
    const anchor = manualReloadAnchor.current;
    manualReloadAnchor.current = undefined;
    setLoading(true); setError(""); setBaseSnapshot(null); restoredScroll.current = false; latestDraft.current.base = null;
    const read = localFileService.readSnapshot(data.rootId, data.nodeId)
      .then(snapshot => ({ snapshot, issue: "" }))
      .catch(reason => {
        if (!previous) throw reason;
        return { snapshot: previous, issue: `本地文件不可访问：${String(reason)}` };
      });
    void read.then(async ({ snapshot, issue }) => {
      if (disposed) return;
      const draft = await readLocalDraft(identity).catch(() => null);
      if (disposed) return;
      const recovered = draft?.source !== undefined;
      const diskBase = draft ? snapshot : previous ?? snapshot;
      const shown = draft?.source ?? diskBase.source;
      const base = draft && draft.source !== snapshot.source && draft.baseRevision !== snapshot.revision
        ? { ...snapshot, source: draft.baseSource, revision: draft.baseRevision, bom: draft.bom, lineEnding: draft.lineEnding }
        : diskBase;
      if (anchor) handoffReadingAnchor(`local-file:${identity}`, anchor);
      editorSession.current = cached?.source === shown ? cached.state : null;
      sourceRef.current = shown;
      latestDraft.current = { source: shown, base };
      setBaseSnapshot(base);
      diskChanges.baselines.set(identity, { snapshot: base, dirty: shown !== base.source });
      if (!issue) {
        if (base.revision !== snapshot.revision) {
          diskChanges.record({ id: identity, name: data.name, path: diskPath, disk: snapshot, dirty: shown !== base.source });
        } else diskChanges.clear(identity);
      }
      setRenderEpoch(value => value + 1);
      setSource(shown);
      setSaveState(shown === base.source ? "clean" : "dirty");
      if (issue) setRecoveryNotice(issue);
      else if (recovered) {
        if (draft.source === snapshot.source) {
          setRecoveryNotice("恢复草稿与磁盘内容一致，文件已保存。");
          void removeLocalDraft(identity).catch(() => {});
        } else {
          setRecoveryNotice(draft.baseRevision === snapshot.revision ? "已恢复未保存的本机编辑草稿。" : "发现上次未保存草稿，磁盘文件已变化；请比较后决定保留哪一份。");
        }
      }
      setLoading(false);
    }).catch(reason => { if (!disposed) { setError(String(reason)); setLoading(false); } });
    return () => { disposed = true; };
  }, [data.rootId, data.nodeId, data.name, identity, diskChanges, diskPath, reload]);
  useEffect(() => {
    if (!baseSnapshot || source === baseSnapshot.source) { setSaveState(current => current === "saving" || current === "saved" ? current : "clean"); return; }
    setSaveState(current => current === "saving" ? current : "dirty");
    const timer = window.setTimeout(() => {
      void writeLocalDraft({ identity, source, baseSource: baseSnapshot.source, baseRevision: baseSnapshot.revision, bom: baseSnapshot.bom, lineEnding: baseSnapshot.lineEnding, savedAt: Date.now() }).then(() => setRecoveryNotice("未保存编辑已暂存到本机。"), () => setRecoveryNotice("本机恢复草稿暂存失败；请尽快保存文件。"));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [baseSnapshot, identity, source]);
  useEffect(() => () => {
    const current = latestDraft.current;
    if (current.base && current.source !== current.base.source) {
      void writeLocalDraft({ identity, source: current.source, baseSource: current.base.source, baseRevision: current.base.revision, bom: current.base.bom, lineEnding: current.base.lineEnding, savedAt: Date.now() }).catch(() => {});
    }
  }, [identity]);
  useEffect(() => {
    const location = data.location;
    if (!location || appliedSearchLocation.current === location || loading || !baseSnapshot || !editorHandle || preview) return;
    if (location.revision !== baseSnapshot.revision || sourceRef.current !== baseSnapshot.source) {
      setRecoveryNotice("文件在搜索后已变化或存在未保存编辑，未按旧位置跳转；请保存后重新搜索。");
      appliedSearchLocation.current = location;
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (sourceHandle.current !== editorHandle) return;
      appliedSearchLocation.current = location;
      const from = Math.min(location.from, editorHandle.value.length), to = Math.min(location.to, editorHandle.value.length);
      editorHandle.setSelectionRange(from, to); editorHandle.scrollToOffset(from, true); setActiveOffset(from);
    });
    return () => cancelAnimationFrame(frame);
  }, [data.location, loading, baseSnapshot, editorHandle, preview]);
  useEffect(() => { if (data.location) setPreview(false); }, [data.location]);
  const locallyChanged = Boolean(baseSnapshot && (source !== baseSnapshot.source || saveState === "dirty" || saveState === "saving"));
  useEffect(() => {
    if (baseSnapshot) diskChanges.baselines.set(identity, { snapshot: baseSnapshot, dirty: locallyChanged });
  }, [baseSnapshot, locallyChanged, identity, diskChanges]);
  useDiskChange({
    store: diskChanges,
    id: identity,
    name: data.name,
    path: diskPath,
    active,
    retain: true,
    enabled: !loading && Boolean(baseSnapshot),
    dirty: locallyChanged,
    baseline: () => latestDraft.current.base,
    canCheck: () => !savingOperation.current && !operationLocked && !sourceHandle.current?.view.composing && !renderedEditor.current?.view.composing,
    stat: () => localFileService.stat(data.rootId, data.nodeId),
    watch: {
      key: identity,
      subscribe: (signal, notify) => localFileService.watch(data.rootId, data.nodeId, true, signal, notify),
    },
    read: () => localFileService.readSnapshot(data.rootId, data.nodeId),
    readCurrent: currentSource,
    saveCopy: () => { void saveCopy(); },
    canOverwrite: () => editing && !savingOperation.current && localFileService.canSaveOriginal(data.rootId),
    canDiscard: true,
    overwrite: snapshot => { void save(snapshot); },
    apply(next, baseline) {
      if (next.source !== baseline.source) {
        const handle = sourceHandle.current;
        if (handle && handle.view.scrollDOM.clientHeight) {
          saveLocalFilePosition(identity, localFilePosition(handle));
          sourceReloadSelection.current = handle.view.state.selection.main;
        }
        const rendered = renderedEditor.current;
        const scroller = localViewRef.current?.querySelector(".note-editor-scroll");
        if (rendered && scroller?.clientHeight) {
          const { from, to } = rendered.state.selection;
          renderedReloadPosition.current = { from, to, top: scroller.scrollTop, left: scroller.scrollLeft };
        }
        const anchor = virtualReader.current?.capture();
        if (anchor) handoffReadingAnchor(`local-file:${identity}`, anchor);
        editorSession.current = null;
        setRenderEpoch(value => value + 1);
        changeSource(next.source);
      }
      latestDraft.current = { source: next.source, base: next };
      diskChanges.baselines.set(identity, { snapshot: next, dirty: false });
      setBaseSnapshot(next); setSaveState("clean"); setError("");
      void removeLocalDraft(identity).catch(reason => setRecoveryNotice(`本机恢复草稿清理失败：${String(reason)}`));
    },
    onRead() { setRecoveryNotice(notice => notice.startsWith("本地文件不可访问：") ? "" : notice); },
    onError(reason) { if (active) setRecoveryNotice(`本地文件不可访问：${String(reason)}`); },
  });
  const bindHandle = useCallback((handle: SourceEditorHandle | null) => {
    const previous = sourceHandle.current;
    if (!handle && previous && !restoringPosition.current && sessionEpochRef.current === localFileSessionEpoch) {
      const visible = previous.view.scrollDOM.clientHeight > 0;
      const position = visible ? localFilePosition(previous) : readLocalFilePosition(identity);
      const saved = localFileSessions.get(identity);
      if (visible && position) saveLocalFilePosition(identity, position);
      localFileSessions.delete(identity);
      localFileSessions.set(identity, { state: previous.view.state, source: sourceRef.current, scrollTop: position?.scrollTop ?? saved?.scrollTop ?? 0, scrollLeft: position?.scrollLeft ?? saved?.scrollLeft ?? 0, scrollSnapshot: visible ? previous.view.scrollSnapshot() : saved?.source === sourceRef.current ? saved.scrollSnapshot : undefined });
      while (localFileSessions.size > 3) localFileSessions.delete(localFileSessions.keys().next().value!);
    }
    sourceHandle.current = handle;
    handoffArea.current = handle;
    onSourceReady(handle);
    setEditorHandle(handle);
    if (handle && renameFocus.current) { renameFocus.current = false; requestAnimationFrame(() => { if (sourceHandle.current === handle) handle.focus(); }); }
    if (!handle) {
      restorePositionCleanup.current?.(); restorePositionCleanup.current = null;
      restoredScroll.current = false; restoringPosition.current = false; return;
    }
    if (sourceHandoff.current) { sourceHandoff.current = false; restoredScroll.current = true; return; }
    const requested = searchLocation.current, base = latestDraft.current.base;
    if (requested && requested !== appliedSearchLocation.current && requested.revision === base?.revision && sourceRef.current === base.source) return;
    const cached = localFileSessions.get(identity);
    if (restoredScroll.current) return;
    const position = readLocalFilePosition(identity);
    const pendingSelection = sourceReloadSelection.current;
    sourceReloadSelection.current = undefined;
    const memory = !pendingSelection && cached?.source === sourceRef.current ? cached : null;
    if (!memory && !position) return;
    restoredScroll.current = true; restoringPosition.current = true;
    const view = handle.view;
    let cancelled = false;
    const detach = () => {
      view.dom.removeEventListener("wheel", cancel, true);
      view.dom.removeEventListener("pointerdown", cancel, true);
      view.dom.removeEventListener("keydown", cancel, true);
    };
    const cancel = () => { cancelled = true; restoringPosition.current = false; detach(); };
    restorePositionCleanup.current = () => { cancelled = true; detach(); };
    view.dom.addEventListener("wheel", cancel, { capture: true, passive: true });
    view.dom.addEventListener("pointerdown", cancel, true);
    view.dom.addEventListener("keydown", cancel, true);
    const current = () => !cancelled && sourceHandle.current === handle && handle.view === view && view.dom.isConnected;
    if (memory?.scrollSnapshot) view.dispatch({ effects: memory.scrollSnapshot });
    else if (position) {
      const offset = Math.max(0, Math.min(view.state.doc.length, position.offset));
      const anchor = Number.isSafeInteger(position.anchor) ? Math.max(0, Math.min(view.state.doc.length, position.anchor!)) : null;
      view.dispatch({ selection: pendingSelection ? { anchor: Math.min(view.state.doc.length, pendingSelection.anchor), head: Math.min(view.state.doc.length, pendingSelection.head) } : { anchor: offset }, ...(anchor !== null ? { effects: EditorView.scrollIntoView(anchor, { y: "start", yMargin: Number.isFinite(position.topOffset) ? position.topOffset : 0 }) } : {}) });
    }
    // Let the initial reveal finish before applying the within-line offset.
    // CodeMirror processes scroll targets after measurement writes.
    view.requestMeasure({ read: () => null, write: () => queueMicrotask(() => {
      if (!current()) return;
      view.requestMeasure({
        read: () => position?.anchor !== undefined && Number.isSafeInteger(position.anchor) && Number.isFinite(position.topOffset)
          ? view.lineBlockAt(Math.max(0, Math.min(view.state.doc.length, position.anchor))).top - position.topOffset!
          : memory?.scrollTop ?? position?.scrollTop ?? 0,
        write: top => {
          if (!current()) return;
          if (!memory?.scrollSnapshot) {
            view.scrollDOM.scrollTop = top;
            view.scrollDOM.scrollLeft = memory?.scrollLeft ?? position?.scrollLeft ?? 0;
            view.dispatch({ effects: view.scrollSnapshot() });
          }
          detach(); restorePositionCleanup.current = null;
          restoringPosition.current = false;
        },
      });
    }) });
  }, [identity, handoffArea, onSourceReady]);
  useEffect(() => {
    if (!editorHandle) return;
    const persistPosition = () => {
      // Passive effect cleanup can run after CodeMirror has removed its scroller.
      if (!editorHandle.view.dom.isConnected || !editorHandle.view.scrollDOM.clientHeight || restoringPosition.current || sessionEpochRef.current !== localFileSessionEpoch) return;
      saveLocalFilePosition(identity, localFilePosition(editorHandle));
    };
    const schedulePositionSave = () => {
      if (positionSaveTimer.current !== null) clearTimeout(positionSaveTimer.current);
      positionSaveTimer.current = setTimeout(persistPosition, 180);
    };
    const sync = () => {
      const selection = editorHandle.view.state.selection.main;
      setActiveOffset(selection.from);
      if (!restoringHistory.current) recordHistory(selection.from, selection.to);
      schedulePositionSave();
    };
    sync();
    editorHandle.addEventListener("select", sync);
    editorHandle.addEventListener("keyup", sync);
    editorHandle.addEventListener("click", sync);
    editorHandle.view.scrollDOM.addEventListener("scroll", schedulePositionSave, { passive: true });
    window.addEventListener("pagehide", persistPosition);
    return () => {
      if (positionSaveTimer.current !== null) clearTimeout(positionSaveTimer.current);
      persistPosition();
      editorHandle.removeEventListener("select", sync);
      editorHandle.removeEventListener("keyup", sync);
      editorHandle.removeEventListener("click", sync);
          editorHandle.view.scrollDOM.removeEventListener("scroll", schedulePositionSave);
      window.removeEventListener("pagehide", persistPosition);
    };
  }, [editorHandle, identity, recordHistory]);

  const jump = (offset: number) => {
    const handle = sourceHandle.current;
    if (!handle) return;
    const at = Math.max(0, Math.min(handle.value.length, offset));
    const current = handle.view.state.selection.main;
    recordHistory(current.from, current.to, true);
    handle.setSelectionRange(at, at); handle.scrollToOffset(at, true); setActiveOffset(at); handle.focus();
    recordHistory(at, at, true);
  };
  const save = useCallback(async (overwriteExternal?: LocalFileSnapshot) => {
    if (savingOperation.current) return false;
    if (isLocalFileReadOnly(data.rootId, data.nodeId)) {
      setError("此本地文件当前为只读。请先在文件树右键菜单中切换为可编辑。");
      return false;
    }
    if (!editing) return;
    const base = overwriteExternal ?? baseSnapshot;
    if (!base) return;
    savingOperation.current = true;
    setSaveState("saving"); setError("");
    try {
      const savingSource = currentSource();
      const result = await saveLocalSource({
        submitted: savingSource, base,
        currentSource,
        write: (text, snapshot) => localFileService.write(data.rootId, data.nodeId, text, snapshot),
        committed: saved => { latestDraft.current.base = saved; setBaseSnapshot(saved); diskChanges.clear(identity); diskChanges.dismissSaveConflict(identity); },
        clearDraft: () => removeLocalDraft(identity),
        keepDraft: (text, saved) => writeLocalDraft({ identity, source: text, baseSource: saved.source, baseRevision: saved.revision, bom: saved.bom, lineEnding: saved.lineEnding, savedAt: Date.now() }),
      });
      setSaveState(result.clean ? "saved" : "dirty");
      setRecoveryNotice(result.recoveryIssue || (result.clean ? "文件已保存到磁盘。" : "已保存提交时的内容；之后的编辑仍未保存。"));
      window.setTimeout(() => setSaveState(current => current === "saved" ? "clean" : current), 1800);
      return result.clean && !result.recoveryIssue;
    } catch (reason) {
      const message = String(reason);
      setSaveState("error");
      if (message.includes("STALE_REVISION")) {
        const latest = await localFileService.readSnapshot(data.rootId, data.nodeId).catch(() => null);
        if (diskChanges.actions.has(identity)) diskChanges.reportSaveConflict({ id: identity, name: data.name, path: diskPath }, latest);
      } else setError(message);
      return false;
    } finally {
      savingOperation.current = false;
    }
  }, [baseSnapshot, currentSource, data.name, data.nodeId, data.rootId, diskChanges, diskPath, editing, identity]);
  useEffect(() => registerLocalFileSaver(identity, async () => {
    if (saveBusy.current) throw new Error("文件正在保存，请稍后重试");
    return (await save()) === true;
  }), [identity, save]);
  const saveCopy = async () => {
    renderedFlush.current?.flush();
    const copySource = sourceRef.current;
    try {
      const result = await localFileService.saveAs(data.name, copySource, baseSnapshot);
      if (result === "saved") { setRecoveryNotice("已另存为副本；原文件未改变。"); return; }
      if (result === "cancelled") return;
    } catch (reason) { setError(`另存为失败：${String(reason)}`); return; }
    try { downloadLocalSource(data.name, copySource, baseSnapshot); }
    catch (cause) { setError(String(cause)); return; }
    setRecoveryNotice("已下载当前内容副本；原文件未改变。");
  };
  useEffect(() => {
    const view = editorHandle?.view;
    if (!view) return;
    const handler = (event: KeyboardEvent) => {
      if (editing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void save(); }
    };
    view.dom.addEventListener("keydown", handler);
    return () => view.dom.removeEventListener("keydown", handler);
  }, [editorHandle, editing, save]);
  const isMarkdown = language === "markdown";
  const isMermaid = language === "mermaid";
  const isFlow = language === "flow";
  useEffect(() => { if (!isMarkdown && !isMermaid && !isFlow) setPreview(false); }, [isMarkdown, isMermaid, isFlow]);
  const navigationRevision = useMemo(() => new SourceNavigationDocument(source, [], { sourceLanguage: language }), [source, language]);
  const navigationBookmarks = useMemo(() => bookmarks.map(bookmark => ({ id: bookmark.id, position: bookmark.offset, offset: bookmark.offset, blockNumber: bookmark.line, label: bookmark.label, preview: bookmark.label })), [bookmarks]);
  const scrollLocalDocumentTo = (target: "top" | "middle" | "bottom") => {
    const scroller = preview ? localViewRef.current?.querySelector<HTMLElement>(".local-file-preview") : sourceHandle.current?.view.scrollDOM;
    if (!scroller) return;
    const maximum = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTo({ top: target === "top" ? 0 : target === "middle" ? maximum / 2 : maximum, behavior: "auto" });
  };
  const [linkError, setLinkError] = useState("");
  const headingNavigation = useRef<((fragment: string) => boolean) | null>(null);
  const [headingReady, setHeadingReady] = useState(false);
  const bindHeadingNavigation = useCallback((navigate: ((fragment: string) => boolean) | null) => {
    headingNavigation.current = navigate;
    setHeadingReady(Boolean(navigate));
  }, []);
  const jumpToFragment = (fragment: string) => {
    const jumpRendered = headingNavigation.current;
    if (preview && jumpRendered?.(fragment)) return;
    if (!preview && sourceHandle.current) {
      const offset = markdownAnchorOffsets(sourceRef.current).get(fragment);
      if (offset !== undefined) {
        const editor = sourceHandle.current;
        const current = editor.view.state.selection.main;
        recordHistory(current.from, current.to, true);
        editor.revealOffset(offset);
        recordHistory(offset, offset, true);
        return;
      }
    }
    setLinkError(`找不到标题或锚点“${fragment}”`);
  };
  const applyFragment = useRef(jumpToFragment);
  applyFragment.current = jumpToFragment;
  const appliedFragment = useRef<Readonly<LocalFileViewData>>();
  useEffect(() => {
    if (!active || !baseSnapshot || !data.headingFragment || appliedFragment.current === data
      || (preview ? !headingReady : !editorHandle)) return;
    const frame = requestAnimationFrame(() => {
      appliedFragment.current = data;
      applyFragment.current(data.headingFragment!);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, baseSnapshot, data, editorHandle, headingReady, preview]);
  const canOpenFileLink = (href: string) => canFollowMarkdownLink(href) && !/^[a-z][a-z0-9+.-]*:/i.test(href);
  const openMarkdownLink = async (href: string) => {
    setLinkError("");
    try {
      const target = localMarkdownLink(data.nodeId, href);
      if (target.node === data.nodeId) {
        if (target.fragment) jumpToFragment(target.fragment);
        else scrollLocalDocumentTo("top");
        return;
      }
      await localFileService.stat(data.rootId, target.node);
      openLocalFileView({ rootId: data.rootId, nodeId: target.node, name: target.node.split("/").pop()!, headingFragment: target.fragment });
    } catch (cause) { setLinkError(String(cause)); }
  };
  const openRelative = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element) || event.target.closest(".document-image-actions")) return;
    const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
    if (!anchor || !event.currentTarget.contains(anchor)) return;
    const href = anchor.getAttribute("href") ?? "";
    if (!href || !canOpenFileLink(href)) return;
    if (!href.startsWith("#") && !/\.(?:md|markdown)(?:[?#]|$)/i.test(href)) {
      if (href.startsWith("/")) return;
      event.preventDefault(); event.stopPropagation();
      try {
        const nodeId = resolveRelativeNode(data.nodeId, href);
        openLocalFileView({ rootId: data.rootId, nodeId, name: nodeId.split("/").pop()! });
      } catch (cause) { setLinkError(String(cause)); }
      return;
    }
    event.preventDefault();
    if (!readOnly && !isPrimaryShortcutModifier(event)) return;
    event.stopPropagation();
    void openMarkdownLink(href);
  };
  const resolveResource = useCallback(async (href: string) => {
    if (isDirectMarkdownImageSource(href)) return null;
    const node = localMarkdownImageNode(data.nodeId, href);
    return node ? localFileService.readImageAsset(data.rootId, node) : "";
  }, [data.rootId, data.nodeId]);
  const changeView = () => {
    const rendered = !preview;
    try {
      prepareLocalMarkdownView({
        rendered, readSource: currentSource, position: viewPosition,
        readRenderedSelection: () => {
          const editor = renderedEditor.current;
          return editor ? activeLinePluginKey.getState(editor.state)?.readingBlockPosition ?? editor.state.selection.from : virtualReader.current?.capture().position;
        },
        persist: () => patchReadingState(`local-file:${identity}`, { view: rendered ? "rendered" : "source" }),
      });
      // Retain only an already opened editable session, never a virtual
      // reader or a document from before a disk reload.
      if (!rendered && editing && renderedEditor.current) setRetainedRenderEpoch(renderEpoch);
      sourceHandoff.current = !rendered;
      setViewSwitchError("");
      setPreview(rendered);
    } catch (cause) {
      setViewSwitchError(`无法切换 Markdown 视图：${String(cause)}`);
    }
  };
  useNativeMenuActions({
    "view.tools": { run: () => setMoreTools(!moreTools), checked: moreTools },
    "document.source": { run: isMarkdown ? changeView : () => setPreview(value => !value), checked: !preview, enabled: !loading && (isMarkdown || isMermaid || isFlow) },
    "document.readonly": { run: () => setLocalFileReadOnly(data.rootId, data.nodeId, !readOnly), checked: readOnly, enabled: !loading && !operationLocked },
  }, active);
  useEffect(() => {
    if (!propertiesOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setPropertiesOpen(false);
    };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [propertiesOpen]);
  const toggleBookmark = (offset?: number) => {
    const at = Math.max(0, Math.min(source.length, offset ?? sourceHandle.current?.selectionStart ?? activeOffset));
    const from = at > 0 ? source.lastIndexOf("\n", at - 1) + 1 : 0;
    const number = source.slice(0, from).split("\n").length;
    const end = source.indexOf("\n", from);
    const text = source.slice(from, end === -1 ? source.length : end);
    setBookmarks(current => {
      const existing = current.find(item => item.line === number);
      if (existing) return current.filter(item => item !== existing);
      return [...current, { id: crypto.randomUUID(), offset: from, line: number, label: text.trim() || `第 ${number} 行` }].sort((left, right) => left.offset - right.offset);
    });
  };
  const fileNotices = <>
    {linkError && <p role="alert" className="local-files-message">{linkError}</p>}
    {viewSwitchError && <p role="alert" className="local-files-message">{viewSwitchError}</p>}
    {bookmarkSaveFailed && <p role="status" className="local-files-message">书签未能保存到本机，请检查存储空间或权限。</p>}
    {symbolFoldsSaveFailed && <p role="status" className="local-files-message">源码符号折叠状态未能保存到本机，请检查存储空间或权限。</p>}
    {recoveryNotice && <p role="status" className="local-files-message">{recoveryNotice}<button type="button" onClick={() => setRecoveryNotice("")} aria-label="关闭提示">×</button></p>}
    {loading && <p role="status" className="local-files-message">正在读取文件…</p>}
    {error && <p role="alert" className="local-files-message">{error}</p>}
  </>;
  const propertiesPanel = propertiesOpen ? <LocalFilePropertiesPanel info={fileInfo} onClose={() => setPropertiesOpen(false)} /> : null;
  const secondaryTitleActions = <EditorTitleMore>
    <button type="button" className="btn-icon" aria-label="另存为副本" title="另存为副本" onClick={saveCopy}><ToolbarIcon name="download" /></button>
    <button type="button" className="btn-icon" aria-label="重新读取原文件" title="重新读取原文件" disabled={loading} onClick={() => {
      renderedFlush.current?.flush();
      manualReloadAnchor.current = virtualReader.current?.capture();
      editorSession.current = null;
      setReload(value => value + 1);
    }}><ToolbarIcon name="refresh" /></button>
  </EditorTitleMore>;
  const hasLoadedDocument = !loading && baseSnapshot !== null;
  const showingMarkdown = preview && isMarkdown && hasLoadedDocument;
  return <section ref={localViewRef} className="local-file-view" aria-label="本地文件工作区" data-properties-open={propertiesOpen || undefined} data-tools-hidden={(!showingMarkdown && !moreTools) || undefined}>
    {showingMarkdown && fileNotices}
    {isMarkdown && hasLoadedDocument && (preview || retainedRenderEpoch === renderEpoch) && <div hidden={!preview} style={preview ? { display: "contents" } : undefined}>
    <LocalMarkdownWorkspace separateTitle afterTitle={preview && diskNoticeSlot} key={`${identity}:${renderEpoch}`} identity={identity} source={source} title={data.name} active={active && preview}
      allowVirtualReading={accessReadOnly && !locallyChanged} bindVirtualReader={bindVirtualReader}
      toolbarPreference={{ expanded: moreToolsPreference, setExpanded: setMoreTools }}
      readonly={readOnly || !preview || !active} focusMode={focusMode} fontSize={fontSize} vimModeEnabled={vimModeEnabled} useCustomContextMenu={useCustomContextMenu} showStatusBlockNumber={showStatusBlockNumber} highlightActiveLine={highlightActiveLine}
      showLineNumbers={showLineNumbers} showStatusBar={showStatusBar} defaultCodeBlockWrap={defaultCodeBlockWrap}
      cjkLatinSpacing={cjkLatinSpacing} readonlyHeadingFoldInFocusMode={readonlyHeadingFoldInFocusMode}
      onEditorConfigChange={onEditorConfigChange} onRename={canRename && !readOnly ? rename : undefined} onOpenProperties={() => setPropertiesOpen(value => !value)} info={fileInfo} navigationControls={navigationControls} bookmarks={bookmarks} onBookmarksChange={setBookmarks}
      onSourceChange={value => { changeSource(value); setSaveState(current => current === "saving" ? current : value === baseSnapshot.source ? "clean" : "dirty"); }}
      onPending={() => { setSaveState(current => current === "saving" ? "saving" : "dirty"); setLocalFileDirty(identity, true); }}
      onRegisterFlush={registerRenderedFlush} onEditorReady={bindRendered} onClick={openRelative} onOpenLink={href => void openMarkdownLink(href)} canOpenLink={canOpenFileLink} bindHeadingNavigation={bindHeadingNavigation} resolveResource={resolveResource}
      onSelectionChange={selection => {
        if (!preview || !active || restoringHistory.current) return;
        const revision = new SourceNavigationDocument(sourceRef.current, [], { sourceLanguage: "markdown" });
        recordHistory(revision.offsetAt(selection.from), revision.offsetAt(selection.to));
      }}
      onReadonlyChange={operationLocked ? undefined : value => setLocalFileReadOnly(data.rootId, data.nodeId, value)} saveStatus={saveState}
      viewToggle={<button type="button" className="focus-btn" aria-label="显示源码" title="切换到源码模式" onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onClick={changeView}><ToolbarIcon name="code" /></button>}
      titleActions={<>
        {editing && <button type="button" className="focus-btn" aria-label="保存文件" title="保存到原文件" disabled={!localFileService.canSaveOriginal(data.rootId) || saveState === "saving" || (source === baseSnapshot.source && !renderedFlush.current?.pending())} onClick={() => void save()}><ToolbarIcon name="save" /></button>}
        {secondaryTitleActions}
        <button type="button" className="focus-btn" aria-label="返回原视图" title="返回原视图" onClick={onClose}><ToolbarIcon name="chevronLeft" /></button>
      </>}
    />
    </div>}
    {!showingMarkdown && <DocumentNavigationWorkspace key={identity} origin="local" active={active && !preview && hasLoadedDocument} className="local-file-workspace"
      revision={navigationRevision} sourceHandle={preview ? null : editorHandle} currentOffset={activeOffset} bookmarkItems={navigationBookmarks}
      symbolFoldIds={foldedSymbols} onSymbolFoldIdsChange={setFoldedSymbols} onScrollDocument={scrollLocalDocumentTo}
      onJump={jump} onToggleBookmark={toggleBookmark}
      onRemoveBookmark={id => setBookmarks(current => current.filter(item => item.id !== id))}
      onRenameBookmark={(id, label) => setBookmarks(current => current.map(item => item.id === id ? { ...item, label: label.trim() || source.split("\n")[item.line - 1]?.trim() || `第 ${item.line} 行` } : item))}>
      {controls => <>
    <DocumentTitleBar className="local-files-toolbar local-file-titlebar"><DocumentAccessToggle readonly={readOnly} disabled={operationLocked} title={operationLocked ? "正在执行文件操作，暂时只读" : editing ? "设为只读" : "允许编辑"} aria-label={editing ? "设为只读" : "允许编辑"} onClick={() => setLocalFileReadOnly(data.rootId, data.nodeId, !readOnly)} /><DocumentTitleField title={data.name} value={titleDraft.draft} inputRef={titleInput} preview={readOnly || !canRename} readonly={readOnly}
      onValueChange={titleDraft.setDraft} onFinish={titleDraft.finish} onCommit={rename} onEnter={() => sourceHandle.current?.focus()} onOpenProperties={() => setPropertiesOpen(value => !value)} info={fileInfo} /><span>{saveState === "saving" ? "正在保存…" : saveState === "dirty" ? "未保存" : saveState === "saved" ? "已保存" : saveState === "error" ? "保存失败" : "本地文件 · 不参与备份"}</span>
      {editing && <button type="button" className="btn-icon" title={localFileService.canSaveOriginal(data.rootId) ? "保存到原文件（⌘S / Ctrl+S）" : "目录快照不能覆盖原文件，请另存为"} aria-label="保存文件" disabled={!baseSnapshot || !localFileService.canSaveOriginal(data.rootId) || saveState === "saving" || source === baseSnapshot.source} onClick={() => void save()}><ToolbarIcon name="save" /></button>}
      {(isMarkdown || isMermaid || isFlow) && <button type="button" className="btn-icon" title={preview ? "切换到源码模式" : "切换到渲染模式（编辑请使用源码）"} aria-label={preview ? "显示源码" : "渲染"} aria-pressed={preview} onClick={isMarkdown ? changeView : () => setPreview(value => !value)}><ToolbarIcon name={preview ? "code" : "eye"} /></button>}
      {(!preview || isMarkdown) && <MoreToolsButton className="btn-icon" title={shortcutTitle("view.tools", "更多工具")} expanded={moreTools} onToggle={() => setMoreTools(!moreTools)} />}
      {!preview && !mobile && (isMarkdown || isMermaid || isFlow) && <DocumentPreviewControls state={previewState} />}
      {!preview && controls}
      {secondaryTitleActions}
      <button type="button" className="btn-icon" title="返回原视图" aria-label="返回原视图" onClick={onClose}><ToolbarIcon name="chevronLeft" /></button>
    </DocumentTitleBar>
    {diskNoticeSlot}
    {fileNotices}
    {hasLoadedDocument && <>
      <div className="local-file-editor-shell" data-workspace-panel-start>{preview ? isMermaid || isFlow ? <SourceDocumentPreview language={language} source={source} fontSize={fontSize} className="local-file-preview" /> : <div className="editor-content local-file-preview"><p role="alert">暂时无法渲染，源码已保留，可切回源码模式。</p><pre>{source}</pre></div> : <DocumentSourceSurface editor={{
        value: source, readonly: !editing, contextMenuEnabled: true, onToggleLineBookmark: toggleBookmark, onOpenLink: href => void openMarkdownLink(href), canOpenLink: canOpenFileLink,
        areaRef: sourceHandle, onReady: bindHandle, session: editorSession,
        onChange: changeSource,
        fontSize, highlightActiveLine, showLineNumbers, showStatusBar, focusMode, saveStatus: saveState, savedLabel: "已保存到磁盘；不参与数据库备份", navigation: navigationControls,
        documentLanguage: language, documentLanguageValue: languageOverride ?? AUTO_DOCUMENT_LANGUAGE,
        documentLanguageOptions: documentLanguageViewOptions(detectedLanguage),
        onDocumentLanguageChange: next => { const override = next === AUTO_DOCUMENT_LANGUAGE ? null : next; saveSourceViewLanguageOverride(languageOverrideIdentity, override); setLanguageOverride(override); },
        onEditorConfigChange,
      }} renderContent={editor => <DocumentResourceContext.Provider value={resolveResource}><MarkdownSplitPreview enabled={!mobile && previewState.preview && (isMarkdown || isMermaid || isFlow)} sync={previewState.sync} revision={navigationRevision} sourceEditor={editorHandle} fontSize={fontSize} highlightActiveLine={highlightActiveLine}>{editor}</MarkdownSplitPreview></DocumentResourceContext.Provider>} />}</div>
    </>}
    </>}
    </DocumentNavigationWorkspace>}
    {propertiesPanel}
  </section>;
}
