import { Channel, invoke } from "@tauri-apps/api/core";
import type { DirectorySyncPort, Inventory } from "../../lib/local-files/directory-sync";
import type { TransferPlan, TransferReview } from "../../lib/local-files/browser-verified-transfer";
import { isLocalFileReadOnly, isLocalFileTreeReadOnly } from "../../lib/local-files/access";
import { syncBaselines } from "./sync-baselines";
import { isRemoteRoot, workbenchFiles } from "./remote-files";

export function verifiedTransfers(assertActive: () => void): DirectorySyncPort {
  const writable = (id: string) => isRemoteRoot(id) ? workbenchFiles.canSaveOriginal(id) : workbenchFiles.canRename(id);
  const check = (rootId: string, node: string) => {
    assertActive();
    if (!writable(rootId) || isLocalFileReadOnly(rootId, node)) throw new Error("READ_ONLY: 目标文件或目录为只读");
  };
  return {
    writable,
    baselines: syncBaselines(),
    async scan(directory) {
      assertActive();
      return invoke<Inventory>("workbench_transfer_scan", { directory });
    },
    async retire(source, target, identity, request) {
      check(target.rootId, target.node);
      if (isLocalFileTreeReadOnly(target.rootId, target.node)) throw new Error("READ_ONLY: 目录内存在只读项目。");
      const receipt = await invoke<string>("workbench_transfer_retire", { source, target, identity, request });
      const prefix = request.base ? request.base + "/" : "";
      const [recovery, ...parts] = receipt.slice(prefix.length).split("/");
      if (!receipt.startsWith(prefix) || !/^\.cross-recovery-[0-9a-f-]{36}$/.test(recovery)
        || parts.join("/") !== request.relative) throw new Error("TRANSFER_UNKNOWN: 请核对目标目录中的恢复文件。");
      return receipt;
    },
    async mkdir(source, target, identity, parent) {
      check(target.rootId, target.node);
      return invoke<string>("workbench_transfer_mkdir", { source, target, identity, parent });
    },
    async review(source, target) {
      check(target.rootId, target.node);
      return invoke<TransferPlan>("workbench_transfer_review", { source, target });
    },
    async copy(source, target, plan, signal, progress) {
      check(target.rootId, target.node);
      signal.throwIfAborted();
      const id = crypto.randomUUID();
      const onProgress = new Channel<number>();
      const start = Date.now(), size = plan.source.file!.size;
      let seen = -1;
      onProgress.onmessage = bytes => {
        if (!Number.isSafeInteger(bytes) || bytes <= seen || bytes > size) return;
        seen = bytes;
        progress({ current: source.node, processedBytes: bytes, processedFiles: 0,
          elapsedMs: Date.now() - start, phase: bytes === size ? "confirming" : "copying" });
      };
      const stop = () => { void invoke("workbench_transfer_cancel", { id }).catch(() => {}); };
      signal.addEventListener("abort", stop, { once: true });
      try {
        const result = await invoke<TransferReview>("workbench_transfer_copy", { id, source, target, plan, onProgress });
        if (!result?.file || result.file.digest !== plan.source.file!.digest || result.file.size !== size || result.parent !== plan.target.parent)
          throw new Error("TRANSFER_UNKNOWN: 请重新比较并核对目标文件。");
        progress({ current: source.node, processedBytes: size, processedFiles: 1, elapsedMs: Date.now() - start, phase: "confirming" });
        return result;
      } finally {
        signal.removeEventListener("abort", stop);
        onProgress.onmessage = () => {};
      }
    },
  };
}
