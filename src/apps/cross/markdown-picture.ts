import type { Editor } from "@tiptap/core";
import type { EditorView } from "@codemirror/view";
import { MAX_SOURCE_BYTES } from "../../lib/local-files/file-model";
import { pictureSource, type PictureTarget } from "./screenshot";

/** Capture the selection before asynchronous image IO. Never redirect the
 * result into a different projection, replaced document or newly active tab. */
export function preparePictureInsertion({ rendered, source, current, valid, document, folder }: {
  rendered?: Editor | null;
  source?: EditorView | null;
  current(): string;
  valid(): boolean;
  document?: PictureTarget;
  folder?: string;
}) {
  const text = current();
  const model = rendered?.state.doc ?? source?.state.doc;
  const range = rendered?.state.selection ?? source?.state.selection.main;
  const eligible = () => valid() && (rendered
    ? !rendered.isDestroyed && rendered.isEditable && rendered.state.doc === model
    : source && source.state.doc === model && source.dom.isConnected && !source.state.readOnly);
  return async (image: Blob) => {
    if (!range || !eligible()) throw new Error("文档或编辑状态已变化，请重新插入。");
    const available = MAX_SOURCE_BYTES - new TextEncoder().encode(text).length;
    const src = await pictureSource(image, document, folder, available);
    const failure = folder ? `图片已保存到 ${src}，文档状态已变化，请手动插入链接。` : "文档已变化，未插入截图。";
    if (!eligible()) throw new Error(failure);
    const { from, to } = range;
    if (rendered) {
      if (!rendered.chain().focus().insertContentAt({ from, to }, { type: "resizableImage", attrs: { src } }).run()) throw new Error(failure);
    } else if (source) {
      const insert = `![](${src})`;
      source.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: "input.paste" });
      source.focus();
    }
  };
}
