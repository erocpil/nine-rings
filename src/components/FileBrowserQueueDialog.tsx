import { FileBrowserConflict } from "./FileBrowserConflict";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "../hooks/useDialogFocus";
import { useTransientMessage } from "../hooks/useTransientMessage";
import { browserJobSettled, browserItemsNeedingAttention, browserItemLabels, browserJobLabels, browserOperationTitle, browserQueueReport, retryBrowserItems, type BrowserJob, type BrowserOperationQueueCore } from "../lib/local-files/browser-queue-core";
import { operationTarget } from "../lib/local-files/browser-operation-contract";
import { copyToClipboard } from "../lib/clipboard";
import { ToolbarIcon } from "./ToolbarIcon";
import { FileBrowserQueueHistory } from "./FileBrowserQueueHistory";

const QueueJob = memo(function QueueJob({ job, queue, onError }: { job: BrowserJob; queue: BrowserOperationQueueCore; onError: (value: string) => void }) {
  const [expanded, setExpanded] = useState(true), [limit, setLimit] = useState(100);
  const [attentionOnly, setAttentionOnly] = useState(false);
  const uncertain = job.items.filter(item => item.status === "uncertain").length;
  const failures = job.items.filter(item => item.status === "failed").length;
  const retry = retryBrowserItems(job);
  const [now, setNow] = useState(Date.now);
  const settled = browserJobSettled(job);
  const attention = settled ? browserItemsNeedingAttention(job) : [];
  const canFilter = attention.length > 0 && attention.length < job.items.length;
  const shown = attentionOnly && canFilter ? attention : job.items;
  useEffect(() => {
    if (settled || !job.startedAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [settled, job.startedAt]);
  const transfer = job.progress.transfer;
  const canStopTransfer = job.operation.kind === "copy" || job.operation.kind === "move";
  const elapsed = job.startedAt ? Math.max(0, (job.endedAt ?? now) - job.startedAt) / 1000 : 0;
  return <article className="file-browser-job" aria-label={`任务 ${job.id}`}>
    <header><button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? "▾" : "▸"} #{job.id} {browserOperationTitle(job.operation)}</button><span>{browserJobLabels[job.status]}</span></header>
    <p className="local-operation-path">{job.operation.sync?.mode === "both" ? "左侧：" : "来源："}{[job.operation.rootName, job.operation.parent].filter(Boolean).join("/")}{["copy", "move"].includes(job.operation.kind) ? ` ${job.operation.sync?.mode === "both" ? "↔ 右侧：" : "→ "}${operationTarget(job.operation)}` : ""}</p>
    <div role="status"><progress max={job.progress.total} value={job.progress.completed + job.progress.skipped} /><p>{browserJobLabels[job.status]}：成功 {job.progress.completed} 项，跳过 {job.progress.skipped} 项{failures ? `，预检失败 ${failures} 项` : ""}{uncertain ? `，需核对 ${uncertain} 项` : ""} · {job.progress.completed + job.progress.skipped} / {job.progress.total} 项{job.startedAt ? ` · 已用时 ${elapsed.toFixed(1)}s` : ""}</p>{!browserJobSettled(job) && <p>{job.progress.current || "等待前面的任务完成"}</p>}</div>
    {job.progress.verification && <p>{job.progress.verification}</p>}
    {job.progress.transfer && <div className="file-browser-transfer-progress" aria-label="传输进度">
      <p title={job.progress.transfer.current}>当前路径：{job.progress.transfer.current}</p>
      {!settled && transfer?.phase === "copying" && transfer.currentBytes !== undefined && transfer.currentSize !== undefined && transfer.currentSize > 0 && (
        <div className="file-browser-current-transfer">
          <progress aria-label="当前文件复制进度" value={transfer.currentBytes} max={transfer.currentSize} />
          <span>{Math.floor(transfer.currentBytes / transfer.currentSize * 100)}% · {(transfer.currentBytes / 1048576).toFixed(2)} / {(transfer.currentSize / 1048576).toFixed(2)} MiB</span>
        </div>
      )}
      {(job.progress.transfer.processedFiles > 0 || job.progress.transfer.phase === "copying") && <p>本项复制统计：{job.progress.transfer.processedFiles} 个文件 · {(job.progress.transfer.processedBytes / 1024 / 1024).toFixed(2)} MiB
        {job.progress.transfer.processedBytes > 0 && job.progress.transfer.elapsedMs > 0 && ` · 平均 ${(job.progress.transfer.processedBytes / 1024 / 1024 / (job.progress.transfer.elapsedMs / 1000)).toFixed(2)} MiB/s`}</p>}
      {!settled && <p>{job.progress.transfer.phase === "copying" ? job.operation.reviewed || job.operation.sync ? "已传输的字节仍需核验，确认后才写入目标。" : "完成文件复制及校验后计入字节；最终写入结果仍待确认。" : "正在确认写入结果…"}</p>}
    </div>}
    {job.stopRequested && !settled && <p className="file-browser-job-warning" role="status">已请求停止，正在等待当前项目确认结果；后续项目不会执行。</p>}
    {job.error && <p className="file-browser-job-error">{job.error}</p>}
    {uncertain > 0 && <p className="file-browser-job-warning">部分项目可能已写入磁盘，须先核对来源和目标；需核对项不参与重试。</p>}
    {job.conflict !== undefined && <FileBrowserConflict key={`${job.progress.current}:${job.conflict}`} job={job} queue={queue} />}
    {expanded && <>{canFilter && <button type="button" aria-pressed={attentionOnly} onClick={() => { setAttentionOnly(value => !value); setLimit(100); }}>只看需处理项（{attention.length}）</button>}
      <ol className="file-browser-job-items">{shown.slice(0, limit).map((item, index) => <li key={item.node || index} data-state={item.status}><span>{browserItemLabels[item.status]}</span><span title={item.node || item.targetName}>{item.syncLabel && <small>{item.syncLabel} </small>}{item.node || item.targetName}{item.node && item.node.split("/").pop() !== item.targetName ? ` → ${item.targetName}` : ""}{item.error && <small>{item.error}</small>}{item.backupPath && <small className="local-operation-path">原目标备份：{item.backupPath}</small>}</span></li>)}</ol>{shown.length > limit && <button type="button" onClick={() => setLimit(value => value + 100)}>再显示 100 项（共 {shown.length} 项）</button>}</>}
    {!browserJobSettled(job) ? <button type="button" disabled={job.stopRequested} onClick={() => queue.stop(job.id)}>{job.stopRequested ? "等待当前项结束…" : canStopTransfer ? "停止传输" : "停止后续项"}</button> : job.retryId !== undefined ? <p>未完成项已加入任务 #{job.retryId}</p> : retry.length > 0 && <button type="button" onClick={() => { try { queue.retry(job.id); } catch (error) { onError(String(error)); } }}>重试未完成项（{retry.length}）</button>}
  </article>;
});
export function FileBrowserQueueDialog({ queue, onClose, showHistory = true }: { queue: BrowserOperationQueueCore; onClose: () => void; showHistory?: boolean }) {
  const jobs = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  const dialog = useRef<HTMLDialogElement>(null), close = useRef<HTMLButtonElement>(null);
  const { message, showMessage } = useTransientMessage();
  useLayoutEffect(() => { const element = dialog.current!; element.showModal(); return () => element.close(); }, []);
  useDialogFocus(dialog, true, close, undefined, true);
  const reportError = useCallback((value: string) => showMessage(value, "error"), [showMessage]);
  const busy = jobs.some(job => !browserJobSettled(job));
  return createPortal(<dialog ref={dialog} className="plugin-parameter-dialog local-file-operation-dialog file-browser-operation-dialog file-browser-queue-dialog" aria-label="文件操作队列" onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><strong>文件操作队列</strong><button ref={close} type="button" className="btn-icon" aria-label="收起操作队列" onClick={onClose}><ToolbarIcon name="close" /></button></header>
    <p>按确认顺序逐项执行。收起后继续。停止传输会尝试中止尚未发布的副本，已写入的项目保留。成功和跳过项不会重复执行。</p>
    {queue.historyIssue() && <p role="alert" className="file-browser-job-warning">{queue.historyIssue()}</p>}
    {showHistory && <FileBrowserQueueHistory current={queue.historyKey()} prefix={queue.historyPrefix()} onError={reportError} />}
    {queue.isPaused() && <p className="file-browser-job-warning">队列因失败暂停。请先核对结果，再继续其余已确认任务。<button type="button" onClick={() => queue.resume()}>继续排队任务</button></p>}
    <div className="file-browser-queue-jobs">{jobs.length ? jobs.map(job => <QueueJob key={job.id} job={job} queue={queue} onError={reportError} />) : <p>当前没有操作记录。</p>}</div>
    {message && <p role="status">{message}</p>}
    <footer><button type="button" disabled={!jobs.length} onClick={() => { void copyToClipboard(browserQueueReport(jobs), { reportFailure: true }).then(() => showMessage("已复制操作结果")).catch(error => showMessage(String(error), "error")); }}>复制结果</button><button type="button" disabled={!jobs.some(browserJobSettled)} onClick={() => queue.clearFinished()}>清除已结束</button>{busy && <button type="button" onClick={() => queue.stopAll()}>停止全部</button>}<button type="button" onClick={onClose}>{busy ? "收起" : "关闭"}</button></footer>
  </dialog>, document.body);
}
