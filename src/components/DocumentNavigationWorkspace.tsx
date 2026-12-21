import { bindViewportEdgeSwipe, swipeViewport } from "../lib/edge-swipe";
import { DocumentPanelDrawer } from "./DocumentPanelDrawer";
import type { DockSide } from "../lib/document-dock-layout";
import { sourceVimOwnsEscape } from "../lib/vim-escape";
import type { DocumentWorkspaceOrigin } from "../lib/document-workspace-layout";
import { updateCompactPanel } from "../lib/panel-preferences";
import { usePanelPreferences } from "./PanelPreferencesContext";
import { OutlineJumpControls, SourceSymbolSearch, SourceSymbolTools } from "./DocumentNavigationTools";
import { SourceWordMatchList } from "./SourceWordMatchList";
import { useSourceWordMatches } from "../hooks/useSourceWordMatches";
import { sourceOutlineItems, outlineVisibleEntries, type SourceOutlineItem } from "../lib/source-navigation-view";
import { useDocumentActive } from "./RetainedDocument";
import { useNativeMenuActions } from "../hooks/useNativeMenuActions";
import { editorSessionMenuActions } from "../lib/editor-session-commands";
import { ToolbarIcon } from "./ToolbarIcon";
import { DocumentPanelTitle, OutlinePanelTitle } from "./OutlinePanelTitle";
import { PanelDisplayTools, revealPanelItem } from "./PanelDisplayTools";
import { panelDisplayStyle, sortedBookmarks } from "../lib/panel-display-view";
import type { CSSProperties } from "react";
import { usePanelDisplay } from "../hooks/usePanelDisplay";
import {
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { SourceEditorHandle } from "../lib/source-editor-handle";
import { useMobileViewport } from "../hooks/useEdgeDrawer";
import { useDesktopDocumentPanels } from "../hooks/useDesktopDocumentPanels";
import { useDocumentPanelPosition } from "../hooks/useDocumentPanelPosition";
import {
  SourceNavigationDocument,
  sourceEditMapping,
} from "../lib/markdown-source-navigation";
import {
  DesktopDocumentPanels,
  desktopPanelClass,
  desktopPanelStyle,
} from "./DesktopDocumentPanels";
import { DocumentOutlineList, OutlineDisplayTools } from "./DocumentOutlineList";
import { FocusModeIcon } from "./FocusModeBar";
import { DocumentBookmarkRow } from "./DocumentBookmarkRow";
import { BookmarkRenameDialog } from "./BookmarkRenameDialog";
import {
  extractSourceSymbols,
  hasSourceSymbolProvider,
} from "../lib/source-symbol-provider";
import { focusSourceWordMatch } from "../lib/source-word-occurrences";
import type { DocumentBookmark } from "../types/models";
import {
  filterSymbolTree,
  sortSourceSymbolTree,
} from "../lib/source-symbol-sort";

export interface NavigationBookmark extends Pick<DocumentBookmark, "id" | "position" | "label" | "preview"> {
  offset: number;
  blockNumber: number;
  createdAt?: string;
  unresolved?: boolean;
}

export function DocumentNavigationWorkspace({
  revision,
  language,
  className = "",
  origin = "database",
  panelSide,
  active: hostActive = true,
  currentOffset,
  bookmarkItems,
  symbolFoldIds,
  onSymbolFoldIdsChange,
  onScrollDocument,
  sourceHandle,
  onJump,
  onToggleBookmark,
  onRemoveBookmark,
  onRenameBookmark,
  children,
}: {
  revision: SourceNavigationDocument;
  language?: string;
  className?: string;
  origin?: DocumentWorkspaceOrigin;
  panelSide?: DockSide;
  active?: boolean;
  currentOffset?: number;
  bookmarkItems?: NavigationBookmark[];
  symbolFoldIds?: ReadonlySet<string>;
  onSymbolFoldIdsChange?: (ids: Set<string>) => void;
  onScrollDocument?: (target: "top" | "middle" | "bottom") => void;
  sourceHandle: SourceEditorHandle | null;
  onJump: (offset: number) => void;
  onToggleBookmark: (offset: number) => void;
  onRemoveBookmark: (id: string) => void;
  onRenameBookmark: (id: string, label: string) => void;
  children: (controls: ReactNode, navigation: { openBookmarks: () => void }) => ReactNode;
}) {
  const retainedActive = useDocumentActive();
  const documentActive = retainedActive && hostActive;
  const narrow = useMobileViewport();
  const mobile = narrow;
  const [mobilePanel, setMobilePanel] = useState<"outline" | "bookmark" | null>(null);
  const lastMobilePanel = useRef<"outline" | "bookmark">("outline");
  const navigationNeeded = !mobile || mobilePanel !== null;
  const local = origin === "local";
  useEffect(() => { if (currentOffset !== undefined) setOffset(currentOffset); }, [currentOffset]);
  const outlineDisplayConfig = usePanelDisplay("document-outline");
  const sourceSymbolDisplayConfig = usePanelDisplay("source-symbols");
  const sourceMatchDisplayConfig = usePanelDisplay("source-matches");
  const bookmarkDisplayConfig = usePanelDisplay("bookmarks");
  const bookmarkDisplayListRef = useRef<HTMLDivElement>(null);
  const [debouncedSnapshot, setSnapshot] = useState(revision);
  // Language changes are capabilities, not typing: never debounce the old mode.
  const snapshot = debouncedSnapshot.language === revision.language ? debouncedSnapshot : revision;
  const snapshotSource = snapshot.source;
  const snapshotLanguage = language ?? snapshot.language;
  const headingRevision = useMemo(() => snapshotLanguage === snapshot.language ? snapshot : new SourceNavigationDocument(snapshot.source, [], { sourceLanguage: snapshotLanguage }), [snapshot, snapshotLanguage]);
  const [sourceSymbols, setSourceSymbols] = useState<SourceOutlineItem[]>([]);
  const [sourceSymbolsLanguage, setSourceSymbolsLanguage] = useState<string | null>(null);
  const [sourceSymbolsSource, setSourceSymbolsSource] = useState<string | null>(null);
  const [symbolsBusy, setSymbolsBusy] = useState(false);
  const [symbolsAlphabetical, setSymbolsAlphabetical] = useState(false);
  const [symbolSearchOpen, setSymbolSearchOpen] = useState(false);
  const [symbolQuery, setSymbolQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [folds, setFolds] = useState<Set<number>>(() => new Set());
  const [renamingBookmark, setRenamingBookmark] = useState<NavigationBookmark | null>(null);
  const [openBookmarkActionsId, setOpenBookmarkActionsId] = useState<string | null>(null);
  const [legacyMatchesOpen, setMatchesOpen] = useState(false);
  const [matchesPreview, setMatchesPreview] = useState(false);
  const matchesTrigger = useRef<HTMLButtonElement>(null);
  const matchesPanel = useRef<HTMLElement>(null);
  const matchesTimer = useRef<ReturnType<typeof setTimeout>>();
  const cancelMatchesPreview = () => clearTimeout(matchesTimer.current);
  const leaveMatchesPreview = () => {
    cancelMatchesPreview();
    matchesTimer.current = setTimeout(() => setMatchesPreview(false), 220);
  };
  useEffect(() => () => clearTimeout(matchesTimer.current), []);

  useEffect(() => {
    if (!matchesPreview) return;
    const dismiss = (event: Event) => {
      if (event instanceof KeyboardEvent && (event.key !== "Escape" || event.defaultPrevented || sourceVimOwnsEscape(event))) return;
      if (event instanceof MouseEvent && event.target instanceof Node && (matchesPanel.current?.contains(event.target) || matchesTrigger.current?.contains(event.target))) return;
      setMatchesPreview(false);
    };
    document.addEventListener("click", dismiss);
    window.addEventListener("keydown", dismiss);
    return () => { document.removeEventListener("click", dismiss); window.removeEventListener("keydown", dismiss); };
  }, [matchesPreview]);
  useEffect(() => {
    // Coalesce typing and reuse the same lazy parse as autosave; no hidden rich editor.
    if (!navigationNeeded) return;
    const previousBookmarks = snapshot.bookmarks.map(item => `${item.id}:${item.position}:${item.label ?? ""}`).join("|");
    const nextBookmarks = revision.bookmarks.map(item => `${item.id}:${item.position}:${item.label ?? ""}`).join("|");
    if (snapshot.source === revision.source && previousBookmarks !== nextBookmarks) {
      setSnapshot(revision);
      return;
    }
    const timer = setTimeout(() => {
      setSnapshot(revision);
      if (!local) setFolds(new Set());
    }, 160);
    return () => clearTimeout(timer);
  }, [revision, navigationNeeded, snapshot, local]);
  useEffect(() => {
    if (!navigationNeeded) return;
    if (!hasSourceSymbolProvider(snapshotLanguage)) {
      setSourceSymbols([]);
      setSourceSymbolsSource(null);
      setSymbolsBusy(false);
      return;
    }
    // RetainedDocument keeps a separate mounted editor tree per document. Leave
    // its last completed parse in place while parked, then refresh it when that
    // same document becomes active again.
    if (!documentActive) {
      setSymbolsBusy(false);
      return;
    }
    if (sourceSymbolsSource === snapshotSource && sourceSymbolsLanguage === snapshotLanguage) {
      setSymbolsBusy(false);
      return;
    }
    const controller = new AbortController();
    setSymbolsBusy(true);
    const timer = setTimeout(() => {
      void extractSourceSymbols(snapshotLanguage, snapshotSource, controller.signal)
        .then((symbols) => {
          if (!controller.signal.aborted && symbols) {
            setSourceSymbols(sourceOutlineItems(symbols));
            setSourceSymbolsSource(snapshotSource);
            setSourceSymbolsLanguage(snapshotLanguage);
          }
        })
        .catch(() => {
          // Keep the last complete outline visible while a subsequent parse retries.
        })
        .finally(() => {
          if (!controller.signal.aborted) setSymbolsBusy(false);
        });
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [snapshotSource, snapshotLanguage, sourceSymbolsSource, sourceSymbolsLanguage, navigationNeeded, documentActive]);
  useEffect(() => {
    const area = sourceHandle;
    if (!area || !navigationNeeded) return;
    const sync = () => setOffset(area.selectionStart);
    sync();
    area.addEventListener("select", sync);
    area.addEventListener("keyup", sync);
    area.addEventListener("click", sync);
    return () => {
      area.removeEventListener("select", sync);
      area.removeEventListener("keyup", sync);
      area.removeEventListener("click", sync);
    };
  }, [sourceHandle, navigationNeeded]);
  const sourceWordEnabled = !["", "markdown", "flow", "mermaid"].includes(snapshotLanguage);
  const scrollSourceTo = useCallback((target: "top" | "middle" | "bottom") => {
    if (onScrollDocument) { onScrollDocument(target); return; }
    const scroller = sourceHandle?.view.scrollDOM;
    if (!scroller) return;
    const maximum = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTo({ top: target === "top" ? 0 : target === "middle" ? maximum / 2 : maximum, behavior: "auto" });
  }, [sourceHandle, onScrollDocument]);
  const symbolOutline = hasSourceSymbolProvider(snapshotLanguage);
  const outlineEnabled = symbolOutline || snapshotLanguage === "markdown";
  const openMobilePanel = useCallback((panel: "outline" | "bookmark") => {
    lastMobilePanel.current = panel;
    setMobilePanel(panel);
  }, []);
  useEffect(() => { if (!documentActive || !mobile) setMobilePanel(null); }, [documentActive, mobile]);
  // A format change can land between touchstart and the next passive effect.
  // Never keep a now-unavailable outline open or leave its tab disabled/selected.
  useEffect(() => {
    if (mobilePanel === "outline" && !outlineEnabled) openMobilePanel("bookmark");
  }, [mobilePanel, outlineEnabled, openMobilePanel]);
  useEffect(() => {
    if (!documentActive || !mobile) return;
    return bindViewportEdgeSwipe("right", touch => {
      if (touch.clientY >= swipeViewport().middleY) return null;
      const panel = lastMobilePanel.current === "outline" && !outlineEnabled ? "bookmark" : lastMobilePanel.current;
      return () => openMobilePanel(panel);
    });
  }, [documentActive, mobile, outlineEnabled, openMobilePanel]);
  const sortedSourceSymbols = useMemo(
    () => sortSourceSymbolTree(sourceSymbolsLanguage === snapshotLanguage ? sourceSymbols : [], symbolsAlphabetical),
    [sourceSymbols, symbolsAlphabetical, sourceSymbolsLanguage, snapshotLanguage],
  );
  const visibleSourceSymbols = useMemo(
    () => filterSymbolTree(sortedSourceSymbols, symbolQuery),
    [sortedSourceSymbols, symbolQuery],
  );
  const outline = useMemo<SourceOutlineItem[]>(
    () => !navigationNeeded ? [] : symbolOutline ? visibleSourceSymbols : headingRevision.outline.map((item) => ({ ...item, kind: undefined })),
    [headingRevision, navigationNeeded, visibleSourceSymbols, symbolOutline],
  );
  const bookmarks = useMemo<NavigationBookmark[]>(() => (!navigationNeeded ? [] : bookmarkItems ?? revision.bookmarks), [revision, navigationNeeded, bookmarkItems]);
  const nearestBookmark = bookmarks.reduce<(typeof bookmarks)[number] | undefined>((current, item) => !current || Math.abs(item.offset - offset) < Math.abs(current.offset - offset) ? item : current, undefined);
  // A disk source file needs a line anchor, not a second ProseMirror model.
  // Keep plain source parsing lazy and avoid scanning its prefix per bookmark.
  const currentSourceBlock = local ? undefined : revision.blockAt(offset);
  const currentLineStart = offset > 0 ? revision.source.lastIndexOf("\n", offset - 1) + 1 : 0;
  const currentBookmark = local ? bookmarks.find(bookmark => !bookmark.unresolved && bookmark.offset === currentLineStart) : bookmarks.find(bookmark => bookmark.position === (currentSourceBlock?.position ?? -2) + 1);
  const port = usePanelPreferences();
  const controller = useDesktopDocumentPanels(!mobile, outline, bookmarks, [], symbolOutline ? 35 : undefined, origin, local && narrow, outlineEnabled, sourceWordEnabled, documentActive, panelSide);
  const matchesOpen = controller.dock
    ? Boolean(controller.dockActive?.some(group => group.panels.includes("matches")))
    : legacyMatchesOpen;
  const matchesStyle = useDocumentPanelPosition({ open: matchesPreview && !matchesOpen, compact: false, triggerRef: matchesTrigger, panelRef: matchesPanel });
  useEffect(() => {
    if (matchesOpen || !documentActive || mobile || !sourceWordEnabled) {
      clearTimeout(matchesTimer.current);
      setMatchesPreview(false);
    }
  }, [matchesOpen, documentActive, mobile, sourceWordEnabled]);
  const dismissPanelPreview = controller.dismiss;
  useEffect(() => {
    if (documentActive && !mobile && !controller.dock && controller.mode === "compact" && matchesOpen && (controller.layout.outlinePinned || controller.layout.bookmarkPinned)) updateCompactPanel(port, origin, { active: null });
  }, [documentActive, mobile, controller.dock, controller.mode, controller.layout.outlinePinned, controller.layout.bookmarkPinned, matchesOpen, origin, port]);
  const { state: wordState, groups: groupedWordMatches } = useSourceWordMatches(sourceHandle, documentActive && !mobile && sourceWordEnabled, from => {
    setOffset(from); if (controller.dock) controller.showDockPanel("matches"); else setMatchesOpen(true); dismissPanelPreview();
  });
  const outlineTrigger = useRef<HTMLButtonElement>(null),
    bookmarkTrigger = useRef<HTMLButtonElement>(null);
  const outlinePanel = useRef<HTMLElement>(null),
    bookmarkPanel = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const kind = controller.preview;
  const style = useDocumentPanelPosition({
    open: Boolean(kind),
    compact: false,
    triggerRef: kind === "bookmark" ? bookmarkTrigger : outlineTrigger,
    panelRef: kind === "bookmark" ? bookmarkPanel : outlinePanel,
    width: controller.previewWidths[kind ?? "outline"],
    layoutKey: kind ?? "",
  });
  const activeSymbol = symbolOutline && sourceSymbolsSource === snapshotSource
    ? sourceSymbols.reduce<SourceOutlineItem | null>(
      (current, item) => item.offset <= offset && (!current || item.offset > current.offset) ? item : current,
      null,
    )
    : null;
  const active = symbolOutline
    ? activeSymbol ? outline.indexOf(activeSymbol) : -1
    : outline.reduce(
      (index, item, i) => (item.offset <= offset ? i : index),
      -1,
    );
  const updateFolds = (next: Set<number>) => {
    setFolds(next);
    if (symbolOutline && onSymbolFoldIdsChange) onSymbolFoldIdsChange(new Set(sourceSymbols.filter(item => next.has(item.pos)).map(item => item.identity!)));
  };
  const effectiveFolds = useMemo(() => symbolOutline && symbolFoldIds ? new Set(sourceSymbols.filter(item => symbolFoldIds.has(item.identity!)).map(item => item.pos)) : folds, [symbolOutline, symbolFoldIds, sourceSymbols, folds]);
  const entries = useMemo(() => outlineVisibleEntries(outline, item => !symbolQuery.trim() && effectiveFolds.has(item.pos)), [outline, effectiveFolds, symbolQuery]);
  const jump = (target: number) => {
    const next = sourceEditMapping(snapshot.source, revision.source)(target);
    onJump(next);
    setOffset(next);
    controller.dismiss();
    setMobilePanel(null);
  };
  const jumpSourceSymbol = async (item: SourceOutlineItem) => {
    const liveSource = () => sourceHandle?.value ?? revision.source;
    const currentSource = liveSource();
    let targetSource = currentSource;
    let next = item.offset;
    if (sourceSymbolsSource !== currentSource || snapshot.source !== currentSource) {
      // The outline parse is intentionally debounced. If the user clicks during
      // that short window, re-resolve the symbol against the latest buffer by
      // semantic identity, preferring the occurrence nearest the mapped offset.
      let resolved = false;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const parsedSource = liveSource();
        const approximateOffset = sourceEditMapping(snapshot.source, parsedSource)(item.offset);
        const latest = await extractSourceSymbols(snapshotLanguage, parsedSource);
        if (liveSource() !== parsedSource) continue;
        const candidates = latest?.filter(symbol => symbol.kind === item.kind && symbol.identity === item.identity) ?? [];
        if (!candidates.length) return; // The old row was renamed or deleted.
        next = candidates.reduce((best, symbol) => Math.abs(symbol.pos - approximateOffset) < Math.abs(best.pos - approximateOffset) ? symbol : best).pos;
        targetSource = parsedSource;
        resolved = true;
        break;
      }
      // If the source kept changing while it was parsed, do not guess an offset.
      if (!resolved) return;
    }
    const latestSource = liveSource();
    // A final edit may land between parse and navigation. Reparse is required
    // to preserve identity, so defer instead of using an offset from old text.
    if (latestSource !== targetSource) return;
    const safeOffset = Math.max(0, Math.min(latestSource.length, next));
    onJump(safeOffset);
    setOffset(safeOffset);
    controller.dismiss();
    setMobilePanel(null);
  };
  const toggleNavigationPanel = (kind: "outline" | "bookmark") => {
    if (mobile) { setMobilePanel(panel => panel === kind ? null : kind); return; }
    if (!controller.dock && controller.mode === "compact") setMatchesOpen(false);
    setOffset(sourceHandle?.selectionStart ?? offset);
    controller.toggle(kind);
  };
  const toggleMatchesPanel = () => {
    cancelMatchesPreview(); setMatchesPreview(false); dismissPanelPreview();
    if (controller.dock) controller.showDockPanel("matches", controller.dockActive?.some(group => group.active === "matches"));
    else setMatchesOpen(open => !open);
  };
  const navigationCommands = {
    outline: { run: () => toggleNavigationPanel("outline"), checked: mobile ? mobilePanel === "outline" : controller.selected("outline") || controller.preview === "outline", enabled: outlineEnabled },
    bookmark: { run: () => toggleNavigationPanel("bookmark"), checked: mobile ? mobilePanel === "bookmark" : controller.selected("bookmark") || controller.preview === "bookmark" },
  };
  const matchesCommand = { run: toggleMatchesPanel, checked: (controller.dock ? controller.selected("matches") : matchesOpen) || matchesPreview, enabled: sourceWordEnabled && !mobile };
  useNativeMenuActions({
    ...editorSessionMenuActions({
      "document.outline": navigationCommands.outline,
      "document.bookmarks": navigationCommands.bookmark,
      "source.matches": matchesCommand,
    }),
    "document.toggle-bookmark": { run: () => onToggleBookmark(sourceHandle?.selectionStart ?? offset), enabled: Boolean(sourceHandle) },
  }, documentActive);
  const controls = mobile ? null : (
    <>
      {(["outline", "bookmark"] as const).filter(kind => kind !== "outline" || outlineEnabled).map((kind) => (
        <button
          key={kind}
          ref={kind === "outline" ? outlineTrigger : bookmarkTrigger}
          type="button"
          className="btn-icon"
          title={kind === "outline" ? (symbolOutline ? "源码符号" : "文档目录") : "文档书签"}
          aria-label={kind === "outline" ? (symbolOutline ? "源码符号" : local ? "目录" : "文档目录") : local ? "书签" : "文档书签"}
          aria-expanded={navigationCommands[kind].checked}
          aria-pressed={controller.pinned(kind)}
          data-document-panel-trigger={kind}
          onPointerDown={event => controller.startDockDrag(kind, event.nativeEvent)}
          data-pinned={controller.pinned(kind)}
          onPointerEnter={(event) => { cancelMatchesPreview(); setMatchesPreview(false); controller.enter(kind, event.pointerType); }}
          onPointerLeave={controller.leave}
          onClick={navigationCommands[kind].run}
        >
          <FocusModeIcon name={kind} />
        </button>
      ))}
      {sourceWordEnabled && <button
        type="button"
        className="btn-icon"
        title={`同词匹配：显示或隐藏匹配列表（${/Mac/i.test(navigator.platform) ? "⌘" : "Ctrl"}+单击单词可直接打开）`}
        aria-label="同词匹配"
        ref={matchesTrigger}
        aria-expanded={matchesCommand.checked}
        aria-pressed={matchesOpen}
        data-document-panel-trigger="matches"
        data-tooltip-always={controller.dock ? controller.selected("matches") : matchesOpen}
        onPointerDown={event => { cancelMatchesPreview(); setMatchesPreview(false); controller.startDockDrag("matches", event.nativeEvent); }}
        onPointerEnter={event => { if (controller.mode === "compact" || event.pointerType !== "mouse" || matchesOpen) return; cancelMatchesPreview(); matchesTimer.current = setTimeout(() => { dismissPanelPreview(); setMatchesPreview(true); }, 140); }}
        onPointerLeave={leaveMatchesPreview}
        onClick={matchesCommand.run}
      ><ToolbarIcon name="wordMatches" /></button>}
    </>
  );
  const renderPanel = (kind: "outline" | "bookmark") => {
    if (!documentActive || (mobile ? mobilePanel !== kind : !controller.pinned(kind) && controller.preview !== kind)) return null;
    const isOutline = kind === "outline";
    return (
      <nav
        role={local && symbolOutline || local && !isOutline ? "complementary" : undefined}
        ref={isOutline ? outlinePanel : bookmarkPanel}
        className={
          isOutline ? "document-outline-panel" : `document-bookmark-panel${bookmarks.length ? "" : " is-empty"}`
        }
        aria-label={local ? (isOutline ? symbolOutline ? "本地源码符号" : "本地文件目录" : "本地文件书签") : isOutline ? (symbolOutline ? "源码符号" : "文档目录") : "文档书签"}
        aria-busy={snapshot !== revision || (symbolOutline && symbolsBusy)}
        style={mobile || controller.pinned(kind) ? undefined : style}
        data-document-preview={!mobile && !controller.pinned(kind) || undefined}
        onPointerEnter={controller.cancel}
        onPointerLeave={controller.leave}
      >
        <div
          className={
            isOutline ? "document-outline-header" : "document-bookmark-header"
          }
        >
          <div className="document-outline-header-primary">{isOutline ? (symbolOutline ? <DocumentPanelTitle label="源码符号" collapseLabel={local ? "收起源码符号" : undefined} pinned={controller.pinned(kind)} onCollapse={() => controller.toggle(kind)} /> : <OutlinePanelTitle collapseLabel={local ? "收起目录" : undefined} pinned={controller.pinned(kind)} onCollapse={() => controller.toggle(kind)} />) : <DocumentPanelTitle label="书签" collapseLabel={local ? "收起书签" : undefined} pinned={controller.pinned(kind)} onCollapse={() => controller.toggle(kind)} />}
            {isOutline && !symbolOutline && <>
              <OutlineDisplayTools listRef={listRef} target="document-outline" targetLabel="定位当前标题" />
              <button type="button" aria-label="全部折叠" title="折叠目录" onClick={() => updateFolds(new Set(outline.filter((item, i) => outline[i + 1]?.level > item.level).map(item => item.pos)))}>−</button>
              <button type="button" aria-label="全部展开" title="展开目录" onClick={() => updateFolds(new Set())}>+</button>
            </>}
          </div>
          <div className={`document-outline-header-actions${isOutline && symbolOutline ? " is-source-symbol-actions" : ""}`}>
            {isOutline && symbolOutline && <SourceSymbolTools listRef={listRef} searchOpen={symbolSearchOpen}
              onSearchToggle={() => { setSymbolSearchOpen(value => !value); if (symbolSearchOpen) setSymbolQuery(""); }}
              alphabetical={symbolsAlphabetical} onSortToggle={() => setSymbolsAlphabetical(value => !value)}
              onCollapse={() => updateFolds(new Set(outline.filter((item, i) => outline[i + 1]?.level > item.level).map(item => item.pos)))} onExpand={() => updateFolds(new Set())} />}
            {!isOutline && <>
              <PanelDisplayTools target="bookmarks" disabled={!nearestBookmark} handlers={{ "bookmarks.reveal-current": () => revealPanelItem(bookmarkDisplayListRef.current, nearestBookmark?.id) }} />
              {(!currentBookmark || local) && <button className="document-bookmark-add" type="button" onClick={() => onToggleBookmark(offset)} aria-label={local ? "添加或移除当前行书签" : "添加当前位置书签"}>添加</button>}
            </>}
          {isOutline && !symbolOutline && <OutlineJumpControls listRef={listRef} onDocumentScroll={scrollSourceTo} />}
          {(isOutline ? (symbolOutline ? sourceSymbolDisplayConfig?.showCounts === true : outlineDisplayConfig?.showCounts !== false) : bookmarkDisplayConfig?.showCounts !== false) && <span className={isOutline ? "document-outline-count" : "document-bookmark-count"}>
            {isOutline ? outline.length : bookmarks.length} 项
          </span>}
          {!mobile && !controller.pinned(kind) && <button type="button" className="btn-icon document-panel-pin-button" onClick={() => controller.toggle(kind)} aria-label={isOutline ? (symbolOutline ? "固定源码符号" : "固定目录") : "固定书签"} title={isOutline ? (symbolOutline ? "固定源码符号" : "固定目录") : "固定书签"}>
            <ToolbarIcon name="pin" />
          </button>}
          </div>
        </div>
        {isOutline && symbolOutline && symbolSearchOpen && <SourceSymbolSearch value={symbolQuery} onChange={setSymbolQuery} onClose={() => { setSymbolQuery(""); setSymbolSearchOpen(false); }} />}
        {isOutline ? (
          outline.length ? (
            <DocumentOutlineList
              entries={entries}
              followActive
              activeOutlineIndex={active}
              compactSymbols={symbolOutline}
              displayTarget={symbolOutline ? "source-symbols" : "document-outline"}
              outlineBaseLevel={outline.reduce(
                (level, item) => Math.min(level, item.level),
                6,
              )}
              listRef={listRef}
              onToggleFold={pos => { const next = new Set(effectiveFolds); if (next.has(pos)) next.delete(pos); else next.add(pos); updateFolds(next); }}
              onJump={(item) => symbolOutline
                ? void jumpSourceSymbol(item as SourceOutlineItem)
                : jump(outline.find((heading) => heading.pos === item.pos)?.offset ?? item.pos)}
            />
          ) : (
            <div className="document-bookmark-empty">{symbolOutline ? (symbolsBusy ? "正在分析源码符号…" : "当前文件没有可显示的符号") : "当前文档还没有标题"}</div>
          )
        ) : bookmarks.length > 0 ? (
          <div className="document-bookmark-list" ref={bookmarkDisplayListRef} data-panel-display={bookmarkDisplayConfig ? "plugin" : undefined} style={panelDisplayStyle(bookmarkDisplayConfig) as CSSProperties}>
            {sortedBookmarks(bookmarks, bookmarkDisplayConfig).map((bookmark) => (
                <DocumentBookmarkRow
                  key={bookmark.id}
                  bookmark={bookmark}
                  display={bookmarkDisplayConfig}
                  blockNumber={bookmark.blockNumber}
                  indexKind={local ? "line" : "block"}
                  current={currentBookmark?.id === bookmark.id}
                  unresolved={bookmark.unresolved}
                  mobile={mobile}
                  open={openBookmarkActionsId === bookmark.id}
                  onOpenChange={setOpenBookmarkActionsId}
                  onJump={() => { onJump(bookmark.offset); controller.dismiss(); setMobilePanel(null); }}
                  onEdit={() => setRenamingBookmark(bookmark)}
                  onDelete={() => onRemoveBookmark(bookmark.id)}
                />
              ))}
          </div>
        ) : null}
      </nav>
    );
  };
  const matchesList = sourceWordEnabled && <nav ref={matchesPanel} data-document-preview={!matchesOpen || undefined} onPointerEnter={cancelMatchesPreview} onPointerLeave={leaveMatchesPreview} className={`document-source-matches-panel${matchesOpen ? "" : " document-source-matches-preview"}`} role={local ? "complementary" : undefined} aria-label={local ? "本地文件同词匹配" : "同词匹配列表"} data-panel-display={sourceMatchDisplayConfig ? "plugin" : undefined} style={{ ...panelDisplayStyle(sourceMatchDisplayConfig), ...(!matchesOpen ? matchesStyle : undefined) } as CSSProperties}>
            <div className="document-outline-header document-source-matches-header">
              <div className="document-outline-header-primary"><span>{wordState?.word ? `“${wordState.word}”${sourceMatchDisplayConfig?.showCounts === false ? "" : ` · ${wordState.matches.length} 处`}` : "同词匹配"}</span></div>
              <div className="document-outline-header-actions"><button type="button" aria-label="隐藏匹配列表" title="隐藏匹配列表" onClick={() => { if (controller.dock) controller.showDockPanel("matches", true); else setMatchesOpen(false); setMatchesPreview(false); }}><ToolbarIcon name="close" /></button></div>
            </div>
            <SourceWordMatchList groups={groupedWordMatches} word={wordState?.word} activeFrom={wordState?.activeFrom} display={sourceMatchDisplayConfig} onJump={target => {
              if (!sourceHandle) return;
              focusSourceWordMatch(sourceHandle.view, target); sourceHandle.scrollToOffset(target.from, true); setOffset(target.from);
            }} />
          </nav>;
  return (
    <section
      className={`note-editor markdown-source-editor ${className} ${desktopPanelClass(controller, true, matchesOpen && sourceWordEnabled)}`}
      style={desktopPanelStyle(controller)}
      aria-label={local ? "本地文档编辑区" : "Markdown 源码编辑区"}
    >
      <div className="markdown-source-content">{children(controls, { openBookmarks: () => { if (!controller.dock && controller.mode === "compact") setMatchesOpen(false); if (controller.dock) controller.showDockPanel("bookmark"); else if (!controller.pinned("bookmark")) controller.toggle("bookmark"); } })}</div>
      {mobile && <DocumentPanelDrawer enabled presentation="drawer" panel={documentActive ? mobilePanel : null} hasOutline={outlineEnabled} outlineLabel={symbolOutline ? "源码符号" : "目录"} onSelect={openMobilePanel} onClose={() => setMobilePanel(null)}>
        {renderPanel("outline")}{renderPanel("bookmark")}
      </DocumentPanelDrawer>}
      {!mobile && matchesPreview && !matchesOpen && matchesList}
      {!mobile && (
        <DesktopDocumentPanels
          controller={controller}
          outlineLabel={symbolOutline ? "源码符号" : "目录"}
          bookmarkEmpty={bookmarks.length === 0}
          outline={renderPanel("outline")}
          bookmark={renderPanel("bookmark")}
          matches={matchesList}
          matchesOpen={matchesOpen && sourceWordEnabled}
        />
      )}
      {renamingBookmark && <BookmarkRenameDialog
        key={renamingBookmark.id}
        bookmark={renamingBookmark}
        onSave={label => { onRenameBookmark(renamingBookmark.id, label); setRenamingBookmark(null); }}
        onClose={() => setRenamingBookmark(null)}
      />}
    </section>
  );
}
