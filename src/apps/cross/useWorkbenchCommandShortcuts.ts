import { useEditorCommandShortcuts } from "../../hooks/useEditorCommandShortcuts";
import { SELECT_FOCUSED_CONTENT_EVENT } from "../../lib/shortcuts";
import { workbenchMenuShortcuts, type WorkbenchMenuRole } from "./menu-catalog";

// Native Select All and the DOM fallback must agree, including in dialog inputs.
export function selectFocusedContent() {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || focused.closest("[inert], [hidden]")) return;
  if (focused instanceof HTMLTextAreaElement ||
      (focused instanceof HTMLInputElement && ["text", "search", "password", "email", "url", "tel", "number"].includes(focused.type))) {
    focused.select();
    return;
  }
  focused.dispatchEvent(new Event(SELECT_FOCUSED_CONTENT_EVENT, { bubbles: true }));
}

export function useWorkbenchCommandShortcuts(role: WorkbenchMenuRole, onError: (reason: unknown) => void) {
  useEditorCommandShortcuts(onError, workbenchMenuShortcuts(role), selectFocusedContent);
}
