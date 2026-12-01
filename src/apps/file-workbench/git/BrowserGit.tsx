import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { FileBrowserPaneExtension } from "../../../components/FileBrowserPaneExtension";
import type { BrowserSettingsStore } from "../../../lib/local-files/browser-workspace-contract";
import { gitBranch, gitChangeInScope, gitStatusDetails, worktreeNode, type GitChange, type GitLocation, type GitRepository, type GitReviewView, type GitStatus } from "../../../features/git-review/model";
import { gitReviewPort, openGitReview } from "./port";
import { useGitReviewEnabled } from "./settings";
import { openWorkbenchEditor } from "../editor-window";
import "../../../features/git-review/git-review.css";

type Snapshot = { status?: GitStatus; error?: string; byNode: Map<string, GitChange>; readAt: number };
type Worktree = { rootId: string; repository: GitRepository; snapshot: Snapshot };
const GitReviewPanel = lazy(() => import("../../../features/git-review/GitReviewPanel").then(module => ({ default: module.GitReviewPanel })));

const locationKey = ({ rootId, node }: GitLocation) => JSON.stringify([rootId, node]);
const worktreeKey = (rootId: string, repository: GitRepository) => JSON.stringify([rootId, repository.key, repository.repoNode]);
const containsPath = (parent: string, path: string) => !parent || path === parent || path.startsWith(`${parent}/`);

function remember<T>(current: Map<string, T>, key: string, value: T, limit: number) {
  const next = new Map(current);
  next.delete(key);
  next.set(key, value);
  if (next.size > limit) {
    const oldest = next.keys().next();
    if (!oldest.done) next.delete(oldest.value);
  }
  return next;
}

function GitDirectory({ location, revision, worktree, load, openReview }: {
  location: GitLocation;
  revision: string;
  worktree?: Worktree;
  load: (location: GitLocation) => Promise<void>;
  openReview: () => void;
}) {
  const { rootId, node } = location;
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "hidden") void load({ rootId, node }).catch(() => {});
    };
    refresh();
    const interval = window.setInterval(refresh, 6000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(interval); window.removeEventListener("focus", refresh); };
  }, [rootId, node, revision, load]);
  if (!worktree) return null;
  const { snapshot: { status, error, readAt }, repository } = worktree;
  const scope = node === repository.repoNode ? "" : node.slice(repository.repoNode ? repository.repoNode.length + 1 : 0);
  const branch = status ? gitBranch(status) : null;
  const changes = status?.changes.filter(change => gitChangeInScope(change, scope));
  const counts = { conflict: 0, staged: 0, working: 0, untracked: 0 };
  for (const change of changes ?? []) {
    if (change.conflict) counts.conflict++;
    else if (change.working === "?") counts.untracked++;
    else {
      if (change.index !== ".") counts.staged++;
      if (change.working !== ".") counts.working++;
    }
  }
  const message = changes ? (changes.length ? `${changes.length} changed` : "Clean") : "Status unavailable";
  const labels = [
    { kind: "conflict", count: counts.conflict, label: "conflict" },
    { kind: "staged", count: counts.staged, label: "staged" },
    { kind: "working", count: counts.working, label: "unstaged" },
    { kind: "untracked", count: counts.untracked, label: "untracked" },
  ].filter(item => item.count > 0);
  const details = [branch, message, ...labels.map(item => `${item.count} ${item.label}`)].filter(Boolean).join(" · ");
  return <button type="button" className="git-browser-summary" lang="en" aria-label="Open Git Review in Other Pane" aria-description={details}
    data-tooltip-label={repository.name} data-tooltip-detail={status ? gitStatusDetails(repository, status, [
      `Repository: ${status.changes.length} changed`, scope ? `Directory: ${scope} · ${message}` : message,
      ...labels.map(item => `${item.count} ${item.label}`), ...(error ? [error] : []),
    ], readAt) : error} onClick={openReview}>
    {branch && <span className="git-browser-branch">{branch}</span>}
    <span className="git-browser-count git-browser-total">{message}</span>
    {labels.map(({ kind, count, label }) => <span key={kind} className="git-browser-count" data-git-state={kind}>{count} {label}</span>)}
  </button>;
}

export function useBrowserGit(settings: BrowserSettingsStore, report: (error: string) => void): FileBrowserPaneExtension | undefined {
  const enabled = useGitReviewEnabled(settings);
  const [claims, setClaims] = useState(new Map<string, string | null>());
  const [worktrees, setWorktrees] = useState(new Map<string, Worktree>());
  const [review, setReview] = useState<{ location: GitLocation; view: GitReviewView; source: 0 | 1; singleFile: boolean }>();
  const closeReview = useCallback(() => setReview(undefined), []);
  const snapshots = useRef(new Map<string, Snapshot>());
  const pending = useRef(new Map<string, Promise<Snapshot>>());
  const generation = useRef(0);
  useEffect(() => {
    if (enabled) return;
    generation.current++;
    snapshots.current.clear();
    pending.current.clear();
    setClaims(current => current.size ? new Map() : current);
    setWorktrees(current => current.size ? new Map() : current);
    setReview(undefined);
  }, [enabled]);

  const load = useCallback(async (location: GitLocation) => {
    const epoch = generation.current;
    const repository = await gitReviewPort.repository(location);
    if (generation.current !== epoch) return;
    const id = locationKey(location);
    const key = repository ? worktreeKey(location.rootId, repository) : null;
    setClaims(current => current.get(id) === key ? current : remember(current, id, key, 128));
    if (!key || !repository) return;

    let request = pending.current.get(key);
    const cached = snapshots.current.get(key);
    if (!request && (!cached || Date.now() - cached.readAt > 1500)) {
      const query = gitReviewPort.status(location, repository, false).then(status => ({
        status, readAt: Date.now(),
        byNode: new Map(status.changes.map(change => [worktreeNode(repository, change.path).replace(/\/$/, ""), change])),
      }), error => ({
        status: cached?.status, error: String(error), byNode: cached?.byNode ?? new Map(), readAt: Date.now(),
      }));
      pending.current.set(key, query);
      request = query;
    }
    const snapshot = request ? await request : cached;
    if (generation.current !== epoch || !snapshot) return;
    if (pending.current.get(key) === request) pending.current.delete(key);
    if (snapshots.current.get(key) !== snapshot) snapshots.current = remember(snapshots.current, key, snapshot, 32);
    setWorktrees(current => current.get(key)?.snapshot === snapshot ? current
      : remember(current, key, { rootId: location.rootId, repository, snapshot }, 32));
  }, []);

  if (!enabled) return undefined;

  const findWorktree = (location: GitLocation) => {
    const claim = claims.get(locationKey(location));
    if (claim !== undefined) return claim ? worktrees.get(claim) : undefined;
    // While the native service resolves a newly opened directory, only reuse a
    // known enclosing working tree from the same grant. A nested repository
    // discovered by the native service takes precedence.
    let enclosing: Worktree | undefined;
    for (const worktree of worktrees.values()) {
      if (worktree.rootId === location.rootId && containsPath(worktree.repository.repoNode, location.node)
        && (!enclosing || worktree.repository.repoNode.length > enclosing.repository.repoNode.length)) enclosing = worktree;
    }
    return enclosing;
  };
  return {
    oppositePane: review && { source: review.source, close: closeReview, content: <Suspense fallback={<p role="status">Opening Git Review…</p>}>
      <GitReviewPanel key={JSON.stringify(review)} port={gitReviewPort} location={review.location} initialView={review.view} visible singleFile={review.singleFile}
        hasUnsavedFile={false} openInEditor={view => openGitReview(review.location, view)} onClose={closeReview}
        openFile={({ rootId, node }) => openWorkbenchEditor({ rootId, rootName: "", node: { id: node, name: node.split("/").pop() ?? node, directory: false, size: 0 } })} />
    </Suspense> },
    directory: (location, revision, side) => <GitDirectory {...{ location, revision, load }} worktree={findWorktree(location)}
      openReview={() => setReview({ location, view: "changes", source: side, singleFile: false })} />,
    fileBadge: (location, item) => {
      if (item.link) return null;
      const change = findWorktree(location)?.snapshot.byNode.get(item.id);
      if (!change) return null;
      const marks = change.conflict ? [["conflict", "!", "Conflict"]] : change.working === "?" ? [["untracked", "?", "Untracked"]]
        : [["staged", change.index, "Staged changes"], ["working", change.working, "Unstaged changes"]].filter(([, code]) => code !== ".");
      return <span className="git-browser-marks" title={marks.map(([, , label]) => label).join(" · ")}>
        {marks.map(([kind, code, label]) => <span key={kind} className="git-browser-mark" data-git-state={kind} aria-label={label}>{code}</span>)}
      </span>;
    },
    fileActions: (location, item, side) => {
      if (!findWorktree(location) || item.link) return [];
      const target = { rootId: location.rootId, node: item.id };
      const open = (view: GitReviewView) => { void openGitReview(target, view).catch(cause => report(String(cause))); };
      return item.directory ? [{ label: "View Directory Git Changes", run: () => open("changes") }] : [
        { label: "View Git Diff", separator: true, run: () => open("diff") },
        { label: "View File History", run: () => open("history") },
        { label: "View Git Diff in Other Pane", separator: true, run: () => setReview({ location: target, view: "diff", source: side, singleFile: true }) },
        { label: "View File History in Other Pane", run: () => setReview({ location: target, view: "history", source: side, singleFile: true }) },
      ];
    },
  };
}
