import { useEffect, useRef, useState } from "react";
import { opposite, planUpdate, scanDirectories, syncOperation, type Comparison, type DirectorySyncPort, type Pair, type Side } from "../lib/local-files/directory-sync";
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

const actionLabel = { mkdir: "新建目录", create: "新增文件", update: "更新内容" };

export function FileBrowserDirectorySync({ directories, names, roots, port, submit, back }: SyncProps) {
  const [from, setFrom] = useState<Side>(port.writable(directories[1].rootId) ? 0 : 1);
  const [comparison, setComparison] = useState<Comparison>();
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(100);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const to = opposite(from);
  const preview = comparison && planUpdate(comparison, from);
  const tasks = preview?.tasks.filter(task => selected.has(task.name)) ?? [];
  const scan = async () => {
    const abort = new AbortController();
    controller.current = abort;
    setError(""); setComparison(undefined); setLimit(100); setScanning(true);
    try {
      const result = await scanDirectories(port, directories, abort.signal);
      if (abort.signal.aborted) return;
      setComparison(result);
      setSelected(new Set(planUpdate(result, from).tasks.map(task => task.name)));
    } catch (cause) { if (!abort.signal.aborted) setError(String(cause)); }
    finally { if (!abort.signal.aborted) setScanning(false); }
  };
  const toggle = (name: string, include: boolean) => {
    const chosen = new Set(selected);
    for (const task of preview!.tasks) {
      if (include && (task.name === name || name.startsWith(task.name + "/"))) chosen.add(task.name);
      if (!include && (task.name === name || task.name.startsWith(name + "/"))) chosen.delete(task.name);
    }
    setSelected(chosen);
  };
  const confirm = () => {
    if (!comparison) return;
    try { submit([syncOperation({ directories, from, tasks, fingerprint: comparison.fingerprint }, roots)]); }
    catch (cause) { setError(String(cause)); }
  };
  return <section aria-label="目录同步">
    <div className="file-browser-comparison-controls">
      <strong>单向更新</strong>
      <label>同步方向 <select value={from} disabled={scanning} onChange={event => {
        setFrom(event.target.value === "1" ? 1 : 0); setComparison(undefined); setError("");
      }}><option value="0">左侧 → 右侧</option><option value="1">右侧 → 左侧</option></select></label>
      <button type="button" disabled={scanning || !port.writable(directories[to].rootId)} onClick={() => void scan()}>扫描差异</button>
      {scanning && <button type="button" onClick={() => { controller.current?.abort(); setScanning(false); }}>取消扫描</button>}
    </div>
    <p className="local-operation-path">{names[from]} → {names[to]}</p>
    <p>递归比较完整目录，包含隐藏文件。按 SHA-256 核验，新增或更新内容，保留目标独有项。跳过链接、特殊文件和 .git。每侧最多 10000 项、512 MiB，单文件最多 256 MiB。</p>
    {!port.writable(directories[to].rootId) && <p role="alert">目标目录为只读，请切换方向。</p>}
    {scanning && <p role="status">正在核对两侧目录和文件内容…</p>}
    {preview && <>
      <p role="status">待更新 {preview.tasks.length} 项 · 相同 {preview.same} 项 · 保留 {preview.retained} 项 · 跳过 {preview.issues.length} 项</p>
      {!!preview.issues.length && <details><summary>查看跳过的项目</summary><p>{preview.issues.join("、")}</p></details>}
      {!!preview.tasks.length && <div className="file-browser-comparison-controls">
        <label><input type="checkbox" checked={selected.size === preview.tasks.length} onChange={event => setSelected(new Set(event.target.checked ? preview.tasks.map(item => item.name) : []))} />全选待更新项</label>
        <span>已选 {tasks.length} 项，含 {tasks.filter(task => task.action === "update").length} 个同名文件覆盖</span>
      </div>}
      <ul className="file-browser-sync-items">{preview.tasks.slice(0, limit).map(item => <li key={item.name}>
        <label><input type="checkbox" checked={selected.has(item.name)} onChange={event => toggle(item.name, event.target.checked)} />
          <span>{item.name}</span><small>{actionLabel[item.action]}</small>
        </label></li>)}</ul>
      {limit < preview.tasks.length && <button type="button" onClick={() => setLimit(limit + 100)}>再显示 100 项</button>}
    </>}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" onClick={back}>返回比较</button><button type="button" disabled={!tasks.length || scanning} onClick={confirm}>确认更新并入队</button></footer>
  </section>;
}
