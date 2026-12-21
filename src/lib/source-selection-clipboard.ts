import type { EditorView } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { copyToClipboard } from "./clipboard";
import { readClipboardContent } from "./clipboard-content";

export type SourceClipboardAction = "copy" | "cut" | "paste";

// Toolbar, selection popup and text context menu share the same target.
// Clipboard permission can arrive after the tab, selection or access changed.
export async function sourceSelectionClipboard(
  view: EditorView,
  action: SourceClipboardAction,
  current: () => boolean,
) {
  const { doc, selection } = view.state;
  const check = () => {
    if (
      !current() ||
      !view.dom.isConnected ||
      view.state.doc !== doc ||
      !view.state.selection.eq(selection) ||
      view.composing ||
      (action !== "copy" && view.state.readOnly)
    ) {
      throw new Error("文档、选区或编辑状态已变化，请重试。");
    }
  };
  check();
  if (action === "paste") {
    const { text } = await readClipboardContent();
    check();
    if (!text) throw new Error("剪贴板中没有可粘贴的文本。");
    view.dispatch({
      ...view.state.replaceSelection(text),
      userEvent: "input.paste",
      annotations: isolateHistory.of("full"),
      scrollIntoView: true,
    });
    return;
  }
  const ranges = selection.ranges.filter((range) => !range.empty);
  if (!ranges.length) return;
  await copyToClipboard(
    ranges.map((r) => doc.sliceString(r.from, r.to)).join("\n"),
    { reportFailure: true },
  );
  check();
  if (action === "cut")
    view.dispatch({
      ...view.state.replaceSelection(""),
      userEvent: "delete.cut",
      annotations: isolateHistory.of("full"),
      scrollIntoView: true,
    });
}
