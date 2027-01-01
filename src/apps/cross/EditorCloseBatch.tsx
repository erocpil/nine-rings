import { useLayoutEffect, useRef, useState } from "react";
import { useBatchDestination } from "./useBatchDestination";
import { TextDiffView } from "../../components/TextDiffView";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import type { CloseComparison, WorkbenchCloseAction, WorkbenchCloseDecision, WorkbenchCloseStatus } from "./native-lifecycle";
import {
  batchSteps, prepareCloseSteps, type BatchChoice, type CloseBatchDecision, type CloseBatchRow, type PrepareClose, type RowResult,
} from "./close-batch";

const statusLabel: Record<WorkbenchCloseStatus, string> = {
  save: "可直接保存",
  untitled: "首次保存需选位置",
  conflict: "磁盘版本已变化",
  readonly: "原文件只读或不可写",
  waiting: "需要逐项检查",
};
const actionLabel = { save: "保存", draft: "保留草稿", discard: "核对放弃项" };

export function EditorCloseBatch({ rows, inspect, prepare, compare, review, proceed, cancel }: {
  rows: readonly CloseBatchRow[];
  inspect(id: string): WorkbenchCloseStatus | null | undefined;
  prepare: PrepareClose;
  compare(id: string): Promise<CloseComparison>;
  review(id: string): Promise<WorkbenchCloseDecision | null>;
  proceed(decisions: ReadonlyMap<string, CloseBatchDecision>): void;
  cancel(): void;
}) {
  const done = useRef(new Map<string, CloseBatchDecision>());
  const running = useRef(false);
  const progress = useRef<HTMLParagraphElement>(null);
  const [action, setAction] = useState<{ id: string; label: string }>();
  const list = useRef<HTMLUListElement>(null);
  const returnRow = useRef<{ id: string; top: number }>();
  const [comparison, setComparison] = useState<{ row: CloseBatchRow; view: CloseComparison }>();
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [comparisonError, setComparisonError] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [results, setResults] = useState<Record<string, RowResult>>({});
  const [statuses, setStatuses] = useState<Record<string, WorkbenchCloseStatus>>({});
  const [choices, setChoices] = useState<Record<string, BatchChoice>>({});
  const [confirmed, setConfirmed] = useState(false);
  const pending = batchSteps(rows, done.current, statuses, choices, "custom");
  const discards = pending.filter(item => item.action === "discard");
  const custom = pending.some(item => item.action !== "draft");
  const status = (row: CloseBatchRow) => statuses[row.id] ?? row.status;
  const unsaved = pending.filter(({ row }) => row.bufferId && status(row) === "untitled").map(item => item.row);
  const named = new Set(pending.filter(item => item.action === "save" && status(item.row) === "untitled").map(item => item.row.id));
  const firstSave = useBatchDestination(unsaved, named);
  const chooseFolder = async () => {
    if (running.current) return;
    running.current = true;
    setConfirmed(false);
    try {
      if (await firstSave.choose()) {
        setChoices(previous => ({ ...previous, ...Object.fromEntries(unsaved.map(row => [row.id, "save" as const])) }));
      }
    } finally { running.current = false; }
  };
  const choose = (id: string, choice: BatchChoice) => {
    setChoices(current => ({ ...current, [id]: choice }));
    setConfirmed(false);
  };
  const refreshStatus = (id: string) => {
    const next = inspect(id);
    if (next) {
      setStatuses(current => ({ ...current, [id]: next }));
      if (next !== "save" && next !== "untitled" && choices[id] === "save") choose(id, "draft");
    }
  };
  const run = async (mode: WorkbenchCloseAction | "custom" | "conflicts") => {
    if (running.current || (mode === "custom" && (firstSave.invalid || (discards.length && !confirmed)))) return;
    running.current = true;
    progress.current?.focus({ preventScroll: true });
    const steps = mode === "conflicts"
      ? batchSteps(rows, done.current, statuses, choices, "draft").filter(({ row }) => status(row) === "conflict")
      : batchSteps(rows, done.current, statuses, choices, mode);
    try {
      await prepareCloseSteps(steps, done.current, (id, step) =>
        prepare(id, step, step === "save" ? firstSave.target(id) : undefined), (index, row, choice) => {
        setAction({ id: row.id, label: `${index + 1} / ${steps.length} · ${actionLabel[choice]} · ${row.name}` });
      }, (id, result) => {
        if (result.error) refreshStatus(id);
        setResults(previous => ({ ...previous, [id]: result }));
      });
      if (done.current.size === rows.length) proceed(done.current);
    } finally {
      running.current = false;
      setConfirmed(false);
      setAction(undefined);
    }
  };
  useLayoutEffect(() => {
    if (reviewing || comparison || !returnRow.current || !list.current) return;
    const { id, top } = returnRow.current;
    returnRow.current = undefined;
    list.current.scrollTop = top;
    const row = list.current.children[rows.findIndex(item => item.id === id)] as HTMLElement | undefined;
    (row?.querySelector<HTMLButtonElement>("[data-compare]") ?? row)?.focus({ preventScroll: true });
  }, [reviewing, comparison, rows]);
  const compareRow = async (row: CloseBatchRow) => {
    if (running.current) return;
    running.current = true;
    if (!comparison) returnRow.current = { id: row.id, top: list.current?.scrollTop ?? 0 };
    setAction({ id: row.id, label: "正在读取磁盘版本…" });
    setConfirmed(false); setConfirmOverwrite(false); setComparisonError("");
    try { setComparison({ row, view: await compare(row.id) }); }
    catch (cause) {
      if (comparison) setComparisonError(String(cause));
      else setResults(current => ({ ...current, [row.id]: { label: "无法比较", error: String(cause) } }));
    } finally { running.current = false; setAction(undefined); }
  };
  const back = () => {
    if (running.current || !comparison) return;
    refreshStatus(comparison.row.id);
    setComparison(undefined);
    setComparisonError("");
    setConfirmOverwrite(false);
  };
  const overwrite = async () => {
    if (running.current || !comparison?.view.overwrite || !confirmOverwrite) return;
    running.current = true;
    const { id } = comparison.row;
    setAction({ id, label: "正在核对并保存…" });
    try {
      const prepared = await comparison.view.overwrite();
      done.current.set(id, { prepared });
      setResults(current => ({ ...current, [id]: { label: "已保存" } }));
      setComparison(undefined);
    } catch (cause) { setComparisonError(String(cause)); }
    finally { running.current = false; setConfirmOverwrite(false); setAction(undefined); }
  };
  const reviewRow = async (id: string) => {
    if (running.current) return;
    running.current = true;
    setConfirmed(false);
    returnRow.current = { id, top: list.current?.scrollTop ?? 0 };
    setReviewing(true);
    try {
      const decision = await review(id);
      if (decision) {
        done.current.set(id, { decision });
        setResults(previous => ({ ...previous, [id]: { label: decision === "keep" ? "已处理" : "关闭时丢弃" } }));
        if (done.current.size === rows.length) proceed(done.current);
      } else refreshStatus(id);
    } catch (cause) {
      setResults(previous => ({ ...previous, [id]: { label: "处理未完成", error: cause instanceof Error ? cause.message : String(cause) } }));
    } finally {
      running.current = false;
      setReviewing(false);
    }
  };
  const cancelIfIdle = () => { if (!running.current) cancel(); };
  const hasSave = pending.some(({ row }) => status(row) === "save");
  const busy = Boolean(action) || firstSave.choosing;
  if (reviewing) return null;
  if (comparison) return <WorkspaceDialog key="comparison" title="磁盘版本比较" className="disk-change-dialog disk-change-comparison" dismissOnBackdrop={false} onClose={back}>
    <p>{comparison.row.name} · {comparison.row.directory}</p>
    <TextDiffView left={comparison.view.source} right={comparison.view.disk} leftLabel="当前内容" rightLabel="磁盘版本" />
    {comparisonError && <p role="alert">{comparisonError}</p>}
    {confirmOverwrite && <p role="alert">将以当前内容覆盖刚比较的磁盘文件 {comparison.row.name}，此操作立即写入。</p>}
    <div className="disk-change-controls">
      <button type="button" disabled={busy} onClick={back}>返回关闭清单</button>
      {comparisonError ? <button type="button" disabled={busy} onClick={() => void compareRow(comparison.row)}>重新比较</button>
        : comparison.view.overwrite && (confirmOverwrite
          ? <button type="button" disabled={busy} onClick={() => void overwrite()}>确认覆盖磁盘</button>
          : <button type="button" disabled={busy} onClick={() => setConfirmOverwrite(true)}>覆盖磁盘…</button>)}
    </div>
  </WorkspaceDialog>;
  return <WorkspaceDialog key="summary" title={`有 ${rows.length} 个文件尚未保存`} className="workbench-close-batch"
    dismissOnBackdrop={false} onClose={cancelIfIdle}>
    <div className="workbench-close-batch-body">
      {!!unsaved.length && <div className="workbench-batch-destination">
        <button type="button" disabled={busy} onClick={() => void chooseFolder()}>
          {firstSave.destination ? "更换保存目录…" : "集中保存未命名文件…"}
        </button>
        <span>{firstSave.destination?.path ?? "选择一次目录，逐项填写文件名，只新建文件。"}</span>
      </div>}
      {firstSave.error && <p role="alert">{firstSave.error}</p>}
      <ul ref={list} className="workbench-close-batch-list" aria-label="未保存文件">
        {rows.map(row => {
          const result = results[row.id];
          const complete = done.current.has(row.id);
          const error = firstSave.issues.get(row.id);
          const display = complete && result?.label === "已保存" ? firstSave.names[row.id] ?? row.name : row.name;
          return <li key={row.id} tabIndex={-1} aria-busy={action?.id === row.id}>
            <div className="workbench-close-batch-file">
              <strong>{display}</strong>
              {row.directory && <span>{row.directory}</span>}
            </div>
            <div className="workbench-close-batch-row-actions">
              <span className="workbench-close-batch-result" data-complete={complete || undefined}>
                {result?.label ?? statusLabel[status(row)]}
              </span>
              {!complete && <>
                <select aria-label={`处理方式 ${row.name}`} value={choices[row.id] ?? "draft"} disabled={busy}
                  onChange={event => choose(row.id, event.target.value as BatchChoice)}>
                  <option value="draft">保留草稿</option>
                  {(status(row) === "save" || (status(row) === "untitled" && firstSave.destination)) && <option value="save">保存</option>}
                  {status(row) !== "waiting" && <option value="discard">放弃修改</option>}
                </select>
                {status(row) === "conflict" && <button type="button" data-compare="" disabled={busy}
                  aria-label={`比较磁盘版本 ${row.name}`} onClick={() => void compareRow(row)}>比较…</button>}
                <button type="button" disabled={busy} aria-label={`处理 ${row.name}`} onClick={() => void reviewRow(row.id)}>处理…</button>
              </>}
            </div>
            {named.has(row.id) && <label className="workbench-batch-name">文件名
              <input type="text" aria-label={`文件名 ${rows.indexOf(row) + 1}`} value={firstSave.names[row.id] ?? ""}
                disabled={busy} aria-invalid={Boolean(error)} onChange={event => { firstSave.edit(row.id, event.target.value); setConfirmed(false);
                  if (result?.error) setResults(previous => { const next = { ...previous }; delete next[row.id]; return next; }); }} />
            </label>}
            {(error || result?.error) && <p role="alert">{error || result?.error}</p>}
          </li>;
        })}
      </ul>
      <p ref={progress} role="status" tabIndex={-1}>{action?.label ?? (firstSave.checking ? "正在核对文件名…" : `还有 ${pending.length} 个文件待处理`)}</p>
      {!!discards.length && <label className="workbench-batch-confirm">
        <input type="checkbox" disabled={busy} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        确认关闭时放弃 {discards.length} 个文件的未保存修改并删除对应草稿
      </label>}
    </div>
    <div className="workbench-dialog-actions">
      <button type="button" data-dialog-cancel="" disabled={busy} onClick={cancelIfIdle}>取消</button>
      {pending.filter(({ row }) => status(row) === "conflict").length > 1 && <button type="button" disabled={busy} onClick={() => void run("conflicts")}>保留全部冲突草稿</button>}
      {!pending.length ? <button type="button" className="workbench-close-batch-primary" disabled={busy} onClick={() => proceed(done.current)}>确认关闭</button> : custom ? <>
        <button type="button" disabled={busy} onClick={() => { setChoices({}); setConfirmed(false); }}>重置选择</button>
        <button type="button" className="workbench-close-batch-primary" disabled={busy || firstSave.invalid || (!!discards.length && !confirmed)} onClick={() => void run("custom")}>按所选继续</button>
      </> : <>
        <button type="button" disabled={busy} onClick={() => proceed(done.current)}>逐项处理</button>
        <button type="button" disabled={busy || !hasSave} onClick={() => void run("save")}>保存可写文件</button>
        <button type="button" className="workbench-close-batch-primary" disabled={busy} onClick={() => void run("draft")}>全部保留草稿</button>
      </>}
    </div>
  </WorkspaceDialog>;
}
