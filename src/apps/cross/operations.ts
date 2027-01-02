import { createSyncRunner } from "./directory-sync";
import { fullNode, type DirectorySyncPort } from "../../lib/local-files/directory-sync";
import { parseDraftPath, protectedPathsOverlap } from "../../lib/local-files/workbench-path-protection";
import { createBrowserOperationRunner } from "../../lib/local-files/browser-operation-core";
import { BrowserOperationQueueCore, browserJobSettled, browserOperationTitle, type BrowserQueuePersistence } from "../../lib/local-files/browser-queue-core";
import { lockLocalOperation } from "../../lib/local-files/operation-lock";
import type { BrowserOperationHost, BrowserOperationLease, BrowserOperationRunner } from "../../lib/local-files/browser-operation-contract";
import type { LocalDraftStore } from "../../lib/local-files/recovery";

export interface WorkbenchDraftBlock {
  identity: string;
  path: string;
  unresolved: boolean;
}
export interface BlockedPath { rootId: string; node: string }

export const WORKBENCH_TAB_CLOSING = "编辑器正在关闭文件，请稍后再关闭或退出。";

/** Native close must cancel visibly when directory work or a tab close is still in flight. */
export function workbenchNativeCloseBlock(tabClosing: boolean, assertIdle: () => void) {
  if (tabClosing) return WORKBENCH_TAB_CLOSING;
  try { assertIdle(); }
  catch (cause) { return String(cause); }
}

/** Open editor paths are protected natively. Recovery drafts are checked by
 * canonical path here and never silently moved or discarded. */
export function createWorkbenchOperations(host: Pick<BrowserOperationHost<BrowserOperationLease>, "assertActive" | "files" | "notify"> & Partial<Pick<BrowserOperationHost<BrowserOperationLease>, "reconcileMove">> & { transfers?: DirectorySyncPort; resolvePath?: (rootId: string, node: string) => Promise<string> }, drafts: LocalDraftStore, history?: BrowserQueuePersistence) {
  let disposed = false;
  const draftBlockListeners = new Set<(block: WorkbenchDraftBlock) => void>();
  const blockedPathListeners = new Set<(paths: BlockedPath[]) => void>();
  const blockDraft = (block: WorkbenchDraftBlock, message: string): never => {
    for (const listener of draftBlockListeners) {
      try { listener(block); } catch { /* A diagnostic listener cannot change the protection result. */ }
    }
    throw new Error(`PATH_IN_USE: ${message}`);
  };
  const assertActive = () => { if (disposed) throw new Error("工作台已关闭"); host.assertActive(); };
  const checkDrafts = async (rootId: string, node: string, rename = false): Promise<"clean" | "editor"> => {
    assertActive();
    let requiresEditor = false;
    const unresolved = await drafts.list();
    if (unresolved.length) {
      const resolvePath = host.resolvePath;
      if (!resolvePath) return blockDraft({ identity: unresolved[0].identity, path: unresolved[0].identity, unresolved: true },
        "存在未处理的恢复草稿；请先通过“恢复草稿”处理，再执行目录操作。");
      const target = await resolvePath(rootId, node);
      for (const draft of unresolved) {
        let protectedPath: string;
        let name = draft.identity;
        try {
          const path = parseDraftPath(draft.identity);
          name = path.node;
          protectedPath = await resolvePath(path.rootId, path.node);
        } catch {
          return blockDraft({ identity: draft.identity, path: name, unresolved: true },
            `无法核验恢复草稿“${name}”的授权路径；请先处理该草稿。`);
        }
        if (protectedPathsOverlap(target, protectedPath)) {
          if (rename && draft.identity === `${rootId}:${node}`) {
            requiresEditor = true;
            continue;
          }
          return blockDraft({ identity: draft.identity, path: protectedPath, unresolved: false },
            `此路径关联恢复草稿“${name}”；请先保存或处理相关草稿。`);
        }
      }
    }
    assertActive();
    return requiresEditor ? "editor" : "clean";
  };
  const clean = async (rootId: string, node: string) => { await checkDrafts(rootId, node); };
  const destination = async <T>(rootId: string, node: string, action: () => Promise<T>): Promise<T> => {
    const lease = lockLocalOperation(rootId, node);
    try { await clean(rootId, node); return await action(); } finally { lease.release(); }
  };
  const path = (parent: string, name: string) => [parent, name.trim()].filter(Boolean).join("/");
  const replace = host.files.replace?.bind(host.files);
  const relocateOpen = host.files.relocateOpen?.bind(host.files);
  const runner = createBrowserOperationRunner({
    assertActive,
    assertPathClean: clean,
    checkRenameSource: (rootId, node) => checkDrafts(rootId, node, true),
    lock: lockLocalOperation,
    files: {
      transfer: (rootId, node, targetRootId, parent, name, moving, onProgress, signal) => destination(targetRootId, path(parent, name), () => host.files.transfer(rootId, node, targetRootId, parent, name, moving, onProgress, signal)),
      transferReviewed: host.files.transferReviewed && ((source, target, plan, signal, progress) =>
        destination(target.rootId, target.node, () => host.files.transferReviewed!(source, target, plan, signal, progress))),
      replace: replace && (async (paths, expected, signal) => {
        let dispatched = false;
        try {
          return await destination(paths.targetRootId, paths.targetNode, () => {
            signal.throwIfAborted();
            dispatched = true;
            return replace(paths, expected, signal);
          });
        } catch (error) {
          if (!dispatched) throw new Error(`REPLACEMENT_NOT_WRITTEN: ${String(error)}`);
          throw error;
        }
      }),
      move: (rootId, node, parent, name) => destination(rootId, path(parent, name), () => host.files.move(rootId, node, parent, name)),
      relocateAcrossRoots: host.files.relocateAcrossRoots,
      relocateOpen: relocateOpen && ((rootId, node, parent, name, signal, inlineRename, targetRootId) =>
        destination(targetRootId ?? rootId, path(parent, name), () => targetRootId !== undefined
          ? relocateOpen(rootId, node, parent, name, signal, undefined, targetRootId)
          : inlineRename
            ? relocateOpen(rootId, node, parent, name, signal, true)
            : relocateOpen(rootId, node, parent, name, signal))),
      create: (rootId, parent, name, directory) => destination(rootId, path(parent, name), () => host.files.create(rootId, parent, name, directory)),
      trash: (rootId, node) => host.files.trash(rootId, node),
    },
    reconcileMove: host.reconcileMove ?? (async () => {}),
    reconcileTrash: () => {}, notify: host.notify,
  });
  const sync = host.transfers && createSyncRunner(host.transfers, { clean, notify: host.notify, assertActive });
  const execute: BrowserOperationRunner = (operation, name, signal, progress, conflict, item) =>
    (operation.sync && sync ? sync : runner)(operation, name, signal, progress, conflict, result => {
      item?.(result);
      if (!result.error || !/PATH_IN_USE:|MOVE_RELOCATION_NOT_WRITTEN:/.test(result.error)) return;
      const transfer = operation.kind === "copy" || operation.kind === "move";
      const targetName = operation.reviewed ? result.node.slice(operation.parent ? operation.parent.length + 1 : 0) : result.targetName;
      const paths = operation.sync
        ? operation.sync.directories.map(directory => fullNode(directory, result.node))
        : [
          { rootId: operation.rootId, node: result.node },
          ...(operation.kind === "trash" ? [] : [{
            rootId: transfer ? operation.targetRootId : operation.rootId,
            node: path(transfer ? operation.targetParent : operation.parent, targetName),
          }]),
        ].filter(value => value.node);
      for (const listener of blockedPathListeners) {
        try { listener(paths); } catch { /* Diagnostics never decide the operation result. */ }
      }
    });
  const queue = new BrowserOperationQueueCore({ assertActive, execute, releaseIdlePause: true }, history);
  const busy = () => queue.getSnapshot().some(job => !browserJobSettled(job));
  // Paused leftover queued jobs are abandoned until the user resumes or stops
  // them. They are not an in-flight write, so they must not pin quit forever.
  const holdsQuit = () => queue.getSnapshot().some(job =>
    job.status === "running" || job.status === "waiting" || (job.status === "queued" && !queue.isPaused()));
  const idleMessage = () => {
    if (!queue.isPaused()) return "目录操作尚未结束，请在操作队列中等待完成或停止，再打开文件或退出。";
    const jobs = queue.getSnapshot();
    const cause = [...jobs].reverse().find(job => job.error && (job.status === "failed" || job.status === "stopped"));
    const waiting = jobs.filter(job => job.status === "queued").length;
    // The original refusal is otherwise hidden once the queue dialog closes.
    const detail = cause ? `起因：#${cause.id} ${browserOperationTitle(cause.operation)}（${cause.error!.replace(/^Error: /, "").slice(0, 200)}）。` : "";
    return `目录操作因失败已暂停，仍有 ${waiting} 项未结束任务。请在操作队列中停止或继续后再读写文件。${detail}`;
  };
  const assertIdle = () => { if (disposed) throw new Error("工作台已关闭"); if (busy()) throw new Error(idleMessage()); };
  const assertQuitIdle = () => { if (disposed) throw new Error("工作台已关闭"); if (holdsQuit()) throw new Error(idleMessage()); };
  return {
    queue, busy, holdsQuit, assertIdle, assertQuitIdle, assertPathClean: clean,
    subscribeDraftBlocks(listener: (block: WorkbenchDraftBlock) => void) {
      draftBlockListeners.add(listener);
      return () => { draftBlockListeners.delete(listener); };
    },
    subscribeBlockedPaths(listener: (paths: BlockedPath[]) => void) {
      blockedPathListeners.add(listener);
      return () => { blockedPathListeners.delete(listener); };
    },
    dispose() { disposed = true; draftBlockListeners.clear(); blockedPathListeners.clear(); queue.dispose(); },
  };
}
