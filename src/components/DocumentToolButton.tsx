import type { EditorSessionCommand } from "../lib/editor-session-commands";
import { withEditorCommandTrigger } from "../lib/editor-command-surface";
import { shortcutTitle } from "../lib/editor-shortcuts";
import { ToolbarIcon } from "./ToolbarIcon";

export function DocumentToolButton({ id, label, command, className, announceExpanded = false }: {
  id: "document.find" | "document.jump";
  label: string;
  command: EditorSessionCommand;
  className?: string;
  announceExpanded?: boolean;
}) {
  return <button
    type="button"
    className={className}
    title={shortcutTitle(id, label)}
    aria-label={label}
    aria-pressed={command.checked}
    aria-expanded={announceExpanded ? command.checked : undefined}
    disabled={command.enabled === false}
    onClick={event => withEditorCommandTrigger(event.currentTarget, command.toggle ?? command.run)}
  ><ToolbarIcon name={id === "document.find" ? "search" : "jumpLine"} /></button>;
}
