import { fileSegments } from "./file-model";
import type { BrowserOperationHost, BrowserOperationLease, BrowserOperationRunner, BrowserProgress, BrowserItemResult, ConflictDecision } from "./browser-operation-contract";

/** Shared guarded executor. Application hosts supply effects, never a second
 * implementation of conflict handling, cancellation or result classification. */
export function createBrowserOperationRunner<Lease extends BrowserOperationLease>(host: BrowserOperationHost<Lease>): BrowserOperationRunner {
  return async (operation, name, signal, onProgress, onConflict, onItem) => {
    if (operation.sync) throw new Error("当前宿主不支持目录同步。");
    const emit = (result: BrowserItemResult) => { try { onItem?.(result); } catch { /* A result observer must never change filesystem execution. */ } };
    const progress: BrowserProgress = { completed: 0, skipped: 0, total: operation.nodes.length || 1, current: "" };
    const check = () => { signal.throwIfAborted(); host.assertActive(); };
    const nodes = operation.nodes.length ? [...operation.nodes] : [""];
    const canRelocate = operation.kind === "rename" || operation.kind === "batch-rename"
      || (operation.kind === "move" && (operation.targetRootId === operation.rootId || host.files.relocateAcrossRoots));
    const checkSource = (node: string, lease?: Lease) =>
      canRelocate && host.checkRenameSource && host.files.relocateOpen
        ? host.checkRenameSource(operation.rootId, node)
        : host.assertPathClean(operation.rootId, node, lease);
    if (operation.kind === "batch-rename") {
      const names = nodes.map(node => operation.names?.[node] ?? "");
      if (names.some(value => fileSegments(value).length !== 1 || value !== value.trim()) || new Set(names.map(value => value.toLowerCase())).size !== names.length) throw new Error("无效或重复的批量重命名目标");
      for (const [index, value] of names.entries()) if (nodes.some((other, at) => at !== index && other.split("/").pop()!.toLowerCase() === value.toLowerCase())) throw new Error("批量目标仍被选中项占用，未执行");
    }
    if ((operation.kind === "rename" && operation.nodes.length !== 1) || (!["file", "directory"].includes(operation.kind) && !operation.nodes.length)) throw new Error("请选择要操作的路径");
    // Reject forged/cross-parent selections, roots and duplicate destructive work.
    if (new Set(nodes).size !== nodes.length || nodes.length > 2000) throw new Error("无效的选中路径");
    const base = operation.parent ? operation.parent + "/" : "";
    if (operation.reviewed && (operation.kind !== "copy" || !host.files.transferReviewed)) throw new Error("此操作不支持核验传输");
    for (const node of nodes) {
      check();
      if (operation.kind === "file" || operation.kind === "directory") continue;
      if (!fileSegments(node).length || (operation.reviewed
        ? !node.startsWith(base) || !Object.prototype.hasOwnProperty.call(operation.reviewed, node) || !operation.reviewed[node].source.file
        : node.split("/").slice(0, -1).join("/") !== operation.parent)) throw new Error("选中项不属于当前目录");
      onProgress({ ...progress, current: `${node}（检查未保存编辑）` });
      emit({ node, targetName: operation.names?.[node] ?? (operation.kind === "rename" ? name.trim() : node.split("/").pop()!), status: "checking" });
      try { await checkSource(node); emit({ node, targetName: operation.names?.[node] ?? (operation.kind === "rename" ? name.trim() : node.split("/").pop()!), status: "pending" }); }
      catch (error) { emit({ node, targetName: operation.names?.[node] ?? node.split("/").pop()!, status: "failed", error: String(error) }); throw error; }
    }
    let conflictPolicy: ConflictDecision | undefined;
    for (const node of nodes) {
      if (signal.aborted) break;
      check();
      let targetName = operation.kind === "batch-rename" ? operation.names![node] : operation.kind === "rename" || operation.kind === "file" || operation.kind === "directory" ? name.trim() : node.split("/").pop()!;
      let originalTargetName = targetName;
      let duplicate = 1;
      let attempted = false;
      let requiresEditor = false;
      let release: (() => void) | undefined;
      try {
        if (node) {
          const lease = host.lock(operation.rootId, node); release = () => lease.release();
          requiresEditor = await checkSource(node, lease) === "editor";
          check();
        }
        delete progress.transfer;
        progress.current = node || targetName; onProgress({ ...progress });
        for (;;) {
          if (signal.aborted) break;
          check();
          if (operation.kind !== "trash" && fileSegments(targetName).length !== 1) throw new Error("请输入单个文件或目录名称");
          if (operation.kind === "batch-rename" && nodes.some(other => other !== node && (operation.names![other].toLowerCase() === targetName.toLowerCase() || other.split("/").pop()!.toLowerCase() === targetName.toLowerCase()))) throw new Error("此名称被批量计划中的其它项目占用，请重新规划");
          let confirmed = false;
          let movedByEditor = false;
          let createdNode: string | undefined;
          try {
            emit({ node, targetName, status: "running" });
            attempted = true;
            const moveOpenFallback = async (write: () => Promise<string>, targetRootId: string, parent: string) => {
              const relocate = host.files.relocateOpen;
              const rootId = operation.rootId;
              // A pending draft must never reach ordinary transfer, even briefly.
              if (!requiresEditor) {
                try { return await write(); }
                catch (error) {
                  if (operation.kind === "move" && /^(?:Error: )?MOVE_COPY_PUBLISHED:/.test(String(error))) {
                    host.notify({ kind: "refresh", rootId, node, targetRootId, targetNode: [parent, targetName].filter(Boolean).join("/") });
                    throw error;
                  }
                  if (!relocate || !canRelocate || !/^(?:Error: )?PATH_IN_USE:/.test(String(error))) throw error;
                }
              }
              if (!relocate) throw new Error("PATH_IN_USE: 请先处理文件草稿");
              if (signal.aborted) throw new Error("MOVE_RELOCATION_NOT_WRITTEN: 已停止移动");
              try {
                const target = targetRootId !== rootId
                  ? await relocate(rootId, node, parent, targetName, signal, undefined, targetRootId)
                  : operation.kind === "rename" && operation.inlineRename
                    ? await relocate(rootId, node, parent, targetName, signal, true)
                    : await relocate(rootId, node, parent, targetName, signal);
                movedByEditor = true;
                return target;
              }
              catch (cause) {
                if (/MOVE_RELOCATION_NOT_WRITTEN: 来源标签已关闭/.test(String(cause))) {
                  // Native relocation cannot see a closed source tab. Retry the
                  // ordinary write; drafts still block, and an open editor still
                  // fails closed through PATH_IN_USE.
                  await host.assertPathClean(operation.rootId, node);
                  try { return await write(); }
                  catch (retryError) {
                    if (operation.kind === "move" && /^(?:Error: )?MOVE_COPY_PUBLISHED:/.test(String(retryError))) {
                      host.notify({ kind: "refresh", rootId, node, targetRootId, targetNode: [parent, targetName].filter(Boolean).join("/") });
                    }
                    throw retryError;
                  }
                }
                if (requiresEditor && /MOVE_RELOCATION_NOT_WRITTEN: PATH_IN_USE:/.test(String(cause))) {
                  // A live draft still cannot fall back to an ordinary write.
                  await host.assertPathClean(operation.rootId, node);
                }
                if (/MOVE_RELOCATION_PUBLISHED:/.test(String(cause))) {
                  const targetNode = [parent, targetName].filter(Boolean).join("/");
                  host.notify({ kind: "move", rootId, node, targetRootId, targetNode });
                } else if (/MOVE_RELOCATION_UNCERTAIN:/.test(String(cause))) {
                  const targetNode = [parent, targetName].filter(Boolean).join("/");
                  host.notify({ kind: "refresh", rootId, node, targetRootId, targetNode });
                }
                throw cause;
              }
            };
            if (operation.kind === "copy" || operation.kind === "move") {
              let acceptingProgress = true;
              const report = (value: NonNullable<BrowserProgress["transfer"]>) => {
                if (!acceptingProgress) return;
                progress.transfer = value;
                try { onProgress({ ...progress }); } catch { /* Isolate progress UI from disk writes. */ }
              };
              const destination = [operation.targetParent, node.slice(base.length)].filter(Boolean).join("/");
              const transfer = () => (operation.reviewed
                ? host.files.transferReviewed!({ rootId: operation.rootId, node }, { rootId: operation.targetRootId, node: destination },
                    operation.reviewed[node], signal, report).then(() => destination)
                : host.files.transfer(operation.rootId, node, operation.targetRootId, operation.targetParent, targetName, operation.kind === "move", report, signal)
              ).finally(() => { acceptingProgress = false; });
              const next = operation.kind === "move" ? await moveOpenFallback(transfer, operation.targetRootId, operation.targetParent) : await transfer();
              confirmed = true;
              try { if (operation.kind === "move" && !movedByEditor) await host.reconcileMove(operation.rootId, node, operation.targetRootId, next, operation.targetRootName); }
              finally { host.notify({ kind: operation.kind === "move" ? "move" : "refresh", rootId: operation.rootId, node, targetRootId: operation.targetRootId, targetNode: next }); }
            } else if (operation.kind === "rename" || operation.kind === "batch-rename") {
              const write = () => host.files.move(operation.rootId, node, operation.parent, targetName);
              const next = await moveOpenFallback(write, operation.rootId, operation.parent);
              confirmed = true;
              try { if (!movedByEditor) await host.reconcileMove(operation.rootId, node, operation.rootId, next, operation.rootName); }
              finally { host.notify({ kind: "move", rootId: operation.rootId, node, targetRootId: operation.rootId, targetNode: next }); }
            } else if (operation.kind === "trash") {
              await host.files.trash(operation.rootId, node);
              confirmed = true;
              try { await host.reconcileTrash(operation.rootId, node); }
              finally { host.notify({ kind: "trash", rootId: operation.rootId, node }); }
            } else {
              const next = await host.files.create(operation.rootId, operation.parent, targetName, operation.kind === "directory");
              confirmed = true;
              if (operation.kind === "file" && operation.openAfterCreate) createdNode = next;
              host.notify({ kind: "refresh", rootId: operation.rootId, node: next });
            }
            progress.completed++; emit({ node, targetName, status: "completed", ...(createdNode ? { createdNode } : {}) }); break;
          } catch (error) {
            if (confirmed || /MOVE_(?:COPY|RELOCATION)_PUBLISHED/.test(String(error))) throw error;
            if (/^(?:Error: )?(?:PATH_(?:IN_USE|BUSY)|MOVE_RELOCATION_NOT_WRITTEN|READ_ONLY):/.test(String(error))) { attempted = false; throw error; }
            if ((operation.kind === "copy" || operation.kind === "move") && !operation.reviewed
              && signal.aborted && /^(?:Error: )?TRANSFER_CANCELLED:/.test(String(error))) {
              // Only an explicit pre-publication receipt makes this item retryable.
              emit({ node, targetName, status: "pending" });
              delete progress.transfer;
              return { ...progress, cancelled: true };
            }
            if (operation.reviewed) {
              if (/TRANSFER_UNKNOWN:/.test(String(error))) {
                host.notify({ kind: "refresh", rootId: operation.targetRootId, node: operation.targetParent });
              } else if (signal.aborted) {
                emit({ node, targetName, status: "pending" });
                return { ...progress, cancelled: true };
              }
              throw error;
            }
            if (!/TARGET_EXISTS|目标名称已存在/.test(String(error))) throw error;
            attempted = false; // Explicit no-overwrite conflict: nothing was written.
            if (signal.aborted) { emit({ node, targetName, status: "pending" }); return { ...progress, cancelled: true }; }
            const targetRoot = operation.kind === "copy" || operation.kind === "move" ? operation.targetRootId : operation.rootId;
            const targetParent = operation.kind === "copy" || operation.kind === "move" ? operation.targetParent : operation.parent;
            const decision = conflictPolicy ?? await onConflict(targetName, { ...(node ? { source: { rootId: operation.rootId, node } } : {}), target: { rootId: targetRoot, node: [targetParent, targetName].filter(Boolean).join("/") } });
            if ((decision.action === "skip" || decision.action === "keep-both") && decision.all) conflictPolicy = decision;
            if (decision.action === "stop") { emit({ node, targetName, status: "pending" }); return { ...progress, cancelled: true }; }
            if (decision.action === "skip") { progress.skipped++; emit({ node, targetName, status: "skipped" }); break; }
            if (decision.action === "replace") {
              if (operation.kind !== "copy" || !host.files.replace) throw new Error("当前操作不支持替换同名目标");
              if (signal.aborted) { emit({ node, targetName, status: "pending" }); return { ...progress, cancelled: true }; }
              check();
              const targetNode = [targetParent, targetName].filter(Boolean).join("/");
              const refresh = () => host.notify({ kind: "refresh", rootId: operation.rootId, node, targetRootId: targetRoot, targetNode });
              attempted = true;
              emit({ node, targetName, status: "running" });
              const { backupPath } = await host.files.replace({ rootId: operation.rootId, node, targetRootId: targetRoot, targetNode }, decision.expected, signal).catch(error => {
                if (/REPLACEMENT_NOT_WRITTEN:|PATH_IN_USE:|PATH_BUSY:/.test(String(error))) attempted = false;
                if (/REPLACEMENT_PUBLISHED:/.test(String(error))) refresh();
                throw error;
              });
              refresh();
              progress.completed++;
              emit({ node, targetName, status: "completed", backupPath });
              break;
            }
            if (decision.action === "keep-both") {
              if (operation.kind !== "copy" && operation.kind !== "move") throw new Error("当前操作不支持保留双方");
              if (++duplicate > 1000) throw new Error("自动名称尝试已达上限，请重新指定名称");
              targetName = browserDuplicateName(originalTargetName, duplicate);
            } else { targetName = decision.name.trim(); originalTargetName = targetName; duplicate = 1; }
          }
        }
        onProgress({ ...progress });
      } catch (error) {
        emit({ node, targetName, status: attempted ? "uncertain" : "failed", error: String(error) });
        throw error;
      } finally { release?.(); }
    }
    return { ...progress, cancelled: signal.aborted };
  };
}

/** Rename the incoming item; every candidate still uses native no-overwrite. */
export function browserDuplicateName(name: string, index: number) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${index})${name.slice(dot)}` : `${name} (${index})`;
}
