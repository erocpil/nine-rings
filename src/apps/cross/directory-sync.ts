import { commonVersions } from "../../lib/local-files/directory-baseline";
import { reviewDirectories, syncPreview } from "../../lib/local-files/directory-merge";
import { fullNode, opposite, parentIdentity, removes, scanDirectories, treeFingerprint, type DirectorySyncPort } from "../../lib/local-files/directory-sync";
import type { BrowserMutation, BrowserOperationRunner, BrowserProgress } from "../../lib/local-files/browser-operation-contract";
import { lockLocalOperation } from "../../lib/local-files/operation-lock";

interface SyncHost {
  clean(rootId: string, node: string): Promise<void>;
  notify(change: BrowserMutation): void;
  assertActive(): void;
}

export function createSyncRunner(port: DirectorySyncPort, host: SyncHost): BrowserOperationRunner {
  return async (operation, _name, signal, onProgress, _conflict, onItem) => {
    const plan = operation.sync;
    if (!plan || !plan.tasks.length || plan.tasks.length > 2000) throw new Error("无效的同步计划。");
    const { directories, tasks } = plan;
    const progress: BrowserProgress = { completed: 0, skipped: 0, total: tasks.length, current: "重新核验两侧目录…" };
    onProgress({ ...progress });
    const comparison = await reviewDirectories(port, directories, signal, plan.mode);
    if (plan.baselineRevision !== comparison.baseline?.revision) throw new Error("同步基线已变化，请重新扫描。");
    const selected = new Set(operation.nodes);
    const preview = syncPreview(comparison, plan.from, plan.mode, new Map(plan.choices));
    const approved = preview.tasks.filter(item => selected.has(item.name));
    if (tasks.some(removes) && !plan.confirmRemovals) throw new Error("尚未确认待移除的项目。");
    if (preview.tasks.some(item => removes(item) && !selected.has(item.name)
      && selected.has(item.name.split("/").slice(0,-1).join("/")))) throw new Error("不能移除仍含未选项目的目录。");
    if (comparison.fingerprint !== plan.fingerprint || JSON.stringify(approved) !== JSON.stringify(tasks))
      throw new Error("同步预览已过期，未执行写入。请重新比较两个目录。");
    const check = () => { signal.throwIfAborted(); host.assertActive(); };
    const trees = comparison.trees;
    const saveCommon = async () => {
      if (!comparison.baseline || !port.baselines) return;
      const common = commonVersions(trees, comparison.baseline);
      comparison.baseline = await port.baselines.commit(comparison.baseline, common);
    };
    // Refuse stale baselines or unavailable storage before the first write.
    check();
    await saveCommon();
    const run = async () => {
      let checkedRemovals = false;
      for (const task of tasks) {
        const { name, action, from } = task;
        if (signal.aborted) break;
        check();
        if (removes(task) && !checkedRemovals) {
          onProgress({ ...progress, current: "移除前重新核验两侧目录…" });
          const latest = await scanDirectories(port, directories, signal);
          if (latest.fingerprint !== await treeFingerprint(directories, trees))
            throw new Error("移除前目录发生变化，请重新比较。未开始移除。");
          checkedRemovals = true;
          check();
        }
        const to = opposite(from);
        const source = fullNode(directories[from], name), target = fullNode(directories[to], name);
        const item = { node: name, targetName: name.split("/").pop()!,
          syncLabel: removes(task) ? (to === 0 ? "移除左侧" : "移除右侧") : (to === 0 ? "右 → 左" : "左 → 右") };
        progress.current = name;
        delete progress.transfer;
        onProgress({ ...progress });
        const release: Array<() => void> = [];
        let dispatched = false;
        let backupPath: string | undefined;
        try {
          onItem?.({ ...item, status: "checking" });
          for (const path of [source, target]) {
            release.push(lockLocalOperation(path.rootId, path.node).release);
            await host.clean(path.rootId, path.node);
          }
          check();
          const entry = trees[from].entries.get(name), other = trees[to].entries.get(name);
          const parent = parentIdentity(trees[to], name);
          onItem?.({ ...item, status: "running" });
          if (removes(task) && !entry && other && other.kind !== "excluded") {
            dispatched = true;
            backupPath = await port.retire(directories[from], target, trees[from].identity, {
              base: directories[to].node, identity: trees[to].identity, relative: name, parent, expected: other,
            });
            trees[to].entries.delete(name);
          } else if (action === "mkdir" && entry?.kind === "directory" && !other) {
            dispatched = true;
            const identity = await port.mkdir(source, target, entry.identity, parent);
            trees[to].entries.set(name, { kind: "directory", identity });
          } else if (entry?.kind === "file" && (!other || other.kind === "file")) {
            dispatched = true;
            const result = await port.copy(source, target, {
              source: { parent: parentIdentity(trees[from], name), file: entry.revision },
              target: { parent, file: other?.revision ?? null },
            }, signal, transfer => onProgress({ ...progress, transfer }));
            if (!result.file) throw new Error("TRANSFER_UNKNOWN: 无法确认目标文件。");
            trees[to].entries.set(name, { kind: "file", revision: result.file });
          } else throw new Error("同步计划与目录不一致。");
          progress.completed++;
          onItem?.({ ...item, status: "completed", ...(backupPath ? { backupPath } : {}) });
          onProgress({ ...progress });
        } catch (error) {
          const uncertain = dispatched && (!signal.aborted || /TRANSFER_UNKNOWN:|SAVE_PUBLISHED:/.test(String(error)));
          onItem?.({ ...item, status: uncertain ? "uncertain" : "failed", error: String(error) });
          throw error;
        } finally {
          for (const unlock of release) unlock();
          if (dispatched) host.notify({ kind: "refresh", ...target });
        }
      }
    };
    let failure: { error: unknown } | undefined;
    try { await run(); }
    catch (error) { failure = { error }; }
    if (progress.completed && comparison.baseline) {
      try { await saveCommon(); }
      catch (error) { throw new Error(`${failure ? String(failure.error) + " " : ""}已完成项未能记录新基线，请重新核对。${String(error)}`); }
    }
    if (failure) throw failure.error;
    if (!signal.aborted) {
      onProgress({ ...progress, current: "复查两侧目录…" });
      const after = await reviewDirectories(port, directories, signal, plan.mode);
      if (trees.some((tree, index) => tree.identity !== after.trees[index].identity)) throw new Error("复查时目录身份发生变化，请重新比较。");
      const result = syncPreview(after, plan.from, plan.mode);
      progress.verification = `复查完成 · 待更新 ${result.tasks.length} 项 · 跳过 ${result.issues.length} 项${result.conflicts.length ? ` · 冲突 ${result.conflicts.length} 项` : ""}`;
    }
    return { ...progress, cancelled: signal.aborted };
  };
}
