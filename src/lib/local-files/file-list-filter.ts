import type { FileNode } from "./file-model";

export type FileNameMatch = "contains" | "exact" | "prefix" | "suffix" | "glob";
export type FileEntryType = "all" | "file" | "directory";
export interface FileListFilter {
  matchCase?: boolean;
  nameMatch?: FileNameMatch;
  entryType?: FileEntryType;
  extensions?: string[];
  minBytes?: number;
  maxBytes?: number;
  modifiedFrom?: number;
  modifiedBefore?: number;
}

/** '*' matches any sequence and '?' one Unicode code point. Other characters are literal. */
function matchGlob(name: string, pattern: string[]) {
  const letters = Array.from(name);
  let at = 0, part = 0, star = -1, restart = 0;
  while (at < letters.length) {
    if (pattern[part] === "*") { star = part++; restart = at; }
    else if (pattern[part] === "?" || pattern[part] === letters[at]) { part++; at++; }
    else if (star >= 0) { part = star + 1; at = ++restart; }
    else return false;
  }
  return pattern.slice(part).every(token => token === "*");
}

export function fileListMatcher(query: string, filterDirectories = false, filter: FileListFilter = {}) {
  const { matchCase, nameMatch, entryType, extensions, minBytes, maxBytes, modifiedFrom, modifiedBefore } = filter;
  const normalize = (name: string) => matchCase ? name : name.toLowerCase();
  const value = normalize(query.trim());
  const pattern = nameMatch === "glob" ? Array.from(value) : [];
  const matchesName = (name: string) => {
    const candidate = normalize(name);
    switch (nameMatch) {
      case "exact": return candidate === value;
      case "prefix": return candidate.startsWith(value);
      case "suffix": return candidate.endsWith(value);
      case "glob": return matchGlob(candidate, pattern);
      default: return candidate.includes(value);
    }
  };
  return (node: FileNode) => {
    if ((entryType === "file" && node.directory) || (entryType === "directory" && !node.directory)) return false;
    if (value && (!node.directory || filterDirectories || entryType === "directory") && !matchesName(node.name)) return false;
    // Keep directory navigation available when filtering file metadata.
    if (node.directory) return true;
    if (extensions?.length) {
      const name = node.name.toLowerCase();
      if (!extensions.some(extension => name.length > extension.length + 1 && name.endsWith(`.${extension}`))) return false;
    }
    return (minBytes === undefined || node.size >= minBytes)
      && (maxBytes === undefined || node.size <= maxBytes)
      && (modifiedFrom === undefined || (node.modifiedMs !== undefined && node.modifiedMs >= modifiedFrom))
      && (modifiedBefore === undefined || (node.modifiedMs !== undefined && node.modifiedMs < modifiedBefore));
  };
}

export interface FileListFilterInput {
  matchCase: boolean;
  nameMatch: FileNameMatch;
  entryType: FileEntryType;
  filterDirectories: boolean;
  extensions: string;
  minSize: string;
  maxSize: string;
  fromDate: string;
  throughDate: string;
}

export const DEFAULT_FILE_LIST_FILTER_INPUT: FileListFilterInput = {
  matchCase: false,
  nameMatch: "contains",
  entryType: "all",
  filterDirectories: false,
  extensions: "",
  minSize: "",
  maxSize: "",
  fromDate: "",
  throughDate: "",
};

export function compileFileListFilter(input: FileListFilterInput) {
  const bytes = (text: string, round: (value: number) => number) => {
    if (!text) return undefined;
    const value = Number(text) * 1024;
    if (value < 0 || !Number.isSafeInteger(round(value))) throw new Error("文件大小须为有效的非负数。");
    return round(value);
  };
  const date = (text: string, nextDay: boolean) => {
    if (!text) return undefined;
    const value = new Date(`${text}T00:00:00`);
    if (!Number.isFinite(value.getTime())) throw new Error("请输入有效的日期。");
    if (nextDay) value.setDate(value.getDate() + 1);
    return value.getTime();
  };
  const minBytes = bytes(input.minSize, Math.ceil), maxBytes = bytes(input.maxSize, Math.floor);
  const modifiedFrom = date(input.fromDate, false), modifiedBefore = date(input.throughDate, true);
  if (minBytes !== undefined && maxBytes !== undefined && minBytes > maxBytes) throw new Error("最小大小不能大于最大大小。");
  if (modifiedFrom !== undefined && modifiedBefore !== undefined && modifiedFrom >= modifiedBefore) throw new Error("开始日期不能晚于结束日期。");
  const extensions = [...new Set(input.extensions.toLowerCase().split(/[\s,，;；]+/).map(value => value.replace(/^\./, "")).filter(Boolean))];
  if (extensions.length > 32 || extensions.some(value => value.length > 64 || /[?*\\/]/.test(value))) throw new Error("请输入最多 32 个扩展名，每个至多 64 字符，用空格或逗号分隔。");
  const filter: FileListFilter = { matchCase: input.matchCase, nameMatch: input.nameMatch, entryType: input.entryType,
    ...(extensions.length ? { extensions } : {}), minBytes, maxBytes, modifiedFrom, modifiedBefore };
  return { filterDirectories: input.filterDirectories, filter };
}
