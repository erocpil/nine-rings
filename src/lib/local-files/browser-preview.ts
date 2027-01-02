import { revokeImageObjectUrl } from "./image-object-url";
import { MAX_SOURCE_BYTES, type FileNode, type LocalFileFingerprint } from "./file-model";
import { EPUB_PREVIEW_LIMIT_MIB, PDF_PREVIEW_LIMIT_MIB } from "./reader-preview-limits";

export function previewDiskVersion({ size, modifiedMs }: LocalFileFingerprint) {
  return { size, modifiedMs, revision: JSON.stringify([size, modifiedMs]) };
}

export interface PreviewMatch { from: number; to: number }
export interface PreviewSearchOptions { matchCase?: boolean; wholeWord?: boolean }
const wordEnd = /[\p{L}\p{M}\p{N}\p{Pc}]$/u;
const wordStart = /^[\p{L}\p{M}\p{N}\p{Pc}]/u;
export const QUICK_TEXT_PREVIEW_LENGTH = 65_536;
export const QUICK_TEXT_PREVIEW_BYTES = 1024 * 1024;
const MAX_PREVIEW_MATCHES = 1000;
/** Literal Unicode search; never run user-supplied regex or derive offsets from
 * a case-folded copy (case folding can change the UTF-16 string length). */
export function browserPreviewMatches(source: string, query: string, matchCase = false, wholeWord = false) {
  return createBrowserPreviewMatcher(query, { matchCase, wholeWord })(source);
}

export function createBrowserPreviewMatcher(query: string, { matchCase, wholeWord }: PreviewSearchOptions = {}) {
  const literal = Array.from(query, char => "\\u{" + char.codePointAt(0)!.toString(16) + "}").join("");
  const pattern = literal ? new RegExp(literal, matchCase ? "gu" : "giu") : null;
  return (source: string, limit = MAX_PREVIEW_MATCHES) => {
    const matches: PreviewMatch[] = [];
    if (pattern) {
      for (const result of source.matchAll(pattern)) {
        const from = result.index, to = from + result[0].length;
        if (wholeWord && (wordEnd.test(source.slice(Math.max(0, from - 2), from)) || wordStart.test(source.slice(to, to + 2)))) continue;
        if (matches.length === limit) return { matches, limited: true };
        matches.push({ from, to });
      }
    }
    return { matches, limited: false };
  };
}

export function canOpenTextInEditor(item: FileNode) {
  return !item.directory && (!item.link || item.link === "file")
    && browserPreviewKind(item.name) === "text" && !/\.zip$/i.test(item.name);
}

export function browserPreviewKind(name: string) {
  if (/\.pdf$/i.test(name)) return "pdf";
  if (/\.epub$/i.test(name)) return "epub";
  return isBrowserImagePath(name) ? "image" : "text";
}

function navigablePreview(node: FileNode, mode: "quick" | "full") {
  if (node.directory || node.link) return false;
  const kind = browserPreviewKind(node.name);
  if (kind === "image") return true;
  if (kind === "pdf") return node.size <= PDF_PREVIEW_LIMIT_MIB * 1024 * 1024;
  if (kind === "epub") return node.size <= EPUB_PREVIEW_LIMIT_MIB * 1024 * 1024;
  if (/\.(zip|gz|tar|7z|rar|o|a|so|dll|exe|wasm|mp[34]|mov|avi|ttf|woff2?|dmg|iso)$/i.test(node.name)) return false;
  return node.size <= (mode === "quick" ? QUICK_TEXT_PREVIEW_BYTES : MAX_SOURCE_BYTES);
}
/** Continuous quick preview visits files in the current loaded/sorted/filtered
 * list only. Do not silently enter folders or wrap to another authorized root. */
export function browserPreviewIndex(nodes: readonly FileNode[], current: string | undefined, direction: -1 | 1, mode: "quick" | "full" = "quick"): number | null {
  let at = nodes.findIndex(node => node.id === current);
  if (at < 0 && mode === "full") return null;
  if (at < 0) at = direction === 1 ? -1 : nodes.length;
  for (at += direction; at >= 0 && at < nodes.length; at += direction) {
    if (navigablePreview(nodes[at], mode)) return at;
  }
  return null;
}
export function browserSelectionSummary(nodes: readonly FileNode[], selected: readonly string[], metadata: Readonly<Record<string, LocalFileFingerprint>>) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  let bytes = 0, files = 0, directories = 0, unknown = 0;
  for (const id of new Set(selected)) {
    const node = byId.get(id);
    if (!node) { unknown++; continue; }
    if (node.directory) { directories++; continue; }
    const size = metadata[id]?.size ?? (node.modifiedMs !== undefined ? node.size : undefined);
    if (size === undefined || size < 0 || !Number.isSafeInteger(size) || !Number.isSafeInteger(bytes + size)) { unknown++; continue; }
    bytes += size; files++;
  }
  return { bytes, files, directories, unknown };
}
export interface BrowserPreviewNavigation {
  rename?(): void;
  step: (direction: -1 | 1) => boolean;
  hasLink(selection: readonly string[]): boolean;
}

export function isBrowserImagePath(node: string) {
  return /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|tiff?|heic|heif)$/i.test(node);
}

export function isDirectMarkdownImageSource(src: string) {
  return /^(https?:|data:image\/|blob:)/i.test(src);
}

/** Only preview-owned object URLs are released; data/remote text assets remain untouched. */
export function releaseBrowserPreview(preview: { kind: "image" | "text" | "pdf" | "epub"; value: string | Blob } | null) {
  if (preview?.kind === "image" && typeof preview.value === "string" && preview.value.startsWith("blob:")) revokeImageObjectUrl(preview.value);
}

/** Ephemeral per-view position; never part of file content or persisted settings. */
export interface PreviewScrollPosition { top: number; left: number; offset?: number }
