import { fullNode, opposite, parentIdentity, planUpdate, removes, scanDirectories, treeFingerprint, type DirectorySyncPort } from "../../lib/local-files/directory-sync";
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
    const comparison = await scanDirectories(port, directories, signal);
    const selected = new Set(operation.nodes);
    const preview = planUpdate(comparison, plan.from, plan.mode);
    const approved = preview.tasks.filter(item => selected.has(item.name));
    if (tasks.some(removes) && !plan.confirmRemovals) throw new Error("尚未确认待移除的项目。");
    if (preview.tasks.some(item => removes(item) && !selected.has(item.name)
      && selected.has(item.name.split("/").slice(0,-1).join("/")))) throw new Error("不能移除仍含未选项目的目录。");
    if (comparison.fingerprint !== plan.fingerprint || JSON.stringify(approved) !== JSON.stringify(tasks))
      throw new Error("同步预览已过期，未执行写入。请重新比较两个目录。");
    const check = () => { signal.throwIfAborted(); host.assertActive(); };
    const trees = comparison.trees;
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
      const item = { node: name, targetName: name.split("/").pop()! };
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
    if (!signal.aborted) {
      onProgress({ ...progress, current: "复查两侧目录…" });
      const after = await scanDirectories(port, directories, signal);
      const result = planUpdate(after, plan.from, plan.mode);
      progress.verification = `复查完成 · 待更新 ${result.tasks.length} 项 · 跳过 ${result.issues.length} 项`;
    }
    return { ...progress, cancelled: signal.aborted };
  };
}
