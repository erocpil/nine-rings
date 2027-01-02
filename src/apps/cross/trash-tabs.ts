import { browserJobSettled, type BrowserJob } from "../../lib/local-files/browser-queue-core";
import type { WorkbenchEditorPort, WorkbenchEditorSession } from "./editor-window";
import type { WorkbenchCloseProof } from "./native-lifecycle";

export interface TrashTabsHost {
  port: Pick<WorkbenchEditorPort, "read" | "select" | "reorder" | "openTreeFile" | "occupants" | "releaseTabs">;
  queue: { getSnapshot(): readonly BrowserJob[]; subscribe(listener: () => void): () => void; isPaused(): boolean };
  busy(): boolean;
  assertPathClean(rootId: string, node: string): Promise<void>;
  /** A proof that the tab is still clean, or null when it must stay open. */
  prepare(item: WorkbenchEditorSession): Promise<WorkbenchCloseProof | null>;
  hold(held: boolean): void;
  report(message: string): void;
}

function settled(queue: TrashTabsHost["queue"], id: number) {
  return new Promise<BrowserJob | undefined>(resolve => {
    const check = () => {
      const job = queue.getSnapshot().find(item => item.id === id);
      if (job && !browserJobSettled(job)) return;
      stop();
      resolve(job);
    };
    const stop = queue.subscribe(check);
    check();
  });
}

async function reopen(port: TrashTabsHost["port"], before: readonly WorkbenchEditorSession[], current: string | null, closed: readonly WorkbenchEditorSession[]) {
  const reopened = new Map<string, string>();
  const failed: string[] = [];
  for (const { id, file } of closed) {
    try { reopened.set(id, await port.openTreeFile!(file.rootId, file.node.id)); }
    catch { failed.push(file.node.name); }
  }
  const present = (await port.read()).files.map(item => item.id);
  const order = before.map(item => reopened.get(item.id) ?? item.id).filter(id => present.includes(id));
  for (const [index, id] of order.entries()) {
    if (index) await port.reorder(id, order[index - 1], true);
    else if (present[0] !== id) await port.reorder(id, present[0], false);
  }
  const previous = current && (reopened.get(current) ?? current);
  if (previous && present.includes(previous)) await port.select(previous);
  return failed;
}

/** Close this window's clean tabs before trashing their files. Whenever any
 * tab cannot be closed safely, enqueue unchanged so the queue reports why. */
export async function trashReleasingTabs(host: TrashTabsHost, rootId: string, node: string, enqueue: () => number): Promise<void> {
  const { port, queue } = host;
  if (!port.occupants || !port.releaseTabs || !port.openTreeFile || host.busy() || queue.isPaused()) { enqueue(); return; }
  host.hold(true);
  let held = true;
  const unhold = () => { if (held) { held = false; host.hold(false); } };
  try {
    let plan: { files: WorkbenchEditorSession[]; current: string | null; revision: number; closed: WorkbenchEditorSession[]; proofs: WorkbenchCloseProof[] } | undefined;
    try {
      const snapshot = await port.read();
      const occupants = snapshot.files.length ? await port.occupants(rootId, node) : [];
      if (occupants.length && !snapshot.closing && !snapshot.relocation) {
        await host.assertPathClean(rootId, node);
        const closed = snapshot.files.filter(item => occupants.some(tab => tab.id === item.id));
        const proofs: WorkbenchCloseProof[] = [];
        if (closed.length === occupants.length && closed.every(({ file }) => !file.bufferId && !file.libraryDocumentId)) {
          for (const item of closed) {
            const proof = await host.prepare(item);
            if (!proof) break;
            proofs.push(proof);
          }
        }
        if (proofs.length && proofs.length === closed.length) plan = { files: snapshot.files, current: snapshot.current, revision: snapshot.revision, closed, proofs };
      }
    } catch { plan = undefined; }
    if (!plan) { unhold(); enqueue(); return; }
    if (!plan.proofs.every(proof => proof())) throw new Error("文件在确认后发生变化，未执行删除。请重试。");
    await port.releaseTabs(rootId, node, plan.revision, plan.closed.map(item => item.id));
    let job: BrowserJob | undefined;
    try { job = await settled(queue, enqueue()); }
    finally {
      if (job?.status !== "completed") {
        try {
          const failed = await reopen(port, plan.files, plan.current, plan.closed);
          if (failed.length) host.report(`删除未完成，以下标签未能重新打开：${failed.join("、")}`);
        } catch (cause) { host.report(`删除未完成，恢复标签时出错。${String(cause)}`); }
      }
    }
  } finally { unhold(); }
}
