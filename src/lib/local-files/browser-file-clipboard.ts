import { isLocalFileReadOnly, isLocalFileTreeReadOnly } from "./access";
import type { BrowserDragSource } from "./browser-drag";
import type { BrowserMutation, BrowserOperation } from "./browser-operation-contract";
import { browserJobSettled } from "./browser-queue-core";
import type { BrowserWorkspaceHost } from "./browser-workspace-contract";
import { fileSegments } from "./file-model";

export type FileClipboardMode = "copy" | "cut";
export type FileClipboardTarget = Omit<BrowserDragSource, "nodes">;
type Contents = BrowserDragSource & { mode: FileClipboardMode };
interface Snapshot { revision: number; contents: Contents | null; busy: boolean }
type Request = { action: "read" } | { action: "write"; contents: Contents }
  | { action: "reserve"; revision: number } | { action: "finish"; revision: number; consumed: string[] }
  | { action: "forgetSource"; rootId: string; node: string };

export const EMPTY_FILE_CLIPBOARD: Snapshot = { revision: -1, contents: null, busy: false };
type Host = Pick<BrowserWorkspaceHost, "queue" | "roots" | "canWrite" | "canTransfer" | "assertActive">;

function pasteOperation(snapshot: Snapshot, target: FileClipboardTarget, host: Host): BrowserOperation {
  const source = snapshot.contents;
  if (!source || snapshot.busy) throw new Error(snapshot.busy ? "剪切项目正在粘贴" : "文件剪贴板为空");
  if (!host.canTransfer() || !host.canWrite(target.rootId) || isLocalFileReadOnly(target.rootId, target.parent))
    throw new Error("目标目录不可写");
  fileSegments(target.parent);
  const moving = source.mode === "cut";
  if (moving && (!host.canWrite(source.rootId) || source.nodes.some(node => isLocalFileTreeReadOnly(source.rootId, node))))
    throw new Error("剪切来源包含只读项目");
  if (source.rootId === target.rootId) {
    if (moving && source.parent === target.parent) throw new Error("剪切来源已在此目录");
    if (source.nodes.some(node => target.parent === node || target.parent.startsWith(`${node}/`)))
      throw new Error("不能将项目粘贴到自身或其子目录");
  }
  return {
    kind: moving ? "move" : "copy", pickedDirectory: true, rootId: source.rootId, rootName: source.rootName,
    parent: source.parent, nodes: [...source.nodes], targetRootId: target.rootId,
    targetRootName: target.rootName, targetParent: target.parent,
  };
}

/** The native process shares references and arbitrates a cut between windows.
 * Only the ordinary operation queue can write files. */
export class BrowserFileClipboard {
  private snapshot = EMPTY_FILE_CLIPBOARD;
  private listeners = new Set<() => void>();
  private finishingCut?: Promise<unknown>;
  constructor(private request: (request: Request) => Promise<Snapshot>) {}
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };

  private async update(request: Request) {
    const snapshot = await this.request(request);
    if (snapshot.revision > this.snapshot.revision) {
      this.snapshot = snapshot;
      for (const listener of this.listeners) { try { listener(); } catch { /* A view cannot fail confirmed state. */ } }
    }
    return this.snapshot;
  }
  refresh = () => this.update({ action: "read" });

  reconcile(change: BrowserMutation) {
    if (this.finishingCut) {
      void this.finishingCut.then(() => this.reconcile(change));
      return;
    }
    const { busy, contents } = this.snapshot;
    const { rootId, node } = change;
    if (change.kind === "refresh" || busy || contents?.rootId !== rootId
      || !contents.nodes.some(path => !node || path === node || path.startsWith(`${node}/`))) return;
    // Paste owns reconciliation while a cut is reserved. Ordinary moves,
    // including queue retries, can invalidate references once it is released.
    void this.update({ action: "forgetSource", rootId, node }).catch(() => {});
  }

  async stage(host: Host, source: BrowserDragSource, mode: FileClipboardMode) {
    host.assertActive();
    if (!host.canTransfer() || !source.nodes.length) throw new Error("请选择要操作的文件或目录");
    if (mode === "cut" && (!host.canWrite(source.rootId) || source.nodes.some(node => isLocalFileTreeReadOnly(source.rootId, node))))
      throw new Error("剪切来源包含只读项目");
    await this.update({ action: "write", contents: { ...source, mode } });
  }

  canPaste(host: Host, target: FileClipboardTarget) {
    try { return Boolean(pasteOperation(this.snapshot, target, host)); } catch { return false; }
  }

  async paste(host: Host, target: FileClipboardTarget, report: (error: unknown) => void) {
    host.assertActive();
    const snapshot = await this.refresh();
    const operation = pasteOperation(snapshot, target, host);
    const roots = await host.roots();
    if (!roots.some(root => root.id === operation.rootId) || !roots.some(root => root.id === target.rootId))
      throw new Error("来源或目标目录的授权已失效");
    host.assertActive();
    // Recheck writable preferences after the async grant lookup.
    pasteOperation(snapshot, target, host);
    if (operation.kind === "copy") {
      host.queue.enqueue(operation, "");
      return;
    }
    const reserved = await this.update({ action: "reserve", revision: snapshot.revision });
    const finish = (consumed: string[]) => {
      const released = this.update({ action: "finish", revision: reserved.revision, consumed }).catch(report).finally(() => {
        if (this.finishingCut === released) this.finishingCut = undefined;
      });
      this.finishingCut = released;
      return released;
    };
    let id: number;
    try { id = host.queue.enqueue(operation, ""); }
    catch (error) { await finish([]); throw error; }
    const settle = () => {
      const job = host.queue.getSnapshot().find(job => job.id === id);
      if (!job || !browserJobSettled(job)) return;
      unsubscribe();
      // An uncertain item may have reached disk. It must be reviewed in the
      // queue rather than being offered for another automatic move.
      void finish(job.items.filter(item => item.status === "completed" || item.status === "uncertain").map(item => item.node));
    };
    const unsubscribe = host.queue.subscribe(settle);
    settle();
  }
}
