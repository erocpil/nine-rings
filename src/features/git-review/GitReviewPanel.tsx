import { useCallback, useEffect, useRef, useState } from "react";
import { TextDiffView } from "../../components/TextDiffView";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { gitBranch, worktreeNode, type GitChange, type GitCommit, type GitDiffKind, type GitHistory, type GitLocation, type GitRepository, type GitReviewPort, type GitReviewView } from "./model";
import { useGitQuery } from "./useGitQuery";
import "./git-review.css";

type DiffSelection = { mode: GitDiffKind; change: GitChange; oid?: string };
const groups = [
  { label: "冲突", mode: "working", includes: (change: GitChange) => change.conflict },
  { label: "已暂存", mode: "staged", includes: (change: GitChange) => !change.conflict && change.index !== "." },
  { label: "未暂存", mode: "working", includes: (change: GitChange) => !change.conflict && change.working !== "." && change.working !== "?" },
  { label: "未跟踪", mode: "untracked", includes: (change: GitChange) => change.working === "?" },
] as const;
const labels: Record<GitDiffKind, string> = { staged: "HEAD ↔ 暂存区", working: "暂存区 ↔ 磁盘", untracked: "未跟踪文件", commit: "父提交 ↔ 此提交" };
const FILE_PAGE_SIZE = 120;

function changedName(change: GitChange) {
  return change.oldPath ? `${change.oldPath} → ${change.path}` : change.path;
}

function QueryFeedback({ result, label }: { result: { error?: string } | undefined; label: string }) {
  if (!result) return <p role="status">正在读取{label}…</p>;
  return result.error ? <p role="alert">{result.error}</p> : null;
}

function GitDiffView({ port, location, repository, selection, revision, openFile }: {
  port: GitReviewPort; location: GitLocation; repository: GitRepository; selection: DiffSelection; revision: number;
  openFile: (location: GitLocation) => Promise<void>;
}) {
  const { mode, change, oid } = selection;
  const load = useCallback(() => port.diff(location, repository, mode, change, oid), [port, location, repository, mode, change, oid]);
  const result = useGitQuery(load);
  const [error, setError] = useState("");
  const patch = result?.value?.patch;
  const text = result?.value?.text;
  const patchLines = patch?.split(/(?<=\n)/);
  const workingFileExists = change.working !== "D" && (change.index !== "D" || change.working !== ".");
  return <section className="git-review-diff" aria-label="Git 差异" data-revision={revision}>
    <header>
      <strong>{changedName(change)}</strong>
      <span>{change.conflict ? "冲突差异" : labels[mode]}</span>
      {change.addressable && (mode === "commit" || workingFileExists) && <button type="button" className="btn-icon" onClick={() => {
        setError("");
        void openFile({ rootId: location.rootId, node: worktreeNode(repository, change.path) }).catch(cause => setError(String(cause)));
      }}>打开工作树文件</button>}
    </header>
    {error && <p role="alert">{error}</p>}
    <QueryFeedback result={result} label="差异" />
    {mode === "untracked" && typeof text === "string" && (text.split("\n", 4001).length > 4000
      ? <pre className="git-review-patch" tabIndex={0} aria-label="未跟踪文件内容">{text}</pre>
      : <TextDiffView left="" right={text} leftLabel="空内容" rightLabel="磁盘" />)}
    {mode === "untracked" && text === null && <p>此未跟踪文件无法以 UTF-8 文本显示。</p>}
    {mode !== "untracked" && patch === "" && <p>没有可显示的 Git 差异。</p>}
    {patch && <pre className="git-review-patch" tabIndex={0} aria-label="Git 补丁">{patchLines && patchLines.length <= 4000 ? patchLines.map((line, index) =>
      <span key={index} data-patch-kind={line.startsWith("@@") ? "range" : line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : undefined}>{line}</span>,
    ) : patch}</pre>}
  </section>;
}

function GitChanges({ port, location, repository, revision, focusDiff, openFile }: {
  port: GitReviewPort; location: GitLocation; repository: GitRepository; revision: number; focusDiff: boolean;
  openFile: (location: GitLocation) => Promise<void>;
}) {
  const load = useCallback(() => port.status(location, repository, true, revision > 0), [port, location, repository, revision]);
  const result = useGitQuery(load, revision);
  const [scoped, setScoped] = useState(Boolean(repository.scopePath));
  const [selected, setSelected] = useState<DiffSelection>();
  const [limits, setLimits] = useState<Partial<Record<string, number>>>({});
  const changes = result?.value?.changes;
  const visible = changes?.filter(change => !scoped || !repository.scopePath ||
    [change.path, change.oldPath].some(path => path === repository.scopePath || path?.startsWith(`${repository.scopePath}/`)));
  const focused = focusDiff && !repository.directory ? changes?.find(change => change.path === repository.scopePath || change.oldPath === repository.scopePath) : undefined;
  const preferred = focused && groups.find(group => group.includes(focused) && group.label !== "已暂存")
    || (focused && groups.find(group => group.includes(focused)));
  const matching = selected && visible?.find(change => change.path === selected.change.path && change.oldPath === selected.change.oldPath
    && groups.some(group => group.mode === selected.mode && group.includes(change)));
  const selection = matching && selected ? { ...selected, change: matching }
    : focused && preferred && focused.addressable ? { change: focused, mode: preferred.mode } : undefined;
  return <>
    <div className="git-review-reviewbar">
      {repository.scopePath && <label><input type="checkbox" checked={scoped} onChange={event => { setSelected(undefined); setScoped(event.target.checked); }} />仅看 {repository.scopePath}</label>}
      {result?.value && <span>{gitBranch(result.value)}{result.value.upstream && ` · ${result.value.upstream} ↑${result.value.ahead} ↓${result.value.behind}`}</span>}
    </div>
    <QueryFeedback result={result} label="仓库变更" />
    {visible && !visible.length && <p>{scoped ? "当前路径没有磁盘变更。" : "工作树干净。"}</p>}
    {visible && visible.length > 0 && <div className="git-review-columns">
      <div className="git-review-list" aria-label="变更文件">
        {groups.map(group => {
          const items = visible.filter(group.includes);
          const limit = limits[group.label] ?? FILE_PAGE_SIZE;
          return items.length > 0 && <section key={group.label}>
            <h3>{group.label} <span>{items.length}</span></h3>
            {items.slice(0, limit).map((change, index) => <button key={`${change.path}:${index}`} type="button" className="btn-icon" disabled={!change.addressable}
              aria-pressed={selection?.mode === group.mode && selection.change.path === change.path}
              onClick={() => setSelected({ change, mode: group.mode })}>
              <span className="git-review-code">{group.mode === "staged" ? change.index : group.label === "冲突" ? "!" : change.working}</span>
              <span>{changedName(change)}</span>
            </button>)}
            {limit < items.length && <button type="button" className="btn-icon" onClick={() => setLimits(current => ({
              ...current, [group.label]: limit + FILE_PAGE_SIZE,
            }))}>显示更多{group.label}文件</button>}
          </section>;
        })}
      </div>
      {selection ? <GitDiffView key={`${revision}:${selection.mode}:${selection.change.path}`} {...{ port, location, repository, selection, revision, openFile }} /> : <p className="git-review-placeholder">选择文件查看差异。</p>}
    </div>}
  </>;
}

function CommitDetails({ port, location, repository, commit, scope, revision, openFile }: {
  port: GitReviewPort; location: GitLocation; repository: GitRepository; commit: GitCommit; scope: string | null; revision: number;
  openFile: (location: GitLocation) => Promise<void>;
}) {
  const load = useCallback(() => port.commit(location, repository, commit.oid), [port, location, repository, commit.oid]);
  const result = useGitQuery(load);
  const [picked, setPicked] = useState<GitChange>();
  const [limit, setLimit] = useState(FILE_PAGE_SIZE);
  const current = picked ?? result?.value?.find(change => change.addressable && (change.path === scope || change.oldPath === scope));
  const selection: DiffSelection | undefined = current && { mode: "commit", change: current, oid: commit.oid };
  return <section className="git-review-commit" aria-label="提交详情">
    <h3>{commit.subject || "无提交说明"}</h3>
    <p><code>{commit.oid}</code> · {commit.author}</p>
    <QueryFeedback result={result} label="提交文件" />
    {result?.value?.length === 0 && <p>此提交没有文件变更。</p>}
    {result?.value && <div className="git-review-commit-files" aria-label="提交文件">{result.value.slice(0, limit).map((change, index) => <button type="button" className="btn-icon" key={`${change.path}:${index}`} disabled={!change.addressable} aria-pressed={current?.path === change.path} onClick={() => setPicked(change)}>
      <span className="git-review-code">{change.index}</span> {changedName(change)}
    </button>)}{limit < result.value.length && <button type="button" className="btn-icon" onClick={() => setLimit(value => value + FILE_PAGE_SIZE)}>显示更多提交文件</button>}</div>}
    {selection && <GitDiffView key={selection.change.path} {...{ port, location, repository, selection, revision, openFile }} />}
  </section>;
}

function GitHistoryView({ port, location, repository, revision, openFile }: {
  port: GitReviewPort; location: GitLocation; repository: GitRepository; revision: number;
  openFile: (location: GitLocation) => Promise<void>;
}) {
  const [fileOnly, setFileOnly] = useState(!repository.directory);
  const [reference, setReference] = useState<{ name: string; oid: string }>();
  const [page, setPage] = useState({ offset: 0, anchor: null as string | null });
  const [picked, setPicked] = useState<string>();
  const load = useCallback(() => port.history(location, repository, page.anchor ?? reference?.oid ?? null, page.offset, fileOnly),
    [port, location, repository, page, reference, fileOnly]);
  const result = useGitQuery(load, revision);
  const last = useRef<GitHistory>();
  useEffect(() => { if (result?.value) last.current = result.value; }, [result]);
  const references = result?.value?.references ?? last.current?.references ?? [];
  const visible = result?.value?.commits;
  const current = visible?.find(commit => commit.oid === picked);
  const resetPage = () => { setPage({ anchor: null, offset: 0 }); setPicked(undefined); };
  return <>
    <div className="git-review-reviewbar">
      <label>分支 <select className="settings-input" aria-label="筛选 Git 分支" value={reference?.name ?? ""} onChange={event => {
        resetPage(); setReference(references.find(ref => ref.name === event.target.value));
      }}>
        <option value="">当前 HEAD</option>
        {references.map(ref => <option value={ref.name} key={ref.name}>{ref.name}</option>)}
      </select></label>
      {!repository.directory && <label><input type="checkbox" checked={fileOnly} onChange={event => { resetPage(); setFileOnly(event.target.checked); }} />文件历史 · {repository.scopePath}</label>}
    </div>
    <QueryFeedback result={result} label="历史" />
    {visible && !visible.length && <p>此范围暂无提交。</p>}
    {visible && visible.length > 0 && <div className="git-review-columns">
      <div className="git-review-list" aria-label="提交列表">
        {visible.map(commit => <button key={commit.oid} type="button" className="btn-icon git-review-history-row" aria-pressed={picked === commit.oid} onClick={() => setPicked(commit.oid)}>
          <strong>{commit.subject || "无提交说明"}</strong>
          <small>{commit.short} · {commit.author} · {commit.date.slice(0, 10)}</small>
        </button>)}
        <div className="git-review-history-pages">
          <button type="button" className="btn-icon" disabled={!page.offset} onClick={() => {
            setPicked(undefined); setPage({ anchor: result.value!.anchor, offset: Math.max(0, page.offset - 40) });
          }}>上一页</button>
          <button type="button" className="btn-icon" disabled={result.value!.nextOffset === null} onClick={() => {
            if (result.value!.nextOffset !== null) { setPicked(undefined); setPage({ anchor: result.value!.anchor, offset: result.value!.nextOffset }); }
          }}>下一页</button>
        </div>
      </div>
      {current ? <CommitDetails key={current.oid} {...{ port, location, repository, revision, openFile }} commit={current} scope={fileOnly ? repository.scopePath : null} /> : <p className="git-review-placeholder">选择提交查看详情。</p>}
    </div>}
  </>;
}

export function GitReviewPanel({ port, location, initialView, hasUnsavedFile, openFile, returnToBrowser, onClose }: {
  port: GitReviewPort; location: GitLocation; initialView: GitReviewView; hasUnsavedFile: boolean;
  openFile: (location: GitLocation) => Promise<void>; returnToBrowser: () => void; onClose: () => void;
}) {
  const [tab, setTab] = useState(initialView === "history" ? "history" : "changes");
  const [revision, refresh] = useState(0);
  const [identityRevision, rediscover] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const load = useCallback(() => port.repository(location), [port, location]);
  const result = useGitQuery(load, identityRevision);
  const repository = result?.value;
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onFocus = () => { if (tab === "changes") refresh(value => value + 1); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [tab]);
  return <section ref={panel} tabIndex={-1} className="git-review" aria-label="Git 查看" onKeyDown={event => {
    if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); }
  }}>
    <header className="git-review-heading">
      <strong>Git 查看</strong>
      {repository && <span className="git-review-worktree" title={repository.key}>{repository.name}</span>}
      <button type="button" className="btn-icon" onClick={() => {
        if (!repository) rediscover(value => value + 1);
        refresh(value => value + 1);
      }} aria-label="刷新 Git"><ToolbarIcon name="refresh" /></button>
      <button type="button" className="btn-icon" onClick={returnToBrowser}>返回文件浏览</button>
      <button type="button" className="btn-icon" aria-label="关闭 Git 查看" onClick={onClose}><ToolbarIcon name="close" /></button>
    </header>
    {hasUnsavedFile && <p className="git-review-buffer-note">Editor 有未保存的编辑。Git 差异基于磁盘和暂存区。</p>}
    <QueryFeedback result={result} label="工作树" />
    {repository === null && <p>当前路径没有已授权的 Git 工作树。</p>}
    {repository && <>
      <nav className="git-review-nav" aria-label="Git 视图">
        <button type="button" className="btn-icon" aria-pressed={tab === "changes"} onClick={() => setTab("changes")}>变更</button>
        <button type="button" className="btn-icon" aria-pressed={tab === "history"} onClick={() => setTab("history")}>历史</button>
      </nav>
      {tab === "changes"
        ? <GitChanges {...{ port, location, repository, revision, openFile }} focusDiff={initialView === "diff"} />
        : <GitHistoryView {...{ port, location, repository, revision, openFile }} />}
    </>}
  </section>;
}
