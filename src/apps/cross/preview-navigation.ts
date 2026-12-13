import { browserPreviewIndex, browserPreviewKind } from "../../lib/local-files/browser-preview";
import type { FileNode } from "../../lib/local-files/file-model";

export function isWorkbenchMedia(name: string) {
  return browserPreviewKind(name) !== "text";
}

export function nextWorkbenchPreview(nodes: readonly FileNode[], current: string, direction: -1 | 1) {
  const index = browserPreviewIndex(nodes, current, direction, "full");
  return index === null ? undefined : nodes[index];
}
