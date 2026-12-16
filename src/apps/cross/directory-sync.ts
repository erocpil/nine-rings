import { fullNode, opposite, parentIdentity, planUpdate, scanDirectories, type DirectorySyncPort } from "../../lib/local-files/directory-sync";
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
    const approved = planUpdate(comparison, plan.from).tasks.filter(item => selected.has(item.name));
    if (comparison.fingerprint !== plan.fingerprint || JSON.stringify(approved) !== JSON.stringify(tasks))
      throw new Error("同步预览已过期，未执行写入。请重新比较两个目录。");
    const check = () => { signal.throwIfAborted(); host.assertActive(); };
    const trees = comparison.trees;
    for (const { name, action, from } of tasks) {
      if (signal.aborted) break;
      check();
      const to = opposite(from);
      const source = fullNode(directories[from], name), target = fullNode(directories[to], name);
      const item = { node: name, targetName: name.split("/").pop()! };
      progress.current = name;
      delete progress.transfer;
      onProgress({ ...progress });
      const release: Array<() => void> = [];
      let dispatched = false;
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
        if (action === "mkdir" && entry?.kind === "directory" && !other) {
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
        onItem?.({ ...item, status: "completed" });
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
      const result = planUpdate(after, plan.from);
      progress.verification = `复查完成 · 待更新 ${result.tasks.length} 项 · 跳过 ${result.issues.length} 项`;
    }
    return { ...progress, cancelled: signal.aborted };
  };
}
