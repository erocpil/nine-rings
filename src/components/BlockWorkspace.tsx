import { DeferredFlowBlock } from "./DeferredFlowBlock";
import { DisclosureIcon } from "./DisclosureIcon";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { preserveReadingPositions } from "../lib/reading-position";
import { isMacPlatform, isPrimaryShortcutModifier } from "../lib/shortcuts";
import { createPortal } from "react-dom";
import { EditorContent, useEditor } from "@tiptap/react";
import { Extension, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { workspaceTransaction } from "../lib/block-workspace-sync";
import { closeHistory } from "@tiptap/pm/history";
import { OPEN_BLOCK_WORKSPACE, queueBlockWorkspace, takeBlockWorkspace } from "../lib/block-workspace";
import { clipboardSliceToPlainText, flattenPartialStructuredClipboard } from "../lib/clipboard-plain-text";
import { copyToClipboard } from "../lib/clipboard";
import { EditorToolGroup } from "./EditorToolGroup";
import { ToolbarIcon } from "./ToolbarIcon";
import { CopyBlockNotice } from "./CopyBlockNotice";
import "./block-workspace.css";
import { WorkspaceWhitespace, setWorkspaceWhitespace } from "../extensions/WorkspaceWhitespace";
import type { WhitespaceMode } from "../lib/whitespace-markers";
import { SearchHighlights, findSearchMatches, setSearchHighlights } from "../extensions/SearchHighlights";
import { createReplacementTransaction } from "../lib/editor-replace";
import { BLOCK_WORKSPACE_DISPLAY_EVENT, blockWorkspacePreferences, codeLineNumbersEnabled, saveBlockWorkspacePreferences } from "../lib/block-display-settings";
import { CodeLanguageSelect } from "../extensions/CodeBlockLineNumbers";
import { normalizeCodeLanguage } from "../lib/code-highlight";
import { exitCurrentStructuredBlock } from "../extensions/StructuredBlockExit";
import { useDocumentImageWriter } from "./DocumentResourceContext";
import { normalizePastedHTML, normalizeSingleParagraphPaste } from "../extensions/NormalizeSingleParagraphPaste";
import type { CodeVimMode } from "./CodeMirrorBlockEditor";
import { MermaidDiagram, type MermaidViewTransform } from "./MermaidDiagram";

const CodeMirrorBlockEditor = lazy(() => import("./CodeMirrorBlockEditor").then(module => ({ default: module.CodeMirrorBlockEditor })));

type Request = { position: number; trigger: HTMLElement; restoreFocus?: boolean; startInEditMode?: boolean; selectedPositions?: number[] };
type Navigate = (position: number, selectedPositions: number[] | undefined, startInEditMode: boolean) => void;
type Props = {
  source: Editor; vimModeEnabled?: boolean; highlightActiveLine?: boolean; noteId?: string;
  readonly?: boolean; sensitive?: boolean; embedImages?: boolean; manualSave?: boolean;
  saveStatus?: string; onFlush?: () => Promise<void>;
  onDeleteBlock?: (doc: ProseMirrorNode, position: number) => boolean;
};

export function BlockWorkspaceHost(props: Props) {
  const [request, setRequest] = useState<Request | null>(null);
  const close = useCallback(() => setRequest(null), []);
  const navigate = useCallback<Navigate>((position, selectedPositions, startInEditMode) => {
    const node = props.source.view.nodeDOM(position);
    if (!(node instanceof HTMLElement)) return;
    const trigger = node.querySelector<HTMLElement>(".block-workspace-open") ?? node;
    setRequest({ position, trigger, selectedPositions, startInEditMode });
  }, [props.source]);
  useEffect(() => {
    const open = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const request = event.detail as Request;
      const node = props.source.state.doc.nodeAt(request.position);
      if (node && node.isBlock) setRequest(request);
    };
    const dom = props.source.view.dom;
    dom.addEventListener(OPEN_BLOCK_WORKSPACE, open);
    const pending = props.noteId ? takeBlockWorkspace(props.noteId) : undefined;
    let frame = 0;
    let delivered = false;
    if (pending !== undefined) {
      let attempts = 0;
      const openWhenMounted = () => {
        const node = props.source.view.nodeDOM(pending);
        const trigger = node instanceof HTMLElement ? node.querySelector<HTMLElement>(".block-workspace-open") : null;
        if (trigger) { delivered = true; setRequest({ position: pending, trigger }); }
        else if (++attempts < 30) frame = window.requestAnimationFrame(openWhenMounted);
      };
      frame = window.requestAnimationFrame(openWhenMounted);
    }
    return () => {
      dom.removeEventListener(OPEN_BLOCK_WORKSPACE, open);
      window.cancelAnimationFrame(frame);
      // React Strict Mode may replay this effect before NodeViews mount.
      if (!delivered && pending !== undefined && props.noteId) queueBlockWorkspace(props.noteId, pending);
    };
  }, [props.source, props.noteId]);
  return request && <BlockWorkspace key={request.position} {...props} request={request} onClose={close} onNavigate={navigate} />;
}

/** A scoped view of the original block. Edits are mapped into the source
 * transaction stream; only the source owns undo history and persistence. */
export function BlockWorkspace({ source, vimModeEnabled = false, highlightActiveLine = true, readonly, sensitive, embedImages = false, manualSave = false, saveStatus, onFlush, onDeleteBlock, request, onClose, onNavigate }: Props & { request: Request; onClose: () => void; onNavigate: Navigate }) {
  const writeImage = useDocumentImageWriter(Boolean(sensitive || embedImages));
  const initial = useMemo(() => source.state.doc.nodeAt(request.position)!, [source, request]);
  const position = useRef(request.position);
  // Track document positions through every edit, including this workspace's
  // own transactions, so changing an earlier block cannot shift later targets.
  const selectedPositions = useRef(request.selectedPositions?.slice());
  const currentNode = useRef(initial);
  const bridging = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const rootType = initial.type.name;
  const mermaidCodeBlock = rootType === "codeBlock" && normalizeCodeLanguage(initial.attrs.language) === "mermaid";
  const flowCodeBlock = rootType === "codeBlock" && normalizeCodeLanguage(initial.attrs.language) === "flow";
  const [mode, setMode] = useState<"read" | "edit">(() => request.startInEditMode && !readonly ? "edit" : "read");
  const [showFlowSource, setShowFlowSource] = useState(false);
  const [flowPreview, setFlowPreview] = useState(true);
  const [showMermaidSource, setShowMermaidSource] = useState(false);
  const [mermaidView, setMermaidView] = useState<MermaidViewTransform>({ scale: 1, x: 0, y: 0 });
  const editable = !mermaidCodeBlock && mode === "edit" && !readonly;
  const [vimMode, setVimMode] = useState<CodeVimMode>("normal");
  const editableRef = useRef(editable);
  editableRef.current = editable;
  const [notice, setNotice] = useState("");
  const [codeConflict, setCodeConflict] = useState<string | null>(null);
  const conflictRef = useRef(false);
  const [copyNotice, setCopyNotice] = useState("");
  useEffect(() => {
    if (!copyNotice.startsWith("已复制")) return;
    const timer = window.setTimeout(() => setCopyNotice(""), 2200);
    return () => window.clearTimeout(timer);
  }, [copyNotice]);
  const [closing, setClosing] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const deleted = useRef(false);
  const [deleteTarget, setDeleteTarget] = useState<{ doc: ProseMirrorNode; position: number } | null>(null);
  const canDelete = !readonly && !!onDeleteBlock && source.isEditable;
  useEffect(() => {
    if (!canDelete || codeConflict !== null) setDeleteTarget(null);
  }, [canDelete, codeConflict]);
  const [color, setColor] = useState("#333333");
  const [whitespace] = useState<WhitespaceMode>(() => blockWorkspacePreferences().whitespace ?? "off");
  const [tabSize, setTabSize] = useState(() => blockWorkspacePreferences().tabSize ?? 4);
  const [wrap] = useState(() => blockWorkspacePreferences().wrap ?? true);
  const [fontSize] = useState(() => blockWorkspacePreferences().fontSize ?? (Math.round(parseFloat(getComputedStyle(source.view.dom).fontSize)) || 16));
  const [lineNumbers, setLineNumbers] = useState(codeLineNumbersEnabled);
  const [detailsSummary, setDetailsSummary] = useState(() => String(initial.attrs.summary ?? "点击展开"));
  useEffect(() => {
    const sync = () => { setLineNumbers(codeLineNumbersEnabled()); setTabSize(blockWorkspacePreferences().tabSize ?? 4); };
    window.addEventListener(BLOCK_WORKSPACE_DISPLAY_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(BLOCK_WORKSPACE_DISPLAY_EVENT, sync); window.removeEventListener("storage", sync); };
  }, []);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [line, setLine] = useState("");
  const [insertKind, setInsertKind] = useState<"link" | "image" | null>(null);
  const [url, setUrl] = useState("");
  const imageInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const name = mermaidCodeBlock ? "图像"
    : flowCodeBlock ? "流程块"
    : rootType === "codeBlock" ? "代码块"
    : rootType === "blockquote" ? "引用块"
    : rootType === "htmlDetails" ? "折叠区块"
      : rootType === "heading" ? "标题块"
        : rootType === "paragraph" ? "正文块" : "内容块";
  const sourceDocument = source.state.doc;
  const sameTypePeers = useMemo(() => {
    const positions: number[] = [];
    sourceDocument.descendants((node, position) => {
      if (node.type.name !== rootType) return;
      if (mermaidCodeBlock && normalizeCodeLanguage(node.attrs.language) !== "mermaid") return;
      if (flowCodeBlock && normalizeCodeLanguage(node.attrs.language) !== "flow") return;
      positions.push(position);
    });
    return positions;
  }, [sourceDocument, rootType, mermaidCodeBlock, flowCodeBlock]);
  const peers = selectedPositions.current ?? sameTypePeers;
  const peerIndex = peers.indexOf(position.current);
  const extensions = useMemo(() => [
    ...source.extensionManager.extensions.filter(extension =>
      extension.type === "node" || extension.type === "mark" || ["blockIndent", "codeBlockIndent", "fontSize", "orderedListLayout", "blockSelectAll"].includes(extension.name),
    ).map(extension => extension.name === "doc"
      ? extension.extend({ content: rootType })
      : extension.configure({ ...extension.options, ...(extension.name === "codeBlock" ? { renderAsSource: true } : {}) })),
    WorkspaceWhitespace, SearchHighlights,
    Extension.create({
      name: "blockWorkspaceScope",
      addKeyboardShortcuts: () => ({
        "Mod-z": () => { if (editableRef.current) source.commands.undo(); return true; },
        "Mod-Shift-z": () => { if (editableRef.current) source.commands.redo(); return true; },
        "Mod-y": () => { if (editableRef.current) source.commands.redo(); return true; },
      }),
      addProseMirrorPlugins: () => [new Plugin({
        filterTransaction: transaction => {
          if (!transaction.docChanged || transaction.getMeta("workspace-sync")) return true;
          if (!editableRef.current || source.isDestroyed || !source.isEditable) return false;
          try {
            workspaceTransaction(source.state, position.current, currentNode.current, transaction);
            return true;
          } catch {
            setNotice("原块已更新或编辑超出块范围，此次操作未写入。请重新打开工作区。");
            return false;
          }
        },
      })],
    }),
  ], [source, rootType]);
  const editor = useEditor({
    extensions,
    content: { type: "doc", content: [initial.toJSON()] },
    editable: false,
    editorProps: { attributes: { "aria-label": "块内容", tabindex: "0" }, clipboardTextSerializer: (slice, view) => clipboardSliceToPlainText(slice, view.state.doc), transformCopied: (slice, view) => { const { $from } = view.state.selection; const structuredContext = $from.parent.type.name === "codeBlock" || Array.from({ length: $from.depth + 1 }, (_, depth) => $from.node(depth).type.name).includes("blockquote"); return flattenPartialStructuredClipboard(slice, view.state.schema, structuredContext); }, transformPastedHTML: normalizePastedHTML, transformPasted: normalizeSingleParagraphPaste },
    onUpdate: ({ editor: local, transaction }) => {
      if (!transaction.docChanged || bridging.current || !editableRef.current || !source.isEditable) return;
      const sourceNode = source.state.doc.nodeAt(position.current);
      if (!sourceNode || !sourceNode.eq(currentNode.current)) { setNotice("原块已发生变化，请关闭后重新打开。"); return; }
      try {
        const mapped = workspaceTransaction(source.state, position.current, currentNode.current, transaction);
        mapped.setSelection(TextSelection.near(mapped.doc.resolve(position.current + local.state.selection.from)));
        bridging.current = true;
        source.view.dispatch(mapped);
        currentNode.current = source.state.doc.nodeAt(position.current)!;
      } catch { setNotice("同步原块失败，请关闭并检查原文，勿继续编辑。"); local.setEditable(false); }
      finally { bridging.current = false; }
    },
  });

  const documentNode = editor?.state.doc;
  const codeLanguage = normalizeCodeLanguage(documentNode?.firstChild?.attrs.language);
  const matches = useMemo(() => documentNode && !sensitive ? findSearchMatches(documentNode, query, true) : [], [documentNode, query, sensitive]);
  useEffect(() => {
    if (editor) setSearchHighlights(editor, matches, Math.min(matchIndex, Math.max(0, matches.length - 1)));
  }, [editor, matches, matchIndex]);
  useEffect(() => { if (editor) setWorkspaceWhitespace(editor, editable ? "off" : whitespace); }, [editor, editable, whitespace]);

  const reveal = (pos: number) => {
    if (!editor || !body.current) return;
    const coordinates = editor.view.coordsAtPos(Math.min(pos, editor.state.doc.content.size));
    body.current.scrollTop += coordinates.top - body.current.getBoundingClientRect().top - 24;
  };
  const preservePosition = (change: () => void) => {
    const element = body.current;
    if (!element || !editor || flowCodeBlock) { change(); return; }
    const rect = element.getBoundingClientRect();
    const pos = editor.view.posAtCoords({ left: rect.left + Math.min(80, rect.width / 2), top: rect.top + 8 })?.pos;
    const offset = pos === undefined ? 0 : editor.view.coordsAtPos(pos).top - rect.top;
    change();
    window.requestAnimationFrame(() => {
      if (editor.isDestroyed || pos === undefined || !element.isConnected) return;
      element.scrollTop += editor.view.coordsAtPos(Math.min(pos, editor.state.doc.content.size)).top - element.getBoundingClientRect().top - offset;
    });
  };
  const navigateMatch = (direction: number) => {
    if (!matches.length) return;
    const next = (matchIndex + direction + matches.length) % matches.length;
    setMatchIndex(next); reveal(matches[next].from);
  };
  const replace = (all: boolean) => {
    if (!editable || !editor) return;
    const result = createReplacementTransaction(editor.state, query, replacement, all ? undefined : matchIndex);
    if (result.count) editor.view.dispatch(result.transaction);
    setNotice(/[\r\n]/.test(replacement) ? "暂不支持跨行替换。" : `已替换当前块中的 ${result.count} 处`);
    setMatchIndex(0);
  };

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(editable);
  }, [editor, editable]);

  useEffect(() => {
    if (!editor) return;
    const onTransaction = ({ transaction }: { transaction: import("@tiptap/pm/state").Transaction }) => {
      if (transaction.docChanged) setDeleteTarget(null);
      if (transaction.docChanged && selectedPositions.current) {
        selectedPositions.current = selectedPositions.current.flatMap((pos) => {
          const mapped = transaction.mapping.mapResult(pos, 1);
          return mapped.deleted || !transaction.doc.nodeAt(mapped.pos)?.isBlock ? [] : [mapped.pos];
        });
      }
      if (bridging.current || !transaction.docChanged) return;
      const mapped = transaction.mapping.mapResult(position.current, 1);
      if (mapped.deleted) { onClose(); return; }
      position.current = mapped.pos;
      const node = source.state.doc.nodeAt(mapped.pos);
      if (!node || node.type.name !== rootType) { onClose(); return; }
      currentNode.current = node;
      if (rootType === "htmlDetails") setDetailsSummary(String(node.attrs.summary ?? "点击展开"));
      const next = editor.schema.nodeFromJSON({ type: "doc", content: [node.toJSON()] });
      const start = editor.state.doc.content.findDiffStart(next.content);
      if (start === null) return;
      const end = editor.state.doc.content.findDiffEnd(next.content)!;
      const overlap = start - Math.min(end.a, end.b);
      const tr = editor.state.tr.replace(start, end.a + Math.max(0, overlap), next.slice(start, end.b + Math.max(0, overlap)));
      bridging.current = true;
      editor.view.dispatch(tr.setMeta("workspace-sync", true).setMeta("addToHistory", false));
      bridging.current = false;
    };
    source.on("transaction", onTransaction);
    source.view.dispatch(closeHistory(source.state.tr));
    return () => { source.off("transaction", onTransaction); if (!source.isDestroyed) source.view.dispatch(closeHistory(source.state.tr)); };
  }, [editor, source, rootType, onClose]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = request.trigger;
    const scroller = source.view.dom.closest(".note-editor-scroll");
    const scrollTop = scroller?.scrollTop;
    const resize = () => {
      const viewport = window.visualViewport;
      const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth, height = viewport?.height ?? window.innerHeight;
      const safeTop = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-top")) || 0;
      // This is an application dialog, not an editor-pane popover. Measure the
      // complete visual viewport so a docked outline or sidebar cannot shift
      // its centre. On a keyboard-constrained viewport it still shrinks first.
      const availableHeight = Math.max(1, height - safeTop);
      const compactViewport = width <= 700 || window.matchMedia("(pointer: coarse)").matches;
      const dialogWidth = Math.max(1, Math.min(rootType === "codeBlock" ? 1120 : 960, width - 16));
      // Keep the mobile bottom edge stable while giving the code workspace a
      // little more room above it. This avoids moving the navigation footer
      // when the graph/editor needs extra vertical space.
      const topInset = compactViewport ? 28 : 12;
      const bottomInset = compactViewport ? 24 : 12;
      const maxDialogHeight = compactViewport ? availableHeight - topInset - bottomInset : 720;
      const dialogHeight = Math.max(1, Math.min(maxDialogHeight, availableHeight - topInset - bottomInset));
      Object.assign(element.style, {
        left: `${x + Math.max(8, (width - dialogWidth) / 2)}px`,
        top: `${y + safeTop + Math.max(topInset, (availableHeight - dialogHeight) / 2)}px`,
        width: `${dialogWidth}px`,
        height: `${dialogHeight}px`,
      });
    };
    resize();
    element.showModal();
    element.focus({ preventScroll: true });
    // Responsive editor chrome can finish relayout after the window resize
    // event. Follow that geometry too, not only the viewport dimensions.
    const sourceHost = source.view.dom.closest(".note-editor");
    const observer = new ResizeObserver(resize);
    if (sourceHost) observer.observe(sourceHost);
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("scroll", resize);
    return () => {
      observer.disconnect();
      element.close();
      window.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("scroll", resize);
      if (deleted.current && !source.isDestroyed && source.isEditable && source.view.dom.isConnected) source.view.focus();
      else if (opener.isConnected && request.restoreFocus) opener.focus({ preventScroll: true });
      else if (document.activeElement === opener) opener.blur();
      if (scroller && scrollTop !== undefined) scroller.scrollTop = scrollTop;
    };
  }, [source, request, rootType]);

  const cancelDelete = () => {
    setDeleteTarget(null);
    deleteButton.current?.focus({ preventScroll: true });
  };
  const dismissDeleteOutside = ({ target }: { target: EventTarget }) => {
    if (deleteTarget && !closing && target instanceof Element && !target.closest(".block-workspace-delete, .block-workspace-delete-confirm"))
      setDeleteTarget(null);
  };
  const confirmDelete = async () => {
    if (closing || !deleteTarget || !canDelete || conflictRef.current || editor?.view.composing) return;
    setClosing(true);
    try {
      // Preserve edits first. A save can yield to a new document revision,
      // a permission change or a newly conflicting CodeMirror draft.
      await onFlush?.();
      if (!dialog.current?.open || conflictRef.current) return;
      if (editor?.view.composing || !onDeleteBlock(deleteTarget.doc, deleteTarget.position)) {
        setNotice("正文或编辑权限已变化，未删除此块。请重新确认。");
        return;
      }
      deleted.current = true;
      onClose();
    } catch {
      setNotice("保存失败，未删除此块。请重试保存。");
    } finally {
      setClosing(false);
      setDeleteTarget(null);
    }
  };
  const close = async (exitCode = false) => {
    if (conflictRef.current) { setNotice("请先复制保留的草稿，或重新载入原块后关闭。"); return; }
    if (closing) return;
    setClosing(true);
    try {
      await onFlush?.();
      if (conflictRef.current) { setNotice("保存等待期间产生了编辑冲突，请先处理草稿。"); return; }
      onClose();
      if (exitCode) window.requestAnimationFrame(() => {
        if (source.isDestroyed || !source.isEditable) return;
        if (source.state.doc.nodeAt(position.current)?.type.name !== "codeBlock") return;
        source.commands.setTextSelection(position.current + 1);
        exitCurrentStructuredBlock(source);
        source.commands.focus();
      });
    }
    catch { setNotice("保存失败，内容仍保留在原文中，请重试保存。"); }
    finally { setClosing(false); }
  };
  const nextBlock = async (direction: number) => {
    if (conflictRef.current) { setNotice("请先处理当前块的编辑冲突。"); return; }
    if (closing) return;
    setClosing(true);
    try {
      await onFlush?.();
      if (conflictRef.current) { setNotice("保存等待期间产生了编辑冲突，请先处理草稿。"); return; }
      const currentPeers = selectedPositions.current ?? peers;
      const currentIndex = currentPeers.indexOf(position.current);
      const target = currentIndex < 0 ? undefined : currentPeers[currentIndex + direction];
      if (target !== undefined && !source.isDestroyed) onNavigate(target, selectedPositions.current?.slice(), editable);
    } catch { setNotice("保存失败，暂不切换块。请重试或复制内容备份。"); }
    finally { setClosing(false); }
  };
  const insertUrl = () => {
    if (!editor || !editable) return;
    const value = url.trim();
    if (!/^(https?:\/\/|mailto:|tel:)/i.test(value) && !(insertKind === "image" && /^(nr-image:\/\/|data:image\/)/i.test(value))) {
      setNotice("请输入有效的链接或图片地址。"); return;
    }
    if (insertKind === "image") editor.chain().focus().setResizableImage({ src: value }).run();
    else if (editor.state.selection.empty) editor.chain().focus().insertContent({ type: "text", text: value, marks: [{ type: "link", attrs: { href: value } }] }).run();
    else editor.chain().focus().setLink({ href: value }).run();
    setUrl(""); setInsertKind(null);
  };
  const copy = async () => {
    if (!editor) return;
    if (codeConflict !== null) {
      try { await copyToClipboard(codeConflict, { reportFailure: true }); setCopyNotice("已复制冲突草稿"); }
      catch { setCopyNotice("复制失败，请重试。"); }
      return;
    }
    const slice = editor.state.doc.slice(0);
    const bodyText = clipboardSliceToPlainText(slice);
    const text = rootType === "htmlDetails" ? `${String(editor.state.doc.firstChild?.attrs.summary ?? "点击展开")}\n\n${bodyText}` : bodyText;
    try {
      const { dom } = editor.view.serializeForClipboard(slice);
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }), "text/html": new Blob([dom.innerHTML], { type: "text/html" }) })]);
      setCopyNotice("已复制块（保留格式）");
    } catch {
      try { await copyToClipboard(text, { reportFailure: true }); setCopyNotice("已复制块（纯文本）"); }
      catch { setCopyNotice("复制失败，请检查剪贴板权限。"); }
    }
  };
  const iconButton = (label: string, icon: Parameters<typeof ToolbarIcon>[0]["name"], run: () => void) =>
    <button type="button" title={label === "块内换行" ? "块内换行（Shift+Enter）" : label} aria-label={label} onMouseDown={event => event.preventDefault()} onClick={run}><ToolbarIcon name={icon} /></button>;

  return createPortal(<dialog ref={dialog} tabIndex={-1} className={`block-workspace${highlightActiveLine ? "" : " no-active-line"}`} data-block-type={rootType} role="dialog" aria-modal="true" aria-label={`${name}工作区`}
    onCancel={event => {
      event.preventDefault();
      if (closing || editor?.view.composing) return;
      if (deleteTarget) cancelDelete();
      else void close();
    }}
    onPointerDownCapture={dismissDeleteOutside}
    onFocusCapture={event => {
      // WebKit focuses the dialog itself between pointerdown and click on a button.
      if (event.target !== event.currentTarget) dismissDeleteOutside(event);
    }}
    onKeyDownCapture={event => {
      if (deleteTarget && event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        if (!closing) cancelDelete();
        return;
      }
      // Handle block search before editor keymaps; Mac Control+F stays with
      // native text editing or Vim navigation.
      if (!mermaidCodeBlock && !event.nativeEvent.isComposing && !event.altKey && !event.shiftKey
        && !(event.ctrlKey && event.metaKey) && isPrimaryShortcutModifier(event) && event.key.toLowerCase() === "f") {
        event.preventDefault(); event.stopPropagation();
        if (sensitive) { setNotice("加密正文不参与查找。"); return; }
        if (mermaidCodeBlock && !editable) setShowMermaidSource(true);
        if (flowCodeBlock && !editable) setShowFlowSource(true);
        if (findOpen) searchInput.current?.focus();
        else setFindOpen(true);
        return;
      }
    }}
    onKeyDown={event => event.stopPropagation()}>
    <header className="block-workspace-header">
      <strong>{name}</strong>
      {editable && rootType === "codeBlock" && vimModeEnabled && <span className="block-workspace-vim-mode" role="status">VIM {vimMode.toUpperCase()}</span>}
      <span className="block-workspace-header-spacer" aria-hidden="true" />
      <div className="block-workspace-view-controls">
        {editable && rootType === "codeBlock" && !flowCodeBlock && <CodeLanguageSelect editable value={normalizeCodeLanguage(editor?.state.doc.firstChild?.attrs.language) ?? ""} onChange={language => editor?.commands.updateAttributes("codeBlock", { language: language || null })} />}
        {rootType === "codeBlock" && (!mermaidCodeBlock || showMermaidSource) && (!flowCodeBlock || editable || showFlowSource) && <button type="button" aria-label={lineNumbers ? "隐藏代码行号" : "显示代码行号"} aria-pressed={lineNumbers} title="代码行号" onMouseDown={event => event.preventDefault()} onClick={() => {
          preservePosition(() => { setLineNumbers(!lineNumbers); saveBlockWorkspacePreferences({ lineNumbers: !lineNumbers }); });
        }}>行号</button>}
        {flowCodeBlock && !editable && <button type="button" aria-label={showFlowSource ? "显示 Flow 流程" : "显示 Flow 源码"} onClick={() => { setFindOpen(false); setShowFlowSource(value => !value); }}>{showFlowSource ? "流程" : "源码"}</button>}
        {flowCodeBlock && editable && <button type="button" aria-label="流程并排预览" aria-pressed={flowPreview} onClick={() => setFlowPreview(value => !value)}>并排预览</button>}
        {!mermaidCodeBlock && !readonly && <div role="group" aria-label="块模式">
          <button type="button" disabled={readonly || codeConflict !== null} aria-pressed={editable} aria-label={editable ? "切换到阅读模式" : "切换到编辑模式"} title={rootType === "codeBlock" ? `Tab 缩进，Shift+Tab 减少缩进；${isMacPlatform() ? "Cmd" : "Ctrl"}+Enter 退出到正文` : undefined} onClick={() => preservePosition(() => setMode(editable ? "read" : "edit"))}>{editable ? "阅读" : "编辑"}</button>
        </div>}
        {mermaidCodeBlock && !editable && <div role="group" aria-label="Mermaid 视图">
          <button type="button" aria-label={showMermaidSource ? "显示 Mermaid 图形" : "显示 Mermaid 源码"} aria-pressed={showMermaidSource} onClick={() => { setFindOpen(false); setShowMermaidSource(current => !current); }}>{showMermaidSource ? "图形" : "源码"}</button>
        </div>}
      </div>
      {(saveStatus === "error" || saveStatus === "saving" || saveStatus === "dirty") && <span className="block-workspace-save" data-error={saveStatus === "error"} role="status" title="本机保存状态，不代表已完成备份">{saveStatus === "error" ? "保存失败" : saveStatus === "dirty" && manualSave ? "未保存" : "保存中…"}</span>}
      <div className="block-workspace-actions">
        {iconButton("复制块", "copyBlock", () => void copy())}
        {!sensitive && !mermaidCodeBlock && iconButton("块内查找", "search", () => { if (flowCodeBlock && !editable) setShowFlowSource(true); setFindOpen(!findOpen); })}
        {canDelete && <>
          <button ref={deleteButton} className="block-workspace-delete" type="button" title="删除此块" aria-label="删除此块"
            disabled={closing || codeConflict !== null} aria-expanded={!!deleteTarget}
            onClick={() => setDeleteTarget(deleteTarget ? null : { doc: source.state.doc, position: position.current })}>
            <ToolbarIcon name="trash" />
          </button>
          <span className="block-workspace-divider" aria-hidden="true" />
        </>}
        <button type="button" aria-label="关闭块工作区" title="关闭" disabled={closing} onClick={() => void close()}><ToolbarIcon name="close" /></button>
      </div>
      {canDelete && deleteTarget && <div className="block-workspace-delete-confirm" role="group" aria-label="确认删除此块？">
        <span>确认删除此块？</span>
        <button type="button" autoFocus disabled={closing} onClick={cancelDelete}>取消</button>
        <button type="button" className="block-workspace-delete-accept" disabled={closing} onClick={() => void confirmDelete()}>确认删除</button>
      </div>}
    </header>
    {findOpen && !sensitive && <div className="block-workspace-find" role="search" aria-label="当前块查找">
      <input ref={searchInput} autoFocus aria-label="在当前块查找" placeholder="在当前块查找" value={query} onChange={event => { setQuery(event.target.value); setMatchIndex(0); }} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); navigateMatch(event.shiftKey ? -1 : 1); } }} />
      <span>{matches.length ? `${Math.min(matchIndex + 1, matches.length)} / ${matches.length}` : "0 / 0"}</span>
      {iconButton("上一个匹配", "chevronLeft", () => navigateMatch(-1))}
      {iconButton("下一个匹配", "chevronRight", () => navigateMatch(1))}
      {editable && <>
        <input aria-label="当前块替换为" placeholder="替换为" value={replacement} onChange={event => setReplacement(event.target.value)} />
        <button type="button" onClick={() => replace(false)}>替换</button>
        <button type="button" onClick={() => replace(true)}>替换本块全部</button>
      </>}
    </div>}
    {findOpen && rootType === "codeBlock" && <div className="block-workspace-options"><form onSubmit={event => {
        event.preventDefault();
        const lines = editor?.state.doc.firstChild?.textContent.split("\n") ?? [];
        const number = Number(line);
        if (!Number.isInteger(number) || number < 1 || number > lines.length) { setNotice(`请输入 1–${lines.length} 的行号`); return; }
        reveal(1 + lines.slice(0, number - 1).reduce((length, text) => length + text.length + 1, 0));
      }}><input aria-label="跳转代码行" placeholder="行号" inputMode="numeric" value={line} onChange={event => setLine(event.target.value)} /><button type="submit">跳转</button></form>
    </div>}
    {editable && editor && <div className="block-workspace-tools" role="toolbar" aria-label="块编辑工具">
      <EditorToolGroup name="history">
        {iconButton("撤销", "undo", () => { source.commands.undo(); })}
        {iconButton("重做", "redo", () => { source.commands.redo(); })}
      </EditorToolGroup>
      {rootType !== "codeBlock" && <>
        <EditorToolGroup name="inline">
          {iconButton("粗体", "bold", () => { editor.chain().focus().toggleBold().run(); })}
          {iconButton("斜体", "italic", () => { editor.chain().focus().toggleItalic().run(); })}
          {iconButton("删除线", "strike", () => { editor.chain().focus().toggleStrike().run(); })}
          {iconButton("行内代码", "code", () => { editor.chain().focus().toggleCode().run(); })}
          {iconButton("添加或编辑链接", "link", () => { setInsertKind("link"); setUrl(String(editor.getAttributes("link").href ?? "")); })}
          {iconButton("移除链接", "unlink", () => { editor.chain().focus().unsetLink().run(); })}
        </EditorToolGroup>
        <EditorToolGroup name="text">
          <span className="block-workspace-select">
            <select aria-label="文字字号" defaultValue="" onChange={event => preserveReadingPositions(() => editor.chain().focus(undefined, { scrollIntoView: false }).setMark("textStyle", { fontSize: event.target.value || null }).run())}>
              <option value="">默认字号</option>{[12, 14, 16, 18, 20, 24, 32].map(size => <option key={size} value={size}>{size}</option>)}
            </select>
            <span className="toolbar-dropdown-caret" aria-hidden="true"><DisclosureIcon expanded /></span>
          </span>
          <label>文字颜色<input type="color" value={color} onChange={event => { setColor(event.target.value); editor.chain().focus().setColor(event.target.value).run(); }} /></label>
          {iconButton("清除文字颜色", "clearColor", () => { editor.chain().focus().unsetColor().run(); })}
        </EditorToolGroup>
        <EditorToolGroup name="blocks">
          <span className="block-workspace-select">
            <select aria-label="段落样式" defaultValue="paragraph" onChange={event => {
              if (event.target.value === "paragraph") editor.chain().focus().setParagraph().run();
              else editor.chain().focus().setHeading({ level: Number(event.target.value) as 1 | 2 | 3 | 4 | 5 | 6 }).run();
            }}><option value="paragraph">正文</option>{[1, 2, 3, 4, 5, 6].map(level => <option key={level} value={level}>H{level}</option>)}</select>
            <span className="toolbar-dropdown-caret" aria-hidden="true"><DisclosureIcon expanded /></span>
          </span>
          {iconButton("插入代码块", "codeBlock", () => { editor.chain().focus().setNode("codeBlock").run(); })}
          {iconButton("无序列表", "bullet", () => { editor.chain().focus().toggleBulletList().run(); })}
          {iconButton("有序列表", "ordered", () => { editor.chain().focus().toggleOrderedList().run(); })}
        </EditorToolGroup>
      </>}
      <EditorToolGroup name="indent">
        {iconButton("减少缩进", "outdent", () => { editor.chain().focus().updateAttributes(rootType, { indent: Math.max(0, Number(editor.state.doc.firstChild?.attrs.indent ?? 0) - 1) }).run(); })}
        {iconButton("增加缩进", "indent", () => { editor.chain().focus().updateAttributes(rootType, { indent: Math.min(8, Number(editor.state.doc.firstChild?.attrs.indent ?? 0) + 1) }).run(); })}
        {rootType !== "codeBlock" && iconButton("块内换行", "lineBreak", () => { editor.chain().focus().setHardBreak().run(); })}
      </EditorToolGroup>
      {rootType !== "codeBlock" && (
        <EditorToolGroup name="insert">
          {iconButton("插入图片地址", "image", () => { setInsertKind("image"); setUrl(""); })}
          {iconButton("上传图片", "uploadImage", () => imageInput.current?.click())}
          {iconButton("插入表格", "table", () => { editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); })}
          <input ref={imageInput} type="file" accept="image/*" hidden onChange={async event => {
            const file = event.target.files?.[0]; event.target.value = "";
            if (!file || !file.type.startsWith("image/")) return;
            const selection = editor.state.selection.getBookmark();
            const documentBeforeUpload = editor.state.doc;
            try {
              const src = await writeImage(file);
              if (editor.isDestroyed || !editableRef.current || !source.isEditable) return;
              if (editor.state.doc !== documentBeforeUpload) { setNotice("图片读取期间内容已改变，请在新位置重新插入。"); return; }
              editor.view.dispatch(editor.state.tr.setSelection(selection.resolve(editor.state.doc)));
              editor.chain().focus().setResizableImage({ src }).run();
            } catch { setNotice("图片插入失败，请重试。"); }
          }} />
        </EditorToolGroup>
      )}
    </div>}
    {insertKind && editable && <form className="block-workspace-options" onSubmit={event => { event.preventDefault(); insertUrl(); }}>
      <input aria-label={insertKind === "link" ? "链接地址" : "图片地址"} placeholder="https://…" value={url} onChange={event => setUrl(event.target.value)} autoFocus />
      <button type="submit">插入</button><button type="button" onClick={() => setInsertKind(null)}>取消</button>
    </form>}
    {notice && <div className="block-workspace-notice" data-error={notice.includes("失败")} role="status">{notice}</div>}
    {codeConflict !== null && <div className="block-workspace-notice" role="alert">
      <button type="button" onClick={() => void copy()}>复制草稿</button>
      <button type="button" onClick={() => { conflictRef.current = false; setCodeConflict(null); setNotice(""); }}>放弃草稿并重新载入原块</button>
    </div>}
    <CopyBlockNotice message={copyNotice} onClose={() => setCopyNotice("")} withinDialog />
    {rootType === "htmlDetails" && <div className="block-workspace-details-field">
      <label htmlFor="block-workspace-details-summary">标题</label>
      <input id="block-workspace-details-summary" aria-label="折叠区块标题" value={detailsSummary} disabled={!editable}
        onChange={event => {
          const value = event.target.value;
          setDetailsSummary(value);
          const current = editor?.state.doc.firstChild;
          if (current?.type.name === "htmlDetails" && editable)
            editor?.view.dispatch(editor.state.tr.setNodeMarkup(0, undefined, { ...current.attrs, summary: value }));
        }} />
      <span>正文</span>
    </div>}
    <div ref={body} className={`block-workspace-body editor-content${flowCodeBlock && editable && flowPreview ? " flow-edit-split" : ""}`} style={{ fontSize: `${fontSize}px`, tabSize }} onPasteCapture={event => { if (!editable) event.preventDefault(); }} onBeforeInputCapture={event => { if (!editable) event.preventDefault(); }}>
      {editable && rootType === "codeBlock" ? (
        <Suspense fallback={<div className="block-workspace-code-loading" aria-busy="true" />}>
        <CodeMirrorBlockEditor vimEnabled={vimModeEnabled}
          value={codeConflict ?? editor?.state.doc.firstChild?.textContent ?? initial.textContent}
          language={codeLanguage === "flow" ? "markdown" : codeLanguage}
          wrap={wrap}
          lineNumbers={lineNumbers}
          onUndo={() => { source.commands.undo(); }}
          onRedo={() => { source.commands.redo(); }}
          onExit={() => void close(true)}
          onModeChange={setVimMode}
          onChange={(value, base) => {
            if (!editableRef.current || source.isDestroyed || !source.isEditable) return;
            const node = position.current < source.state.doc.content.size
              ? source.state.doc.nodeAt(position.current) : null;
            if (!node || node.type.name !== rootType || conflictRef.current || node.textContent !== base) {
              conflictRef.current = true;
              setCodeConflict(value);
              setNotice("原块已更新，已保留草稿并暂停写回。请复制草稿或重新载入原块。");
              return;
            }
            if (node.textContent === value) return;
            source.view.dispatch(source.state.tr.replaceWith(
              position.current + 1,
              position.current + node.nodeSize - 1,
              value ? source.schema.text(value) : [],
            ));
          }}
        />
        </Suspense>
      ) : flowCodeBlock && !showFlowSource ? <DeferredFlowBlock source={editor?.state.doc.firstChild?.textContent ?? initial.textContent} />
        : mermaidCodeBlock && !showMermaidSource ? <MermaidDiagram
        source={editor?.state.doc.firstChild?.textContent ?? initial.textContent}
        interactive
        initialView={mermaidView}
        onViewChange={setMermaidView}
      />
        : <EditorContent editor={editor} />}
      {flowCodeBlock && editable && flowPreview && <aside className="flow-workspace-preview" aria-label="流程块预览"><DeferredFlowBlock source={codeConflict ?? editor?.state.doc.firstChild?.textContent ?? initial.textContent} /></aside>}
    </div>
    {peers.length > 1 && <nav className="block-workspace-navigation" aria-label={request.selectedPositions ? "所选块导航" : mermaidCodeBlock ? "Mermaid 图形导航" : "同类块导航"}>
      <button type="button" disabled={closing || peerIndex <= 0} onClick={() => void nextBlock(-1)}><ToolbarIcon name="chevronLeft" />上一个{request.selectedPositions ? "块" : mermaidCodeBlock ? "图形" : name}</button>
      <span>{peerIndex + 1} / {peers.length}</span>
      <button type="button" disabled={closing || peerIndex >= peers.length - 1} onClick={() => void nextBlock(1)}>下一个{request.selectedPositions ? "块" : mermaidCodeBlock ? "图形" : name}<ToolbarIcon name="chevronRight" /></button>
    </nav>}
  </dialog>, document.body);
}
