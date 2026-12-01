import { useCallback, useEffect, useRef, useState } from "react";
import { TextDiffView } from "../../components/TextDiffView";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { gitBranch, worktreeNode, type GitChange, type GitCommit, type GitDiffKind, type GitHistory, type GitLocation, type GitRepository, type GitReviewPort, type GitReviewView } from "./model";
import { useGitQuery } from "./useGitQuery";
import "./git-review.css";

type DiffSelection = { mode: GitDiffKind; change: GitChange; oid?: string };
const groups = [
  { label: "Conflicts", mode: "working", includes: (change: GitChange) => change.conflict },
  { label: "Staged", mode: "staged", includes: (change: GitChange) => !change.conflict && change.index !== "." },
  { label: "Unstaged", mode: "working", includes: (change: GitChange) => !change.conflict && change.working !== "." && change.working !== "?" },
  { label: "Untracked", mode: "untracked", includes: (change: GitChange) => change.working === "?" },
] as const;
const labels: Record<GitDiffKind, string> = { staged: "HEAD ↔ Index", working: "Index ↔ Working tree", untracked: "Untracked file", commit: "Parent ↔ This commit" };
const FILE_PAGE_SIZE = 120;

function changedName(change: GitChange) {
  return change.oldPath ? `${change.oldPath} → ${change.path}` : change.path;
}

function QueryFeedback({ result, label }: { result: { error?: string } | undefined; label: string }) {
  if (!result) return <p role="status">Loading {label}…</p>;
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
  return <section className="git-review-diff" aria-label="Git Diff" data-revision={revision}>
    <header>
      <strong>{changedName(change)}</strong>
      <span>{change.conflict ? "Conflict diff" : labels[mode]}</span>
      {change.addressable && (mode === "commit" || workingFileExists) && <button type="button" className="git-review-button" onClick={() => {
        setError("");
        void openFile({ rootId: location.rootId, node: worktreeNode(repository, change.path) }).catch(cause => setError(String(cause)));
      }}>Open Working Copy</button>}
    </header>
    {error && <p role="alert">{error}</p>}
    <QueryFeedback result={result} label="diff" />
    {mode === "untracked" && typeof text === "string" && (text.split("\n", 4001).length > 4000
      ? <pre className="git-review-patch" tabIndex={0} aria-label="Untracked File Contents">{text}</pre>
      : <TextDiffView language="en" left="" right={text} leftLabel="Empty" rightLabel="Working Tree" />)}
    {mode === "untracked" && text === null && <p>This untracked file cannot be displayed as UTF-8 text.</p>}
    {mode !== "untracked" && patch === "" && <p>There is no Git diff to display.</p>}
    {patch && <pre className="git-review-patch" tabIndex={0} aria-label="Git Patch">{patchLines && patchLines.length <= 4000 ? patchLines.map((line, index) =>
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
  const preferred = focused && groups.find(group => group.includes(focused) && group.mode !== "staged")
    || (focused && groups.find(group => group.includes(focused)));
  const matching = selected && visible?.find(change => change.path === selected.change.path && change.oldPath === selected.change.oldPath
    && groups.some(group => group.mode === selected.mode && group.includes(change)));
  const selection = matching && selected ? { ...selected, change: matching }
    : focused && preferred && focused.addressable ? { change: focused, mode: preferred.mode } : undefined;
  return <>
    <div className="git-review-reviewbar">
      {repository.scopePath && <label><input type="checkbox" checked={scoped} onChange={event => { setSelected(undefined); setScoped(event.target.checked); }} /><span>Only this path · {repository.scopePath}</span></label>}
      {result?.value && <span>{gitBranch(result.value)}{result.value.upstream && ` · ${result.value.upstream} ↑${result.value.ahead} ↓${result.value.behind}`}</span>}
    </div>
    <QueryFeedback result={result} label="repository changes" />
    {visible && !visible.length && <p>{scoped ? "There are no changes for this path." : "The working tree is clean."}</p>}
    {visible && visible.length > 0 && <div className="git-review-columns">
      <div className="git-review-list" aria-label="Changed Files">
        {groups.map(group => {
          const items = visible.filter(group.includes);
          const limit = limits[group.label] ?? FILE_PAGE_SIZE;
          return items.length > 0 && <section key={group.label}>
            <h3>{group.label} <span>{items.length}</span></h3>
            {items.slice(0, limit).map((change, index) => <button key={`${change.path}:${index}`} type="button" className="git-review-button git-review-row" disabled={!change.addressable}
              aria-pressed={selection?.mode === group.mode && selection.change.path === change.path}
              onClick={() => setSelected({ change, mode: group.mode })}>
              <span className="git-review-code">{group.mode === "staged" ? change.index : change.conflict ? "!" : change.working}</span>
              <span>{changedName(change)}</span>
            </button>)}
            {limit < items.length && <button type="button" className="git-review-button" onClick={() => setLimits(current => ({
              ...current, [group.label]: limit + FILE_PAGE_SIZE,
            }))}>Show More {group.label} Files</button>}
          </section>;
        })}
      </div>
      {selection ? <GitDiffView key={`${revision}:${selection.mode}:${selection.change.path}`} {...{ port, location, repository, selection, revision, openFile }} /> : <p className="git-review-placeholder">Select a file to view its diff.</p>}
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
  return <section className="git-review-commit" aria-label="Commit Details">
    <h3>{commit.subject || "No commit message"}</h3>
    <p><code>{commit.oid}</code> · {commit.author}</p>
    <QueryFeedback result={result} label="commit files" />
    {result?.value?.length === 0 && <p>This commit has no file changes.</p>}
    {result?.value && <div className="git-review-commit-files" role="group" aria-label="Commit Files">{result.value.slice(0, limit).map((change, index) => <button type="button" className="git-review-button git-review-row" key={`${change.path}:${index}`} disabled={!change.addressable} aria-pressed={current?.path === change.path} onClick={() => setPicked(change)}>
      <span className="git-review-code">{change.index}</span><span>{changedName(change)}</span>
    </button>)}{limit < result.value.length && <button type="button" className="git-review-button" onClick={() => setLimit(value => value + FILE_PAGE_SIZE)}>Show More Files</button>}</div>}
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
      <label>Branch <select className="settings-input" aria-label="Git Branch" value={reference?.name ?? ""} onChange={event => {
        resetPage(); setReference(references.find(ref => ref.name === event.target.value));
      }}>
        <option value="">Current HEAD</option>
        {references.map(ref => <option value={ref.name} key={ref.name}>{ref.name}</option>)}
      </select></label>
      {!repository.directory && <label><input type="checkbox" checked={fileOnly} onChange={event => { resetPage(); setFileOnly(event.target.checked); }} /><span>File history · {repository.scopePath}</span></label>}
    </div>
    <QueryFeedback result={result} label="history" />
    {visible && !visible.length && <p>There are no commits in this scope.</p>}
    {visible && visible.length > 0 && <div className="git-review-columns">
      <div className="git-review-list" aria-label="Commits">
        {visible.map(commit => <button key={commit.oid} type="button" className="git-review-button git-review-row git-review-history-row" aria-pressed={picked === commit.oid} onClick={() => setPicked(commit.oid)}>
          <strong>{commit.subject || "No commit message"}</strong>
          <small>{commit.short} · {commit.author} · {commit.date.slice(0, 10)}</small>
        </button>)}
        <div className="git-review-history-pages">
          <button type="button" className="git-review-button" disabled={!page.offset} onClick={() => {
            setPicked(undefined); setPage({ anchor: result.value!.anchor, offset: Math.max(0, page.offset - 40) });
          }}>Previous Page</button>
          <button type="button" className="git-review-button" disabled={result.value!.nextOffset === null} onClick={() => {
            if (result.value!.nextOffset !== null) { setPicked(undefined); setPage({ anchor: result.value!.anchor, offset: result.value!.nextOffset }); }
          }}>Next Page</button>
        </div>
      </div>
      {current ? <CommitDetails key={current.oid} {...{ port, location, repository, revision, openFile }} commit={current} scope={fileOnly ? repository.scopePath : null} /> : <p className="git-review-placeholder">Select a commit to view its details.</p>}
    </div>}
  </>;
}

export function GitReviewPanel({ port, location, initialView, hasUnsavedFile, openFile, returnToBrowser, onClose }: {
  port: GitReviewPort; location: GitLocation; initialView: GitReviewView; hasUnsavedFile: boolean;
  openFile: (location: GitLocation) => Promise<void>; returnToBrowser: () => Promise<void>; onClose: () => void;
}) {
  const [tab, setTab] = useState(initialView === "history" ? "history" : "changes");
  const [revision, refresh] = useState(0);
  const [identityRevision, rediscover] = useState(0);
  const [navigationError, setNavigationError] = useState("");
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
  return <section ref={panel} tabIndex={-1} className="git-review" aria-label="Git Review" onKeyDown={event => {
    if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); }
  }}>
    <header className="git-review-heading">
      <strong>Git Review</strong>
      {repository && <span className="git-review-worktree" title={repository.key}>{repository.name}</span>}
      <button type="button" className="btn-icon" title="Refresh Git" onClick={() => {
        if (!repository) rediscover(value => value + 1);
        refresh(value => value + 1);
      }} aria-label="Refresh Git"><ToolbarIcon name="refresh" /></button>
      <button type="button" className="git-review-button" onClick={() => {
        setNavigationError("");
        void returnToBrowser().catch(cause => setNavigationError(String(cause)));
      }}>Return to File Browser</button>
      <button type="button" className="btn-icon" title="Close Git Review" aria-label="Close Git Review" onClick={onClose}><ToolbarIcon name="close" /></button>
    </header>
    {navigationError && <p role="alert">{navigationError}</p>}
    {hasUnsavedFile && <p className="git-review-buffer-note">The editor has unsaved changes. Git diffs use the working tree and index.</p>}
    <QueryFeedback result={result} label="working tree" />
    {repository === null && <p>There is no authorized Git working tree for this path.</p>}
    {repository && <>
      <nav className="git-review-nav" aria-label="Git Views">
        <button type="button" className="git-review-button" aria-pressed={tab === "changes"} onClick={() => setTab("changes")}>Changes</button>
        <button type="button" className="git-review-button" aria-pressed={tab === "history"} onClick={() => setTab("history")}>History</button>
      </nav>
      {tab === "changes"
        ? <GitChanges {...{ port, location, repository, revision, openFile }} focusDiff={initialView === "diff"} />
        : <GitHistoryView {...{ port, location, repository, revision, openFile }} />}
    </>}
  </section>;
}
