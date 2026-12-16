import type { BrowserDirectory, ComparedBrowserEntry } from "./browser-compare";
import type { ComparedCopyItem } from "./browser-compare-plan";
import type { BrowserOperation, TransferProgress } from "./browser-operation-contract";

export interface TransferRevision { digest: string; size: number; stamp: string }
export interface TransferReview { parent: string; file: TransferRevision | null }
export interface TransferPlan { source: TransferReview; target: TransferReview }
export interface VerifiedTransferPort {
  writable(rootId: string): boolean;
  review(source: BrowserDirectory, target: BrowserDirectory): Promise<TransferPlan>;
  copy(source: BrowserDirectory, target: BrowserDirectory, plan: TransferPlan, signal: AbortSignal,
    progress: (value: TransferProgress) => void): Promise<TransferReview>;
}

const join = (parent: string, node: string) => [parent, node].filter(Boolean).join("/");

export async function reviewComparedTransfers(
  rows: readonly ComparedBrowserEntry[], selected: ReadonlySet<string>,
  directories: [BrowserDirectory, BrowserDirectory], names: [string, string], from: 0 | 1,
  port: VerifiedTransferPort, signal: AbortSignal, report: (message: string) => void,
) {
  const to = from === 0 ? 1 : 0;
  const source = directories[from], target = directories[to];
  if (!port.writable(target.rootId)) throw new Error("目标目录为只读，请更改传输方向。");
  const byName = new Map(rows.map(row => [row.name, row]));
  const items: ComparedCopyItem[] = [];
  const plans = new Map<string, TransferPlan>();
  for (const name of selected) {
    signal.throwIfAborted();
    const row = byName.get(name);
    const node = from === 0 ? row?.left : row?.right;
    const other = from === 0 ? row?.right : row?.left;
    const parent = name.split("/").slice(0, -1).join("/");
    if (!node || node.directory || node.link || node.id !== join(source.node, name)) {
      items.push({ name, status: "unknown", detail: "请选择来源侧普通文件" });
    } else if (other || (parent && byName.get(parent)?.status !== "directory")) {
      items.push({ name, status: "conflict", detail: other ? "目标已有同名项，保留原件" : "请先在目标创建父目录" });
    } else {
      report(`正在核验 ${items.length + 1} / ${selected.size} · ${name}`);
      try {
        const plan = await port.review({ rootId: source.rootId, node: node.id }, { rootId: target.rootId, node: join(target.node, name) });
        if (!plan.source.file || plan.target.file) throw new Error("文件状态已变化，请重新比较。");
        plans.set(node.id, plan);
        items.push({ name, status: "ready", detail: `${plan.source.file.size.toLocaleString()} 字节 · 新建` });
      } catch (error) { items.push({ name, status: "unknown", detail: String(error) }); }
    }
  }
  signal.throwIfAborted();
  const operations: BrowserOperation[] = plans.size ? [{
    kind: "copy", rootId: source.rootId, rootName: names[from], parent: source.node, nodes: [...plans.keys()],
    targetRootId: target.rootId, targetRootName: names[to], targetParent: target.node, reviewed: Object.fromEntries(plans),
  }] : [];
  return { items, operations };
}
