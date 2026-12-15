import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { FileBrowserPaneExtension, FileBrowserPreviewSource } from "../../../components/FileBrowserPaneExtension";
import type { BrowserWorkspaceHost } from "../../../lib/local-files/browser-workspace-contract";
import { worktreeNode, type GitChange, type GitLocation, type GitRepository, type GitStatus } from "../../../features/git-review/model";
import { useGitRefresh } from "../../../features/git-review/useGitRefresh";
import { GitSetup, useGitSetupRevision } from "./GitSetup";
import { GitDirectorySummary } from "./GitDirectorySummary";
import { gitReviewPort, openGitReview } from "./port";
import { useGitReviewEnabled, useGitReviewWrapping } from "./settings";
import { openWorkbenchEditor } from "../editor-window";
import "../../../features/git-review/git-review.css";

type Snapshot = { status?: GitStatus; error?: string; byNode: Map<string, GitChange>; readAt: number };
type Worktree = { rootId: string; repository: GitRepository; snapshot: Snapshot };
type ReviewTarget = { location: GitLocation; singleFile: boolean };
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

function FollowingGitReview({ initial, source, side, revision, close, wrap, setWrap }: {
  initial: ReviewTarget;
  source: FileBrowserPreviewSource;
  side: 0 | 1;
  revision: number;
  close: () => void;
  wrap: boolean;
  setWrap: (value: boolean) => void;
}) {
  const { tabId, directory, item } = source;
  const rootId = directory?.rootId;
  const node = item && !item.link ? item.id : directory?.node;
  const singleFile = Boolean(item && !item.link && !item.directory);
  const sourceKey = JSON.stringify([tabId, rootId, directory?.node, node, singleFile, source.selectionRevision]);
  const [comparing, setComparing] = useState(false);
  const [followed, setFollowed] = useState({ sourceKey, target: initial });
  const target = followed.target;
  useEffect(() => {
    if (comparing || followed.sourceKey === sourceKey || rootId === undefined || node === undefined) return;
    const timer = window.setTimeout(() => {
      setFollowed(current => ({ sourceKey, target: current.target.location.rootId === rootId
        && current.target.location.node === node && current.target.singleFile === singleFile
        ? current.target : { location: { rootId, node }, singleFile } }));
    }, 120);
    return () => window.clearTimeout(timer);
  }, [comparing, followed.sourceKey, sourceKey, rootId, node, singleFile]);
  if (!directory) return <div className="git-review-message" lang="en">
    <p role="status">Choose an authorized directory to review Git changes.</p>
    <button type="button" className="git-review-button" onClick={close}>Close Git Review</button>
  </div>;
  return <Suspense fallback={<p role="status">Opening Git Review…</p>}>
    <GitReviewPanel port={gitReviewPort} location={target.location} initialView="changes" visible singleFile={target.singleFile} followSource followingSide={side}
      transferPending={!comparing && followed.sourceKey !== sourceKey} sourceRevision={revision} onCompareActive={setComparing}
      wrap={wrap} setWrap={setWrap} hasUnsavedFile={false} openInEditor={(view, selection) => openGitReview(target.location, view, selection)} onClose={close}
      openFile={({ rootId, node }) => openWorkbenchEditor({ rootId, rootName: "", node: { id: node, name: node.split("/").pop() ?? node, directory: false, size: 0 } })} />
  </Suspense>;
}

function GitDirectory({ location, revision, worktree, load, reviewOpen, toggleReview, reportError, missing, failure, open }: {
  missing: boolean; failure?: string; open: (target: GitLocation) => void;
  location: GitLocation;
  revision: string;
  worktree?: Worktree;
  load: (location: GitLocation, refresh?: boolean) => Promise<void>;
  reviewOpen: boolean;
  toggleReview: () => void;
  reportError: (message: string) => void;
}) {
  const { rootId, node } = location;
  const lastRevision = useRef(revision);
  useEffect(() => {
    const refresh = lastRevision.current !== revision;
    lastRevision.current = revision;
    void load({ rootId, node }, refresh).catch(() => {});
  }, [rootId, node, revision, load]);
  useGitRefresh(gitReviewPort, location, () => { void load({ rootId, node }, true).catch(() => {}); });
  return <GitSetup key={locationKey(location)} location={location} available={missing} failure={failure} open={open}>
    {worktree ? <KnownGitDirectory {...{ location, worktree, reviewOpen, toggleReview, reportError }} /> : reviewOpen ? <button type="button" className="git-browser-summary" lang="en"
    aria-label="Git Review" aria-expanded="true" onClick={toggleReview}>Git Review</button> : null}
  </GitSetup>;
}

function KnownGitDirectory({ location, worktree, reviewOpen, toggleReview, reportError }: {
  location: GitLocation;
  worktree: Worktree;
  reviewOpen: boolean;
  toggleReview: () => void;
  reportError: (message: string) => void;
}) {
  const { node } = location;
  const { snapshot: { status, error, readAt }, repository } = worktree;
  const scope = node === repository.repoNode ? "" : node.slice(repository.repoNode ? repository.repoNode.length + 1 : 0);
  return <GitDirectorySummary {...{ repository, scope, status, error, readAt }} expanded={reviewOpen}
    shortcutHint="⌘-click to open Git Review in Editor" onClick={event => {
      if (event.button === 0 && event.metaKey) {
        void openGitReview(location, "changes").catch(error => reportError(`Could not open Git Review in Editor: ${String(error)}`));
      } else {
        toggleReview();
      }
    }} />;
}

export function useBrowserGit({ settings, subscribeMutations }: Pick<BrowserWorkspaceHost, "settings" | "subscribeMutations">): FileBrowserPaneExtension | undefined {
  const enabled = useGitReviewEnabled(settings);
  const wrapping = useGitReviewWrapping(settings);
  const setupRevision = useGitSetupRevision(enabled);
  const [claims, setClaims] = useState(new Map<string, string | null | { error: string }>());
  const [worktrees, setWorktrees] = useState(new Map<string, Worktree>());
  const [review, setReview] = useState<{ target: ReviewTarget; source: 0 | 1; id: number }>();
  const [revision, setRevision] = useState(0);
  const nextReviewId = useRef(0);
  const closeReview = useCallback(() => setReview(undefined), []);
  const openReview = (source: 0 | 1, location: GitLocation, singleFile: boolean) => {
    setReview({ source, target: { location, singleFile }, id: ++nextReviewId.current });
  };
  const snapshots = useRef(new Map<string, Snapshot>());
  const pending = useRef(new Map<string, { startedAt: number; snapshot: Promise<Snapshot> }>());
  const generation = useRef(0);
  useEffect(() => {
    if (enabled) return subscribeMutations(() => setRevision(value => value + 1));
  }, [enabled, subscribeMutations]);
  useEffect(() => {
    if (enabled) return;
    generation.current++;
    snapshots.current.clear();
    pending.current.clear();
    setClaims(current => current.size ? new Map() : current);
    setWorktrees(current => current.size ? new Map() : current);
    setReview(undefined);
  }, [enabled]);

  const load = useCallback(async (location: GitLocation, refresh = false) => {
    const epoch = generation.current;
    const requestedAt = performance.now();
    const id = locationKey(location);
    let repository: GitRepository | null;
    try { repository = await gitReviewPort.repository(location); }
    catch (cause) {
      if (generation.current === epoch) setClaims(current => remember(current, id, { error: String(cause) }, 128));
      return;
    }
    if (generation.current !== epoch) return;
    const key = repository ? worktreeKey(location.rootId, repository) : null;
    setClaims(current => current.get(id) === key ? current : remember(current, id, key, 128));
    if (!key || !repository) return;

    let request = pending.current.get(key);
    if (refresh && request && request.startedAt < requestedAt) {
      await request.snapshot;
      if (generation.current !== epoch) return;
      request = pending.current.get(key);
    }
    const cached = snapshots.current.get(key);
    if (!request && (refresh || !cached || Date.now() - cached.readAt > 1500)) {
      const query = gitReviewPort.status(location, repository, false, refresh).then(status => ({
        status, readAt: Date.now(),
        byNode: new Map(status.changes.map(change => [worktreeNode(repository, change.path).replace(/\/$/, ""), change])),
      }), error => ({
        status: cached?.status, error: String(error), byNode: cached?.byNode ?? new Map(), readAt: cached?.readAt ?? Date.now(),
      }));
      request = { startedAt: performance.now(), snapshot: query };
      pending.current.set(key, request);
    }
    const snapshot = request ? await request.snapshot : cached;
    if (generation.current !== epoch || !snapshot) return;
    if (pending.current.get(key) === request) pending.current.delete(key);
    if (snapshots.current.get(key) !== snapshot) snapshots.current = remember(snapshots.current, key, snapshot, 32);
    setWorktrees(current => current.get(key)?.snapshot === snapshot ? current
      : remember(current, key, { rootId: location.rootId, repository, snapshot }, 32));
  }, []);

  if (!enabled) return undefined;

  const findWorktree = (location: GitLocation) => {
    const claim = claims.get(locationKey(location));
    if (claim !== undefined) return typeof claim === "string" ? worktrees.get(claim) : undefined;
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
    oppositePane: review && { source: review.source, close: closeReview, content: source =>
      <FollowingGitReview key={review.id} initial={review.target} source={source} side={review.source} revision={revision + setupRevision} close={closeReview} {...wrapping} /> },
    directory: (location, listingRevision, side, reportError) => {
      const id = locationKey(location);
      const claim = claims.get(id);
      const reviewOpen = review?.source === side;
      return <GitDirectory missing={!reviewOpen && claim === null}
        failure={!reviewOpen && claim && typeof claim === "object" ? claim.error : undefined}
        open={target => openReview(side, target, false)}
        {...{ location, load, reportError, reviewOpen }} revision={`${listingRevision}:${setupRevision}`} worktree={findWorktree(location)}
        toggleReview={() => reviewOpen ? closeReview() : openReview(side, location, false)} />;
    },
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
    fileActions: (location, item, _side, reportError) => {
      if (!findWorktree(location) || item.link) return [];
      const target = { rootId: location.rootId, node: item.id };
      return [{ label: "Open Git Review in Editor", separator: true, run: () => {
        void openGitReview(target, item.directory ? "changes" : "diff")
          .catch(error => reportError(`Could not open Git Review in Editor: ${String(error)}`));
      } }];
    },
  };
}
