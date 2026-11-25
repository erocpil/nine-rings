import { tocClipboardSerializer } from "./toc-clipboard";
import { type Node } from "@tiptap/pm/model";
import { clipboardSliceToPlainText } from "./clipboard-plain-text";
import { copyToClipboard } from "./clipboard";
import { proseMirrorToDelta } from "./delta-converter";
import { deltaToMarkdown } from "./markdown-serializer";
function blockMarkdown(node: Node) {
  return deltaToMarkdown(proseMirrorToDelta({ type: "doc", content: [node.toJSON()] }));
}

export function copyBlockMarkdown(node: Node) {
  return copyToClipboard(blockMarkdown(node), { reportFailure: true });
}

export async function copyDocumentBlock(doc: Node, position: number, mode: "formatted" | "markdown" | "text", options?: { token: string }) {
  const node = doc.nodeAt(position);
  if (!node) throw new Error("Block no longer exists");
  const slice = doc.slice(position, position + node.nodeSize);
  const text = mode === "markdown" ? blockMarkdown(node) : clipboardSliceToPlainText(slice, doc);
  if (mode === "formatted") {
    try {
      const container = document.createElement("div");
      if (options) container.dataset.nrCutBlock = options.token;
      container.append(tocClipboardSerializer(doc.type.schema, () => doc).serializeFragment(slice.content));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }), "text/html": new Blob([options ? container.outerHTML : container.innerHTML], { type: "text/html" }) })]);
      return;
    } catch (error) {
      // Cutting must preserve the complete block; never delete after a lossy fallback.
      if (options) throw error;
    }
  }
  await copyToClipboard(text, { reportFailure: true });
}
