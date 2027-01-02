import { operationTarget, type BrowserOperation, type BrowserProgress, type BrowserItemResult, type ConflictDecision, type BrowserOperationRunner, type BrowserConflictPaths } from "./browser-operation-contract";

export interface BrowserQueueHost {
  assertActive(): void;
  execute: BrowserOperationRunner;
  /** Opt-in recovery for hosts whose open documents wait on this queue.
   * A definite pre-write rejection with nothing queued behind it does not
   * pause, and an explicit retry runs at once when no other job is pending. */
  readonly releaseIdlePause?: boolean;
}
/** A best-effort result sink: report storage failures through issue, never throw
 * into the queue or reconstitute executable jobs from persisted results. */
export interface BrowserQueuePersistence {
  readonly key: string;
  readonly prefix?: string;
  readonly issue: string;
  capture(jobs: readonly BrowserJob[]): void;
  dispose(): void;
}

export const browserOperationTitles = { copy: "复制到另一栏", move: "移动到另一栏", rename: "重命名", "batch-rename": "批量重命名", file: "新建文件", directory: "新建文件夹", trash: "移入系统回收站" } as const;
export const browserOperationTitle = (operation: BrowserOperation) =>
  operation.sync ? operation.sync.mode === "both" ? "双向同步" : "目录同步" : operation.pickedDirectory && operation.kind === "copy" ? "复制到目录"
    : operation.pickedDirectory && operation.kind === "move" ? "移动到目录" : browserOperationTitles[operation.kind];
export interface BrowserJob {
  readonly id: number; readonly operation: BrowserOperation; readonly name: string;
  readonly status: "queued" | "running" | "waiting" | "completed" | "stopped" | "failed";
  readonly progress: BrowserProgress; readonly items: readonly BrowserItemResult[];
  readonly queuedAt: number; readonly startedAt?: number; readonly endedAt?: number;
  readonly error?: string; readonly conflict?: string; readonly conflictPaths?: BrowserConflictPaths;
  readonly retryId?: number;
  readonly stopRequested?: boolean;
}
export const browserJobSettled = (job: BrowserJob) => ["completed", "stopped", "failed"].includes(job.status);
export const browserJobLabels = { queued: "排队中", running: "执行中", waiting: "等待决定", completed: "已完成", stopped: "已停止", failed: "执行失败" } as const;
export const browserItemLabels = { pending: "未执行", checking: "预检中", running: "执行中", completed: "成功", skipped: "跳过", failed: "预检失败", uncertain: "需核对" } as const;

export function browserItemsNeedingAttention(job: BrowserJob) {
  return job.items.filter(item => item.status !== "completed" && item.status !== "skipped");
}

export function retryBrowserItems(job: BrowserJob) {
  if (job.operation.sync) return []; // A fresh scan and a new decision are required.
  return job.items.filter(item => ["pending", "checking", "failed"].includes(item.status));
}
/** Session-only queue. Never replays disk writes on reload or plugin activation. */
export class BrowserOperationQueueCore {
  private jobs: readonly BrowserJob[] = Object.freeze([]);
  private listeners = new Set<() => void>();
  private sequence = 0;
  private draining = false;
  private disposed = false;
  private paused = false;
  isPaused = () => this.paused;
  private current: { id: number; controller: AbortController; decide?: (value: ConflictDecision) => void } | null = null;
  constructor(private host: BrowserQueueHost, private history?: BrowserQueuePersistence) {}
  historyKey = () => this.history?.key;
  historyPrefix = () => this.history?.prefix;
  historyIssue = () => this.history?.issue ?? "";
  getSnapshot = () => this.jobs;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(jobs: readonly BrowserJob[]) {
    this.jobs = Object.freeze([...jobs]);
    this.history?.capture(this.jobs);
    for (const listener of this.listeners) { try { listener(); } catch { /* isolate UI observers */ } }
  }
  private update(id: number, patch: Partial<BrowserJob>) { this.publish(this.jobs.map(job => job.id === id ? Object.freeze({ ...job, ...patch }) : job)); }
  enqueue(operation: BrowserOperation, name: string) {
    return this.enqueueBatch([{ operation, name }])[0];
  }
  enqueueBatch(requests: readonly { operation: BrowserOperation; name: string }[]) {
    if (this.disposed) throw new Error("操作队列已关闭");
    this.host.assertActive();
    if (!requests.length) return [];
    const counts = requests.map(({ operation }) => operation.nodes.length || 1);
    if (counts.some(count => count > 2000)) throw new Error("单个任务最多 2000 项");
    const added = counts.reduce((sum, count) => sum + count, 0);
    const jobs = [...this.jobs];
    while (jobs.length + requests.length > 20 || jobs.reduce((sum, job) => sum + job.items.length, added) > 4000) {
      const at = jobs.findIndex(browserJobSettled);
      if (at < 0) throw new Error(requests.length === 1 ? "操作队列已满，请等待或停止部分任务后重试" : "操作队列容量不足，请缩小计划或等待现有任务完成");
      jobs.splice(at, 1);
    }
    const queued = requests.map(({ operation, name }, index): BrowserJob => {
      const nodes = [...operation.nodes]; Object.freeze(nodes);
      const snapshot: BrowserOperation = Object.freeze({ ...operation, nodes, ...(operation.sync ? { sync: structuredClone(operation.sync) } : {}), ...(operation.reviewed ? { reviewed: structuredClone(operation.reviewed) } : {}), ...(operation.names ? { names: Object.freeze({ ...operation.names }) } : {}) });
      const items = (snapshot.nodes.length ? snapshot.nodes : [""]).map(node => Object.freeze({ node, targetName: snapshot.names?.[node] ?? (["file", "directory", "rename"].includes(snapshot.kind) ? name.trim() : node.split("/").pop()!), status: "pending" as const }));
      return Object.freeze({ id: ++this.sequence, operation: snapshot, name, status: "queued", progress: { completed: 0, skipped: 0, total: counts[index], current: "" }, items: Object.freeze(items), queuedAt: Date.now() });
    });
    this.publish([...jobs, ...queued]);
    void this.drain();
    return queued.map(job => job.id);
  }
  retry(id: number) {
    const job = this.jobs.find(value => value.id === id);
    if (!job || !browserJobSettled(job)) throw new Error("任务尚未结束");
    if (job.retryId !== undefined) throw new Error("未完成项已加入重试任务，请查看对应任务结果");
    const items = retryBrowserItems(job);
    if (!items.length) throw new Error("没有可重试的未完成项；需核对项不能直接重试");
    const idle = this.jobs.every(browserJobSettled);
    const retryId = this.enqueue({ ...job.operation, nodes: job.operation.nodes.length ? items.map(item => item.node) : [], ...(job.operation.kind === "batch-rename" ? { names: Object.fromEntries(items.map(item => [item.node, item.targetName])) } : {}) }, job.name);
    this.update(id, { retryId });
    if (this.host.releaseIdlePause && this.paused && idle) this.resume();
    return retryId;
  }
  stop(id: number) {
    const job = this.jobs.find(value => value.id === id);
    if (!job || browserJobSettled(job)) return;
    if (this.current?.id === id) {
      this.current.controller.abort(); this.current.decide?.({ action: "stop" }); this.current.decide = undefined;
      this.update(id, { conflict: undefined, conflictPaths: undefined, status: "running", stopRequested: true });
    } else this.update(id, { status: "stopped", endedAt: Date.now() });
  }
  stopAll() { for (const job of this.jobs) this.stop(job.id); }
  resume() { if (this.disposed) return; this.paused = false; this.publish(this.jobs); void this.drain(); }
  decide(id: number, value: ConflictDecision) {
    if (this.current?.id !== id || !this.current.decide) return;
    const resolve = this.current.decide; this.current.decide = undefined;
    this.update(id, { conflict: undefined, conflictPaths: undefined, status: "running" }); resolve(value);
  }
  clearFinished() { this.publish(this.jobs.filter(job => !browserJobSettled(job))); }
  dispose() { if (this.disposed) return; this.disposed = true; this.stopAll(); this.history?.dispose(); this.listeners.clear(); }
  private async drain() {
    if (this.draining || this.disposed || this.paused) return;
    this.draining = true;
    try {
      for (;;) {
        const job = this.jobs.find(value => value.status === "queued");
        if (!job || this.disposed || this.paused) return;
        const controller = new AbortController();
        this.current = { id: job.id, controller };
        this.update(job.id, { status: "running", startedAt: Date.now() });
        try {
          const result = await this.host.execute(job.operation, job.name, controller.signal,
            progress => this.update(job.id, { progress }),
            (conflict, conflictPaths) => {
              if (job.operation.kind === "rename" && job.operation.inlineRename) return Promise.resolve({ action: "skip" });
              return new Promise(resolve => {
                if (controller.signal.aborted || this.disposed) { resolve({ action: "stop" }); return; }
                this.current!.decide = resolve; this.update(job.id, { status: "waiting", conflict, conflictPaths });
              });
            },
            item => {
              const current = this.jobs.find(value => value.id === job.id);
              if (current) this.update(job.id, { items: Object.freeze(current.items.map(value => value.node === item.node ? Object.freeze(item) : value)) });
            });
          this.update(job.id, { progress: result, status: result.cancelled ? "stopped" : "completed", endedAt: Date.now(), conflict: undefined, conflictPaths: undefined });
        } catch (error) {
          const items = this.jobs.find(value => value.id === job.id)?.items;
          const rejectedBeforeWrite = job.operation.kind === "rename" && job.operation.inlineRename && items?.every(item => item.status === "failed");
          // Protection refusals wrote nothing. Holding an otherwise idle queue
          // would strand the next confirmed job after the user frees the path.
          const refusedAlone = this.host.releaseIdlePause && !job.operation.sync && /^(?:Error: )?(?:PATH_(?:IN_USE|BUSY)|READ_ONLY):/.test(String(error))
            && items?.some(item => item.status === "failed") && !this.jobs.some(value => value.status === "queued");
          if ((!controller.signal.aborted && !rejectedBeforeWrite && !refusedAlone) || items?.some(item => item.status === "uncertain")) this.paused = true;
          this.update(job.id, { status: controller.signal.aborted ? "stopped" : "failed", error: String(error), endedAt: Date.now(), conflict: undefined, conflictPaths: undefined });
        } finally { this.current = null; }
      }
    } finally { this.draining = false; }
  }
}

export function browserQueueReport(jobs: readonly BrowserJob[]) {
  return jobs.map(job => [
    `#${job.id} ${browserOperationTitle(job.operation)} · ${browserJobLabels[job.status]}`,
    `${job.operation.sync?.mode === "both" ? "左侧" : "来源"}：${[job.operation.rootName, job.operation.parent].filter(Boolean).join("/")}`,
    ...(["copy", "move"].includes(job.operation.kind) ? [`${job.operation.sync?.mode === "both" ? "右侧" : "目标"}：${operationTarget(job.operation)}`] : []),
    ...job.items.map(item => `${browserItemLabels[item.status]}\t${item.syncLabel ? item.syncLabel + " " : ""}${item.node || item.targetName} → ${item.targetName}${item.backupPath ? `\t恢复路径：${item.backupPath}` : ""}${item.error ? `\t${item.error}` : ""}`),
    ...(job.progress.verification ? [job.progress.verification] : []),
    ...(job.error ? [job.error] : []),
  ].join("\n")).join("\n\n");
}

