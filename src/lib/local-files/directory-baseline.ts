import type { BrowserDirectory } from "./browser-compare";
import { fileSegments } from "./file-model";
import type { Comparison, Pair, SyncEntry, SyncTree } from "./directory-sync";

// Only common content belongs in the baseline. Modification times and inode
// numbers differ between hosts even immediately after a successful transfer.
export interface SyncBaseline {
  key: string;
  revision: string;
  entries: Map<string, string>;
}
export interface BaselineStore {
  read(key: string): Promise<SyncBaseline>;
  commit(previous: SyncBaseline, entries: Map<string, string>): Promise<SyncBaseline>;
}
export const contentKey = (entry?: SyncEntry) =>
  entry?.kind === "directory" ? "dir" : entry?.kind === "file" ? entry.revision.digest : undefined;

export async function baselineKey(directories: Pair<BrowserDirectory>, comparison: Comparison) {
  const locations = directories.map((directory, side) =>
    JSON.stringify([directory.rootId, directory.node, comparison.trees[side].identity])).sort();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(locations)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function commonVersions(trees: Pair<SyncTree>, previous: SyncBaseline) {
  // Start with unresolved records. Advance only names now equal (or gone on
  // both sides), including successful actions before a cancellation or error.
  const entries = new Map(previous.entries);
  for (const name of previous.entries.keys()) {
    if (trees.every(tree => !tree.entries.has(name))) entries.delete(name);
  }
  for (const [name, entry] of trees[0].entries) {
    const value = contentKey(entry);
    if (value && value === contentKey(trees[1].entries.get(name))) entries.set(name, value);
  }
  return entries;
}

export function validateBaseline(value: SyncBaseline, key: string) {
  if (value.key !== key || typeof value.revision !== "string" || !value.revision ||
    !(value.entries instanceof Map) || value.entries.size > 20000) throw new Error("同步基线无效或过大。");
  let size = 0;
  for (const [name, valueKey] of value.entries) {
    if (typeof name !== "string" || !fileSegments(name).length || typeof valueKey !== "string" ||
      !/^(dir|[0-9a-f]{64})$/.test(valueKey)) throw new Error("同步基线记录无效。");
    size += name.length + valueKey.length;
    if (size > 6 * 1024 * 1024) throw new Error("同步基线过大，请缩小范围。");
  }
}
