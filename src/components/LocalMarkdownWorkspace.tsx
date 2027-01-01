import type { DocumentInfoCardProps } from "./DocumentInfoCard";
import type { RenderedWorkspaceHost } from "./RenderedDocumentWorkspace";
import { MINIMUM_LOCAL_READING_BLOCKS } from "../lib/readonly-rendering";
import { DocumentActiveBoundary } from "./RetainedDocument";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { AppConfig, DeltaOps, DocumentBookmark } from "../types/models";
import { markdownContentFingerprint } from "../lib/external-markdown-source";
import { markdownFrontMatter } from "../lib/markdown-front-matter";
import { writeDocumentSource } from "../lib/document-source";
import { closeHistory } from "@tiptap/pm/history";
import { deltaToProseMirror } from "../lib/delta-converter";
import { deltaToMarkdown } from "../lib/markdown-serializer";
import { localMarkdownRoundTrip, localMarkdownSerialization, MAX_LOCAL_MARKDOWN_ROUND_TRIP, patchLocalMarkdownBlock } from "../lib/local-files/markdown-rendered-edit";
import { SourceNavigationDocument } from "../lib/markdown-source-navigation";
import { DocumentResourceContext } from "./DocumentResourceContext";
import { documentBookmarkPluginKey, getDocumentBookmarks } from "../extensions/DocumentBookmarks";

const Workspace = lazy(() =>
  import("./RenderedDocumentWorkspace").then((module) => ({ default: module.RenderedDocumentWorkspace })),
);
const markdownFormatNotice = "渲染编辑可能调整 Markdown 格式。需要保留原有写法时，可切换到源码编辑。";

export interface LocalRenderedFlush {
  flush: () => void;
  pending: () => boolean;
}
export interface LocalLineBookmark {
  id: string;
  offset: number;
  line: number;
  label: string;
}

function projectBookmarks(
  bookmarks: LocalLineBookmark[], navigation: SourceNavigationDocument,
): DocumentBookmark[] {
  return bookmarks.map(bookmark => ({
    id: bookmark.id,
    position: (navigation.blockAt(bookmark.offset)?.position ?? 0) + 1,
    label: bookmark.label,
    preview: bookmark.label,
    createdAt: "1970-01-01T00:00:00.000Z",
  }));
}

/** File adapter for the same rendered workspace used by database documents.
 * The raw source survives mounting, metadata changes and a complete undo. Only
 * actual edits are serialized; save/checkpoint can flush the pending reader. */
export function LocalMarkdownWorkspace({
  identity,
  editorSessionId,
  source,
  title,
  modified,
  active,
  readonly,
  focusMode,
  fontSize,
  vimModeEnabled,
  useCustomContextMenu,
  showStatusBlockNumber,
  highlightActiveLine,
  showLineNumbers,
  showStatusBar,
  defaultCodeBlockWrap,
  cjkLatinSpacing,
  readonlyHeadingFoldInFocusMode,
  onEditorConfigChange,
  bookmarks,
  onBookmarksChange,
  onSourceChange,
  onPending,
  onRegisterFlush,
  onEditorReady,
  onSelectionChange,
  onClick,
  onOpenLink,
  canOpenLink,
  bindHeadingNavigation,
  bindVirtualReader,
  allowVirtualReading = false,
  onReadonlyChange,
  titleActions,
  afterTitle,
  statusAlert,
  statusActions,
  viewToggle,
  navigationControls,
  toolbarPreference,
  panelSideToggle,
  resolveResource,
  saveStatus,
  savedLabel = "已保存到磁盘；不参与数据库备份",
  onRename,
  onOpenProperties,
  titleProperties,
  info,
  titleRevealOnClick,
  separateTitle = false,
  pdfExport = true,
  onExportMarkdown,
  onError,
  onCreateDocument,
  createDocumentLabel,
}: {
  titleRevealOnClick?: boolean;
  separateTitle?: boolean;
  pdfExport?: boolean;
  onExportMarkdown?: () => Promise<void>;
  onError?: (message: string) => void;
  onCreateDocument?: () => void;
  createDocumentLabel?: string;
  identity: string;
  editorSessionId?: string;
  source: string;
  title: string;
  modified?: boolean;
  active: boolean;
  readonly: boolean;
  focusMode: boolean;
  fontSize: number;
  allowVirtualReading?: boolean;
  bindVirtualReader?: RenderedWorkspaceHost["bindVirtualReader"];
  vimModeEnabled: boolean;
  useCustomContextMenu: boolean;
  showStatusBlockNumber: boolean;
  highlightActiveLine: boolean;
  showLineNumbers: boolean;
  showStatusBar: boolean;
  defaultCodeBlockWrap: boolean;
  cjkLatinSpacing: boolean;
  readonlyHeadingFoldInFocusMode: boolean;
  onEditorConfigChange?: (patch: Partial<AppConfig>) => Promise<void>;
  bookmarks: LocalLineBookmark[];
  onBookmarksChange: (items: LocalLineBookmark[]) => void;
  onSourceChange: (source: string) => void;
  onPending: () => void;
  onRegisterFlush: (flush: LocalRenderedFlush | null) => void;
  onEditorReady?: (editor: Editor | null) => void;
  onSelectionChange?: (selection: { from: number; to: number }) => void;
  onClick: (event: React.MouseEvent<HTMLDivElement>) => void;
  onOpenLink?: (href: string) => void;
  canOpenLink?: (href: string) => boolean;
  bindHeadingNavigation?: (navigate: ((fragment: string) => boolean) | null) => void;
  onReadonlyChange?: (readonly: boolean) => void;
  titleActions: ReactNode;
  afterTitle?: ReactNode;
  statusAlert?: ReactNode;
  statusActions?: ReactNode;
  viewToggle: ReactNode;
  navigationControls?: ReactNode;
  toolbarPreference?: RenderedWorkspaceHost["toolbarPreference"];
  panelSideToggle?: boolean;
  resolveResource?: import("./DocumentResourceContext").DocumentImageReader;
  savedLabel?: string;
  saveStatus: "clean" | "dirty" | "saving" | "saved" | "error";
  onRename?: (title: string) => Promise<void>;
  onOpenProperties?: () => void;
  titleProperties?: import("./DocumentTitlePreview").DocumentTitleProperties;
  info?: DocumentInfoCardProps;
}) {
  const [initial] = useState(() => ({
    source,
    content: writeDocumentSource(source, "markdown"),
    revision: markdownContentFingerprint(source),
  }));
  const navigation = useMemo(
    () =>
      new SourceNavigationDocument(source, [], { sourceLanguage: "markdown" }),
    [source],
  );
  const content = useMemo(
    () => ({
      ...initial.content,
      metadata: {
        ...initial.content.metadata,
        bookmarks: projectBookmarks(bookmarks, navigation),
      },
    }),
    [initial, navigation, bookmarks],
  );
  const callbacks = useRef({
    onSourceChange,
    onBookmarksChange,
    onPending,
    onEditorReady,
    readonly,
    navigation,
  });
  callbacks.current = {
    onSourceChange,
    onBookmarksChange,
    onPending,
    onEditorReady,
    readonly,
    navigation,
  };
  const live = useRef({ source, active, bookmarks, navigation });
  live.current = { source, active, bookmarks, navigation };
  const instance = useRef<Editor | null>(null);
  const mountedFullEditor = useRef(false);
  const lastProjection = useRef(initial.source);
  const projectionActive = useRef(false);
  const projectedBookmarks = useRef(bookmarks);
  const projecting = useRef(false);
  const rawByDocument = useRef(new WeakMap<PMNode, string>());
  const canonical = useRef<{ source: string; text: string }>();
  const raw = useRef(source);
  raw.current = source;
  const projection = useRef<{ doc: PMNode; source: string }>();
  const pending = useRef<{ read: () => DeltaOps; doc?: PMNode } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const [error, setError] = useState("");
  const [projectionBlocked, setProjectionBlocked] = useState(false);
  const formatNotice = useMemo(() => {
    if (!active || readonly) return "";
    if (source.length > MAX_LOCAL_MARKDOWN_ROUND_TRIP) return markdownFormatNotice;
    try {
      const comparison = canonical.current?.source === source ? canonical.current.text :
        deltaToMarkdown(source === initial.source ? initial.content : writeDocumentSource(source, "markdown"), localMarkdownSerialization);
      const roundTrip = localMarkdownRoundTrip(source, comparison);
      if (roundTrip === "exact") return "";
      if (roundTrip === "html") return "渲染编辑可能改写 HTML 标签或省略属性。建议切换到源码编辑以保留原文。";
      if (roundTrip === "source-structure") return "渲染编辑可能改写链接引用或省略重复的脚注定义。建议切换到源码编辑以保留原文。";
    } catch { return "无法核对渲染编辑是否保留 Markdown 原文。需要保留原有写法时，可切换到源码编辑。"; }
    return markdownFormatNotice;
  }, [active, initial, readonly, source]);
  const [dismissedNotices, setDismissedNotices] = useState<readonly string[]>([]);
  const notice = dismissedNotices.includes(formatNotice) ? "" : formatNotice;
  const dismissNotice = useCallback(() => {
    setDismissedNotices(previous => [...previous, notice]);
  }, [notice]);
  useEffect(() => {
    // Specific risks to source structure require explicit dismissal.
    if (notice !== markdownFormatNotice) return;
    const timeout = window.setTimeout(dismissNotice, 6000);
    return () => window.clearTimeout(timeout);
  }, [notice, dismissNotice]);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const edit = pending.current;
    if (!edit) return;
    try {
      const previous = lastProjection.current;
      const serialized = deltaToMarkdown({ ...edit.read(), metadata: { markdownFrontMatter: markdownFrontMatter(previous) } }, localMarkdownSerialization);
      const baseline = canonical.current?.source === previous
        ? canonical.current.text
        : deltaToMarkdown(previous === initial.source ? initial.content : writeDocumentSource(previous, "markdown"), localMarkdownSerialization);
      // Folding and other presentation attributes must not canonicalize raw text.
      const next = edit.doc && rawByDocument.current.has(edit.doc)
        ? rawByDocument.current.get(edit.doc)!
        : edit.doc && projection.current && edit.doc.eq(projection.current.doc)
          ? projection.current.source
          : serialized === baseline ? previous : patchLocalMarkdownBlock(previous, baseline, serialized) ?? serialized;
      canonical.current = { source: next, text: serialized };
      callbacks.current.onSourceChange(next);
      raw.current = next;
      lastProjection.current = next;
      pending.current = null;
      setError("");
    } catch (cause) {
      setError(`Markdown 转换失败，编辑仍保留：${String(cause)}`);
      throw cause;
    }
  }, [initial]);
  useEffect(() => {
    onRegisterFlush({ flush, pending: () => pending.current !== null });
    return () => {
      clearTimeout(timer.current);
      flush();
      onRegisterFlush(null);
    };
  }, [flush, onRegisterFlush]);
  const changed = (
    read: () => DeltaOps,
    options?: { metadataOnly?: boolean; batch?: object },
  ) => {
    if (projecting.current) return;
    if (options?.metadataOnly) {
      flush();
      const map = new SourceNavigationDocument(raw.current, [], {
        sourceLanguage: "markdown",
      });
      const items = read().metadata?.bookmarks ?? [];
      callbacks.current.onBookmarksChange(
        items.map((item) => {
          const offset = map.offsetAt(item.position);
          return {
            id: item.id,
            offset,
            line: raw.current.slice(0, offset).split("\n").length,
            label: item.label || item.preview,
          };
        }),
      );
      return;
    }
    if (callbacks.current.readonly) return;
    pending.current = { read, doc: options?.batch as PMNode | undefined };
    callbacks.current.onPending();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      try {
        flush();
      } catch {
        /* The pending reader remains available for save/recovery. */
      }
    }, 200);
  };
  // A parked rendered view is a projection of the host's latest raw text.
  // Rebase only when it becomes active, never parse on every source keystroke.
  const projectSource = useCallback(() => {
    const editor = instance.current;
    const current = live.current;
    if (!current.active) {
      projectionActive.current = false;
      return;
    }
    if (!editor || pending.current) return;
    const previousBookmarks = projectedBookmarks.current;
    const sourceChanged = current.source !== lastProjection.current;
    const bookmarksChanged = !projectionActive.current && (
      previousBookmarks.length !== current.bookmarks.length ||
      previousBookmarks.some((item, index) => {
        const next = current.bookmarks[index];
        return item.id !== next.id || item.offset !== next.offset || item.label !== next.label;
      })
    );
    projectionActive.current = true;
    projectedBookmarks.current = current.bookmarks;
    if (!sourceChanged && !bookmarksChanged) return;
    projecting.current = true;
    try {
      const transaction = editor.state.tr;
      if (sourceChanged) {
        const next = editor.schema.nodeFromJSON(deltaToProseMirror(writeDocumentSource(current.source, "markdown")));
        // Source edits belong to CodeMirror. Reprojecting must not create
        // a second, full-document undo step in the rendered editor.
        closeHistory(transaction).setMeta("addToHistory", false);
        if (!editor.state.doc.eq(next)) {
          transaction.replaceWith(0, editor.state.doc.content.size, next.content).setMeta("preventUpdate", true);
        }
      }
      // Source edits also move or change bookmarks while this editor is parked.
      const existing = new Map(getDocumentBookmarks(editor).map(bookmark => [bookmark.id, bookmark]));
      transaction.setMeta(documentBookmarkPluginKey, {
        type: "transfer",
        removeIds: [...existing.keys()],
        add: projectBookmarks(current.bookmarks, current.navigation).map(bookmark => {
          const previous = existing.get(bookmark.id);
          return previous ? { ...bookmark, key: previous.key, createdAt: previous.createdAt } : bookmark;
        }),
      });
      editor.view.dispatch(transaction);
      // Front matter and equivalent spellings can change without a model
      // transaction. Undo must restore the most recently projected raw text.
      if (sourceChanged) projection.current = { doc: editor.state.doc, source: current.source };
      rawByDocument.current.set(editor.state.doc, current.source);
      raw.current = current.source;
      lastProjection.current = current.source;
      setProjectionBlocked(false);
    } catch (cause) {
      setProjectionBlocked(true);
      setError(`Markdown 投影失败，请返回源码编辑；原始内容仍保留：${String(cause)}`);
    } finally { projecting.current = false; }
  }, []);
  useLayoutEffect(projectSource, [active, source, bookmarks, projectSource]);
  const wasActive = useRef(active);
  useLayoutEffect(() => {
    if (active && !wasActive.current && instance.current) callbacks.current.onEditorReady?.(instance.current);
    wasActive.current = active;
  }, [active]);
  const bindEditor = useCallback((editor: Editor | null) => {
    instance.current = editor;
    if (editor) mountedFullEditor.current = true;
    if (editor && projection.current?.doc.type !== editor.state.doc.type) {
      // Remounting creates a new schema even when the source is unchanged.
      const previous = projection.current;
      projection.current = previous
        ? { doc: editor.schema.nodeFromJSON(previous.doc.toJSON()), source: previous.source }
        : { doc: editor.state.doc, source: initial.source };
    }
    projectSource();
    callbacks.current.onEditorReady?.(editor);
  }, [initial, projectSource]);
  useEffect(() => { if (error) onError?.(error); }, [error, onError]);
  return (
    <DocumentActiveBoundary active={active}>
      <DocumentResourceContext.Provider value={resolveResource ?? null}>
        {error && !onError && (
          <p role="alert" className="local-files-message">
            {error}
          </p>
        )}
        <Suspense fallback={<div role="status">正在加载文档工作区…</div>}>
          <Workspace
            onCreateDocument={onCreateDocument} createDocumentLabel={createDocumentLabel}
            noteId={`local-file:${identity}`} editorSessionId={editorSessionId}
            contentVersion={initial.revision}
            readingBlockVersion={initial.revision}
            title={title}
            content={content}
            tags={[]}
            workspaceHost={{
              origin: "local",
              modified,
              references: false,
              documentCache: false,
              pdfExport,
              exportMarkdown: onExportMarkdown,
              annotations: false,
              virtualReading: allowVirtualReading && !mountedFullEditor.current && source === initial.source &&
                source.split("\n", MINIMUM_LOCAL_READING_BLOCKS).length >= MINIMUM_LOCAL_READING_BLOCKS ? "large-local-file" : false,
              bindVirtualReader,
              navigation: false,
              navigationControls,
              toolbarPreference,
              panelSideToggle,
              titleEditable: Boolean(onRename),
              titleRevealOnClick,
              onRename,
              onOpenProperties,
              titleProperties,
              info,
              embedImages: true,
              savedLabel,
              titleActions,
              afterTitle: <>{afterTitle}{notice && <p role="status" className="local-files-message" data-document-dock-chrome>
                <span>{notice}</span>
                <button type="button" aria-label="关闭 Markdown 格式提示" onClick={dismissNotice}>×</button>
              </p>}</>,
              statusAlert,
              statusActions,
              separateTitle,
              bodyClassName: "markdown-reading-view",
              bodyLabel: "Markdown 渲染",
              sourceCopy: {
                label: "复制 Markdown 原文",
                read: () => {
                  flush();
                  return raw.current;
                },
              },
              onClick,
              onOpenLink,
              canOpenLink,
              bindHeadingNavigation,
            }}
            documentViewToggle={viewToggle}
            unifiedTitleBar
            mobileTitleBar
            readonly={readonly || projectionBlocked}
            onReadonlyChange={onReadonlyChange}
            focusMode={focusMode}
            editorFontSize={fontSize}
            onEditorFontSizeChange={(size) => {
              void onEditorConfigChange?.({ note_font_size: size });
            }}
            showLineNumbers={showLineNumbers}
            showStatusBlockNumber={showStatusBlockNumber}
            showStatusBar={showStatusBar}
            readonlyHeadingFoldInFocusMode={readonlyHeadingFoldInFocusMode}
            vimModeEnabled={vimModeEnabled}
            defaultCodeBlockWrap={defaultCodeBlockWrap}
            highlightActiveLine={highlightActiveLine}
            useCustomContextMenu={useCustomContextMenu}
            cjkLatinSpacing={cjkLatinSpacing}
            onTitleChange={() => {}}
            onTagsChange={() => {}}
            onContentChange={changed}
            onEditorConfigChange={onEditorConfigChange}
            onHostEditorReady={bindEditor}
            onHostSelection={onSelectionChange}
            onFlush={async () => {
              flush();
            }}
            saveStatus={saveStatus}
          />
        </Suspense>
      </DocumentResourceContext.Provider>
    </DocumentActiveBoundary>
  );
}
