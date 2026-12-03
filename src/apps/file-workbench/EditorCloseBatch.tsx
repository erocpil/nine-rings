import { useRef, useState } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import type { WorkbenchCloseAction, WorkbenchCloseDecision, WorkbenchCloseProof, WorkbenchCloseStatus } from "./native-lifecycle";

export type CloseBatchRow = {
  id: string;
  name: string;
  directory?: string;
  status: WorkbenchCloseStatus;
};

type RowResult = { label: string; error?: string };
export type CloseBatchDecision = { prepared: WorkbenchCloseProof } | { decision: WorkbenchCloseDecision };
const statusLabel: Record<WorkbenchCloseStatus, string> = {
  save: "可直接保存",
  untitled: "首次保存需选位置",
  conflict: "磁盘版本已变化",
  readonly: "原文件只读或不可写",
  waiting: "需要逐项检查",
};

export function EditorCloseBatch({ rows, inspect, prepare, review, proceed, cancel }: {
  rows: readonly CloseBatchRow[];
  inspect(id: string): WorkbenchCloseStatus | null | undefined;
  prepare(id: string, action: WorkbenchCloseAction): Promise<WorkbenchCloseProof>;
  review(id: string): Promise<WorkbenchCloseDecision | null>;
  proceed(decisions: ReadonlyMap<string, CloseBatchDecision>): void;
  cancel(): void;
}) {
  const done = useRef(new Map<string, CloseBatchDecision>());
  const running = useRef(false);
  const progress = useRef<HTMLParagraphElement>(null);
  const [action, setAction] = useState<WorkbenchCloseAction>();
  const [reviewing, setReviewing] = useState(false);
  const [results, setResults] = useState<Record<string, RowResult>>({});
  const [statuses, setStatuses] = useState<Record<string, WorkbenchCloseStatus>>({});
  const run = async (next: WorkbenchCloseAction) => {
    if (running.current) return;
    running.current = true;
    progress.current?.focus({ preventScroll: true });
    setAction(next);
    try {
      for (const row of rows) {
        if (done.current.has(row.id) || (next === "save" && (statuses[row.id] ?? row.status) !== "save")) continue;
        try {
          const proof = await prepare(row.id, next);
          done.current.set(row.id, { prepared: proof });
          setResults(previous => ({ ...previous, [row.id]: { label: next === "save" ? "已保存" : "已保留草稿" } }));
        } catch (cause) {
          const updated = inspect(row.id);
          if (updated) setStatuses(previous => ({ ...previous, [row.id]: updated }));
          setResults(previous => ({ ...previous, [row.id]: {
            label: next === "save" ? "保存未完成" : "草稿未保留",
            error: cause instanceof Error ? cause.message : String(cause),
          } }));
        }
      }
      if (done.current.size === rows.length) proceed(done.current);
    } finally {
      running.current = false;
      setAction(undefined);
    }
  };
  const reviewRow = async (id: string) => {
    if (running.current) return;
    running.current = true;
    setReviewing(true);
    try {
      const decision = await review(id);
      if (decision) {
        done.current.set(id, { decision });
        setResults(previous => ({ ...previous, [id]: { label: decision === "keep" ? "已处理" : "关闭时丢弃" } }));
        if (done.current.size === rows.length) proceed(done.current);
      }
    } catch (cause) {
      setResults(previous => ({ ...previous, [id]: { label: "处理未完成", error: cause instanceof Error ? cause.message : String(cause) } }));
    } finally {
      running.current = false;
      setReviewing(false);
    }
  };
  const cancelIfIdle = () => { if (!running.current) cancel(); };
  const remaining = rows.length - done.current.size;
  const hasSave = rows.some(row => !done.current.has(row.id) && (statuses[row.id] ?? row.status) === "save");
  if (reviewing) return null;
  return <WorkspaceDialog title={`有 ${rows.length} 个文件尚未保存`} className="workbench-close-batch"
    dismissOnBackdrop={false} onClose={cancelIfIdle}>
    <ul className="workbench-close-batch-list" aria-label="未保存文件">
      {rows.map(row => {
        const result = results[row.id];
        return <li key={row.id}>
          <div className="workbench-close-batch-file">
            <strong>{row.name}</strong>
            {row.directory && <span>{row.directory}</span>}
          </div>
          <div className="workbench-close-batch-row-actions">
            <span className="workbench-close-batch-result" data-complete={done.current.has(row.id) || undefined}>
              {result?.label ?? statusLabel[statuses[row.id] ?? row.status]}
            </span>
            {!done.current.has(row.id) && <button type="button" disabled={Boolean(action)} aria-label={`处理 ${row.name}`} onClick={() => void reviewRow(row.id)}>处理…</button>}
          </div>
          {result?.error && <p role="alert">{result.error}</p>}
        </li>;
      })}
    </ul>
    <p ref={progress} role="status" tabIndex={-1}>{action ? (action === "save" ? "正在保存文件…" : "正在保留草稿…")
      : `还有 ${remaining} 个文件待处理`}</p>
    <div className="workbench-leave-actions">
      <button type="button" className="workbench-close-batch-primary" disabled={Boolean(action)} onClick={() => void run("draft")}>全部保留草稿并继续</button>
      <button type="button" disabled={Boolean(action) || !hasSave} onClick={() => void run("save")}>保存可直接保存的文件</button>
      <button type="button" disabled={Boolean(action)} onClick={() => proceed(done.current)}>逐项处理</button>
      <button type="button" disabled={Boolean(action)} onClick={cancelIfIdle}>取消</button>
    </div>
  </WorkspaceDialog>;
}
