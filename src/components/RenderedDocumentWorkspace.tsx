import { MoreToolsButton } from "./MoreToolsButton";
import { RenderedGutterSettings } from "./RenderedGutterSettings";
import { currentEditorCommandAnchor, type CommandAnchor } from "../lib/editor-command-surface";
import { PanelSideToggle } from "./PanelSideToggle";
import { DocumentTitleField } from "./DocumentTitleField";
import { createPortal } from "react-dom";
import { readingHeadingAtPoint, toggleReadingHeading } from "../lib/reading-heading-navigation";
import { DocumentFindPanel, DocumentBlockJumpPanel } from "./DocumentToolPanels";
import { useDocumentFindControls, useDocumentToolPanel } from "../hooks/useDocumentTools";
import { editorSessionMenuActions } from "../lib/editor-session-commands";
import { documentBlockOrdinal, resolveDocumentBlockJump, evaluateDocumentFind } from "../lib/document-tools";
import { DocumentReadingToolbar } from "./DocumentReadingToolbar";
import { DocumentTitleBar, DocumentToolbar, DocumentAccessToggle } from "./DocumentChrome";
import { OutlineJumpControls } from "./DocumentNavigationTools";
import { readonlyTableTextSelection, resetTableColumnWidths } from "../extensions/ContentSizedTable";
import { insertTableAxis } from "../lib/table-insertion";
import { exitCurrentStructuredBlock } from "../extensions/StructuredBlockExit";
import { documentRenderingExtensions, readonlyDocumentGuard } from "../extensions/document-rendering";
import { DocumentImageLibraryContext, useDocumentImageWriter } from "./DocumentResourceContext";
import { shortcutTitle } from "../lib/editor-shortcuts";
import { vimModePluginKey } from "../extensions/VimMode";
import { useNativeMenuActions } from "../hooks/useNativeMenuActions";
import { EditorStatusBar } from "./EditorStatusBar";
import { useStatusBarDisplay } from "../hooks/useStatusBarDisplay";
import { useNumberingDisplay } from "../hooks/useNumberingDisplay";
import { PanelDisplayTools, revealPanelItem } from "./PanelDisplayTools";
import { panelDisplayStyle, sortedPanelItems } from "../lib/panel-display-view";
import { usePanelDisplay } from "../hooks/usePanelDisplay";
import type { DocumentOpenOptions } from "../lib/document-open";
import { markdownContentFingerprint } from "../lib/external-markdown-source";
import { FlowPresentation, flowPresentationKey } from "../extensions/FlowPresentation";
import { flowHeadingLevel } from "../lib/flow-presentation";
import { useDocumentActive } from "./RetainedDocument";
import { isReadingPositionRestoring, READING_POSITION_ANCHOR_EVENT } from "../lib/reading-position";
import { IncrementalDocumentSerializer } from "../lib/incremental-document-serializer";
import { editorDocumentFromContent } from "../lib/editor-content-model";
import { useDesktopDocumentPanels } from "../hooks/useDesktopDocumentPanels";
import { DesktopDocumentPanels, desktopPanelClass, desktopPanelStyle } from "./DesktopDocumentPanels";
import { useMobileEditorScroll, handleMobileEditorScroll } from "../hooks/useMobileEditorScroll";
import { useEditorNavigation, setNavigationSelection } from "../hooks/useEditorNavigation";
import { ActiveLinePlugin, activeLinePluginKey, type ActiveLinePluginMeta, ToolbarSelection, setToolbarSelectionHighlight } from "../extensions/EditorHighlights";
import { findTextMatches, searchPatternError } from "../lib/search-matching";
import { useSearchRegex } from "../hooks/useSearchRegex";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CopyBlockNotice } from "./CopyBlockNotice";
import { BlockActionMenu, type BlockMenuAction } from "./BlockActionMenu";
import { blockEditingActions, blockReadingActions, blockSpecificMenu } from "./block-specific-actions";
import { copyDocumentBlock } from "../lib/block-clipboard";
import { blockDeletionTransaction, clearBlockTextStyles, formatBlockText, type BlockTextFormat, clipboardBlockFragment, clipboardCutBlock, rememberCutBlock } from "../lib/block-editing";
import { filterQuickSwitcherNotes, rankQuickSwitcherNotes, readRecentNoteIds } from "../lib/quick-switcher";
import { useEditorToolbarMenus } from "../hooks/useEditorToolbarMenus";
import { useBlockSelectionGestures } from "../hooks/useBlockSelectionGestures";
import { MOBILE_VIEWPORT_QUERY } from "../hooks/useEdgeDrawer";
import { useEditor } from "@tiptap/react";
import { DocumentOutlineContext } from "./TableOfContentsBlock";
import { headingHrefAt, headingLinkTarget, resolveHeadingFragment } from "../lib/heading-links";
import { ReferenceAnchors, createReferenceAnchor, referenceAnchorPluginKey } from "../extensions/ReferenceAnchors";
import { deltaToMarkdown } from "../lib/markdown-serializer";
import { exportDocumentPlainText } from "../lib/markdown-export";
import { useDocumentHoverPreview } from "./FootnoteHoverPreview";
import { footnoteLinkTarget, scrollToFootnote } from "../lib/footnote-navigation";
import { createToolbarSelectionCommands, insertEditorFlowBlock, insertEditorTable } from "../lib/editor-toolbar-commands";
import Placeholder from "@tiptap/extension-placeholder";
import { MarkdownLinkInput } from "../extensions/MarkdownLinkInput";
import {
  normalizePastedHTML,
  normalizeSingleParagraphPaste,
} from "../extensions/NormalizeSingleParagraphPaste";
import CharacterCount from "@tiptap/extension-character-count";
import type { AppConfig, DeltaOps, DocumentBookmark, DocumentMetadata, Note, SearchNavigationTarget } from "../types/models";
import { useDocumentTitleDraft } from "../hooks/useDocumentTitleDraft";
import { BookmarkRenameDialog } from "./BookmarkRenameDialog";
import { DocumentBookmarkRow } from "./DocumentBookmarkRow";
import {
  proseMirrorToDelta,
  deltaToProseMirror,
  isDelta,
} from "../lib/delta-converter";

// ── 自定义字体大小扩展 ──

import { Extension, getSchema, type Editor, type JSONContent } from "@tiptap/core";
import { Fragment, Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { readClipboardContent, shouldParseClipboardMarkdown } from "../lib/clipboard-content";
import { TextSelection, Selection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { closeHistory } from "@tiptap/pm/history";
import { CellSelection, deleteCellSelection, TableMap } from "@tiptap/pm/tables";
import { addLog } from "../lib/debugLog";
import { copyToClipboard } from "../lib/clipboard";
import {
  setCodeBlockDefaultWrap,
  setCodeBlockLineNumbersEnabled
} from "../extensions/CodeBlockLineNumbers";
import { EditorBlockGutter } from "./EditorBlockGutter";
import { RenderedTextCaret } from "./RenderedTextCaret";
import { DocumentRenderBody } from "./DocumentRenderBody";
import { EDITOR_NAVIGATION_EVENT, useEditorScrollPersistence } from "../hooks/useEditorScrollPersistence";
import { headingFoldAnchors } from "../lib/heading-fold-anchors";
import { ReadingBlockSession } from "../extensions/ReadingBlockSession";
import { DocumentOutlineList, OutlineDisplayTools, OUTLINE_SCROLL_EVENT, type VisibleOutlineEntry } from "./DocumentOutlineList";
import { EditorToolbarContents } from "./EditorToolbarContents";
import { flushSync } from "react-dom";
import { createReplacementTransaction } from "../lib/editor-replace";
import { documentLinkAtTarget } from "../lib/document-link-context";
import { observeDocumentRail } from "../lib/document-rail";
import { EditorContextMenu, type EditorContextPosition } from "./EditorContextMenu";
import { EditorInsertDialogs } from "./EditorInsertDialogs";
import { FocusModeBar, FocusModeIcon } from "./FocusModeBar";
import { ToolbarIcon } from "./ToolbarIcon";
import { BlockWorkspaceHost } from "./BlockWorkspace";
import { openBlockWorkspace } from "../lib/block-workspace";
import { BLOCK_WORKSPACE_DISPLAY_EVENT, codeLineNumbersEnabled, saveBlockWorkspacePreferences, watchBlockDisplaySettings } from "../lib/block-display-settings";
import { DocumentPanelDrawer, type DocumentPanelPresentation } from "./DocumentPanelDrawer";
import { useDocumentPanelPosition } from "../hooks/useDocumentPanelPosition";
import { bindBlockSelectAll } from "../extensions/BlockSelectAll";
import { DocumentReferenceSearchContext } from "./DocumentReferenceSearchContext";
import { createReadingAnnotation, deleteReadingAnnotation, deleteReadingAnnotations, listReadingAnnotations, putReadingAnnotation, reanchorReadingAnnotations, READING_ANNOTATIONS_ENABLED, type ReadingAnnotation } from "../lib/reading-annotations";
import { ReadingAnnotations, setReadingAnnotations } from "../extensions/ReadingAnnotations";
import { ReadingAnnotationBubble } from "./ReadingAnnotationBubble";
import { markdownFragmentToDelta } from "../lib/md-parser";
import { markdownToProseMirrorAsync } from "../lib/data-transform-client";
import { centerSearchMatch } from "../lib/search-scroll";
import {
  SearchHighlights,
  findSearchMatches,
  searchMatchIndexFromPosition,
  setSearchHighlights,
  type SearchMatch,
} from "../extensions/SearchHighlights";
import { exportDocumentMarkdown } from "../lib/markdown-export";
import { isTauri } from "../lib/tauri-desktop";
import { exportDocumentAsHtml, exportDocumentAsPdf, type PdfDocumentInfo } from "../lib/pdf-export";
import { useDocumentExportImages } from "../hooks/useDocumentExportImages";
import { FULLSCREEN_WILL_CHANGE_EVENT } from "../lib/fullscreen";
import { DocumentPanelTitle, OutlinePanelTitle } from "./OutlinePanelTitle";
import { preserveReadingPositions } from "../lib/reading-position";
import { editorGutterWidth } from "../lib/editor-gutter";
import { useRelativeNumbering } from "../hooks/useRelativeNumbering";
import { bindViewportEdgeSwipe, swipeViewport } from "../lib/edge-swipe";
import { clipboardSliceToPlainText, flattenPartialStructuredClipboard } from "../lib/clipboard-plain-text";
import { StructuredBlockExit } from "../extensions/StructuredBlockExit";
import { promoteDeferredHeading } from "../extensions/DeferredHeadingInput";
import {
  CjkLatinSpacing,
  setCjkLatinSpacing,
  supportsNativeCjkLatinSpacing,
} from "../extensions/CjkLatinSpacing";
import { isMacPlatform } from "../lib/shortcuts";
import { canJumpInDocument } from "../lib/document-jump-focus";
import {
  documentOutlineIndexAtPosition,
  extractDocumentOutline,
  type DocumentOutlineItem,
} from "../lib/document-outline";
import {
  HeadingFold,
  headingFoldPluginKey,
  expandHeadingFoldsAt,
  getCollapsedHeadingKeys,
  setAllHeadingFolds,
  toggleHeadingSectionFold,
} from "../extensions/HeadingFold";
import {
  collapsedHeadingKeysForAll,
  extractHeadingSections,
  sessionHeadingFoldStore,
  visibleHeadingSections,
  type HeadingSection,
} from "../lib/heading-fold";
import { CodeBlockIndent } from "../extensions/CodeBlockIndent";
import {
  blockquoteFoldTransactionMeta
} from "../extensions/CollapsibleBlockquote";
import { cacheEditorDocument, getCachedEditorDocument } from "../lib/editor-session-cache";
import { ReadonlyVirtualNote } from "./ReadonlyVirtualNote";
import { buildReadonlyDocument, handoffReadingAnchor, takeReadingAnchor, readonlyRenderingEnabled, READONLY_RENDERING_EVENT, READONLY_RENDERING_KEY, prepareLocalReading, type VirtualReadingHandle } from "../lib/readonly-rendering";
import {
  DocumentBookmarks,
  documentBookmarkPluginKey,
  removeBookmark,
  renameBookmark,
  toggleBookmark,
} from "../extensions/DocumentBookmarks";


/**
 * Code blocks must win over the editor-wide Markdown/URL paste heuristics.
 * A text transaction preserves shell operators, indentation and line breaks
 * instead of asking TipTap to parse the pasted value as block content.
 */
function isSelectionInsideCodeBlock(editor: Editor): boolean {
  const { $from, $to } = editor.state.selection;
  return $from.parent === $to.parent && $from.parent.type.name === "codeBlock";
}

/**
 * WebKit treats the ProseMirror root as the editing host, even when the DOM
 * selection sits in a nested code NodeView. Toggle the host attributes with
 * the active block so macOS cannot replace literal code punctuation while
 * leaving normal prose input untouched.
 */
function syncNativeCodeInputBehavior(editor: Editor): void {
  const root = editor.view.dom;
  const codeActive = editor.isActive("codeBlock");
  const attributes = {
    spellcheck: "false",
    autocorrect: "off",
    autocapitalize: "off",
    autocomplete: "off",
  } as const;
  for (const [name, value] of Object.entries(attributes)) {
    if (codeActive) root.setAttribute(name, value);
    else root.removeAttribute(name);
  }
}

function insertCodeBlockPlainText(editor: Editor, text: string): void {
  if (!text) return;
  const { from, to } = editor.state.selection;
  editor.view.dispatch(
    editor.state.tr
      .insertText(text.replace(/\r\n?/g, "\n"), from, to)
      .scrollIntoView(),
  );
  editor.commands.focus();
}

// ══════════════════════════════════════

export interface RenderedWorkspaceHost {
  origin: "database" | "local";
  titleActions?: React.ReactNode;
  separateTitle?: boolean;
  afterTitle?: React.ReactNode;
  statusAlert?: React.ReactNode;
  statusActions?: React.ReactNode;
  bodyClassName?: string;
  bodyLabel?: string;
  references?: boolean;
  pdfExport?: boolean;
  documentCache?: boolean;
  exportMarkdown?: () => Promise<void>;
  annotations?: boolean;
  virtualReading?: boolean | "large-local-file";
  bindVirtualReader?: (reader: VirtualReadingHandle | null) => void;
  navigation?: boolean;
  navigationControls?: React.ReactNode;
  toolbarPreference?: { expanded: boolean | null; setExpanded: (value: boolean | null) => void };
  panelSideToggle?: boolean;
  titleEditable?: boolean;
  modified?: boolean;
  titleRevealOnClick?: boolean;
  embedImages?: boolean;
  savedLabel?: string;
  onRename?: (title: string) => Promise<void>;
  onOpenProperties?: () => void;
  titleProperties?: import("./DocumentTitlePreview").DocumentTitleProperties;
  info?: import("./DocumentInfoCard").DocumentInfoCardProps;
  sourceCopy?: { label: string; read: () => string };
  onClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
  onOpenLink?: (href: string) => void;
  canOpenLink?: (href: string) => boolean;
  bindHeadingNavigation?: (navigate: ((fragment: string) => boolean) | null) => void;
}

export interface NoteEditorProps {
  /** A mounted disk editor can retain its engine when its persistence path changes. */
  editorSessionId?: string;
  workspaceHost?: RenderedWorkspaceHost;
  documentViewToggle?: React.ReactNode;
  unifiedTitleBar?: boolean;
  mobileTitleBar?: boolean;
  documentCreatedAt?: string;
  documentUpdatedAt?: string;
  documentLastAccessedAt?: string | null;
  documentType?: Note["docType"];
  documentPath?: string;
  titleSecurityAction?: React.ReactNode;
  saveIssue?: "error" | "warning";
  onOpenSaveIssue?: () => void;
  sensitive?: boolean;
  securityDisabled?: boolean;
  hideDocumentPasswordControls?: boolean;
  securityToolbarTarget?: HTMLElement | null;
  focusToolbarTarget?: HTMLElement | null;
  documentSessions?: import("../lib/document-edit-sessions").DocumentEditSessions;
  onHostEditorReady?: (editor: Editor | null) => void;
  onHostSelection?: (selection: { from: number; to: number }) => void;
  onFlush?: () => Promise<void>;
  onOpenLinkedNote?: (note: Note, referenceId?: string, options?: DocumentOpenOptions) => Promise<void>;
  onSecurityChanged?: () => Promise<void>;
  onProtectionBusy?: (busy: boolean) => void;
  onSecurityError?: (message: string) => void;
  noteId: string;
  title: string | null;
  content: DeltaOps;
  contentVersion?: string;
  readingBlockVersion?: string;
  pdfDocumentInfo?: PdfDocumentInfo;
  pdfExportRequestId?: number;
  tags: string[];
  readonly?: boolean;
  onReadonlyChange?: (readonly: boolean) => Promise<void> | void;
  onOpenSettings?: () => void;
  onEditorConfigChange?: (patch: Partial<AppConfig>) => Promise<void>;
  onOpenProperties?: () => void;
  focusMode: boolean;
  showLineNumbers: boolean;
  showStatusBlockNumber: boolean;
  showStatusBar: boolean;
  readonlyHeadingFoldInFocusMode: boolean;
  vimModeEnabled: boolean;
  defaultCodeBlockWrap: boolean;
  highlightActiveLine: boolean;
  useCustomContextMenu: boolean;
  cjkLatinSpacing: boolean;
  editorFontSize: number;
  onEditorFontSizeChange: (size: number) => void;
  onTitleChange: (title: string) => void;
  onCreateDocument?: () => void;
  createDocumentLabel?: string;
  documentLanguage?: string;
  onDocumentLanguageChange?: (language: string) => void;
  onContentChange: (readContent: () => DeltaOps, options?: { metadataOnly?: boolean; batch?: object }) => void;
  onTagsChange: (tags: string[]) => void;
  onVersionOpen?: () => void;
  onFocusModeChange?: (focus: boolean) => void;
  onStickyTitleChange?: (title: string | null) => void;
  onOutlineAvailabilityChange?: (available: boolean) => void;
  onBookmarkCountChange?: (count: number) => void;
  outlineRequestId?: number;
  bookmarkRequestId?: number;
  saveStatus?: "clean" | "dirty" | "saving" | "saved" | "error";
  searchTarget?: SearchNavigationTarget | null;
  onSearchTargetConsumed?: (requestId: number) => void;
  pdfExcerptSource?: NonNullable<DocumentMetadata["pdfExcerpt"]>;
  onOpenPdfExcerpt?: (source: NonNullable<DocumentMetadata["pdfExcerpt"]>) => void;
  epubExcerptSource?: NonNullable<DocumentMetadata["epubExcerpt"]>;
  onOpenEpubExcerpt?: (source: NonNullable<DocumentMetadata["epubExcerpt"]>) => void;
}

function readNativeEditorRange(editor: Editor) {
    const native = window.getSelection();
    if (!native || native.isCollapsed || !native.anchorNode || !native.focusNode
      || !editor.view.dom.contains(native.anchorNode) || !editor.view.dom.contains(native.focusNode)) return null;
    try {
      const from = editor.view.posAtDOM(native.anchorNode, native.anchorOffset);
      const to = editor.view.posAtDOM(native.focusNode, native.focusOffset);
      return from === to ? null : { from: Math.min(from, to), to: Math.max(from, to), anchor: from, head: to };
    } catch { return null; }
}

interface EditorViewportAnchor {
  position: number;
  offsetTop: number;
}

interface AllHeadingFoldRoundTrip {
  noteId: string;
  document: ProseMirrorNode;
  originalAnchor: EditorViewportAnchor;
  userMoved: boolean;
}

function editorReadingViewport(root: HTMLElement) {
  const rootRect = root.getBoundingClientRect();
  const sticky = root.querySelector<HTMLElement>(":scope > .note-editor-sticky");
  const stickyRect = sticky?.getBoundingClientRect();
  const stickyBottom = sticky
    && getComputedStyle(sticky).position === "sticky"
    && stickyRect
    && stickyRect.bottom > rootRect.top
    ? Math.min(rootRect.bottom, stickyRect.bottom)
    : rootRect.top;
  const top = Math.max(rootRect.top, stickyBottom);
  return { top, bottom: rootRect.bottom, height: Math.max(1, rootRect.bottom - top) };
}

/** 捕获正文视口顶部的顶层块及其像素偏移，不依赖易失效的 scrollTop 比例。 */
function captureEditorViewportAnchor(editor: Editor, root: HTMLElement): EditorViewportAnchor | null {
  if (editor.isDestroyed || !root.isConnected) return null;
  const viewport = editorReadingViewport(root);
  const editorRect = editor.view.dom.getBoundingClientRect();
  const probeX = Math.min(editorRect.right - 1, Math.max(editorRect.left + 1, editorRect.left + 48));
  for (const offset of [1, 8, 24, 48]) {
    const mapped = editor.view.posAtCoords({
      left: probeX,
      top: Math.min(viewport.bottom - 1, viewport.top + offset),
    })?.pos;
    if (mapped === undefined) continue;
    const safePosition = Math.max(0, Math.min(mapped, editor.state.doc.content.size));
    const $mapped = editor.state.doc.resolve(safePosition);
    const position = $mapped.depth >= 1 ? $mapped.before(1) : safePosition;
    const block = editor.view.nodeDOM(position);
    if (!(block instanceof HTMLElement)) continue;
    const rect = block.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= viewport.top + 0.5 || rect.top >= viewport.bottom) continue;
    return { position, offsetTop: rect.top - viewport.top };
  }
  return null;
}

/**
 * 在折叠布局中恢复块锚点。若原块被隐藏，则使用最外层已折叠标题作为
 * 临时锚点；全部展开时原始块会重新成为目标。
 */
function restoreEditorViewportAnchor(
  editor: Editor,
  root: HTMLElement,
  anchor: EditorViewportAnchor,
  sections: readonly HeadingSection[],
  collapsedKeys: ReadonlySet<string>,
): number | null {
  if (editor.isDestroyed || !root.isConnected) return null;
  let position = Math.max(0, Math.min(anchor.position, editor.state.doc.content.size));
  let block = editor.view.nodeDOM(position);
  let rect = block instanceof HTMLElement ? block.getBoundingClientRect() : null;
  if (!(block instanceof HTMLElement) || !rect || rect.height <= 0) {
    const foldedParent = sections.find((section) => (
      collapsedKeys.has(section.key)
      && position >= section.headingEnd
      && position < section.end
    ));
    if (!foldedParent) return null;
    position = foldedParent.pos;
    block = editor.view.nodeDOM(position);
    if (!(block instanceof HTMLElement)) return null;
    rect = block.getBoundingClientRect();
    if (rect.height <= 0) return null;
  }
  const viewport = editorReadingViewport(root);
  root.scrollTop += rect.top - viewport.top - anchor.offsetTop;
  return position;
}

// ── 模块级状态 ──
let _lastSaveLog = 0;

const documentEditorProps = {
  handleScrollToSelection: handleMobileEditorScroll,
  attributes: { tabindex: "0" },
  transformPastedHTML: normalizePastedHTML,
  transformPasted: normalizeSingleParagraphPaste,
  transformCopied: (slice: Slice, view: EditorView) => {
    const { $from } = view.state.selection;
    const structuredContext = Array.from({ length: $from.depth + 1 }, (_, depth) => $from.node(depth).type.name)
      .some((name) => name === "codeBlock" || name === "blockquote");
    return flattenPartialStructuredClipboard(slice, view.state.schema, structuredContext);
  },
  clipboardTextSerializer: (slice: Slice, view: EditorView) => clipboardSliceToPlainText(slice, view.state.doc),
};

let readonlySchema: ReturnType<typeof getSchema> | undefined;
let readonlyDocumentSequence = 0;

export function RenderedDocumentWorkspace(input: NoteEditorProps) {
  const numbering = useNumberingDisplay();
  const props = numbering.blocks ? { ...input, showLineNumbers: numbering.blocks.visible } : input;
  useEffect(watchBlockDisplaySettings, []);
  const [experimental, setExperimental] = useState(readonlyRenderingEnabled);
  const [full, setFull] = useState(false);
  const [selectAllOnOpen, setSelectAllOnOpen] = useState(false);
  const previousExport = useRef(props.pdfExportRequestId);
  const exportRequested = previousExport.current !== props.pdfExportRequestId;
  useEffect(() => {
    if (exportRequested) setFull(true);
    previousExport.current = props.pdfExportRequestId;
  }, [exportRequested, props.pdfExportRequestId]);
  useEffect(() => {
    const sync = (event: Event) => {
      if (event instanceof StorageEvent && event.key !== READONLY_RENDERING_KEY && event.key !== null) return;
      setExperimental(readonlyRenderingEnabled()); setFull(false);
    };
    window.addEventListener(READONLY_RENDERING_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(READONLY_RENDERING_EVENT, sync); window.removeEventListener("storage", sync); };
  }, []);
  const bodySource = useMemo(() => {
    // Readonly/metadata saves update updated_at too. They must not remount a
    // reader with identical text and discard an open panel or native selection.
    return JSON.stringify(isDelta(props.content) ? { ops: props.content.ops, metadata: { sourceFormat: props.content.metadata?.sourceFormat } } : props.content);
  }, [props.content]);
  const readingBlockVersion = useMemo(() => props.readingBlockVersion ?? markdownContentFingerprint(bodySource), [bodySource, props.readingBlockVersion]);
  const localWindowing = props.workspaceHost?.virtualReading === "large-local-file";
  const readingSource = !full && (localWindowing || (experimental && props.workspaceHost?.virtualReading !== false))
    && props.readonly && !props.pdfExcerptSource && !props.epubExcerptSource ? bodySource : null;
  const readingDocument = useMemo(() => {
    if (!readingSource) return null;
    const schema = () => readonlySchema ??= getSchema(documentRenderingExtensions());
    const content = JSON.parse(readingSource);
    const result = localWindowing ? prepareLocalReading(content, schema)
      : { doc: buildReadonlyDocument(content, schema()), fullContent: undefined };
    return { ...result, key: result.doc ? ++readonlyDocumentSequence : 0 };
  }, [readingSource, localWindowing]);
  if (readingDocument?.doc && !full && !exportRequested) return <ReadonlyVirtualNote {...props} readingBlockVersion={readingBlockVersion} key={`${props.noteId}:${readingDocument.key}`} doc={readingDocument.doc} onFallback={(selectAll = false) => { setSelectAllOnOpen(selectAll); setFull(true); }} />;
  return <FullDocumentWorkspace {...props} preparedContent={readingDocument?.fullContent} readingBlockVersion={readingBlockVersion} initialPdfExportRequest={exportRequested} selectAllOnOpen={selectAllOnOpen} />;
}

function FullDocumentWorkspace({ preparedContent, createDocumentLabel, onEditorConfigChange, workspaceHost, onCreateDocument, onHostEditorReady, onHostSelection, documentViewToggle, unifiedTitleBar = false, mobileTitleBar = false, documentCreatedAt, documentUpdatedAt, documentLastAccessedAt, documentType, documentPath, titleSecurityAction, saveIssue, onOpenSaveIssue, sensitive = false, focusToolbarTarget, onFlush, onOpenProperties, editorSessionId, noteId, title, content, contentVersion = "", readingBlockVersion = contentVersion, pdfDocumentInfo, pdfExportRequestId, initialPdfExportRequest, selectAllOnOpen, focusMode, showLineNumbers, showStatusBlockNumber, showStatusBar, readonlyHeadingFoldInFocusMode, vimModeEnabled, defaultCodeBlockWrap, highlightActiveLine, useCustomContextMenu, cjkLatinSpacing, editorFontSize, onEditorFontSizeChange, onTitleChange, onContentChange, tags, onTagsChange, readonly, onReadonlyChange, onFocusModeChange, onStickyTitleChange, onOutlineAvailabilityChange, onBookmarkCountChange, outlineRequestId, bookmarkRequestId, saveStatus, searchTarget, onSearchTargetConsumed, pdfExcerptSource, onOpenPdfExcerpt, epubExcerptSource, onOpenEpubExcerpt }: NoteEditorProps & { preparedContent?: JSONContent; initialPdfExportRequest?: boolean; selectAllOnOpen?: boolean }) {
  const referenceSearch = React.useContext(DocumentReferenceSearchContext);
  const allowImageLibrary = React.useContext(DocumentImageLibraryContext);
  const resolveExportImage = useDocumentExportImages();
  const statusBar = useStatusBarDisplay(showStatusBar, focusMode);
  const [documentSerializer] = useState(() => new IncrementalDocumentSerializer());
  const noteEditorRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const foldHostsRef = useRef(new Map<number, HTMLElement>());
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const toolbarTouchRef = useRef<{ x: number; y: number; left: number; button: HTMLButtonElement; dragged: boolean } | null>(null);
  const toolbarSwipedRef = useRef(false);
  const toolbarSelectionRef = useRef<{ from: number; to: number } | null>(null);
  const toolbarCellSelectionRef = useRef<CellSelection | null>(null);
  const toolbarInteractingRef = useRef(false);
  const documentMetadataRef = useRef(content.metadata);
  documentMetadataRef.current = content.metadata;
  const annotationsEnabled = READING_ANNOTATIONS_ENABLED && workspaceHost?.annotations !== false;
  const readonlyRef = useRef(Boolean(readonly));
  readonlyRef.current = Boolean(readonly);
  const documentActive = useDocumentActive();
  const outlineDisplayConfig = usePanelDisplay("document-outline");
  const bookmarkDisplayConfig = usePanelDisplay("bookmarks");
  const bookmarkDisplayListRef = useRef<HTMLDivElement>(null);
  const blockEditContextRef = useRef({ active: documentActive, readonly: Boolean(readonly), noteId, epoch: 0 });
  const editContext = blockEditContextRef.current;
  if (editContext.active !== documentActive || editContext.readonly !== Boolean(readonly) || editContext.noteId !== noteId) {
    blockEditContextRef.current = { active: documentActive, readonly: Boolean(readonly), noteId, epoch: editContext.epoch + 1 };
  }
  const contentVersionRef = useRef(contentVersion);
  const contentChangeRef = useRef(onContentChange);
  contentChangeRef.current = onContentChange;
  contentVersionRef.current = contentVersion;
  const searchMatchesRef = useRef<SearchMatch[]>([]);
  const editorFindOriginRef = useRef(0);
  const editorFindInputRef = useRef<HTMLInputElement>(null);
  const editorReplaceInputRef = useRef<HTMLInputElement>(null);
  const lineJumpInputRef = useRef<HTMLInputElement>(null);
  const contextMenuHandlerRef = useRef<(event: MouseEvent) => void>(() => {});
  const outlineListRef = useRef<HTMLDivElement>(null);
  const bookmarksRef = useRef<DocumentBookmark[]>(content.metadata?.bookmarks ?? []);
  const referenceAnchorsRef = useRef(content.metadata?.referenceAnchors ?? []);
  const bookmarkJumpPulseTimerRef = useRef<number | null>(null);
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const findControls = useDocumentFindControls();
  const { matchIndex: activeSearchMatch, setMatchIndex: setActiveSearchMatch } = findControls;
  const [toolAnchor, setToolAnchor] = useState<CommandAnchor | null>(null);
  const { findOpen: editorFindOpen, setFindOpen: setEditorFindOpen, jumpOpen: lineJumpOpen, setJumpOpen: setLineJumpOpen } = useDocumentToolPanel(documentActive);
  const { query: editorFindQuery, setQuery: setEditorFindQuery, setCaseSensitive: setEditorFindCaseSensitive, setWholeWord: setEditorFindWholeWord, setRegex: setEditorFindRegex } = findControls;
  const [editorReplaceOpen, setEditorReplaceOpen] = useState(false);
  const [editorReplaceValue, setEditorReplaceValue] = useState("");
  const [editorReplaceMessage, setEditorReplaceMessage] = useState("");
  const editorFindCaseSensitive = findControls.options.caseSensitive === true;
  const editorFindWholeWord = findControls.options.wholeWord === true;
  const editorFindRegex = findControls.options.regex === true;
  const [editorFindMatchError, setEditorFindMatchError] = useState("");
  const regexEngine = useSearchRegex(editorFindRegex || searchTarget?.options?.regex === true);
  const editorFindOptions = { wholeWord: editorFindWholeWord, regex: editorFindRegex };
  const editorFindError = editorFindRegex ? regexEngine.error || searchPatternError(editorFindQuery, { ...editorFindOptions, caseSensitive: editorFindCaseSensitive }) || editorFindMatchError : "";
  useEffect(() => {
    setEditorFindOpen(false);
    setEditorFindQuery("");
    setEditorReplaceOpen(false);
    setEditorReplaceValue("");
    setEditorReplaceMessage("");
    setEditorFindCaseSensitive(false);
    setEditorFindWholeWord(false);
    setEditorFindRegex(false);
    setEditorFindMatchError("");
  }, [noteId, setEditorFindCaseSensitive, setEditorFindOpen, setEditorFindQuery, setEditorFindRegex, setEditorFindWholeWord]);
  const [lineJumpValue, setLineJumpValue] = useState("");
  const [lineJumpError, setLineJumpError] = useState<string | null>(null);
  const [mobileOutlineOpen, setMobileOutlineOpen] = useState(false);
  const [mobileBookmarkOpen, setMobileBookmarkOpen] = useState(false);
  const [panelPresentation, setPanelPresentation] = useState<DocumentPanelPresentation>("popover");
  const outlineTriggerRef = useRef<HTMLButtonElement>(null);
  const bookmarkTriggerRef = useRef<HTMLButtonElement>(null);
  const focusOutlineTriggerRef = useRef<HTMLButtonElement>(null);
  const focusBookmarkTriggerRef = useRef<HTMLButtonElement>(null);
  const outlinePanelRef = useRef<HTMLElement>(null);
  const bookmarkPanelRef = useRef<HTMLElement>(null);
  const [bookmarks, setBookmarks] = useState<DocumentBookmark[]>(bookmarksRef.current);
  const [annotations, setAnnotations] = useState<ReadingAnnotation[]>([]);
  const bookmarkPanelLabel = annotationsEnabled ? "书签与标注" : "书签";
  const [annotationContextRange, setAnnotationContextRange] = useState<{ from: number; to: number } | null>(null);
  const [annotationPopover, setAnnotationPopover] = useState<{ id: string; left: number; top: number } | null>(null);
  const annotationLeaveTimerRef = useRef<number | null>(null);
  const annotationContextRangeRef = useRef<{ from: number; to: number } | null>(null);
  const lastReadonlySelectionRef = useRef<{ from: number; to: number } | null>(null);
  useEffect(() => { onBookmarkCountChange?.(bookmarks.length); }, [bookmarks.length, onBookmarkCountChange]);
  useEffect(() => () => onBookmarkCountChange?.(0), [onBookmarkCountChange]);
  const [bookmarkJumpBlockIndex, setBookmarkJumpBlockIndex] = useState<number | null>(null);
  const [renamingBookmark, setRenamingBookmark] = useState<DocumentBookmark | null>(null);
  const [openBookmarkActionsId, setOpenBookmarkActionsId] = useState<string | null>(null);
  const [activeOutlineIndex, setActiveOutlineIndex] = useState(-1);
  const [outlineOverflow, setOutlineOverflow] = useState(false);
  const [documentOutline, setDocumentOutline] = useState<DocumentOutlineItem[]>([]);
  const outlineOpenRef = useRef(false);
  const documentOutlineRef = useRef<DocumentOutlineItem[]>([]);
  documentOutlineRef.current = documentOutline;
  const [outlineCollapsedHeadingKeys, setOutlineCollapsedHeadingKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const outlineFoldIntentRef = useRef(0);
  const pendingOutlineFoldSyncRef = useRef<{ keys: string[]; intent: number } | null>(null);
  const [headingFoldRevision, setHeadingFoldRevision] = useState(0);
  const headingFoldRenderFrameRef = useRef<number | null>(null);
  const headingFoldViewportFrameRef = useRef<number | null>(null);
  const cancelReadonlyHeadingAnchor = useCallback(() => {
    if (headingFoldViewportFrameRef.current !== null) {
      window.cancelAnimationFrame(headingFoldViewportFrameRef.current);
      headingFoldViewportFrameRef.current = null;
    }
  }, []);
  useEffect(() => cancelReadonlyHeadingAnchor, [cancelReadonlyHeadingAnchor, noteId, readonly, focusMode, documentActive]);
  const allHeadingFoldRoundTripRef = useRef<AllHeadingFoldRoundTrip | null>(null);
  const readonlyTouchPointerRef = useRef<{
    pointerId: number;
    pointerType: string;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const readonlyLastTapRef = useRef<{
    time: number;
    x: number;
    y: number;
    pointerType: string;
  } | null>(null);
  const outlineFoldLastTouchRef = useRef<{
    folded: boolean;
    time: number;
    x: number;
    y: number;
  } | null>(null);
  const outlineFoldLongPressRef = useRef<{
    touchId: number;
    folded: boolean;
    x: number;
    y: number;
    timer: number;
    triggered: boolean;
  } | null>(null);
  const suppressOutlineFoldClickUntilRef = useRef(0);
  const suppressOutlineFoldDoubleClickUntilRef = useRef(0);
  const suppressReadonlyDoubleClickUntilRef = useRef(0);
  const lastOutlineRequestIdRef = useRef(outlineRequestId);
  const lastBookmarkRequestIdRef = useRef(bookmarkRequestId);
  const lastPdfExportRequestIdRef = useRef(initialPdfExportRequest ? undefined : pdfExportRequestId);
  const outlineBaseLevel = useMemo(
    () => documentOutline.length > 0
      ? Math.min(...documentOutline.map((item) => item.level))
      : 1,
    [documentOutline],
  );
  const {
    backgroundOpen, setBackgroundOpen, colorOpen, setColorOpen, sizeOpen, setSizeOpen,
    headingOpen, setHeadingOpen, headingPage, setHeadingPage,
    orderedOpen, setOrderedOpen, blockOpen, setBlockOpen, styleOpen, setStyleOpen,
    clipOpen, setClipOpen, tableOpen, setTableOpen,
    moreOpen, setMoreOpen, closeMore, linkOpen, setLinkOpen, linkUrl, setLinkUrl,
    closeToolbarDropdowns, toggleMobileToolbarMenu,
  } = useEditorToolbarMenus();
  const [imageDialog, setImageDialog] = useState(false);
  const [imageUrl, setImageUrl] = useState("");
  const [tagInput, setTagInput] = useState("");
  const scrollPositionRef = useRef<HTMLSpanElement>(null);

  // 受控标题：本地状态 + 从 prop 同步（支持外部重命名如 DocTree 右键改名）
  const { draft: localTitle, setDraft: setLocalTitle, finish: finishTitleDraft } = useDocumentTitleDraft(title, titleInputRef);
  const [ownToolbarPreference, setOwnToolbarPreference] = useState<boolean | null>(null);
  const { expanded: toolbarExpandedPreference, setExpanded: setToolbarExpandedPreference } =
    workspaceHost?.toolbarPreference ?? { expanded: ownToolbarPreference, setExpanded: setOwnToolbarPreference };
  const writeImage = useDocumentImageWriter(Boolean(sensitive || workspaceHost?.embedImages));
  const focusToolbarExpanded = toolbarExpandedPreference ?? !focusMode;
  const dismissNativeSelectionMenu = useCallback(() => {
    const selection = window.getSelection();
    // iOS 没有供网页主动关闭/重新打开编辑菜单的 API。清除当前 DOM Range
    // 可以关闭原生浮层；ProseMirror 的逻辑选区已由 toolbarSelectionRef 保存，
    // 工具命令执行前会恢复，因此格式化目标不会丢失。
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
  }, []);
  // 编辑器右键菜单 + 右键插入链接对话框
  const [contextMenu, setContextMenu] = useState<EditorContextPosition | null>(null);
  // WebKit can select the clicked word before contextmenu; retain the range
  // from pointerdown until the menu closes, including native readonly ranges.
  const contextSelectionRef = useRef<{ doc: ProseMirrorNode; range: { from: number; to: number } | null } | null>(null);

  const [contextSubmenu, setContextSubmenu] = useState<string | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [blockMenu, setBlockMenu] = useState<{ position: number; number: number; trigger: HTMLButtonElement; doc: ProseMirrorNode } | null>(null);
  const closeBlockMenu = useCallback(() => setBlockMenu(null), []);
  const [linkDialog, setLinkDialog] = useState(false);
  const [linkDialogUrl, setLinkDialogUrl] = useState("");
  const [isMobileToolbarViewport, setIsMobileToolbarViewport] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia(MOBILE_VIEWPORT_QUERY).matches;
  });
  const desktopPanels = useDesktopDocumentPanels(!isMobileToolbarViewport, documentOutline, bookmarks, annotations, undefined, workspaceHost?.origin, false, documentOutline.length > 0);
  const { openPreview, dismiss: dismissPreview, toggle: togglePinnedPanel } = desktopPanels;
  const outlineOpen = documentActive && (isMobileToolbarViewport ? mobileOutlineOpen : desktopPanels.pinned("outline") || desktopPanels.preview === "outline");
  outlineOpenRef.current = outlineOpen;
  const bookmarkOpen = documentActive && (isMobileToolbarViewport ? mobileBookmarkOpen : desktopPanels.pinned("bookmark") || desktopPanels.preview === "bookmark");
  const setOutlineOpen = useCallback((open: boolean) => {
    if (isMobileToolbarViewport) setMobileOutlineOpen(open);
    else if (open) openPreview("outline"); else dismissPreview();
  }, [isMobileToolbarViewport, openPreview, dismissPreview]);
  const setBookmarkOpen = useCallback((open: boolean) => {
    if (isMobileToolbarViewport) setMobileBookmarkOpen(open);
    else if (open) openPreview("bookmark"); else dismissPreview();
  }, [isMobileToolbarViewport, openPreview, dismissPreview]);
  const previewKind = isMobileToolbarViewport ? bookmarkOpen ? "bookmark" : "outline" : desktopPanels.preview;
  const documentPanelStyle = useDocumentPanelPosition({
    open: isMobileToolbarViewport ? (bookmarkOpen || outlineOpen) && panelPresentation === "popover" : Boolean(desktopPanels.preview),
    triggerRef: focusMode && !unifiedTitleBar
      ? previewKind === "bookmark" ? focusBookmarkTriggerRef : focusOutlineTriggerRef
      : previewKind === "bookmark" ? bookmarkTriggerRef : outlineTriggerRef,
    panelRef: previewKind === "bookmark" ? bookmarkPanelRef : outlinePanelRef,
    compact: isMobileToolbarViewport, layoutKey: focusMode,
    width: isMobileToolbarViewport ? undefined : desktopPanels.previewWidths[previewKind === "bookmark" ? "bookmark" : "outline"],
  });
  // Optional controls have their own measured overflow. Switch the fixed
  // groups only when their actual full-mode width no longer fits.
  const [showCodeLineNumbers, setShowCodeLineNumbers] = useState(codeLineNumbersEnabled);
  useEffect(() => {
    const sync = () => setShowCodeLineNumbers(codeLineNumbersEnabled());
    window.addEventListener(BLOCK_WORKSPACE_DISPLAY_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(BLOCK_WORKSPACE_DISPLAY_EVENT, sync); window.removeEventListener("storage", sync); };
  }, []);
  const [markdownPasteText, setMarkdownPasteText] = useState<string | null>(null);
  const [markdownPasteStatus, setMarkdownPasteStatus] = useState("");
  const [markdownPasteFailure, setMarkdownPasteFailure] = useState<{
    text: string; doc: ProseMirrorNode; selection: Selection; details: string;
  } | null>(null);
  const markdownPasteRequestRef = useRef(0);
  const [markdownSelectionNotice, setMarkdownSelectionNotice] = useState(false);
  const [readonlyChangeNotice, setReadonlyChangeNotice] = useState(false);
  const [copyBlockNotice, setCopyBlockNotice] = useState("");
  const [selectedBlockIndexes, setSelectedBlockIndexes] = useState<Set<number>>(() => new Set());
  const selectedBlockIndexesRef = useRef(selectedBlockIndexes);
  selectedBlockIndexesRef.current = selectedBlockIndexes;
  const selectedBlockIndexList = useMemo(
    () => [...selectedBlockIndexes].sort((left, right) => left - right),
    [selectedBlockIndexes],
  );
  const blockEditButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!copyBlockNotice.startsWith("已复制")) return;
    const timer = window.setTimeout(() => setCopyBlockNotice(""), 2200);
    return () => window.clearTimeout(timer);
  }, [copyBlockNotice]);
  const readonlyCopyPosition = useRef<number | null>(null);
  useEffect(() => { readonlyCopyPosition.current = null; }, [noteId]);
  useEffect(() => { setSelectedBlockIndexes(new Set()); }, [noteId]);
  const [readonlyChangeBusy, setReadonlyChangeBusy] = useState(false);
  const [gutterBlockCount, setGutterBlockCount] = useState(0);
  const { renderedFoldGutter } = useRelativeNumbering();
  const [currentStatusBlock, setCurrentStatusBlock] = useState(1);
  const [bookmarkCursorPosition, setBookmarkCursorPosition] = useState(1);
  const [selectedTableCellCount, setSelectedTableCellCount] = useState(0);
  const [, setEditorUiSignature] = useState("");
  const [documentStats, setDocumentStats] = useState({ chars: 0, words: 0 });
  const documentStatsTimerRef = useRef<number | null>(null);
  const nativeCjkLatinSpacing = useMemo(supportsNativeCjkLatinSpacing, []);

  const scheduleDocumentStats = useCallback((target: Editor, immediate = false) => {
    if (!statusBar.visible) return;
    if (documentStatsTimerRef.current !== null) {
      window.clearTimeout(documentStatsTimerRef.current);
    }
    documentStatsTimerRef.current = window.setTimeout(() => {
      documentStatsTimerRef.current = null;
      if (target.isDestroyed) return;
      setDocumentStats({
        chars: target.storage.characterCount?.characters?.() ?? 0,
        words: target.storage.characterCount?.words?.() ?? 0,
      });
    }, immediate ? 0 : 180);
  }, [statusBar.visible]);

  useEffect(() => {
    if (!markdownPasteText) return;
    const timer = window.setTimeout(() => setMarkdownPasteText(null), 6000);
    return () => window.clearTimeout(timer);
  }, [markdownPasteText]);

  useEffect(() => {
    if (!markdownPasteStatus || markdownPasteFailure || markdownPasteStatus === "正在粘贴 Markdown…") return;
    const timer = window.setTimeout(() => setMarkdownPasteStatus(""), 6000);
    return () => window.clearTimeout(timer);
  }, [markdownPasteStatus, markdownPasteFailure]);

  useEffect(() => {
    if (!bookmarkOpen) setOpenBookmarkActionsId(null);
  }, [bookmarkOpen]);

  useEffect(() => {
    if (!markdownSelectionNotice) return;
    const timer = window.setTimeout(() => setMarkdownSelectionNotice(false), 4000);
    return () => window.clearTimeout(timer);
  }, [markdownSelectionNotice]);

  useEffect(() => {
    if (!readonlyChangeNotice) return;
    const timer = window.setTimeout(() => setReadonlyChangeNotice(false), 2400);
    return () => window.clearTimeout(timer);
  }, [readonlyChangeNotice, readonly]);

  // ── [[ 双向链接自动补全 ──
  const [wikiOpen, setWikiOpen] = useState(false);
  const [wikiSuggestions, setWikiSuggestions] = useState<{ title: string; id: string; path: string }[]>([]);
  const [wikiPos, setWikiPos] = useState({ top: 0, left: 0 });
  const wikiMenuRef = useRef<HTMLDivElement>(null);
  const wikiStartRef = useRef<number | null>(null); // [[ 在文档中的起始位置
  const wikiRequestRef = useRef(0);
  const wikiDismissedStartRef = useRef<number | null>(null);
  const wikiDocumentsRef = useRef<Promise<Note[]> | null>(null);

  const attachToolbar = useCallback((element: HTMLDivElement | null) => {
    toolbarRef.current = element;
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia(MOBILE_VIEWPORT_QUERY);
    const updateViewport = () => setIsMobileToolbarViewport(media.matches);
    updateViewport();
    media.addEventListener("change", updateViewport);
    return () => media.removeEventListener("change", updateViewport);
  }, []);

  // 底部留白跟随编辑滚动视口，而不是使用固定 vh。这样无论工具栏、
  // 专注模式或 iOS 可视视口如何变化，最后一行都能滚到可见区顶部。
  useEffect(() => {
    const root = scrollRef.current;
    const host = noteEditorRef.current;
    if (!root || !host) return;

    const updateTailSpace = () => {
      const sticky = root.querySelector<HTMLElement>(".note-editor-sticky");
      const stickyHeight = sticky?.offsetHeight ?? 0;
      const editorElement = root.querySelector<HTMLElement>(".ProseMirror");
      const lineHeight = editorElement
        ? Number.parseFloat(window.getComputedStyle(editorElement).lineHeight) || 24
        : 24;
      const tailSpace = Math.max(72, root.clientHeight - stickyHeight - lineHeight + 1);
      host.style.setProperty("--editor-tail-space", `${Math.round(tailSpace)}px`);
      // The sticky title lives inside the scroll viewport; the footer does not.
      // Account for classic WebKit/Windows scrollbars as well as overlay ones.
      const scrollbarWidth = `${Math.max(0, root.offsetWidth - root.clientWidth)}px`;
      host.style.setProperty("--editor-scrollbar-width", scrollbarWidth);
      // The diagnostics panel is a sibling of this editor, so mirror the
      // measured inset on their common parent as well.
      host.closest<HTMLElement>(".app-main-editor")?.style.setProperty("--editor-scrollbar-width", scrollbarWidth);
    };

    updateTailSpace();
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(updateTailSpace);
    observer?.observe(root);
    const sticky = root.querySelector<HTMLElement>(".note-editor-sticky");
    if (sticky) observer?.observe(sticky);
    window.visualViewport?.addEventListener("resize", updateTailSpace);
    return () => {
      observer?.disconnect();
      window.visualViewport?.removeEventListener("resize", updateTailSpace);
      host.closest<HTMLElement>(".app-main-editor")?.style.removeProperty("--editor-scrollbar-width");
    };
  }, [focusMode]);

  // 点击外部关闭下拉框
  useEffect(() => {
    if (!backgroundOpen && !sizeOpen && !colorOpen && !headingOpen && !blockOpen && !orderedOpen && !styleOpen && !clipOpen && !linkOpen && !tableOpen && !moreOpen && !outlineOpen && !bookmarkOpen) return;
    const handler = () => {
      closeToolbarDropdowns();
      setOutlineOpen(false);
      setBookmarkOpen(false);
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [backgroundOpen, sizeOpen, colorOpen, headingOpen, blockOpen, orderedOpen, styleOpen, clipOpen, linkOpen, tableOpen, moreOpen, outlineOpen, bookmarkOpen, closeToolbarDropdowns, setOutlineOpen, setBookmarkOpen]);

  // 观察标题是否可见，用于 sticky title（仅在专注模式）
  useEffect(() => {
    const el = titleRef.current;
    const root = scrollRef.current;
    if (!el || !onStickyTitleChange || !root) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        // 非专注模式 never show sticky title
        if (!focusMode) {
          onStickyTitleChange(null);
          return;
        }
        onStickyTitleChange(entry.isIntersecting ? null : (title || "无标题"));
      },
      { threshold: 0, root }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [title, focusMode, onStickyTitleChange]);

  // Only hydrate once per keyed editor session. Metadata saves (including the
  // readonly flag) return a fresh content object/version, but the live document
  // already owns the latest text, selection and undo history.
  const [tipTapContent] = useState(() => {
    if (preparedContent) return preparedContent;
    if (isDelta(content)) {
      const cached = workspaceHost?.documentCache === false ? null : getCachedEditorDocument(noteId, contentVersion);
      if (cached) return cached;
      const converted = editorDocumentFromContent(content)!;
      if (workspaceHost?.documentCache !== false) cacheEditorDocument(noteId, contentVersion, converted);
      return converted;
    }
    return editorDocumentFromContent(content) ?? content; // legacy HTML fallback
  });

  // Extensions belong to this keyed document session. Reconstructing their
  // configuration on every UI render makes useEditor call setOptions and
  // update the entire EditorView twice. Live preferences use the effects below;
  // document callbacks read refs so autosave never captures an old handler.
  const preferenceIdentity = useRef(noteId);
  preferenceIdentity.current = noteId;
  const [sessionExtensions] = useState(() => [
      Extension.create({ name: "headingFoldHosts", addProseMirrorPlugins: () => [headingFoldAnchors(foldHostsRef.current)] }),
      ...documentRenderingExtensions({ lineNumbers: showCodeLineNumbers, defaultWrap: defaultCodeBlockWrap, authorizeImageSource: !allowImageLibrary }),
      Placeholder.configure({ placeholder: "" }),
      // 仅用于统计，不限制文档长度。长 Markdown 粘贴（例如技术手册）
      // 可能超过 50,000 字符；设置 limit 会让 ProseMirror 拒绝整笔事务。
      CharacterCount.configure(),
      ActiveLinePlugin,
      ToolbarSelection,
      SearchHighlights,
      ReadingBlockSession.configure({ noteId, version: readingBlockVersion, sensitive, ...(editorSessionId === undefined ? {} : { states: new Map() }) }),
      readonlyDocumentGuard(() => readonlyRef.current),
      StructuredBlockExit,
      CodeBlockIndent,
      MarkdownLinkInput,
      CjkLatinSpacing,
      FlowPresentation.configure({ level: flowHeadingLevel(content.metadata) }),
      HeadingFold.configure({
        initialCollapsedKeys: sensitive ? [] : sessionHeadingFoldStore.load(noteId)?.collapsedKeys ?? [],
        onChange: (collapsedKeys) => {
          if (!sensitive) sessionHeadingFoldStore.save(preferenceIdentity.current, { version: 1, collapsedKeys });
          pendingOutlineFoldSyncRef.current = { keys: collapsedKeys, intent: outlineFoldIntentRef.current };
          if (headingFoldRenderFrameRef.current === null) {
            headingFoldRenderFrameRef.current = window.requestAnimationFrame(() => {
              headingFoldRenderFrameRef.current = null;
              // A later directory-only action takes precedence over this
              // coalesced notification from an earlier body fold.
              const sync = pendingOutlineFoldSyncRef.current;
              pendingOutlineFoldSyncRef.current = null;
              if (sync?.intent === outlineFoldIntentRef.current) setOutlineCollapsedHeadingKeys(new Set(sync.keys));
              setHeadingFoldRevision((revision) => revision + 1);
            });
          }
        },
      }),
      DocumentBookmarks.configure({
        initialBookmarks: bookmarksRef.current,
        onChange: (nextBookmarks, docSnapshot, docChanged) => {
          bookmarksRef.current = nextBookmarks;
          setBookmarks(nextBookmarks);
          const currentMetadata = { ...documentMetadataRef.current, referenceAnchors: referenceAnchorsRef.current };
          const metadata = nextBookmarks.length > 0
            ? { ...currentMetadata, bookmarks: nextBookmarks }
            : Object.fromEntries(Object.entries(currentMetadata).filter(([key]) => key !== "bookmarks"));
          documentMetadataRef.current = metadata;
          contentChangeRef.current(() => {
            const { json: editorDocument, delta } = documentSerializer.read(docSnapshot);
            if (workspaceHost?.documentCache !== false) cacheEditorDocument(noteId, contentVersionRef.current, editorDocument);
            return Object.keys(metadata).length > 0 ? { ...delta, metadata } : delta;
          }, { metadataOnly: !docChanged, batch: docChanged ? docSnapshot : undefined });
        },
      }),
      ReadingAnnotations.configure({
        noteId,
        initial: [],
        enabled: annotationsEnabled && Boolean(readonly),
        onMapped: (items) => {
          if (!annotationsEnabled) return;
          setAnnotations(items);
          void Promise.all(items.map(item => putReadingAnnotation(item))).catch(error => {
            addLog(`阅读标注位置保存失败: ${String(error)}`);
          });
        },
      }),
      ReferenceAnchors.configure({
        initial: content.metadata?.referenceAnchors ?? [],
        onChange: (referenceAnchors, docSnapshot, docChanged) => {
          referenceAnchorsRef.current = referenceAnchors;
          const metadata = { ...documentMetadataRef.current, referenceAnchors };
          documentMetadataRef.current = metadata;
          contentChangeRef.current(() => ({ ...documentSerializer.read(docSnapshot).delta, metadata }), { metadataOnly: !docChanged, batch: docChanged ? docSnapshot : undefined });
        },
      }),
    ]);
  // Live preferences/editability are applied explicitly below. A stable session
  // dependency also prevents useEditor from reapplying the old editable value
  // immediately before our readonly effect updates it again.
  const hostEditorReady = useRef(onHostEditorReady);
  hostEditorReady.current = onHostEditorReady;
  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    extensions: sessionExtensions,
    content: tipTapContent,
    editable: !readonly,
    onCreate: ({ editor: ed }) => {
      syncNativeCodeInputBehavior(ed);
      onHostSelection?.({ from: ed.state.selection.from, to: ed.state.selection.to });
      scheduleDocumentStats(ed, true);
    },
    editorProps: documentEditorProps,
    onSelectionUpdate: ({ editor: ed }) => {
      syncNativeCodeInputBehavior(ed);
      const { from, to } = ed.state.selection;
      onHostSelection?.({ from, to });
      if (ed.isFocused && !toolbarInteractingRef.current) {
        // Touch focus can collapse the native range after a toolbar action.
        // Keep its saved selection until an explicit editor pointer/key event.
        if (from !== to) closeToolbarDropdowns();
      }
      localStorage.setItem(`selectionPos:${noteId}`, JSON.stringify({ from, to }));
      // 目录打开（含固定）时，光标移动到其它标题需同步高亮当前章节。
      if (outlineOpenRef.current && documentOutlineRef.current.length > 0) {
        setActiveOutlineIndex(documentOutlineIndexAtPosition(
          documentOutlineRef.current, from,
        ));
      }
    },
    onUpdate: ({ editor: ed, transaction }) => {
      // TipTap can emit update for setEditable without changing the document.
      // Mode/UI updates must not autosave, clear search, or notify other tabs.
      if (!transaction.docChanged) return;
      scheduleDocumentStats(ed);
      // 搜索高亮是导航提示，不应在用户开始修改正文后继续指向旧位置。
      if (searchMatchesRef.current.length > 0) {
        searchMatchesRef.current = [];
        setSearchMatches([]);
        setSearchHighlights(ed, [], 0);
      }
      // ProseMirror 节点是不可变快照。每次按键只登记一个轻量读取函数，
      // 等自动保存真正 flush 时才执行全文 JSON + Delta 转换，避免长文档
      // 在输入热路径上反复 O(N) 序列化。
      const docSnapshot = ed.state.doc;
      // Quote folding is a tiny but persistent document change. Cache its
      // current JSON immediately so a rapid A → B → A switch cannot recreate
      // A from the pre-fold autosave revision while the write is still queued.
      if (transaction.getMeta(blockquoteFoldTransactionMeta)) {
        if (workspaceHost?.documentCache !== false) cacheEditorDocument(noteId, contentVersionRef.current, documentSerializer.read(docSnapshot).json);
      }
      onContentChange(() => {
        const { json: editorDocument, delta } = documentSerializer.read(docSnapshot);
        if (workspaceHost?.documentCache !== false) cacheEditorDocument(noteId, contentVersionRef.current, editorDocument);
        const currentMetadata = { ...documentMetadataRef.current, referenceAnchors: referenceAnchorsRef.current };
        const metadata = bookmarksRef.current.length > 0
          ? { ...currentMetadata, bookmarks: bookmarksRef.current }
          : Object.fromEntries(Object.entries(currentMetadata).filter(([key]) => key !== "bookmarks"));
        return metadata ? { ...delta, metadata } : delta;
      }, { batch: docSnapshot });
      // 节流日志：每秒最多一次
      const now = Date.now();
      if (now - _lastSaveLog > 1000) {
        _lastSaveLog = now;
        addLog(`[变更] ${noteId.slice(0,8)} docSize=${ed.state.doc.content.size}`);
      }

      // ── [[ 双向链接检测 ──
      const { from } = ed.state.selection;
      const $from = ed.state.doc.resolve(from);
      // ProseMirror positions include inline nodes such as hard breaks and
      // images; parent.textContent does not. Read the exact model range so a
      // link typed before existing text still matches after those nodes.
      const textBefore = ed.state.doc.textBetween($from.start(), from, "\n", "\uFFFC");
      const trigger = textBefore.lastIndexOf("[[");
      const query = trigger < 0 ? null : textBefore.slice(trigger + 2);
      const hasQuery = query !== null && !/[\]\n]/.test(query);
      if (hasQuery && !readonly && workspaceHost?.references !== false && wikiDismissedStartRef.current !== from - query.length - 2) {
        const start = from - query.length - 2;
        if (wikiStartRef.current !== start) {
          wikiDocumentsRef.current = (referenceSearch?.() ?? Promise.resolve([])).then(notes => rankQuickSwitcherNotes(notes, readRecentNoteIds()));
        }
        wikiStartRef.current = start; // [[ 位置
        // 获取光标位置用于定位下拉
        const view = ed.view;
        const coords = view.coordsAtPos(from);
        setWikiPos({ top: coords.bottom + 4, left: coords.left });
        setWikiOpen(true);
        // Reuse the document list's title/path/tag filtering and recent order.
        const request = ++wikiRequestRef.current;
        void wikiDocumentsRef.current?.then(notes => {
          if (request !== wikiRequestRef.current) return;
          setWikiSuggestions(filterQuickSwitcherNotes(notes, query).filter(note => note.id !== noteId)
            .slice(0, 20).map(note => ({ title: note.title || "无标题", id: note.id, path: note.storagePath ?? "" })));
        }).catch(() => { if (request === wikiRequestRef.current) setWikiSuggestions([]); });
      } else {
        if (!hasQuery) wikiDismissedStartRef.current = null;
        wikiRequestRef.current++;
        setWikiOpen(false);
        wikiStartRef.current = null;
        if (!hasQuery) wikiDocumentsRef.current = null;
      }
    },
  }, [editorSessionId ?? noteId]);
  useLayoutEffect(() => {
    if (editor && documentActive) return bindBlockSelectAll(editor);
  }, [editor, documentActive]);
  useLayoutEffect(() => {
    const scope = noteEditorRef.current;
    const body = scrollRef.current?.querySelector<HTMLElement>(".editor-content-shell");
    if (scope && body) return observeDocumentRail(scope, body);
  }, [editor]);
  useLayoutEffect(() => {
    const menu = wikiMenuRef.current;
    if (!wikiOpen || !editor || !menu) return;
    const viewport = window.visualViewport;
    const update = () => {
      if (editor.isDestroyed || !menu.isConnected) return;
      const left = (viewport?.offsetLeft ?? 0) + 8;
      const top = (viewport?.offsetTop ?? 0) + 8;
      const width = Math.max(0, (viewport?.width ?? innerWidth) - 16);
      const height = Math.max(0, (viewport?.height ?? innerHeight) - 16);
      menu.style.boxSizing = "border-box";
      menu.style.maxHeight = `${Math.min(200, height)}px`;
      menu.style.minWidth = `${Math.min(200, width)}px`;
      menu.style.maxWidth = `${Math.min(320, width)}px`;
      const bounds = menu.getBoundingClientRect();
      const caret = editor.view.coordsAtPos(editor.state.selection.from);
      const below = caret.bottom + 4;
      const y = below + bounds.height <= top + height ? below : caret.top - bounds.height - 4;
      menu.style.top = `${Math.max(top, Math.min(y, top + height - bounds.height))}px`;
      menu.style.left = `${Math.max(left, Math.min(caret.left, left + width - bounds.width))}px`;
    };
    const scroll = (event: Event) => { if (!menu.contains(event.target as Node)) update(); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(menu);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", update);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", update);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, [editor, wikiOpen, wikiPos, wikiSuggestions]);
  useEffect(() => {
    if (!editor || !readonly) return;
    const root = editor.view.dom;
    const doc = root.ownerDocument;
    let pointer: number | null = null;
    let frame = 0;
    const sync = () => {
      if (pointer !== null || frame || editor.isDestroyed || contextSelectionRef.current) return;
      // The DOM range behind a CellSelection is an implementation detail.
      // Writing it back as text would replace whole-cell highlighting.
      if (editor.state.selection instanceof CellSelection) return;
      const range = readNativeEditorRange(editor);
      if (!range) return;
      const { anchor, head } = editor.state.selection;
      if (range.anchor === anchor && range.head === head) return;
      editor.view.dispatch(editor.state.tr
        .setSelection(TextSelection.between(editor.state.doc.resolve(range.anchor), editor.state.doc.resolve(range.head)))
        .setMeta(readonlyTableTextSelection, true));
    };
    const start = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;
      pointer = event.pointerId;
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const finish = (event?: PointerEvent) => {
      if (pointer === null || (event && event.pointerId !== pointer)) return;
      pointer = null;
      // The final browser selection is available after the pointer's default
      // action. Keep the DOM in charge while the gesture is in progress.
      frame = requestAnimationFrame(() => { frame = 0; sync(); });
    };
    const blur = () => finish();
    root.addEventListener("pointerdown", start, true);
    doc.addEventListener("pointerup", finish, true);
    doc.addEventListener("pointercancel", finish, true);
    doc.defaultView?.addEventListener("blur", blur);
    doc.addEventListener("selectionchange", sync);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("pointerdown", start, true);
      doc.removeEventListener("pointerup", finish, true);
      doc.removeEventListener("pointercancel", finish, true);
      doc.defaultView?.removeEventListener("blur", blur);
      doc.removeEventListener("selectionchange", sync);
    };
  }, [editor, readonly]);
  useEffect(() => {
    if (contextMenu || !editor || editor.isDestroyed) return;
    contextSelectionRef.current = null;
    setToolbarSelectionHighlight(editor, null);
  }, [contextMenu, editor]);
  useEffect(() => {
    if (!editor) return;
    const root = editor.view.dom;
    const handle = (event: MouseEvent) => contextMenuHandlerRef.current(event);
    root.addEventListener("contextmenu", handle, true);
    return () => root.removeEventListener("contextmenu", handle, true);
  }, [editor]);
  useEffect(() => {
    if (!editor) return;
    hostEditorReady.current?.(editor);
    return () => hostEditorReady.current?.(null);
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    let cancelled = false;
    setAnnotations([]);
    setReadingAnnotations(editor, [], annotationsEnabled && readonly);
    if (!annotationsEnabled) return () => { cancelled = true; };
    if (content.encrypted) return;
    void listReadingAnnotations(noteId).then(async stored => {
      if (cancelled || editor.isDestroyed) return;
      const result = reanchorReadingAnnotations(editor.state.doc, stored);
      await Promise.all([
        ...result.updates.map(item => putReadingAnnotation(item)),
        deleteReadingAnnotations(result.removed),
      ]);
      if (cancelled || editor.isDestroyed) return;
      setAnnotations(result.updates);
      setReadingAnnotations(editor, result.updates, readonly);
    }).catch(error => addLog(`阅读标注加载失败: ${String(error)}`));
    return () => { cancelled = true; };
  }, [editor, noteId, content.encrypted, readonly, annotationsEnabled]);
  useEffect(() => {
    if (editor) setReadingAnnotations(editor, annotationsEnabled ? annotations : [], annotationsEnabled && readonly);
  }, [editor, annotations, readonly, annotationsEnabled]);
  useEffect(() => {
    if (!annotationsEnabled || !editor || !readonly) return;
    const captureSelection = () => {
      const native = window.getSelection();
      if (!native || native.isCollapsed || !native.anchorNode || !native.focusNode
        || !editor.view.dom.contains(native.anchorNode) || !editor.view.dom.contains(native.focusNode)) return;
      try {
        const from = editor.view.posAtDOM(native.anchorNode, native.anchorOffset);
        const to = editor.view.posAtDOM(native.focusNode, native.focusOffset);
        if (from !== to) lastReadonlySelectionRef.current = { from: Math.min(from, to), to: Math.max(from, to) };
      } catch { /* Special NodeViews may not expose a ProseMirror text position. */ }
    };
    document.addEventListener("selectionchange", captureSelection);
    return () => document.removeEventListener("selectionchange", captureSelection);
  }, [annotationsEnabled, editor, readonly]);

  // Keep the composing paragraph intact until the IME has committed its text.
  // WebKit may write composition updates without ProseMirror's text-input
  // hook, so coordinate through the editor's final update event instead.
  useEffect(() => {
    if (!editor) return;
    let composing = false;
    let frame = 0;
    let retryTimer = 0;
    const schedule = (attempt = 0) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (composing) return;
        // ProseMirror keeps `view.composing` for one or two frames after the
        // browser's final input event. Recheck rather than losing that final
        // heading conversion; never dispatch while the IME is still active.
        if (editor.view.composing) {
          if (attempt < 4) retryTimer = window.setTimeout(() => schedule(attempt + 1), 24);
          return;
        }
        promoteDeferredHeading(editor);
      });
    };
    const onUpdate = ({ transaction }: { transaction: Transaction }) => {
      // Rich clipboard content is already parsed. Do not reinterpret a literal
      // "# " paragraph as typed Markdown after native or toolbar paste.
      if (transaction.getMeta("paste") || ["paste", "drop"].includes(transaction.getMeta("uiEvent"))) {
        cancelAnimationFrame(frame);
        window.clearTimeout(retryTimer);
        frame = retryTimer = 0;
        return;
      }
      schedule();
    };
    const onCompositionStart = () => { composing = true; };
    const onCompositionEnd = () => { composing = false; schedule(); };
    editor.on("update", onUpdate);
    editor.view.dom.addEventListener("compositionstart", onCompositionStart);
    editor.view.dom.addEventListener("compositionend", onCompositionEnd);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (retryTimer) window.clearTimeout(retryTimer);
      editor.off("update", onUpdate);
      editor.view.dom.removeEventListener("compositionstart", onCompositionStart);
      editor.view.dom.removeEventListener("compositionend", onCompositionEnd);
    };
  }, [editor]);

  useEffect(() => () => {
    if (headingFoldRenderFrameRef.current !== null) {
      window.cancelAnimationFrame(headingFoldRenderFrameRef.current);
    }
    if (headingFoldViewportFrameRef.current !== null) {
      window.cancelAnimationFrame(headingFoldViewportFrameRef.current);
    }
    if (documentStatsTimerRef.current !== null) {
      window.clearTimeout(documentStatsTimerRef.current);
    }
    if (outlineFoldLongPressRef.current) {
      window.clearTimeout(outlineFoldLongPressRef.current.timer);
      outlineFoldLongPressRef.current = null;
    }
  }, []);

  useEffect(() => {
    allHeadingFoldRoundTripRef.current = null;
    setOutlineCollapsedHeadingKeys(new Set());
    if (headingFoldViewportFrameRef.current !== null) {
      window.cancelAnimationFrame(headingFoldViewportFrameRef.current);
      headingFoldViewportFrameRef.current = null;
    }
  }, [noteId]);

  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !editor) return;
    const markUserMove = () => {
      cancelReadonlyHeadingAnchor();
      const roundTrip = allHeadingFoldRoundTripRef.current;
      if (
        roundTrip
        && roundTrip.noteId === noteId
        && roundTrip.document === editor.state.doc
      ) roundTrip.userMoved = true;
    };
    // 不监听 scroll：折叠布局自身也会产生可信的滚动夹取事件。只把实际
    // 输入视为用户改变阅读位置，避免将 WebKit 的自动 clamp 误判为手势。
    root.addEventListener("wheel", markUserMove, { passive: true });
    // 触摸滚动在连续 touchmove 前必定先 pointerdown；只监听起点，避免
    // 在移动端滚动热路径中增加逐帧 JavaScript 工作。
    root.addEventListener("pointerdown", markUserMove, { passive: true });
    root.addEventListener("keydown", markUserMove);
    root.addEventListener(EDITOR_NAVIGATION_EVENT, markUserMove);
    return () => {
      root.removeEventListener("wheel", markUserMove);
      root.removeEventListener("pointerdown", markUserMove);
      root.removeEventListener("keydown", markUserMove);
      root.removeEventListener(EDITOR_NAVIGATION_EVENT, markUserMove);
    };
  }, [editor, noteId, cancelReadonlyHeadingAnchor]);

  useEffect(() => {
    if (editor && documentActive && statusBar.visible) scheduleDocumentStats(editor, true);
  }, [editor, scheduleDocumentStats, statusBar.visible, documentActive]);

  useMobileEditorScroll(editor, scrollRef, readonly);

  useEffect(() => {
    if (!editor) return;
    setCjkLatinSpacing(editor, cjkLatinSpacing && !nativeCjkLatinSpacing);
  }, [cjkLatinSpacing, editor, nativeCjkLatinSpacing]);

  useEffect(() => {
    if (!editor) return;
    setCodeBlockLineNumbersEnabled(editor, showCodeLineNumbers);
  }, [editor, showCodeLineNumbers]);

  useEffect(() => {
    if (!editor) return;
    setCodeBlockDefaultWrap(editor, defaultCodeBlockWrap);
  }, [defaultCodeBlockWrap, editor]);

  useEffect(() => {
    if (!editor) return;
    const refresh = () => {
      const total = editor.state.doc.childCount;
      const selected = editor.state.selection.$from.index(0) + 1;
      setCurrentStatusBlock(Math.max(1, Math.min(total, selected)));
      const { $head } = editor.state.selection;
      setBookmarkCursorPosition($head.depth > 0 && $head.parent.isTextblock ? $head.start() : $head.pos);
      let selectedCells = 0;
      if (editor.state.selection instanceof CellSelection) {
        editor.state.selection.forEachCell(() => { selectedCells++; });
      }
      setSelectedTableCellCount(selectedCells);
      const formattingState = [
        "bold", "italic", "strike", "link", "blockquote", "bulletList",
        "orderedList", "codeBlock", "table",
      ].map((name) => editor.isActive(name) ? "1" : "0").join("");
      const headingLevel = [1, 2, 3, 4, 5, 6]
        .find((level) => editor.isActive("heading", { level })) ?? 0;
      const textStyle = editor.getAttributes("textStyle");
      const selectionKind = editor.state.selection.empty
        ? "cursor"
        : `${editor.state.selection.from}:${editor.state.selection.to}`;
      setEditorUiSignature([
        formattingState,
        headingLevel,
        textStyle.fontSize ?? "",
        textStyle.color ?? "",
        selectionKind,
        editor.can().undo() ? "u1" : "u0",
        editor.can().redo() ? "r1" : "r0",
      ].join("|"));
    };
    refresh();
    editor.on("selectionUpdate", refresh);
    editor.on("update", refresh);
    return () => {
      editor.off("selectionUpdate", refresh);
      editor.off("update", refresh);
    };
  }, [editor]);

  useEffect(() => {
    if (!editor || !blockMenu) return;
    const changed = () => { if (editor.state.doc !== blockMenu.doc) setBlockMenu(null); };
    editor.on("transaction", changed);
    if (!documentActive) setBlockMenu(null);
    return () => { editor.off("transaction", changed); };
  }, [editor, blockMenu, documentActive]);

  // Markdown 导入和手动标题最终都会成为 heading 节点，因此目录直接读取
  // 编辑器结构即可，并在正文变化时同步更新而无需改写文档内容。
  // 初始化必须在首帧绘制前完成，否则源码切回时会先画无目录的全宽正文，
  // 再补上固定面板；正文输入仍沿用下面的防抖增量刷新。
  useLayoutEffect(() => {
    if (!editor) return;
    const refresh = () => {
      const next = extractDocumentOutline(editor.state.doc);
      setDocumentOutline((previous) => {
        const unchanged = previous.length === next.length
          && previous.every((item, index) => (
            item.level === next[index].level
            && item.text === next[index].text
            && item.pos === next[index].pos
          ));
        return unchanged ? previous : next;
      });
      if (next.length === 0) setOutlineOpen(false);
    };
    let refreshTimer: number | undefined;
    const scheduleRefresh = () => {
      window.clearTimeout(refreshTimer);
      // 大文档的目录遍历是 O(N)。输入期间合并连续更新，避免每个按键都
      // 重新扫描整棵 ProseMirror 文档树，停顿后仍会及时刷新目录。
      refreshTimer = window.setTimeout(refresh, 160);
    };
    refresh();
    editor.on("update", scheduleRefresh);
    return () => {
      editor.off("update", scheduleRefresh);
      window.clearTimeout(refreshTimer);
    };
  }, [editor, setOutlineOpen]);

  useEffect(() => {
    onOutlineAvailabilityChange?.(documentOutline.length > 0);
  }, [documentOutline.length, onOutlineAvailabilityChange]);

  useEffect(() => (
    () => onOutlineAvailabilityChange?.(false)
  ), [onOutlineAvailabilityChange]);

  const lastMobilePanel = useRef<"outline" | "bookmark">("outline");
  const openDocumentOutline = useCallback((presentation: DocumentPanelPresentation = "popover") => {
    if (!editor || editor.isDestroyed || documentOutline.length === 0) return;
    lastMobilePanel.current = "outline";
    setPanelPresentation(presentation);
    setActiveOutlineIndex(documentOutlineIndexAtPosition(
      documentOutline,
      editor.state.selection.from,
    ));
    setOutlineOverflow(false);
    setBookmarkOpen(false);
    setOutlineOpen(true);
  }, [documentOutline, editor, setBookmarkOpen, setOutlineOpen]);

  const openDocumentBookmarks = useCallback((presentation: DocumentPanelPresentation = "popover") => {
    lastMobilePanel.current = "bookmark";
    setPanelPresentation(presentation);
    setOutlineOpen(false);
    setBookmarkOpen(true);
  }, [setOutlineOpen, setBookmarkOpen]);

  const toggleDocumentBookmarks = useCallback(() => {
    if (!isMobileToolbarViewport) { togglePinnedPanel("bookmark"); return; }
    if (bookmarkOpen) setBookmarkOpen(false);
    else openDocumentBookmarks();
  }, [bookmarkOpen, openDocumentBookmarks, isMobileToolbarViewport, togglePinnedPanel, setBookmarkOpen]);

  useEffect(() => {
    if (!documentActive || !isMobileToolbarViewport) return;

    return bindViewportEdgeSwipe("right", (touch) => {
      const viewport = swipeViewport();
      if (touch.clientY >= viewport.middleY) return null;
      const target = lastMobilePanel.current;
      if (target === "outline" && documentOutline.length === 0) {
        return documentOutline.length === 0 ? () => openDocumentBookmarks("drawer") : null;
      }
      return () => {
        if (target === "bookmark") openDocumentBookmarks("drawer");
        else openDocumentOutline("drawer");
      };
    });
  }, [documentActive, isMobileToolbarViewport, documentOutline.length, openDocumentOutline, openDocumentBookmarks]);

  const toggleDocumentOutline = useCallback(() => {
    if (!isMobileToolbarViewport) { togglePinnedPanel("outline"); return; }
    if (outlineOpen) {
      setOutlineOpen(false);
      return;
    }
    openDocumentOutline();
  }, [openDocumentOutline, outlineOpen, isMobileToolbarViewport, togglePinnedPanel, setOutlineOpen]);

  useEffect(() => () => {
    if (outlineFoldLongPressRef.current) {
      window.clearTimeout(outlineFoldLongPressRef.current.timer);
      outlineFoldLongPressRef.current = null;
    }
  }, []);


  useLayoutEffect(() => {
    if (outlineOpen && editor && !editor.isDestroyed) {
      setActiveOutlineIndex(documentOutlineIndexAtPosition(documentOutline, editor.state.selection.from));
    }
  }, [outlineOpen, editor, documentOutline]);

  // Center the current heading once when opening the outline. Later
  // selection changes are followed by the list without centering again.
  useLayoutEffect(() => {
    if (!outlineOpen || !editor || editor.isDestroyed) return;
    const list = outlineListRef.current;
    if (!list) return;
    let userInteracted = false;
    const stopCentering = () => { userInteracted = true; };
    const interactionEvents = ["pointerdown", "touchstart", "wheel", "keydown", OUTLINE_SCROLL_EVENT];
    interactionEvents.forEach(name => list.addEventListener(name, stopCentering, { passive: true }));
    const centerActiveItem = () => {
      if (userInteracted || editor.isDestroyed) return;
      const index = documentOutlineIndexAtPosition(documentOutlineRef.current, editor.state.selection.from);
      const activeItem = list.querySelector<HTMLElement>(
        `[data-outline-index="${index}"]`,
      );
      const overflowing = list.scrollHeight > list.clientHeight + 1;
      setOutlineOverflow((current) => current === overflowing ? current : overflowing);
      // A virtual row can temporarily be unmounted. That does not mean the
      // user's scroll position should be reset to the beginning.
      if (!activeItem || !overflowing) return;
      const listRect = list.getBoundingClientRect();
      const activeRect = activeItem.getBoundingClientRect();
      const activeTop = activeRect.top - listRect.top + list.scrollTop;
      const centeredTop = activeTop
        - (list.clientHeight - activeItem.offsetHeight) / 2;
      list.scrollTop = Math.max(0, Math.min(
        centeredTop,
        list.scrollHeight - list.clientHeight,
      ));
    };
    centerActiveItem();
    // 浮动面板的 max-height 与 content-visibility 可能在首次布局后才约束
    // 列表高度。连续两帧并监听这段时间内的尺寸变化，避免目录停在顶部。
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      centerActiveItem();
      secondFrame = window.requestAnimationFrame(() => {
        centerActiveItem();
        observer?.disconnect();
      });
    });
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(centerActiveItem);
    observer?.observe(list);
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
      observer?.disconnect();
      interactionEvents.forEach(name => list.removeEventListener(name, stopCentering));
    };
  }, [editor, noteId, outlineOpen, panelPresentation]);

  useLayoutEffect(() => {
    const list = outlineListRef.current;
    if (!outlineOpen || !list) return;
    const measureOverflow = () => setOutlineOverflow(current => {
      const next = list.scrollHeight > list.clientHeight + 1;
      return current === next ? current : next;
    });
    let frame = requestAnimationFrame(() => { frame = 0; measureOverflow(); });
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; measureOverflow(); });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(list);
    const content = list.firstElementChild;
    if (content instanceof HTMLElement) observer.observe(content);
    const mutations = new MutationObserver(schedule);
    mutations.observe(list, { childList: true, subtree: true, characterData: true });
    return () => { if (frame) cancelAnimationFrame(frame); observer.disconnect(); mutations.disconnect(); };
  }, [documentOutline.length, headingFoldRevision, outlineCollapsedHeadingKeys, outlineOpen, panelPresentation]);

  const scrollDocumentTo = useCallback((target: "top" | "middle" | "bottom") => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const maximum = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTo({ top: target === "top" ? 0 : target === "middle" ? maximum / 2 : maximum, behavior: "auto" });
  }, []);

  const currentBookmark = useMemo(() => {
    if (!editor) return undefined;
    return bookmarks.find((bookmark) => bookmark.position === bookmarkCursorPosition);
  }, [bookmarkCursorPosition, bookmarks, editor]);

  const toggleCurrentBookmark = useCallback(() => {
    if (!editor) return;
    toggleBookmark(editor);
  }, [editor]);

  const bookmarkBlockNumber = useCallback((bookmark: DocumentBookmark) => {
    if (!editor || editor.isDestroyed) return 1;
    const position = Math.max(0, Math.min(editor.state.doc.content.size, bookmark.position));
    return editor.state.doc.resolve(position).index(0) + 1;
  }, [editor]);

  const bookmarkNavigationEpoch = useRef(0);
  useEffect(() => {
    const root = scrollRef.current;
    const cancel = () => { bookmarkNavigationEpoch.current++; };
    root?.addEventListener(EDITOR_NAVIGATION_EVENT, cancel);
    root?.addEventListener("pointerdown", cancel, { passive: true });
    root?.addEventListener("wheel", cancel, { passive: true });
    return () => {
      root?.removeEventListener(EDITOR_NAVIGATION_EVENT, cancel);
      root?.removeEventListener("pointerdown", cancel);
      root?.removeEventListener("wheel", cancel);
      cancel();
    };
  }, [editor]);

  const jumpToBookmark = useCallback((bookmark: DocumentBookmark) => {
    if (!editor || editor.isDestroyed) return;
    // An explicit destination wins over the opening session's old scroll offset.
    scrollRef.current?.dispatchEvent(new Event(EDITOR_NAVIGATION_EVENT));
    const epoch = bookmarkNavigationEpoch.current;
    allHeadingFoldRoundTripRef.current = null;
    const position = Math.max(0, Math.min(editor.state.doc.content.size, bookmark.position));
    expandHeadingFoldsAt(editor, position);
    editor.view.dom.focus({ preventScroll: true });
    // 部分移动 WebKit 会在 contenteditable 重新 focus 时恢复旧 DOM 选区，
    // 因此必须在 focus 之后再设置 ProseMirror 选区。
    setNavigationSelection(editor, position);
    setBookmarkOpen(false);

    const pulseBookmarkTarget = () => {
      const root = noteEditorRef.current;
      if (!root || editor.isDestroyed || !root.isConnected || epoch !== bookmarkNavigationEpoch.current) return;
      if (bookmarkJumpPulseTimerRef.current !== null) {
        window.clearTimeout(bookmarkJumpPulseTimerRef.current);
      }
      root.classList.remove("bookmark-jump-pulsing");
      root.querySelectorAll(".bookmark-jump-gutter").forEach((element) => {
        element.classList.remove("bookmark-jump-gutter");
      });
      root.classList.add("bookmark-jump-pulsing");

      const resolved = editor.state.doc.resolve(position);
      const topLevelPosition = resolved.depth > 0 ? resolved.before(1) : 0;
      const blockIndex = resolved.index(0) + 1;
      editor.view.dispatch(editor.state.tr.setMeta(activeLinePluginKey, {
        bookmarkJumpPosition: topLevelPosition,
      } satisfies ActiveLinePluginMeta));
      setBookmarkJumpBlockIndex(blockIndex);
      const highlightedElements: Element[] = [];
      root.querySelectorAll(`[data-block-index="${blockIndex}"]`).forEach((element) => {
        element.classList.add("bookmark-jump-gutter");
        highlightedElements.push(element);
      });

      bookmarkJumpPulseTimerRef.current = window.setTimeout(() => {
        root.classList.remove("bookmark-jump-pulsing");
        setBookmarkJumpBlockIndex(null);
        if (!editor.isDestroyed) {
          editor.view.dispatch(editor.state.tr.setMeta(activeLinePluginKey, {
            bookmarkJumpPosition: null,
          } satisfies ActiveLinePluginMeta));
        }
        highlightedElements.forEach((element) => {
          element.classList.remove("bookmark-jump-target", "bookmark-jump-gutter");
        });
        bookmarkJumpPulseTimerRef.current = null;
      }, 1400);
    };

    const scrollBookmarkIntoView = () => {
      const root = scrollRef.current;
      if (!root || editor.isDestroyed || !root.isConnected || epoch !== bookmarkNavigationEpoch.current) return;
      const rootRect = root.getBoundingClientRect();
      const stickyBottom = root.querySelector<HTMLElement>(".note-editor-sticky")
        ?.getBoundingClientRect().bottom ?? rootRect.top;
      const visibleTop = Math.max(rootRect.top, Math.min(stickyBottom, rootRect.bottom));
      const visualViewportBottom = window.visualViewport
        ? window.visualViewport.offsetTop + window.visualViewport.height
        : window.innerHeight;
      const visibleBottom = Math.min(rootRect.bottom, visualViewportBottom);
      const coords = editor.view.coordsAtPos(position);
      const margin = 12;
      let nextTop = root.scrollTop;
      if (coords.top < visibleTop + margin) {
        nextTop += coords.top - visibleTop - margin;
      } else if (coords.bottom > visibleBottom - margin) {
        nextTop += coords.bottom - visibleBottom + margin;
      }
      root.scrollTo({
        top: Math.max(0, nextTop),
        behavior: isMobileToolbarViewport ? "auto" : "smooth",
      });
    };

    // 等浮动书签面板卸载后再按真实滚动容器定位。移动 WebView 对
    // ProseMirror scrollIntoView 的嵌套滚动支持不稳定，再补一次延迟定位，
    // 以覆盖软键盘/visualViewport 随 focus 更新的布局阶段。
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        scrollBookmarkIntoView();
        // 滚动会让虚拟化沟槽刷新可见块；再等一帧，确保目标行号或
        // 无行号模式下的书签竖块已经挂载后再同步高亮。
        window.requestAnimationFrame(pulseBookmarkTarget);
      });
    });
    if (isMobileToolbarViewport) window.setTimeout(scrollBookmarkIntoView, 180);
  }, [editor, isMobileToolbarViewport, setBookmarkOpen]);

  useEffect(() => () => {
    if (bookmarkJumpPulseTimerRef.current !== null) {
      window.clearTimeout(bookmarkJumpPulseTimerRef.current);
    }
    noteEditorRef.current?.classList.remove("bookmark-jump-pulsing");
  }, []);

  const editBookmarkLabel = useCallback((bookmark: DocumentBookmark) => {
    setRenamingBookmark(bookmark);
  }, []);

  // 专注模式下正文标题滚出视口后，App 顶栏中的文件名成为目录入口。
  // request id 只表达一次切换动作，避免普通重渲染反复开关面板。
  useEffect(() => {
    if (outlineRequestId === undefined || outlineRequestId === lastOutlineRequestIdRef.current) return;
    lastOutlineRequestIdRef.current = outlineRequestId;
    toggleDocumentOutline();
  }, [outlineRequestId, toggleDocumentOutline]);

  useEffect(() => {
    if (bookmarkRequestId === undefined || bookmarkRequestId === lastBookmarkRequestIdRef.current) return;
    lastBookmarkRequestIdRef.current = bookmarkRequestId;
    toggleDocumentBookmarks();
  }, [bookmarkRequestId, toggleDocumentBookmarks]);

  const extendBlockSelection = useCallback((position: number) => {
    if (!editor) return;
    const doc = editor.state.doc;
    const index = Math.min(doc.childCount - 1, doc.resolve(Math.max(0, Math.min(position, doc.content.size))).index(0));
    setSelectedBlockIndexes((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, [editor]);
  useBlockSelectionGestures(editor, selectedBlockIndexes.size > 0, extendBlockSelection);

  // 只读和块选择都会锁定原编辑器。块选择期间只能通过显式的块工作区
  // 编辑，避免轻触正文意外改写内容或让移动端键盘抢走 gutter 手势。
  useLayoutEffect(() => {
    // useEditor already supplies the initial value. Reapplying it invokes
    // setOptions/updateState again while the initial document is mounting.
    const editable = !readonly && selectedBlockIndexes.size === 0;
    if (editor && editor.options.editable !== editable) editor.setEditable(editable, false);
  }, [readonly, editor, selectedBlockIndexes.size]);


  const revealSearchMatch = useCallback((requestedIndex: number, suppliedMatches?: SearchMatch[], focusEditor = true) => {
    if (!editor) return;
    const matches = suppliedMatches ?? searchMatchesRef.current;
    if (!matches.length) return;
    const index = (requestedIndex + matches.length) % matches.length;
    const match = matches[index];
    setActiveSearchMatch(index);
    setSearchHighlights(editor, matches, index);
    expandHeadingFoldsAt(editor, match.from);

    // 保留搜索输入框焦点，以命中所在行的中心对齐可视正文中心。
    if (focusEditor) editor.view.dom.focus({ preventScroll: true });
    setNavigationSelection(editor, { from: match.from, to: match.to });
    requestAnimationFrame(() => {
      const root = scrollRef.current;
      if (!root || editor.isDestroyed) return;
      const sticky = root.querySelector<HTMLElement>(".note-editor-sticky");
      const stickyBottom = sticky && getComputedStyle(sticky).position === "sticky"
        ? sticky.getBoundingClientRect().bottom
        : undefined;
      const coords = editor.view.coordsAtPos(match.from);
      centerSearchMatch(root, coords, stickyBottom);
    });
  }, [editor, setActiveSearchMatch]);

  const closeEditorFind = useCallback(() => {
    setEditorFindOpen(false);
    setEditorReplaceOpen(false);
    setEditorReplaceMessage("");
    searchMatchesRef.current = [];
    setSearchMatches([]);
    setActiveSearchMatch(0);
    if (editor && !editor.isDestroyed) setSearchHighlights(editor, [], 0);
  }, [editor, setActiveSearchMatch, setEditorFindOpen]);

  // Search navigation belongs to the active visit, not the retained editor.
  // Clearing decorations must never change document marks or undo history.
  useEffect(() => {
    if (!documentActive) closeEditorFind();
  }, [documentActive, closeEditorFind]);

  useEffect(() => {
    if (!editor || !documentActive) return;
    const dismissNavigation = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229
        || editorFindOpen || searchMatchesRef.current.length === 0
        || !editor.view.dom.getClientRects().length || editor.view.dom.closest("[inert]")) return;
      // Foreground menus/dialogs and plugin notices own the first Escape.
      if ([...document.querySelectorAll('[role="dialog"], [role="menu"], dialog[open], .builtin-plugin-notice')]
        .some(element => element.getClientRects().length > 0)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeEditorFind();
    };
    window.addEventListener("keydown", dismissNavigation, true);
    return () => window.removeEventListener("keydown", dismissNavigation, true);
  }, [editor, documentActive, editorFindOpen, closeEditorFind]);

  const closeLineJump = useCallback(() => {
    setLineJumpOpen(false);
    setLineJumpError(null);
  }, [setLineJumpOpen]);

  const focusDocumentBody = useCallback(() => {
    if (!editor || editor.isDestroyed || !canJumpInDocument(editor.view.dom)) return;
    // ProseMirror does not focus a non-editable DOM node on its own.
    if (!editor.isEditable) editor.view.dom.focus({ preventScroll: true });
    editor.view.focus();
  }, [editor]);

  const dismissLineJump = useCallback(() => {
    flushSync(() => closeLineJump());
    focusDocumentBody();
  }, [closeLineJump, focusDocumentBody]);

  const openLineJump = useCallback(() => {
    if (!documentActive || !editor || editor.isDestroyed || !canJumpInDocument(editor.view.dom)) return;
    if (lineJumpOpen) { dismissLineJump(); return; }
    setToolAnchor(currentEditorCommandAnchor() ?? null);
    const position = readonly ? activeLinePluginKey.getState(editor.state)?.readingBlockPosition ?? editor.state.selection.from : editor.state.selection.from;
    const currentLine = documentBlockOrdinal(editor.state.doc, position);
    closeEditorFind();
    setOutlineOpen(false);
    setLineJumpValue(String(currentLine));
    setLineJumpError(null);
    setLineJumpOpen(true);
    requestAnimationFrame(() => {
      lineJumpInputRef.current?.focus({ preventScroll: true });
      lineJumpInputRef.current?.select();
    });
  }, [closeEditorFind, dismissLineJump, documentActive, lineJumpOpen, editor, setOutlineOpen, readonly, setLineJumpOpen]);

  const submitLineJump = useCallback(() => {
    if (!documentActive || !editor || editor.isDestroyed || !canJumpInDocument(editor.view.dom)) { closeLineJump(); return; }
    const target = resolveDocumentBlockJump(editor.state.doc, lineJumpInputRef.current?.value ?? lineJumpValue);
    if (target.position === undefined) { setLineJumpError(target.error); lineJumpInputRef.current?.select(); return; }
    const blockPos = target.position;
    const resolved = editor.state.doc.resolve(
      Math.min(blockPos + 1, editor.state.doc.content.size),
    );
    expandHeadingFoldsAt(editor, resolved.pos);
    const selection = TextSelection.near(resolved, 1);
    editor.view.dispatch(editor.state.tr.setSelection(selection).setMeta("navigation-jump", true));
    // Synchronize the browser caret with the model when leaving the input.
    // Native DOM focus alone may restore the old caret during selectionchange.
    focusDocumentBody();
    closeLineJump();

    requestAnimationFrame(() => {
      const root = scrollRef.current;
      if (!root || editor.isDestroyed) return;
      const rootRect = root.getBoundingClientRect();
      const stickyBottom = root.querySelector<HTMLElement>(".note-editor-sticky")
        ?.getBoundingClientRect().bottom ?? rootRect.top;
      const visibleTop = Math.max(rootRect.top, Math.min(stickyBottom, rootRect.bottom));
      const coords = editor.view.coordsAtPos(selection.from);
      root.scrollTo({
        top: Math.max(0, root.scrollTop + coords.top - visibleTop - 12),
        behavior: "smooth",
      });
    });
  }, [closeLineJump, documentActive, editor, focusDocumentBody, lineJumpValue]);

  const openEditorFind = useCallback(() => {
    if (!editor || editor.isDestroyed) return;
    const { from, to } = editor.state.selection;
    const selected = from === to ? "" : editor.state.doc.textBetween(from, to, " ").trim();
    flushSync(() => {
      setToolAnchor(currentEditorCommandAnchor() ?? null);
      closeLineJump();
      if (selected && !selected.includes("\n")) setEditorFindQuery(selected);
      setEditorFindOpen(true);
    });
    editorFindInputRef.current?.focus({ preventScroll: true });
    editorFindInputRef.current?.select();
  }, [closeLineJump, editor, setEditorFindOpen, setEditorFindQuery]);

  const openEditorReplace = useCallback(() => {
    if (readonly || !editor?.isEditable) return;
    openEditorFind();
    setEditorReplaceOpen(true);
    setEditorReplaceMessage("");
  }, [editor, readonly, openEditorFind]);
  const findCommand = {
    run: openEditorFind,
    toggle: editorFindOpen ? closeEditorFind : openEditorFind,
    checked: editorFindOpen,
  };
  const jumpCommand = { run: openLineJump, checked: lineJumpOpen };

  const replaceEditorText = (all: boolean) => {
    if (readonly || !editor?.isEditable || editor.isDestroyed || !editorFindQuery) return;
    if (editorFindError) return;
    try {
      const matches = findSearchMatches(editor.state.doc, editorFindQuery, true, editorFindCaseSensitive, editorFindOptions);
      const index = activeSearchMatch >= 0 && activeSearchMatch < matches.length ? activeSearchMatch
        : searchMatchIndexFromPosition(matches, editorFindOriginRef.current, 1);
      const { transaction, count, nextPosition } = createReplacementTransaction(editor.state, editorFindQuery, editorReplaceValue, all ? undefined : index, editorFindCaseSensitive, editorFindOptions);
      if (count) editor.view.dispatch(transaction);
      const remaining = findSearchMatches(editor.state.doc, editorFindQuery, true, editorFindCaseSensitive, editorFindOptions);
      searchMatchesRef.current = remaining;
      setSearchMatches(remaining);
      setActiveSearchMatch(-1);
      setSearchHighlights(editor, remaining, -1);
      editorFindOriginRef.current = nextPosition;
      setEditorReplaceMessage(count ? `已替换 ${count} 处，可撤销` : "没有需要替换的内容");
      if (!all && remaining.length) {
        revealSearchMatch(searchMatchIndexFromPosition(remaining, nextPosition, 1), remaining, false);
      }
      editorReplaceInputRef.current?.focus({ preventScroll: true });
    } catch { setEditorFindMatchError("正则匹配超出执行限制，请简化表达式。"); }
  };

  const navigateEditorFind = useCallback((direction: number) => {
    const matches = searchMatchesRef.current;
    if (!matches.length) return;
    const requestedIndex = activeSearchMatch < 0
      ? searchMatchIndexFromPosition(matches, editorFindOriginRef.current, direction)
      : activeSearchMatch + direction;
    revealSearchMatch(requestedIndex, matches, false);
    editorFindInputRef.current?.focus({ preventScroll: true });
  }, [activeSearchMatch, revealSearchMatch]);

  const outlineNavigationFrame = useRef<number | undefined>(undefined);
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const cancelOutlineScroll = () => {
      if (outlineNavigationFrame.current !== undefined) cancelAnimationFrame(outlineNavigationFrame.current);
      outlineNavigationFrame.current = undefined;
      // A later history/anchor jump must cancel a queued outline position.
      root.scrollTo({ top: root.scrollTop, left: root.scrollLeft, behavior: "auto" });
    };
    root.addEventListener(EDITOR_NAVIGATION_EVENT, cancelOutlineScroll);
    return () => {
      root.removeEventListener(EDITOR_NAVIGATION_EVENT, cancelOutlineScroll);
      if (outlineNavigationFrame.current !== undefined) cancelAnimationFrame(outlineNavigationFrame.current);
      outlineNavigationFrame.current = undefined;
    };
  }, [editor, scrollRef]);

  const jumpToOutlineHeading = useCallback((item: DocumentOutlineItem) => {
    if (!editor || editor.isDestroyed) return;
    allHeadingFoldRoundTripRef.current = null;
    const position = Math.min(item.pos + 1, editor.state.doc.content.size);
    scrollRef.current?.dispatchEvent(new Event(EDITOR_NAVIGATION_EVENT));
    expandHeadingFoldsAt(editor, item.pos);
    setNavigationSelection(editor, position);
    editor.view.focus();
    setOutlineOpen(false);
    outlineNavigationFrame.current = requestAnimationFrame(() => {
      outlineNavigationFrame.current = undefined;
      const root = scrollRef.current;
      if (!root || editor.isDestroyed) return;
      const rootRect = root.getBoundingClientRect();
      const stickyBottom = root.querySelector<HTMLElement>(".note-editor-sticky")
        ?.getBoundingClientRect().bottom ?? rootRect.top;
      const coords = editor.view.coordsAtPos(position);
      const nextTop = root.scrollTop + coords.top - Math.max(rootRect.top, stickyBottom) - 12;
      // Immediate outline positioning avoids a prior WebKit smooth-scroll
      // animation overriding a subsequent history restore.
      root.scrollTo({ top: Math.max(0, nextTop), behavior: "instant" });
    });
  }, [editor, scrollRef, setOutlineOpen]);
  const bindHeadingNavigation = workspaceHost?.bindHeadingNavigation;
  useEffect(() => {
    if (!editor || !bindHeadingNavigation) return;
    bindHeadingNavigation(fragment => {
      const item = resolveHeadingFragment(fragment, [], editor.state.doc);
      if (item) jumpToOutlineHeading(item);
      return Boolean(item);
    });
    return () => bindHeadingNavigation(null);
  }, [editor, bindHeadingNavigation, jumpToOutlineHeading]);
  const tocContext = useMemo(() => ({ items: documentOutline, navigate: jumpToOutlineHeading }), [documentOutline, jumpToOutlineHeading]);

  // The window command dispatcher opens tools. Their dismissal remains tied
  // to the active editor, including when a floating panel leaves focus on body.
  useEffect(() => {
    if (!editor || !documentActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (!blockEditContextRef.current.active || editor.view.dom.closest("[inert], [hidden]")) return;
      // The find panel is a floating surface inside the editor, but pointer
      // clicks on its padding/header may leave focus on the page body. Handle
      // Escape before editor inertness and focus-target checks so dismissal
      // does not depend on which child was last clicked.
      if (editorFindOpen) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeEditorFind();
        focusDocumentBody();
        return;
      }
      if (event.target instanceof Element && event.target.closest(".settings-overlay, .block-workspace")) return;
      // The visible reading library owns Cmd/Ctrl+F even when focus remains
      // on the editor or its workspace trigger beneath a hover sidebar.
      if (document.querySelector<HTMLElement>(".reading-library-page")?.getClientRects().length) return;
      // The adjacent PDF reader owns search and Escape while it has focus.
      if (event.target instanceof Element && event.target.closest(".pdf-reader:not(.epub-reader)")) return;
      if (lineJumpOpen) {
        event.preventDefault();
        event.stopPropagation();
        dismissLineJump();
        return;
      }
      if (wikiOpen && editor.view.dom.contains(event.target as Node)) {
        event.preventDefault();
        event.stopPropagation();
        wikiDismissedStartRef.current = wikiStartRef.current;
        wikiStartRef.current = null;
        wikiRequestRef.current++;
        setWikiOpen(false);
      }
    };
    const onWindowHidden = () => {
      closeEditorFind();
      closeLineJump();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") onWindowHidden();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("nine-rings:main-window-hide", onWindowHidden);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("nine-rings:main-window-hide", onWindowHidden);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [closeEditorFind, closeLineJump, dismissLineJump, documentActive, editor, editorFindOpen, focusDocumentBody, lineJumpOpen, wikiOpen]);

  useEffect(() => {
    if (!editor || !editorFindOpen) return;
    const refresh = () => {
      const result = evaluateDocumentFind(editor.state.doc, editorFindQuery, { wholeWord: editorFindWholeWord, regex: editorFindRegex, caseSensitive: editorFindCaseSensitive }, { ready: regexEngine.ready, error: regexEngine.error }, editorReplaceOpen);
      const matches = result.matches;
      setEditorFindMatchError(result.error);
      editorFindOriginRef.current = editor.state.selection.from;
      searchMatchesRef.current = matches;
      setSearchMatches(matches);
      setActiveSearchMatch(-1);
      setSearchHighlights(editor, matches, -1);
      setEditorReplaceMessage("");
    };
    refresh();
    editor.on("update", refresh);
    return () => { editor.off("update", refresh); };
  }, [editor, editorFindOpen, editorFindQuery, editorReplaceOpen, editorFindCaseSensitive, editorFindWholeWord, editorFindRegex, regexEngine.ready, regexEngine.error, setActiveSearchMatch]);

  // 接收搜索列表传来的一次性定位请求。优先匹配完整短语；FTS 的
  // 多词 AND 查询若没有连续短语，则回退到各个词的命中位置。
  useEffect(() => {
    if (!editor || !searchTarget || searchTarget.noteId !== noteId) return;
    if (searchTarget.options?.regex && !regexEngine.ready) return;
    if (searchTarget.headingFragment) {
      const target = resolveHeadingFragment(searchTarget.headingFragment, [], editor.state.doc);
      if (target) jumpToOutlineHeading(target);
      else setCopyBlockNotice(`找不到标题或锚点“${searchTarget.headingFragment}”`);
      onSearchTargetConsumed?.(searchTarget.requestId);
      return;
    }
    if (searchTarget.referenceId) {
      const anchor = referenceAnchorPluginKey.getState(editor.state)?.anchors.find(item => item.id === searchTarget.referenceId && !item.deleted);
      if (anchor) requestAnimationFrame(() => {
        if (editor.isDestroyed) return;
        const resolved = editor.state.doc.resolve(anchor.from);
        const expand = (position: number) => {
          const node = editor.state.doc.nodeAt(position);
          const host = editor.view.nodeDOM(position);
          if (!(host instanceof HTMLElement)) return;
          if (node?.type.name === "htmlDetails") {
            const details = host instanceof HTMLDetailsElement ? host : host.querySelector("details");
            if (details && !details.open) details.querySelector<HTMLElement>(":scope > summary")?.click();
          } else if (node?.type.name === "codeBlock") host.querySelector<HTMLButtonElement>('button[aria-label="展开代码块"],button[aria-label="展开流程块"]')?.click();
          else if (node?.type.name === "blockquote") host.querySelector<HTMLButtonElement>('button[aria-label="展开引用块"]')?.click();
        };
        expand(anchor.from);
        for (let depth = 1; depth <= resolved.depth; depth++) expand(resolved.before(depth));
        jumpToBookmark({ id: anchor.id, position: TextSelection.near(editor.state.doc.resolve(anchor.from)).from, preview: anchor.preview, createdAt: "" });
        if (anchor.kind === "range") setNavigationSelection(editor, { from: anchor.from, to: anchor.to });
      });
      else setCopyBlockNotice("引用目标已删除或不存在");
      onSearchTargetConsumed?.(searchTarget.requestId);
      return;
    }
    if (searchTarget.bookmarkId) {
      const bookmark = bookmarksRef.current.find(item => item.id === searchTarget.bookmarkId);
      if (bookmark) requestAnimationFrame(() => { if (!editor.isDestroyed) jumpToBookmark(bookmark); });
      onSearchTargetConsumed?.(searchTarget.requestId);
      return;
    }
    let matches: SearchMatch[] = [];
    try { matches = findSearchMatches(editor.state.doc, searchTarget.query, false, searchTarget.options?.caseSensitive, searchTarget.options); }
    catch { setEditorFindMatchError("正则匹配超出执行限制，请简化表达式。"); }
    if (matches.length === 0) {
      const terms = Array.from(new Set(searchTarget.query.trim().split(/\s+/).filter(Boolean)));
      if (terms.length > 1 && !searchTarget.options?.regex) {
        matches = terms
          .flatMap((term) => findSearchMatches(editor.state.doc, term, false, searchTarget.options?.caseSensitive, searchTarget.options))
          .sort((a, b) => a.from - b.from || a.to - b.to)
          .filter((match, index, all) => index === 0 || match.from !== all[index - 1].from || match.to !== all[index - 1].to);
      }
    }

    searchMatchesRef.current = matches;
    setSearchMatches(matches);
    setActiveSearchMatch(0);

    if (matches.length > 0) {
      revealSearchMatch(0, matches);
    } else {
      setSearchHighlights(editor, [], 0);
      const input = titleInputRef.current;
      const titleText = title ?? "";
      const titleMatch = findTextMatches(titleText, searchTarget.query, searchTarget.options)[0]
        ?? (!searchTarget.options?.regex ? searchTarget.query.trim().split(/\s+/).flatMap(term => findTextMatches(titleText, term, searchTarget.options))[0] : undefined);
      const index = titleMatch?.from ?? -1;
      const length = titleMatch ? titleMatch.to - titleMatch.from : 0;
      if (input && index >= 0) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(index, index + length);
        scrollRef.current?.scrollTo({ top: 0 });
      }
    }
    onSearchTargetConsumed?.(searchTarget.requestId);
  }, [editor, jumpToBookmark, jumpToOutlineHeading, noteId, onSearchTargetConsumed, revealSearchMatch, searchTarget, title, regexEngine.ready, setActiveSearchMatch]);

  // 宽度变化会让软换行重排。编辑且光标可见时锚定光标；布局按钮暂时
  // 获得焦点时延续该锚点。只读或光标移出视口后改用顶部第一个可见块。
  useEffect(() => {
    if (!editor || !documentActive) return;
    const root = scrollRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;

    let frame = 0;
    let restoreFrame = 0;
    let followupRestoreFrame = 0;
    let smallRestoreFrame = 0;
    let scrollCaptureTimer = 0;
    let scrollGestureActive = false;
    let adjusting = false;
    let preserveResizeAnchor = false;
    let restoredScrollTop = root.scrollTop;
    let lastObservedWidth = root.clientWidth;
    let lastObservedHeight = root.clientHeight;
    let lastWindowWidth = window.innerWidth;
    let lastWindowHeight = window.innerHeight;
    let windowHidden = document.visibilityState === "hidden";
    let resumeRequested = false;
    const isMobileViewport = () => window.matchMedia(MOBILE_VIEWPORT_QUERY).matches;
    let anchor: {
      kind: "caret" | "block" | "text";
      pos: number;
      viewportTop: number;
      viewportHeight: number;
      relativeRatio: number;
      width: number;
      blockElement?: HTMLElement;
    } | null = null;

    const blockPosition = (element: HTMLElement) => {
      const domPosition = editor.view.posAtDOM(element, 0, -1);
      const position = Math.max(0, Math.min(domPosition, editor.state.doc.content.size));
      const $position = editor.state.doc.resolve(position);
      return $position.depth >= 1 ? $position.before(1) : position;
    };

    const capture = () => {
      frame = 0;
      // Explicit local folding owns its anchor; capturing the retained caret
      // mid-fold would let a later ResizeObserver pull the document upward.
      if (isReadingPositionRestoring(root)) { anchor = null; return; }
      if (adjusting || windowHidden || document.visibilityState === "hidden" || editor.isDestroyed || !root.isConnected || root.clientWidth === 0 || root.clientHeight === 0 || root.closest("[inert]")) return;
      if (preserveResizeAnchor && anchor) return;
      // Native reflow can emit scroll before ResizeObserver. Keep the last
      // valid anchor until the resize path has compensated that new geometry.
      if (!isMobileViewport() && anchor && (Math.abs(root.clientWidth - lastObservedWidth) >= 24 || Math.abs(root.clientHeight - lastObservedHeight) >= 24)) return;
      // Navigation invalidates the old anchor synchronously, but geometry reads
      // belong to this coalesced frame. Reading clientWidth in selectionUpdate
      // forces layout of newly pasted content before the transaction returns.
      if (!anchor) lastObservedWidth = root.clientWidth;
      const viewport = editorReadingViewport(root);
      const pos = Math.min(editor.state.selection.head, editor.state.doc.content.size);
      const coords = editor.view.coordsAtPos(pos);
      const selection = root.ownerDocument.getSelection();
      const activeElement = root.ownerDocument.activeElement;
      const editingElsewhere = activeElement instanceof HTMLElement
        && !editor.view.dom.contains(activeElement)
        && (activeElement.matches("input, textarea, select") || activeElement.isContentEditable);
      // 点击侧栏/布局按钮会 blur，但正文的 DOM 选区仍属于刚才的编辑位置。
      // 若因此换成段落锚点，下一次变宽时段落间软换行的变化会推走光标。
      // 只延续已有的光标锚点，避免在阅读滚动后重新追踪留在远处的旧选区。
      const retainedCaret = anchor?.kind === "caret"
        && anchor.pos === pos
        && !editingElsewhere
        && selection?.anchorNode && editor.view.dom.contains(selection.anchorNode)
        && selection.focusNode && editor.view.dom.contains(selection.focusNode);
      const caretVisible = editor.state.selection.empty && !readonlyRef.current
        && (editor.isFocused || retainedCaret)
        && coords.bottom >= viewport.top
        && coords.top <= viewport.bottom;
      if (caretVisible) {
        anchor = {
          kind: "caret",
          pos,
          viewportTop: coords.top,
          viewportHeight: viewport.height,
          relativeRatio: (coords.top - viewport.top) / viewport.height,
          width: root.clientWidth,
        };
        return;
      }

      // posAtCoords 直接利用 ProseMirror 的文档映射定位视口顶部块。旧实现
      // 从第一个 DOM 块开始逐个读取 rect，滚到长文档后部时每帧接近 O(N)。
      const editorRect = editor.view.dom.getBoundingClientRect();
      const probeX = Math.min(editorRect.right - 1, Math.max(editorRect.left + 1, editorRect.left + 48));
      let block: HTMLElement | null = null;
      let textPosition: number | null = null;
      let readingTextBlock: HTMLElement | null = null;
      for (const offset of [1, 8, 24, 48]) {
        const coords = { left: probeX, top: Math.min(viewport.bottom - 1, viewport.top + offset) };
        const mapped = editor.view.posAtCoords(coords)?.pos;
        if (mapped === undefined) continue;
        const $mapped = editor.state.doc.resolve(Math.max(0, Math.min(mapped, editor.state.doc.content.size)));
        const blockPos = $mapped.depth >= 1 ? $mapped.before(1) : mapped;
        const candidate = editor.view.nodeDOM(blockPos);
        if (!(candidate instanceof HTMLElement)) continue;
        const rect = candidate.getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > viewport.top + 0.5 && rect.top < viewport.bottom) {
          block = candidate;
          if ($mapped.parent.isTextblock) {
            const mappedCoords = editor.view.coordsAtPos(mapped);
            if (mappedCoords.bottom > viewport.top && mappedCoords.top < viewport.bottom) {
              textPosition = mapped;
              const textDom = editor.view.nodeDOM($mapped.before($mapped.depth));
              if (textDom instanceof HTMLElement) readingTextBlock = textDom;
            }
          }
          break;
        }
      }
      if (!block) {
        anchor = null;
        return;
      }
      if (textPosition !== null) {
        // Hit-testing can select a later character in the same wrapped line.
        // Anchor its first visible character, so widening that line cannot
        // move the saved character onto an earlier row.
        const texts = document.createTreeWalker(readingTextBlock ?? block, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = texts.nextNode())) {
          if (!(node instanceof Text) || !node.textContent?.trim() || node.parentElement?.closest("button, .code-block-toolbar, .blockquote-toolbar, .code-line-number")) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const rect = range.getBoundingClientRect();
          if (!rect.height || rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
          let low = 0, high = node.length - 1;
          while (low < high) {
            const mid = (low + high) >>> 1;
            range.setStart(node, mid); range.setEnd(node, mid + 1);
            if (range.getBoundingClientRect().bottom <= viewport.top) low = mid + 1;
            else high = mid;
          }
          textPosition = editor.view.posAtDOM(node, low);
          break;
        }
      }
      const blockRect = block.getBoundingClientRect();
      anchor = {
        kind: textPosition === null ? "block" : "text",
        pos: textPosition ?? blockPosition(block),
        viewportTop: (textPosition === null ? blockRect.top : editor.view.coordsAtPos(textPosition).top) - viewport.top,
        viewportHeight: viewport.height,
        relativeRatio: 0,
        width: root.clientWidth,
        blockElement: block,
      };
    };
    const scheduleCapture = () => {
      if (!frame) frame = requestAnimationFrame(capture);
    };
    const cancelSettledScrollCapture = () => {
      if (!scrollCaptureTimer) return;
      window.clearTimeout(scrollCaptureTimer);
      scrollCaptureTimer = 0;
    };
    const captureAfterScrollSettles = () => {
      if (adjusting || windowHidden || root.clientWidth === 0 || root.clientHeight === 0) return;
      // Native scrollbars and programmatic reading navigation may not emit
      // wheel/pointer events. A new scroll at settled geometry supersedes the
      // saved resize anchor; delayed events from our own restore keep it.
      if (preserveResizeAnchor && Math.abs(root.scrollTop - restoredScrollTop) > 2
        && Math.abs(root.clientWidth - lastObservedWidth) < 0.5
        && Math.abs(root.clientHeight - lastObservedHeight) < 0.5) preserveResizeAnchor = false;
      // 每段连续滚动只在开始时取一次锚点，确保用户刚停下便旋转屏幕时
      // 仍有较新的位置；后续滚动帧只重置静止定时器，不再做布局读取。
      if (!scrollGestureActive) {
        scrollGestureActive = true;
        scheduleCapture();
      }
      cancelSettledScrollCapture();
      // 位置锚点只用于将来的宽度/方向变化，不需要跟随滚动逐帧更新。
      // posAtCoords/coordsAtPos 都可能触发布局与命中测试；把它们留到
      // 滚动静止后，避免阻塞 WebKit 分块绘制。
      scrollCaptureTimer = window.setTimeout(() => {
        scrollCaptureTimer = 0;
        scrollGestureActive = false;
        scheduleCapture();
      }, 140);
    };

    const restoreAnchor = (previous: NonNullable<typeof anchor>) => {
      if (editor.isDestroyed || !root.isConnected) return;
      const viewport = editorReadingViewport(root);
      const pos = Math.min(previous.pos, editor.state.doc.content.size);
      if (previous.kind === "block") {
        const block = previous.blockElement?.isConnected
          ? previous.blockElement
          : editor.view.nodeDOM(pos);
        if (!(block instanceof HTMLElement)) return;
        const targetTop = viewport.top + previous.viewportTop;
        root.scrollTop += block.getBoundingClientRect().top - targetTop;
        return;
      }
      const nextTop = editor.view.coordsAtPos(pos).top;
      if (previous.kind === "text") {
        root.scrollTop += nextTop - viewport.top - previous.viewportTop;
        return;
      }
      const heightChanged = Math.abs(viewport.height - previous.viewportHeight) > 24;
      const unclampedTarget = heightChanged
        ? viewport.top + previous.relativeRatio * viewport.height
        : previous.viewportTop;
      const targetTop = Math.min(
        viewport.bottom - 32,
        Math.max(viewport.top + 16, unclampedTarget),
      );
      root.scrollTop += nextTop - targetTop;
    };

    const clearSettleTimers = () => {
      cancelSettledScrollCapture();
      scrollGestureActive = false;
      if (restoreFrame) cancelAnimationFrame(restoreFrame);
      restoreFrame = 0;
      if (followupRestoreFrame) cancelAnimationFrame(followupRestoreFrame);
      followupRestoreFrame = 0;
      if (smallRestoreFrame) cancelAnimationFrame(smallRestoreFrame);
      smallRestoreFrame = 0;
    };

    const stabilizeWidthChange = (force = false) => {
      const nextWidth = root.clientWidth;
      const nextHeight = root.clientHeight;
      if (windowHidden || document.visibilityState === "hidden" || nextWidth === 0 || nextHeight === 0 || root.closest("[inert]")) return false;
      // iOS/WKWebView changes a nested scroller's width by fractional pixels
      // while opening or dismissing the keyboard. That is not a document
      // reflow to compensate: restoring this anchor can pull a reader back to
      // the previous caret. Mobile browsers maintain their own viewport on
      // keyboard and rotation changes, so this desktop-only compensation must
      // never run there.
      if (isMobileViewport()) {
        lastObservedWidth = nextWidth;
        return false;
      }
      if ((!force && Math.abs(nextWidth - lastObservedWidth) < 24 && Math.abs(nextHeight - lastObservedHeight) < 24) || !anchor) return false;
      lastObservedHeight = nextHeight;
      if (Math.abs(nextWidth - lastObservedWidth) >= 24) lastObservedWidth = nextWidth;
      const previous = anchor;
      adjusting = true;
      clearSettleTimers();
      restoreFrame = requestAnimationFrame(() => {
        restoreFrame = 0;
        restoreAnchor(previous);
        // 第一帧完成宽度重排，第二帧吸收 WebKit 的滚动夹取。之后只响应
        // 真正的 ResizeObserver/visualViewport 事件，不再延迟拉动页面。
        followupRestoreFrame = requestAnimationFrame(() => {
          followupRestoreFrame = 0;
          restoreAnchor(previous);
          adjusting = false;
          restoredScrollTop = root.scrollTop;
          preserveResizeAnchor = true;
          anchor = { ...previous, width: root.clientWidth, viewportHeight: editorReadingViewport(root).height,
            viewportTop: previous.kind === "caret" ? editor.view.coordsAtPos(previous.pos).top : previous.viewportTop };
          scheduleCapture();
        });
      });
      return true;
    };

    const observer = new ResizeObserver((entries) => {
      if (windowHidden && resumeRequested && document.visibilityState !== "hidden" && root.clientWidth > 0 && root.clientHeight > 0) onWindowShown();
      if (windowHidden || document.visibilityState === "hidden" || root.clientWidth === 0 || root.clientHeight === 0 || root.closest("[inert]")) return;
      if (isReadingPositionRestoring(root)) {
        preserveResizeAnchor = false;
        clearSettleTimers();
        adjusting = false;
        anchor = null;
        scheduleCapture();
        return;
      }
      if (isMobileViewport()) {
        // The window resize path above owns actual rotation. A mobile
        // ResizeObserver notification is normally keyboard/safe-area chrome,
        // which must never restore an old caret or reading anchor.
        lastObservedWidth = root.clientWidth;
        scheduleCapture();
        return;
      }
      if (stabilizeWidthChange() || adjusting) return;
      const nextWidth = root.clientWidth;
      const contentResized = entries.some(entry => entry.target === editor.view.dom);
      // Intrinsic image/diagram height changes need the same anchor correction.
      // Never fight an active scroll gesture or an IME composition.
      if (!anchor || scrollGestureActive || editor.view.composing
        || (Math.abs(nextWidth - anchor.width) < 0.5 && !contentResized)) {
        scheduleCapture();
        return;
      }
      const previous = anchor;
      if (smallRestoreFrame) cancelAnimationFrame(smallRestoreFrame);
      smallRestoreFrame = requestAnimationFrame(() => {
        smallRestoreFrame = 0;
        if (editor.isDestroyed || !root.isConnected || isReadingPositionRestoring(root)) return;
        adjusting = true;
        restoreAnchor(previous);
        restoredScrollTop = root.scrollTop;
        adjusting = false;
        scheduleCapture();
      });
    });

    const onWindowResize = () => {
      if (windowHidden || document.visibilityState === "hidden" || root.clientWidth === 0 || root.clientHeight === 0) return;
      const windowWidthChanged = Math.abs(window.innerWidth - lastWindowWidth) >= 24 || Math.abs(window.innerHeight - lastWindowHeight) >= 24;
      lastWindowWidth = window.innerWidth;
      lastWindowHeight = window.innerHeight;
      if (isMobileViewport()) {
        lastObservedWidth = root.clientWidth;
        clearSettleTimers();
        scheduleCapture();
        return;
      }
      if (!stabilizeWidthChange(windowWidthChanged)) scheduleCapture();
    };

    const captureBeforeFullscreen = () => {
      // setFullscreen 之后 macOS 会立即进入异步 Space 动画。必须在第一
      // 次 resize 之前同步保存锚点，不能等待滚动静止计时器。
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      capture();
    };
    const onWindowHidden = () => {
      captureBeforeFullscreen();
      windowHidden = true;
      resumeRequested = false;
      clearSettleTimers();
      adjusting = false;
    };
    const onWindowShown = () => {
      if (!windowHidden || document.visibilityState === "hidden") return;
      resumeRequested = true;
      if (!root.clientWidth || !root.clientHeight) return;
      windowHidden = false;
      resumeRequested = false;
      lastWindowWidth = window.innerWidth;
      lastWindowHeight = window.innerHeight;
      if (!stabilizeWidthChange(true)) scheduleCapture();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") onWindowHidden();
      else onWindowShown();
    };

    const userNavigation = () => {
      if (windowHidden) return;
      preserveResizeAnchor = false;
      // A pending layout restore belongs to the old caret. Never apply it after
      // the user clicks, drags, wheels or explicitly moves to a new selection.
      clearSettleTimers();
      adjusting = false;
      anchor = null;
      scheduleCapture();
    };
    const explicitFoldAnchor = (event: Event) => {
      const detail = (event as CustomEvent<{ element: HTMLElement; top: number }>).detail;
      if (!detail?.element.isConnected || !root.contains(detail.element)) return;
      clearSettleTimers();
      adjusting = false;
      preserveResizeAnchor = true;
      anchor = { kind: "block", pos: blockPosition(detail.element),
        viewportTop: detail.top - editorReadingViewport(root).top,
        viewportHeight: editorReadingViewport(root).height, relativeRatio: 0,
        width: root.clientWidth, blockElement: detail.element };
    };
    const wheelNavigation = () => {
      preserveResizeAnchor = false;
      // Ordinary continuous scrolling keeps the existing throttled capture.
      if (adjusting || restoreFrame || followupRestoreFrame || smallRestoreFrame) userNavigation();
    };
    const keyboardNavigation = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) userNavigation();
    };
    editor.on("selectionUpdate", userNavigation);
    editor.on("focus", scheduleCapture);
    root.addEventListener(EDITOR_NAVIGATION_EVENT, userNavigation);
    root.addEventListener(READING_POSITION_ANCHOR_EVENT, explicitFoldAnchor);
    root.addEventListener("pointerdown", userNavigation, { passive: true });
    root.addEventListener("wheel", wheelNavigation, { passive: true });
    root.addEventListener("touchstart", userNavigation, { passive: true });
    root.addEventListener("keydown", keyboardNavigation);
    root.addEventListener("scroll", captureAfterScrollSettles, { passive: true });
    window.addEventListener("resize", onWindowResize);
    window.addEventListener(FULLSCREEN_WILL_CHANGE_EVENT, captureBeforeFullscreen);
    window.addEventListener("nine-rings:main-window-hide", onWindowHidden);
    window.addEventListener("nine-rings:main-window-show", onWindowShown);
    window.addEventListener("focus", onWindowShown);
    document.addEventListener("visibilitychange", onVisibilityChange);
    observer.observe(root);
    observer.observe(editor.view.dom);
    scheduleCapture();
    return () => {
      editor.off("selectionUpdate", userNavigation);
      editor.off("focus", scheduleCapture);
      root.removeEventListener(EDITOR_NAVIGATION_EVENT, userNavigation);
      root.removeEventListener(READING_POSITION_ANCHOR_EVENT, explicitFoldAnchor);
      root.removeEventListener("pointerdown", userNavigation);
      root.removeEventListener("wheel", wheelNavigation);
      root.removeEventListener("touchstart", userNavigation);
      root.removeEventListener("keydown", keyboardNavigation);
      root.removeEventListener("scroll", captureAfterScrollSettles);
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener(FULLSCREEN_WILL_CHANGE_EVENT, captureBeforeFullscreen);
      window.removeEventListener("nine-rings:main-window-hide", onWindowHidden);
      window.removeEventListener("nine-rings:main-window-show", onWindowShown);
      window.removeEventListener("focus", onWindowShown);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      observer.disconnect();
      clearSettleTimers();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [editor, documentActive]);

  // 打开标题下拉时自动检测是否存在 H6（切换至页 1）
  useEffect(() => {
    if (!headingOpen || !editor) return;
    try {
      const json = editor.getJSON();
      const scan = (node: ReturnType<Editor["getJSON"]>): boolean => {
        if (node.type === 'heading' && node.attrs?.level > 5) return true;
        if (Array.isArray(node.content)) return node.content.some(scan);
        return false;
      };
      if (scan(json)) setHeadingPage(1);
    } catch { /* ignore */ }
  }, [headingOpen, editor, setHeadingPage]);

  // ── 滚动位置记忆（localStorage 持久化，跨刷新保持）──
  useEffect(() => {
    if (!selectAllOnOpen || !editor) return;
    // React NodeViews and renderer handoff finish mounting after the editor is
    // created; selecting earlier can leave the native DOM selection empty.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (editor.isDestroyed) return;
        if (!editor.isEditable) editor.view.dom.focus({ preventScroll: true });
        editor.commands.selectAll();
        editor.view.focus();
        // A readonly view without an existing native selection is not treated
        // as selection owner by ProseMirror; establish the DOM range explicitly.
        if (!editor.isEditable) {
          const range = document.createRange();
          range.selectNodeContents(editor.view.dom);
          const selection = document.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, selectAllOnOpen, setOutlineOpen]);

  const rendererHandoffRef = useRef<ReturnType<typeof takeReadingAnchor>>();
  const rendererHandoffNoteRef = useRef(noteId);
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || !scrollRef.current) return;
    const root = scrollRef.current;
    // Keep the one-shot handoff through StrictMode's effect replay. Otherwise
    // the replay consumes nothing and persistent scroll restoration wins.
    if (rendererHandoffNoteRef.current !== noteId) rendererHandoffRef.current = undefined;
    rendererHandoffNoteRef.current = noteId;
    const anchor = takeReadingAnchor(noteId) ?? rendererHandoffRef.current;
    rendererHandoffRef.current = anchor;
    if (anchor) {
      const doc = editor.state.doc;
      const position = Math.max(0, Math.min(doc.content.size, anchor.position));
      expandHeadingFoldsAt(editor, position);
      const near = position === doc.content.size ? doc.childBefore(position) : doc.childAfter(position);
      const node = editor.view.nodeDOM(position) ?? editor.view.nodeDOM(near.offset);
      if (node instanceof HTMLElement) root.scrollTop += node.getBoundingClientRect().top - editorReadingViewport(root).top + anchor.offset;
    }
    return () => {
      if (!readonlyRenderingEnabled() || editor.isDestroyed || !root.isConnected) return;
      const visibleAnchor = captureEditorViewportAnchor(editor, root);
      if (visibleAnchor) {
        handoffReadingAnchor(noteId, { position: visibleAnchor.position, offset: -visibleAnchor.offsetTop });
        return;
      }
      const top = editorReadingViewport(root).top;
      let found = false;
      editor.state.doc.forEach((_node, position) => {
        if (found) return;
        const child = editor.view.nodeDOM(position);
        if (!(child instanceof HTMLElement)) return;
        const rect = child.getBoundingClientRect();
        if (rect.height <= 0 || rect.bottom <= top) return;
        // A NodeView's outer DOM offset is not necessarily pos + 1. Reuse
        // model positions instead of guessing by subtracting one.
        handoffReadingAnchor(noteId, { position, offset: top - rect.top });
        found = true;
      });
    };
  }, [editor, noteId]);

  useLayoutEffect(() => {
    if (!editor) return;
    const saved = localStorage.getItem(`selectionPos:${noteId}`);
    if (!saved) return;
    try {
      const selection = JSON.parse(saved) as { from?: number; to?: number };
      const maximum = editor.state.doc.content.size;
      const from = Math.min(maximum, Math.max(1, Number(selection.from) || 1));
      const to = Math.min(maximum, Math.max(from, Number(selection.to) || from));
      editor.commands.setTextSelection({ from, to });
    } catch {
      localStorage.removeItem(`selectionPos:${noteId}`);
    }
  }, [editor, noteId]);

  useEditorScrollPersistence({ editor, noteId, sensitive, scrollRef, scrollPositionRef, rendererHandoffRef, showStatusBar: statusBar.visible, isMobileToolbarViewport });

  useEditorNavigation(editor, noteId, scrollRef, workspaceHost?.navigation !== false);

  const { chars, words } = documentStats;

  // ── Image: paste / drop ──

  /** 尝试从 URL 抓取页面标题（3s 超时，失败返回 null） */
  const fetchUrlTitle = async (url: string): Promise<string | null> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    try {
      const resp = await fetch(url, { signal: ctrl.signal });
      const html = await resp.text();
      const m = html.match(/<title[^>]*>([^<]+)<\/title>/i);
      return m ? m[1].trim().replace(/\s+/g, " ") : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };


  const dismissMarkdownPaste = useCallback(() => {
    markdownPasteRequestRef.current++;
    setMarkdownPasteStatus("");
    setMarkdownPasteFailure(null);
  }, []);

  const pasteMarkdown = useCallback(async (text: string, plainText = false) => {
    if (!editor || editor.isDestroyed || readonlyRef.current || !editor.isEditable) return;
    const request = ++markdownPasteRequestRef.current;
    const sourceDoc = editor.state.doc;
    const selection = editor.state.selection;
    const large = text.length >= 20_000 || text.split("\n", 501).length > 500;
    setMarkdownPasteText(null);
    setMarkdownPasteFailure(null);
    setMarkdownPasteStatus(large ? "正在粘贴 Markdown…" : "");
    let stage = plainText ? "准备纯文本" : "解析 Markdown";
    try {
      const parsed = plainText ? {
        content: text.replace(/\r\n?/g, "\n").split("\n").map(line => ({
          type: "paragraph", content: line ? [{ type: "text", text: line }] : [],
        })),
      } : large
        ? await markdownToProseMirrorAsync(text)
        : deltaToProseMirror(markdownFragmentToDelta(text));
      if (editor.isDestroyed || request !== markdownPasteRequestRef.current) return;
      // 后台解析期间可以继续使用界面，但不能把结果写入新的正文/选区。
      if (readonlyRef.current || !editor.isEditable || editor.state.doc !== sourceDoc
        || !editor.state.selection.eq(selection)) {
        setMarkdownPasteStatus("正文或光标位置已变化，请重新粘贴");
        return;
      }
      // TipTap 会把 nodeFromJSON 的异常吞成 false。先逐块校验，保留
      // 实际错误及块位置，并在校验全部通过之前不改动正文。
      const fragment = Fragment.fromArray(parsed.content.map((block, index) => {
        stage = `校验第 ${index + 1} 块（${block.type}）`;
        const node = editor.schema.nodeFromJSON(block);
        node.check();
        return node;
      }));
      stage = "插入正文";
      const chain = editor.chain().command(({ tr }) => { closeHistory(tr); return true; }).focus();
      const inserted = (plainText ? chain.command(({ tr }) => {
        // 与原生文本粘贴一致，让首尾段落接入原选区，避免额外生成空行。
        tr.replaceSelection(new Slice(fragment, 1, 1));
        return true;
      }) : chain.insertContentAt(
        { from: selection.from, to: selection.to }, fragment, { errorOnInvalidContent: true },
      )).run();
      if (!inserted || editor.state.doc === sourceDoc) throw new Error("编辑器未接受粘贴内容");
      editor.view.dispatch(closeHistory(editor.state.tr));
      setMarkdownPasteStatus(plainText ? "已按纯文本粘贴" : "");
      if (!plainText) setMarkdownPasteText(text);
    } catch (error) {
      if (editor.isDestroyed || request !== markdownPasteRequestRef.current) return;
      console.error("[MarkdownPaste]", error);
      const reason = error instanceof Error ? error.message : String(error);
      const details = `${stage}：${reason.slice(0, 600)}\n${text.split(/\r\n?|\n/).length} 行，${text.length} 字符；版本 ${__APP_VERSION__}`;
      setMarkdownPasteStatus(plainText ? "纯文本粘贴未完成" : "Markdown 粘贴未完成");
      // 若插入后的其他回调报错，不能重试并重复插入。只在原文档快照
      // 仍未变化时提供原文恢复操作；内容变化后点击也必须重新检查。
      setMarkdownPasteFailure({ text, doc: sourceDoc, selection, details });
    }
  }, [editor]);

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      // The outer capture listener also sees title and toolbar inputs. Leave
      // those to their native paste behavior, regardless of the body selection.
      if (!(e.target instanceof Node) || !editor?.view.dom.contains(e.target)) return;
      const target = e.target instanceof Element ? e.target : e.target.parentElement;
      // NodeView controls (for example the code description) live inside the
      // ProseMirror DOM, but still own their native input selection/clipboard.
      if (target?.closest("input, textarea, select")) return;
      if (readonlyRef.current || !editor?.isEditable) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const items = e.clipboardData?.items;
      if (!items || !editor) return;

      // The user explicitly chose a code block, so paste literal text before
      // considering URL enrichment or automatic Markdown conversion.
      const rawPlainText = e.clipboardData.getData("text/plain");
      if (rawPlainText && isSelectionInsideCodeBlock(editor)) {
        e.preventDefault();
        insertCodeBlockPlainText(editor, rawPlainText);
        return;
      }

      const rawHtml = e.clipboardData.getData("text/html")?.trim();
      // Let ProseMirror parse rich HTML in the current selection context and
      // run both transformPastedHTML and transformPasted (including edge trim).
      if (rawHtml && !shouldParseClipboardMarkdown(rawPlainText.trim(), rawHtml)) return;

      // ── URL 粘贴：自动抓标题 ──
      const plainText = rawPlainText.trim();
      if (plainText && /^https?:\/\/\S+$/.test(plainText)) {
        e.preventDefault();
        // 先插入 URL
        editor.chain().focus().insertContent(plainText).run();
        // 异步抓取标题
        fetchUrlTitle(plainText).then((title) => {
          if (readonlyRef.current || editor.isDestroyed || !editor.isEditable) return;
          if (!title) {
            // 抓取失败，把 URL 变成可点击链接
            const { from } = editor.state.selection;
            const pos = editor.state.doc.resolve(from);
            const textBefore = pos.parent?.textContent ?? "";
            const idx = textBefore.lastIndexOf(plainText);
            if (idx === -1) return;
            const start = pos.start() + idx;
            editor.chain()
              .setTextSelection({ from: start, to: start + plainText.length })
              .setLink({ href: plainText })
              .setTextSelection(start + plainText.length)
              .run();
            return;
          }
          // 找到刚插入的 URL 文本位置并替换为标题+链接
          const { from } = editor.state.selection;
          const pos = editor.state.doc.resolve(from);
          const textBefore = pos.parent?.textContent ?? "";
          const idx = textBefore.lastIndexOf(plainText);
          if (idx === -1) return;
          const start = pos.start() + idx;
          editor.chain()
            .setTextSelection({ from: start, to: start + plainText.length })
            .deleteSelection()
            .insertContent(title)
            .setLink({ href: plainText })
            .setTextSelection(start + title.length)
            .run();
        });
        return;
      }

      // 浏览器和聊天应用复制 Markdown 时通常会同时提供 text/html。
      // 仅源码包装按 Markdown 解析；真实富文本沿用原生粘贴链路。
      if (plainText && shouldParseClipboardMarkdown(plainText, rawHtml)) {
        e.preventDefault();
        void pasteMarkdown(rawPlainText);
        return;
      }

      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          e.preventDefault();
          const file = item.getAsFile();
          if (!file) continue;
          writeImage(file).then((ref) => {
            if (readonlyRef.current || editor.isDestroyed || !editor.isEditable) return;
            const { $from } = editor.state.selection;
            // ResizableImage 是 block node，不能在段落中间插入。
            // 在光标所在段落的末尾之后插入图片节点。
            const pos = $from.after($from.depth);
            editor.chain().focus().insertContentAt(pos, {
              type: "resizableImage",
              attrs: { src: ref },
            }).run();
          });
        }
      }
    },
    [editor, pasteMarkdown, writeImage],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      if (readonlyRef.current || !editor?.isEditable) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const files = e.dataTransfer?.files;
      if (!files || !editor) return;
      for (const file of Array.from(files)) {
        if (file.type.startsWith("image/")) {
          e.preventDefault();
          writeImage(file).then((ref) => {
            if (readonlyRef.current || editor.isDestroyed || !editor.isEditable) return;
            editor.chain().focus().setResizableImage({ src: ref }).run();
          });
        }
      }
    },
    [editor, writeImage],
  );

  const insertImageUrl = () => {
    if (!editor || !imageUrl.trim()) return;
    editor.chain().focus().setResizableImage({ src: imageUrl.trim() }).run();
    setImageUrl("");
    setImageDialog(false);
  };

  // ── Wiki Link 选择 ──

  const selectWikiLink = (note: { title: string; id: string }) => {
    if (!editor || wikiStartRef.current === null) return;
    const start = wikiStartRef.current;
    const end = editor.state.selection.from;
    editor.chain()
      .focus()
      .deleteRange({ from: start, to: end })
      .insertContent(note.title)
      .setTextSelection({ from: start, to: start + note.title.length })
      .setLink({ href: `nr-note://${note.id}` })
      .setTextSelection(start + note.title.length)
      .run();
    setWikiOpen(false);
    wikiStartRef.current = null;
  };

  // ── Tags ──

  const addTag = (raw: string) => {
    const t = raw.trim();
    if (!t || tags.includes(t)) return;
    onTagsChange([...tags, t]);
  };

  const removeTag = (t: string) => {
    onTagsChange(tags.filter((x) => x !== t));
  };

  const handleTagKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addTag(tagInput);
      setTagInput("");
    }
    if (e.key === "Backspace" && !tagInput && tags.length > 0) {
      onTagsChange(tags.slice(0, -1));
    }
  };

  const handleExportPdf = useCallback(() => {
    if (!editor || workspaceHost?.pdfExport === false) return;
    const opened = exportDocumentAsPdf({
      title: localTitle.trim() || "无标题",
      contentHtml: editor.getHTML(),
      metadata: pdfDocumentInfo,
      resolveImage: resolveExportImage,
      onError: error => window.alert(`无法导出 PDF：${error.message}`),
    });
    if (!opened) {
      window.alert(isTauri()
        ? "无法启动系统打印界面，请确认系统打印服务可用后重试。"
        : "无法打开 PDF 打印页，请允许此站点打开弹出窗口后重试。");
    }
  }, [editor, localTitle, pdfDocumentInfo, resolveExportImage, workspaceHost?.pdfExport]);

  const handleExportHtml = () => {
    if (!editor) return;
    exportDocumentAsHtml({
      title: localTitle.trim() || "无标题",
      contentHtml: editor.getHTML(),
      metadata: pdfDocumentInfo,
      resolveImage: resolveExportImage,
    });
  };

  useEffect(() => {
    if (!editor || pdfExportRequestId === undefined || pdfExportRequestId === lastPdfExportRequestIdRef.current) return;
    lastPdfExportRequestIdRef.current = pdfExportRequestId;
    handleExportPdf();
  }, [editor, handleExportPdf, pdfExportRequestId]);

  // 设置面板中的任意修改都会让 App 更新一次。标题索引与长文档长度成
  // 正比，因此只在 ProseMirror 文档快照或折叠状态真正变化时重算。
  const editorDocument = editor?.state.doc;
  const headingSections = useMemo(
    () => editorDocument ? extractHeadingSections(editorDocument) : [],
    [editorDocument],
  );
  const headingSectionByPosition = useMemo(
    () => new Map(headingSections.map((section) => [section.pos, section])),
    [headingSections],
  );
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    setOutlineCollapsedHeadingKeys(new Set(getCollapsedHeadingKeys(editor)));
  }, [editor]);
  const toggleEditorHeadingFromGutter = useCallback((position: number) => {
    if (!editor || editor.isDestroyed) return;
    cancelReadonlyHeadingAnchor();
    // `shouldRerenderOnTransaction` 被关闭后，React 中缓存的章节数组可能比
    // ProseMirror 当前文档旧一拍（尤其是隐藏状态栏的移动端）。操作入口
    // 必须以当前 state.doc 为准，否则编辑过正文后会拿着旧 end/pos 静默失败。
    const currentSections = extractHeadingSections(editor.state.doc);
    const section = currentSections.find((candidate) => candidate.pos === position);
    if (!section) return;
    const root = scrollRef.current;
    const heading = editor.view.nodeDOM(section.pos);
    const anchor = root && heading instanceof HTMLElement
      ? {
          position: section.pos,
          offsetTop: heading.getBoundingClientRect().top - editorReadingViewport(root).top,
        }
      : null;

    allHeadingFoldRoundTripRef.current = null;
    // gutter 点击以标题自身为锚点，不请求 ProseMirror 围绕旧选区滚动。
    if (!toggleHeadingSectionFold(editor, section, false) || !root || !anchor) return;
    const restore = () => restoreEditorViewportAnchor(
      editor,
      root,
      anchor,
      currentSections,
      getCollapsedHeadingKeys(editor),
    );
    restore();
    if (headingFoldViewportFrameRef.current !== null) {
      window.cancelAnimationFrame(headingFoldViewportFrameRef.current);
    }
    headingFoldViewportFrameRef.current = window.requestAnimationFrame(() => {
      headingFoldViewportFrameRef.current = null;
      restore();
    });
  }, [editor, cancelReadonlyHeadingAnchor]);
  const setAllHeadingFoldsKeepingViewport = useCallback((folded: boolean) => {
    if (!editor || editor.isDestroyed) return;
    cancelReadonlyHeadingAnchor();
    const root = scrollRef.current;
    if (!root) {
      setAllHeadingFolds(editor, folded);
      return;
    }
    if (headingFoldViewportFrameRef.current !== null) {
      window.cancelAnimationFrame(headingFoldViewportFrameRef.current);
      headingFoldViewportFrameRef.current = null;
    }

    const currentAnchor = captureEditorViewportAnchor(editor, root);
    const existing = allHeadingFoldRoundTripRef.current;
    const validRoundTrip = existing
      && existing.noteId === noteId
      && existing.document === editor.state.doc;
    const stayedAtCollapsedViewport = Boolean(validRoundTrip && !existing.userMoved);

    let anchorToRestore = currentAnchor;
    let roundTrip: AllHeadingFoldRoundTrip | null = null;
    if (folded) {
      // 连续点按“全部折叠”且期间没有移动视口时，保留第一次折叠前的
      // 原始位置；若用户已经滚到别处，则从当前位置开始新的往返。
      roundTrip = validRoundTrip && stayedAtCollapsedViewport
        ? existing
        : currentAnchor
          ? {
              noteId,
              document: editor.state.doc,
              originalAnchor: currentAnchor,
              userMoved: false,
            }
          : null;
      allHeadingFoldRoundTripRef.current = roundTrip;
    } else {
      if (validRoundTrip && stayedAtCollapsedViewport) {
        anchorToRestore = existing.originalAnchor;
      }
      allHeadingFoldRoundTripRef.current = null;
    }

    const currentSections = extractHeadingSections(editor.state.doc);
    setAllHeadingFolds(editor, folded);
    if (!anchorToRestore) return;

    const restore = () => restoreEditorViewportAnchor(
      editor,
      root,
      anchorToRestore!,
      currentSections,
      getCollapsedHeadingKeys(editor),
    );
    restore();

    // WebKit 可能在当前事件结束时再次按新 scrollHeight 夹取 scrollTop；
    // 下一绘制帧校正一次即可，无需持续监听或逐帧测量。
    headingFoldViewportFrameRef.current = window.requestAnimationFrame(() => {
      headingFoldViewportFrameRef.current = null;
      restore();
    });
  }, [editor, noteId, cancelReadonlyHeadingAnchor]);

  const setAllOutlineFolds = useCallback((folded: boolean) => {
    outlineFoldIntentRef.current += 1;
    const currentSections = editor && !editor.isDestroyed
      ? extractHeadingSections(editor.state.doc)
      : headingSections;
    setOutlineCollapsedHeadingKeys(new Set(
      folded ? collapsedHeadingKeysForAll(currentSections) : [],
    ));
  }, [editor, headingSections]);

  const handleOutlineFoldTouchEnd = useCallback((
    event: React.TouchEvent<HTMLButtonElement>,
    folded: boolean,
  ) => {
    const touch = Array.from(event.changedTouches).find((item) => (
      item.identifier === outlineFoldLongPressRef.current?.touchId
    )) ?? event.changedTouches[0];
    if (!touch) return;
    const press = outlineFoldLongPressRef.current;
    if (press?.touchId === touch.identifier) {
      window.clearTimeout(press.timer);
      outlineFoldLongPressRef.current = null;
      if (press.triggered) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    const now = performance.now();
    const previous = outlineFoldLastTouchRef.current;
    const isDoubleTap = Boolean(
      previous
      && previous.folded === folded
      && now - previous.time <= 420
      && Math.hypot(touch.clientX - previous.x, touch.clientY - previous.y) <= 24
    );
    if (!isDoubleTap) {
      outlineFoldLastTouchRef.current = {
        folded,
        time: now,
        x: touch.clientX,
        y: touch.clientY,
      };
      return;
    }

    outlineFoldLastTouchRef.current = null;
    suppressOutlineFoldClickUntilRef.current = now + 650;
    suppressOutlineFoldDoubleClickUntilRef.current = now + 650;
    event.preventDefault();
    event.stopPropagation();
    setAllHeadingFoldsKeepingViewport(folded);
  }, [setAllHeadingFoldsKeepingViewport]);

  const handleOutlineFoldTouchStart = useCallback((
    event: React.TouchEvent<HTMLButtonElement>,
    folded: boolean,
  ) => {
    const touch = event.changedTouches[0];
    if (!touch) return;
    if (outlineFoldLongPressRef.current) {
      window.clearTimeout(outlineFoldLongPressRef.current.timer);
    }
    const press = {
      touchId: touch.identifier,
      folded,
      x: touch.clientX,
      y: touch.clientY,
      timer: 0,
      triggered: false,
    };
    press.timer = window.setTimeout(() => {
      if (outlineFoldLongPressRef.current !== press) return;
      press.triggered = true;
      outlineFoldLastTouchRef.current = null;
      const now = performance.now();
      suppressOutlineFoldClickUntilRef.current = now + 700;
      suppressOutlineFoldDoubleClickUntilRef.current = now + 700;
      setAllOutlineFolds(folded);
      setAllHeadingFoldsKeepingViewport(folded);
      if (navigator.vibrate) navigator.vibrate(20);
    }, 550);
    outlineFoldLongPressRef.current = press;
  }, [setAllHeadingFoldsKeepingViewport, setAllOutlineFolds]);

  const handleOutlineFoldTouchMove = useCallback((event: React.TouchEvent<HTMLButtonElement>) => {
    const press = outlineFoldLongPressRef.current;
    if (!press) return;
    const touch = Array.from(event.touches).find((item) => item.identifier === press.touchId);
    if (!touch || Math.hypot(touch.clientX - press.x, touch.clientY - press.y) > 12) {
      window.clearTimeout(press.timer);
      outlineFoldLongPressRef.current = null;
      outlineFoldLastTouchRef.current = null;
    }
  }, []);

  const cancelOutlineFoldLongPress = useCallback(() => {
    const press = outlineFoldLongPressRef.current;
    if (!press) return;
    window.clearTimeout(press.timer);
    outlineFoldLongPressRef.current = null;
    outlineFoldLastTouchRef.current = null;
  }, []);

  const handleOutlineFoldClick = useCallback((folded: boolean) => {
    if (performance.now() < suppressOutlineFoldClickUntilRef.current) return;
    setAllOutlineFolds(folded);
  }, [setAllOutlineFolds]);

  const handleOutlineFoldDoubleClick = useCallback((
    event: React.MouseEvent<HTMLButtonElement>,
    folded: boolean,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    if (performance.now() < suppressOutlineFoldDoubleClickUntilRef.current) return;
    setAllHeadingFoldsKeepingViewport(folded);
  }, [setAllHeadingFoldsKeepingViewport]);

  const toggleOutlineTreeHeading = useCallback((position: number) => {
    if (!editor || editor.isDestroyed) return;
    const section = extractHeadingSections(editor.state.doc)
      .find((candidate) => candidate.pos === position);
    if (!section || section.end <= section.headingEnd) return;
    outlineFoldIntentRef.current += 1;
    toggleEditorHeadingFromGutter(position);
    setOutlineCollapsedHeadingKeys((current) => {
      const next = new Set(current);
      if (next.has(section.key)) next.delete(section.key);
      else next.add(section.key);
      return next;
    });
  }, [editor, toggleEditorHeadingFromGutter]);

  const outlineVisibleHeadingPositions = useMemo(
    () => new Set(
      visibleHeadingSections(headingSections, outlineCollapsedHeadingKeys)
        .map((section) => section.pos),
    ),
    [headingSections, outlineCollapsedHeadingKeys],
  );
  const visibleOutlineEntries = useMemo<VisibleOutlineEntry[]>(() => (
    documentOutline
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => outlineVisibleHeadingPositions.has(item.pos))
      .map(({ item, index }) => {
        const section = headingSectionByPosition.get(item.pos);
        return {
          item,
          index,
          foldable: documentOutline[index + 1]?.level > item.level,
          folded: Boolean(section && outlineCollapsedHeadingKeys.has(section.key)),
        };
      })
  ), [documentOutline, headingSectionByPosition, outlineCollapsedHeadingKeys, outlineVisibleHeadingPositions]);

  const documentHover = useDocumentHoverPreview(() => editor?.state.doc ?? null, editor && !editor.isDestroyed ? editor.view.dom : null, contextMenu !== null);
  const presentationLevel = flowHeadingLevel(content.metadata);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (flowPresentationKey.getState(editor.state)?.level === presentationLevel) return;
    editor.view.dispatch(editor.state.tr.setMeta(flowPresentationKey, presentationLevel).setMeta("addToHistory", false));
  }, [editor, presentationLevel]);

  const vimState = editor && vimModePluginKey.getState(editor.state);
  const nativeFormatShortcut = !vimState?.enabled || vimState.mode === "insert";
  const editingTable = !readonly && Boolean(editor?.isActive("table"));
  const outlineCommand = {
    run: toggleDocumentOutline,
    checked: isMobileToolbarViewport ? outlineOpen : desktopPanels.selected("outline") || desktopPanels.preview === "outline",
    enabled: documentOutline.length > 0,
  };
  const bookmarksCommand = {
    run: toggleDocumentBookmarks,
    checked: isMobileToolbarViewport ? bookmarkOpen : desktopPanels.selected("bookmark") || desktopPanels.preview === "bookmark",
  };
  const undoCommand = { run: () => editor?.chain().focus().undo().run(), enabled: !readonly && Boolean(editor?.can().undo()) };
  const redoCommand = { run: () => editor?.chain().focus().redo().run(), enabled: !readonly && Boolean(editor?.can().redo()) };
  const foldedHeadings = Boolean(editor && getCollapsedHeadingKeys(editor).size);
  const collapseCommand = { run: () => setAllHeadingFoldsKeepingViewport(true), enabled: headingSections.length > 0, checked: foldedHeadings };
  const expandCommand = { run: () => setAllHeadingFoldsKeepingViewport(false), enabled: headingSections.length > 0, checked: !foldedHeadings };
  useNativeMenuActions({
    ...editorSessionMenuActions({
      "document.outline": outlineCommand,
      "document.bookmarks": bookmarksCommand,
      "edit.undo": undoCommand,
      "edit.redo": redoCommand,
      "document.collapse": collapseCommand,
      "document.expand": expandCommand,
      "document.find": findCommand,
      "document.replace": { run: openEditorReplace, enabled: !readonly, checked: editorReplaceOpen },
      "document.jump": jumpCommand,
    }),
    "document.export-md": { run: () => handleExportMarkdown() },
    "document.export-text": { run: () => { void handleExportText(); } },
    "document.export-pdf": { run: handleExportPdf, enabled: workspaceHost?.pdfExport !== false },
    "document.export-html": { run: handleExportHtml },
    ...Object.fromEntries((["bold", "italic", "strike", "code"] as const).map(mark => [`format.${mark}`, { run: () => editor?.chain().focus().toggleMark(mark).run(), checked: editor?.isActive(mark), shortcut: nativeFormatShortcut, enabled: !readonly && editor?.can().toggleMark(mark) }])),
    ...Object.fromEntries(([1, 2, 3, 4, 5, 6] as const).map(level => [`format.h${level}`, { run: () => editor?.chain().focus().toggleHeading({ level }).run(), checked: editor?.isActive("heading", { level }), shortcut: nativeFormatShortcut, enabled: !readonly }])),
    "format.paragraph": { checked: editor?.isActive("paragraph"), run: () => editor?.chain().focus().setParagraph().run(), shortcut: nativeFormatShortcut, enabled: !readonly },
    "format.bullet": { checked: editor?.isActive("bulletList") && typeof editor.getAttributes("listItem").taskChecked !== "boolean", run: () => editor?.chain().focus().toggleBulletList().run(), shortcut: nativeFormatShortcut, enabled: !readonly },
    "format.ordered": { checked: editor?.isActive("orderedList") && typeof editor.getAttributes("listItem").taskChecked !== "boolean", run: () => editor?.chain().focus().toggleOrderedList().run(), shortcut: nativeFormatShortcut, enabled: !readonly },
    "format.todo": { checked: typeof editor?.getAttributes("listItem").taskChecked === "boolean", run: () => editor?.chain().focus().wrapInList("bulletList").updateAttributes("listItem", { taskChecked: false }).run(), shortcut: nativeFormatShortcut, enabled: !readonly },
    "format.quote": { checked: editor?.isActive("blockquote"), run: () => editor?.chain().focus().toggleBlockquote().run(), shortcut: nativeFormatShortcut, enabled: !readonly },
    "format.codeblock": { checked: editor?.isActive("codeBlock"), run: () => handleToggleCodeBlock(), shortcut: nativeFormatShortcut, enabled: !readonly },
    "format.link": { run: () => { setLinkDialogUrl(editor?.getAttributes("link").href || ""); setLinkDialog(true); }, enabled: !readonly, shortcut: nativeFormatShortcut },
    "format.clear": { run: () => editor?.chain().focus().unsetAllMarks().run(), shortcut: nativeFormatShortcut, enabled: !readonly },
    "edit.copy-block": { run: () => handleCopyBlock() },
    "document.toggle-bookmark": { run: toggleCurrentBookmark },
    "format.insert-table": { run: () => editor && insertEditorTable(editor), enabled: !readonly && !editingTable },
    "format.insert-image": { run: () => setImageDialog(true), enabled: !readonly },
    "format.insert-flow": { run: () => editor && insertEditorFlowBlock(editor), enabled: !readonly },
    "format.insert-rule": { run: () => editor?.chain().focus().setHorizontalRule().run(), enabled: !readonly },
    "format.convert-markdown": { run: () => convertSelectionFromMarkdown(), enabled: !readonly && Boolean(editor && !editor.state.selection.empty) },
    "format.indent": { run: () => changeSelectedBlockIndent(1), enabled: !readonly },
    "format.outdent": { run: () => changeSelectedBlockIndent(-1), enabled: !readonly },
    "format.hard-break": { run: () => editor?.chain().focus().setHardBreak().run(), enabled: !readonly && !editor?.isActive("codeBlock") && editor?.can().setHardBreak() },
    "format.exit-block": { run: () => editor && exitCurrentStructuredBlock(editor), enabled: !readonly && Boolean(editor?.isActive("codeBlock") || editor?.isActive("blockquote")) },
    "format.insert-blank-block": { run: () => insertBlankBlockAfterCurrent(), enabled: !readonly },
    ...Object.fromEntries((["row", "column", "table"] as const).map(kind => [
      `format.table.select-${kind}`, { run: () => setTableSelection(kind), enabled: editingTable },
    ])),
    ...Object.fromEntries((["row", "column"] as const).flatMap(axis => (["before", "after"] as const).map(placement => [
      `format.table.${axis}-${placement}`, { run: () => editor && insertTableAxis(editor, axis, placement), enabled: editingTable },
    ]))),
    "format.table.merge": { run: () => editor?.chain().focus().mergeCells().run(), enabled: editingTable && editor?.can().mergeCells() },
    "format.table.split": { run: () => editor?.chain().focus().splitCell().run(), enabled: editingTable && editor?.can().splitCell() },
    "format.table.width": { run: () => editor && resetTableColumnWidths(editor), enabled: editingTable },
    "format.table.delete-row": { run: () => editor?.chain().focus().deleteRow().run(), enabled: editingTable },
    "format.table.delete-column": { run: () => editor?.chain().focus().deleteColumn().run(), enabled: editingTable },
    "format.table.delete": { run: () => editor?.chain().focus().deleteTable().run(), enabled: editingTable },
  }, documentActive && Boolean(editor));
  useEffect(() => {
    if (!readonly) setAnnotationPopover(null);
  }, [readonly, noteId]);
  useEffect(() => () => {
    if (annotationLeaveTimerRef.current !== null) window.clearTimeout(annotationLeaveTimerRef.current);
  }, []);

  if (!editor) return <div className="note-editor"><div className="empty-state">加载中...</div></div>;

  const { rememberToolbarSelection, runToolbarFormat } = createToolbarSelectionCommands(editor, toolbarSelectionRef, toolbarCellSelectionRef);



  const totalBlocks = gutterBlockCount || editor.state.doc.childCount;

  // ── 剪贴板操作 ──
  const topLevelBlockAt = (position: number) => {
    const safe = Math.max(0, Math.min(position, editor.state.doc.content.size));
    const $position = editor.state.doc.resolve(safe);
    const index = Math.min(editor.state.doc.childCount - 1, $position.index(0));
    let pos = 0;
    for (let current = 0; current < index; current += 1) pos += editor.state.doc.child(current).nodeSize;
    return { index, pos, node: editor.state.doc.child(index) };
  };
  const blockRangeAtIndex = (targetIndex: number) => {
    const index = Math.max(0, Math.min(targetIndex, editor.state.doc.childCount - 1));
    let from = 0;
    for (let current = 0; current < index; current += 1) from += editor.state.doc.child(current).nodeSize;
    return { index, from, to: from + editor.state.doc.child(index).nodeSize };
  };
  const selectedIndexes = () => selectedBlockIndexList
    .filter((index) => index >= 0 && index < editor.state.doc.childCount);
  const openCurrentBlockMenu = (trigger: HTMLButtonElement) => {
    const position = activeLinePluginKey.getState(editor.state)?.readingBlockPosition
      ?? (readonly && readonlyCopyPosition.current !== null ? readonlyCopyPosition.current : editor.state.selection.from);
    const block = topLevelBlockAt(position);
    closeToolbarDropdowns();
    setContextMenu(null);
    setBlockMenu(current => current?.trigger === trigger && current.doc === editor.state.doc ? null : { position: block.pos, number: block.index + 1, trigger, doc: editor.state.doc });
  };
  const copySelectedBlocks = async () => {
    const indexes = selectedIndexes();
    if (indexes.length === 0) return false;
    const selectedDocument = editor.state.doc.type.create(null, indexes.map((index) => editor.state.doc.child(index)));
    const slice = selectedDocument.slice(0);
    const text = clipboardSliceToPlainText(slice, editor.state.doc);
    const { dom } = editor.view.serializeForClipboard(slice);
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([dom.innerHTML], { type: "text/html" }),
      })]);
      setCopyBlockNotice(`已复制 ${indexes.length} 个块（保留格式）`);
    } catch {
      try { await copyToClipboard(text, { reportFailure: true }); setCopyBlockNotice(`已复制 ${indexes.length} 个块（纯文本）`); }
      catch { setCopyBlockNotice("复制块失败，请检查剪贴板权限后重试"); return false; }
    }
    return true;
  };
  const deletionEpoch = blockEditContextRef.current.epoch;
  const deleteBlocks = (doc: ProseMirrorNode, positions: number[], fromSelection = false) => {
    const context = blockEditContextRef.current;
    if (editor.isDestroyed || !context.active || context.readonly || context.epoch !== deletionEpoch
      || editor.state.doc !== doc || (!fromSelection && !editor.isEditable)) return false;
    const tr = blockDeletionTransaction(editor.state, positions);
    if (!tr) return false;
    if (fromSelection) {
      setSelectedBlockIndexes(new Set());
      editor.setEditable(true, false);
    }
    editor.view.dispatch(closeHistory(tr));
    editor.view.dispatch(closeHistory(editor.state.tr));
    return editor.state.doc !== doc;
  };
  const deleteWorkspaceBlock = (doc: ProseMirrorNode, position: number) => {
    if (!deleteBlocks(doc, [position])) return false;
    // The source transaction closes the workspace. Flush the deletion now.
    void onFlush?.().catch(() => {
      // Both hosts already report save failures and retain pending edits for retry.
    });
    return true;
  };
  const removeSelectedBlocks = async (cut = false) => {
    if (readonlyRef.current || !blockEditContextRef.current.active) return;
    const sourceDoc = editor.state.doc;
    const indexes = selectedIndexes();
    if (!indexes.length || (cut && !(await copySelectedBlocks()))) return;
    if (editor.isDestroyed || editor.state.doc !== sourceDoc
      || [...selectedBlockIndexesRef.current].sort((a, b) => a - b).join(",") !== indexes.join(",")) return;
    if (!deleteBlocks(sourceDoc, indexes.map(index => blockRangeAtIndex(index).from), true)) return;
    editor.view.focus();
    setCopyBlockNotice(`已${cut ? "剪切" : "删除"} ${indexes.length} 个块`);
  };
  const clearSelectedBlockStyles = () => {
    if (readonlyRef.current) return;
    const tr = closeHistory(editor.state.tr);
    for (const index of selectedIndexes()) clearBlockTextStyles(tr, blockRangeAtIndex(index).from);
    editor.view.dispatch(tr);
    editor.view.dispatch(closeHistory(editor.state.tr));
  };
  const selectBlockText = (index: number) => {
    const range = blockRangeAtIndex(index);
    const from = Math.min(range.to - 1, range.from + 1);
    const to = Math.max(from, range.to - 1);
    return editor.commands.setTextSelection({ from, to });
  };
  const formatSelectedBlocks = (action: "bold" | "italic" | "quote") => {
    if (readonly) return;
    for (const index of selectedIndexes().reverse()) {
      if (!selectBlockText(index)) continue;
      if (action === "bold") editor.chain().toggleBold().run();
      else if (action === "italic") editor.chain().toggleItalic().run();
      else editor.chain().toggleBlockquote().run();
    }
  };
  const setSelectedBlockFontSize = (fontSize: string) => {
    if (readonly) return;
    preserveReadingPositions(() => {
      for (const index of selectedIndexes()) {
        if (!selectBlockText(index)) continue;
        if (fontSize) editor.chain().setFontSize(fontSize).run();
        else editor.chain().unsetFontSize().run();
      }
    });
  };
  const setSelectedBlockColor = (color: string) => {
    if (readonly) return;
    for (const index of selectedIndexes()) {
      if (selectBlockText(index)) editor.chain().setColor(color).run();
    }
  };
  const editSelectedBlock = (trigger: HTMLElement | null) => {
    const indexes = selectedIndexes();
    if (readonly || indexes.length === 0 || !trigger) return;
    const positions = indexes.map((index) => blockRangeAtIndex(index).from);
    setSelectedBlockIndexes(new Set());
    editor.setEditable(true, false);
    openBlockWorkspace(editor, positions[0], trigger, true, positions);
  };
  const handleCopyBlock = async () => {
    const $from = readonly && readonlyCopyPosition.current !== null
      ? editor.state.doc.resolve(Math.min(readonlyCopyPosition.current, editor.state.doc.content.size))
      : editor.state.selection.$from;
    const start = $from.depth > 0 ? $from.before(1) : $from.pos;
    const node = editor.state.doc.nodeAt(start);
    if (!node) return;
    const slice = editor.state.doc.slice(start, start + node.nodeSize);
    const text = clipboardSliceToPlainText(slice, editor.state.doc);
    const { dom } = editor.view.serializeForClipboard(slice);
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([dom.innerHTML], { type: "text/html" }),
      })]);
      setCopyBlockNotice("已复制当前块（保留格式）");
    } catch {
      try {
        await copyToClipboard(text, { reportFailure: true });
        setCopyBlockNotice("已复制当前块（纯文本）");
      } catch { setCopyBlockNotice("复制块失败，请检查剪贴板权限后重试"); }
    }
  };
  const handleCopy = async () => {
    const { from, to } = editor.state.selection;
    if (from === to) return;
    const slice = editor.state.selection.content();
    const text = clipboardSliceToPlainText(slice, editor.state.doc);
    const { dom: htmlContainer } = editor.view.serializeForClipboard(slice);

    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([htmlContainer.innerHTML], { type: "text/html" }),
        }),
      ]);
    } catch {
      await copyToClipboard(text);
    }
    editor.commands.focus();
  };
  const handleCut = async () => {
    const { from, to } = editor.state.selection;
    if (from === to) return;
    const slice = editor.state.selection.content();
    const text = clipboardSliceToPlainText(slice, editor.state.doc);
    const { dom: htmlContainer } = editor.view.serializeForClipboard(slice);

    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([htmlContainer.innerHTML], { type: "text/html" }),
        }),
      ]);
    } catch {
      await copyToClipboard(text);
    }
    editor.chain().focus().deleteSelection().run();
  };
  const handleClipboardPaste = async () => {
    const sourceDoc = editor.state.doc;
    const selection = editor.state.selection;
    try {
      const { text, html } = await readClipboardContent();
      // Clipboard permissions may resolve after typing or switching documents.
      if (editor.isDestroyed || readonlyRef.current || !editor.isEditable || editor.state.doc !== sourceDoc) return;
      editor.view.dispatch(editor.state.tr.setSelection(selection));
      if (text && isSelectionInsideCodeBlock(editor)) {
        insertCodeBlockPlainText(editor, text);
      } else if (shouldParseClipboardMarkdown(text.trim(), html)) {
        await pasteMarkdown(text);
      } else {
        editor.view.focus();
        // Use the same parsing/normalization pipeline as native paste, not
        // insertContent which bypasses the clipboard slice transforms.
        if (html) editor.view.pasteHTML(html);
        else if (text.trim()) editor.view.pasteText(text.trim());
      }
    } catch { /* 系统拒绝剪贴板读取时保留原内容 */ }
  };

  // ── 正文右键菜单 ──
  const readNativeAnnotationSelection = () => readonly ? readNativeEditorRange(editor) : null;
  const rememberContextSelection = (newGesture = false) => {
    if (!newGesture && contextSelectionRef.current?.doc === editor.state.doc) return;
    const selection = editor.state.selection;
    const range = !selection.empty && selection instanceof TextSelection ? { from: selection.from, to: selection.to } : readNativeEditorRange(editor);
    contextSelectionRef.current = { range, doc: editor.state.doc };
  };
  const handleEditorContextMenu = (e: React.MouseEvent) => {
    const linkHref = documentLinkAtTarget(e.target, editor.view.dom);
    const remembered = contextSelectionRef.current;
    const captured = remembered?.doc === editor.state.doc;
    const preserved = captured ? remembered.range : null;
    if (preserved) editor.commands.setTextSelection(preserved);
    let selectedRange = annotationsEnabled
      ? captured ? preserved : readNativeAnnotationSelection() ?? lastReadonlySelectionRef.current
      : null;
    if (!captured && annotationsEnabled && !selectedRange && readonly && !editor.state.selection.empty) {
      selectedRange = { from: editor.state.selection.from, to: editor.state.selection.to };
    }
    annotationContextRangeRef.current = selectedRange;
    setAnnotationContextRange(selectedRange);
    if (!useCustomContextMenu && !(readonly && selectedRange)) return; // 关闭开关 → 系统原生菜单；选区标注仍提供应用菜单
    e.preventDefault();
    e.stopPropagation();
    // Pseudo-element list markers belong to li; coordinate hit testing in
    // their gutter can otherwise resolve to the preceding paragraph.
    const nativeRange = captured ? preserved : readNativeAnnotationSelection();
    if (nativeRange) editor.commands.setTextSelection(nativeRange);
    const beganWithoutSelection = captured && !preserved;
    if (beganWithoutSelection && readNativeEditorRange(editor)) window.getSelection()?.removeAllRanges();
    const item = e.target instanceof Element ? e.target.closest("ol > li") : null;
    if ((beganWithoutSelection || editor.state.selection.empty) && item && e.clientX < (item.querySelector("p")?.getBoundingClientRect().left ?? 0)) {
      editor.commands.setTextSelection(editor.view.posAtDOM(item, 0) + 1);
      setContextSubmenu("paragraph");
      setContextMenu({ x: e.clientX, y: e.clientY, linkHref });
      return;
    }
    const at = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
    const selection = editor.state.selection;
    if (at && (beganWithoutSelection || selection.empty || !(selection instanceof TextSelection))) editor.commands.setTextSelection(at.pos);
    else if (beganWithoutSelection && !selection.empty) editor.commands.setTextSelection(selection.head);
    if (!editor.state.selection.empty && editor.state.selection instanceof TextSelection) {
      setToolbarSelectionHighlight(editor, { from: editor.state.selection.from, to: editor.state.selection.to });
    }
    setContextSubmenu(null);
    setContextMenu({ x: e.clientX, y: e.clientY, linkHref });
  };
  contextMenuHandlerRef.current = event => handleEditorContextMenu(event as unknown as React.MouseEvent);

  const revealReadingAnnotation = (annotation: ReadingAnnotation, target?: HTMLElement | null) => {
    if (annotationLeaveTimerRef.current !== null) window.clearTimeout(annotationLeaveTimerRef.current);
    const marker = target ?? [...editor.view.dom.querySelectorAll<HTMLElement>("[data-reading-annotation]")]
      .find(element => element.dataset.readingAnnotation === annotation.id) ?? null;
    const rect = marker?.getBoundingClientRect();
    const width = Math.min(340, window.innerWidth - 24);
    setAnnotationPopover({
      id: annotation.id,
      left: Math.max(12, Math.min(rect?.left ?? window.innerWidth / 2 - width / 2, window.innerWidth - width - 12)),
      top: Math.max(12, Math.min((rect?.bottom ?? 80) + 6, window.innerHeight - 180)),
    });
  };
  const createSelectedReadingAnnotation = async () => {
    const range = annotationContextRangeRef.current;
    if (!readonly || !range || !editor || editor.isDestroyed) return;
    if (annotations.some(item => range.from < item.to && range.to > item.from)) {
      addLog("选区与已有阅读标注重叠");
      return;
    }
    try {
      const annotation = createReadingAnnotation(noteId, editor.state.doc, range.from, range.to);
      await putReadingAnnotation(annotation);
      setAnnotations(current => [...current, annotation].sort((a, b) => a.from - b.from));
      annotationContextRangeRef.current = null;
      lastReadonlySelectionRef.current = null;
    } catch (error) { addLog(`创建阅读标注失败: ${String(error)}`); }
  };
  const updateReadingAnnotation = async (id: string, note: string) => {
    const current = annotations.find(item => item.id === id);
    if (!current) return;
    const updated = { ...current, note: note.trim(), updatedAt: new Date().toISOString() };
    await putReadingAnnotation(updated);
    setAnnotations(items => items.map(item => item.id === id ? updated : item));
  };
  const removeReadingAnnotation = async (id: string) => {
    await deleteReadingAnnotation(id);
    setAnnotations(items => items.filter(item => item.id !== id));
    setAnnotationPopover(current => current?.id === id ? null : current);
  };
  const handleReadingAnnotationPointerOver = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!readonly) return;
    const marker = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-reading-annotation]") : null;
    const item = annotations.find(annotation => annotation.id === marker?.dataset.readingAnnotation);
    if (item) revealReadingAnnotation(item, marker);
  };
  const handleReadingAnnotationPointerOut = (event: React.PointerEvent<HTMLDivElement>) => {
    const marker = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-reading-annotation]") : null;
    const related = event.relatedTarget instanceof Element ? event.relatedTarget : null;
    if (!marker || related?.closest(`[data-reading-annotation="${marker.dataset.readingAnnotation}"]`) || related?.closest(".reading-annotation-bubble")) return;
    if (annotationLeaveTimerRef.current !== null) window.clearTimeout(annotationLeaveTimerRef.current);
    const id = marker.dataset.readingAnnotation;
    annotationLeaveTimerRef.current = window.setTimeout(() => setAnnotationPopover(current => current?.id === id ? null : current), 180);
  };

  const copyReference = async (kind: "block" | "position", position?: number) => {
    if (workspaceHost?.references === false) return;
    const native = document.getSelection();
    if (kind === "position" && native?.anchorNode && native.focusNode && editor.view.dom.contains(native.anchorNode) && editor.view.dom.contains(native.focusNode)) {
      try {
        const from = editor.view.posAtDOM(native.anchorNode, native.anchorOffset);
        const to = editor.view.posAtDOM(native.focusNode, native.focusOffset);
        editor.commands.setTextSelection({ from: Math.min(from, to), to: Math.max(from, to) });
      } catch { /* Non-editable diagram DOM uses the model's block position. */ }
    }
    const readingPosition = activeLinePluginKey.getState(editor.state)?.readingBlockPosition;
    const anchor = createReferenceAnchor(editor, kind, position ?? (kind === "block" && readingPosition != null ? readingPosition : undefined));
    const href = `nr-note://${noteId}#nr-ref-${anchor.id}`;
    const markdown = deltaToMarkdown({ ops: [{ insert: anchor.preview, attributes: { link: href } }, { insert: "\n" }] });
    try {
      await copyToClipboard(markdown, { reportFailure: true, beforeCopy: () => onFlush?.() ?? Promise.resolve() });
      setCopyBlockNotice("已复制引用，可粘贴到任意文档");
    } catch { setCopyBlockNotice("复制引用失败，请重试"); }
  };

  const hasSelection = () => {
    const { from, to } = editor.state.selection;
    return from !== to;
  };

  const convertSelectionFromMarkdown = () => {
    const { from, to, empty } = editor.state.selection;
    if (empty || readonly) return;

    let unsupported = false;
    editor.state.doc.nodesBetween(from, to, (node) => {
      if (node.isLeaf && !node.isText && node.type.name !== "hardBreak") {
        unsupported = true;
        return false;
      }
      return true;
    });
    if (unsupported) return;

    const markdown = editor.state.doc.textBetween(from, to, "\n", "\n");
    if (!markdown.trim()) return;
    const parsed = deltaToProseMirror(markdownFragmentToDelta(markdown));
    editor.chain().focus().insertContentAt({ from, to }, parsed.content).run();
    setMarkdownSelectionNotice(true);
    setBlockOpen(false);
    setContextMenu(null);
  };

  const insertLink = () => {
    const url = linkDialogUrl.trim();
    if (!url) return;
    const { from, to } = editor.state.selection;
    if (from !== to) {
      // 有选区：把选中文字变成链接
      editor.chain().focus().setLink({ href: url }).run();
    } else {
      // 无选区：插入 URL 本身作为链接文本
      editor.chain().focus()
        .insertContent({ type: "text", text: url, marks: [{ type: "link", attrs: { href: url } }] })
        .run();
    }
    setLinkDialogUrl("");
    setLinkDialog(false);
  };

  // ── 代码块：多段选区合并为单个代码块 ──
  const handleToggleCodeBlock = () => {
    if (!editor) return;
    // Complete focus transfer in this gesture. TipTap's deferred focus can
    // otherwise steal a subsequent title edit after the toolbar has closed.
    editor.view.focus();

    // 已在代码块中 → 转为普通段落
    if (editor.isActive('codeBlock')) {
      editor.chain().focus().setNode('paragraph').run();
      return;
    }

    const { from, to } = editor.state.selection;

    // 无选区或单块 → 转为代码块
    let blockCount = 0;
    editor.state.doc.nodesBetween(from, to, (node) => {
      if (node.isBlock && !node.type.name.endsWith('List') && node.type.name !== 'listItem' && node.type.name !== 'doc') blockCount++;
      return true;
    });

    if (blockCount <= 1) {
      editor.chain().focus().setNode('codeBlock', { wrap: defaultCodeBlockWrap }).run();
      return;
    }

    // 多块选区 → 合并为一个代码块，用 \\n 连接
    const text = editor.state.doc.textBetween(from, to, '\n');
    editor.chain().focus()
      .deleteRange({ from, to })
      .insertContentAt(from, {
        type: 'codeBlock',
        attrs: { wrap: defaultCodeBlockWrap },
        content: text ? [{ type: 'text', text }] : [],
      })
      .run();

    // 关闭下拉菜单（窄屏场景）
    setBlockOpen(false);
  };

  const changeSelectedBlockIndent = (direction: 1 | -1) => {
    const chain = editor.chain().focus();
    if (direction > 0) chain.indentBlocks().run();
    else chain.outdentBlocks().run();
  };

  const insertBlankBlockAfterCurrent = () => {
    const { doc, selection } = editor.state;
    const { $from } = selection;
    let insertPos: number;

    if ($from.depth > 0) {
      // depth=1 is always the top-level block, even when the cursor is nested
      // inside a list, quote, table cell, or another structured node.
      insertPos = $from.after(1);
    } else {
      // A NodeSelection can sit immediately before a top-level atomic block.
      // In that case insert after the selected/following node, not before it.
      const child = doc.childAfter($from.pos);
      insertPos = child.node ? $from.pos + child.node.nodeSize : doc.content.size;
    }

    editor
      .chain()
      .insertContentAt(insertPos, { type: "paragraph" })
      .focus(insertPos + 1)
      .scrollIntoView()
      .run();
    setBlockOpen(false);
  };

  const handleExportMarkdown = async () => {
    if (workspaceHost?.exportMarkdown) return workspaceHost.exportMarkdown();
    await exportDocumentMarkdown(localTitle, {
      ...proseMirrorToDelta(editor.getJSON()),
      metadata: { markdownFrontMatter: content.metadata?.markdownFrontMatter },
    });
  };

  const handleExportText = async () => {
    if (!editor) return;
    const title = localTitle.trim() || "无标题";
    const metadata = content.metadata;
    const sourceText = metadata?.sourceFormat && metadata.sourceFormat !== "markdown"
      && typeof metadata.sourceText === "string" ? metadata.sourceText : null;
    const fragment = new Slice(editor.state.doc.content, 1, 1);
    const text = sourceText ?? clipboardSliceToPlainText(fragment, editor.state.doc).trimEnd();
    await exportDocumentPlainText(title, text);
  };

  const getTableCellContext = () => {
    const { state, view } = editor;
    if (state.selection instanceof CellSelection) {
      const $cell = state.selection.$headCell;
      const table = $cell.node(-1);
      if (table.type.name !== "table") return null;
      return {
        state,
        view,
        table,
        tableContentStart: $cell.start(-1),
        cellPos: $cell.pos,
        map: TableMap.get(table),
      };
    }

    const { $from } = state.selection;
    let tableDepth = $from.depth;
    while (tableDepth > 0 && $from.node(tableDepth).type.name !== "table") tableDepth--;
    let cellDepth = $from.depth;
    while (
      cellDepth > tableDepth &&
      $from.node(cellDepth).type.name !== "tableCell" &&
      $from.node(cellDepth).type.name !== "tableHeader"
    ) cellDepth--;
    if (tableDepth === 0 || cellDepth <= tableDepth) return null;

    const table = $from.node(tableDepth);
    return {
      state,
      view,
      table,
      tableContentStart: $from.start(tableDepth),
      cellPos: $from.before(cellDepth),
      map: TableMap.get(table),
    };
  };

  const setTableSelection = (kind: "row" | "column" | "table") => {
    const context = getTableCellContext();
    if (!context) return;
    const { state, view, map, tableContentStart, cellPos } = context;
    const currentCell = state.doc.resolve(cellPos);
    const nextSelection = kind === "row"
      ? CellSelection.rowSelection(currentCell)
      : kind === "column"
        ? CellSelection.colSelection(currentCell)
        : CellSelection.create(
            state.doc,
            tableContentStart + map.map[0],
            tableContentStart + map.map[map.map.length - 1],
          );
    view.dispatch(state.tr.setSelection(nextSelection));
    view.focus();
  };

  const setTableCellAlignment = (textAlign: "left" | "center" | "right") => {
    const { state, view } = editor;
    let transaction = state.tr;
    if (state.selection instanceof CellSelection) {
      state.selection.forEachCell((cell, pos) => {
        transaction = transaction.setNodeMarkup(pos, undefined, { ...cell.attrs, textAlign });
      });
    } else {
      const context = getTableCellContext();
      if (!context) return;
      const { table, tableContentStart, cellPos, map } = context;
      const column = map.findCell(cellPos - tableContentStart).left;
      for (let row = 0; row < map.height; row++) {
        const targetPos = tableContentStart + map.positionAt(row, column, table);
        const cell = transaction.doc.nodeAt(targetPos);
        if (cell) {
          transaction = transaction.setNodeMarkup(targetPos, undefined, { ...cell.attrs, textAlign });
        }
      }
    }
    view.dispatch(transaction);
    view.focus();
  };

  const copySelectedTableCells = async () => {
    const selection = editor.state.selection;
    const context = getTableCellContext();
    if (!(selection instanceof CellSelection) || !context) return;
    const { state, map, table, tableContentStart } = context;
    const rect = map.rectBetween(
      selection.$anchorCell.pos - tableContentStart,
      selection.$headCell.pos - tableContentStart,
    );
    const rows: string[] = [];
    for (let row = rect.top; row < rect.bottom; row++) {
      const cells: string[] = [];
      for (let column = rect.left; column < rect.right; column++) {
        const pos = tableContentStart + map.positionAt(row, column, table);
        cells.push(state.doc.nodeAt(pos)?.textContent ?? "");
      }
      rows.push(cells.join("\t"));
    }
    await copyToClipboard(rows.join("\n"));
  };

  const clearSelectedTableCells = () => {
    const { state, view } = editor;
    if (deleteCellSelection(state, (transaction) => view.dispatch(transaction))) {
      view.focus();
    }
  };

  const preventReadonlyTableResize = (event: React.MouseEvent) => {
    if (event.target instanceof Element && event.target.closest(".flow-block-content")) return;
    if (!readonly || !(event.target instanceof Element)) return;
    const cell = event.target.closest("td, th");
    if (!cell) return;
    const rect = cell.getBoundingClientRect();
    if (Math.abs(rect.right - event.clientX) <= 8) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const readonlyHeadingSectionAtPoint = (target: EventTarget | null, clientX: number, clientY: number) =>
    readonly ? readingHeadingAtPoint(editor, target, clientX, clientY) : null;

  const toggleReadonlyHeadingSection = (section: HeadingSection, clientY: number): boolean => {
    cancelReadonlyHeadingAnchor();
    allHeadingFoldRoundTripRef.current = null;
    return toggleReadingHeading(editor, section, scrollRef.current, clientY);
  };

  const toggleReadonlyHeadingAtPoint = (
    target: EventTarget | null,
    clientX: number,
    clientY: number,
  ): boolean => {
    const section = readonlyHeadingSectionAtPoint(target, clientX, clientY);
    return section ? toggleReadonlyHeadingSection(section, clientY) : false;
  };

  const handleReadonlyHeadingDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!readonly || !focusMode || !readonlyHeadingFoldInFocusMode) return;
    if (performance.now() < suppressReadonlyDoubleClickUntilRef.current) {
      // A native dblclick can select text after the pointer gesture folded it.
      window.getSelection()?.removeAllRanges();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!toggleReadonlyHeadingAtPoint(event.target, event.clientX, event.clientY)) return;
    // Double-click selects a word before the native dblclick event. Keeping
    // that DOM selection inside the section being collapsed lets the browser
    // scroll the hidden selection back into view and undo our title anchoring.
    window.getSelection()?.removeAllRanges();
    event.preventDefault();
    event.stopPropagation();
  };

  const handleEditorDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (readonly) {
      handleReadonlyHeadingDoubleClick(event);
      return;
    }
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const target = event.target instanceof Element ? event.target.closest("h1, h2, h3, h4, h5, h6") : null;
    if (!target || !editor.view.dom.contains(target)) return;
    const coordinates = { left: event.clientX, top: event.clientY };
    // WebKit can collapse a word selection or include the preceding block
    // boundary when selecting a heading's first word. Repair only those two
    // shapes after native selection settles; preserve other native selections.
    window.requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      const hit = editor.view.posAtCoords(coordinates);
      if (!hit) return;
      const $pos = editor.state.doc.resolve(hit.pos);
      if ($pos.parent.type.name !== "heading") return;
      const text = $pos.parent.textContent;
      let pivot = Math.min($pos.parentOffset, text.length);
      const isWord = (character: string | undefined) => Boolean(character && /[\p{L}\p{N}_'-]/u.test(character));
      if (!isWord(text[pivot]) && isWord(text[pivot - 1])) pivot -= 1;
      if (!isWord(text[pivot])) return;
      let start = pivot;
      let end = pivot + 1;
      while (start > 0 && isWord(text[start - 1])) start -= 1;
      while (end < text.length && isWord(text[end])) end += 1;
      const from = $pos.start() + start;
      const to = $pos.start() + end;
      const selection = editor.state.selection;
      const includesPreviousBoundary = start === 0
        && selection.from === from - 2
        && selection.to === to
        && selection.$from.parent.isTextblock
        && selection.$from.parentOffset === selection.$from.parent.content.size;
      if (!selection.empty && !includesPreviousBoundary) return;
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
      editor.view.focus();
    });
  };

  const handleReadonlyHeadingPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (
      !readonly
      || !focusMode
      || !readonlyHeadingFoldInFocusMode
      || !event.isPrimary
      || ((event.pointerType === "mouse" || event.pointerType === "pen") && event.button !== 0)
    ) return;
    readonlyTouchPointerRef.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  };

  const handleReadonlyHeadingPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointer = readonlyTouchPointerRef.current;
    if (!pointer || pointer.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY) > 12) {
      pointer.moved = true;
      readonlyLastTapRef.current = null;
    }
  };

  const handleReadonlyHeadingPointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    if (readonlyTouchPointerRef.current?.pointerId === event.pointerId) {
      readonlyTouchPointerRef.current = null;
      readonlyLastTapRef.current = null;
    }
  };

  const handleReadonlyHeadingPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointer = readonlyTouchPointerRef.current;
    readonlyTouchPointerRef.current = null;
    if (
      !readonly
      || !focusMode
      || !readonlyHeadingFoldInFocusMode
      || editor.isDestroyed
      || !event.isPrimary
      || !pointer
      || pointer.pointerId !== event.pointerId
      || pointer.pointerType !== event.pointerType
      || pointer.moved
      || Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY) > 12
    ) return;

    const now = performance.now();
    const previous = readonlyLastTapRef.current;
    const isDoubleTap = Boolean(
      previous
      && now - previous.time <= 420
      && previous.pointerType === event.pointerType
      && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= 24
    );
    if (!isDoubleTap) {
      readonlyLastTapRef.current = {
        time: now,
        x: event.clientX,
        y: event.clientY,
        pointerType: event.pointerType,
      };
      return;
    }

    readonlyLastTapRef.current = null;
    // 与旧版原生 dblclick 一致，只在确认第二次点按后做一次命中测试。
    const section = readonlyHeadingSectionAtPoint(event.target, event.clientX, event.clientY);
    if (!section || !toggleReadonlyHeadingSection(section, event.clientY)) return;
    // WebKit 和 WebView2 都可能在 pointer 事件后补发 dblclick，必须吞掉一次，
    // 否则章节会立即折叠后再展开，看起来像完全没有响应。
    suppressReadonlyDoubleClickUntilRef.current = now + 650;
    window.getSelection()?.removeAllRanges();
    event.preventDefault();
    event.stopPropagation();
  };

  const outlinePanel = outlineOpen && documentOutline.length > 0 && (
        <nav
          ref={outlinePanelRef}
          className="document-outline-panel"
          style={desktopPanels.pinned("outline") ? undefined : documentPanelStyle}
          data-document-preview={!isMobileToolbarViewport && !desktopPanels.pinned("outline") || undefined}
          onPointerEnter={desktopPanels.cancel} onPointerLeave={desktopPanels.leave}
          aria-label="文档目录"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="document-outline-header">
            <div className="document-outline-header-primary">
              <OutlinePanelTitle pinned={!isMobileToolbarViewport && desktopPanels.pinned("outline")} onCollapse={() => togglePinnedPanel("outline")} />
              <OutlineDisplayTools listRef={outlineListRef} />
              <button
                type="button"
                onClick={() => handleOutlineFoldClick(true)}
                onDoubleClick={(event) => handleOutlineFoldDoubleClick(event, true)}
                onTouchStart={(event) => handleOutlineFoldTouchStart(event, true)}
                onTouchMove={handleOutlineFoldTouchMove}
                onTouchCancel={cancelOutlineFoldLongPress}
                onTouchEnd={(event) => handleOutlineFoldTouchEnd(event, true)}
                aria-label="全部折叠"
                title="单击折叠目录；双击或长按同时折叠正文"
              >−</button>
              <button
                type="button"
                onClick={() => handleOutlineFoldClick(false)}
                onDoubleClick={(event) => handleOutlineFoldDoubleClick(event, false)}
                onTouchStart={(event) => handleOutlineFoldTouchStart(event, false)}
                onTouchMove={handleOutlineFoldTouchMove}
                onTouchCancel={cancelOutlineFoldLongPress}
                onTouchEnd={(event) => handleOutlineFoldTouchEnd(event, false)}
                aria-label="全部展开"
                title="单击展开目录；双击或长按同时展开正文"
              >+</button>
            </div>
            <div className="document-outline-header-actions">
              <OutlineJumpControls listRef={outlineListRef} onDocumentScroll={scrollDocumentTo} visible={outlineOverflow || visibleOutlineEntries.length > 16} />
              {outlineDisplayConfig?.showCounts !== false && <span className="document-outline-count">
                {visibleOutlineEntries.length === documentOutline.length
                  ? `${documentOutline.length} 项`
                  : `${visibleOutlineEntries.length}/${documentOutline.length} 项`}
              </span>}
              {!isMobileToolbarViewport && !desktopPanels.pinned("outline") && <button type="button" className="btn-icon document-panel-pin-button" onClick={() => togglePinnedPanel("outline")} aria-label="固定目录" title="固定目录"><ToolbarIcon name="pin" /></button>}
            </div>
          </div>
          <DocumentOutlineList
            entries={visibleOutlineEntries}
            followActive
            activeOutlineIndex={activeOutlineIndex}
            outlineBaseLevel={outlineBaseLevel}
            listRef={outlineListRef}
            onToggleFold={toggleOutlineTreeHeading}
            onJump={jumpToOutlineHeading}
          />
        </nav>
      );
  const blockMenuActions = (): BlockMenuAction[] => {
    if (!blockMenu || editor.state.doc !== blockMenu.doc) return [];
    const { position, trigger } = blockMenu;
    const node = editor.state.doc.nodeAt(position);
    if (!node) return [];
    const headingHref = node.type.name === "heading" ? headingHrefAt(blockMenu.doc, position) : undefined;
    const end = position + node.nodeSize;
    const target = () => node.isLeaf ? editor.commands.setNodeSelection(position) : editor.commands.setTextSelection(TextSelection.near(editor.state.doc.resolve(position + 1)).from);
    const bookmark = bookmarks.find(item => item.position >= position && item.position < end);
    const actions: BlockMenuAction[] = [
      ...(["formatted", "markdown", "text"] as const).map((mode, index) => ({ label: ["复制内容", "复制 Markdown", "复制纯文本"][index], run: () => {
        void copyDocumentBlock(editor.state.doc, position, mode).then(() => setCopyBlockNotice("已复制此块"), () => setCopyBlockNotice("复制块失败，请重试"));
      } })),
      ...(headingHref ? [{ label: "复制标题锚点", run: () => {
        void copyToClipboard(headingHref, { reportFailure: true }).then(() => setCopyBlockNotice("已复制标题锚点"), () => setCopyBlockNotice("复制标题锚点失败，请重试"));
      } }] : []),
      ...(workspaceHost?.references === false ? [] : [{ label: "复制块引用", run: () => { void copyReference("block", position); } }]),
      { label: bookmark ? "取消块书签" : "添加块书签", disabled: !bookmark && node.isLeaf, run: () => { if (bookmark) removeBookmark(editor, bookmark.id); else { target(); toggleBookmark(editor); } } },
      { label: "打开块模式", run: () => openBlockWorkspace(editor, position, trigger) },
      { label: "选择多个块", run: () => setSelectedBlockIndexes(new Set([editor.state.doc.resolve(position).index(0)])) },
    ];
    if (node.type.name === "heading") actions.push({ label: "折叠 / 展开本节", run: () => toggleEditorHeadingFromGutter(position) });
    else if (["codeBlock", "blockquote", "htmlDetails"].includes(node.type.name)) actions.push({ label: "折叠 / 展开此块", run: () => {
      const dom = editor.view.nodeDOM(position);
      if (!(dom instanceof HTMLElement)) return;
      const toggle = node.type.name === "htmlDetails" ? dom.querySelector<HTMLElement>(".nr-details-summary") : dom.querySelector<HTMLElement>('.document-toc-collapse-toggle, .code-block-toolbar button[aria-label^="折叠"], .code-block-toolbar button[aria-label^="展开"], .blockquote-toolbar button[aria-label^="折叠"], .blockquote-toolbar button[aria-label^="展开"]');
      toggle?.click();
    } });
    const blockDOM = editor.view.nodeDOM(position);
    const specific = blockReadingActions(blockDOM instanceof HTMLElement ? blockDOM : null, node.type.name).map(action => ({ ...action, run: () => { action.run(); if (!readonly) editor.view.focus(); } }));
    if (!readonly) {
      const writable = () => !editor.isDestroyed && !readonlyRef.current && editor.isEditable && editor.state.doc === blockMenu.doc;
      const commit = (tr: Transaction, keepMenuFocus = false) => {
        if (!writable()) return;
        editor.view.dispatch(closeHistory(tr));
        editor.view.dispatch(closeHistory(editor.state.tr));
        if (!keepMenuFocus) editor.view.focus();
        setBlockMenu({ ...blockMenu, doc: editor.state.doc });
      };
      specific.push(...blockEditingActions({ editor, node, position, commit, runCommand: command => {
        if (!writable()) return;
        editor.view.dispatch(closeHistory(editor.state.tr));
        command();
        editor.view.dispatch(closeHistory(editor.state.tr));
        editor.view.focus();
      } }));
    }
    actions.push(...blockSpecificMenu(specific));
    const editStart = actions.length;
    if (!readonly) {
      const insert = (at: number, content: Record<string, unknown>) => editor.chain().insertContentAt(at, content).focus().run();
      const epoch = blockEditContextRef.current.epoch;
      const writable = () => !editor.isDestroyed && blockEditContextRef.current.epoch === epoch && blockEditContextRef.current.active && !readonlyRef.current && editor.isEditable && editor.state.doc === blockMenu.doc;
      const finishEdit = (tr: Transaction) => {
        editor.view.dispatch(closeHistory(tr).scrollIntoView());
        editor.view.dispatch(closeHistory(editor.state.tr));
        editor.view.focus();
      };
      const insertParagraph = (at: number) => {
        const tr = editor.state.tr.insert(at, editor.schema.nodes.paragraph.create());
        finishEdit(tr.setSelection(TextSelection.create(tr.doc, at + 1)));
      };
      const pasteBlocks = async (at: number) => {
        try {
          const { text, html } = await readClipboardContent();
          if (!writable()) { setCopyBlockNotice("正文状态已变化，请重新粘贴"); return; }
          const cut = clipboardCutBlock(html);
          const fragment = cut ? Fragment.from(editor.schema.nodeFromJSON(cut.node.toJSON())) : await clipboardBlockFragment(editor.schema, text, html);
          if (!writable()) { setCopyBlockNotice("正文状态已变化，请重新粘贴"); return; }
          if (!fragment.size) { setCopyBlockNotice("剪贴板为空"); return; }
          const tr = editor.state.tr.insert(at, fragment);
          // Restore identities only in their original document and only while
          // the cut targets are still absent. A second paste creates a copy.
          if (cut?.noteId === noteId) {
            const currentAnchors = referenceAnchorPluginKey.getState(editor.state)?.anchors ?? [];
            const anchors = cut.anchors.filter(anchor => currentAnchors.some(item => item.id === anchor.id && item.deleted)).map(anchor => ({ ...anchor, from: at + anchor.from, to: at + anchor.to, deleted: false }));
            if (anchors.length) tr.setMeta(referenceAnchorPluginKey, anchors);
            const currentBookmarks = documentBookmarkPluginKey.getState(editor.state)?.bookmarks ?? [];
            const added = cut.bookmarks.filter(bookmark => !currentBookmarks.some(item => item.id === bookmark.id)).map(bookmark => ({ ...bookmark, position: at + bookmark.position }));
            if (added.length) tr.setMeta(documentBookmarkPluginKey, { type: "transfer", add: added });
          }
          tr.setSelection(Selection.near(tr.doc.resolve(at + fragment.size), -1));
          finishEdit(tr);
          setCopyBlockNotice("已粘贴块");
        } catch { setCopyBlockNotice("粘贴块失败，请检查剪贴板权限后重试"); }
      };
      const cut = async () => {
        const token = crypto.randomUUID();
        const anchors = (referenceAnchorPluginKey.getState(editor.state)?.anchors ?? []).filter(anchor => !anchor.deleted && anchor.from >= position && anchor.from < end && anchor.to <= end).map(anchor => ({ ...anchor, from: anchor.from - position, to: anchor.to - position }));
        const cutBookmarks = (documentBookmarkPluginKey.getState(editor.state)?.bookmarks ?? []).filter(bookmark => bookmark.position >= position && bookmark.position < end).map(bookmark => ({ ...bookmark, position: bookmark.position - position }));
        try {
          await copyDocumentBlock(blockMenu.doc, position, "formatted", { token });
          if (!writable()) { setCopyBlockNotice("已复制；正文状态已变化，未删除原块"); return; }
          const tr = editor.state.tr.delete(position, end).setMeta(documentBookmarkPluginKey, { type: "transfer", removeIds: cutBookmarks.map(bookmark => bookmark.id) });
          if (anchors.length) tr.setMeta(referenceAnchorPluginKey, anchors.map(anchor => {
            const from = tr.mapping.map(position + anchor.from, 1);
            return { ...anchor, from, to: Math.max(from, tr.mapping.map(position + anchor.to, -1)), deleted: true };
          }));
          finishEdit(tr);
          rememberCutBlock({ token, noteId, node, anchors, bookmarks: cutBookmarks });
          setCopyBlockNotice("已剪切此块");
        } catch { setCopyBlockNotice("剪切失败，原块已保留，请重试"); }
      };
      const applyFormat = (format: BlockTextFormat, value?: string) => {
        if (!writable()) return;
        const tr = formatBlockText(editor.state.tr, position, format, value);
        if (tr.docChanged) preserveReadingPositions(() => finishEdit(tr));
      };
      const canFormat = (() => {
        let eligible = false;
        node.descendants((child, _offset, parent) => {
          if (child.isText && parent?.type.allowsMarkType(editor.schema.marks.textStyle) && !child.marks.some(mark => mark.type.name === "code")) eligible = true;
        });
        return eligible;
      })();
      actions.push(
        { label: "粗体", disabled: !canFormat, run: () => applyFormat("bold") },
        { label: "斜体", disabled: !canFormat, run: () => applyFormat("italic") },
        { label: "文字字号", disabled: !canFormat, run: () => {}, children: [
          { label: "默认字号", run: () => applyFormat("fontSize", "") },
          ...[12, 14, 16, 18, 20, 24, 28, 32].map(size => ({ label: `${size}px`, run: () => applyFormat("fontSize", `${size}`) })),
        ] },
        { label: "文字颜色", disabled: !canFormat, run: () => {}, children: [
          { label: "默认颜色", run: () => applyFormat("color", "") },
          { label: "自定义颜色", run: () => {}, colorControl: { value: "#333333", apply: value => applyFormat("color", value) } },
        ] },
        { label: "清除文字样式", run: () => finishEdit(clearBlockTextStyles(editor.state.tr, position)) },
        { label: "在本块前粘贴块", run: () => { void pasteBlocks(position); } },
        { label: "在本块后粘贴块", run: () => { void pasteBlocks(end); } },
        { label: "剪切此块", run: () => { void cut(); } },
        { label: "在上方插入段落", run: () => insertParagraph(position) },
        { label: "在下方插入段落", run: () => insertParagraph(end) },
        { label: "复制副本", run: () => insert(end, node.toJSON()) },
        { label: "增加缩进", run: () => { target(); changeSelectedBlockIndent(1); } },
        { label: "减少缩进", run: () => { target(); changeSelectedBlockIndent(-1); } },
      );
      if (["paragraph", "heading"].includes(node.type.name)) {
        const conversions: BlockMenuAction[] = [{ label: "普通段落", run: () => { target(); editor.chain().focus().setParagraph().run(); } }];
        for (const level of [1, 2, 3, 4, 5, 6] as const) conversions.push({ label: `H${level}`, run: () => { target(); editor.chain().focus().setHeading({ level }).run(); } });
        conversions.push({ label: "引用块", run: () => { target(); editor.chain().focus().wrapIn("blockquote").run(); } });
        conversions.push({ label: "无序列表", run: () => { target(); editor.chain().focus().toggleBulletList().run(); } });
        conversions.push({ label: "有序列表", run: () => { target(); editor.chain().focus().toggleOrderedList().run(); } });
        actions.push({ label: "转换类型", run: () => {}, children: conversions });
      }
    }
    const isolate = (action: BlockMenuAction): BlockMenuAction => ({ ...action,
      children: action.children?.map(isolate),
      run: () => {
        if (readonly || !editor.isEditable || editor.state.doc !== blockMenu.doc) return;
        editor.view.dispatch(closeHistory(editor.state.tr));
        action.run();
        editor.view.dispatch(closeHistory(editor.state.tr));
      },
    });
    const menu = actions.map((action, index) => index >= editStart ? isolate(action) : action);
    if (!readonly) menu.push({ label: "删除此块", danger: true, run: () => {
      if (deleteBlocks(blockMenu.doc, [position])) editor.view.focus();
    } });
    return menu;
  };
  const visibleReadingAnnotations = readonly ? annotations : [];
  const bookmarkPanelItems = sortedPanelItems([
    ...bookmarks.map(bookmark => ({ kind: "bookmark" as const, id: bookmark.id, position: bookmark.position, text: bookmark.label || bookmark.preview, date: bookmark.createdAt, bookmark })),
    ...visibleReadingAnnotations.map(annotation => ({ kind: "annotation" as const, id: annotation.id, position: annotation.from, text: annotation.note || annotation.exact, date: annotation.createdAt, annotation })),
  ], bookmarkDisplayConfig, item => item.text, item => item.date, item => item.id);
  const bookmarkPanelTotal = bookmarks.length + visibleReadingAnnotations.length;
  const jumpToReadingAnnotation = (annotation: ReadingAnnotation) => {
    setBookmarkOpen(false);
    const reveal = () => {
      const marker = [...editor.view.dom.querySelectorAll<HTMLElement>("[data-reading-annotation]")]
        .find(element => element.dataset.readingAnnotation === annotation.id);
      marker?.scrollIntoView({ block: "center", behavior: "smooth" });
      revealReadingAnnotation(annotation, marker);
    };
    const marker = [...editor.view.dom.querySelectorAll<HTMLElement>("[data-reading-annotation]")]
      .find(element => element.dataset.readingAnnotation === annotation.id);
    if (!marker) {
      editor.commands.setTextSelection({ from: annotation.from, to: annotation.to });
      window.requestAnimationFrame(reveal);
    } else reveal();
  };
  const bookmarkPanel = bookmarkOpen && (
        <nav
          ref={bookmarkPanelRef}
          className={`document-bookmark-panel${bookmarkPanelTotal ? "" : " is-empty"}`}
          style={desktopPanels.pinned("bookmark") ? undefined : documentPanelStyle}
          data-document-preview={!isMobileToolbarViewport && !desktopPanels.pinned("bookmark") || undefined}
          onPointerEnter={desktopPanels.cancel} onPointerLeave={desktopPanels.leave}
          aria-label={annotationsEnabled ? "文档书签与高亮标注" : "文档书签"}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="document-bookmark-header">
            <div className="document-bookmark-heading"><DocumentPanelTitle label={bookmarkPanelLabel} pinned={!isMobileToolbarViewport && desktopPanels.pinned("bookmark")} onCollapse={() => togglePinnedPanel("bookmark")} /></div>
            <div className="document-bookmark-header-actions">
              <PanelDisplayTools target="bookmarks" disabled={!bookmarkPanelTotal} handlers={{ "bookmarks.reveal-current": () => { const position = bookmarkCursorPosition; const nearest = bookmarkPanelItems.reduce<(typeof bookmarkPanelItems)[number] | undefined>((current, item) => !current || Math.abs(item.position - position) < Math.abs(current.position - position) ? item : current, undefined); revealPanelItem(bookmarkDisplayListRef.current, nearest?.id); } }} />
              {!currentBookmark && <button className="document-bookmark-add" type="button" onClick={toggleCurrentBookmark}
                aria-label="添加当前位置书签">添加</button>}
              {!isMobileToolbarViewport && !desktopPanels.pinned("bookmark") && <button type="button" className="btn-icon document-panel-pin-button" onClick={() => togglePinnedPanel("bookmark")} aria-label="固定书签" title="固定书签"><ToolbarIcon name="pin" /></button>}
              {bookmarkDisplayConfig?.showCounts !== false && <span className="document-bookmark-count">{bookmarkPanelTotal} 项</span>}
            </div>
          </div>
          {bookmarkPanelTotal > 0 && <div className="document-bookmark-list" ref={bookmarkDisplayListRef} data-panel-display={bookmarkDisplayConfig ? "plugin" : undefined} style={panelDisplayStyle(bookmarkDisplayConfig) as React.CSSProperties}>
            {bookmarkPanelItems.map(item => item.kind === "bookmark" ? <DocumentBookmarkRow
                key={`bookmark:${item.id}`}
                bookmark={item.bookmark}
                display={bookmarkDisplayConfig}
                blockNumber={bookmarkBlockNumber(item.bookmark)}
                current={currentBookmark?.id === item.id}
                mobile={isMobileToolbarViewport}
                open={openBookmarkActionsId === item.id}
                onOpenChange={setOpenBookmarkActionsId}
                onJump={() => jumpToBookmark(item.bookmark)}
                onEdit={() => editBookmarkLabel(item.bookmark)}
                onDelete={() => removeBookmark(editor, item.id)}
              /> : <button key={`annotation:${item.id}`} type="button" className="document-bookmark-item reading-annotation-panel-row"
                data-bookmark-id={item.id} data-drawer-swipe-item title={item.annotation.note || item.annotation.exact}
                onClick={() => jumpToReadingAnnotation(item.annotation)}>
                <span className="reading-panel-kind" aria-hidden="true">▰</span>
                {bookmarkDisplayConfig?.showMetadata && <span className="document-bookmark-index">{bookmarkBlockNumber({ id: item.id, position: item.position, preview: item.annotation.exact, createdAt: item.date })}</span>}
                <span>{item.text.length > 140 ? `${item.text.slice(0, 140)}…` : item.text}</span>
              </button>)}
          </div>
          }
        </nav>
      );

  const renderDocumentHeader = () => <>
        <DocumentTitleBar ref={titleRef}>
          {titleSecurityAction}
          {onReadonlyChange ? (
            <DocumentAccessToggle readonly={Boolean(readonly)}
              type="button"
              className={readonlyChangeNotice ? "readonly-change-confirmed" : undefined}
              data-document-readonly={readonly}
              aria-pressed={readonly}
              disabled={readonlyChangeBusy}
              onClick={async () => {
                if (readonlyChangeBusy) return;
                blockEditContextRef.current.epoch += 1;
                setReadonlyChangeBusy(true);
                try {
                  await onReadonlyChange(!readonly);
                  setReadonlyChangeNotice(true);
                } finally {
                  setReadonlyChangeBusy(false);
                }
              }}
              title={readonly ? "点击设为可编辑" : "点击设为只读"}
              aria-label={readonly ? "点击设为可编辑" : "点击设为只读"}
             />
          ) : readonly ? (
            <span className="note-readonly-badge" data-document-readonly="true" title="只读"><ToolbarIcon name="lock" /></span>
          ) : null}
          <DocumentTitleField modified={workspaceHost?.modified} title={title || "无标题"} value={localTitle} inputRef={titleInputRef}
            properties={workspaceHost?.titleProperties}
            revealOnClick={workspaceHost?.titleRevealOnClick}
            preview={workspaceHost?.titleEditable === false || mobileTitleBar && (focusMode || Boolean(readonly))}
            readonly={Boolean(readonly) || unifiedTitleBar && focusMode}
            className={saveIssue ? `note-title-save-${saveIssue}` : ""}
            onOpenProperties={mobileTitleBar && !readonly ? undefined : (workspaceHost?.onOpenProperties ?? onOpenProperties)} onFinish={finishTitleDraft}
            onValueChange={value => { setLocalTitle(value); if (!workspaceHost?.onRename) onTitleChange(value); }}
            onCommit={workspaceHost?.onRename} onEnter={() => editor.view.focus()}
            info={workspaceHost?.info ?? (documentCreatedAt && documentUpdatedAt ? { title: localTitle || "无标题", content, createdAt: documentCreatedAt, updatedAt: documentUpdatedAt, lastAccessedAt: documentLastAccessedAt, readonly, docType: documentType, tags, path: documentPath } : undefined)} />
          {readonlyChangeNotice && <div className="readonly-change-notice" role="status" aria-live="polite"><span>{readonly ? "已设置为只读" : "已设置为可编辑"}</span></div>}
          {saveIssue && <button type="button" className="focus-btn workspace-error-indicator" aria-label="查看保存错误详情" title="查看保存错误详情" onClick={onOpenSaveIssue}><ToolbarIcon name="warning" /></button>}
          {!showLineNumbers && selectedBlockIndexes.size === 0 && (
            <button type="button" className="focus-btn readonly-copy-block" title="块级操作" aria-label="块级操作" data-title-block-menu="true" aria-haspopup="menu" aria-expanded={blockMenu !== null} onMouseDown={(event) => event.preventDefault()} onClick={event => openCurrentBlockMenu(event.currentTarget)}><ToolbarIcon name="copy" /></button>
          )}
          {pdfExcerptSource && onOpenPdfExcerpt && (
            <button
              type="button"
              className="focus-btn pdf-excerpt-source-button"
              onClick={() => onOpenPdfExcerpt(pdfExcerptSource)}
              title={`返回 ${pdfExcerptSource.pdfName} 第 ${pdfExcerptSource.page} 页`}
            >PDF · {pdfExcerptSource.page}</button>
          )}
          {epubExcerptSource && onOpenEpubExcerpt && (
            <button type="button" className="focus-btn pdf-excerpt-source-button" onClick={() => onOpenEpubExcerpt(epubExcerptSource)} title={`返回 ${epubExcerptSource.epubName} · ${epubExcerptSource.chapterTitle}`}>EPUB · {epubExcerptSource.chapter}</button>
          )}
          {documentViewToggle}
          {documentOutline.length > 0 && (
            <div className="document-outline-control">
              <button
                ref={outlineTriggerRef}
              onPointerDown={event => desktopPanels.startDockDrag("outline", event.nativeEvent)} data-document-panel-trigger="outline" data-pinned={desktopPanels.pinned("outline") || undefined}
              onPointerEnter={event => desktopPanels.enter("outline", event.pointerType)} onPointerLeave={desktopPanels.leave}
                className={`focus-btn document-outline-toggle ${outlineOpen ? "active" : ""}`}
                onClick={(event) => {
                  event.stopPropagation();
                  outlineCommand.run();
                }}
                title="文档目录"
                aria-label="文档目录"
                aria-expanded={outlineCommand.checked}
                type="button"
              ><FocusModeIcon name="outline" /></button>
            </div>
          )}
          <button
            ref={bookmarkTriggerRef}
            onPointerDown={event => desktopPanels.startDockDrag("bookmark", event.nativeEvent)} data-document-panel-trigger="bookmark" data-pinned={desktopPanels.pinned("bookmark") || undefined}
            onPointerEnter={event => desktopPanels.enter("bookmark", event.pointerType)} onPointerLeave={desktopPanels.leave}
            className={`focus-btn document-bookmark-toggle ${bookmarkOpen ? "active" : ""}`}
            onClick={(event) => {
              event.stopPropagation();
              bookmarksCommand.run();
            }}
            title={bookmarkPanelTotal > 0 ? `${bookmarkPanelLabel}（${bookmarkPanelTotal}）` : "添加书签"}
            aria-label="文档书签"
            aria-expanded={bookmarksCommand.checked}
            type="button"
          ><FocusModeIcon name="bookmark" />{bookmarkPanelTotal > 0 && <span className="focus-bookmark-count" aria-hidden="true">{bookmarkPanelTotal > 99 ? "99+" : bookmarkPanelTotal}</span>}</button>
          <MoreToolsButton className="focus-btn" title={shortcutTitle("view.tools", "更多工具")} expanded={focusToolbarExpanded} onToggle={() => setToolbarExpandedPreference(!focusToolbarExpanded)} />
          {workspaceHost?.panelSideToggle !== false && <PanelSideToggle />}
          {workspaceHost?.titleActions}
          {!statusBar.navigationInStatus && workspaceHost?.navigationControls}
          {isMobileToolbarViewport && <button
            className={`focus-btn document-focus-toggle ${focusMode ? "active" : ""}`}
            onClick={() => { onFocusModeChange?.(!focusMode); }}
            title={focusMode ? "退出专注模式" : "专注模式"}
            type="button"
          >
            <ToolbarIcon name={focusMode ? "compress" : "expand"} />
          </button>}
        </DocumentTitleBar>
  </>;
  const renderDocumentTags = () => <>
        {/* ── 标签区 ── */}
        {tags.length > 0 && <div className="tag-bar">
          {tags.map((t) => (
            <span key={t} className="tag-chip">
              {t}
              {!readonly && <button className="tag-chip-remove" onClick={() => removeTag(t)}>×</button>}
            </span>
          ))}
          {!readonly && <input
            className="tag-input"
            placeholder={tags.length === 0 ? "添加标签..." : ""}
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={handleTagKeyDown}
            onBlur={() => {
              if (tagInput.trim()) {
                addTag(tagInput);
                setTagInput("");
              }
            }}
          />}
        </div>}
  </>;
  return (
    <DocumentOutlineContext.Provider value={tocContext}><div
      ref={noteEditorRef}
      className={`note-editor ${readonly ? "note-editor-readonly" : ""} ${cjkLatinSpacing ? "editor-auto-cjk-spacing" : ""} ${cjkLatinSpacing && !nativeCjkLatinSpacing ? "editor-cjk-spacing-fallback" : ""} ${showLineNumbers ? "show-line-numbers" : ""} ${focusMode ? "focus-mode" : ""} ${focusToolbarExpanded ? "focus-toolbar-expanded" : ""} ${!highlightActiveLine ? "no-active-line" : ""} ${showCodeLineNumbers ? "show-code-line-numbers" : ""} ${desktopPanelClass(desktopPanels, documentOutline.length > 0)}`}
      style={desktopPanelStyle(desktopPanels)}
      onPasteCapture={handlePaste}
      onDrop={handleDrop}
      onBeforeInputCapture={(event) => {
        if (!readonlyRef.current) return;
        // 正文只读不应阻止搜索框等独立输入框接收文字。
        if (!(event.target instanceof Node) || !editor.view.dom.contains(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onClickCapture={(event) => {
        if (readonly && focusMode && event.detail >= 3
          && performance.now() < suppressReadonlyDoubleClickUntilRef.current
          && event.target instanceof Node && editor.view.dom.contains(event.target)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onMouseDownCapture={(event) => {
        if (useCustomContextMenu && (event.button === 2 || event.button === 0 && event.ctrlKey && isMacPlatform())
          && event.target instanceof Node && editor.view.dom.contains(event.target)) { rememberContextSelection(); event.preventDefault(); return; }
        if (readonly && focusMode && readonlyHeadingFoldInFocusMode && event.button === 0
          && event.detail >= 3 && performance.now() < suppressReadonlyDoubleClickUntilRef.current
          && event.target instanceof Node && editor.view.dom.contains(event.target)) {
          readonlyTouchPointerRef.current = null;
          readonlyLastTapRef.current = null;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        preventReadonlyTableResize(event);
        // Prevent the second press's native word-selection/scroll before it
        // starts. Clearing selection after folding is too late for WebKit's
        // deferred selection scroll, which can override a new reading gesture.
        // The first press remains native, including drag selection and copy.
        if (!event.defaultPrevented && readonly && focusMode && readonlyHeadingFoldInFocusMode
          && event.button === 0 && event.detail === 2
          && event.target instanceof Element
          && !event.target.closest("a,button,input,textarea,select,.flow-block-content")) {
          const section = readonlyHeadingSectionAtPoint(event.target, event.clientX, event.clientY);
          if (section && section.end > section.headingEnd) event.preventDefault();
        }
      }}
      onKeyDownCapture={(event) => {
        if (!(event.target instanceof Node) || !editor.view.dom.contains(event.target)) return;
        contextSelectionRef.current = null;
        toolbarSelectionRef.current = null;
        toolbarCellSelectionRef.current = null;
        setToolbarSelectionHighlight(editor, null);
      }}
      onPointerDownCapture={(event) => {
        if (useCustomContextMenu && (event.button === 2 || event.button === 0 && event.ctrlKey && isMacPlatform())
          && event.target instanceof Node && editor.view.dom.contains(event.target)) { rememberContextSelection(true); event.preventDefault(); return; }
        if (event.button === 0) { contextSelectionRef.current = null; lastReadonlySelectionRef.current = null; }
        if (event.target instanceof Element && event.target.closest(".flow-block-content")) return;
        if (!(event.target instanceof Element) || !event.target.closest(".ProseMirror")) return;
        if (readonly) readonlyCopyPosition.current = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
        toolbarSelectionRef.current = null;
        toolbarCellSelectionRef.current = null;
        setToolbarSelectionHighlight(editor, null);
      }}
      onPointerUpCapture={() => {
        const range = readNativeAnnotationSelection();
        if (range) lastReadonlySelectionRef.current = range;
      }}
      onKeyUpCapture={(event) => {
        if (!readonly || !(event.shiftKey || event.key.startsWith("Arrow"))) return;
        const range = readNativeAnnotationSelection();
        if (range) lastReadonlySelectionRef.current = range;
      }}
    >
      {focusMode && !unifiedTitleBar && (
        <FocusModeBar key={noteId} target={focusToolbarTarget} onOpenProperties={readonly || focusToolbarTarget ? (workspaceHost?.onOpenProperties ?? onOpenProperties) : undefined} title={localTitle || "无标题"} leading={onReadonlyChange && (
          <button type="button" className={`focus-readonly-toggle${readonlyChangeNotice ? " readonly-change-confirmed" : ""}`} data-document-readonly={readonly} aria-pressed={readonly}
            title={readonly ? "点击设为可编辑" : "点击设为只读"}
            aria-label={readonly ? "点击设为可编辑" : "点击设为只读"}
            disabled={readonlyChangeBusy}
            onClick={async () => {
              if (readonlyChangeBusy) return;
              blockEditContextRef.current.epoch += 1;
              setReadonlyChangeBusy(true);
              try {
                await onReadonlyChange(!readonly);
                        setReadonlyChangeNotice(true);
              } finally { setReadonlyChangeBusy(false); }
            }}
          ><ToolbarIcon name={readonly ? "lock" : "unlock"} /></button>
        )}>
          {pdfExcerptSource && onOpenPdfExcerpt && (
            <button
              type="button"
              onClick={() => onOpenPdfExcerpt(pdfExcerptSource)}
              title={`返回 ${pdfExcerptSource.pdfName} 第 ${pdfExcerptSource.page} 页`}
              aria-label={`返回 PDF 第 ${pdfExcerptSource.page} 页`}
            ><FocusModeIcon name="pdf" /><span className="focus-source-position" aria-hidden="true">{pdfExcerptSource.page}</span></button>
          )}
          {epubExcerptSource && onOpenEpubExcerpt && (
            <button type="button" onClick={() => onOpenEpubExcerpt(epubExcerptSource)} title={`返回 ${epubExcerptSource.epubName} · ${epubExcerptSource.chapterTitle}`} aria-label={`返回 EPUB 第 ${epubExcerptSource.chapter} 章`}><FocusModeIcon name="epub" /><span className="focus-source-position" aria-hidden="true">{epubExcerptSource.chapter}</span></button>
          )}
          {documentViewToggle}
          {documentOutline.length > 0 && (
            <button
              ref={focusOutlineTriggerRef}
              onPointerDown={event => desktopPanels.startDockDrag("outline", event.nativeEvent)} data-document-panel-trigger="outline" data-pinned={desktopPanels.pinned("outline") || undefined}
              onPointerEnter={event => desktopPanels.enter("outline", event.pointerType)} onPointerLeave={desktopPanels.leave}
              type="button"
              className={outlineOpen ? "active" : undefined}
              aria-expanded={outlineCommand.checked}
              onClick={(event) => {
                event.stopPropagation();
                outlineCommand.run();
              }}
              title="文档目录"
              aria-label="文档目录"
            ><FocusModeIcon name="outline" /></button>
          )}
          <button
            ref={focusBookmarkTriggerRef}
            onPointerDown={event => desktopPanels.startDockDrag("bookmark", event.nativeEvent)} data-document-panel-trigger="bookmark" data-pinned={desktopPanels.pinned("bookmark") || undefined}
            onPointerEnter={event => desktopPanels.enter("bookmark", event.pointerType)} onPointerLeave={desktopPanels.leave}
            type="button"
            className={bookmarkOpen ? "active" : undefined}
            aria-expanded={bookmarksCommand.checked}
            onClick={(event) => {
              event.stopPropagation();
              bookmarksCommand.run();
            }}
            title={bookmarkPanelTotal > 0 ? `${bookmarkPanelLabel}（${bookmarkPanelTotal}）` : "添加书签"}
            aria-label="文档书签"
          ><FocusModeIcon name="bookmark" />{bookmarkPanelTotal > 0 && <span className="focus-bookmark-count" aria-hidden="true">{bookmarkPanelTotal > 99 ? "99+" : bookmarkPanelTotal}</span>}</button>
          {!showLineNumbers && selectedBlockIndexes.size === 0 && <button type="button" title="块级操作" aria-label="块级操作" data-title-block-menu="true" aria-haspopup="menu" aria-expanded={blockMenu !== null} onMouseDown={(event) => event.preventDefault()} onClick={event => openCurrentBlockMenu(event.currentTarget)}><ToolbarIcon name="copy" /></button>}
          {(
            <><MoreToolsButton expanded={focusToolbarExpanded} title={shortcutTitle("view.tools", "更多工具")} onToggle={() => {
              setOutlineOpen(false);
              setBookmarkOpen(false);
              setToolbarExpandedPreference(!focusToolbarExpanded);
            }} />{workspaceHost?.panelSideToggle !== false && <PanelSideToggle />}</>
          )}{workspaceHost?.titleActions}
          {!statusBar.navigationInStatus && workspaceHost?.navigationControls}
          <button
            type="button"
            onClick={() => {
              setOutlineOpen(false);
              setBookmarkOpen(false);
                    onFocusModeChange?.(false);
            }}
            title="退出专注模式"
            aria-label="退出专注模式"
          ><FocusModeIcon name="exit" /></button>
        </FocusModeBar>
      )}
      {editorFindOpen && <DocumentFindPanel viewportRef={scrollRef} anchor={toolAnchor} inputRef={editorFindInputRef} query={editorFindQuery} onQueryChange={setEditorFindQuery}
        options={findControls.options} onOptionsChange={findControls.setOptions} count={searchMatches.length} activeIndex={activeSearchMatch} error={editorFindError}
        onNavigate={navigateEditorFind} onClose={() => { flushSync(() => closeEditorFind()); focusDocumentBody(); }}
        replace={readonly ? undefined : { open: editorReplaceOpen, onToggle: () => setEditorReplaceOpen(open => !open), value: editorReplaceValue,
          onChange: value => { setEditorReplaceValue(value); setEditorReplaceMessage(""); }, inputRef: editorReplaceInputRef,
          onReplace: replaceEditorText, onUndo: () => { editor.commands.undo(); }, message: editorReplaceMessage }} />}
      {lineJumpOpen && <DocumentBlockJumpPanel viewportRef={scrollRef} anchor={toolAnchor} inputRef={lineJumpInputRef} value={lineJumpValue} count={Math.max(gutterBlockCount, editor.state.doc.childCount)} error={lineJumpError}
        onChange={value => { setLineJumpValue(value); setLineJumpError(null); }} onSubmit={submitLineJump} onClose={dismissLineJump} />}
      <DocumentPanelDrawer
        enabled={isMobileToolbarViewport}
        presentation={panelPresentation}
        panel={bookmarkOpen ? "bookmark" : outlineOpen && documentOutline.length > 0 ? "outline" : null}
        hasOutline={documentOutline.length > 0}
        onSelect={(panel) => {
          if (panel === "outline") openDocumentOutline("drawer");
          else openDocumentBookmarks("drawer");
        }}
        onClose={() => { setOutlineOpen(false); setBookmarkOpen(false); }}
      >
      {isMobileToolbarViewport ? <>{outlinePanel}{bookmarkPanel}</> : <DesktopDocumentPanels controller={desktopPanels} bookmarkEmpty={bookmarkPanelTotal === 0} outline={outlinePanel} bookmark={bookmarkPanel} />}
      </DocumentPanelDrawer>
      {(workspaceHost?.separateTitle || !isMobileToolbarViewport) && <div className="document-render-header">{renderDocumentHeader()}</div>}
      {workspaceHost?.afterTitle}
      {/* ── 标题 + 标签 + 工具栏 + 编辑器（滚动区域）── */}
      <div aria-label={workspaceHost?.bodyLabel} className={`note-editor-scroll ${workspaceHost?.bodyClassName ?? ""}`} ref={scrollRef}>
        <div className="note-editor-sticky">
          {/* ── 标题 ── */}
        {!workspaceHost?.separateTitle && isMobileToolbarViewport && renderDocumentHeader()}
        {renderDocumentTags()}
        {/* ── 工具栏 ── */}
        {readonly && focusToolbarExpanded && <DocumentReadingToolbar active={documentActive} toolbarRef={toolbarRef} headingLevels={headingSections.map(section => section.level)}
          findCommand={findCommand} jumpCommand={jumpCommand}
          collapseCommand={collapseCommand} expandCommand={expandCommand}
          onFoldLevel={level => {
            cancelReadonlyHeadingAnchor(); allHeadingFoldRoundTripRef.current = null;
            const sections = extractHeadingSections(editor.state.doc), root = scrollRef.current;
            const anchor = root ? captureEditorViewportAnchor(editor, root) : null;
            editor.view.dispatch(editor.state.tr.setMeta(headingFoldPluginKey, { type: "set", keys: sections.filter(section => section.level >= level && section.end > section.headingEnd).map(section => section.key) }));
            if (root && anchor) restoreEditorViewportAnchor(editor, root, anchor, sections, getCollapsedHeadingKeys(editor));
          }} onCopy={() => { void handleCopy(); }} canCopy={hasSelection()}
          onExportPdf={workspaceHost?.pdfExport === false ? undefined : handleExportPdf} onExportHtml={handleExportHtml} />}

        {!readonly && (<DocumentToolbar
          ref={attachToolbar}
          className="document-editing-tools"
          onPointerDownCapture={(event) => {
            // Portaled sheets own native touch/scroll handling. React still
            // propagates their events through this toolbar's component tree.
            if (!event.currentTarget.contains(event.target as Node)) return;
            if (!(event.target instanceof Element)) return;
            const button = event.target.closest<HTMLButtonElement>("button");
            if (!button || button.disabled) return;
            if (event.pointerType !== "touch") toolbarSwipedRef.current = false;
            toolbarInteractingRef.current = true;
            // The first tap may move DOM focus away from the editor. Keep the last non-empty
            // selection across opening a dropdown and tapping one of its commands.
            rememberToolbarSelection();
            if (event.pointerType === "touch") dismissNativeSelectionMenu();
          }}
          onTouchStartCapture={(event) => {
            if (!(event.target instanceof Element) || event.target.closest(".menu-dropdown-list")) return;
            const button = event.target.closest<HTMLButtonElement>("button");
            const touch = event.touches[0];
            if (!button || button.disabled || !touch) return;
            toolbarSwipedRef.current = false;
            toolbarTouchRef.current = { x: touch.clientX, y: touch.clientY, left: event.currentTarget.scrollLeft, button, dragged: false };
            toolbarInteractingRef.current = true;
            rememberToolbarSelection();
            dismissNativeSelectionMenu();
            event.preventDefault();
          }}
          onTouchMoveCapture={(event) => {
            const gesture = toolbarTouchRef.current;
            const touch = event.touches[0];
            if (!gesture || !touch) return;
            const dx = touch.clientX - gesture.x;
            const dy = touch.clientY - gesture.y;
            if (Math.hypot(dx, dy) > 6) gesture.dragged = true;
            if (gesture.dragged && Math.abs(dx) >= Math.abs(dy)) {
              event.currentTarget.scrollTo({ left: gesture.left - dx, behavior: "instant" });
            }
          }}
          onTouchEndCapture={(event) => {
            const gesture = toolbarTouchRef.current;
            toolbarTouchRef.current = null;
            if (!gesture) return;
            event.preventDefault();
            if (gesture.dragged) {
              toolbarSwipedRef.current = true;
              toolbarInteractingRef.current = false;
            } else gesture.button.click();
          }}
          onPointerCancelCapture={() => { toolbarInteractingRef.current = false; }}
          onTouchCancelCapture={() => { toolbarTouchRef.current = null; toolbarInteractingRef.current = false; }}
          onChangeCapture={(event) => {
            // Native select/color inputs in the portaled sheet do not dispatch
            // a button click. Restore the text selection before their command.
            if (!(event.target instanceof HTMLSelectElement)
              && !(event.target instanceof HTMLInputElement && event.target.type === "color")) return;
            toolbarInteractingRef.current = true;
            if (toolbarCellSelectionRef.current) {
              editor.view.dispatch(editor.state.tr.setSelection(toolbarCellSelectionRef.current));
            } else if (toolbarSelectionRef.current) {
              editor.commands.setTextSelection(toolbarSelectionRef.current);
            }
            requestAnimationFrame(() => { toolbarInteractingRef.current = false; });
          }}
          onClickCapture={(event) => {
            if (toolbarSwipedRef.current) {
              toolbarSwipedRef.current = false;
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            if (!(event.target instanceof Element) || !event.target.closest("button")) return;
            // Portaled buttons skip the toolbar's native pointer handlers.
            toolbarInteractingRef.current = true;
            const cellSelection = toolbarCellSelectionRef.current;
            const textSelection = toolbarSelectionRef.current;
            if (cellSelection) {
              editor.view.dispatch(editor.state.tr.setSelection(cellSelection));
            } else if (textSelection) {
              editor.commands.setTextSelection(textSelection);
            }
            requestAnimationFrame(() => { toolbarInteractingRef.current = false; });
          }}
        >
          <EditorToolbarContents
            editor={editor} readonly={readonly} saveStatus={saveStatus === "saved" ? undefined : saveStatus}
            history={{ undo: undoCommand, redo: redoCommand }}
            layout={{ showBlankBlockShortcut: isMobileToolbarViewport && renderedFoldGutter, toolbarRef }}
            menus={{
              backgroundOpen, setBackgroundOpen, colorOpen, setColorOpen, sizeOpen, setSizeOpen,
              headingOpen, setHeadingOpen, headingPage, setHeadingPage,
              orderedOpen, setOrderedOpen, blockOpen, setBlockOpen, styleOpen, setStyleOpen,
              clipOpen, setClipOpen, tableOpen, setTableOpen,
              moreOpen, setMoreOpen, closeMore,
              linkOpen, setLinkOpen, linkUrl, setLinkUrl, toggleMobileToolbarMenu,
            }}
            actions={{
              runToolbarFormat, changeSelectedBlockIndent, handleToggleCodeBlock,
              insertBlankBlockAfterCurrent, hasSelection, convertSelectionFromMarkdown,
              setTableSelection, copySelectedTableCells, clearSelectedTableCells, setTableCellAlignment,
              handleCopy, handleCopyBlock, copyReference: workspaceHost?.references === false ? undefined : copyReference, handleCut, handleClipboardPaste, handleExportMarkdown, handleExportPdf: workspaceHost?.pdfExport === false ? undefined : handleExportPdf, handleExportHtml, openEditorReplace,
              toggleCurrentBookmark, openDocumentBookmarks, setLinkDialogUrl, setLinkDialog, setImageDialog,
            }}
            editorFontSize={editorFontSize} onEditorFontSizeChange={onEditorFontSizeChange}
            showCodeLineNumbers={showCodeLineNumbers}
            onCodeLineNumbersChange={(next) => {
              setShowCodeLineNumbers(next);
              // 代码块弹层复用此显示设置；同步写入共享偏好后，已打开的
              // 弹层和下次打开的弹层都会立即采用文档中的行号设置。
              saveBlockWorkspacePreferences({ lineNumbers: next });
            }}
            selectedTableCellCount={selectedTableCellCount}
            hasCurrentBookmark={Boolean(currentBookmark)} bookmarkCount={bookmarks.length}
          />
        </DocumentToolbar>
        )}
        </div>

        {/* ── 编辑器内容 ── */}
        <CopyBlockNotice message={copyBlockNotice} onClose={() => setCopyBlockNotice("")} />
        {blockMenu && documentActive && editor.state.doc === blockMenu.doc && <BlockActionMenu placement={blockMenu.trigger.hasAttribute("data-title-block-menu") ? "below" : "side"} key={blockMenu.position} trigger={blockMenu.trigger} title={`第 ${blockMenu.number} 块`} blockNumber={blockMenu.number} blockType={editor.state.doc.nodeAt(blockMenu.position)?.type.name} actions={blockMenuActions()} onClose={closeBlockMenu} />}
        {selectedBlockIndexes.size > 0 && (() => {
          const count = selectedIndexes().length;
          return count > 0 ? <><div className="block-selection-toolbar" role="toolbar" aria-label="块级操作">
            <strong>{count} 块</strong>
            <div className="block-selection-actions"><button type="button" title="复制" aria-label="复制" onClick={() => void copySelectedBlocks()}><ToolbarIcon name="copy" /></button>
            {count === 1 && workspaceHost?.references !== false && <button type="button" title="复制块引用" aria-label="复制块引用" onClick={() => void copyReference("block", blockRangeAtIndex(selectedIndexes()[0]).from)}><ToolbarIcon name="link" /></button>}
            {!readonly && <>
              <button ref={blockEditButtonRef} type="button" title="编辑" aria-label="编辑" onClick={() => editSelectedBlock(blockEditButtonRef.current)}><ToolbarIcon name="rename" /></button>
              <button type="button" title="剪切" aria-label="剪切" onClick={() => void removeSelectedBlocks(true)}><ToolbarIcon name="cut" /></button>
              <button type="button" title="删除所选块" aria-label="删除所选块" onClick={() => void removeSelectedBlocks()}><ToolbarIcon name="trash" /></button>
              <button type="button" title="清除文字样式" aria-label="清除文字样式" onClick={clearSelectedBlockStyles}><ToolbarIcon name="erase" /></button>
              <button type="button" title="粗体" aria-label="粗体" onClick={() => formatSelectedBlocks("bold")}><ToolbarIcon name="bold" /></button>
              <button type="button" title="斜体" aria-label="斜体" onClick={() => formatSelectedBlocks("italic")}><ToolbarIcon name="italic" /></button>
              <button type="button" title="引用" aria-label="引用" onClick={() => formatSelectedBlocks("quote")}><ToolbarIcon name="quote" /></button>
              <select aria-label="所选块字号" defaultValue="" onChange={(event) => setSelectedBlockFontSize(event.target.value)}>
                <option value="">字号</option>
                {[12, 14, 16, 18, 20, 24, 32].map((size) => <option key={size} value={`${size}`}>{size}</option>)}
              </select>
              <label className="block-selection-color" title="所选块文字颜色">
                <ToolbarIcon name="palette" /><input type="color" aria-label="所选块文字颜色" defaultValue="#333333" onChange={(event) => setSelectedBlockColor(event.target.value)} />
              </label>
            </>}
            </div><button className="block-selection-close" type="button" title="退出块选择" aria-label="退出块选择" onClick={() => setSelectedBlockIndexes(new Set())}><ToolbarIcon name="close" /></button>
          </div>
          {selectedIndexes().some(index => editor.state.doc.child(index).type.name === "heading") && <div className="block-selection-hint" role="status">标题块仅包含标题本身，章节正文（包括折叠内容）需单独选择。</div>}
          </> : null;
        })()}
        {markdownPasteStatus && (
          <div className="markdown-paste-notice markdown-paste-status" role="status">
            <span>{markdownPasteStatus}</span>
            {markdownPasteFailure && <>
              <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => {
                const failure = markdownPasteFailure;
                if (readonlyRef.current || !editor.isEditable || editor.state.doc !== failure.doc
                  || !editor.state.selection.eq(failure.selection)) {
                  setMarkdownPasteFailure(null);
                  setMarkdownPasteStatus("正文或光标位置已变化，请重新粘贴");
                  return;
                }
                void pasteMarkdown(failure.text, true);
              }}>按纯文本粘贴</button>
              <details className="markdown-paste-details">
                <summary>查看失败原因</summary>
                <pre>{markdownPasteFailure.details}</pre>
              </details>
            </>}
            <button type="button" aria-label={markdownPasteStatus === "正在粘贴 Markdown…" ? "取消粘贴" : "关闭粘贴提示"}
              onMouseDown={event => event.preventDefault()} onClick={dismissMarkdownPaste}>
              {markdownPasteStatus === "正在粘贴 Markdown…" ? "取消" : "关闭"}
            </button>
          </div>
        )}
        {markdownPasteText && (
          <div className="markdown-paste-notice markdown-paste-notice-bottom" role="status">
            <span>已按 Markdown 格式化</span>
            <button type="button" onClick={() => { editor.chain().focus().undo().run(); setMarkdownPasteText(null); }}>撤销</button>
            <button type="button" onClick={() => {
              const text = markdownPasteText;
              editor.chain().focus().undo().run();
              void pasteMarkdown(text, true);
            }}>改为纯文本</button>
          </div>
        )}
        {markdownSelectionNotice && (
          <div className="markdown-paste-notice" role="status">
            <span>已转换所选 Markdown</span>
            <button type="button" onClick={() => { editor.chain().focus().undo().run(); setMarkdownSelectionNotice(false); }}>撤销</button>
          </div>
        )}
        <DocumentRenderBody
          className={`${selectedBlockIndexes.size > 0 ? "block-selection-active" : ""} ${renderedFoldGutter ? "" : "compact-block-gutter"}`}
          style={{ "--editor-gutter-width": `${editorGutterWidth(gutterBlockCount, showLineNumbers || selectedBlockIndexes.size > 0, isMobileToolbarViewport, renderedFoldGutter)}px` } as React.CSSProperties}
          gutter={<EditorBlockGutter
            foldHosts={foldHostsRef.current}
            editor={editor}
            compact={isMobileToolbarViewport}
            showNumbers={showLineNumbers}
            showInsertButtons={renderedFoldGutter}
            readonly={!!readonly}
            bookmarkPositions={bookmarks.map((bookmark) => bookmark.position)}
            highlightedBlockIndex={bookmarkJumpBlockIndex}
            selectedBlockIndexes={selectedBlockIndexList}
            onBlockSelect={extendBlockSelection}
            onBlockMenu={showLineNumbers || renderedFoldGutter ? (position, trigger, reportedNumber) => {
              closeToolbarDropdowns();
              setContextMenu(null);
              // The visible gutter number is the stable target identity. Re-resolve
              // it against the current document so a stale virtual row position
              // cannot open a neighboring block's menu.
              const number = Number(trigger.dataset.blockIndex) || reportedNumber;
              const target = number > 0 && number <= editor.state.doc.childCount
                ? blockRangeAtIndex(number - 1)
                : { from: position, index: number - 1 };
              setBlockMenu(current => current?.position === target.from && current.doc === editor.state.doc ? null : { position: target.from, number, trigger, doc: editor.state.doc });
            } : undefined}
            onBlockCountChange={setGutterBlockCount}
            onHeadingFoldToggle={toggleEditorHeadingFromGutter}
            onReferenceMenu={useCustomContextMenu ? (position, x, y) => {
              editor.commands.setTextSelection(TextSelection.near(editor.state.doc.resolve(position)).from);
              setContextSubmenu(null);
              setContextMenu({ x, y });
            } : undefined}
          />}
            editor={editor}
            onPointerOverCapture={handleReadingAnnotationPointerOver}
            onPointerOutCapture={handleReadingAnnotationPointerOut}
            onPointerOver={documentHover.onPointerOver}
            onPointerOut={documentHover.onPointerOut}
            onFocusCapture={documentHover.onFocusCapture}
            onBlurCapture={documentHover.onBlurCapture}
            onScrollCapture={documentHover.onScrollCapture}
            onClickCapture={(event) => {
              if (!(event.target instanceof Element && event.target.closest("button,input,textarea,select"))) workspaceHost?.onClick?.(event);
              if (event.defaultPrevented) return;
              const marker = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-reading-annotation]") : null;
              const annotation = annotations.find(item => item.id === marker?.dataset.readingAnnotation);
              if (annotation && readonly) {
                event.preventDefault();
                event.stopPropagation();
                revealReadingAnnotation(annotation, marker);
                return;
              }
              const heading = editor && headingLinkTarget(event.target, extractDocumentOutline(editor.state.doc), editor.state.doc);
              if (heading) {
                event.preventDefault();
                event.stopPropagation();
                jumpToOutlineHeading(heading);
                return;
              }
              const id = footnoteLinkTarget(event.target);
              if (!id) return;
              event.preventDefault();
              event.stopPropagation();
              scrollRef.current?.dispatchEvent(new Event(EDITOR_NAVIGATION_EVENT));
              scrollToFootnote(event.currentTarget, id);
            }}
            onPointerDownCapture={closeToolbarDropdowns}
            onDoubleClick={handleEditorDoubleClick}
            onPointerDown={handleReadonlyHeadingPointerDown}
            onPointerMove={handleReadonlyHeadingPointerMove}
            onPointerCancel={handleReadonlyHeadingPointerCancel}
            onPointerUp={handleReadonlyHeadingPointerUp}
        >
          {documentActive && !readonly && !isMobileToolbarViewport && !selectedBlockIndexes.size && <RenderedTextCaret editor={editor} />}
          {documentHover.preview}
        </DocumentRenderBody>
        {readonly && annotationPopover && (() => {
          const annotation = annotations.find(item => item.id === annotationPopover.id);
          if (!annotation) return null;
          return <ReadingAnnotationBubble annotation={annotation} left={annotationPopover.left} top={annotationPopover.top}
            onPointerEnter={() => { if (annotationLeaveTimerRef.current !== null) window.clearTimeout(annotationLeaveTimerRef.current); }}
            onPointerLeave={() => { if (annotationLeaveTimerRef.current !== null) window.clearTimeout(annotationLeaveTimerRef.current); annotationLeaveTimerRef.current = window.setTimeout(() => setAnnotationPopover(null), 180); }}
            onSave={note => { void updateReadingAnnotation(annotation.id, note); }}
            onClear={() => { void updateReadingAnnotation(annotation.id, ""); }}
            onDelete={() => { void removeReadingAnnotation(annotation.id); }} />;
        })()}

        {/* ── [[ 双向链接下拉 ── */}
        {wikiOpen && createPortal(
          <div
            ref={wikiMenuRef}
            className="wiki-dropdown"
            style={{ position: "fixed" }}
          >
            {wikiSuggestions.length === 0 ? (
              <div className="wiki-empty">无匹配文档</div>
            ) : (
              wikiSuggestions.map((n) => (
                <div
                  key={n.id}
                  className="wiki-item"
                  onClick={() => selectWikiLink(n)}
                >
                  <span className="wiki-title">{n.title}</span>
                  {n.path && <small className="wiki-path">{n.path}</small>}
                </div>
              ))
            )}
          </div>, document.body
        )}
      </div>

      {/* ── 文档状态栏：本机保存状态、位置统计与诊断/历史入口 ── */}
      <EditorStatusBar statusAlert={workspaceHost?.statusAlert} statusActions={workspaceHost?.statusActions} sourceViewControls={<RenderedGutterSettings visible={showLineNumbers} onConfigChange={onEditorConfigChange} />} savedLabel={workspaceHost?.savedLabel} navigation={workspaceHost?.navigationControls} onCreateDocument={onCreateDocument} createDocumentLabel={createDocumentLabel} enabled={showStatusBar} focusMode={focusMode} saveStatus={saveStatus ?? "clean"} blockPosition={(statusBar.display ? statusBar.items.includes("block") : showStatusBlockNumber) ? { current: currentStatusBlock, total: totalBlocks } : undefined} position="位置 0%" positionRef={scrollPositionRef} characters={chars} words={words} fallbackVisible={searchMatches.length > 0} className={`${showStatusBar ? "" : "editor-stats-search-only"}${searchMatches.length > 0 && !editorFindOpen ? " editor-stats-has-search-navigation" : ""}`}>
        {saveIssue && <button type="button" className="workspace-error-indicator" onClick={onOpenSaveIssue}>保存异常 · 查看详情</button>}
        {searchMatches.length > 0 && !editorFindOpen && (
          <span className="editor-search-navigation" role="status" aria-live="polite">
            <span>{activeSearchMatch + 1} / {searchMatches.length}</span>
            <button type="button" onClick={() => revealSearchMatch(activeSearchMatch - 1)} title="上一处匹配" aria-label="上一处匹配">↑</button>
            <button type="button" onClick={() => revealSearchMatch(activeSearchMatch + 1)} title="下一处匹配" aria-label="下一处匹配">↓</button>
            <button
              type="button"
              onClick={closeEditorFind}
              title="关闭搜索高亮（Esc）"
              aria-label="关闭搜索高亮"
            >×</button>
          </span>
        )}
      </EditorStatusBar>

      <BlockWorkspaceHost highlightActiveLine={highlightActiveLine} vimModeEnabled={vimModeEnabled} key={noteId} noteId={noteId} source={editor} readonly={readonly} sensitive={sensitive} embedImages={workspaceHost?.embedImages} manualSave={workspaceHost?.origin === "local"} saveStatus={saveStatus} onFlush={onFlush}
        onDeleteBlock={!readonly && documentActive ? deleteWorkspaceBlock : undefined} />
      <EditorContextMenu
        editor={editor} readonly={readonly} active={documentActive} toolbarRef={toolbarRef}
        contextMenu={contextMenu} contextMenuRef={contextMenuRef}
        contextSubmenu={contextSubmenu} setContextSubmenu={setContextSubmenu}
        setContextMenu={setContextMenu}
        hasCurrentBookmark={Boolean(currentBookmark)} bookmarkCount={bookmarks.length}
        annotationSelectionAvailable={annotationsEnabled && readonly && Boolean(annotationContextRange)}
        onAnnotateSelection={() => { void createSelectedReadingAnnotation(); setAnnotationContextRange(null); }}
        onOpenLink={contextMenu?.linkHref && workspaceHost?.canOpenLink?.(contextMenu.linkHref) ? workspaceHost.onOpenLink : undefined}
        onCopyLink={async href => {
          try { await copyToClipboard(href, { reportFailure: true }); setCopyBlockNotice("已复制链接"); }
          catch { setCopyBlockNotice("复制链接失败，请重试"); }
        }}
        onCopyReference={workspaceHost?.references === false ? undefined : copyReference}
        sourceCopy={workspaceHost?.sourceCopy ? { label: workspaceHost.sourceCopy.label, run: async () => { try { await copyToClipboard(workspaceHost.sourceCopy!.read(), { reportFailure: true }); setCopyBlockNotice("已复制原始文本"); } catch { setCopyBlockNotice("复制失败，请重试"); } } } : undefined}
        actions={{ hasSelection, handleCut, handleClipboardPaste, handleCopy, handleCopyBlock, openDocumentBookmarks,
          toggleCurrentBookmark, convertSelectionFromMarkdown, changeSelectedBlockIndent,
          setLinkDialogUrl, setLinkDialog, setImageDialog }}
      />

      {renamingBookmark && <BookmarkRenameDialog key={renamingBookmark.id} bookmark={renamingBookmark}
        onClose={() => setRenamingBookmark(null)}
        onSave={label => {
          if (editor) renameBookmark(editor, renamingBookmark.id, label);
          setRenamingBookmark(null);
        }} />}
      <EditorInsertDialogs
        linkDialog={linkDialog} linkDialogUrl={linkDialogUrl}
        setLinkDialog={setLinkDialog} setLinkDialogUrl={setLinkDialogUrl} insertLink={insertLink}
        imageDialog={imageDialog} imageUrl={imageUrl}
        setImageDialog={setImageDialog} setImageUrl={setImageUrl} insertImageUrl={insertImageUrl}
      />
    </div></DocumentOutlineContext.Provider>
  );
}
