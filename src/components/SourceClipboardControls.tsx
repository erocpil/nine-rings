import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";
import {
  sourceSelectionClipboard,
  type SourceClipboardAction,
} from "../lib/source-selection-clipboard";
import { shortcutTitle } from "../lib/editor-shortcuts";
import { EditorToolGroup } from "./EditorToolGroup";
import { ToolbarIcon } from "./ToolbarIcon";

export function SourceClipboardControls({
  editorRef,
  readonly,
  locked,
  active,
  hasSelection,
  onMessage,
}: {
  editorRef: RefObject<EditorView>;
  readonly: boolean;
  locked?: boolean;
  active: boolean;
  hasSelection: boolean;
  onMessage: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const task = useRef<symbol>();
  useLayoutEffect(() => {
    setBusy(false);
    return () => {
      task.current = undefined;
    };
  }, [active, readonly, locked]);
  const run = async (action: SourceClipboardAction) => {
    const view = editorRef.current;
    if (
      !view ||
      !active ||
      task.current ||
      (action !== "copy" && (readonly || locked))
    )
      return;
    const token = Symbol();
    task.current = token;
    const current = () => task.current === token && editorRef.current === view;
    setBusy(true);
    try {
      await sourceSelectionClipboard(view, action, current);
      if (current()) view.focus();
    } catch (error) {
      if (current())
        onMessage(error instanceof Error ? error.message : "无法访问剪贴板。");
    } finally {
      if (task.current === token) {
        task.current = undefined;
        setBusy(false);
      }
    }
  };
  return (
    <EditorToolGroup name="clipboard">
      {(
        [
          ["copy", "复制"],
          ["cut", "剪切"],
          ["paste", "粘贴"],
        ] as const
      ).map(
        ([action, label]) =>
          (action === "copy" || !readonly) && (
            <button
              key={action}
              type="button"
              aria-label={label}
              title={shortcutTitle(`edit.${action}`, label)}
              disabled={
                !active ||
                busy ||
                (action !== "copy" && locked) ||
                (action === "paste"
                  ? !(
                      navigator.clipboard?.read || navigator.clipboard?.readText
                    )
                  : !hasSelection)
              }
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void run(action)}
            >
              <ToolbarIcon name={action} />
            </button>
          ),
      )}
    </EditorToolGroup>
  );
}
