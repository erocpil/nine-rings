import type { BaselineStore, SyncBaseline } from "./directory-baseline";
import { fileSegments } from "./file-model";
import type { BrowserDirectory } from "./browser-compare";
import type { TransferRevision, VerifiedTransferPort } from "./browser-verified-transfer";
import type { BrowserOperation } from "./browser-operation-contract";

export type Side = 0 | 1;
export type Pair<T> = [T, T];
export type SyncEntry = { kind: "file"; revision: TransferRevision } | { kind: "directory"; identity: string } | { kind: "excluded" };
export interface Inventory { identity: string; entries: Record<string, SyncEntry> }
export interface SyncTree { identity: string; entries: Map<string, SyncEntry> }
export interface ReviewedRemoval {
  base: string;
  identity: string;
  relative: string;
  parent: string;
  expected: SyncEntry;
}
export interface DirectorySyncPort extends VerifiedTransferPort {
  baselines?: BaselineStore;
  scan(directory: BrowserDirectory): Promise<Inventory>;
  retire(source: BrowserDirectory, target: BrowserDirectory, identity: string, request: ReviewedRemoval): Promise<string>;
  mkdir(source: BrowserDirectory, target: BrowserDirectory, identity: string, parent: string): Promise<string>;
}
export interface SyncTask {
  name: string;
  from: Side;
  action: "create" | "update" | "mkdir" | "remove" | "rmdir";
}
export type SyncMode = "update" | "mirror" | "both";
export const removes = (task: SyncTask) => task.action === "remove" || task.action === "rmdir";
export interface SyncPlan {
  mode?: SyncMode;
  baselineRevision?: string;
  choices?: Array<[string, Side]>;
  confirmRemovals?: true;
  directories: Pair<BrowserDirectory>;
  fingerprint: string;
  tasks: SyncTask[];
  from: Side;
}
export interface Comparison {
  baseline?: SyncBaseline;
  trees: Pair<SyncTree>;
  fingerprint: string;
}
export const opposite = (from: Side) => from === 0 ? 1 : 0;
export const relativeParent = (name: string) => name.split("/").slice(0, -1).join("/");
export const fullNode = (directory: BrowserDirectory, name: string) =>
  ({ rootId: directory.rootId, node: [directory.node, name].filter(Boolean).join("/") });
export function parentIdentity(tree: SyncTree, name: string) {
  const parent = relativeParent(name);
  if (!parent) return tree.identity;
  const entry = tree.entries.get(parent);
  if (entry?.kind !== "directory") throw new Error(`缺少已核验的父目录：${parent}`);
  return entry.identity;
}

export async function scanDirectories(port: DirectorySyncPort, directories: Pair<BrowserDirectory>, signal: AbortSignal): Promise<Comparison> {
  const load = async (directory: BrowserDirectory): Promise<SyncTree> => {
    signal.throwIfAborted();
    const tree = await port.scan(directory);
    signal.throwIfAborted();
    if (typeof tree.identity !== "string" || !tree.identity || !tree.entries || typeof tree.entries !== "object" || Array.isArray(tree.entries)) throw new Error("无法核验同步目录。");
    const entries = new Map(Object.entries(tree.entries));
    if (entries.size > 10000) throw new Error("每侧同步最多 10000 项。");
    for (const [name, entry] of entries) {
      if (!fileSegments(name).length || name.length > 7800 || !entry || !["directory", "file", "excluded"].includes(entry.kind)
        || (entry.kind === "directory" && (typeof entry.identity !== "string" || !entry.identity))
        || (entry.kind === "file" && (typeof entry.revision?.stamp !== "string" || !entry.revision.stamp || typeof entry.revision.digest !== "string" || !/^[0-9a-f]{64}$/.test(entry.revision.digest)
          || !Number.isSafeInteger(entry.revision.size) || entry.revision.size < 0))) throw new Error("同步目录清单无效。");
      parentIdentity({ entries, identity: tree.identity }, name);
    }
    return { entries, identity: tree.identity };
  };
  const trees: Pair<SyncTree> = [await load(directories[0]), await load(directories[1])];
  const aliases = new Map<string,string>();
  for (const side of [0,1] as const) {
    const other = trees[opposite(side)].identity;
    if (trees[side].identity === other) throw new Error("不能同步同一个目录。");
    for (const [name, entry] of trees[side].entries) {
      if (entry.kind === "directory" && entry.identity === other) throw new Error("不能同步相互包含的目录。");
      const key = name.normalize("NFC").toLowerCase().normalize("NFC");
      const previous = aliases.get(key);
      if (previous && previous !== name) throw new Error(`文件名可能指向同一个位置，请先核对：${previous}、${name}`);
      aliases.set(key, name);
    }
  }
  // Only the fingerprint and chosen paths are kept in a queued operation.
  return { trees, fingerprint: await treeFingerprint(directories, trees) };
}

export async function treeFingerprint(directories: Pair<BrowserDirectory>, trees: Pair<SyncTree>) {
  const data = trees.map(tree => [tree.identity, [...tree.entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, entry]) => [key, entry.kind, ...(entry.kind === "directory" ? [entry.identity]
      : entry.kind === "file" ? [entry.revision.digest, entry.revision.size, entry.revision.stamp] : [])])]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([directories, data])));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2,"0")).join("");
}

export function planUpdate({ trees }: Comparison, from: Side, mode: Exclude<SyncMode, "both"> = "update") {
  const extras: SyncTask[] = [];
  const tasks: SyncTask[] = [], issues: string[] = [];
  let same = 0, retained = 0;
  const source = trees[from], target = trees[opposite(from)];
  const blocked = new Set<string>();
  const paths = [...new Set([...source.entries.keys(), ...target.entries.keys()])].sort();
  for (const name of paths) {
    const a = source.entries.get(name), b = target.entries.get(name);
    if (blocked.has(relativeParent(name)) || a?.kind === "excluded" || b?.kind === "excluded" || (a && b && a.kind !== b.kind)) {
      blocked.add(name);
      issues.push(name);
    } else if (!a) {
      if (mode === "mirror") extras.push({ name, from, action: b?.kind === "directory" ? "rmdir" : "remove" });
      else retained++;
    }
    else if (!b) tasks.push({ name, from, action: a.kind === "directory" ? "mkdir" : "create" });
    else if (a.kind === "file" && b.kind === "file" && a.revision.digest !== b.revision.digest)
      tasks.push({ name, from, action: "update" });
    else same++;
  }
  // An excluded child prevents removal of all its parent directories.
  const protectedParents = new Set<string>();
  for (const path of issues) {
    for (let key = relativeParent(path); key; key = relativeParent(key)) protectedParents.add(key);
  }
  for (const extra of extras.reverse()) {
    if (protectedParents.has(extra.name)) retained++;
    else tasks.push(extra);
  }
  return { tasks, issues, same, retained };
}

export function syncOperation(sync: SyncPlan, roots: Pair<string>): BrowserOperation {
  if (!sync.tasks.length || sync.tasks.length > 2000) throw new Error("每批请选择 1–2000 项。");
  if (sync.tasks.some(removes) && ((sync.mode !== "mirror" && sync.mode !== "both") || !sync.confirmRemovals))
    throw new Error("请单独确认待移除的项目。");
  const { from, directories } = sync, to = opposite(from);
  const selected = new Set(sync.tasks.map(task => task.name));
  return { kind: "copy", rootId: directories[from].rootId, rootName: roots[from], parent: directories[from].node,
    targetRootId: directories[to].rootId, targetRootName: roots[to], targetParent: directories[to].node,
    nodes: [...selected], sync };
}
