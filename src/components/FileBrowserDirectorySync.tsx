import { useEffect, useMemo, useRef, useState } from "react";
import {
  opposite, removes, syncOperation,
  type Comparison, type DirectorySyncPort, type Pair, type Side, type SyncMode, type SyncTask,
} from "../lib/local-files/directory-sync";
import { recordMatchedPaths, reviewDirectories, syncPreview } from "../lib/local-files/directory-merge";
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
  const [choices, setChoices] = useState(new Map<string, Side>());
  const [conflictLimit, setConflictLimit] = useState(50);
  const [notice, setNotice] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const to = opposite(from);
  const both = mode === "both";
  const readOnly = !port.writable(directories[to].rootId) || (both && !port.writable(directories[from].rootId));
  const preview = useMemo(() => comparison && syncPreview(comparison, from, mode, choices), [comparison, from, mode, choices]);
  const tasks = preview?.tasks.filter(task => selected.has(task.name)) ?? [];
  const removals = tasks.filter(removes).length;
  const reset = () => {
    setComparison(undefined); setConfirmed(false); setError(""); setNotice("");
    setChoices(new Map()); setConflictLimit(50);
  };
  const scan = async () => {
    const abort = new AbortController();
    controller.current = abort;
    reset(); setScanning(true);
    try {
      const result = await reviewDirectories(port, directories, abort.signal, mode);
      if (abort.signal.aborted) return;
      setComparison(result);
      setSelected(new Set(syncPreview(result, from, mode).tasks.filter(task => !removes(task)).map(task => task.name)));
    } catch (cause) { if (!abort.signal.aborted) setError(String(cause)); }
    finally { if (!abort.signal.aborted) setScanning(false); }
  };
  const record = async () => {
    if (!comparison) return;
    const abort = new AbortController();
    controller.current = abort;
    setScanning(true); setNotice(""); setError("");
    try {
      const next = await recordMatchedPaths(port, directories, comparison, abort.signal);
      if (abort.signal.aborted) return;
      setComparison(next);
      setNotice("已记录两侧一致的路径，未修改文件。");
    } catch (cause) { if (!abort.signal.aborted) setError(String(cause)); }
    finally { if (!abort.signal.aborted) setScanning(false); }
  };
  const decide = (name: string, value: string) => {
    if (!comparison || !preview) return;
    const next = new Map(choices);
    if (value) next.set(name, value === "1" ? 1 : 0);
    else next.delete(name);
    const prior = new Map(preview.tasks.map(task => [task.name, task]));
    const approved = syncPreview(comparison, from, mode, next).tasks.filter(task => {
      const previous = prior.get(task.name);
      if (previous?.action === task.action && previous.from === task.from) return selected.has(task.name);
      return !removes(task);
    });
    setChoices(next);
    setSelected(new Set(approved.map(task => task.name)));
    setConfirmed(false);
  };
  const confirm = () => {
    if (!comparison) return;
    try { submit([syncOperation({ directories, from: both ? 0 : from, tasks, mode, fingerprint: comparison.fingerprint,
      ...(both ? { choices: [...choices], baselineRevision: comparison.baseline?.revision } : {}),
      ...(confirmed && removals ? { confirmRemovals: true } : {}) }, roots)]); }
    catch (cause) { setError(String(cause)); }
  };
  const change = (chosen: Set<string>) => { setSelected(chosen); setConfirmed(false); };
  return <section aria-label="目录同步">
    <div className="file-browser-comparison-controls">
      <label>同步方式 <select value={mode} disabled={scanning} onChange={event => {
        setMode(event.target.value as SyncMode); reset();
      }}><option value="update">单向更新</option><option value="mirror">单向镜像</option>{port.baselines && <option value="both">双向同步</option>}</select></label>
      {!both && <label>同步方向 <select value={from} disabled={scanning} onChange={event => {
        setFrom(event.target.value === "1" ? 1 : 0); reset();
      }}><option value="0">左侧 → 右侧</option><option value="1">右侧 → 左侧</option></select></label>}
      <button type="button" disabled={scanning || readOnly} onClick={() => void scan()}>扫描差异</button>
      {scanning && <button type="button" onClick={() => { controller.current?.abort(); setScanning(false); }}>取消扫描</button>}
    </div>
    <p className="local-operation-path">{both ? names.join(" ↔ ") : `${names[from]} → ${names[to]}`}</p>
    <p>递归比较完整目录，包含隐藏文件。按 SHA-256 核验，{both ? "双方改动需逐项决定" : mode === "mirror" ? "可另选移除目标独有项" : "保留目标独有项"}。跳过链接、特殊文件和 .git。每侧最多 10000 项、512 MiB，单文件最多 256 MiB。</p>
    {readOnly && <p role="alert">{both ? "双向同步需要两侧均可写。" : "目标目录为只读，请切换方向。"}</p>}
    {notice && <p role="status">{notice}</p>}
    {scanning && <p role="status">正在核对两侧目录和文件内容…</p>}
    {preview && !scanning && <>
      {comparison?.baseline && <p>{comparison.baseline.revision ? `本机已记录 ${comparison.baseline.entries.size} 条共同路径。` : "首次配对，单侧独有项将作为新增项。"}本机只保留最近 32 对目录的基线。</p>}
      <p role="status">待更新 {preview.tasks.filter(task => !removes(task)).length} 项 · 相同 {preview.same} 项 · 保留 {preview.retained} 项 · 跳过 {preview.issues.length} 项</p>
      {!!preview.issues.length && <details><summary>查看跳过的项目</summary><p>{preview.issues.join("、")}</p></details>}
      {!!preview.conflicts.length && <section aria-label="同步冲突">
        <strong>冲突与可能的改名（{preview.conflicts.length}）</strong>
        <p>未决定的项目会保留原状。按一侧删除时，仍需勾选并确认移除。</p>
        <ul className="file-browser-sync-items">{preview.conflicts.slice(0, conflictLimit).map(conflict =>
          <li key={conflict.name}><label className="file-browser-sync-choice">
            <span>{conflict.name}<small> · {conflict.reason}</small></span>
            <select aria-label={`处理冲突 ${conflict.name}`} value={choices.get(conflict.name) ?? ""}
              onChange={event => decide(conflict.name, event.target.value)}>
              <option value="">暂不处理</option>
              {conflict.choices.map(item => <option key={item.side} value={item.side}>{item.label}</option>)}
            </select>
          </label></li>)}</ul>
        {preview.conflicts.length > conflictLimit && <button type="button" onClick={() => setConflictLimit(conflictLimit + 50)}>再显示 50 项冲突</button>}
      </section>}
      <TaskGroup title="待更新项" items={preview.tasks.filter(task => !removes(task))} selected={selected} change={change} />
      {preview.tasks.some(removes) && <section aria-label="移除清单">
        <p>只移除勾选的项目，保存在目标下的 .cross-recovery-… 目录中。队列会列出恢复路径。</p>
        <TaskGroup title="待移除项" items={preview.tasks.filter(removes)} selected={selected} change={change} />
      </section>}
      <p>已选 {tasks.length} 项，含 {tasks.filter(task => task.action === "update").length} 个同名文件覆盖</p>
      {!!removals && <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />{both ? `确认移除左侧 ${tasks.filter(task => removes(task) && task.from === 1).length} 项、右侧 ${tasks.filter(task => removes(task) && task.from === 0).length} 项` : `确认从${to === 1 ? "右侧" : "左侧"}移除上述 ${removals} 项`}</label>}
    </>}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" onClick={back}>返回比较</button>
      {both && preview && !tasks.length && (preview.same > 0 || !!comparison?.baseline?.revision)
        ? <button type="button" onClick={() => void record()} disabled={scanning || readOnly}>只记录一致项</button>
        : <button type="button" disabled={!tasks.length || readOnly || scanning || (!!removals && !confirmed) || tasks.length > 2000} onClick={confirm}>{both ? "确认双向同步并入队" : mode === "mirror" ? "确认镜像并入队" : "确认更新并入队"}</button>}</footer>
    {tasks.length > 2000 && <p role="alert">每批最多 2000 项，请缩小选择范围。</p>}
  </section>;
}
