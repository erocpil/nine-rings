import { RenderedGutterSettings } from "./RenderedGutterSettings";
import { DocumentBlockJumpPanel } from "./DocumentToolPanels";
import { DocumentScrollTail } from "./DocumentScrollTail";
import { renderReadonlyBlock, decorateFlowBlock } from "./DocumentBlockContent";
import { useNativeMenuActions } from "../hooks/useNativeMenuActions";
import { editorSessionMenuActions } from "../lib/editor-session-commands";
import { EditorStatusBar } from "./EditorStatusBar";
import { useStatusBarDisplay } from "../hooks/useStatusBarDisplay";
import { PanelDisplayTools, revealPanelItem } from "./PanelDisplayTools";
import { panelDisplayStyle, bookmarkTooltip, sortedPanelItems } from "../lib/panel-display-view";
import { usePanelDisplay } from "../hooks/usePanelDisplay";
import { panelDisplays } from "../lib/plugin-system/panel-display";
import { ReadingBlockGutter } from "./ReadingBlockGutter";
import { useRelativeNumbering } from "../hooks/useRelativeNumbering";
import { relativeNumber } from "../lib/relative-numbering";
import { BlockActionMenu, type BlockMenuAction } from "./BlockActionMenu";
import { blockReadingActions, blockSpecificMenu } from "./block-specific-actions";
import { copyDocumentBlock } from "../lib/block-clipboard";
import { flowBlockAttributes, flowHeadingLevel } from "../lib/flow-presentation";
import { useDocumentActive } from "./RetainedDocument";
import { READING_TYPOGRAPHY_WILL_CHANGE } from "../lib/reading-position";
import { DocumentPanelTitle, OutlinePanelTitle } from "./OutlinePanelTitle";
import { useDesktopDocumentPanels } from "../hooks/useDesktopDocumentPanels";
import { listFollowupBlocks } from "../lib/list-followup-blocks";
import { DesktopDocumentPanels, desktopPanelClass, desktopPanelStyle } from "./DesktopDocumentPanels";
import { useNavigationStore } from "../stores/useNavigationStore";
import { EditorFoldIcon } from "./EditorFoldIcon";
import React, {
useCallback,
useEffect,
useLayoutEffect,
useMemo,
useId,
useRef,
useState,
} from "react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { CopyBlockNotice } from "./CopyBlockNotice";
import { BLOCK_WORKSPACE_DISPLAY_EVENT } from "../lib/block-display-settings";
import { Slice } from "@tiptap/pm/model";
import type { NoteEditorProps } from "./NoteEditor";
import { FocusModeBar, FocusModeIcon } from "./FocusModeBar";
import { ToolbarIcon } from "./ToolbarIcon";
import { DocumentTitlePreview } from "./DocumentTitlePreview";
import { DocumentTitleField } from "./DocumentTitleField";
import { DocumentAccessToggle } from "./DocumentChrome";
import { queueBlockWorkspace } from "../lib/block-workspace";
import { DocumentPanelDrawer } from "./DocumentPanelDrawer";
import { useDocumentPanelPosition } from "../hooks/useDocumentPanelPosition";
import {
  ReadingLayout,
  readingBlocks,
  visibleReadingBlocks,
  handoffReadingAnchor,
  takeReadingAnchor,
  type ReadingAnchor,
} from "../lib/readonly-rendering";
import {
  collapsedHeadingKeysForAll,
  extractHeadingSections,
  sessionHeadingFoldStore,
} from "../lib/heading-fold";
import {
  findSearchMatches,
  type SearchMatch,
} from "../extensions/SearchHighlights";
import { clipboardSliceToPlainText } from "../lib/clipboard-plain-text";
import { documentLinkAtTarget } from "../lib/document-link-context";
import { observeDocumentRail } from "../lib/document-rail";
import { copyToClipboard } from "../lib/clipboard";
import { referenceAnchorAt } from "../extensions/ReferenceAnchors";
import { deltaToMarkdown } from "../lib/markdown-serializer";
import { editorGutterWidth } from "../lib/editor-gutter";
import { bindViewportEdgeSwipe, swipeViewport } from "../lib/edge-swipe";
import { useMobileViewport } from "../hooks/useEdgeDrawer";
import { isSelectAllShortcut, SELECT_FOCUSED_CONTENT_EVENT } from "../lib/shortcuts";
import { canJumpInDocument } from "../lib/document-jump-focus";
import { readingBlockSession, type ReadingBlockState as BlockState } from "../lib/reading-block-session";
import { READING_POSITION_FLUSH_EVENT, patchReadingState, readReadingState } from "../lib/reading-state";
import { centerSearchMatch } from "../lib/search-scroll";
import { findFootnoteElement, footnoteBlockPosition, footnoteLinkTarget, scrollToFootnote } from "../lib/footnote-navigation";
import { DocumentOutlineContext } from "./TableOfContentsBlock";
import { extractDocumentOutline } from "../lib/document-outline";
import { headingHrefAt, headingLinkTarget, outlineLabel, resolveHeadingFragment } from "../lib/heading-links";
import { useDocumentHoverPreview } from "./FootnoteHoverPreview";
import { createReadingAnnotation, deleteReadingAnnotation, deleteReadingAnnotations, listReadingAnnotations, putReadingAnnotation, reanchorReadingAnnotations, READING_ANNOTATIONS_ENABLED, type ReadingAnnotation } from "../lib/reading-annotations";
import { ReadingAnnotationBubble } from "./ReadingAnnotationBubble";

function readonlyDomPosition(root: HTMLElement, node: Node, offset: number): number | null {
  const element = node instanceof Element ? node : node.parentElement;
  const wrapper = element?.closest<HTMLElement>("[data-reading-text-start][data-reading-text-end]");
  if (!wrapper || !root.contains(wrapper)) return null;
  const from = Number(wrapper.dataset.readingTextStart);
  const to = Number(wrapper.dataset.readingTextEnd);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  try {
    const range = document.createRange();
    range.selectNodeContents(wrapper);
    range.setEnd(node, offset);
    return from + Math.min(to - from, range.toString().length);
  } catch { return null; }
}

function selectedReadonlyRange(root: HTMLElement): { from: number; to: number } | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.anchorNode || !selection.focusNode
    || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null;
  const anchor = readonlyDomPosition(root, selection.anchorNode, selection.anchorOffset);
  const focus = readonlyDomPosition(root, selection.focusNode, selection.focusOffset);
  if (anchor === null || focus === null || anchor === focus) return null;
  return { from: Math.min(anchor, focus), to: Math.max(anchor, focus) };
}

export function ReadonlyVirtualNote(
  props: NoteEditorProps & { doc: PMNode; onFallback: (selectAll?: boolean) => void },
) {
  const {
    doc,
    noteId,
    contentVersion = "",
    onFallback,
    onOutlineAvailabilityChange,
    onStickyTitleChange,
    searchTarget,
    onSearchTargetConsumed,
    workspaceHost,
  } = props;
  const local = workspaceHost?.origin === "local";
  const readingHelpId = useId();
  const documentNavigation = workspaceHost?.navigation !== false;
  const annotationsEnabled = READING_ANNOTATIONS_ENABLED && workspaceHost?.annotations !== false;
  const statusBar = useStatusBarDisplay(props.showStatusBar, props.focusMode);
  const resolveExportImage = useDocumentExportImages();
  const active = useDocumentActive();
  const outlineDisplayConfig = usePanelDisplay("document-outline");
  const bookmarkDisplayConfig = usePanelDisplay("bookmarks");
  const [annotations, setAnnotations] = useState<ReadingAnnotation[]>([]);
  const bookmarkPanelLabel = annotationsEnabled ? "书签与标注" : "书签";
  const [annotationContext, setAnnotationContext] = useState<{ x: number; y: number; range?: { from: number; to: number } | null; linkHref?: string } | null>(null);
  const annotationContextRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = annotationContextRef.current;
    if (!annotationContext || !menu) return;
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(annotationContext.x, innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(annotationContext.y, innerHeight - rect.height - 8))}px`;
    menu.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [annotationContext]);
  useEffect(() => {
    if (!annotationContext) return;
    const close = () => setAnnotationContext(null);
    const outside = (event: PointerEvent) => {
      if (!annotationContextRef.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", close);
    };
  }, [annotationContext]);

  const [annotationPopover, setAnnotationPopover] = useState<{ id: string; left: number; top: number } | null>(null);
  const annotationLeaveTimer = useRef<number | null>(null);
  const lastAnnotationSelection = useRef<{ from: number; to: number } | null>(null);
  const bookmarkDisplayListRef = useRef<HTMLDivElement>(null);
  const documentHover = useDocumentHoverPreview(() => doc, null, annotationContext !== null);
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = rootRef.current;
    const host = viewport?.closest<HTMLElement>(".vr-note");
    const body = bodyRef.current;
    if (!viewport || !host || !body) return;
    const measure = () => host.style.setProperty("--editor-scrollbar-width", `${Math.max(0, viewport.offsetWidth - viewport.clientWidth)}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    const stopRail = observeDocumentRail(host, body);
    return () => { observer.disconnect(); stopRail(); host.style.removeProperty("--editor-scrollbar-width"); };
  }, []);
  const heights = useRef(new Map<number, number>());
  const pendingAnchor = useRef<ReadingAnchor | null>(null);
  const pendingJump = useRef<(ReadingAnchor & { requestId?: number }) | null>(null);
  const restoringViewport = useRef<ReadingAnchor | null>(null);
  const pendingMatch = useRef<SearchMatch | null>(null);
  const pendingBlockJump = useRef<number | null>(null);
  const pendingFootnote = useRef<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let cancelled = false;
    if (!annotationsEnabled) {
      setAnnotations([]);
      return () => { cancelled = true; };
    }
    void listReadingAnnotations(noteId).then(async stored => {
      if (cancelled) return;
      const result = reanchorReadingAnnotations(doc, stored);
      await Promise.all([
        ...result.updates.map(item => putReadingAnnotation(item)),
        deleteReadingAnnotations(result.removed),
      ]);
      if (!cancelled) setAnnotations(result.updates);
    }).catch(error => {
      if (!cancelled) setNotice(error instanceof Error ? error.message : "阅读标注加载失败");
    });
    return () => { cancelled = true; };
  }, [noteId, doc, annotationsEnabled]);
  useEffect(() => {
    if (!annotationsEnabled || !props.readonly) return;
    const captureSelection = () => {
      const root = bodyRef.current;
      const range = root && selectedReadonlyRange(root);
      if (range) lastAnnotationSelection.current = range;
    };
    document.addEventListener("selectionchange", captureSelection);
    return () => document.removeEventListener("selectionchange", captureSelection);
  }, [props.readonly, noteId, annotationsEnabled]);
  useEffect(() => {
    const sync = () => setRevision(value => value + 1);
    window.addEventListener(BLOCK_WORKSPACE_DISPLAY_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(BLOCK_WORKSPACE_DISPLAY_EVENT, sync); window.removeEventListener("storage", sync); };
  }, []);
  const [viewport, setViewport] = useState({ top: 0, height: 800 });
  const [folds, setFolds] = useState(
    () => new Set(props.sensitive ? [] : sessionHeadingFoldStore.load(noteId)?.collapsedKeys ?? []),
  );
  const states = useMemo(() => props.sensitive ? new Map<number, BlockState>() : readingBlockSession(noteId, props.readingBlockVersion ?? contentVersion), [noteId, contentVersion, props.readingBlockVersion, props.sensitive]);
  const sections = useMemo(() => extractHeadingSections(doc), [doc]);
  const outlinePaths = useMemo(() => {
    if (outlineDisplayConfig?.tooltip !== "path") return [];
    const path: string[] = [];
    return sections.map(heading => {
      path.length = heading.level - 1;
      path[heading.level - 1] = outlineLabel(heading.text, 500);
      return path.filter(Boolean).join(" / ");
    });
  }, [sections, outlineDisplayConfig?.tooltip]);
  const presentationLevel = flowHeadingLevel(props.content.metadata);
  const flowAttributes = useMemo(() => flowBlockAttributes(doc, presentationLevel), [doc, presentationLevel]);
  const followupBlocks = useMemo(() => listFollowupBlocks(doc), [doc]);
  const sectionByPos = useMemo(
    () => new Map(sections.map((section) => [section.pos, section])),
    [sections],
  );
  const blocks = useMemo(() => readingBlocks(doc, folds, local), [doc, folds, local]);
  // revision invalidates the mutable measurement cache without rebuilding on scroll.
  const layout = useMemo(
    () => new ReadingLayout(blocks, heights.current),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [blocks, revision],
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const mobileDrawerViewport = useMobileViewport();
  const desktopPanels = useDesktopDocumentPanels(!mobileDrawerViewport, sections, props.content.metadata?.bookmarks, annotations, undefined, workspaceHost?.origin, false, sections.length > 0);
  const { openPreview, dismiss: dismissPreview, toggle: togglePinnedPanel } = desktopPanels;
  const [panel, setPanel] = useState<"outline" | "bookmarks" | "search" | null>(
    null,
  );
  const lastMobilePanel = useRef<"outline" | "bookmarks">("outline");
  const [presentation, setPresentation] = useState<"popover" | "drawer">(
    "popover",
  );
  const openPanel = useCallback((next: typeof panel, drawer = false) => {
    setPresentation(drawer ? "drawer" : "popover");
    if (next === "outline" || next === "bookmarks") lastMobilePanel.current = next;
    if (!mobileDrawerViewport && (next === "outline" || next === "bookmarks")) {
      setPanel(null);
      openPreview(next === "outline" ? "outline" : "bookmark");
    } else { dismissPreview(); setPanel(next); }
  }, [mobileDrawerViewport, openPreview, dismissPreview]);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  useEffect(() => {
    if (!active) { setQuery(""); setMatchIndex(0); setPanel(null); }
  }, [active]);
  const matches = useMemo(() => findSearchMatches(doc, query), [doc, query]);
  const [referenceMatch, setReferenceMatch] = useState<SearchMatch | undefined>();
  const activeMatch = referenceMatch ?? matches[matchIndex];
  useEffect(() => {
    if (!referenceMatch) return;
    const timer = window.setTimeout(() => setReferenceMatch(undefined), 1400);
    return () => window.clearTimeout(timer);
  }, [referenceMatch]);
  const [selectionWindow, setSelectionWindow] = useState<
    [number, number] | null
  >(null);
  const selectedBlocks = useRef<[number, number] | null>(null);
  const copyPosition = useRef<number | null>(null);
  const [notice, setNotice] = useState("");
  const [blockMenu, setBlockMenu] = useState<{ position: number; number: number; trigger: HTMLButtonElement; doc: PMNode } | null>(null);
  const [currentNumber, setCurrentNumber] = useState(1);
  const reportSelection = useRef(props.onHostSelection);
  reportSelection.current = props.onHostSelection;
  useEffect(() => {
    const block = blocks.find(block => block.number === currentNumber);
    if (block) {
      const saved = copyPosition.current;
      const position = saved !== null && saved >= block.pos && saved < block.pos + block.node.nodeSize ? saved : block.pos;
      reportSelection.current?.({ from: position, to: position });
    }
  }, [blocks, currentNumber]);
  const { relativeBlockNumbers, relativeBlockNumberAlignment, renderedFoldGutter } = useRelativeNumbering();
  const visibleNumbers = useMemo(() => relativeBlockNumbers ? blocks.filter(block => !block.segment?.first).map(block => block.number) : [], [blocks, relativeBlockNumbers]);
  const closeBlockMenu = useCallback(() => setBlockMenu(null), []);
  useEffect(() => { setBlockMenu(null); }, [doc, active]);
  useEffect(() => {
    if (!notice.startsWith("已复制")) return;
    const timer = window.setTimeout(() => setNotice(""), 2200);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const scrollBusy = useRef(false);
  const scrolledToEnd = useRef(false);
  const touchDown = useRef(false);
  const savedAnchor = useRef<ReadingAnchor>({ position: 0, offset: 0 });
  const initialContentVersion = useRef(contentVersion);
  const anchorKey = `nr:readonlyAnchor:${noteId}`;
  const capture = useCallback((): ReadingAnchor => {
    const root = rootRef.current;
    const current = layoutRef.current;
    const inset = bodyRef.current ? Number.parseFloat(getComputedStyle(bodyRef.current).paddingTop) || 0 : 0;
    const top = (root?.scrollTop ?? 0) - inset;
    const index = current.atOffset(Math.max(0, top));
    return {
      position: current.blocks[index]?.pos ?? 0,
      offset: top - current.offsets[index],
    };
  }, []);
  useEffect(() => {
    if (!relativeBlockNumbers) return;
    const position = Math.min(doc.content.size, copyPosition.current ?? capture().position);
    setCurrentNumber(Math.min(doc.childCount, doc.resolve(position).index(0) + 1));
  }, [relativeBlockNumbers, doc, capture]);
  const preserve = useCallback(() => {
    pendingAnchor.current = restoringViewport.current ?? capture();
  }, [capture]);
  const previousFocus = useRef(props.focusMode);
  useEffect(() => {
    const invalidateTypography = () => {
      if (!rootRef.current || heights.current.size === 0) return;
      if (!pendingAnchor.current && active && rootRef.current.isConnected && rootRef.current.clientWidth > 0 && rootRef.current.clientHeight > 0) preserve();
      heights.current.clear();
      setRevision(value => value + 1);
    };
    window.addEventListener(READING_TYPOGRAPHY_WILL_CHANGE, invalidateTypography);
    return () => window.removeEventListener(READING_TYPOGRAPHY_WILL_CHANGE, invalidateTypography);
  }, [active, preserve]);
  useLayoutEffect(() => {
    if (previousFocus.current !== props.focusMode) {
      previousFocus.current = props.focusMode;
      // Layout classes have already changed here. Capture before reflow via
      // the last reading anchor, rather than a newly clamped scroll offset.
      pendingAnchor.current = savedAnchor.current;
      scrollBusy.current = false;
    } else preserve();
    heights.current.clear();
    setRevision((value) => value + 1);
  }, [
    props.editorFontSize,
    props.cjkLatinSpacing,
    props.showLineNumbers,
    renderedFoldGutter,
    props.focusMode,
    preserve,
  ]);
  const jump = useCallback(
    (position: number, offset = 0, match?: SearchMatch, requestId?: number) => {
      if (documentNavigation) {
        const history = useNavigationStore.getState();
        const superseded = pendingJump.current?.requestId;
        if (requestId === undefined && superseded !== undefined) history.consumed(superseded);
        history.record({ noteId, from: position, to: position }, true);
      }
      // Scroll settlement and remeasurement manage the layout anchor only.
      // An explicit destination remains pending until the next layout applies it.
      restoringViewport.current = null;
      scrolledToEnd.current = false;
      pendingJump.current = { position, offset, requestId };
      scrollBusy.current = false;
      pendingMatch.current = match ?? null;
      setCurrentNumber(Math.min(doc.childCount, doc.resolve(position).index(0) + 1));
      doc.descendants((node, pos) => {
        if (position < pos || position >= pos + node.nodeSize) return false;
        if (
          position >= pos &&
          (node.type.name === "blockquote" || node.type.name === "codeBlock" || node.type.name === "htmlDetails")
        )
          states.set(pos, { ...states.get(pos), collapsed: false });
        return true;
      });
      setFolds((current) => {
        const next = new Set(current);
        for (const section of sections)
          if (position >= section.headingEnd && position < section.end)
            next.delete(section.key);
        return next;
      });
      setRevision((value) => value + 1);
    },
    [sections, doc, states, noteId, documentNavigation],
  );
  const reveal = useCallback((position: number, offset = 0) => {
    const target = Math.max(0, Math.min(position, doc.content.size));
    jump(target, offset);
    // WebKit can shift the viewport when the destination rows mount.
    restoringViewport.current = { position: target, offset };
  }, [doc, jump]);
  const bindVirtualReader = workspaceHost?.bindVirtualReader;
  useLayoutEffect(() => {
    if (!bindVirtualReader) return;
    bindVirtualReader({
      capture: () => rootRef.current?.clientHeight ? capture() : savedAnchor.current,
      reveal,
    });
    return () => bindVirtualReader(null);
  }, [bindVirtualReader, capture, reveal]);
  const bindHeadingNavigation = workspaceHost?.bindHeadingNavigation;
  useEffect(() => {
    if (!bindHeadingNavigation || !active) return;
    bindHeadingNavigation(fragment => {
      const heading = resolveHeadingFragment(fragment, [], doc);
      if (heading) reveal(heading.pos);
      return Boolean(heading);
    });
    return () => bindHeadingNavigation(null);
  }, [active, bindHeadingNavigation, doc, reveal]);
  const revealAnnotation = useCallback((annotation: ReadingAnnotation, anchor?: HTMLElement | null) => {
    if (annotationLeaveTimer.current !== null) window.clearTimeout(annotationLeaveTimer.current);
    const rect = anchor?.getBoundingClientRect();
    const width = Math.min(340, window.innerWidth - 24);
    setAnnotationPopover({
      id: annotation.id,
      left: Math.max(12, Math.min(rect?.left ?? window.innerWidth / 2 - width / 2, window.innerWidth - width - 12)),
      top: Math.max(12, Math.min((rect?.bottom ?? 80) + 6, window.innerHeight - 180)),
    });
  }, []);
  const handleAnnotationPointerOver = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!annotationsEnabled) return;
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-reading-annotation]") : null;
    if (!target) return;
    const item = annotations.find(annotation => annotation.id === target.dataset.readingAnnotation);
    if (item) revealAnnotation(item, target);
  }, [annotations, revealAnnotation, annotationsEnabled]);
  const handleAnnotationPointerOut = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-reading-annotation]") : null;
    const related = event.relatedTarget instanceof Element ? event.relatedTarget : null;
    if (!target || related?.closest(`[data-reading-annotation="${target.dataset.readingAnnotation}"]`) || related?.closest(".reading-annotation-bubble")) return;
    if (annotationLeaveTimer.current !== null) window.clearTimeout(annotationLeaveTimer.current);
    annotationLeaveTimer.current = window.setTimeout(() => setAnnotationPopover(current => current?.id === target.dataset.readingAnnotation ? null : current), 180);
  }, []);
  useEffect(() => () => { if (annotationLeaveTimer.current !== null) window.clearTimeout(annotationLeaveTimer.current); }, []);
  const addAnnotation = useCallback(async (range: { from: number; to: number }) => {
    if (!annotationsEnabled) return;
    if (!props.readonly || annotations.some(item => range.from < item.to && range.to > item.from)) {
      setNotice("该范围已有阅读标注");
      return;
    }
    try {
      const annotation = createReadingAnnotation(noteId, doc, range.from, range.to);
      await putReadingAnnotation(annotation);
      setAnnotations(current => [...current, annotation].sort((a, b) => a.from - b.from));
      setAnnotationContext(null);
    } catch (error) { setNotice(error instanceof Error ? error.message : "创建阅读标注失败"); }
  }, [annotations, doc, noteId, props.readonly, annotationsEnabled]);
  const updateAnnotation = useCallback(async (id: string, note: string) => {
    const current = annotations.find(item => item.id === id);
    if (!current) return;
    const updated = { ...current, note: note.trim(), updatedAt: new Date().toISOString() };
    await putReadingAnnotation(updated);
    setAnnotations(items => items.map(item => item.id === id ? updated : item));
  }, [annotations]);
  const removeAnnotation = useCallback(async (id: string) => {
    await deleteReadingAnnotation(id);
    setAnnotations(items => items.filter(item => item.id !== id));
    setAnnotationPopover(current => current?.id === id ? null : current);
  }, []);
  const navigationTarget = useNavigationStore(state => documentNavigation && state.target?.noteId === noteId ? state.target : null);
  const navigateHeading = useCallback((item: { pos: number }) => {
    pendingBlockJump.current = item.pos;
    jump(item.pos);
  }, [jump]);
  useEffect(() => {
    if (!active || !documentNavigation) return;
    const history = useNavigationStore.getState();
    history.activate(noteId);
    const position = capture().position;
    history.record({ noteId, from: position, to: position });
  }, [noteId, capture, active, documentNavigation]);
  useEffect(() => {
    if (!navigationTarget || !active) return;
    pendingBlockJump.current = null;
    pendingFootnote.current = null;
    jump(Math.max(0, Math.min(navigationTarget.from, doc.content.size)), 0, undefined, navigationTarget.requestId);
  }, [navigationTarget, jump, doc, active]);
  const fallback = useCallback(() => {
    handoffReadingAnchor(noteId, capture());
    onFallback();
  }, [capture, noteId, onFallback]);
  const updateBlock = (pos: number, value: BlockState) => {
    scrollBusy.current = false;
    preserve();
    states.set(pos, { ...states.get(pos), ...value });
    setRevision((current) => current + 1);
  };
  const toggleHeading = (pos: number) => {
    const section = sectionByPos.get(pos);
    if (!section || section.end <= section.headingEnd) return;
    scrollBusy.current = false;
    preserve();
    setFolds((current) => {
      const next = new Set(current);
      if (next.has(section.key)) next.delete(section.key);
      else next.add(section.key);
      return next;
    });
  };
  useEffect(() => {
    if (props.sensitive) return;
    sessionHeadingFoldStore.save(noteId, {
      version: 1,
      collapsedKeys: [...folds],
    });
  }, [noteId, folds, props.sensitive]);
  useEffect(() => {
    onOutlineAvailabilityChange?.(sections.length > 0);
    onStickyTitleChange?.(null);
  }, [onOutlineAvailabilityChange, onStickyTitleChange, sections.length]);

  useLayoutEffect(() => {
    let initial = takeReadingAnchor(noteId);
    if (!initial && !props.sensitive) {
      try {
        const saved = readReadingState(noteId).virtual;
        const stored = saved ? { ...saved, version: saved.revision } : JSON.parse(localStorage.getItem(anchorKey) ?? "null");
        if (
          stored?.version === initialContentVersion.current &&
          Number.isFinite(stored.position) &&
          Number.isFinite(stored.offset)
        )
          initial = stored;
      } catch {
        /* malformed or unavailable browser storage */
      }
    }
    // Restoring a viewport is not explicit navigation into a folded block.
    // Preserve code/quote/details state; only user-requested jumps reveal it.
    if (initial) {
      pendingAnchor.current = initial;
      if (initial.selection !== undefined) {
        const position = Math.max(0, Math.min(doc.content.size, initial.selection));
        copyPosition.current = position;
        setCurrentNumber(Math.min(doc.childCount, doc.resolve(position).index(0) + 1));
      }
    }
  }, [anchorKey, jump, noteId, props.sensitive, doc]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const destination = pendingJump.current;
    const anchor = destination ?? (scrollBusy.current ? null : pendingAnchor.current);
    // A pinned selection can mount hundreds of rows in one pass. WebKit
    // clamps scrollTop to the old spacer extent until the new layout commits.
    if (!anchor && scrolledToEnd.current && !restoringViewport.current) {
      root.scrollTop = root.scrollHeight;
    }
    if (anchor) {
      const index = layout.atPosition(anchor.position);
      const inset = bodyRef.current ? Number.parseFloat(getComputedStyle(bodyRef.current).paddingTop) || 0 : 0;
      root.scrollTop = Math.max(0, inset + layout.offsets[index] + anchor.offset);
      pendingAnchor.current = null;
      pendingJump.current = null;
      if (destination?.requestId !== undefined) useNavigationStore.getState().consumed(destination.requestId);
    }
    setViewport((current) =>
      current.top === root.scrollTop && current.height === root.clientHeight
        ? current
        : { top: root.scrollTop, height: root.clientHeight },
    );
    savedAnchor.current = capture();
  }, [layout, capture]);

  useEffect(() => {
    const root = rootRef.current!;
    let frame = 0,
      timer = 0;
    let width = root.clientWidth;
    const persist = () => {
      if (props.sensitive) return;
      const anchor = savedAnchor.current;
      patchReadingState(noteId, { virtual: { ...anchor, revision: contentVersion } });
      try {
        localStorage.setItem(
          anchorKey,
          JSON.stringify({ ...anchor, version: contentVersion }),
        );
      } catch {
        /* best effort */
      }
    };
    const captureAndPersist = () => {
      if (root.isConnected && !root.closest("[inert]") && root.clientHeight > 0 && !pendingAnchor.current && !pendingJump.current)
        savedAnchor.current = capture();
      persist();
    };
    const settle = () => {
      if (touchDown.current || !root.isConnected || root.closest("[inert]")) return;
      scrollBusy.current = false;
      // User scrolling wins over a deferred geometry correction.
      pendingAnchor.current = null;
      if (pendingJump.current) return;
      savedAnchor.current = capture();
      persist();
    };
    const scroll = () => {
      if (!root.isConnected || root.closest("[inert]")) return;
      // Capture before the next frame: a document switch can cancel that frame.
      savedAnchor.current = capture();
      // Remember the edge before replacing estimated rows with real DOM.
      scrolledToEnd.current = root.scrollTop > 0 && root.scrollHeight - root.scrollTop - root.clientHeight <= 1;
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          setViewport({ top: root.scrollTop, height: root.clientHeight });
          savedAnchor.current = capture();
        });
      clearTimeout(timer);
      timer = window.setTimeout(settle, 180);
    };
    const start = () => {
      touchDown.current = true;
      scrollBusy.current = true;
      restoringViewport.current = null;
    };
    const end = () => {
      touchDown.current = false;
      clearTimeout(timer);
      timer = window.setTimeout(settle, 180);
    };
    const wheel = () => {
      scrollBusy.current = true;
      restoringViewport.current = null;
      clearTimeout(timer);
      timer = window.setTimeout(settle, 180);
    };
    const resize = new ResizeObserver(() => {
      if (root.clientWidth <= 0 || root.clientHeight <= 0) return;
      if (root.clientWidth !== width) {
        if (!pendingAnchor.current) preserve();
        width = root.clientWidth;
        heights.current.clear();
        setRevision((value) => value + 1);
      }
      setViewport({ top: root.scrollTop, height: root.clientHeight });
    });
    resize.observe(root);
    root.addEventListener("scroll", scroll, { passive: true });
    root.addEventListener("wheel", wheel, { passive: true });
    root.addEventListener("touchstart", start, { passive: true });
    root.addEventListener("touchend", end, { passive: true });
    root.addEventListener("touchcancel", end, { passive: true });
    window.addEventListener("pagehide", captureAndPersist);
    window.addEventListener("beforeunload", captureAndPersist);
    window.addEventListener(READING_POSITION_FLUSH_EVENT, captureAndPersist);
    document.addEventListener("visibilitychange", persist);
    return () => {
      persist();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      resize.disconnect();
      root.removeEventListener("scroll", scroll);
      root.removeEventListener("wheel", wheel);
      root.removeEventListener("touchstart", start);
      root.removeEventListener("touchend", end);
      root.removeEventListener("touchcancel", end);
      window.removeEventListener("pagehide", captureAndPersist);
      window.removeEventListener("beforeunload", captureAndPersist);
      window.removeEventListener(READING_POSITION_FLUSH_EVENT, captureAndPersist);
      document.removeEventListener("visibilitychange", persist);
    };
  }, [anchorKey, contentVersion, capture, preserve, noteId, props.sensitive]);

  const windowRange = layout.window(viewport.top, viewport.height);
  const start = selectionWindow
    ? Math.min(windowRange[0], selectionWindow[0])
    : windowRange[0];
  const end = Math.min(
    blocks.length,
    selectionWindow
      ? Math.max(windowRange[1], selectionWindow[1])
      : windowRange[1],
  );
  useLayoutEffect(() => {
    const body = bodyRef.current!;
    const measure = () => {
      const changes: [number, number][] = [];
      const toolbarCenters: [HTMLElement, string][] = [];
      for (const row of body.querySelectorAll<HTMLElement>(
        "[data-reading-row]",
      )) {
        const pos = Number(row.dataset.position);
        const rowRect = row.getBoundingClientRect();
        let height = rowRect.height;
        if (row.matches("tbody")) {
          // Include the table wrapper margins only at the edges.
          const wrapper = row.closest<HTMLElement>(".vr-row")!;
          if (!row.previousElementSibling) height += rowRect.top - wrapper.getBoundingClientRect().top;
          if (!row.nextElementSibling) height += wrapper.getBoundingClientRect().bottom - rowRect.bottom;
        }
        if (row.dataset.blockType === "codeBlock") {
          const toolbar = row.querySelector<HTMLElement>(".vr-code-toolbar, .document-toc-block > header");
          if (toolbar) {
            const title = toolbar.querySelector<HTMLElement>(".structured-block-caption, strong");
            const rect = (title ?? toolbar).getBoundingClientRect();
            const center = `${rect.top - rowRect.top + rect.height / 2}px`;
            if (row.style.getPropertyValue("--vr-block-toolbar-center") !== center) toolbarCenters.push([row, center]);
          }
        }
        if (
          height > 0 &&
          Math.abs((heights.current.get(pos) ?? -1) - height) > 0.5
        )
          changes.push([pos, height]);
      }
      for (const [row, center] of toolbarCenters) row.style.setProperty("--vr-block-toolbar-center", center);
      const root = rootRef.current;
      const keepEnd = root && scrolledToEnd.current && end === blocks.length &&
        !pendingJump.current && !pendingAnchor.current && !restoringViewport.current;
      // Keep the user's end position through row mounting and subsequent
      // ResizeObserver passes, even when all rows have cached measurements.
      if (keepEnd) root.scrollTop = root.scrollHeight;
      if (!changes.length) {
        if (restoringViewport.current) {
          const target = layoutRef.current.atPosition(restoringViewport.current.position);
          if (target >= start && target < end) {
            pendingAnchor.current = restoringViewport.current;
            restoringViewport.current = null;
            setRevision(value => value + 1);
          }
        }
        return;
      }
      if (!keepEnd && !pendingAnchor.current && !scrollBusy.current) preserve();
      for (const [pos, height] of changes) heights.current.set(pos, height);
      setRevision((value) => value + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const row of body.querySelectorAll("[data-reading-row]"))
      observer.observe(row);
    return () => observer.disconnect();
  }, [
    start,
    end,
    blocks,
    props.editorFontSize,
    props.showLineNumbers,
    preserve,
  ]);

  useLayoutEffect(() => {
    const id = pendingFootnote.current;
    const root = rootRef.current;
    const body = bodyRef.current;
    if (!id || !root || !body) return;
    const target = findFootnoteElement(body, id);
    if (!target) return;
    const row = target.closest<HTMLElement>("[data-reading-row]");
    if (!row) return;
    const previousTop = root.scrollTop;
    const rect = target.getBoundingClientRect();
    centerSearchMatch(root, rect);
    target.focus({ preventScroll: true });
    const offset = root.scrollTop - previousTop + root.getBoundingClientRect().top - row.getBoundingClientRect().top;
    pendingAnchor.current = { position: Number(row.dataset.position), offset };
    savedAnchor.current = pendingAnchor.current;
    pendingFootnote.current = null;
    setViewport({ top: root.scrollTop, height: root.clientHeight });
  }, [start, end, layout]);

  useLayoutEffect(() => {
    const position = pendingBlockJump.current;
    const root = rootRef.current;
    if (position === null || !root) return;
    const block = layout.blocks[layout.atPosition(position)];
    const row = block && bodyRef.current?.querySelector<HTMLElement>(`[data-reading-row][data-position="${block.pos}"]`);
    if (!row) return;
    // Estimated heights can shift during mounting. Refine the explicit bookmark/heading
    // destination once its real row is available, then preserve that viewport.
    const rowRect = row.getBoundingClientRect();
    const previousTop = root.scrollTop;
    centerSearchMatch(root, rowRect);
    const offset = root.scrollTop - previousTop + root.getBoundingClientRect().top - rowRect.top;
    pendingAnchor.current = { position: block.pos, offset };
    savedAnchor.current = pendingAnchor.current;
    pendingBlockJump.current = null;
    setViewport({ top: root.scrollTop, height: root.clientHeight });
  }, [start, end, layout]);

  useLayoutEffect(() => {
    const target = pendingMatch.current;
    if (!target || activeMatch?.from !== target.from) return;
    const mark = bodyRef.current?.querySelector<HTMLElement>(
      "mark.search-match-active",
    );
    const row = mark?.closest<HTMLElement>("[data-reading-row]");
    const root = rootRef.current;
    if (!mark || !row || !root) return;
    const inner = mark.closest<HTMLElement>(".code-block-inner");
    if (inner) {
      const hit = mark.getBoundingClientRect(), frame = inner.getBoundingClientRect();
      inner.scrollTop += hit.top - frame.top - (inner.clientHeight - hit.height) / 2;
      const pre = mark.closest("pre");
      if (pre && pre.scrollWidth > pre.clientWidth) pre.scrollLeft += hit.left - pre.getBoundingClientRect().left - (pre.clientWidth - hit.width) / 2;
    }
    // Resolve text geometry after mounting, including matches deep inside a
    // paragraph or a previously collapsed quote/code block.
    const rect = mark.getClientRects()[0] ?? mark.getBoundingClientRect();
    const rowTop = row.getBoundingClientRect().top;
    const rootTop = root.getBoundingClientRect().top;
    const previousTop = root.scrollTop;
    centerSearchMatch(root, rect);
    // 后续块高度测量仍以实际滚动位置为锚点，避免把居中的命中拉回顶部。
    const offset = root.scrollTop - previousTop + rootTop - rowTop;
    pendingAnchor.current = { position: Number(row.dataset.position), offset };
    pendingMatch.current = null;
    savedAnchor.current = pendingAnchor.current;
    setViewport({ top: root.scrollTop, height: root.clientHeight });
  }, [activeMatch, start, end, layout]);

  useEffect(() => {
    // Retain every rendered block once a native range exists. Never recycle its
    // anchor/focus DOM; expanding a selection grows this pinned contiguous range.
    const select = () => {
      const selection = window.getSelection();
      const node = selection?.focusNode;
      const element = node instanceof Element ? node : node?.parentElement;
      const row = element?.closest<HTMLElement>("[data-reading-row]");
      if (relativeBlockNumbers && row && bodyRef.current?.contains(row)) setCurrentNumber(Number(row.dataset.blockNumber));
      const inside =
        selection &&
        !selection.isCollapsed &&
        bodyRef.current?.contains(selection.anchorNode);
      if (!inside) {
        selectedBlocks.current = null;
        setSelectionWindow(null);
        return;
      }
      const previous = selectedBlocks.current;
      const range: [number, number] = [
        Math.min(previous?.[0] ?? start, start),
        Math.max(previous?.[1] ?? end, end),
      ];
      selectedBlocks.current = range;
      setSelectionWindow(range);
    };
    document.addEventListener("selectionchange", select);
    return () => document.removeEventListener("selectionchange", select);
  }, [start, end, relativeBlockNumbers]);
  useEffect(() => {
    if (!selectionWindow) return;
    if (start < selectionWindow[0] || end > selectionWindow[1]) {
      selectedBlocks.current = [start, end];
      setSelectionWindow([start, end]);
    }
  }, [start, end, selectionWindow]);

  const lastOutline = useRef(props.outlineRequestId);
  const lastBookmark = useRef(props.bookmarkRequestId);
  useEffect(() => {
    if (props.outlineRequestId !== lastOutline.current) {
      lastOutline.current = props.outlineRequestId;
      openPanel("outline");
    }
    if (props.bookmarkRequestId !== lastBookmark.current) {
      lastBookmark.current = props.bookmarkRequestId;
      openPanel("bookmarks");
    }
  }, [props.outlineRequestId, props.bookmarkRequestId, openPanel]);
  useEffect(() => {
    const target = searchTarget;
    if (!target || target.noteId !== noteId) return;
    if (target.headingFragment) {
      const heading = resolveHeadingFragment(target.headingFragment, [], doc);
      if (heading) {
        pendingBlockJump.current = heading.pos;
        jump(heading.pos);
      } else setNotice(`找不到标题或锚点“${target.headingFragment}”`);
      onSearchTargetConsumed?.(target.requestId);
      return;
    }
    if (target.referenceId) {
      const anchor = props.content.metadata?.referenceAnchors?.find(item => item.id === target.referenceId && !item.deleted);
      if (anchor) {
        const match = anchor.kind === "range" ? { from: anchor.from, to: anchor.to } : undefined;
        setReferenceMatch(match);
        pendingBlockJump.current = match ? null : anchor.from;
        jump(anchor.from, 0, match);
      }
      else setNotice("引用目标已删除或不存在");
      onSearchTargetConsumed?.(target.requestId);
      return;
    }
    if (target.bookmarkId) {
      const bookmark = props.content.metadata?.bookmarks?.find(item => item.id === target.bookmarkId);
      if (bookmark) {
        pendingBlockJump.current = bookmark.position;
        jump(bookmark.position);
      }
      onSearchTargetConsumed?.(target.requestId);
      return;
    }
    const found = findSearchMatches(doc, target.query);
    setReferenceMatch(undefined);
    setQuery(target.query);
    setMatchIndex(0);
    openPanel("search");
    if (found[0]) jump(found[0].from, 0, found[0]);
    onSearchTargetConsumed?.(target.requestId);
  }, [searchTarget, onSearchTargetConsumed, doc, noteId, jump, openPanel, props.content.metadata?.bookmarks, props.content.metadata?.referenceAnchors]);

  const outlineTriggerRef = useRef<HTMLButtonElement>(null);
  const bookmarkTriggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const preview = active ? (mobileDrawerViewport ? panel : desktopPanels.preview === "bookmark" ? "bookmarks" : desktopPanels.preview) : null;
  const documentPanelStyle = useDocumentPanelPosition({
    open: (preview === "outline" || preview === "bookmarks") && (!mobileDrawerViewport || presentation === "popover"),
    triggerRef: preview === "bookmarks" ? bookmarkTriggerRef : outlineTriggerRef,
    panelRef, compact: mobileDrawerViewport, layoutKey: `${props.focusMode}:${preview}`,
    width: mobileDrawerViewport ? 380 : desktopPanels.previewWidths[preview === "bookmarks" ? "bookmark" : "outline"],
  });
  useEffect(
    () =>
      bindViewportEdgeSwipe("right", (touch) => {
        if (!active || !mobileDrawerViewport) return null;
        const viewport = swipeViewport();
        if (touch.clientY >= viewport.middleY) return null;
        const target = lastMobilePanel.current;
        if (target === "outline" && sections.length === 0) return () => openPanel("bookmarks", true);
        return () => openPanel(target, true);
      }),
    [active, mobileDrawerViewport, sections.length, openPanel],
  );
  const [blockJumpValue, setBlockJumpValue] = useState<string | null>(null);
  const [blockJumpError, setBlockJumpError] = useState("");
  const blockJumpInput = useRef<HTMLInputElement>(null);
  const blockJumpOpen = blockJumpValue !== null;
  useEffect(() => {
    if (blockJumpOpen) {
      blockJumpInput.current?.focus({ preventScroll: true });
      blockJumpInput.current?.select();
    }
  }, [blockJumpOpen]);
  const closeBlockJump = useCallback(() => {
    setBlockJumpValue(null);
    bodyRef.current?.focus({ preventScroll: true });
  }, []);
  const toggleBlockJump = useCallback(() => {
    if (!active || !canJumpInDocument(bodyRef.current)) return;
    if (blockJumpValue !== null) {
      closeBlockJump();
      return;
    }
    const position = capture().position;
    let number = 1;
    doc.forEach((_node, pos, index) => { if (pos <= position) number = index + 1; });
    setPanel(null);
    setBlockJumpError("");
    setBlockJumpValue(String(number));
  }, [active, blockJumpValue, capture, closeBlockJump, doc]);
  const openFind = useCallback(() => {
    setBlockJumpValue(null);
    openPanel("search");
  }, [openPanel]);
  const submitBlockJump = () => {
    if (!active || !canJumpInDocument(bodyRef.current)) { setBlockJumpValue(null); return; }
    const number = Number(blockJumpValue);
    if (!/^\d+$/.test(blockJumpValue?.trim() ?? "") || number < 1 || number > doc.childCount) {
      setBlockJumpError(`请输入 1–${doc.childCount}`);
      return;
    }
    doc.forEach((_node, pos, index) => {
      if (index === number - 1) navigateHeading({ pos });
    });
    closeBlockJump();
  };
  const selectAll = useCallback(() => {
    if (!active || !canJumpInDocument(bodyRef.current)) return;
    // Only the complete renderer can select rows outside the mounted window.
    handoffReadingAnchor(noteId, capture());
    onFallback(true);
  }, [active, capture, noteId, onFallback]);
  useEffect(() => {
    const body = bodyRef.current;
    if (!active || !body) return;
    body.addEventListener(SELECT_FOCUSED_CONTENT_EVENT, selectAll);
    return () => body.removeEventListener(SELECT_FOCUSED_CONTENT_EVENT, selectAll);
  }, [active, selectAll]);
  useEffect(() => {
    if (!active) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || rootRef.current?.closest("[inert]")) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.target instanceof Element && event.target.closest(".settings-overlay, .block-workspace, .pdf-reader")) return;
      if (event.key === "Escape") {
        if ([...document.querySelectorAll('[role="dialog"], [role="menu"], dialog[open], .builtin-plugin-notice')]
          .some(element => element.getClientRects().length > 0)) return;
        if (query) {
          event.preventDefault();
          event.stopImmediatePropagation();
          setQuery("");
          setMatchIndex(0);
        }
        setPanel(null);
        if (blockJumpValue !== null) {
          event.preventDefault();
          closeBlockJump();
        }
      }
      if (
        isSelectAllShortcut(event) &&
        !(event.target instanceof Element && event.target.closest("input, textarea, select, [role=menu], dialog")) &&
        (event.target === document.body || bodyRef.current?.contains(event.target as Node)) &&
        (bodyRef.current?.contains(document.activeElement) || bodyRef.current?.contains(window.getSelection()?.anchorNode ?? null) || bodyRef.current?.matches(":hover"))
      ) {
        event.preventDefault();
        event.stopPropagation();
        selectAll();
      }
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [active, query, closeBlockJump, selectAll, blockJumpValue]);
  const lastDoubleFold = useRef<{ time: number; number: number } | null>(null);
  const tap = useRef<{
    pos: number;
    time: number;
    x: number;
    y: number;
  } | null>(null);
  const pointer = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const bookmarks = props.content.metadata?.bookmarks ?? [];
  const annotationPanelItems = sortedPanelItems([
    ...bookmarks.map(item => ({ kind: "bookmark" as const, id: item.id, position: item.position, text: item.label || item.preview || "书签", date: item.createdAt, bookmark: item })),
    ...annotations.map(item => ({ kind: "annotation" as const, id: item.id, position: item.from, text: item.note || item.exact, date: item.createdAt, annotation: item })),
  ], bookmarkDisplayConfig, item => item.text, item => item.date, item => item.id);
  const annotationTotal = bookmarks.length + annotations.length;
  const { onBookmarkCountChange } = props;
  useEffect(() => { onBookmarkCountChange?.(bookmarks.length); }, [onBookmarkCountChange, bookmarks.length]);
  useEffect(() => () => onBookmarkCountChange?.(0), [onBookmarkCountChange]);
  const blockMenuActions = (): BlockMenuAction[] => {
    if (!blockMenu || blockMenu.doc !== doc) return [];
    const pos = blockMenu.position, node = doc.nodeAt(pos);
    if (!node) return [];
    const headingHref = node.type.name === "heading" ? headingHrefAt(doc, pos) : undefined;
    const bookmark = bookmarks.find(item => item.position >= pos && item.position < pos + node.nodeSize);
    const actions: BlockMenuAction[] = [
      ...(["formatted", "markdown", "text"] as const).map((mode, index) => ({ label: ["复制内容", "复制 Markdown", "复制纯文本"][index], run: () => { void copyDocumentBlock(doc, pos, mode).then(() => setNotice("已复制此块"), () => setNotice("复制块失败，请重试")); } })),
      ...(headingHref ? [{ label: "复制标题锚点", run: () => {
        void copyToClipboard(headingHref, { reportFailure: true }).then(() => setNotice("已复制标题锚点"), () => setNotice("复制标题锚点失败，请重试"));
      } }] : []),
      ...(workspaceHost?.references === false ? [] : [{ label: "复制块引用", run: () => {
        const anchor = referenceAnchorAt(doc, "block", pos);
        const existing = props.content.metadata?.referenceAnchors ?? [];
        const reused = existing.find(item => !item.deleted && item.kind === anchor.kind && item.from === anchor.from && item.to === anchor.to);
        const target = reused ?? anchor;
        if (!reused) props.onContentChange(() => ({ ...props.content, metadata: { ...props.content.metadata, referenceAnchors: [...existing, anchor] } }), { metadataOnly: true });
        void copyToClipboard(deltaToMarkdown({ ops: [{ insert: target.preview, attributes: { link: `nr-note://${noteId}#nr-ref-${target.id}` } }, { insert: "\n" }] }), { reportFailure: true, beforeCopy: () => props.onFlush?.() ?? Promise.resolve() }).then(() => setNotice("已复制引用，可粘贴到任意文档"), () => setNotice("复制引用失败，请重试"));
      } }]),
      { label: bookmark ? "取消块书签" : "添加块书签", disabled: !bookmark && node.isLeaf, run: () => {
        const next = bookmark ? bookmarks.filter(item => item.id !== bookmark.id) : [...bookmarks, { id: crypto.randomUUID(), position: pos + (node.isTextblock ? 1 : 0), preview: node.textContent.slice(0, 120), createdAt: new Date().toISOString() }];
        props.onContentChange(() => ({ ...props.content, metadata: { ...props.content.metadata, bookmarks: next } }), { metadataOnly: true });
      } },
      { label: "打开块模式", run: () => { queueBlockWorkspace(noteId, pos); fallback(); } },
    ];
    if (sectionByPos.has(pos)) actions.push({ label: "折叠 / 展开本节", run: () => toggleHeading(pos) });
    else if (["codeBlock", "blockquote", "htmlDetails"].includes(node.type.name)) actions.push({ label: "折叠 / 展开此块", run: () => updateBlock(pos, { collapsed: !(states.get(pos)?.collapsed ?? (node.type.name === "htmlDetails" ? node.attrs.open !== true : node.attrs.collapsed === true)) }) });
    actions.push(...blockSpecificMenu(blockReadingActions(bodyRef.current?.querySelector<HTMLElement>(`.vr-row[data-position="${pos}"]`) ?? null, node.type.name)));
    return actions;
  };
  const exportDocument = (format: "pdf" | "html") => {
    const snapshot = document.implementation.createHTMLDocument();
    const body = snapshot.body;
    body.append(DOMSerializer.fromSchema(doc.type.schema).serializeFragment(doc.content, { document: snapshot }));
    const options = { title: props.title ?? "无标题", contentHtml: body.innerHTML, metadata: props.pdfDocumentInfo, resolveImage: resolveExportImage };
    if (format === "html") exportDocumentAsHtml(options);
    else if (!exportDocumentAsPdf(options)) window.alert("无法打开 PDF 打印页，请允许此站点打开弹出窗口后重试。");
  };
  const outlineCommand = {
    run: () => mobileDrawerViewport ? openPanel(panel === "outline" ? null : "outline") : togglePinnedPanel("outline"),
    checked: mobileDrawerViewport ? panel === "outline" : desktopPanels.selected("outline") || preview === "outline",
    enabled: sections.length > 0,
  };
  const bookmarksCommand = {
    run: () => mobileDrawerViewport ? openPanel(panel === "bookmarks" ? null : "bookmarks") : togglePinnedPanel("bookmark"),
    checked: mobileDrawerViewport ? panel === "bookmarks" : desktopPanels.selected("bookmark") || preview === "bookmarks",
  };
  const toolbar = (
    <>
      {!props.showLineNumbers && <button type="button" title="块级操作" aria-label="块级操作" data-title-block-menu="true" aria-haspopup="menu" aria-expanded={blockMenu !== null} onMouseDown={event => event.preventDefault()} onClick={event => {
        const currentPosition = copyPosition.current ?? capture().position;
        const resolved = doc.resolve(Math.max(0, Math.min(currentPosition, doc.content.size)));
        const index = Math.min(doc.childCount - 1, resolved.index(0));
        let position = 0;
        for (let i = 0; i < index; i++) position += doc.child(i).nodeSize;
        const trigger = event.currentTarget;
        setBlockMenu(current => current?.trigger === trigger && current.doc === doc ? null : { position, number: index + 1, trigger, doc });
      }}><ToolbarIcon name="copy" /></button>}
      {props.documentViewToggle}
      {props.workspaceHost?.pdfExport !== false && <button type="button" title="导出 PDF" aria-label="导出 PDF" onClick={() => exportDocument("pdf")}><ToolbarIcon name="document" /></button>}
      <button type="button" title="导出 HTML" aria-label="导出 HTML" onClick={() => exportDocument("html")}><ToolbarIcon name="code" /></button>
      <button
        ref={outlineTriggerRef}
        type="button"
        title="文档目录"
        aria-label="文档目录"
        aria-expanded={outlineCommand.checked}
        onPointerDown={event => desktopPanels.startDockDrag("outline", event.nativeEvent)} data-document-panel-trigger="outline" data-pinned={desktopPanels.pinned("outline")}
        onPointerEnter={event => desktopPanels.enter("outline", event.pointerType)} onPointerLeave={desktopPanels.leave}
        onClick={outlineCommand.run}
      >
        <FocusModeIcon name="outline" />
      </button>
      <button
        ref={bookmarkTriggerRef}
        type="button"
        title={bookmarkPanelLabel}
        aria-label="文档书签"
        aria-expanded={bookmarksCommand.checked}
        onPointerDown={event => desktopPanels.startDockDrag("bookmark", event.nativeEvent)} data-document-panel-trigger="bookmark" data-pinned={desktopPanels.pinned("bookmark")}
        onPointerEnter={event => desktopPanels.enter("bookmark", event.pointerType)} onPointerLeave={desktopPanels.leave}
        onClick={bookmarksCommand.run}
      >
        <FocusModeIcon name="bookmark" />
        {annotationTotal > 0 && <span className="focus-bookmark-count" aria-hidden="true">{annotationTotal > 99 ? "99+" : annotationTotal}</span>}
      </button>
      {!statusBar.navigationInStatus && props.workspaceHost?.navigationControls}
      {mobileDrawerViewport && <button
        type="button"
        className="document-focus-toggle"
        title={props.focusMode ? "退出专注模式" : "专注模式"}
        aria-label={props.focusMode ? "退出专注模式" : "专注模式"}
        onClick={() => props.onFocusModeChange?.(!props.focusMode)}
      >
        <ToolbarIcon name={props.focusMode ? "compress" : "expand"} />
      </button>}
    </>
  );
  const renderPanel = (kind: "outline" | "bookmarks" | "search") => (
          <section
            ref={preview === kind ? panelRef : undefined}
            className="vr-panel"
            data-document-kind={kind === "search" ? undefined : kind}
            style={kind !== "search" && desktopPanels.pinned(kind === "outline" ? "outline" : "bookmark") ? undefined : kind === "search" ? undefined : documentPanelStyle}
            data-document-preview={!mobileDrawerViewport && kind !== "search" && !desktopPanels.pinned(kind === "outline" ? "outline" : "bookmark") ? true : undefined}
            onPointerEnter={desktopPanels.cancel} onPointerLeave={desktopPanels.leave}
            aria-label={
              kind === "outline"
                ? "文档目录"
                : kind === "bookmarks"
                  ? "文档书签"
                  : "文内搜索"
            }
          >
            {!(kind !== "search" && !mobileDrawerViewport && desktopPanels.pinned(kind === "outline" ? "outline" : "bookmark")) && <button
              type="button"
              className="vr-panel-close"
              aria-label="关闭阅读面板"
              onClick={() => {
                if (kind === "search") { setQuery(""); setMatchIndex(0); }
                if (!mobileDrawerViewport && kind !== "search" && desktopPanels.pinned(kind === "outline" ? "outline" : "bookmark")) togglePinnedPanel(kind === "outline" ? "outline" : "bookmark");
                else { setPanel(null); dismissPreview(); }
              }}
            >
              ×
            </button>}
            {!mobileDrawerViewport && kind !== "search" && !desktopPanels.pinned(kind === "outline" ? "outline" : "bookmark") && <button type="button" onClick={() => togglePinnedPanel(kind === "outline" ? "outline" : "bookmark")}>固定{kind === "outline" ? "目录" : "书签"}</button>}
            {kind === "outline" && (
              <>
                {!mobileDrawerViewport && <h3><OutlinePanelTitle pinned={desktopPanels.pinned("outline")} onCollapse={() => togglePinnedPanel("outline")} /></h3>}
                <div>
                  <button
                    type="button"
                    onClick={() => {
                      preserve();
                      setFolds(new Set(collapsedHeadingKeysForAll(sections)));
                    }}
                  >
                    全部折叠
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      preserve();
                      setFolds(new Set());
                    }}
                  >
                    全部展开
                  </button>
                </div>
                {outlineDisplayConfig?.showCounts && <span className="document-outline-count">{sections.length} 项</span>}
                {outlineDisplayConfig?.toolbar.map(command => <button key={command} type="button" aria-label="定位当前标题" title="定位当前标题" data-panel-display-command={command}
                  onClick={event => panelDisplays.run("document-outline", outlineDisplayConfig, command, { "outline.reveal-current": () => {
                    const position = capture().position;
                    const index = sections.reduce((last, section, index) => section.pos <= position ? index : last, 0);
                    event.currentTarget.closest("section")?.querySelectorAll(".vr-outline-row")[Math.max(0, index)]?.scrollIntoView({ block: "nearest" });
                  } })}><ToolbarIcon name="search" /></button>)}
                {sections.map((section, index) => (
                  <div
                    className="vr-outline-row"
                    data-hierarchy-level={section.level}
                    data-panel-display={outlineDisplayConfig ? "plugin" : undefined}
                    key={section.key}
                    title={outlineDisplayConfig?.tooltip === "path" ? outlinePaths[index] : outlineLabel(section.text, 500)}
                    style={{ "--outline-default-color": `var(--outline-heading-${section.level})`, "--outline-custom-color": `var(--hierarchy-outline-custom-${section.level})`, paddingLeft: (section.level - 1) * 12, ...(outlineDisplayConfig ? { fontFamily: outlineDisplayConfig.font === "mono" ? "var(--font-mono)" : outlineDisplayConfig.font === "sans" ? "var(--font)" : "inherit", fontSize: outlineDisplayConfig.fontSize, minHeight: mobileDrawerViewport ? Math.max(36, outlineDisplayConfig.rowHeight) : outlineDisplayConfig.rowHeight, color: outlineDisplayConfig.labelColor === "accent" ? "var(--accent)" : outlineDisplayConfig.labelColor === "secondary" ? "var(--text-secondary)" : "inherit" } : {}) } as React.CSSProperties}
                  >
                    {sections[index + 1]?.level > section.level ? <button
                      type="button"
                      className="vr-outline-fold"
                      aria-label={`折叠切换 ${outlineLabel(section.text)}`}
                      aria-expanded={!folds.has(section.key)}
                      onClick={() => toggleHeading(section.pos)}
                    >
                      <EditorFoldIcon outline expanded={!folds.has(section.key)} />
                    </button> : <span className="vr-outline-fold-placeholder" aria-hidden="true" />}
                    <button
                      type="button"
                      className="vr-outline-title"
                      data-drawer-swipe-item
                      onClick={() => {
                        jump(section.pos);
                        setPanel(null); dismissPreview();
                      }}
                    >
                      {outlineDisplayConfig?.showMetadata && <span className="document-outline-level">H{section.level} </span>}
                      {outlineLabel(section.text)}
                    </button>
                  </div>
                ))}
              </>
            )}
            {kind === "bookmarks" && (
              <>
                <h3><DocumentPanelTitle label={bookmarkPanelLabel} pinned={!mobileDrawerViewport && desktopPanels.pinned("bookmark")} onCollapse={() => togglePinnedPanel("bookmark")} />{bookmarkDisplayConfig?.showCounts !== false && <span className="document-bookmark-count">{annotationTotal} 项</span>}</h3>
                <PanelDisplayTools target="bookmarks" disabled={!annotationTotal} handlers={{ "bookmarks.reveal-current": () => { const position = capture().position; const nearest = annotationPanelItems.reduce<(typeof annotationPanelItems)[number] | undefined>((current, item) => !current || Math.abs(item.position - position) < Math.abs(current.position - position) ? item : current, undefined); revealPanelItem(bookmarkDisplayListRef.current, nearest?.id); } }} />
                {annotationTotal === 0 && <p>暂无书签</p>}
                <div className="document-bookmark-list" ref={bookmarkDisplayListRef} data-panel-display={bookmarkDisplayConfig ? "plugin" : undefined} style={panelDisplayStyle(bookmarkDisplayConfig) as React.CSSProperties}>
                {annotationPanelItems.map(item => <button
                  type="button"
                  className={`vr-bookmark ${item.kind === "annotation" ? "vr-reading-annotation" : ""}`}
                  data-bookmark-id={item.id}
                  title={item.kind === "bookmark" ? bookmarkTooltip(item.bookmark, bookmarkDisplayConfig) : item.annotation.note || item.annotation.exact}
                  data-drawer-swipe-item
                  key={`${item.kind}:${item.id}`}
                  onClick={() => {
                    jump(item.position);
                    if (item.kind === "annotation") {
                      window.requestAnimationFrame(() => {
                        const marker = bodyRef.current?.querySelector<HTMLElement>(`[data-reading-annotation="${CSS.escape(item.id)}"]`);
                        revealAnnotation(item.annotation, marker);
                      });
                    }
                    setPanel(null); dismissPreview();
                  }}
                >
                  <span className="reading-panel-kind" aria-hidden="true">{item.kind === "annotation" ? "▰" : "◆"}</span>
                  {bookmarkDisplayConfig?.showMetadata && <span className="document-bookmark-index">{doc.resolve(Math.min(doc.content.size, Math.max(0, item.position))).index(0) + 1}</span>}
                  {item.text.length > 140 ? `${item.text.slice(0, 140)}…` : item.text}
                </button>)}
                </div>
                <button type="button" onClick={fallback}>
                  管理书签（完整渲染）
                </button>
              </>
            )}
            {kind === "search" && (
              <>
                <input
                  autoFocus
                  aria-label="搜索正文"
                  value={query}
                  onChange={(event) => {
                    const value = event.target.value;
                    setQuery(value);
                    setMatchIndex(0);
                    const match = findSearchMatches(doc, value)[0];
                    if (match) jump(match.from, 0, match);
                  }}
                />
                <span>
                  {matches.length
                    ? `${matchIndex + 1}/${matches.length}`
                    : "无匹配"}
                </span>
                {[-1, 1].map((direction) => (
                  <button
                    type="button"
                    key={direction}
                    disabled={!matches.length}
                    onClick={() => {
                      const next =
                        (matchIndex + direction + matches.length) %
                        matches.length;
                      setMatchIndex(next);
                      jump(matches[next].from, 0, matches[next]);
                    }}
                  >
                    {direction < 0 ? "上一个" : "下一个"}
                  </button>
                ))}
              </>
            )}
          </section>
  );
  useNativeMenuActions({
    ...editorSessionMenuActions({
      "document.outline": outlineCommand,
      "document.bookmarks": bookmarksCommand,
      "document.find": { run: openFind, checked: panel === "search" },
      "document.jump": { run: toggleBlockJump, checked: blockJumpValue !== null },
    }),
    "document.export-pdf": { run: () => exportDocument("pdf"), enabled: props.workspaceHost?.pdfExport !== false },
    "document.export-html": { run: () => exportDocument("html") },
    ...(workspaceHost?.exportMarkdown ? { "document.export-md": { run: workspaceHost.exportMarkdown } } : {}),
  }, active);
  const tocContext = useMemo(() => ({ items: extractDocumentOutline(doc), navigate: navigateHeading }), [doc, navigateHeading]);
  return (
    <DocumentOutlineContext.Provider value={tocContext}>
    {blockMenu && active && doc === blockMenu.doc && <BlockActionMenu placement={blockMenu.trigger.hasAttribute("data-title-block-menu") ? "below" : "side"} key={blockMenu.position} title={`第 ${blockMenu.number} 块`} blockNumber={blockMenu.number} blockType={doc.nodeAt(blockMenu.position)?.type.name} trigger={blockMenu.trigger} actions={blockMenuActions()} onClose={closeBlockMenu} />}
    <div
      className={`note-editor note-editor-readonly vr-note ${desktopPanelClass(desktopPanels, sections.length > 0)} ${props.cjkLatinSpacing ? "editor-auto-cjk-spacing" : ""} ${props.focusMode ? "focus-mode" : ""} ${props.showLineNumbers ? "show-line-numbers" : ""} ${props.highlightActiveLine ? "" : "no-active-line"}`}
      data-virtual-reader="true"
      onPointerDownCapture={event => {
        if (event.button === 0) lastAnnotationSelection.current = null;
      }}
      onClick={event => {
        const trigger = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-workspace-position]") : null;
        if (!trigger) return;
        queueBlockWorkspace(noteId, Number(trigger.dataset.workspacePosition));
        fallback();
      }}
      style={
        {
          ...desktopPanelStyle(desktopPanels),
          "--editor-font-size": `${props.editorFontSize}px`,
          "--editor-gutter-width": `${editorGutterWidth(doc.childCount, props.showLineNumbers, mobileDrawerViewport || renderedFoldGutter, renderedFoldGutter)}px`,
          "--editor-gutter-number-offset": renderedFoldGutter ? "22px" : "0px",
        } as React.CSSProperties
      }
    >
      {local ? (
        <div className="vr-title document-title-bar">
          <DocumentAccessToggle readonly aria-label="点击设为可编辑" title="点击设为可编辑"
            disabled={!props.onReadonlyChange} onClick={() => {
              handoffReadingAnchor(noteId, capture());
              void props.onReadonlyChange?.(false);
            }} />
          <DocumentTitleField title={props.title || "无标题"} value={props.title || ""} readonly preview
            properties={workspaceHost?.titleProperties} revealOnClick={workspaceHost?.titleRevealOnClick}
            info={workspaceHost?.info} onOpenProperties={workspaceHost?.onOpenProperties}
            onValueChange={() => {}} />
          {toolbar}
          {workspaceHost?.titleActions}
        </div>
      ) : props.focusMode && !props.unifiedTitleBar ? (
        <FocusModeBar target={props.focusToolbarTarget} onOpenProperties={props.onOpenProperties} title={props.title || "无标题"} leading={
          <button type="button" className="focus-readonly-toggle" data-document-readonly="true" aria-label="点击设为可编辑"
            title="点击设为可编辑" aria-pressed="true" disabled={!props.onReadonlyChange}
            onClick={() => {
              handoffReadingAnchor(noteId, capture());
              void props.onReadonlyChange?.(false);
            }}><ToolbarIcon name="lock" /></button>
        }>{toolbar}</FocusModeBar>
      ) : (
        <div className="vr-title">
          {props.titleSecurityAction}
          <button
            type="button"
            data-document-readonly="true"
            aria-pressed="true"
            aria-label="设为可编辑"
            disabled={!props.onReadonlyChange}
            onClick={() => {
              handoffReadingAnchor(noteId, capture());
              void props.onReadonlyChange?.(false);
            }}
          >
            <ToolbarIcon name="lock" />
          </button>
          {props.mobileTitleBar ? <DocumentTitlePreview key={noteId} title={props.title || "无标题"} className={props.saveIssue ? `note-title-save-${props.saveIssue}` : ""} onOpenProperties={props.onOpenProperties} /> : props.onOpenProperties ? <button type="button" className={`vr-properties-title${props.saveIssue ? ` note-title-save-${props.saveIssue}` : ""}`} aria-label="文档属性" onClick={props.onOpenProperties}>{props.title || "无标题"}</button> : <strong className={props.saveIssue ? `note-title-save-${props.saveIssue}` : undefined}>{props.title || "无标题"}</strong>}
          {props.saveIssue && <button type="button" className="workspace-error-indicator" onClick={props.onOpenSaveIssue} aria-label="查看保存错误详情"><ToolbarIcon name="warning" /></button>}
          {toolbar}
        </div>
      )}
      {workspaceHost?.afterTitle}
      <span hidden id={readingHelpId}>当前仅显示可见区域附近的内容。连续朗读请用「完整渲染」，复制所有内容请用「复制全文」。</span>
      <div className="vr-actions" aria-label={local ? "长文档阅读工具栏" : "局部阅读实验工具栏"}>
        <span>{local ? "长文档 · 只读" : "局部阅读 · 实验"}</span>
        <button type="button" onClick={() => jump(0)}>
          顶端
        </button>
        <button
          type="button"
          onClick={() => jump(blocks[blocks.length - 1]?.pos ?? 0)}
        >
          末尾
        </button>
        <button type="button" onClick={openFind}>
          搜索
        </button>
        <button
          type="button"
          onClick={() =>
            void copyToClipboard(
              clipboardSliceToPlainText(new Slice(doc.content, 0, 0), doc),
            )
          }
        >
          复制全文
        </button>
        <button type="button" onClick={fallback}>
          完整渲染
        </button>
      </div>
      {notice && (notice.startsWith("已复制") || notice.startsWith("复制块失败") ?
        <CopyBlockNotice message={notice} onClose={() => setNotice("")} /> :
        <div className="vr-notice" role="status">
          {notice}
          <button type="button" onClick={() => setNotice("")}>
            ×
          </button>
        </div>
      )}
      {blockJumpValue !== null && <DocumentBlockJumpPanel viewportRef={rootRef} inputRef={blockJumpInput} value={blockJumpValue} count={doc.childCount} error={blockJumpError}
        onChange={value => { setBlockJumpValue(value); setBlockJumpError(""); }} onSubmit={submitBlockJump} onClose={closeBlockJump} />}
      <DocumentPanelDrawer
        enabled={mobileDrawerViewport}
        presentation={presentation}
        panel={
          panel === "outline"
            ? "outline"
            : panel === "bookmarks"
              ? "bookmark"
              : null
        }
        hasOutline={sections.length > 0}
        onSelect={(next) =>
          setPanel(next === "outline" ? "outline" : "bookmarks")
        }
        onClose={() => setPanel(null)}
      >
        {mobileDrawerViewport && panel && renderPanel(panel)}
      </DocumentPanelDrawer>
      {!mobileDrawerViewport && <>
        <DesktopDocumentPanels controller={desktopPanels} bookmarkEmpty={annotationTotal === 0}
          outline={(desktopPanels.pinned("outline") || preview === "outline") && sections.length > 0 ? renderPanel("outline") : null}
          bookmark={(desktopPanels.pinned("bookmark") || preview === "bookmarks") ? renderPanel("bookmarks") : null} />
        {panel === "search" && renderPanel("search")}
      </>}
      <div className={`note-editor-scroll vr-scroll ${workspaceHost?.bodyClassName ?? ""}`} aria-label={workspaceHost?.bodyLabel} ref={rootRef}>
        <div
          className="editor-content vr-body"
          ref={bodyRef}
          tabIndex={0}
          role="document"
          aria-label="只读正文"
          aria-describedby={readingHelpId}
          onPointerOver={documentHover.onPointerOver}
          onPointerOut={documentHover.onPointerOut}
          onPointerOverCapture={handleAnnotationPointerOver}
          onPointerOutCapture={handleAnnotationPointerOut}
          onContextMenu={event => {
            const root = bodyRef.current;
            const linkHref = props.useCustomContextMenu !== false ? documentLinkAtTarget(event.target, root) : undefined;
            const range = annotationsEnabled && props.readonly
              ? (root && selectedReadonlyRange(root)) ?? lastAnnotationSelection.current
              : null;
            if (!range && !linkHref) return;
            event.preventDefault();
            event.stopPropagation();
            setAnnotationContext({ x: event.clientX, y: event.clientY, range, linkHref });
          }}
          onPointerDownCapture={event => {
            if (event.button === 0) lastAnnotationSelection.current = null;
          }}
          onPointerUpCapture={() => {
            const root = bodyRef.current;
            const range = root && selectedReadonlyRange(root);
            if (range) lastAnnotationSelection.current = range;
          }}
          onKeyUpCapture={event => {
            if (!props.readonly || !(event.shiftKey || event.key.startsWith("Arrow"))) return;
            const root = bodyRef.current;
            const range = root && selectedReadonlyRange(root);
            if (range) lastAnnotationSelection.current = range;
          }}
          onClick={event => {
            const marker = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-reading-annotation]") : null;
            const item = annotations.find(annotation => annotation.id === marker?.dataset.readingAnnotation);
            if (item) revealAnnotation(item, marker);
            if (event.target instanceof Element && !event.target.closest("button,input,textarea,select")) workspaceHost?.onClick?.(event);
          }}
          onFocusCapture={documentHover.onFocusCapture}
          onBlurCapture={documentHover.onBlurCapture}
          onScrollCapture={documentHover.onScrollCapture}
          onClickCapture={(event) => {
            const heading = headingLinkTarget(event.target, extractDocumentOutline(doc), doc);
            if (heading) {
              event.preventDefault();
              event.stopPropagation();
              navigateHeading(heading);
              return;
            }
            const id = footnoteLinkTarget(event.target);
            if (!id) return;
            event.preventDefault();
            event.stopPropagation();
            const body = bodyRef.current;
            if (body && scrollToFootnote(body, id)) return;
            const position = footnoteBlockPosition(doc, id);
            if (position === null) return;
            pendingFootnote.current = id;
            jump(position);
          }}
          onDoubleClick={(event) => {
            if (
              !props.focusMode ||
              !props.readonlyHeadingFoldInFocusMode ||
              !(event.target instanceof Element) ||
              event.target.closest("button, a")
            )
              return;
            const heading = event.target.closest("h1,h2,h3,h4,h5,h6");
            const row = heading?.closest<HTMLElement>("[data-reading-row]");
            if (row) {
              event.preventDefault();
              event.stopPropagation();
              window.getSelection()?.removeAllRanges();
              if (Date.now() - (tap.current?.time ?? 0) > 500) {
                lastDoubleFold.current = { time: Date.now(), number: Number(row.dataset.blockNumber) };
                setCurrentNumber(Number(row.dataset.blockNumber));
                toggleHeading(Number(row.dataset.position));
              }
            }
          }}
          onMouseDownCapture={(event) => {
            const folded = lastDoubleFold.current;
            if (event.button === 0 && event.detail >= 3 && folded && Date.now() - folded.time < 650) {
              event.preventDefault();
              event.stopPropagation();
              pointer.current = null;
              tap.current = null;
              setCurrentNumber(folded.number);
            }
          }}
          onPointerDown={(event) => {
            const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-reading-row]") : null;
            if (row) {
              copyPosition.current = Number(row.dataset.position);
              setCurrentNumber(Number(row.dataset.blockNumber));
            }
            pointer.current = {
              x: event.clientX,
              y: event.clientY,
              moved: false,
            };
          }}
          onPointerMove={(event) => {
            if (
              pointer.current &&
              Math.hypot(
                event.clientX - pointer.current.x,
                event.clientY - pointer.current.y,
              ) > 12
            )
              pointer.current.moved = true;
          }}
          onPointerCancel={() => {
            pointer.current = null;
            tap.current = null;
          }}
          onPointerUp={(event) => {
            const gesture = pointer.current;
            pointer.current = null;
            if (
              event.pointerType !== "touch" ||
              !gesture ||
              gesture.moved ||
              !props.focusMode ||
              !props.readonlyHeadingFoldInFocusMode ||
              !(event.target instanceof Element) ||
              event.target.closest("button,a")
            )
              return;
            const row = event.target
              .closest("h1,h2,h3,h4,h5,h6")
              ?.closest<HTMLElement>("[data-reading-row]");
            if (!row) return;
            const pos = Number(row.dataset.position),
              time = Date.now(),
              previous = tap.current;
            if (
              previous &&
              previous.pos === pos &&
              time - previous.time < 350 &&
              Math.hypot(
                previous.x - event.clientX,
                previous.y - event.clientY,
              ) < 24
            ) {
              event.preventDefault();
              window.getSelection()?.removeAllRanges();
              toggleHeading(pos);
            }
            tap.current = { pos, time, x: event.clientX, y: event.clientY };
          }}
        >
          <div aria-hidden="true" style={{ height: layout.offsets[start] }} />
          {visibleReadingBlocks(blocks, start, end).map(block => {
            const section = sectionByPos.get(block.pos);
            return (
              <div
                className="vr-row"
                key={block.pos}
                data-reading-row={block.parts ? undefined : true}
                data-block-type={block.node.type.name}
                data-next-heading={block.next?.type.name === "heading" || undefined}
                data-next-heading-level={block.next?.type.name === "heading" ? block.next.attrs.level : undefined}
                data-position={block.pos}
                data-block-number={block.number}
              >
                {!block.segment?.first && <ReadingBlockGutter node={block.node} number={block.number}
                  displayNumber={relativeBlockNumbers ? relativeNumber(block.number, currentNumber, visibleNumbers) : block.number}
                  active={block.number === currentNumber} showFolds={renderedFoldGutter} showNumbers={props.showLineNumbers} relative={relativeBlockNumbers} alignment={relativeBlockNumberAlignment}
                  section={section} folded={!!section && folds.has(section.key)} onToggleFold={() => toggleHeading(block.pos)}
                  onOpen={trigger => setBlockMenu(current => current?.position === block.pos && current.doc === doc ? null : { position: block.pos, number: block.number, trigger, doc })} />}
                <div className={`ProseMirror vr-block${block.number === currentNumber ? " ProseMirror-activeline" : ""}`} contentEditable={false}>
                  {decorateFlowBlock(renderReadonlyBlock(
                    block.node,
                    block.pos,
                    states,
                    updateBlock,
                    activeMatch,
                    props.defaultCodeBlockWrap,
                    followupBlocks.has(block.pos),
                    true,
                    "",
                    annotations,
                    block.parts,
                    local,
                  ), flowAttributes.get(block.pos))}
                </div>
              </div>
            );
          })}
          <div aria-hidden="true" style={{ height: Math.max(0, layout.total - layout.offsets[end]) }} />
        </div>
        <DocumentScrollTail height={Math.max(100, viewport.height - 80)} />
      </div>
      {annotationContext && <div ref={annotationContextRef} className="reading-annotation-context" role="menu" aria-label={annotationContext.range ? "选区标注操作" : "链接操作"} style={{ left: annotationContext.x, top: annotationContext.y }}
        onMouseDown={event => { event.preventDefault(); event.stopPropagation(); }} onClick={event => event.stopPropagation()}>
        {annotationContext.linkHref && workspaceHost?.canOpenLink?.(annotationContext.linkHref) && <button type="button" role="menuitem" onClick={() => {
          const href = annotationContext.linkHref;
          setAnnotationContext(null);
          if (href) workspaceHost.onOpenLink?.(href);
        }}>打开链接</button>}
        {annotationContext.linkHref && <button type="button" role="menuitem" onClick={async () => {
          const href = annotationContext.linkHref;
          setAnnotationContext(null);
          if (!href) return;
          try { await copyToClipboard(href, { reportFailure: true }); setNotice("已复制链接"); }
          catch { setNotice("复制链接失败，请重试"); }
        }}>复制链接</button>}
        {annotationContext.range && <button type="button" role="menuitem" onClick={() => {
          if (!annotationContext.range) return;
          lastAnnotationSelection.current = null;
          void addAnnotation(annotationContext.range);
        }}>添加阅读高亮</button>}
        <button type="button" role="menuitem" onClick={() => setAnnotationContext(null)}>取消</button>
      </div>}
      {annotationPopover && (() => {
        const annotation = annotations.find(item => item.id === annotationPopover.id);
        if (!annotation) return null;
        return <ReadingAnnotationBubble annotation={annotation} left={annotationPopover.left} top={annotationPopover.top}
          onPointerEnter={() => { if (annotationLeaveTimer.current !== null) window.clearTimeout(annotationLeaveTimer.current); }}
          onPointerLeave={() => { if (annotationLeaveTimer.current !== null) window.clearTimeout(annotationLeaveTimer.current); annotationLeaveTimer.current = window.setTimeout(() => setAnnotationPopover(null), 180); }}
          onSave={note => { void updateAnnotation(annotation.id, note); }}
          onClear={() => { void updateAnnotation(annotation.id, ""); }}
          onDelete={() => { void removeAnnotation(annotation.id); }} />;
      })()}
      {documentHover.preview}
      <EditorStatusBar statusAlert={workspaceHost?.statusAlert} statusActions={workspaceHost?.statusActions} navigation={props.workspaceHost?.navigationControls} savedLabel={props.workspaceHost?.savedLabel} sourceViewControls={<RenderedGutterSettings visible={props.showLineNumbers} onConfigChange={props.onEditorConfigChange} />} onCreateDocument={props.onCreateDocument} createDocumentLabel={props.createDocumentLabel} enabled={props.showStatusBar} focusMode={props.focusMode} saveStatus={props.saveStatus ?? "clean"} blockPosition={(statusBar.display ? statusBar.items.includes("block") : props.showStatusBlockNumber) ? { current: Math.min(Math.max(1, currentNumber), doc.childCount), total: doc.childCount } : undefined} />

    </div></DocumentOutlineContext.Provider>
  );
}
import { DOMSerializer } from "@tiptap/pm/model";
import { exportDocumentAsHtml, exportDocumentAsPdf } from "../lib/pdf-export";
import { useDocumentExportImages } from "../hooks/useDocumentExportImages";
