import type { FileNode, FilePage } from "./file-model";
import { fileListMatcher, type FileListFilter } from "./file-list-filter";

export type LocalFileSort = "name" | "name-desc" | "type" | "type-desc" | "size" | "size-desc" | "modified" | "modified-desc";
export const isLocalFileSort = (value: unknown): value is LocalFileSort => typeof value === "string" && ["name", "name-desc", "type", "type-desc", "size", "size-desc", "modified", "modified-desc"].includes(value);
export interface LocalFileListOptions {
  sort: LocalFileSort;
  showHidden: boolean;
  query: string;
  includeLinks?: boolean;
  filterDirectories?: boolean;
  filter?: FileListFilter;
}
export interface ListedFilePage extends FilePage { listingKey: string }
export const localFileListKey = (options: LocalFileListOptions) => JSON.stringify([options.sort, options.showHidden, (options.filter?.matchCase ? options.query.trim() : options.query.trim().toLowerCase()), Boolean(options.includeLinks), Boolean(options.filterDirectories), options.filter]);
export const appendLocalFileNodes = (previous: readonly FileNode[], next: readonly FileNode[]) => [...new Map([...previous, ...next].map(node => [node.id, node])).values()];

/** Continue one directory listing until the caller has its extent or target. */
export async function extendLocalFilePage(
  page: ListedFilePage,
  read: (offset: number) => Promise<ListedFilePage>,
  needsMore: (page: ListedFilePage) => boolean,
) {
  let offset = 0;
  while (page.next !== null && needsMore(page)) {
    const cursor = page.next;
    if (!Number.isSafeInteger(cursor) || cursor <= offset) throw new Error("目录分页位置无效");
    const next = await read(cursor);
    if (next.listingKey !== page.listingKey) throw new DOMException("目录显示条件已变化", "AbortError");
    page = { ...next, nodes: appendLocalFileNodes(page.nodes, next.nodes) };
    offset = cursor;
  }
  return page;
}

export const DEFAULT_LOCAL_FILE_LIST: LocalFileListOptions = { sort: "name", showHidden: true, query: "" };
const KEY = "nr:local-files-tree-preferences";
export function readLocalFileTreePreferences(): Omit<LocalFileListOptions, "query"> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { sort: isLocalFileSort(value?.sort) ? value.sort : "name", showHidden: value?.showHidden === true };
  } catch { return { sort: "name", showHidden: false }; }
}
export function saveLocalFileTreePreferences(value: Omit<LocalFileListOptions, "query">) {
  try { localStorage.setItem(KEY, JSON.stringify(value)); }
  catch { /* The tree remains usable without persistence. */ }
}
export const localFileExtension = (name: string) => { const index = name.lastIndexOf("."); return index > 0 ? name.slice(index + 1).toLowerCase() : ""; };
const compare = (left: string, right: string) => left === right ? 0 : left < right ? -1 : 1;
/** Apply before pagination so matching files beyond the first page remain discoverable. */
export function localFileTreeNodes(nodes: Iterable<FileNode>, options: LocalFileListOptions): FileNode[] {
  const matches = fileListMatcher(options.query, options.filterDirectories, options.filter);
  return [...nodes].filter(node => (options.showHidden || !node.name.startsWith(".")) && matches(node))
    .sort((a, b) => Number(b.directory) - Number(a.directory)
      || ((options.sort === "type" || options.sort === "type-desc") && !a.directory ? compare(localFileExtension(a.name), localFileExtension(b.name)) * (options.sort === "type-desc" ? -1 : 1) : 0)
      || (!a.directory && options.sort.startsWith("size") ? (a.size - b.size) * (options.sort === "size-desc" ? -1 : 1) : 0)
      || (!a.directory && options.sort.startsWith("modified") ? ((a.modifiedMs ?? 0) - (b.modifiedMs ?? 0)) * (options.sort === "modified-desc" ? -1 : 1) : 0)
      || compare(a.name, b.name) * (options.sort === "name-desc" ? -1 : 1));
}
export function sameLocalFilePage(left: FilePage | undefined, right: FilePage) {
  return left?.next === right.next && left.nodes.length === right.nodes.length
    && left.nodes.every((node, index) => { const other = right.nodes[index]!; return node.id === other.id && node.name === other.name && node.directory === other.directory && node.size === other.size && node.modifiedMs === other.modifiedMs && node.link === other.link; });
}
/** Descendants of collapsed or hidden folders do not need background enumeration. */
export function isLocalFileDirectoryVisible(key: string, expanded: ReadonlySet<string>, pages: Readonly<Record<string, FilePage>>, rootIds: ReadonlySet<string>, showHidden: boolean, base?: string) {
  const at = key.indexOf(":"), root = key.slice(0, at), node = key.slice(at + 1);
  if (!rootIds.has(root)) return false;
  const parts = node ? node.split("/") : [];
  const basePath = base?.slice(base.indexOf(":") + 1);
  if (base && (key === base || !key.startsWith(basePath ? `${base}/` : base))) return false;
  const depth = basePath ? basePath.split("/").length : 0;
  if (!showHidden && parts.slice(depth).some(part => part.startsWith("."))) return false;
  return parts.slice(depth).every((_, offset) => {
    const index = depth + offset;
    const parent = `${root}:${parts.slice(0, index).join("/")}`;
    const child = parts.slice(0, index + 1).join("/");
    return expanded.has(parent) && pages[parent]?.nodes.some(item => item.directory && item.id === child);
  });
}
export function visibleLocalFileDirectories(expanded: ReadonlySet<string>, pages: Readonly<Record<string, FilePage>>, rootIds: ReadonlySet<string>, showHidden: boolean, base?: string) {
  return [...expanded].filter(key => isLocalFileDirectoryVisible(key, expanded, pages, rootIds, showHidden, base))
    .sort((a, b) => a.split("/").length - b.split("/").length);
}

/** Extension-derived display type, not an OS UTI/encoding/executable probe. */
export function localFileTypeLabel(node: Pick<FileNode, "name" | "directory">): string {
  if (node.directory) return "文件夹";
  const extension = localFileExtension(node.name);
  if (!extension) return /^makefile$/i.test(node.name) ? "Makefile" : "文件";
  return ({ md: "Markdown", markdown: "Markdown", txt: "Text", c: "C 源码", cpp: "C++ 源码", cc: "C++ 源码", h: "头文件", hpp: "C++ 头文件", json: "JSON", png: "PNG 图像", jpg: "JPEG 图像", jpeg: "JPEG 图像", pdf: "PDF" } as Record<string, string>)[extension] ?? `${extension.toUpperCase()} 文件`;
}
