import { EditorToolGroup } from "./EditorToolGroup";
import { anchoredMenuPosition } from "../lib/anchored-menu-position";
import { shortcutTitle } from "../lib/editor-shortcuts";
import { selectWholeDocument } from "../extensions/BlockSelectAll";
import { commandMenuAnchor, commandMenuPlacement, commandMenuContextOwner, completeCommandMenu, clearCommandAnchors, withEditorCommandTrigger } from "../lib/editor-command-surface";
import { applyToolbarColor } from "../lib/toolbar-color";
import { useToolbarColor } from "../hooks/useToolbarColor";
import { EditorBackgroundMenu } from "./EditorBackgroundMenu";
import { OrderedListNumberingMenu } from "./OrderedListNumberingMenu";
import { insertEditorFlowBlock, insertEditorTable } from "../lib/editor-toolbar-commands";
import { resetTableColumnWidths } from "../extensions/ContentSizedTable";
import { insertTableAxis } from "../lib/table-insertion";
import { exitCurrentStructuredBlock } from "../extensions/StructuredBlockExit";
import { type ReactNode, type RefObject } from "react";
import type { Editor } from "@tiptap/core";
import type { EditorToolbarMenu } from "../hooks/useEditorToolbarMenus";
import { ToolbarIcon } from "./ToolbarIcon";
import { useLayoutEffect } from "react";
import { useSelectionFontSize } from "../hooks/useSelectionFontSize";
import { preserveReadingPositions } from "../lib/reading-position";
import type { EditorSessionCommand } from "../lib/editor-session-commands";

// Controlled by the editor session: extraction must not remount menu state or
// move selection restoration/native touch handlers away from .editor-menu.
export interface EditorToolbarProps {
  editor: Editor;
  readonly?: boolean;
  history: { undo: EditorSessionCommand; redo: EditorSessionCommand };
  saveStatus?: "clean" | "dirty" | "saving" | "saved" | "error";
  layout: {
    showBlankBlockShortcut: boolean;
    toolbarRef: RefObject<HTMLDivElement>;
  };
  menus: {
    backgroundOpen: boolean;
    setBackgroundOpen: (open: boolean) => void;
    colorOpen: boolean;
    setColorOpen: (open: boolean) => void;
    sizeOpen: boolean;
    setSizeOpen: (open: boolean) => void;
    headingOpen: boolean;
    setHeadingOpen: (open: boolean) => void;
    orderedOpen: boolean;
    setOrderedOpen: (open: boolean) => void;
    blockOpen: boolean;
    setBlockOpen: (open: boolean) => void;
    styleOpen: boolean;
    setStyleOpen: (open: boolean) => void;
    clipOpen: boolean;
    setClipOpen: (open: boolean) => void;
    tableOpen: boolean;
    setTableOpen: (open: boolean) => void;
    moreOpen: boolean;
    setMoreOpen: (open: boolean) => void;
    linkOpen: boolean;
    setLinkOpen: (open: boolean) => void;
    headingPage: number;
    setHeadingPage: (page: number) => void;
    linkUrl: string;
    setLinkUrl: (url: string) => void;
    closeMore: () => void;
    toggleMobileToolbarMenu: (menu: EditorToolbarMenu, isOpen: boolean) => void;
  };
  actions: {
    runToolbarFormat: (format: "bold" | "italic" | "strike") => void;
    changeSelectedBlockIndent: (delta: 1 | -1) => void;
    handleToggleCodeBlock: () => void;
    insertBlankBlockAfterCurrent: () => void;
    hasSelection: () => boolean;
    convertSelectionFromMarkdown: () => void;
    setTableSelection: (kind: "row" | "column" | "table") => void;
    copySelectedTableCells: () => Promise<void>;
    clearSelectedTableCells: () => void;
    setTableCellAlignment: (align: "left" | "center" | "right") => void;
    handleCopy: () => Promise<void>;
    handleCopyBlock: () => Promise<void>;
    copyReference?: (kind: "block" | "position") => Promise<void>;
    handleCut: () => Promise<void>;
    handleClipboardPaste: () => Promise<void>;
    handleExportMarkdown: () => Promise<void>;
    handleExportPdf?: () => void;
    handleExportHtml?: () => void;
    openEditorReplace: () => void;
    toggleCurrentBookmark: () => void;
    openDocumentBookmarks: () => void;
    setLinkDialogUrl: (url: string) => void;
    setLinkDialog: (open: boolean) => void;
    setImageDialog: (open: boolean) => void;
  };
  editorFontSize: number;
  onEditorFontSizeChange: (size: number) => void;
  showCodeLineNumbers: boolean;
  onCodeLineNumbersChange: (show: boolean) => void;
  selectedTableCellCount: number;
  hasCurrentBookmark: boolean;
  bookmarkCount: number;
}

// ── 预设颜色 ──

const PRESET_COLORS = [
  "#000000", "#434343", "#666666", "#999999", "#b7b7b7", "#cccccc",
  "#d91e18", "#e67e23", "#feea3a", "#8ec63f", "#22a577", "#3daee9",
  "#7030a0", "#ffffff",
];

const FONT_SIZES = [12, 14, 16, 18, 20, 24, 28, 32];
const dropdownCaret = <span className="toolbar-dropdown-caret" aria-hidden="true"><span className="toolbar-solid-caret" /></span>;

const btn = (label: ReactNode, action: () => void, active?: boolean, title?: string, disabled?: boolean, shortcut?: string, accessibleLabel?: string) => (
  <button
    className={`menu-btn ${active ? "active" : ""}`}
    onClick={disabled ? undefined : event => withEditorCommandTrigger(event.currentTarget, action)}
    type="button"
    title={shortcut && title ? shortcutTitle(shortcut, title.replace(/ \(Ctrl[^)]*\)/, "")) : title}
    aria-label={accessibleLabel ?? title}
    disabled={disabled}
    data-context-visible={title?.startsWith("标题 ") || undefined}
  >
    {label}
  </button>
);

/** Only group the live buttons. All commands still use the owning editor session. */
export function EditorToolbarContents({ editor, readonly, history, saveStatus, layout, menus, actions, editorFontSize, onEditorFontSizeChange, showCodeLineNumbers, onCodeLineNumbersChange, selectedTableCellCount }: EditorToolbarProps) {
  const { toolbarRef } = layout;
  const codeLinesLabel = showCodeLineNumbers ? "隐藏所有代码块的行号" : "显示所有代码块的行号";
  const [lastColor, rememberColor] = useToolbarColor("text", "#d91e18");
  const applyColor = (color: string) => { rememberColor(color); applyToolbarColor(editor, "text", color); };
  const selectionSize = useSelectionFontSize(editor, editorFontSize);
  const {
    backgroundOpen, setBackgroundOpen, colorOpen, setColorOpen, sizeOpen, setSizeOpen,
    headingOpen, headingPage, setHeadingPage,
    orderedOpen, setOrderedOpen, blockOpen, styleOpen,
    clipOpen, tableOpen, setTableOpen,
    toggleMobileToolbarMenu,
  } = menus;
  const {
    changeSelectedBlockIndent, handleToggleCodeBlock,
    hasSelection, convertSelectionFromMarkdown,
    setTableSelection, copySelectedTableCells, clearSelectedTableCells, setTableCellAlignment,
    handleCopy, handleCut, handleClipboardPaste, handleExportMarkdown, handleExportPdf, handleExportHtml,
    setLinkDialogUrl, setLinkDialog, setImageDialog,
  } = actions;
  const toggleBlockquote = () => {
    const before = editor.state.doc;
    editor.chain().focus().toggleBlockquote().run();
    if (editor.state.doc === before) editor.chain().focus().setNode("blockquote").run();
  };
  const clearTextFormatting = () => {
    editor.chain().focus().unsetAllMarks().run();
  };
  // Top-layer menus escape scroll clipping and transformed ancestors while
  // retaining toolbar DOM containment, selection and dismissal handlers.
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const position = () => {
      toolbar.querySelectorAll<HTMLElement>(".menu-dropdown-list").forEach(menu => {
        const owner = commandMenuContextOwner(menu);
        if (owner) menu.dataset.editorContextOwner = owner;
        else delete menu.dataset.editorContextOwner;
        const anchor = commandMenuAnchor(menu) ?? menu.parentElement?.getBoundingClientRect();
        if (!anchor) return;
        if (typeof menu.showPopover === "function") {
          menu.setAttribute("popover", "manual");
          if (!menu.matches(":popover-open")) menu.showPopover();
          menu.style.margin = "2px 0 0";
          menu.style.right = "auto";
          menu.style.bottom = "auto";
        }
        menu.style.position = "fixed";
        const below = window.innerHeight - anchor.bottom - 12;
        const above = anchor.top - 12;
        const flip = below < Math.min(menu.scrollHeight, 240) && above > below;
        menu.style.maxHeight = `${Math.max(40, flip ? above : below)}px`;
        const side = commandMenuPlacement(menu) === "side";
        if (side) menu.style.maxHeight = `${window.innerHeight - 16}px`;
        const position = anchoredMenuPosition(anchor, { width: menu.offsetWidth, height: menu.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, side ? "side" : "below");
        menu.style.top = `${side ? position.y : flip ? Math.max(8, anchor.top - menu.offsetHeight - 4) : anchor.bottom}px`;
        menu.style.left = `${position.x}px`;

        menu.style.overflowY = "auto";
      });
    };
    position();
    const resetAnchor = (event: PointerEvent) => { if (event.isTrusted && !(event.target as Element)?.closest(".menu-dropdown-list")) clearCommandAnchors(toolbar); };
    const resetKeyboardAnchor = (event: KeyboardEvent) => { if (event.isTrusted && ["Enter", " "].includes(event.key) && !(event.target as Element)?.closest(".menu-dropdown-list")) clearCommandAnchors(toolbar); };
    const complete = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target?.closest<HTMLButtonElement>("button");
      const menu = button?.closest<HTMLElement>(".menu-dropdown-list");
      if (menu && button && !button.disabled && button.getAttribute("aria-haspopup") !== "menu") completeCommandMenu(menu);
    };
    toolbar.addEventListener("click", complete);
    toolbar.addEventListener("keydown", resetKeyboardAnchor, true);
    toolbar.addEventListener("pointerdown", resetAnchor, true);
    window.addEventListener("nr:editor-command-anchor", position);
    toolbar.addEventListener("scroll", position);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    const resize = new ResizeObserver(position);
    resize.observe(toolbar);
    const changes = new MutationObserver(position);
    changes.observe(toolbar, { childList: true, subtree: true });
    return () => {
      toolbar.removeEventListener("click", complete);
      toolbar.removeEventListener("keydown", resetKeyboardAnchor, true);
      toolbar.removeEventListener("pointerdown", resetAnchor, true);
      window.removeEventListener("nr:editor-command-anchor", position);
      toolbar.removeEventListener("scroll", position);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      resize.disconnect();
      changes.disconnect();
    };
  }, [toolbarRef, backgroundOpen, colorOpen, sizeOpen, headingOpen, orderedOpen, blockOpen, styleOpen, clipOpen, tableOpen]);

  return (<>
    <EditorToolGroup name="find">
      {btn(<ToolbarIcon name="search" />, actions.openEditorReplace, false, "查找与替换", readonly, "document.replace")}
    </EditorToolGroup>
    <EditorToolGroup name="history">
      <span className="toolbar-history-actions">
        {btn(<span className="toolbar-history-icon toolbar-history-icon-undo"><ToolbarIcon name="undo" /></span>, history.undo.run, false, "撤销 (Ctrl+Z)", history.undo.enabled === false, "edit.undo")}
        {btn(<span className="toolbar-history-icon toolbar-history-icon-redo"><ToolbarIcon name="redo" /></span>, history.redo.run, false, "重做 (Ctrl+Y)", history.redo.enabled === false, "edit.redo")}
      </span>
    </EditorToolGroup>
    <EditorToolGroup name="inline">
      {btn(<ToolbarIcon name="bold" />, () => editor.chain().focus().toggleBold().run(), editor.isActive("bold"), "加粗 (Ctrl+B)", readonly, "format.bold")}
      {btn(<ToolbarIcon name="italic" />, () => editor.chain().focus().toggleItalic().run(), editor.isActive("italic"), "斜体 (Ctrl+I)", readonly, "format.italic")}
      {btn(<ToolbarIcon name="strike" />, () => editor.chain().focus().toggleStrike().run(), editor.isActive("strike"), "删除线 (Ctrl+Shift+X)", readonly, "format.strike")}
      {btn(<ToolbarIcon name="code" />, () => editor.chain().focus().toggleCode().run(), editor.isActive("code"), "行内代码", readonly, "format.code")}
      {btn(<ToolbarIcon name="link" />, () => { setLinkDialogUrl(editor.getAttributes("link").href || ""); setLinkDialog(true); }, false, "添加或编辑链接", readonly, "format.link")}
    </EditorToolGroup>
    <EditorToolGroup name="text">
      <div className="menu-dropdown" data-toolbar-tool="size">
        <button className="menu-btn" onClick={(e) => { e.stopPropagation(); if (!readonly) toggleMobileToolbarMenu("size", sizeOpen); }} type="button" title="字号" aria-label="字号" aria-expanded={sizeOpen} disabled={readonly}>
          {selectionSize}{dropdownCaret}
        </button>
        {sizeOpen && (
          <div className="menu-dropdown-list">
            {FONT_SIZES.map((s) => (
              <button
                key={s}
                className={`menu-dropdown-item ${selectionSize === String(s) ? "active" : ""}`}
                onClick={() => {
                  preserveReadingPositions(() => editor.chain().focus(undefined, { scrollIntoView: false }).setFontSize(String(s)).run());
                  setSizeOpen(false);
                }}
                type="button"
              >
                {s}px
              </button>
            ))}
            <div className="menu-dropdown-sep" />
            <button
              className="menu-dropdown-item"
              onClick={() => {
                preserveReadingPositions(() => editor.chain().focus(undefined, { scrollIntoView: false }).unsetFontSize().run());
                setSizeOpen(false);
              }}
              type="button"
            >
              清除
            </button>
          </div>
        )}
      </div>
      {/* 文字颜色 */}
      <div className="menu-dropdown toolbar-split-button" data-toolbar-tool="color">
        <button
          className="menu-btn"
          onClick={() => { if (!readonly) { applyColor(lastColor); setColorOpen(false); } }}
          type="button"
          title="文字颜色"
          disabled={readonly}
          aria-label={`应用文字颜色 ${lastColor}`}
        >
          <span className="color-preview" style={{ backgroundColor: lastColor }} />
          <ToolbarIcon name="font" />
        </button>
        <button className="menu-btn toolbar-split-caret" type="button" title="选择文字颜色" aria-label="选择文字颜色" aria-expanded={colorOpen} disabled={readonly}
          onClick={event => { event.stopPropagation(); toggleMobileToolbarMenu("color", colorOpen); }}>{dropdownCaret}</button>
        {colorOpen && (
          <div className="menu-dropdown-list color-grid" role="group" aria-label="文字颜色选项">
            <div className="color-swatches">
            {PRESET_COLORS.map((c) => (
              <button
                key={c}
                className={`color-swatch ${lastColor === c ? "active" : ""}`}
                style={{ backgroundColor: c }}
                onClick={() => {
                  applyColor(c);
                  setColorOpen(false);
                }}
                title={c}
                type="button"
              />
            ))}
            </div>
            <label className="menu-dropdown-control">
              自定义颜色
              <input type="color" aria-label="自定义文字颜色" value={lastColor}
                onChange={event => applyColor(event.target.value)} />
            </label>
            <div className="menu-dropdown-sep" />
            <button
              className="menu-dropdown-item"
              onClick={() => {
                applyToolbarColor(editor, "text", null);
                setColorOpen(false);
              }}
              type="button"
            >
              清除颜色
            </button>
          </div>
        )}
      </div>
      <EditorBackgroundMenu editor={editor} readonly={readonly} open={backgroundOpen} setOpen={setBackgroundOpen} onToggle={() => toggleMobileToolbarMenu("background", backgroundOpen)} />
      {btn(<ToolbarIcon name="erase" />, clearTextFormatting, false, "清除格式", readonly, "format.clear")}
    </EditorToolGroup>
    <EditorToolGroup name="headings">
      {btn(<ToolbarIcon name="paragraph" />, () => editor.chain().focus().clearNodes().run(), false, "正文", readonly, "format.paragraph")}
      {[1, 2, 3, 4, 5, 6].map((lvl) => (
        <span key={lvl} hidden={headingPage === 0 ? lvl > 3 : lvl <= 3}>
          {btn(`H${lvl}`, () => editor.chain().focus().toggleHeading({ level: lvl as 1 | 2 | 3 | 4 | 5 | 6 }).run(), editor.isActive("heading", { level: lvl }), `标题 ${lvl}`, readonly, `format.h${lvl}`)}
        </span>
      ))}
      <button
        className="menu-btn menu-btn-sm"
        onClick={() => setHeadingPage(headingPage === 0 ? 1 : 0)}
        data-command-presentation-only
        title={headingPage === 0 ? "显示 H4–H6" : "显示 H1–H3"}
        type="button"
      ><ToolbarIcon name={headingPage === 0 ? "chevronsRight" : "chevronsLeft"} /></button>
    </EditorToolGroup>
    <EditorToolGroup name="blocks">
      {btn(<ToolbarIcon name="codeBlock" />, handleToggleCodeBlock, editor.isActive("codeBlock"), "代码块 (Ctrl+Alt+C)", readonly, "format.codeblock")}
      {btn(<ToolbarIcon name="quote" />, toggleBlockquote, editor.isActive("blockquote"), "引用 (Ctrl+Shift+B)", readonly, "format.quote")}
      {btn(<ToolbarIcon name="bullet" />, () => editor.chain().focus().toggleBulletList().run(), editor.isActive("bulletList"), "无序列表 (Ctrl+Shift+8)", readonly, "format.bullet")}
      <div className="menu-dropdown ordered-list-toolbar toolbar-split-button">
      {btn(<ToolbarIcon name="ordered" />, () => editor.chain().focus().toggleOrderedList().run(), editor.isActive("orderedList"), "有序列表 (Ctrl+Shift+7)", readonly, "format.ordered")}
        <button type="button" className="menu-btn toolbar-split-caret" aria-label="有序列表编号" title="有序列表编号" disabled={readonly || !editor.isActive("orderedList")}
          aria-expanded={orderedOpen} onClick={event => { event.stopPropagation(); toggleMobileToolbarMenu("ordered", orderedOpen); }}>{dropdownCaret}</button>
        {orderedOpen && <div className="menu-dropdown-list"><OrderedListNumberingMenu editor={editor} onDone={() => setOrderedOpen(false)} /></div>}
      </div>
    </EditorToolGroup>
    <EditorToolGroup name="indent">
      {btn(<ToolbarIcon name="outdent" />, () => changeSelectedBlockIndent(-1), false, editor.isActive("codeBlock") ? "减少代码块缩进（代码内 Shift+Tab 仅减少代码缩进）" : "减少块缩进 (Shift+Tab)", readonly)}
      {btn(<ToolbarIcon name="indent" />, () => changeSelectedBlockIndent(1), false, editor.isActive("codeBlock") ? "增加代码块缩进（代码内 Tab 仅缩进代码）" : "增加块缩进 (Tab)", readonly)}
      {btn(<ToolbarIcon name="lineBreak" />, () => { editor.chain().focus().setHardBreak().run(); }, false, "块内换行（Shift+Enter）", readonly || editor.isActive("codeBlock") || !editor.can().setHardBreak(), undefined, "块内换行")}
      {(editor.isActive("codeBlock") || editor.isActive("blockquote")) && btn(<ToolbarIcon name="exit" />, () => { exitCurrentStructuredBlock(editor); }, false, "退出当前块（Ctrl+Enter）", readonly)}
      {layout.showBlankBlockShortcut && btn(<ToolbarIcon name="insertBlock" />, actions.insertBlankBlockAfterCurrent, false, "在当前块后插入空白块", readonly)}
    </EditorToolGroup>
    <EditorToolGroup name="insert">
      <button className="menu-btn" data-toolbar-tool="image" onClick={() => { if (!readonly) setImageDialog(true); }} type="button" title="插入图片" disabled={readonly}>
        <ToolbarIcon name="image" />
      </button>
      {btn(<ToolbarIcon name="table" />, () => insertEditorTable(editor), editor.isActive("table"), "插入 3×3 表格", readonly || editor.isActive("table"))}
      {btn(<ToolbarIcon name="flowDiagram" />, () => insertEditorFlowBlock(editor), false, "插入流程块", readonly)}
      {btn(<ToolbarIcon name="horizontalRule" />, () => editor.chain().focus().setHorizontalRule().run(), false, "水平分隔线", readonly)}
      {btn(<ToolbarIcon name="convertMarkdown" />, convertSelectionFromMarkdown, false, "转换所选 Markdown", readonly || !hasSelection())}
    </EditorToolGroup>
    {editor.isActive("table") && (
      <EditorToolGroup name="table">
        {btn(<ToolbarIcon name="tableRow" />, () => setTableSelection("row"), false, "选择当前行", readonly)}
        {btn(<ToolbarIcon name="tableColumn" />, () => setTableSelection("column"), false, "选择当前列", readonly)}
        <div className="menu-dropdown toolbar-table-menu">
          <button
            className="menu-btn active"
            onClick={(e) => { e.stopPropagation(); toggleMobileToolbarMenu("table", tableOpen); }}
            type="button"
            title="表格操作" aria-label="表格操作"
            aria-expanded={tableOpen}
          >表格{dropdownCaret}</button>
          {tableOpen && (
            <div className="menu-dropdown-list table-context-menu">
              <div className="table-selection-hint">
                {selectedTableCellCount > 0
                  ? `已选择 ${selectedTableCellCount} 个单元格`
                  : "拖动可连续选择；触屏可选择整行或整列"}
              </div>
              <button className="menu-dropdown-item" onClick={() => { setTableSelection("row"); setTableOpen(false); }} type="button">选择当前行</button>
              <button className="menu-dropdown-item" onClick={() => { setTableSelection("column"); setTableOpen(false); }} type="button">选择当前列</button>
              <button className="menu-dropdown-item" onClick={() => { setTableSelection("table"); setTableOpen(false); }} type="button">选择整个表格</button>
              {selectedTableCellCount > 0 && (
                <>
                  <button className="menu-dropdown-item" onClick={() => { void copySelectedTableCells(); setTableOpen(false); }} type="button">复制所选单元格</button>
                  <button className="menu-dropdown-item" onClick={() => { clearSelectedTableCells(); setTableOpen(false); }} type="button">清空所选单元格</button>
                </>
              )}
              <div className="menu-dropdown-sep" />
              <button className="menu-dropdown-item" disabled={readonly || !editor.can().mergeCells()} onClick={() => { editor.chain().focus().mergeCells().run(); setTableOpen(false); }} type="button">合并所选单元格</button>
              <button className="menu-dropdown-item" disabled={readonly || !editor.can().splitCell()} onClick={() => { editor.chain().focus().splitCell().run(); setTableOpen(false); }} type="button">拆分单元格</button>
              <div className="menu-dropdown-sep" />
              <button className="menu-dropdown-item" onClick={() => { insertTableAxis(editor, "row", "before"); setTableOpen(false); }} type="button">在上方添加行</button>
              <button className="menu-dropdown-item" onClick={() => { insertTableAxis(editor, "row", "after"); setTableOpen(false); }} type="button">在下方添加行</button>
              <button className="menu-dropdown-item" onClick={() => { insertTableAxis(editor, "column", "before"); setTableOpen(false); }} type="button">在左侧添加列</button>
              <button className="menu-dropdown-item" onClick={() => { insertTableAxis(editor, "column", "after"); setTableOpen(false); }} type="button">在右侧添加列</button>
              <div className="menu-dropdown-sep" />
              <button className="menu-dropdown-item" onClick={() => { resetTableColumnWidths(editor); setTableOpen(false); }} type="button">按内容调整列宽</button>
              <button className="menu-dropdown-item" onClick={() => { setTableCellAlignment("left"); setTableOpen(false); }} type="button">{selectedTableCellCount > 0 ? "所选单元格左对齐" : "当前列左对齐"}</button>
              <button className="menu-dropdown-item" onClick={() => { setTableCellAlignment("center"); setTableOpen(false); }} type="button">{selectedTableCellCount > 0 ? "所选单元格居中" : "当前列居中"}</button>
              <button className="menu-dropdown-item" onClick={() => { setTableCellAlignment("right"); setTableOpen(false); }} type="button">{selectedTableCellCount > 0 ? "所选单元格右对齐" : "当前列右对齐"}</button>
              <div className="menu-dropdown-sep" />
              <button className="menu-dropdown-item" onClick={() => { editor.chain().focus().deleteRow().run(); setTableOpen(false); }} type="button">{selectedTableCellCount > 0 ? "删除所选行" : "删除当前行"}</button>
              <button className="menu-dropdown-item" onClick={() => { editor.chain().focus().deleteColumn().run(); setTableOpen(false); }} type="button">{selectedTableCellCount > 0 ? "删除所选列" : "删除当前列"}</button>
              <button className="menu-dropdown-item danger" onClick={() => { editor.chain().focus().deleteTable().run(); setTableOpen(false); }} type="button">删除表格</button>
            </div>
          )}
        </div>
      </EditorToolGroup>
    )}
    <EditorToolGroup name="clipboard">
      <span className="toolbar-clipboard-actions" data-toolbar-tool="clipboard">
        {btn(<ToolbarIcon name="copy" />, handleCopy, false, "复制 (Ctrl+C)", readonly || !hasSelection(), "edit.copy")}
        {btn(<ToolbarIcon name="cut" />, handleCut, false, "剪切 (Ctrl+X)", readonly || !hasSelection(), "edit.cut")}
        {btn(<ToolbarIcon name="paste" />, handleClipboardPaste, false, "粘贴 (Ctrl+V)", readonly, "edit.paste")}
        {btn(<ToolbarIcon name="selectAll" />, () => selectWholeDocument(editor), false, "全选", false, "edit.all")}
        {btn(<ToolbarIcon name="copyBlock" />, () => { void actions.handleCopyBlock(); }, false, "复制块", false)}
      </span>
    </EditorToolGroup>
    {actions.copyReference && (
      <EditorToolGroup name="references">
        {btn(<ToolbarIcon name="blockReference" />, () => { void actions.copyReference!("block"); }, false, "复制块引用")}
        {btn(<ToolbarIcon name="positionReference" />, () => { void actions.copyReference!("position"); }, false, hasSelection() ? "复制选中文字引用" : "复制此处引用")}
      </EditorToolGroup>
    )}
    <EditorToolGroup name="view">
      <span className="toolbar-font-actions" data-toolbar-tool="font">
      {btn(<ToolbarIcon name="fontSmaller" />, () => onEditorFontSizeChange(Math.max(12, editorFontSize - 1)), false, "缩小字号", editorFontSize <= 12)}
      <span className="menu-font-size-label">{editorFontSize}</span>
      {btn(<ToolbarIcon name="fontLarger" />, () => onEditorFontSizeChange(Math.min(32, editorFontSize + 1)), false, "放大字号", editorFontSize >= 32)}
      </span>
      <button className={`menu-btn ${showCodeLineNumbers ? "active" : ""}`} onClick={() => onCodeLineNumbersChange(!showCodeLineNumbers)}
        title={codeLinesLabel} aria-label={codeLinesLabel}
        aria-pressed={showCodeLineNumbers} type="button"><ToolbarIcon name="lineNumbers" /></button>
    </EditorToolGroup>
    <EditorToolGroup name="export">
      <div className="toolbar-secondary">
      {btn(<ToolbarIcon name="markdownFile" />, () => { void handleExportMarkdown(); }, false, "导出 Markdown", false, "document.export-md")}
      {handleExportPdf && btn(<ToolbarIcon name="pdfFile" />, handleExportPdf, false, "导出 PDF", false, "document.export-pdf")}
      {handleExportHtml && btn(<ToolbarIcon name="htmlFile" />, handleExportHtml, false, "导出 HTML", false, "document.export-html")}
      </div>
    </EditorToolGroup>
    {saveStatus && saveStatus !== "clean" && (
      <span role="status" className={`save-status save-status-${saveStatus}`} title={
        saveStatus === "dirty" ? "未保存" :
        saveStatus === "saving" ? "保存中..." :
        saveStatus === "saved" ? "已保存到本机，不代表已完成备份" :
        saveStatus === "error" ? "保存失败" : ""
      }>
        <span className="toolbar-status-label">{saveStatus === "saving" ? "保存中" : saveStatus === "saved" ? "已存本机" : saveStatus === "error" ? "保存失败" : "未保存"}</span>
        {saveStatus === "saving" ? <ToolbarIcon name="saving" /> :
         saveStatus === "saved" ? <ToolbarIcon name="check" /> :
         saveStatus === "error" ? <ToolbarIcon name="warning" /> : "●"}
      </span>
    )}
  </>);
}
