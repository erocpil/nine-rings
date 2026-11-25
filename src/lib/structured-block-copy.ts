import type { Node } from "@tiptap/pm/model";
import { copyBlockMarkdown } from "./block-clipboard";

// Blocks with their own toolbar (code, quotes, details and TOC) supply the
// button there. These top-level structures reserve a row in the document body.
export function structuredCopySubject(node: Node): string | undefined {
  switch (node.type.name) {
    case "table": return "表格";
    case "bulletList":
      return node.firstChild && typeof node.firstChild.attrs.taskChecked === "boolean" ? "任务列表" : "无序列表";
    case "orderedList": return "有序列表";
    case "mathBlock": return "公式块";
    case "image":
    case "resizableImage": return "图片块";
    case "paragraph":
      return node.childCount === 1 && node.firstChild?.type.name === "markdownImage" ? "图片块" : undefined;
    case "footnotes": return "脚注块";
    case "horizontalRule": return "分隔线";
    case "rawHtml":
      return /^<!--[\s\S]*-->$/.test(String(node.attrs.source ?? "").trim()) ? undefined : "HTML 块";
  }
}

export function copyRenderedBlock(editor: import("@tiptap/core").Editor, dom: HTMLElement, subject: string) {
  if (editor.isDestroyed || !dom.isConnected) return Promise.reject(new Error("块已离开文档"));
  const doc = editor.state.doc;
  const at = doc.resolve(editor.view.posAtDOM(dom, 0, -1));
  const position = at.depth ? at.before(1) : at.pos;
  const current = doc.nodeAt(position);
  if (!current || editor.view.nodeDOM(position) !== dom || structuredCopySubject(current) !== subject)
    return Promise.reject(new Error("块已变化"));
  return copyBlockMarkdown(current);
}
