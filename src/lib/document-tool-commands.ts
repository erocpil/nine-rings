/** View-owned commands. Source and rendered views keep their own selection,
 * search and undo state. Command consumers only need the live tool state. */
export type DocumentToolId = "document.find" | "document.replace" | "document.jump";

export interface DocumentToolCommand {
  run: () => void;
  toggle?: () => void;
  enabled?: boolean;
  expanded?: boolean;
}

export function documentToolMenuActions(tools: Partial<Record<DocumentToolId, DocumentToolCommand>>) {
  return Object.fromEntries(Object.entries(tools).map(([id, command]) => [
    id, { run: command.run, enabled: command.enabled, checked: command.expanded },
  ]));
}
