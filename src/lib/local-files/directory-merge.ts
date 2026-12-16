import { baselineKey, commonVersions, contentKey, type SyncBaseline } from "./directory-baseline";
import type { BrowserDirectory } from "./browser-compare";
import {
  opposite, planUpdate, relativeParent, scanDirectories,
  type Comparison, type DirectorySyncPort, type Pair, type Side, type SyncEntry, type SyncMode, type SyncTask,
} from "./directory-sync";

export interface SyncConflict {
  name: string;
  reason: string;
  choices: { side: Side; label: string }[];
}

export async function reviewDirectories(port: DirectorySyncPort, directories: Pair<BrowserDirectory>, signal: AbortSignal, mode?: SyncMode) {
  const comparison = await scanDirectories(port, directories, signal);
  if (mode === "both") {
    if (!port.baselines) throw new Error("本机无法读取双向同步基线。");
    comparison.baseline = await port.baselines.read(await baselineKey(directories, comparison));
    signal.throwIfAborted();
  }
  return comparison;
}

export async function recordMatchedPaths(port: DirectorySyncPort, directories: Pair<BrowserDirectory>, review: Comparison, signal: AbortSignal) {
  const latest = await reviewDirectories(port, directories, signal, "both");
  if (!port.baselines || !latest.baseline || latest.fingerprint !== review.fingerprint
    || latest.baseline.revision !== review.baseline?.revision) throw new Error("目录或基线已变化，请重新扫描。");
  latest.baseline = await port.baselines.commit(latest.baseline, commonVersions(latest.trees, latest.baseline));
  return latest;
}

function ancestors(name: string, set: Set<string>) {
  for (let key = relativeParent(name); key && !set.has(key); key = relativeParent(key)) set.add(key);
}

function describe(side: Side, entry?: SyncEntry) {
  const label = side === 0 ? "左侧" : "右侧";
  if (!entry) return `按${label}删除`;
  if (entry.kind === "file") return `采用${label} · ${entry.revision.size} B · ${entry.revision.digest.slice(0, 8)}`;
  return `采用${label}目录及内容`;
}

function planBoth({ trees }: Comparison, previous: SyncBaseline, decisions: ReadonlyMap<string, Side>) {
  const tasks: SyncTask[] = [], deletions: SyncTask[] = [], issues: string[] = [], conflicts: SyncConflict[] = [];
  const paths = [...new Set([...trees[0].entries.keys(), ...trees[1].entries.keys()])].sort();
  const blocked = new Set<string>(), changedParents = new Set<string>(), protectedParents = new Set<string>();
  const newValues: Pair<Set<string>> = [new Set(),new Set()];
  const absentValues: Pair<Set<string>> = [new Set(),new Set()];
  const inherited = new Map<string, Side>();
  let same = 0, retained = 0;

  // New paths with the same bytes as a missing path may be a rename. Even
  // without a digest match avoid silently treating delete + add as a move.
  for (const side of [0, 1] as const) {
    for (const [name, item] of trees[side].entries) {
      const old = previous.entries.get(name), value = contentKey(item);
      if (!value) ancestors(name, protectedParents);
      if (old !== value || !value) ancestors(name, changedParents);
      if (value && !old) newValues[side].add(value);
    }
    for (const [name, old] of previous.entries) {
      if (!trees[side].entries.has(name)) absentValues[side].add(old);
    }
  }

  for (const name of paths) {
    const parent = relativeParent(name);
    const pair: Pair<SyncEntry | undefined> = [trees[0].entries.get(name), trees[1].entries.get(name)];
    const [a, b] = pair;
    const old = previous.entries.get(name);
    const left = contentKey(a), right = contentKey(b);
    if (blocked.has(parent) || a?.kind === "excluded" || b?.kind === "excluded" || (a && b && a.kind !== b.kind)) {
      blocked.add(name); issues.push(name); continue;
    }
    if (left === right) { same++; continue; }
    const present: Side = a ? 0 : 1;
    const absent = opposite(present);
    const current = left ?? right;
    let source = inherited.get(parent);
    let reason = "";
    let available: Side[] = [0, 1];
    if (source === undefined) {
      if (a && b) {
        if (old === left) source = 1;
        else if (old === right) source = 0;
        else reason = old ? "两侧均已修改" : "同名文件内容不同";
      } else if (!old) {
        if (current && current !== "dir" && absentValues[present].has(current)) {
          reason = "可能为改名后的新路径";
          available = [present];
        } else source = present;
      } else if (current !== old || changedParents.has(name)) {
        reason = "一侧删除，另一侧有修改";
      } else if (newValues[absent].size) {
        reason = newValues[absent].has(old) ? "可能已改名或移动" : "删除侧还有新增项，请核对是否改名";
      } else source = absent;
    }
    if (reason) {
      if (protectedParents.has(name)) available = [present];
      conflicts.push({ name, reason, choices: available.map(side => ({ side, label: describe(side, pair[side]) })) });
      const choice = decisions.get(name);
      if (choice !== undefined && available.includes(choice)) source = choice;
    }
    if (source === undefined) {
      retained++;
      blocked.add(name);
      continue;
    }
    const item = pair[source];
    if (!item) {
      if (protectedParents.has(name)) { retained++; blocked.add(name); continue; }
      deletions.push({ name, from: source, action: current === "dir" ? "rmdir" : "remove" });
    } else {
      tasks.push({ name, from: source, action: item.kind === "directory" ? "mkdir" : a && b ? "update" : "create" });
    }
    if (current === "dir" && (old || inherited.has(parent))) inherited.set(name, source);
  }
  tasks.push(...deletions.reverse());
  return { tasks, same, retained, issues, conflicts };
}

export function syncPreview(comparison: Comparison, from: Side, mode?: SyncMode, decisions: ReadonlyMap<string, Side> = new Map()) {
  if (mode !== "both") return { ...planUpdate(comparison, from, mode), conflicts: [] as SyncConflict[] };
  if (!comparison.baseline) throw new Error("请重新核验双向同步基线。");
  return planBoth(comparison, comparison.baseline, decisions);
}
