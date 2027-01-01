import { EditorToolGroup } from "./EditorToolGroup";
import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { DocumentToolbar } from "./DocumentChrome";
import { ToolbarIcon } from "./ToolbarIcon";
import { BlockActionMenu } from "./BlockActionMenu";
import { editorCommandTrigger } from "../lib/editor-command-surface";
import type { EditorSessionCommand } from "../lib/editor-session-commands";
import { DocumentToolButton } from "./DocumentToolButton";

/** Read commands have no persistence or file identity. Each host supplies the
 * same capabilities against its current renderer and authoritative selection. */
export function DocumentReadingToolbar({
  toolbarRef,
  active = true,
  headingLevels,
  findCommand,
  jumpCommand,
  collapseCommand,
  expandCommand,
  onFoldLevel,
  onCopy,
  onExportPdf,
  onExportHtml,
  canCopy = false,
  findLabel = "文档查找",
  className = "",
  ariaLabel = "文档阅读工具",
  extraTools,
}: {
  toolbarRef?: RefObject<HTMLDivElement>;
  active?: boolean;
  headingLevels: readonly number[];
  findCommand: EditorSessionCommand;
  jumpCommand: EditorSessionCommand;
  collapseCommand: EditorSessionCommand;
  expandCommand: EditorSessionCommand;
  onFoldLevel: (level: number) => void;
  onCopy?: () => void;
  onExportPdf?: () => void;
  onExportHtml?: () => void;
  canCopy?: boolean;
  findLabel?: string;
  className?: string;
  ariaLabel?: string;
  extraTools?: ReactNode;
}) {
  const [foldMenu, setFoldMenu] = useState<HTMLElement | null>(null);
  const { checked: findOpen } = findCommand;
  const { checked: jumpOpen } = jumpCommand;
  useEffect(() => {
    if (!active || findOpen || jumpOpen) setFoldMenu(null);
  }, [active, findOpen, jumpOpen]);
  const levels = [...new Set(headingLevels)].sort((a, b) => a - b);
  return (
    <>
      <DocumentToolbar
        ref={toolbarRef}
        className={`document-reading-tools ${className}`.trim()}
        aria-label={ariaLabel}
      >
        <EditorToolGroup name="find">
          <DocumentToolButton
            id="document.find"
            label={findLabel}
            className="menu-btn"
            command={findCommand}
          />
          <DocumentToolButton
            id="document.jump"
            label="跳转块"
            className="menu-btn"
            command={jumpCommand}
          />
        </EditorToolGroup>
        <EditorToolGroup name="fold">
          <button
            type="button"
            className="menu-btn"
            aria-label="折叠全部标题"
            title="折叠全部标题"
            disabled={collapseCommand.enabled === false}
            aria-pressed={collapseCommand.checked}
            onClick={collapseCommand.run}
          >
            <ToolbarIcon name="collapseAll" />
          </button>
          <button
            type="button"
            className="menu-btn"
            aria-label="展开全部标题"
            title="展开全部标题"
            disabled={expandCommand.enabled === false}
            aria-pressed={expandCommand.checked}
            onClick={expandCommand.run}
          >
            <ToolbarIcon name="expandAll" />
          </button>
          {levels.length > 1 && (
            <button
              type="button"
              className="menu-btn toolbar-split-caret"
              aria-label="选择标题折叠级别"
              title="选择标题折叠级别"
              aria-expanded={!!foldMenu}
              aria-haspopup="menu"
              onClick={(event) => {
                // Selection tools forward the host command; anchor to the visible
                // invocation button rather than the original toolbar button.
                const trigger = editorCommandTrigger(event.currentTarget);
                setFoldMenu((previous) => (previous ? null : trigger));
              }}
            >
              ▾
            </button>
          )}
        </EditorToolGroup>
        {onCopy && (
          <EditorToolGroup name="clipboard">
            <button
              type="button"
              className="menu-btn"
              aria-label="复制"
              title="复制（⌘C / Ctrl+C）"
              disabled={!canCopy}
              onMouseDown={(event) => event.preventDefault()}
              onClick={onCopy}
            >
              <ToolbarIcon name="copy" />
            </button>
          </EditorToolGroup>
        )}
        {(onExportPdf || onExportHtml) && (
          <EditorToolGroup name="export">
            {onExportPdf && (
              <button
                type="button"
                className="menu-btn"
                aria-label="导出 PDF"
                title="导出 PDF"
                onClick={onExportPdf}
              >
                <ToolbarIcon name="pdfFile" />
              </button>
            )}
            {onExportHtml && (
              <button
                type="button"
                className="menu-btn"
                aria-label="导出 HTML"
                title="导出 HTML"
                onClick={onExportHtml}
              >
                <ToolbarIcon name="htmlFile" />
              </button>
            )}
          </EditorToolGroup>
        )}
        {extraTools}
      </DocumentToolbar>
      {foldMenu && (
        <BlockActionMenu
          title="标题折叠级别"
          trigger={foldMenu}
          placement="below"
          actions={levels.map((level) => ({
            label: `显示至 H${level}`,
            run: () => onFoldLevel(level),
          }))}
          onClose={() => setFoldMenu(null)}
        />
      )}
    </>
  );
}
