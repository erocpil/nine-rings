/** View-owned commands. Source and rendered views keep their own selection,
 * search and undo state. Command consumers only need the live tool state. */
export type EditorSessionCommandId =
  | "document.find" | "document.replace" | "document.jump"
  | "edit.undo" | "edit.redo"
  | "document.collapse" | "document.expand"
  | "document.outline" | "document.bookmarks" | "source.matches";

export interface EditorSessionCommand {
  run: () => void;
  toggle?: () => void;
  enabled?: boolean;
  checked?: boolean;
}

export function editorSessionMenuActions(tools: Partial<Record<EditorSessionCommandId, EditorSessionCommand>>) {
  return Object.fromEntries(Object.entries(tools).map(([id, command]) => [
    id, { run: command.run, enabled: command.enabled, checked: command.checked },
  ]));
}
