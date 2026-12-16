import { useEffect, useMemo, useRef, useState } from "react";
import {
  opposite, planUpdate, removes, scanDirectories, syncOperation,
  type Comparison, type DirectorySyncPort, type Pair, type Side, type SyncMode, type SyncTask,
} from "../lib/local-files/directory-sync";
import type { BrowserDirectory } from "../lib/local-files/browser-compare";
import type { BrowserOperation } from "../lib/local-files/browser-operation-contract";

interface SyncProps {
  directories: Pair<BrowserDirectory>;
  names: Pair<string>;
  roots: Pair<string>;
  port: DirectorySyncPort;
  submit: (operations: readonly BrowserOperation[]) => void;
  back: () => void;
}

const actionLabel = { mkdir: "新建目录", create: "新增文件", update: "更新内容", remove: "移除文件", rmdir: "移除空目录" };

function TaskGroup({ title, items, selected, change }: {
  title: string; items: SyncTask[]; selected: Set<string>; change: (value: Set<string>) => void;
}) {
  const [limit, setLimit] = useState(100);
  if (!items.length) return null;
  const toggle = (item: SyncTask | null, include: boolean) => {
    const chosen = new Set(selected);
    for (const task of items) {
      // For copies select parents before children. For removals it's the reverse.
      const children = item && removes(item) === include;
      if (!item || item.name === task.name || (children ? task.name.startsWith(item.name + "/") : item.name.startsWith(task.name + "/"))) {
        if (include) chosen.add(task.name);
        else chosen.delete(task.name);
      }
    }
    change(chosen);
  };
  return <>
    <div className="file-browser-comparison-controls">
      <label><input type="checkbox" checked={items.every(item => selected.has(item.name))} onChange={event => toggle(null, event.target.checked)} />全选{title}（{items.length}）</label>
    </div>
    <ul className="file-browser-sync-items" aria-label={title}>{items.slice(0, limit).map(item => <li key={item.name}>
      <label><input type="checkbox" checked={selected.has(item.name)} onChange={event => toggle(item, event.target.checked)} />
        <span>{item.name}</span><small>{actionLabel[item.action]} · {item.from === 0 ? "右侧" : "左侧"}</small>
      </label></li>)}</ul>
    {limit < items.length && <button type="button" onClick={() => setLimit(limit + 100)}>再显示 100 项</button>}
  </>;
}

export function FileBrowserDirectorySync({ directories, names, roots, port, submit, back }: SyncProps) {
  const [from, setFrom] = useState<Side>(port.writable(directories[1].rootId) ? 0 : 1);
  const [mode, setMode] = useState<SyncMode>("update");
  const [comparison, setComparison] = useState<Comparison>();
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const to = opposite(from);
  const preview = useMemo(() => comparison && planUpdate(comparison, from, mode), [comparison, from, mode]);
  const tasks = preview?.tasks.filter(task => selected.has(task.name)) ?? [];
  const removals = tasks.filter(removes).length;
  const reset = () => { setComparison(undefined); setConfirmed(false); setError(""); };
  const scan = async () => {
    const abort = new AbortController();
    controller.current = abort;
    reset(); setScanning(true);
    try {
      const result = await scanDirectories(port, directories, abort.signal);
      if (abort.signal.aborted) return;
      setComparison(result);
      setSelected(new Set(planUpdate(result, from, mode).tasks.filter(task => !removes(task)).map(task => task.name)));
    } catch (cause) { if (!abort.signal.aborted) setError(String(cause)); }
    finally { if (!abort.signal.aborted) setScanning(false); }
  };
  const confirm = () => {
    if (!comparison) return;
    try { submit([syncOperation({ directories, from, tasks, mode, fingerprint: comparison.fingerprint,
      ...(confirmed && removals ? { confirmRemovals: true } : {}) }, roots)]); }
    catch (cause) { setError(String(cause)); }
  };
  const change = (chosen: Set<string>) => { setSelected(chosen); setConfirmed(false); };
  return <section aria-label="目录同步">
    <div className="file-browser-comparison-controls">
      <label>同步方式 <select value={mode} disabled={scanning} onChange={event => {
        setMode(event.target.value === "mirror" ? "mirror" : "update"); reset();
      }}><option value="update">单向更新</option><option value="mirror">单向镜像</option></select></label>
      <label>同步方向 <select value={from} disabled={scanning} onChange={event => {
        setFrom(event.target.value === "1" ? 1 : 0); reset();
      }}><option value="0">左侧 → 右侧</option><option value="1">右侧 → 左侧</option></select></label>
      <button type="button" disabled={scanning || !port.writable(directories[to].rootId)} onClick={() => void scan()}>扫描差异</button>
      {scanning && <button type="button" onClick={() => { controller.current?.abort(); setScanning(false); }}>取消扫描</button>}
    </div>
    <p className="local-operation-path">{names[from]} → {names[to]}</p>
    <p>递归比较完整目录，包含隐藏文件。按 SHA-256 核验，{mode === "mirror" ? "可另选移除目标独有项" : "保留目标独有项"}。跳过链接、特殊文件和 .git。每侧最多 10000 项、512 MiB，单文件最多 256 MiB。</p>
    {!port.writable(directories[to].rootId) && <p role="alert">目标目录为只读，请切换方向。</p>}
    {scanning && <p role="status">正在核对两侧目录和文件内容…</p>}
    {preview && <>
      <p role="status">待更新 {preview.tasks.filter(task => !removes(task)).length} 项 · 相同 {preview.same} 项 · 保留 {preview.retained} 项 · 跳过 {preview.issues.length} 项</p>
      {!!preview.issues.length && <details><summary>查看跳过的项目</summary><p>{preview.issues.join("、")}</p></details>}
      <TaskGroup title="待更新项" items={preview.tasks.filter(task => !removes(task))} selected={selected} change={change} />
      {preview.tasks.some(removes) && <section aria-label="移除清单">
        <p>只移除勾选的项目，保存在目标下的 .cross-recovery-… 目录中。队列会列出恢复路径。</p>
        <TaskGroup title="待移除项" items={preview.tasks.filter(removes)} selected={selected} change={change} />
      </section>}
      <p>已选 {tasks.length} 项，含 {tasks.filter(task => task.action === "update").length} 个同名文件覆盖</p>
      {!!removals && <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />确认从{to === 1 ? "右侧" : "左侧"}移除上述 {removals} 项</label>}
    </>}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" onClick={back}>返回比较</button><button type="button" disabled={!tasks.length || scanning || (!!removals && !confirmed) || tasks.length > 2000} onClick={confirm}>{mode === "mirror" ? "确认镜像并入队" : "确认更新并入队"}</button></footer>
    {tasks.length > 2000 && <p role="alert">每批最多 2000 项，请缩小选择范围。</p>}
  </section>;
}
