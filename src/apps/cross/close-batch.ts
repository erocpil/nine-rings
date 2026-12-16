import type { WorkbenchCloseAction, WorkbenchCloseDecision, WorkbenchCloseProof, WorkbenchCloseStatus } from "./native-lifecycle";

export interface CloseBatchRow {
  id: string;
  name: string;
  directory?: string;
  bufferId?: string;
  status: WorkbenchCloseStatus;
}
export type BatchChoice = WorkbenchCloseAction | "discard";
export type CloseBatchDecision = { prepared: WorkbenchCloseProof } | { decision: WorkbenchCloseDecision; valid?: WorkbenchCloseProof };
export interface RowResult { label: string; error?: string }
export type PrepareClose = (id: string, action: BatchChoice, target?: import("./buffer-documents").BufferTarget) => Promise<CloseBatchDecision>;

export function validateDiscardPlans(decisions: ReadonlyMap<string, CloseBatchDecision>) {
  for (const result of decisions.values()) {
    if ("decision" in result && result.valid && !result.valid()) {
      throw new Error("文件在确认后发生变化，未开始放弃修改。请重新检查关闭清单。");
    }
  }
}

export function batchSteps(rows: readonly CloseBatchRow[], done: ReadonlyMap<string, CloseBatchDecision>,
  statuses: Record<string, WorkbenchCloseStatus>, choices: Record<string, BatchChoice>, mode: WorkbenchCloseAction | "custom") {
  const steps: { row: CloseBatchRow; action: BatchChoice }[] = [];
  for (const row of rows) {
    if (done.has(row.id)) continue;
    if (mode === "save" && (statuses[row.id] ?? row.status) !== "save") continue;
    const action = mode === "custom" ? choices[row.id] ?? "draft" : mode;
    steps.push({ row, action });
  }
  return steps;
}

const labels = { save: "已保存", draft: "已保留草稿", discard: "关闭时丢弃" };
const failure = { save: "保存未完成", draft: "草稿未保留", discard: "放弃未确认" };

// Keep successful proofs across retries. Discards stay tentative until the
// whole selection is prepared, so changing a failed batch never loses edits.
export async function prepareCloseSteps(
  steps: ReturnType<typeof batchSteps>, done: Map<string, CloseBatchDecision>, prepare: PrepareClose,
  progress: (index: number, row: CloseBatchRow, action: BatchChoice) => void,
  report: (id: string, result: RowResult) => void,
) {
  const staged = new Map<string, CloseBatchDecision>();
  let ok = true;
  for (const [index, { row, action }] of steps.entries()) {
    progress(index, row, action);
    try {
      const result = await prepare(row.id, action);
      if (action === "discard") staged.set(row.id, result);
      else {
        done.set(row.id, result);
        report(row.id, { label: labels[action] });
      }
    } catch (cause) {
      ok = false;
      report(row.id, { label: failure[action], error: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  if (ok) for (const [id, plan] of staged) {
    done.set(id, plan);
    report(id, { label: labels.discard });
  }
  return ok;
}
