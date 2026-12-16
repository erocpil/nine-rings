import type { NewLibraryDocument } from "./port";
import type { LibraryNode } from "./tree";

export const LIBRARY_IMPORT_BYTES = 64 * 1024 * 1024;
export const LIBRARY_IMPORT_NODES = 50_000;
export const LIBRARY_SOURCE_BYTES = 4 * 1024 * 1024;

export interface ImportNode extends LibraryNode {
  kind: "group" | "markdown" | "text" | "converted";
  source: string;
}
export interface ImportPreview {
  nodes: ImportNode[];
  skipped: { trashed: number; protected: number; oversized: number; invalid: number };
}
export type ImportCheck = boolean | "mixed";

/** Bound the untrusted text mounted for review, including single-line data
 * URLs. Never split a CRLF or a surrogate pair. The import keeps the original. */
export function previewSegments(source: string) {
  const segments: string[] = [];
  const size = 32 * 1024;
  let start = 0;
  while (source.length - start > size) {
    let end = start + size;
    const newline = source.slice(start, end).lastIndexOf("\n");
    if (newline >= size / 2) end = start + newline + 1;
    else if (source[end - 1] === "\r" || (source.charCodeAt(end) & 0xfc00) === 0xdc00) end--;
    segments.push(source.slice(start, end));
    start = end;
  }
  segments.push(source.slice(start));
  return segments;
}

/** Only leaves carry a selection. A directory is included exactly once when
 * at least one of its descendants is selected. The worker emits parents first. */
export function importSelection(nodes: readonly ImportNode[], selected: ReadonlySet<string>) {
  const checks = new Map<string, ImportCheck>();
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index];
    const checked = node.kind === "group" ? checks.get(node.id) ?? false : selected.has(node.id);
    checks.set(node.id, checked);
    if (node.parentId !== null) {
      const before = checks.get(node.parentId);
      checks.set(node.parentId, before === undefined || before === checked ? checked : "mixed");
    }
  }
  return checks;
}

export function toggleImportGroup(nodes: readonly ImportNode[], selected: ReadonlySet<string>, id: string, checked: boolean) {
  const next = new Set(selected);
  const branch = new Set([id]);
  for (const node of nodes) {
    if (node.id !== id && !(node.parentId && branch.has(node.parentId))) continue;
    if (node.kind === "group") branch.add(node.id);
    else if (checked) next.add(node.id);
    else next.delete(node.id);
  }
  return next;
}

export function prepareLibraryImport(nodes: readonly ImportNode[], checks: ReadonlyMap<string, ImportCheck>) {
  const documents: NewLibraryDocument[] = [];
  const indices = new Map<string, number>();
  let firstDocument = -1;
  for (const item of nodes) {
    if (!checks.get(item.id)) continue;
    const parentIndex = item.parentId === null ? null : indices.get(item.parentId);
    if (parentIndex === undefined) throw new Error("请重新选择要导入的文档。");
    if (firstDocument < 0 && item.kind !== "group") firstDocument = documents.length;
    indices.set(item.id, documents.length);
    // No source IDs, settings, protection metadata or path authority cross IPC.
    documents.push({ parentIndex, title: item.title, source: item.source });
  }
  if (firstDocument < 0) throw new Error("请先选择要导入的文档。");
  return { documents, firstDocument };
}
