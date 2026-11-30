import type { DocumentToolCommand, DocumentToolId } from "../lib/document-tool-commands";
import { withEditorCommandTrigger } from "../lib/editor-command-surface";
import { shortcutTitle } from "../lib/editor-shortcuts";
import { ToolbarIcon } from "./ToolbarIcon";

export function DocumentToolButton({ id, label, command, className, announceExpanded = false }: {
  id: Exclude<DocumentToolId, "document.replace">;
  label: string;
  command: DocumentToolCommand;
  className?: string;
  announceExpanded?: boolean;
}) {
  return <button
    type="button"
    className={className}
    title={shortcutTitle(id, label)}
    aria-label={label}
    aria-pressed={command.expanded}
    aria-expanded={announceExpanded ? command.expanded : undefined}
    disabled={command.enabled === false}
    onClick={event => withEditorCommandTrigger(event.currentTarget, command.toggle ?? command.run)}
  ><ToolbarIcon name={id === "document.find" ? "search" : "jumpLine"} /></button>;
}
