import { useEffect, useRef } from "react";
import { editorShortcutAction, matchesCommandShortcut } from "../lib/editor-shortcuts";
import { documentJumpOwnsFocus } from "../lib/document-jump-focus";
import { documentNavigationBlocked, navigationKey, requestDocumentNavigation } from "../lib/document-navigation";
import { isInputMethodKey, isDocumentFindKeyEvent, isEditorLineJumpKeyEvent, isSelectAllShortcut } from "../lib/shortcuts";
import {
  nativeMenuSnapshot,
  runNativeMenuAction,
} from "../lib/native-menu-registry";

/** One command mapping for browser/Tauri and both editors. The native menu
 * consumes its own accelerators; remaining DOM events execute exactly once. */
export function useEditorCommandShortcuts(
  onError: (error: unknown) => void,
  additional?: ReadonlyArray<{ id?: string; accelerator?: string; reserveSinglePress?: boolean }>,
  selectFocusedContent?: () => void,
) {
  const error = useRef(onError);
  error.current = onError;
  const host = useRef({ additional, selectFocusedContent });
  host.current = { additional, selectFocusedContent };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isInputMethodKey(event)) return;
      const { additional, selectFocusedContent } = host.current;
      if (selectFocusedContent && isSelectAllShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) selectFocusedContent();
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      // Rendered editors own Mod-Shift-M through their ProseMirror keymap.
      // Only the focused source surface delegates to the active menu action.
      const sourceBookmark = !event.repeat && target?.closest(".cm-content") &&
        documentJumpOwnsFocus(target) && matchesCommandShortcut(event, "CommandOrControl+Shift+M");
      const snapshot = nativeMenuSnapshot();
      // Tab strips and the file tree keep their own arrow shortcuts.
      const direction = navigationKey(event);
      if (direction && !additional) {
        if (event.repeat || requestDocumentNavigation(direction)) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      // A link hover preview is non-modal. Only block it when it owns the key.
      const linkHistory = direction && target?.closest("[data-link-history-active]") &&
        !target.closest('[role="menu"], [role="dialog"], [inert], [hidden]') && !documentNavigationBlocked();
      const binding = linkHistory
        ? { id: direction === -1 ? "workbench.link-back" : "workbench.link-forward", reserveSinglePress: true }
        : additional?.find(item => item.accelerator && matchesCommandShortcut(event, item.accelerator));
      const id = snapshot.find(item => /^workspace\.(recent|favorites|today)$/.test(item.id) && item.accelerator && matchesCommandShortcut(event, item.accelerator))?.id
        ?? binding?.id
        ?? (sourceBookmark ? "document.toggle-bookmark" : editorShortcutAction(event))
        ?? (isDocumentFindKeyEvent(event) ? "document.find" : isEditorLineJumpKeyEvent(event) ? "document.jump" : undefined);
      if (!id || (event.repeat && /^(?:workspace\.(?:recent|favorites|today)|document\.source|view\.tools)$/.test(id))) return;
      const action = snapshot.find((item) => item.id === id);
      if (!action || action.shortcut === false) return;
      if (binding?.id === id && binding.reserveSinglePress && (!action.enabled || event.repeat)) {
        event.preventDefault();
        return;
      }
      if (!action.enabled) return;
      if (id === "document.jump" && (event.repeat || !documentJumpOwnsFocus(target))) return;
      if (additional && (target?.closest('[role="menu"]') || (event.repeat && /^(workbench|browser)\./.test(id)))) return;
      // Reading surfaces own their editing/search keys, even while a retained
      // Markdown session still contributes enabled native-menu commands.
      if (
        /^(?:format\.|edit\.|document\.(?:find|replace|jump)$)/.test(id) &&
        (target?.closest(".pdf-reader,.epub-reader,.reading-library-page,.settings-overlay,.block-workspace") ||
          (id === "document.find" &&
            document
              .querySelector<HTMLElement>(".reading-library-page")
              ?.getClientRects().length))
      )
        return;
      if (
        target?.matches("input,textarea,[contenteditable=true]") &&
        !target.closest(".ProseMirror,.cm-editor") &&
        /^(format|edit)\./.test(id)
      )
        return;
      if (
        [
          ...document.querySelectorAll<HTMLElement>(
            'dialog[open],[role="dialog"][aria-modal="true"]',
          ),
        ].some((element) => element.getClientRects().length > 0)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      // Dispatch against the view that owns this key event. A queued dispatch
      // could resolve the same command ID against a newly activated editor.
      try {
        void Promise.resolve(runNativeMenuAction(id)).catch(reason => error.current(reason));
      } catch (reason) {
        error.current(reason);
      }
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, []);
}
