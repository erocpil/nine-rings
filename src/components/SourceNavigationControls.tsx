import { useState, type MutableRefObject } from "react";
import type { EditorView } from "@codemirror/view";
import { EditorToolGroup } from "./EditorToolGroup";
import {
  expandSourceSelection,
  shrinkSourceSelection,
  jumpSourceBracket,
  jumpSourceWord,
  jumpSourceStructure,
} from "../lib/source-structural-navigation";
import {
  jumpSourceMark,
  selectSourceObject,
  setSourceMark,
  sourceMarks,
} from "../lib/source-navigation-actions";
import { ToolbarIcon } from "./ToolbarIcon";
import { WorkspaceDialog } from "./WorkspaceDialog";

export function SourceNavigationControls({
  editorRef,
  withSyntax = true,
  onMessage,
}: {
  withSyntax?: boolean;
  editorRef: MutableRefObject<EditorView | null>;
  onMessage: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [revision, setRevision] = useState(0);
  const act = (command: (view: EditorView) => boolean) => {
    const view = editorRef.current;
    if (!view || view.composing) return;
    if (!command(view)) onMessage("当前位置没有可用目标。");
    view.focus();
  };
  const button = (
    label: string,
    icon: Parameters<typeof ToolbarIcon>[0]["name"],
    command: (v: EditorView) => boolean,
  ) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => act(command)}
    >
      <ToolbarIcon name={icon} />
    </button>
  );
  const selectionButton = (
    label: string,
    icon: Parameters<typeof ToolbarIcon>[0]["name"],
    command: (v: EditorView) => boolean,
  ) =>
    button(label, icon, (view) => {
      // Jump commands already announce navigation before moving the cursor.
      view.contentDOM.dispatchEvent(new Event("nr:editor-navigation"));
      return command(view);
    });
  return (
    <>
      <EditorToolGroup name="objects">
        {selectionButton("扩大结构选区", "selectMore", expandSourceSelection)}
        {selectionButton("缩小结构选区", "selectLess", shrinkSourceSelection)}
        {withSyntax &&
          selectionButton("选择括号内文本", "selectBrackets", (v) =>
            selectSourceObject(v, "brackets"),
          )}
        {withSyntax &&
          selectionButton("选择引号内文本", "selectQuotes", (v) =>
            selectSourceObject(v, "quote"),
          )}
        {withSyntax &&
          selectionButton("选择整个函数", "selectFunction", (v) =>
            selectSourceObject(v, "function"),
          )}
      </EditorToolGroup>
      <EditorToolGroup name="navigate">
        {button("上一处同词", "wordPrevious", (v) => jumpSourceWord(v, -1))}
        {button("下一处同词", "wordNext", (v) => jumpSourceWord(v, 1))}
        {button("跳转配对括号", "brackets", jumpSourceBracket)}
        {button("上一同级或外层行", "structurePrevious", (v) =>
          jumpSourceStructure(v, -1),
        )}
        {button("下一同级或外层行", "structureNext", (v) =>
          jumpSourceStructure(v, 1),
        )}
        {button("跳到外层缩进", "structureParent", (v) =>
          jumpSourceStructure(v, -1, true),
        )}
        <button
          type="button"
          title="临时位置标记（仅当前文档会话）"
          aria-label="临时位置标记"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setOpen(true)}
        >
          <ToolbarIcon name="temporaryMark" />
        </button>
      </EditorToolGroup>
      {open && (
        <WorkspaceDialog title="临时位置标记" onClose={() => setOpen(false)}>
          <form
            className="source-format-config"
            data-revision={revision}
            onSubmit={(event) => {
              event.preventDefault();
              const view = editorRef.current;
              if (view && setSourceMark(view, name.trim())) {
                setName("");
                setRevision((value) => value + 1);
              } else
                onMessage("标记名称需为 1～32 个文字、数字、下划线或连字符。");
            }}
          >
            <p>
              标记跟随编辑移动；仅在当前文档编辑会话内保留，不写入正文或持久书签。
            </p>
            <label>
              名称
              <input
                aria-label="临时标记名称"
                value={name}
                maxLength={32}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <button className="menu-btn" type="submit" disabled={!name.trim()}>
              保存当前位置
            </button>
            {editorRef.current &&
              sourceMarks(editorRef.current).map(([label, position]) => (
                <button
                  className="menu-btn"
                  type="button"
                  key={label}
                  onClick={() => {
                    act((view) => jumpSourceMark(view, label));
                    setOpen(false);
                  }}
                >
                  {label} · Ln{" "}
                  {editorRef.current!.state.doc.lineAt(position).number}
                </button>
              ))}
          </form>
        </WorkspaceDialog>
      )}
    </>
  );
}
