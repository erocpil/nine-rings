import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import { createPortal } from "react-dom";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { TextDiffView } from "../../components/TextDiffView";
import { CopyGitText, GitPatch, GitTextButton } from "./GitPatch";
import { gitBranch, gitChangeInScope, gitCommand, worktreeNode, type GitChange, type GitCommit, type GitDiffKind, type GitFileSelection, type GitHistory, type GitHistorySearch, type GitLocation, type GitRepository, type GitReviewPort, type GitReviewSelection, type GitReviewView } from "./model";
import { useGitQuery } from "./useGitQuery";
import { useGitRefresh } from "./useGitRefresh";
import { GitBranchesDialog, GitStashDialog, GitUpstreamDialog, GitWorkspaceDialog, type GitWorkspaceAction, type GitWorkspacePort } from "./GitWorkspaceActions";
import { GitConflictDialog } from "./GitConflictDialog";
import { changedName, FileRow, GitCommand, GitCommandText, QueryFeedback, ReviewSplit } from "./GitReviewLayout";
import { GitCompareView } from "./GitCompareView";
import "./git-review.css";

type DiffSelection = { mode: GitDiffKind; change: GitChange; oid?: string; parent?: string };
type SelectionReader = MutableRefObject<(() => GitReviewSelection | undefined) | undefined>;
type ViewTransfer = { initialSelection?: GitReviewSelection; transfer: SelectionReader };
type DiffCommandControl = { commandOpen: boolean; toggleCommand: () => void };
type ReviewLocation = {
  port: GitReviewPort; location: GitLocation; repository: GitRepository; revision: number;
  openFile: (location: GitLocation) => Promise<void>;
  wrap: boolean; toggleWrap: () => void;
  singleFile?: boolean;
  followSource?: boolean;
  transferPending?: boolean;
  indexOnly?: boolean;
};
const groups = [
  { label: "Conflicts", state: "conflict", mode: "working", includes: (change: GitChange) => change.conflict },
  { label: "Staged", state: "staged", mode: "staged", includes: (change: GitChange) => !change.conflict && change.index !== "." },
  { label: "Unstaged", state: "working", mode: "working", includes: (change: GitChange) => !change.conflict && change.working !== "." && change.working !== "?" },
  { label: "Untracked", state: "untracked", mode: "untracked", includes: (change: GitChange) => change.working === "?" },
] as const;
const labels: Record<GitDiffKind, string> = { staged: "HEAD ↔ Index", working: "Index ↔ Working tree", untracked: "Untracked file", commit: "Parent ↔ This commit" };
const FILE_PAGE_SIZE = 120;
const HISTORY_PAGE_SIZE = 40;

function selectedFile({ path, oldPath }: GitFileSelection): GitFileSelection {
  return { path, oldPath };
}

function sameFile(left: GitFileSelection, right: GitFileSelection) {
  return left.path === right.path && left.oldPath === right.oldPath;
}

function GitDiffView({ port, location, repository, selection, revision, openFile, wrap, toggleWrap, commandOpen, toggleCommand, transferPending, onWorkspaceAction, indexOnly }: Omit<ReviewLocation, "revision"> & DiffCommandControl & {
  revision: number | string; selection: DiffSelection; onWorkspaceAction?: (action: GitWorkspaceAction) => void;
}) {
  const commandId = useId();
  const { mode, change, oid, parent } = selection;
  const { path: filePath, oldPath } = change;
  const load = useCallback(() => port.diff(location, repository, mode, { path: filePath, oldPath }, oid, undefined, parent),
    [port, location, repository, mode, filePath, oldPath, oid, parent]);
  const loadExpanded = useCallback(() => port.diff(location, repository, mode, { path: filePath, oldPath }, oid, true, parent),
    [port, location, repository, mode, filePath, oldPath, oid, parent]);
  const result = useGitQuery(load, revision, true);
  const [expansion, setExpansion] = useState<{ query: typeof loadExpanded; attempt: number; revision: typeof revision }>();
  const request = expansion?.query === loadExpanded ? expansion : undefined;
  const expanded = useGitQuery(request ? loadExpanded : null, request?.attempt ?? 0, true);
  const [error, setError] = useState("");
  const [showConflict, setShowConflict] = useState(false);
  const preview = result?.value;
  const showingExpanded = Boolean(preview?.limitBytes && expanded?.value);
  const diff = showingExpanded ? expanded?.value : preview;
  const patch = diff?.patch;
  const text = diff?.text;
  const summary = diff?.summary;
  const loadingExpanded = Boolean(request && (!expanded || expanded.refreshing));
  const expansionStale = Boolean(request && request.revision !== revision);
  const canExpand = Boolean(preview?.limitBytes && (!showingExpanded || !diff?.limitBytes || expansionStale));
  const expansionDisabled = loadingExpanded || Boolean(result?.refreshing || transferPending);
  const fileContents = mode === "untracked";
  const expandLabel = fileContents
    ? (showingExpanded && !summary ? "Reload File Contents" : "Load File Contents")
    : (showingExpanded && !summary ? "Reload Full Diff" : "Load Full Diff");
  const displayText = summary ? undefined : typeof text === "string" ? text : patch;
  const workingFileExists = change.working !== "D" && (change.index !== "D" || change.working !== ".");
  const name = change.path.slice(change.path.lastIndexOf("/") + 1);
  const path = changedName(change);
  const paths = change.oldPath ? [change.path, change.oldPath] : [change.path];
  const command = mode === "untracked"
    ? gitCommand(repository, "diff", "--no-index", "--", "/dev/null", change.path)
    : gitCommand(repository, ...(mode === "commit" && oid ? parent ? ["diff", parent, oid] : ["show", "--format=", "--root", "--diff-merges=first-parent", oid]
      : mode === "staged" ? ["diff", "--cached"] : ["diff"]), "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "-M", "--", ...paths);
  return <section className="git-review-diff" aria-label="Git Diff">
    <header>
      <div className="git-review-diff-title">
        <strong title={name}>{name}</strong>
        {name !== path && <small className="git-review-diff-path" title={path}>{path}</small>}
        <small className="git-review-diff-comparison" data-git-state={change.conflict ? "conflict" : mode}
          title={change.conflict ? "Conflict diff" : parent ? parent + " ↔ This commit" : mode === "commit" ? "First parent ↔ This commit" : labels[mode]}>{change.conflict ? "Conflict diff" : parent ? parent.slice(0, 8) + " ↔ This commit" : labels[mode]}</small>
      </div>
      <div className="git-review-actions">
        {change.conflict && change.addressable && <button type="button" className="git-review-button" onClick={() => setShowConflict(true)}>Review Conflict</button>}
        {onWorkspaceAction && mode !== "commit" && change.addressable && !change.conflict && <button type="button" className="git-review-button"
          disabled={!result?.value || result.refreshing} onClick={() => onWorkspaceAction({ kind: mode === "staged" ? "unstage" : "stage", ...selectedFile(change) })}>
          {mode === "staged" ? "Unstage File" : "Stage File"}
        </button>}
        <button type="button" className="btn-icon" aria-label="Git command" title="Git command" data-tooltip-always="true"
          aria-expanded={commandOpen} aria-controls={commandId} onClick={toggleCommand}><ToolbarIcon name="commandPrompt" /></button>
        {displayText !== undefined && <button type="button" className="btn-icon" aria-label="Wrap Lines" title="Wrap Lines"
          aria-pressed={wrap} onClick={toggleWrap}><ToolbarIcon name="wrap" /></button>}
        {!!displayText && <CopyGitText text={displayText} flashSuccess={Boolean(patch)} disabled={result?.refreshing || loadingExpanded} label={patch ? "Copy Patch" : "Copy File Contents"} />}
        {change.addressable && (mode === "commit" || workingFileExists) && <button type="button" className="btn-icon"
          aria-label="Open Working Copy" title="Open Working Copy" onClick={() => {
            setError("");
            void openFile({ rootId: location.rootId, node: worktreeNode(repository, change.path) }).catch(cause => setError(String(cause)));
          }}><ToolbarIcon name="document" /></button>}
      </div>
    </header>
    <div id={commandId} className="git-review-command" hidden={!commandOpen}><GitCommandText command={command} /></div>
    <div className="git-review-diff-body" role="region" aria-label="Diff Content" tabIndex={0}>
      {error && <p className="git-review-message" role="alert">{error}</p>}
      <QueryFeedback result={result} label="diff" quiet />
      {summary && <p className="git-review-message" role="status">
        {diff?.limitBytes && <>{fileContents ? "The file" : "The diff"} exceeds the {diff.limitBytes >= 1024 * 1024
          ? `${diff.limitBytes / (1024 * 1024)} MiB` : `${diff.limitBytes / 1024} KiB`} {showingExpanded ? "display" : "automatic preview"} limit. </>}
        {summary}{showingExpanded && " Use Git command to inspect the full result."}
      </p>}
      {expanded?.error && preview?.limitBytes && <p className="git-review-message" role="alert">{expanded.error}</p>}
      {canExpand && <div className="git-review-diff-load">
        <button type="button" className="git-review-button" aria-disabled={expansionDisabled} onClick={() => {
          if (!expansionDisabled) setExpansion({ query: loadExpanded, attempt: (request?.attempt ?? 0) + 1, revision });
        }}>{expandLabel}</button>
        {loadingExpanded && <span role="status">{fileContents ? "Loading file contents…" : "Loading full diff…"}</span>}
        {showingExpanded && !summary && !loadingExpanded && mode !== "commit" && expansionStale &&
          <span role="status">The working tree or index may have changed.</span>}
      </div>}
      {!summary && mode === "untracked" && text === null && !patch && <p className="git-review-message">This untracked file cannot be displayed as UTF-8 text.</p>}
      {!summary && mode !== "untracked" && patch === "" && <p className="git-review-message">There is no Git diff to display.</p>}
      {mode === "untracked" && text === "" && <p className="git-review-message">This file is empty.</p>}
      {(patch || text) && <GitPatch key={`${mode}:${change.path}`} patch={patch || undefined} text={text ?? undefined} wrap={wrap}
        hunkAction={onWorkspaceAction && !indexOnly && !result?.refreshing && !expansionStale && !change.oldPath && !change.conflict && change.addressable &&
          ((mode === "working" && change.working === "M") || (mode === "staged" && change.index === "M")) ? {
            label: mode === "staged" ? "Unstage Selected Hunk" : "Stage Selected Hunk",
            run: hunk => onWorkspaceAction({ kind: mode === "staged" ? "unstageHunk" : "stageHunk", path: change.path, hunk }),
          } : undefined} />}
    </div>
    {showConflict && change.conflict && <GitConflictDialog {...{ port, location, repository, revision, openFile }} path={change.path}
      onClose={() => setShowConflict(false)} onResolve={onWorkspaceAction && !indexOnly ? (() => {
        setShowConflict(false);
        onWorkspaceAction({ kind: "resolveConflict", path: change.path });
      }) : undefined} />}
  </section>;
}

function GitChanges({ focusDiff, initialSelection, transfer, onAvailability, onWorkspaceAction, stashConflicts, ...view }: ReviewLocation & ViewTransfer & {
  focusDiff: boolean;
  onAvailability: (available: boolean | undefined, unborn?: boolean) => void;
  onWorkspaceAction?: (action: GitWorkspaceAction) => void;
  stashConflicts?: string[];
}) {
  const { port, location, repository, revision, singleFile, followSource } = view;
  const initialRevision = useRef(revision);
  const load = useCallback((queryRevision: number | string) => port.status(location, repository, true,
    !followSource || queryRevision !== initialRevision.current), [port, location, repository, followSource]);
  const result = useGitQuery(load, revision, true);
  const restored = initialSelection?.kind === "changes" ? initialSelection : undefined;
  const [scoped, setScoped] = useState(restored?.scopeOnly ?? Boolean(repository.scopePath));
  const [selected, setSelected] = useState<{ file: GitFileSelection; mode: Exclude<GitDiffKind, "commit"> } | undefined>(restored);
  const [limits, setLimits] = useState<Partial<Record<string, number>>>({});
  const [filter, setFilter] = useState("");
  const [checkedFiles, setCheckedFiles] = useState<Set<string>>();
  const [showDetails, setShowDetails] = useState(Boolean(restored) || (focusDiff && !repository.directory));
  const [commandOpen, setCommandOpen] = useState(false);
  const [allConflictPaths, setAllConflictPaths] = useState(false);
  useEffect(() => {
    if (!stashConflicts?.length) return;
    setScoped(false);
    setFilter("");
    setSelected({ file: { path: stashConflicts[0], oldPath: null }, mode: "working" });
    setShowDetails(true);
  }, [stashConflicts]);
  const changes = result?.value?.changes;
  const merge = result?.value?.merge;
  const inScope = changes?.filter(change => allConflictPaths && change.conflict ? true : singleFile
    ? [change.path, change.oldPath].includes(repository.scopePath)
    : !scoped || gitChangeInScope(change, repository.scopePath));
  const hasChanges = inScope && (Boolean(merge) || inScope.length > 0);
  useEffect(() => {
    if (result?.error) onAvailability(undefined);
    else if (hasChanges !== undefined && !result?.refreshing) onAvailability(hasChanges, result?.value?.head === null);
  }, [hasChanges, onAvailability, result?.error, result?.refreshing, result?.value?.head]);
  const needle = filter.trim().toLowerCase();
  const visible = inScope?.filter(change => !needle || [change.path, change.oldPath].some(path => path?.toLowerCase().includes(needle)));
  const focused = focusDiff && !repository.directory && visible?.find(change => change.addressable &&
    (change.path === repository.scopePath || change.oldPath === repository.scopePath));
  const preferred = focused && (groups.find(group => group.mode !== "staged" && group.includes(focused))
    ?? groups.find(group => group.includes(focused)));
  const matching = selected && visible?.find(change => sameFile(change, selected.file)
    && groups.some(group => group.mode === selected.mode && group.includes(change)));
  const entries = groups.map(group => ({ group, items: visible?.filter(group.includes) ?? [] }));
  const fileKey = (mode: GitDiffKind, file: GitFileSelection) => JSON.stringify([mode === "staged", file.path, file.oldPath ?? null]);
  const checked = (staged: boolean) => entries.flatMap(({ group, items }) => (group.mode === "staged") === staged
    ? items.slice(0, limits[group.label] ?? FILE_PAGE_SIZE)
      .filter(file => file.addressable && !file.conflict && checkedFiles?.has(fileKey(group.mode, file)))
      .map(selectedFile) : []);
  const stage = checked(false), unstage = checked(true);
  const startBatch = (kind: "stageFiles" | "unstageFiles", files: GitFileSelection[]) => {
    onWorkspaceAction?.({ kind, files });
    setCheckedFiles(new Set());
  };
  const firstGroup = entries.find(({ items }) => items.some(change => change.addressable));
  const firstFile = firstGroup?.items.find(change => change.addressable);
  const selection = matching && selected ? { mode: selected.mode, change: matching }
    : focused && preferred ? { change: focused, mode: preferred.mode }
    : firstFile && firstGroup ? { change: firstFile, mode: firstGroup.group.mode } : undefined;
  useLayoutEffect(() => {
    transfer.current = () => selection && { kind: "changes", scopeOnly: scoped, mode: selection.mode, file: selectedFile(selection.change) };
    return () => { transfer.current = undefined; };
  });

  return <ReviewSplit listLabel="Changes" showDetails={showDetails} back={() => setShowDetails(false)} focusInitialDetails={!followSource}
    sidebar={<>
      <div className="git-review-sidebar-tools">
        {result?.value && <strong className="git-review-branch" title={result.value.upstream ?? undefined}>
          <span>{gitBranch(result.value)}</span>{result.value.upstream && <small>{` · ↑${result.value.ahead} ↓${result.value.behind}`}</small>}
        </strong>}
        {repository.scopePath && !singleFile && <label className="git-review-scope" title={repository.scopePath}>
          <input type="checkbox" checked={scoped} onChange={event => { setScoped(event.target.checked); setAllConflictPaths(false); if (checkedFiles) setCheckedFiles(new Set()); }} />Only this path
        </label>}
        {!singleFile && (!!inScope?.length || needle) && <input className="git-review-filter" type="search" value={filter}
          placeholder="Filter files" aria-label="Filter files" onChange={event => { setFilter(event.target.value); if (checkedFiles) setCheckedFiles(new Set()); }} />}
        {merge && <div className="git-review-merge">
          <strong>Merge in Progress</strong>
          <span role="status">{merge.remaining ? `${merge.remaining} unresolved ${merge.remaining === 1 ? "file" : "files"} in the repository` : "All conflicts resolved"}</span>
          {merge.unavailable && <span>{merge.unavailable}</span>}
          {merge.remaining > 0 && ((singleFile && !allConflictPaths) || scoped || needle) && <button type="button" className="git-review-button" onClick={() => {
            const first = changes?.find(change => change.conflict && change.addressable);
            setAllConflictPaths(true); setScoped(false); setFilter("");
            if (first) { setSelected({ file: first, mode: "working" }); setShowDetails(false); }
          }}>Show All Conflicts</button>}
          {singleFile && allConflictPaths && <button type="button" className="git-review-button" onClick={() => setAllConflictPaths(false)}>Only This File</button>}
          {onWorkspaceAction && !view.indexOnly && <button type="button" className="git-review-button" disabled={Boolean(merge.remaining || merge.unavailable || result?.refreshing)}
            onClick={() => onWorkspaceAction({ kind: "completeMerge" })}>Complete Merge</button>}
        </div>}
        {onWorkspaceAction && !view.indexOnly && !merge && changes?.some(change => !change.conflict && ![".", "?"].includes(change.index)) &&
          <button type="button" className="git-review-button" onClick={() => onWorkspaceAction({ kind: "commit" })}>Commit Staged Changes</button>}
        {onWorkspaceAction && !view.indexOnly && !merge && !singleFile && inScope?.some(change => change.addressable && !change.conflict) &&
          <div className="git-review-actions git-review-file-batch">
            <button type="button" className="git-review-button" aria-pressed={Boolean(checkedFiles)}
              onClick={() => setCheckedFiles(checkedFiles ? undefined : new Set())}>Select Files</button>
            {!!stage.length && <button type="button" className="git-review-button" disabled={result?.refreshing} onClick={() => startBatch("stageFiles", stage)}>Stage Selected Files ({stage.length})</button>}
            {!!unstage.length && <button type="button" className="git-review-button" disabled={result?.refreshing} onClick={() => startBatch("unstageFiles", unstage)}>Unstage Selected Files ({unstage.length})</button>}
          </div>}
      </div>
      <GitCommand command={gitCommand(repository, "status", "--short", "--branch", "--untracked-files=all",
        ...((singleFile || scoped) && repository.scopePath ? ["--", repository.scopePath] : []))} />
      <div className="git-review-list" aria-label="Changed Files">
        <QueryFeedback result={result} label="repository changes" quiet />
        {result?.value?.head === null && <p className="git-review-message">{view.indexOnly
          ? "No commits yet. Create the first commit on the SSH host."
          : onWorkspaceAction ? "No commits yet. Stage files, then choose Commit Staged Changes."
          : "No commits yet. Open Git Review in Editor to stage files and create the first commit."}</p>}
        {visible?.length === 0 && <p className="git-review-message">{needle ? "No files match the filter."
          : scoped ? "There are no changes for this path." : "The working tree is clean."}</p>}
        {entries.map(({ group, items }) => {
          const limit = limits[group.label] ?? FILE_PAGE_SIZE;
          return items.length > 0 && <section key={group.label}>
            <h3 data-git-state={group.state}>{group.label} <span>{items.length}</span></h3>
            {items.slice(0, limit).map((change, index) => {
              const row = <FileRow change={change} marker={group.mode === "staged" ? change.index : change.conflict ? "!" : change.working}
                selected={selection?.mode === group.mode && selection.change.path === change.path} select={() => {
                  setSelected({ file: change, mode: group.mode });
                  setShowDetails(true);
                }} />;
              const key = `${change.path}:${index}`;
              return checkedFiles && group.state !== "conflict" && change.addressable
                ? <div className="git-review-check-row" key={key}>
                  <input type="checkbox" aria-label={`Select ${change.path} to ${group.mode === "staged" ? "unstage" : "stage"}`}
                    checked={checkedFiles.has(fileKey(group.mode, change))}
                    disabled={stage.length + unstage.length >= 100 && !checkedFiles.has(fileKey(group.mode, change))}
                    onChange={event => {
                      const next = new Set(checkedFiles);
                      if (event.target.checked) next.add(fileKey(group.mode, change));
                      else next.delete(fileKey(group.mode, change));
                      setCheckedFiles(next);
                    }} />
                  {row}
                </div>
                : <Fragment key={key}>{row}</Fragment>;
            })}
            {limit < items.length && <button type="button" className="git-review-button" onClick={() => setLimits(current => ({
              ...current, [group.label]: limit + FILE_PAGE_SIZE,
            }))}>Show More {group.label} Files</button>}
          </section>;
        })}
      </div>
    </>}
    details={selection ? <GitDiffView key={`${selection.mode}:${selection.change.path}`} {...view} revision={result?.revision ?? revision} selection={selection}
      onWorkspaceAction={merge && !selection.change.conflict ? undefined : onWorkspaceAction} commandOpen={commandOpen} toggleCommand={() => setCommandOpen(open => !open)} />
      : <p className="git-review-message">{result?.value && singleFile ? "There are no changes for this file."
        : result ? "Select a changed file to view its diff." : "Loading changes…"}</p>}
  />;
}

function RevisionComparison({ base, current, ...view }: ReviewLocation & { base: GitCommit; current: GitCommit }) {
  const { port, location, repository } = view;
  const basePath = base.filePath ?? repository.scopePath, currentPath = current.filePath ?? repository.scopePath;
  const load = useCallback(() => port.compare(location, repository,
    { oid: base.oid, path: basePath }, { oid: current.oid, path: currentPath }),
  [port, location, repository, base.oid, current.oid, basePath, currentPath]);
  const result = useGitQuery(load);
  const comparison = result?.value;
  const command = gitCommand(repository, "diff", "--no-ext-diff", "--no-textconv", "-M",
    base.oid, current.oid, "--", ...new Set([basePath, currentPath]));
  return <section className="git-review-revision-comparison" aria-label="Compare File Revisions">
    <GitCommand command={command} />
    <QueryFeedback result={result} label="file revisions" />
    {comparison?.summary && <p className="git-review-message">{comparison.summary}</p>}
    {comparison && !comparison.summary && <TextDiffView language="en"
      left={comparison.before ?? ""} right={comparison.after ?? ""}
      leftLabel={base.short + " · " + basePath + (comparison.before === null ? " (absent)" : "")}
      rightLabel={current.short + " · " + currentPath + (comparison.after === null ? " (absent)" : "")} />}
  </section>;
}

function CommitDetails({ commit, scope, initialFile, initialParent, transferFile, compareBase, setCompareBase, ...view }: ReviewLocation & DiffCommandControl & {
  commit: GitCommit; scope: string | null; initialFile?: GitFileSelection; initialParent?: string;
  transferFile: MutableRefObject<{ oid: string; file: GitFileSelection; parent?: string } | undefined>;
  compareBase?: GitCommit;
  setCompareBase?: (commit?: GitCommit) => void;
}) {
  const { port, location, repository, revision } = view;
  const [parent, setParent] = useState(() => commit.parents?.includes(initialParent ?? "") ? initialParent : undefined);
  const [showComparison, setShowComparison] = useState(false);
  const canCompare = Boolean(compareBase && compareBase.oid !== commit.oid);
  const comparing = showComparison && canCompare;
  const load = useCallback(() => port.commit(location, repository, commit.oid, parent), [port, location, repository, commit.oid, parent]);
  const result = useGitQuery(load);
  const [picked, setPicked] = useState<GitChange>();
  const [limit, setLimit] = useState(FILE_PAGE_SIZE);
  const files = view.singleFile ? result?.value?.filter(change => [change.path, change.oldPath].includes(scope))
    : repository.directory && scope ? result?.value?.filter(change => gitChangeInScope(change, scope)) : result?.value;
  const restored = initialFile && files?.find(change => change.addressable && sameFile(change, initialFile));
  const current = picked ?? restored ?? files?.find(change => change.addressable && (change.path === scope || change.oldPath === scope))
    ?? files?.find(change => change.addressable);
  const selection: DiffSelection | undefined = current && { mode: "commit", change: current, oid: commit.oid, parent };
  useLayoutEffect(() => {
    transferFile.current = current && { oid: commit.oid, file: selectedFile(current), parent };
    return () => { transferFile.current = undefined; };
  });
  return <section className="git-review-commit" aria-label="Commit Details">
    <div className="git-review-commit-heading">
      <h2>{commit.subject || "No commit message"}</h2>
      <div className="git-review-commit-meta">
        <CopyGitText key={commit.oid} text={commit.oid} label="Copy Commit ID" display={commit.short} />
        <span className="git-review-commit-byline" title={`${commit.author} · ${commit.date}`}>
          <span className="git-review-author">{commit.author}</span> · <time dateTime={commit.date}>{commit.date.slice(0, 10)}</time>
        </span>
      </div>
    </div>
    {((commit.parents?.length ?? 0) > 1 || setCompareBase) && <div className="git-review-actions git-review-revision-actions">
      {(commit.parents?.length ?? 0) > 1 && <label>Compare Parent <select value={parent ?? ""} onChange={event => {
        setParent(event.target.value || undefined); setPicked(undefined); setLimit(FILE_PAGE_SIZE);
      }}>{commit.parents!.map((oid, index) => <option key={oid} value={index ? oid : ""}>Parent {index + 1} · {oid.slice(0, 8)}</option>)}</select></label>}
      {setCompareBase && <button type="button" className="git-review-button" aria-pressed={compareBase?.oid === commit.oid}
        onClick={() => {
          setShowComparison(false);
          setCompareBase(compareBase?.oid === commit.oid ? undefined : commit);
        }}>{compareBase?.oid === commit.oid ? "Clear Compare Base" : "Set as Compare Base"}</button>}
      {canCompare && <button type="button" className="git-review-button" aria-pressed={comparing}
        title={"Compare with " + compareBase!.short} onClick={() => setShowComparison(open => !open)}>Compare with Base</button>}
    </div>}
    {comparing && compareBase && <RevisionComparison {...view} base={compareBase} current={commit} />}
    {!comparing && <>
    <QueryFeedback result={result} label="commit files" />
    {files && files.length === 0 && <p className="git-review-message">{view.singleFile ? "There is no diff at this path in this commit. Open in Editor to inspect earlier paths." : "This commit has no file changes."}</p>}
    {!view.singleFile && files && (files.length > 1 || (files.length > 0 && !selection)) && <details className="git-review-commit-file-picker">
      <summary>Changed Files <span>{files.length}</span></summary>
      <div className="git-review-commit-files" role="group" aria-label="Commit Files">
        {files.slice(0, limit).map((change, index) => <FileRow key={`${change.path}:${index}`} change={change} marker={change.index}
          selected={current?.path === change.path} select={() => setPicked(change)} />)}
        {limit < files.length && <button type="button" className="git-review-button" onClick={() => setLimit(value => value + FILE_PAGE_SIZE)}>Show More Files</button>}
      </div>
    </details>}
    {selection && <GitDiffView key={selection.change.path} {...view} revision={revision} selection={selection} />}
    </>}
  </section>;
}

function HistorySearchForm({ search, apply }: { search?: GitHistorySearch; apply: (search?: GitHistorySearch) => void }) {
  return <details className="git-review-history-search" open={Boolean(search)}>
    <summary>Search Commits{search && " · active"}</summary>
    <form onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const term = String(data.get("term") ?? "").trim();
      const since = String(data.get("since") || "") || undefined;
      const until = String(data.get("until") || "") || undefined;
      const field = data.get("field") as GitHistorySearch["field"];
      apply(term || since || until ? { field, term, since, until } : undefined);
    }}>
      <label>Search by <select name="field" defaultValue={search?.field ?? "message"}>
        <option value="message">Message</option><option value="author">Author</option><option value="id">Commit ID</option>
      </select></label>
      <input name="term" type="search" className="git-review-filter" aria-label="Commit search" defaultValue={search?.term} maxLength={256} />
      <label>From <input name="since" type="date" defaultValue={search?.since} /></label>
      <label>Through <input name="until" type="date" defaultValue={search?.until} /></label>
      <div className="git-review-actions">
        <button type="submit" className="git-review-button">Search</button>
        <button type="button" className="git-review-button" disabled={!search} onClick={() => apply()}>Clear Search</button>
      </div>
    </form>
  </details>;
}

function referenceValue(reference: GitHistory["references"][number]) {
  return reference.tag ? `tag:${reference.name}` : reference.name;
}

function GitHistoryView({ initialSelection, transfer, attributedCommit, updateSlot, checkRevision, focusRefresh, ...view }: ReviewLocation & ViewTransfer & {
  attributedCommit?: GitCommit;
  updateSlot: HTMLElement | null;
  checkRevision: number;
  focusRefresh: () => void;
}) {
  const { port, location, repository, revision } = view;
  const restored = initialSelection?.kind === "history" ? initialSelection : undefined;
  const [pendingCommit, setPendingCommit] = useState(restored?.oid);
  const [scopeOnly, setScopeOnly] = useState(restored?.scopeOnly ?? Boolean(repository.scopePath));
  const [reference, setReference] = useState(restored?.reference);
  const [page, setPage] = useState({ offset: restored?.offset ?? 0, anchor: restored?.anchor ?? null, revision });
  const [loadedBranch, setLoadedBranch] = useState(restored?.headBranch);
  const [reload, setReload] = useState(0);
  const [search, setSearch] = useState(restored?.search);
  const [graph, setGraph] = useState(Boolean(restored?.graph));
  const [compareBase, setCompareBase] = useState<GitCommit>();
  const [picked, setPicked] = useState<{ commit: GitCommit; offset?: number; revision: number; search?: GitHistorySearch; graph?: boolean } | undefined>(
    attributedCommit ? { commit: attributedCommit, revision } : undefined,
  );
  const [showDetails, setShowDetails] = useState(Boolean(restored || attributedCommit));
  const [commandOpen, setCommandOpen] = useState(false);
  const last = useRef<GitHistory>();
  const pageLabel = useRef<HTMLSpanElement>(null);
  const transferFile = useRef<{ oid: string; file: GitFileSelection; parent?: string }>();
  const offset = page.revision === revision ? page.offset : 0;
  const anchor = page.revision === revision ? page.anchor : null;
  const graphAllowed = !search && (!scopeOnly || !repository.scopePath);
  const showGraph = graphAllowed && graph;
  const load = useCallback(async () => {
    const ref = reference;
    const history = await port.history(location, repository, anchor ?? ref?.oid ?? null, offset, scopeOnly, search, showGraph || undefined);
    if (!anchor && ref) {
      const tip = history.references.find(item => referenceValue(item) === referenceValue(ref));
      if (tip && tip.oid !== ref.oid) return port.history(location, repository, tip.oid, offset, scopeOnly, search, showGraph || undefined);
    }
    return history;
  }, [port, location, repository, anchor, reference, offset, scopeOnly, search, showGraph]);
  const dataRevision = `${revision}:${reload}`;
  const result = useGitQuery(load, dataRevision, true);
  useEffect(() => { if (result?.value) last.current = result.value; }, [result]);
  const history = result?.value;
  const headBranch = history?.headBranch ?? loadedBranch;
  useEffect(() => {
    if (!result?.refreshing && history?.headBranch !== undefined) setLoadedBranch(history.headBranch);
  }, [history?.headBranch, result?.refreshing]);
  const refName = reference?.name, refTag = reference?.tag;
  const readTip = useCallback(() => port.historyTip(location, repository, refName === undefined ? undefined : { name: refName, tag: refTag }),
    [port, location, repository, refName, refTag]);
  const liveTip = useGitQuery(updateSlot ? readTip : null, `${checkRevision}:${dataRevision}`, true)?.value;
  const references = history?.references ?? last.current?.references ?? [];
  const graphWidth = history?.commits.reduce((width, commit) =>
    (commit.graph ?? []).reduce((rowWidth, row) => Math.max(rowWidth, row.length), width), 1) ?? 1;
  const countAnchor = search && (!history || history.totalCommits != null) ? null
    : anchor ?? (history?.totalCommits == null ? history?.anchor : null);
  const loadCount = useCallback(() => port.historyCount(location, repository, countAnchor!, scopeOnly, search), [port, location, repository, countAnchor, scopeOnly, search]);
  const count = useGitQuery(countAnchor ? loadCount : null, dataRevision);
  const totalCommits = history?.totalCommits ?? count?.value;
  const totalPages = totalCommits == null ? null : Math.ceil(totalCommits / HISTORY_PAGE_SIZE);
  const pageNumber = Math.floor(offset / HISTORY_PAGE_SIZE) + 1;
  const lastOffset = totalPages === null ? null : Math.max(0, (totalPages - 1) * HISTORY_PAGE_SIZE);
  const selected = picked?.revision === revision ? picked : undefined;
  const restoredCommit = pendingCommit && history?.commits.find(commit => commit.oid === pendingCommit);
  const current = selected?.commit ?? (restoredCommit || undefined) ?? (!anchor ? history?.commits[0] : undefined);
  useEffect(() => {
    if (!pendingCommit || !history) return;
    if (restoredCommit) setPicked({ commit: restoredCommit, offset, revision, search, graph: showGraph });
    setPendingCommit(undefined);
  }, [history, offset, pendingCommit, restoredCommit, revision, search, showGraph]);
  useLayoutEffect(() => {
    transfer.current = () => {
      const historyAnchor = anchor ?? history?.anchor;
      if (!current || !historyAnchor) return undefined;
      const file = transferFile.current;
      return { kind: "history", scopeOnly, anchor: historyAnchor, offset: selected?.offset ?? offset, oid: current.oid,
        headBranch: reference ? undefined : headBranch,
        reference, file: file?.oid === current.oid ? file.file : undefined, search: selected ? selected.search : search,
        parent: file?.oid === current.oid ? file.parent : undefined, graph: (selected ? selected.graph : showGraph) || undefined };
    };
    return () => { transfer.current = undefined; };
  });
  const otherList = selected && (JSON.stringify(selected.search) !== JSON.stringify(search) || Boolean(selected.graph) !== showGraph);
  const diffOffset = selected?.offset;
  const diffPage = diffOffset !== undefined && (diffOffset !== offset || otherList) ? Math.floor(diffOffset / HISTORY_PAGE_SIZE) + 1 : undefined;
  const canNavigate = Boolean(history?.anchor && !result?.refreshing);
  const goToPage = (nextOffset: number) => {
    if (!canNavigate || !history || nextOffset === offset) return;
    setShowDetails(false);
    setPage({ anchor: history.anchor, offset: nextOffset, revision });
  };
  const resetPage = () => { setPage({ anchor: null, offset: 0, revision }); setPicked(undefined); setPendingCommit(undefined); setShowDetails(false); };
  const branchChanged = !reference && headBranch !== undefined && liveTip?.branch !== undefined && headBranch !== liveTip.branch;
  const unavailable = Boolean(reference && liveTip === null);
  const update = history && !result?.refreshing && (branchChanged || (liveTip && history.anchor !== liveTip.oid));
  const branchLabel = (branch?: string) => branch || "Detached HEAD";
  const updateLabel = branchChanged ? `HEAD changed: ${branchLabel(headBranch)} → ${branchLabel(liveTip.branch)}` : "History updated";
  const acceptUpdate = () => {
    if (reference && liveTip?.oid) setReference({ ...reference, oid: liveTip.oid });
    if (selected) setPicked({ ...selected, offset: undefined });
    setPage({ anchor: null, offset: 0, revision });
    setReload(current => current + 1);
    setShowDetails(false);
    focusRefresh();
  };
  const applySearch = (value?: GitHistorySearch) => {
    if (current && !selected) setPicked({ commit: current, offset, revision, search, graph: showGraph });
    setSearch(value);
    setPage({ anchor: anchor ?? history?.anchor ?? null, offset: 0, revision });
    setShowDetails(false);
  };
  const scopeLabel = repository.directory ? "Directory history" : "File history";
  const scopeHint = repository.directory ? "Show commits that affected this directory."
    : "Show commits that affected this file, including before renames.";
  const scopeDescription = `Checked: ${scopeHint}\nUnchecked: Show all commits reachable from the selected branch or tag.`;
  const followsRename = scopeOnly && !repository.directory;
  const idSearch = search?.field === "id" && /^[a-f\d]{4,64}$/i.test(search.term) ? search.term : undefined;
  const searchArgs = search ? [
    ...(search.term && search.field !== "id" ? ["--fixed-strings", "--regexp-ignore-case", `${search.field === "message" ? "--grep" : "--author"}=${search.term}`] : []),
    ...(search.since ? [`--since-as-filter=${search.since} 00:00:00`] : []),
    ...(search.until ? [`--until=${search.until} 23:59:59`] : []),
  ] : [];
  const historyCommand = gitCommand(repository, "log", idSearch ? "--format=%H %s" : "--oneline",
    ...(showGraph ? ["--graph", "--topo-order"] : []),
    ...(followsRename ? [] : searchArgs),
    ...(idSearch ? (followsRename ? ["--follow"] : []) : followsRename ? [`--max-count=${offset + HISTORY_PAGE_SIZE}`, "--follow"]
      : [`--max-count=${HISTORY_PAGE_SIZE}`, `--skip=${offset}`]),
    history?.anchor ?? anchor ?? reference?.oid ?? "HEAD", "--", ...(scopeOnly ? [repository.scopePath] : []));
  return <>{updateSlot && (update || unavailable) && createPortal(
    <span className="git-review-history-update" role="status">
      {unavailable ? <span title={`Reference removed: ${refName}`}>Reference removed</span>
        : <button type="button" className="git-review-button" title={updateLabel} onClick={acceptUpdate}>{updateLabel}</button>}
    </span>, updateSlot)}
    <ReviewSplit listLabel="Commits" showDetails={showDetails && Boolean(current)} back={() => setShowDetails(false)}
    sidebar={<>
      <div className="git-review-sidebar-tools">
        <label className="git-review-branch-filter">Branch / Tag
          <select aria-label="Git Branch" aria-description="Select a branch or tag." value={reference ? referenceValue(reference) : ""} onChange={event => {
            resetPage(); setReference(references.find(ref => referenceValue(ref) === event.target.value));
          }}>
            <option value="">Current HEAD{!reference && headBranch !== undefined ? ` · ${branchLabel(headBranch)}` : ""}</option>
            {reference && !references.some(ref => referenceValue(ref) === referenceValue(reference)) && <option value={referenceValue(reference)}>{reference.name} (unavailable)</option>}
            {references.map((ref, index) => <option value={referenceValue(ref)} key={`${referenceValue(ref)}:${index}`}>{ref.tag ? `Tag: ${ref.name}` : ref.name}</option>)}
          </select>
        </label>
        {repository.scopePath && !view.singleFile && <label className="git-review-scope" data-tooltip-label={scopeLabel}
          data-tooltip-detail={scopeDescription}>
          <input type="checkbox" checked={scopeOnly} aria-description={scopeDescription}
            onChange={event => { resetPage(); setScopeOnly(event.target.checked); }} />{scopeLabel}
        </label>}
        <HistorySearchForm key={JSON.stringify(search)} search={search} apply={applySearch} />
        {graphAllowed && <label className="git-review-scope">
          <input type="checkbox" checked={showGraph} onChange={event => {
            if (current && !selected) setPicked({ commit: current, offset, revision, search, graph: showGraph });
            setGraph(event.target.checked);
            setPage({ anchor: anchor ?? history?.anchor ?? null, offset: 0, revision });
          }} />Show Commit Graph
        </label>}
      </div>
      <GitCommand command={idSearch ? `${historyCommand} | grep -i '^${idSearch}'`
        : followsRename && offset ? `${historyCommand} | tail -n +${offset + 1}` : historyCommand} />
      <div className="git-review-list" role="region" aria-label="Commit History" key={`${offset}:${reference ? referenceValue(reference) : ""}:${scopeOnly}:${showGraph}:${JSON.stringify(search)}`}
        style={showGraph ? { "--git-graph-width": `${graphWidth}ch` } as CSSProperties : undefined}>
        <QueryFeedback result={result} label="history" />
        {history?.commits.length === 0 && <p className="git-review-message">{search ? "No matching commits." : "There are no commits in this scope."}</p>}
        {history?.commits.map(commit => <GitTextButton key={commit.oid} className={`git-review-row git-review-history-row${commit.graph ? " git-review-graph-row" : ""}`}
          aria-pressed={current?.oid === commit.oid} onActivate={() => { setPicked({ commit, offset, revision, search, graph: showGraph }); setShowDetails(true); }}>
          {commit.graph && <code className="git-review-graph-lanes" aria-hidden="true">{commit.graph.join("\n")}</code>}
          <span className="git-review-history-meta">
            <strong>{commit.subject || "No commit message"}</strong>
            <small><code className="git-review-short-id">{commit.short}</code> · <span className="git-review-author">{commit.author}</span> · <time dateTime={commit.date}>{commit.date.slice(0, 10)}</time></small>
            {commit.graph && references.some(ref => ref.oid === commit.oid) && <span className="git-review-graph-refs">
              {references.filter(ref => ref.oid === commit.oid).map((ref, index) => <span key={`${referenceValue(ref)}:${index}`} data-tag={ref.tag}>{ref.tag ? `Tag: ${ref.name}` : ref.name}</span>)}
            </span>}
          </span>
        </GitTextButton>)}
      </div>
      {(anchor || Boolean(history?.commits.length)) && <div className="git-review-history-pages" role="group" aria-label="History Pages">
        <button type="button" className="btn-icon" aria-label="First Page" title="First Page" disabled={!canNavigate || !offset}
          onClick={() => goToPage(0)}><ToolbarIcon name="chevronsLeft" /></button>
        <button type="button" className="btn-icon" aria-label="Previous Page" title="Previous Page" disabled={!canNavigate || !offset}
          onClick={() => goToPage(Math.max(0, offset - HISTORY_PAGE_SIZE))}><ToolbarIcon name="chevronLeft" /></button>
        <div className="git-review-page-summary">
          <span ref={pageLabel} tabIndex={-1} role="status"
            aria-label={totalPages === null ? `Page ${pageNumber}, total unknown` : `Page ${pageNumber} of ${totalPages}`}>{pageNumber}/{totalPages ?? "…"}</span>
          {diffPage !== undefined && diffOffset !== undefined && selected && <button type="button" className="git-review-button git-review-diff-page" disabled={!canNavigate}
            aria-label={`Go to the selected commit on page ${diffPage}`} title={`Go to the selected commit on page ${diffPage}`} onClick={() => {
              pageLabel.current?.focus({ preventScroll: true });
              if (otherList) {
                setSearch(selected.search);
                setGraph(Boolean(selected.graph));
                setPage({ anchor: anchor ?? history?.anchor ?? null, offset: diffOffset, revision });
                setShowDetails(false);
              } else goToPage(diffOffset);
            }}>Diff {diffPage}</button>}
        </div>
        <button type="button" className="btn-icon" aria-label="Next Page" title="Next Page" disabled={!canNavigate || history?.nextOffset == null}
          onClick={() => { if (history?.nextOffset != null) goToPage(history.nextOffset); }}><ToolbarIcon name="chevronRight" /></button>
        <button type="button" className="btn-icon" aria-label="Last Page" title="Last Page" disabled={!canNavigate || lastOffset === null || lastOffset === offset}
          onClick={() => { if (lastOffset !== null) goToPage(lastOffset); }}><ToolbarIcon name="chevronsRight" /></button>
      </div>}
    </>}
    details={current ? <CommitDetails key={current.oid} {...view} commit={current} scope={scopeOnly ? current.filePath ?? repository.scopePath : null}
      initialFile={restored?.oid === current.oid ? restored.file : undefined} initialParent={restored?.oid === current.oid ? restored.parent : undefined}
      transferFile={transferFile} compareBase={scopeOnly && !repository.directory ? compareBase : undefined}
      setCompareBase={scopeOnly && !repository.directory ? setCompareBase : undefined}
      commandOpen={commandOpen} toggleCommand={() => setCommandOpen(open => !open)} />
      : <p className="git-review-message">{result ? "Select a commit to view its details." : "Loading history…"}</p>}
  /></>;
}

export function GitReviewPanel({ port, workspace, location, initialView, initialSelection, attributedCommit, visible, hasUnsavedFile, openFile, returnToBrowser, openInEditor, onClose, wrap, setWrap, singleFile = false, followSource = false, followingSide, transferPending = false, sourceRevision, onCompareActive }: {
  port: GitReviewPort; location: GitLocation; initialView: GitReviewView; visible: boolean; hasUnsavedFile: boolean;
  workspace?: GitWorkspacePort;
  openFile: (location: GitLocation) => Promise<void>; returnToBrowser?: () => Promise<void>; onClose: () => void;
  openInEditor?: (view: GitReviewView, selection?: GitReviewSelection) => Promise<void>;
  initialSelection?: GitReviewSelection;
  attributedCommit?: GitCommit;
  wrap: boolean; setWrap: (value: boolean) => void;
  singleFile?: boolean;
  followSource?: boolean;
  followingSide?: 0 | 1;
  transferPending?: boolean;
  sourceRevision?: number;
  onCompareActive?: (active: boolean) => void;
}) {
  const [active, setActive] = useState<"changes" | "history" | "compare">(initialView === "history" || initialView === "compare" ? initialView : "changes");
  useEffect(() => { onCompareActive?.(active === "compare"); }, [active, onCompareActive]);
  const chooseInitialView = useRef(initialView !== "history" && initialView !== "compare" && initialSelection?.kind !== "changes");
  const [changesAvailability, setChangesAvailability] = useState<{ repository: GitRepository; available: boolean }>();
  const [visited, setVisited] = useState({ location, changes: active === "changes", history: active === "history", compare: active === "compare" });
  const keepChanges = active === "changes" || (visited.location === location && visited.changes);
  const keepHistory = active === "history" || (visited.location === location && visited.history);
  const keepCompare = active === "compare" || (visited.location === location && visited.compare);
  const [revision, setRevision] = useState({ changes: 0, history: 0, compare: 0 });
  const [checkRevision, checkHistoryTip] = useState(0);
  const [historyUpdateSlot, setHistoryUpdateSlot] = useState<HTMLSpanElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const focusRefresh = useCallback(() => refreshButton.current?.focus({ preventScroll: true }), []);
  const [identityRevision, rediscover] = useState(0);
  const [navigationError, setNavigationError] = useState("");
  const [workspaceAction, setWorkspaceAction] = useState<GitWorkspaceAction>();
  const [showStashes, setShowStashes] = useState(false);
  const [showBranches, setShowBranches] = useState(false);
  const [showUpstream, setShowUpstream] = useState(false);
  const [commitNotice, setCommitNotice] = useState<string>();
  const [branchNotice, setBranchNotice] = useState("");
  const [stashConflicts, setStashConflicts] = useState<string[]>();
  const changesSelection = useRef<() => GitReviewSelection | undefined>();
  const historySelection = useRef<() => GitReviewSelection | undefined>();
  const compareSelection = useRef<() => GitReviewSelection | undefined>();
  const visitedVisible = useRef(visible);
  const lastSourceRevision = useRef(sourceRevision);
  const changesNeedRefresh = useRef(false);
  const toggleWrap = () => {
    try { setWrap(!wrap); setNavigationError(""); }
    catch { setNavigationError("Could not save the Wrap Lines preference."); }
  };
  const panel = useRef<HTMLElement>(null);
  const load = useCallback(() => port.repository(location), [port, location]);
  const result = useGitQuery(load, identityRevision, true);
  const { key, name, repoNode, scopePath, directory, indexWrites } = result?.value ?? {};
  const repository = useMemo(() => key === undefined || name === undefined || repoNode === undefined
    || scopePath === undefined || directory === undefined ? undefined
    : { key, name, repoNode, scopePath, directory, indexWrites }, [key, name, repoNode, scopePath, directory, indexWrites]);
  const enabledWorkspace = workspace && (!workspace.indexOnly || repository?.indexWrites) ? workspace : undefined;
  const localWorkspace = enabledWorkspace?.indexOnly ? undefined : enabledWorkspace;
  const clean = changesAvailability && changesAvailability.repository === repository && !changesAvailability.available;
  const reportChanges = useCallback((available: boolean | undefined, unborn?: boolean) => {
    if (!repository) return;
    if (available === undefined) {
      setChangesAvailability(undefined);
      return;
    }
    setChangesAvailability(current => current?.repository === repository && current.available === available ? current : { repository, available });
    if (!chooseInitialView.current) return;
    chooseInitialView.current = false;
    if (available || unborn) return;
    setVisited({ location, changes: true, history: true, compare: false });
    setActive("history");
  }, [location, repository]);
  const refresh = useCallback((view: typeof active) => setRevision(current => ({ ...current, [view]: current[view] + 1 })), []);
  const recheck = useCallback(() => {
    rediscover(value => value + 1);
    if (active === "changes") refresh("changes");
    else {
      changesNeedRefresh.current = true;
      checkHistoryTip(value => value + 1);
    }
  }, [active, refresh]);
  useGitRefresh(port, visible ? location : undefined, recheck);
  useEffect(() => {
    if (sourceRevision !== lastSourceRevision.current && visible) recheck();
    lastSourceRevision.current = sourceRevision;
  }, [recheck, sourceRevision, visible]);
  useEffect(() => {
    const resumed = visible && !visitedVisible.current;
    visitedVisible.current = visible;
    if (!resumed) return;
    if (active === "changes") refresh("changes");
    else {
      changesNeedRefresh.current = true;
      checkHistoryTip(value => value + 1);
    }
  }, [active, refresh, visible]);
  useEffect(() => {
    if (!panel.current?.closest("[hidden]")) panel.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const root = panel.current;
    if (!visible || !root) return;
    const { ownerDocument } = root;
    const keepSelectionInPatch = () => {
      const selection = ownerDocument.getSelection();
      const anchor = selection?.anchorNode;
      const focus = selection?.focusNode;
      if (!selection || !anchor || !focus || !root.contains(anchor)) return;
      const patch = (anchor instanceof Element ? anchor : anchor.parentElement)?.closest(".git-review-patch");
      if (!patch || patch.contains(focus)) return;
      const bounds = ownerDocument.createRange();
      bounds.selectNodeContents(patch);
      // Compare boundary points to handle both drag directions and focus on an ancestor.
      const direction = bounds.comparePoint(focus, selection.focusOffset);
      if (direction) selection.extend(patch, direction < 0 ? 0 : patch.childNodes.length);
    };
    ownerDocument.addEventListener("selectionchange", keepSelectionInPatch);
    return () => ownerDocument.removeEventListener("selectionchange", keepSelectionInPatch);
  }, [visible]);
  const selectView = (view: typeof active) => {
    chooseInitialView.current = false;
    if (view === "changes" && changesNeedRefresh.current) {
      changesNeedRefresh.current = false;
      if (keepChanges) refresh("changes");
    }
    setVisited({ location, changes: keepChanges || view === "changes", history: keepHistory || view === "history", compare: keepCompare || view === "compare" });
    setActive(view);
  };
  const switchWindow = openInEditor
    ? () => openInEditor(singleFile && active === "changes" ? "diff" : active,
      (active === "changes" ? changesSelection : active === "history" ? historySelection : compareSelection).current?.())
    : returnToBrowser;
  const switchWindowLabel = openInEditor ? "Open Git Review in Editor" : "Return to File Browser";
  const scopeLabel = repository
    ? (singleFile || (repository.directory && repository.scopePath) ? repository.scopePath : repository.name)
    : followSource ? location.node : "";
  const scopeName = scopeLabel.split("/").filter(Boolean).slice(-1)[0] ?? scopeLabel;
  return <section ref={panel} tabIndex={-1} className="git-review" data-single-file={singleFile || undefined} aria-label={singleFile ? "File Git Review" : "Git Review"} onKeyDown={event => {
    if (!followSource && event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); }
  }}>
    <header className="git-review-heading">
      <div className="git-review-identity">
        <strong className="git-review-worktree" title={repository ? [repository.key, repository.scopePath].filter(Boolean).join("\n") : scopeLabel}>{scopeName || "Git Review"}</strong>
        {scopeLabel && <span className="git-review-context">{active === "compare" ? "Repository comparison" : followingSide === undefined ? "Git Review" : followingSide === 0 ? "Following left pane" : "Following right pane"}</span>}
      </div>
      <div className="git-review-actions">
        {(repository || followSource) && <nav className="git-review-nav" aria-label="Git Views">
          <button type="button" className="git-review-button" aria-pressed={active === "changes"}
            aria-description={clean ? "No changes in this scope" : undefined} title={clean ? "No changes in this scope" : undefined}
            onClick={() => selectView("changes")}>Changes{clean && <span className="git-review-clean-count" aria-hidden="true">0</span>}</button>
          <button type="button" className="git-review-button" aria-pressed={active === "history"} onClick={() => selectView("history")}>History</button>
          {repository && port.repositoryComparison && <button type="button" className="git-review-button" aria-pressed={active === "compare"} onClick={() => selectView("compare")}>Compare</button>}
        </nav>}
        {active === "history" && <span className="git-review-history-update-slot" ref={setHistoryUpdateSlot} />}
        {localWorkspace && repository && <button type="button" className="git-review-button" onClick={() => setShowStashes(true)}>Stashes</button>}
        {localWorkspace && repository && <button type="button" className="git-review-button" onClick={() => setShowBranches(true)}>Branches</button>}
        {localWorkspace && repository && <button type="button" className="git-review-button" onClick={() => setShowUpstream(true)}>Upstream</button>}
        <button ref={refreshButton} type="button" className="btn-icon" title="Refresh Git" aria-label="Refresh Git" onClick={() => {
          rediscover(value => value + 1);
          if (repository) refresh(active);
        }}><ToolbarIcon name="refresh" /></button>
        {switchWindow && <button type="button" className="btn-icon" aria-label={switchWindowLabel} title={switchWindowLabel} disabled={transferPending || (followSource && !repository)} onClick={() => {
          setNavigationError("");
          void switchWindow().catch(cause => setNavigationError(String(cause)));
        }}><ToolbarIcon name={openInEditor ? "editorWindow" : "folder"} /></button>}
        <button type="button" className="btn-icon" title="Close Git Review" aria-label="Close Git Review" onClick={onClose}><ToolbarIcon name="close" /></button>
      </div>
    </header>
    {navigationError && <p className="git-review-message" role="alert">{navigationError}</p>}
    {commitNotice && <p className="git-review-message" role="status">Committed {commitNotice.slice(0, 8)} <CopyGitText text={commitNotice} label="Copy New Commit ID" /></p>}
    {branchNotice && <p className="git-review-message" role="status">{branchNotice}</p>}
    {stashConflicts?.length ? <div className="git-review-message" role="alert">
      <span>Applying the stash left conflicts in {stashConflicts.join(", ")}. Git kept the original stash.</span>
      <button type="button" className="git-review-button" onClick={() => setStashConflicts(undefined)}>Dismiss</button>
    </div> : null}
    {hasUnsavedFile && <p className="git-review-buffer-note">The editor has unsaved changes. Git diffs use the working tree and index.</p>}
    <QueryFeedback result={result} label="working tree" quiet />
    {result?.value === null && <p className="git-review-message">There is no authorized Git working tree for this path.</p>}
    {repository && <>
      {keepChanges && <div className="git-review-view" hidden={active !== "changes"}>
        <GitChanges {...{ port, location, repository, openFile, wrap, toggleWrap, singleFile, followSource, initialSelection, transferPending, stashConflicts }} indexOnly={enabledWorkspace?.indexOnly}
          transfer={changesSelection} revision={revision.changes} focusDiff={singleFile || initialView === "diff"} onAvailability={reportChanges} onWorkspaceAction={enabledWorkspace ? setWorkspaceAction : undefined} />
      </div>}
      {keepHistory && <div className="git-review-view" hidden={active !== "history"}>
        <GitHistoryView key={JSON.stringify([location.rootId, location.node, repository.key])}
          {...{ port, location, repository, openFile, wrap, toggleWrap, singleFile, initialSelection, attributedCommit, transferPending, checkRevision, focusRefresh }}
          updateSlot={visible && active === "history" ? historyUpdateSlot : null} transfer={historySelection} revision={revision.history} />
      </div>}
      {keepCompare && port.repositoryComparison && <div className="git-review-view" hidden={active !== "compare"}>
        <GitCompareView key={JSON.stringify([location.rootId, repository.key])} comparison={port.repositoryComparison}
          {...{ location, repository, wrap, toggleWrap }} revision={revision.compare} transfer={compareSelection}
          initial={initialSelection?.kind === "compare" ? initialSelection : undefined} />
      </div>}
    </>}
    {visible && repository && workspace && showStashes && <GitStashDialog {...{ port, workspace, location, repository }} onClose={() => setShowStashes(false)}
      onAction={action => { setShowStashes(false); setWorkspaceAction(action); }} />}
    {visible && repository && workspace && showBranches && <GitBranchesDialog {...{ workspace, location, repository }} onClose={() => { setShowBranches(false); requestAnimationFrame(focusRefresh); }}
      onAction={action => { setShowBranches(false); setBranchNotice(""); setWorkspaceAction(action); }} />}
    {visible && repository && workspace && showUpstream && <GitUpstreamDialog canFastForward={repository.directory}
      onClose={() => { setShowUpstream(false); requestAnimationFrame(focusRefresh); }}
      onAction={action => { setShowUpstream(false); setBranchNotice(""); setWorkspaceAction(action); }} />}
    {visible && repository && enabledWorkspace && workspaceAction && <GitWorkspaceDialog workspace={enabledWorkspace} {...{ location, repository }} action={workspaceAction}
      onRefresh={() => refresh("changes")}
      onClose={() => { setWorkspaceAction(undefined); requestAnimationFrame(focusRefresh); }} onDone={({ commit, notice, conflicts, operation }) => {
        if (operation) {
          refresh("changes");
          checkHistoryTip(value => value + 1);
          return;
        }
        if (commit) setCommitNotice(commit);
        if (workspaceAction.kind === "applyStash") {
          setStashConflicts(conflicts);
          if (conflicts?.length) selectView("changes");
        }
        if (workspaceAction.kind === "createBranch") setBranchNotice(`Created branch ${workspaceAction.branch}.`);
        if (workspaceAction.kind === "renameBranch") setBranchNotice(`Renamed branch ${workspaceAction.branch} to ${workspaceAction.name}.`);
        if (workspaceAction.kind === "deleteBranch") setBranchNotice(`Deleted branch ${workspaceAction.branch}.`);
        if (workspaceAction.kind === "addWorktree") setBranchNotice(`Created worktree for ${workspaceAction.branch}.`);
        if (workspaceAction.kind === "removeWorktree") setBranchNotice(`Removed worktree ${workspaceAction.path}.`);
        if (workspaceAction.kind === "dropStash") {
          setStashConflicts(undefined);
          setBranchNotice("Deleted the reviewed stash.");
        }
        if (workspaceAction.kind === "resolveConflict") setBranchNotice(`Marked ${workspaceAction.path} as resolved and staged the saved result.`);
        if (workspaceAction.kind === "fetchUpstream") setBranchNotice("Fetched the configured upstream branch.");
        if (workspaceAction.kind === "pushUpstream") setBranchNotice("Pushed the reviewed commit. Fetch again to update the local tracking reference.");
        if (workspaceAction.kind === "fastForwardUpstream") {
          setBranchNotice(["Fast-forwarded to the reviewed upstream commit.", notice].filter(Boolean).join(" "));
          refresh("history");
        }
        if (workspaceAction.kind === "switchBranch") {
          setBranchNotice([`Switched to ${workspaceAction.branch}.`, notice].filter(Boolean).join(" "));
          refresh("history");
        }
        refresh("changes");
        checkHistoryTip(value => value + 1);
      }} />}
  </section>;
}
