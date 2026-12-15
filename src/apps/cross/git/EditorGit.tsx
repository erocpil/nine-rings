import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ToolbarIcon } from "../../../components/ToolbarIcon";
import { gitBranch, gitChangeCounts, gitChangeInScope, gitStatusDetails, type GitCommit, type GitLocation, type GitRepository } from "../../../features/git-review/model";
import type { GitWorkspaceReceipt } from "../../../features/git-review/GitWorkspaceActions";
import { useGitQuery } from "../../../features/git-review/useGitQuery";
import { useGitRefresh } from "../../../features/git-review/useGitRefresh";
import type { BrowserSettingsStore } from "../../../lib/local-files/browser-workspace-contract";
import { lockLocalOperation } from "../../../lib/local-files/operation-lock";
import { GitSetup, useGitSetupRevision } from "./GitSetup";
import { GitDirectorySummary, GitStatusMarks, gitStatusLabels } from "./GitDirectorySummary";
import { gitOpenRequest, gitReviewPort, gitWorkspacePort, listenGitOpen, readGitBlame, readGitLineMarks, remoteGitIndexPort, type GitOpenRequest } from "./port";
import { useGitReviewEnabled, useGitReviewWrapping } from "./settings";
import { isRemoteRoot } from "../remote-files";

const GitReviewPanel = lazy(() => import("../../../features/git-review/GitReviewPanel").then(module => ({ default: module.GitReviewPanel })));
const directoryReviewKey = ({ rootId, node }: GitLocation) => `git-directory:${JSON.stringify([rootId, node])}`;

function useGitStatus(location?: GitLocation, refreshToken = 0, full = false) {
  const rootId = location?.rootId, node = location?.node;
  const [revision, setRevision] = useState(0);
  const load = useCallback(async (queryRevision: number | string) => {
    const location = { rootId: rootId!, node: node! };
    const repository = await gitReviewPort.repository(location);
    if (!repository) return null;
    try {
      const status = await gitReviewPort.status(location, repository, full, queryRevision !== "0:0");
      return { repository, status, readAt: Date.now() };
    } catch (cause) {
      return { repository, error: String(cause), readAt: Date.now() };
    }
  }, [rootId, node, full]);
  useGitRefresh(gitReviewPort, location, () => setRevision(value => value + 1));
  return useGitQuery(rootId && node !== undefined ? load : null, `${refreshToken}:${revision}`, true);
}

function EditorDirectoryGit({ location, revision, open, setup }: {
  location: GitLocation; revision: number; open: () => void; setup: (location: GitLocation, path: string) => void;
}) {
  const result = useGitStatus(location, revision, true);
  const details = result?.value;
  if (!result || (isRemoteRoot(location.rootId) && !details)) return null;
  return <footer className="file-browser-pane-status workbench-tree-git-status">
    <GitSetup key={directoryReviewKey(location)} location={location} available={details === null} failure={result.error} open={setup}>
      {details?.repository.directory && <GitDirectorySummary {...details} scope={details.repository.scopePath} compact onClick={open} />}
    </GitSetup>
  </footer>;
}

export function useEditorGit({ settings, activeTab, documentSelection, tabs, suspended, hasUnsavedFile, openFile, returnToBrowser, assertPathClean, withWorktreeTabs, holdDirectorySelection }: {
  settings: BrowserSettingsStore;
  activeTab?: string;
  documentSelection?: string;
  tabs: readonly { id: string; key: string; file?: GitLocation }[];
  suspended: boolean;
  hasUnsavedFile: boolean;
  openFile: (location: GitLocation) => Promise<string>;
  returnToBrowser: () => Promise<void>;
  assertPathClean: (rootId: string, node: string) => Promise<void>;
  withWorktreeTabs: (location: GitLocation, repository: GitRepository, run: () => Promise<GitWorkspaceReceipt>) => Promise<GitWorkspaceReceipt>;
  holdDirectorySelection: boolean;
}) {
  const enabled = useGitReviewEnabled(settings);
  const wrapping = useGitReviewWrapping(settings);
  const workspace = useMemo<typeof gitWorkspacePort>(() => ({ ...gitWorkspacePort, async write(location, repository, action, expected, message) {
    const node = action.kind === "addWorktree" || action.kind === "removeWorktree" ? action.path : repository.repoNode;
    const write = () => gitWorkspacePort.write(location, repository, action, expected, message);
    if (!["createStash", "applyStash", "switchBranch", "addWorktree", "removeWorktree", "fastForwardUpstream"].includes(action.kind)) return write();
    const lease = lockLocalOperation(location.rootId, node);
    try {
      await assertPathClean(location.rootId, node);
      return await (action.kind === "switchBranch" || action.kind === "fastForwardUpstream" ? withWorktreeTabs(location, repository, write) : write());
    } finally { lease.release(); }
  } }), [assertPathClean, withWorktreeTabs]);
  const [{ requests, selectedDirectory }, setReviews] = useState<{ requests: Map<string, GitOpenRequest>; selectedDirectory?: string }>(() => ({ requests: new Map() }));
  const setRequests = useCallback((update: (current: Map<string, GitOpenRequest>) => Map<string, GitOpenRequest>) => {
    setReviews(current => {
      const requests = update(current.requests);
      return requests === current.requests ? current : { ...current, requests };
    });
  }, []);
  const selectDirectory = useCallback((id?: string) => {
    setReviews(current => current.selectedDirectory === id ? current : { ...current, selectedDirectory: id });
  }, []);
  const [incoming, setIncoming] = useState<{ fileId: string; request: GitOpenRequest }>();
  const activeDirectory = enabled ? selectedDirectory : undefined;
  const owner = activeDirectory ?? activeTab ?? "";
  const activeFile = tabs.find(tab => tab.key === activeTab)?.file;
  const request = requests.get(owner);
  const directoryReview = request?.directory ? request : undefined;
  const statusLocation = directoryReview?.location ?? activeFile;
  const setupRevision = useGitSetupRevision(enabled);
  const summary = useGitStatus(enabled && !suspended ? statusLocation : undefined, setupRevision);
  const openDirectory = (location: GitLocation, directoryPath?: string) => {
    if (!enabled || suspended) return;
    const key = directoryReviewKey(location);
    setReviews(current => {
      if (current.requests.has(key)) return { ...current, selectedDirectory: key };
      const review: GitOpenRequest = { sequence: 0, location, directoryPath, view: "changes", directory: true };
      return { requests: new Map(current.requests).set(key, review), selectedDirectory: key };
    });
  };
  const previousSelection = useRef(documentSelection);
  const [loadError, setLoadError] = useState(false);
  const seen = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!suspended && !holdDirectorySelection && previousSelection.current !== undefined && previousSelection.current !== documentSelection) {
      selectDirectory();
    }
    previousSelection.current = documentSelection;
  }, [documentSelection, selectDirectory, suspended, holdDirectorySelection]);
  useEffect(() => {
    if (!incoming || !enabled) return;
    const target = tabs.find(tab => tab.id === incoming.fileId);
    if (!target) return;
    setRequests(current => new Map(current).set(target.key, incoming.request));
    setIncoming(undefined);
  }, [incoming, tabs, enabled, setRequests]);
  useEffect(() => {
    const allowed = new Set(tabs.map(tab => tab.key));
    setRequests(current => {
      const retained = [...current].filter(([key, review]) => review.directory || allowed.has(key));
      return retained.length === current.size ? current : new Map(retained);
    });
  }, [tabs, setRequests]);
  useEffect(() => {
    if (!enabled) {
      setReviews(current => current.requests.size || current.selectedDirectory ? { requests: new Map() } : current);
      setIncoming(undefined);
      setLoadError(false);
      return;
    }
    let live = true;
    let stop: (() => void) | undefined;
    let pending = false, reading = false;
    const report = () => { if (live) setLoadError(true); };
    const receive = async () => {
      pending = true;
      if (reading) return;
      reading = true;
      try {
        while (live && pending) {
          pending = false;
          try {
            const next = await gitOpenRequest();
            if (!live || !next || next.sequence <= seen.current) continue;
            seen.current = next.sequence;
            setLoadError(false);
            if (next.directory) {
              const key = directoryReviewKey(next.location);
              setReviews(current => ({ requests: new Map(current.requests).set(key, next), selectedDirectory: key }));
            } else {
              const fileId = await openFile(next.location);
              if (!live) continue;
              selectDirectory();
              setIncoming({ fileId, request: next });
            }
          } catch { report(); }
        }
      } finally { reading = false; }
    };
    void listenGitOpen(() => { void receive().catch(report); }).then(unlisten => {
      if (!live) return unlisten();
      stop = unlisten;
      return receive();
    }).catch(report);
    return () => { live = false; stop?.(); };
  }, [enabled, openFile, selectDirectory]);
  const closeDirectories = (ids: readonly string[]) => {
    const removed = new Set(ids.filter(id => requests.get(id)?.directory));
    if (!removed.size) return;
    setReviews(current => {
      const next = new Map(current.requests);
      for (const id of removed) if (next.get(id) === requests.get(id)) next.delete(id);
      if (next.size === current.requests.size) return current;
      const selected = current.selectedDirectory;
      return { requests: next, selectedDirectory: selected && !next.has(selected)
        ? (activeTab ? undefined : [...next].find(([, review]) => review.directory)?.[0]) : selected };
    });
  };
  const close = (key: string, closing: GitOpenRequest, destination?: string) => {
    if (closing.directory) closeDirectories([key]);
    setRequests(current => {
      if (!closing.directory && current.get(key) !== closing) return current;
      const next = new Map(current);
      if (!closing.directory) next.delete(key);
      const tab = destination && tabs.find(tab => tab.id === destination);
      if (tab && current.get(tab.key) === requests.get(tab.key)) next.delete(tab.key);
      return next.size === current.size ? current : next;
    });
  };
  const reviewing = enabled && !suspended && Boolean(request);
  const details = summary?.value;
  const repository = details?.repository;
  const blameRoot = activeFile?.rootId, blameNode = activeFile?.node;
  const readBlame = useCallback((line: number, revision: string) => {
    if (!repository || blameRoot === undefined || blameNode === undefined) return Promise.reject(new Error("No Git file selected."));
    return readGitBlame({ rootId: blameRoot, node: blameNode }, repository, line, revision);
  }, [blameRoot, blameNode, repository]);
  const marksKey = details?.status?.head;
  const readMarks = useCallback((revision: string) => {
    if (marksKey === undefined || !repository || blameRoot === undefined || blameNode === undefined) return Promise.resolve([]);
    return readGitLineMarks({ rootId: blameRoot, node: blameNode }, repository, revision);
  }, [blameRoot, blameNode, repository, marksKey]);
  const openAttributedCommit = (commit: GitCommit) => {
    if (activeFile) setRequests(current => new Map(current).set(owner, {
      sequence: 0, location: activeFile, view: "history", directory: false, attributedCommit: commit,
    }));
  };
  const fileChange = details?.status?.changes.find(change =>
    change.path === details.repository.scopePath || change.oldPath === details.repository.scopePath ||
    (change.working === "?" && change.path.endsWith("/") && details.repository.scopePath.startsWith(change.path)));
  const fileState = fileChange ? [
    fileChange.conflict ? "Merge conflict" : fileChange.working === "?" ? "Untracked" : `Index: ${fileChange.index} · Working tree: ${fileChange.working}`,
    fileChange.oldPath ? `Renamed from: ${fileChange.oldPath}` : "",
  ].filter(Boolean).join("\n") : "Git status: Clean";
  const counts = gitChangeCounts(details?.repository.directory
    ? details.status?.changes.filter(change => gitChangeInScope(change, details.repository.scopePath)) ?? []
    : fileChange ? [fileChange] : []);
  const statusLabels = gitStatusLabels(counts);
  const tooltip = details?.status ? gitStatusDetails(details.repository, details.status, [
    details.repository.directory ? `Directory: ${details.repository.scopePath || "."}` : `File: ${details.repository.scopePath}`,
    details.repository.directory ? `Repository: ${details.status.changes.length} changed` : fileState,
    ...statusLabels,
    !directoryReview && hasUnsavedFile ? "Unsaved edits in this tab" : "",
  ].filter(Boolean), details.readAt) : details?.error ?? summary?.error ?? (summary?.value === null ? "This path is outside an authorized Git working tree." : statusLocation?.node);
  const reviewHints = useRef(new WeakMap<GitOpenRequest, string>());
  useLayoutEffect(() => {
    if (request && details?.status && tooltip) reviewHints.current.set(request, tooltip);
  }, [details?.status, request, tooltip]);
  const tabTooltip = (id: string, path?: string) => {
    const review = requests.get(id);
    if (!enabled || !review) return undefined;
    const info = id === owner && details?.status ? tooltip : reviewHints.current.get(review);
    return [`${review.directory ? "Directory" : "File"} path: ${path || review.location.node || "."}`,
      info ?? (id === owner ? summary?.error ?? details?.error : undefined)].filter(Boolean).join("\n");
  };
  const directoryTabs = useMemo(() => enabled ? [...requests].flatMap(([id, review]) => {
    if (!review.directory) return [];
    const path = review.directoryPath ?? review.location.node;
    const name = path.split(/[\\/]/).filter(Boolean).pop() ?? (path || "Repository");
    return [{ id, name: `Git: ${name}`, path, directoryReview: true as const }];
  }) : [], [enabled, requests]);
  return {
    reviewing,
    lineBlame: enabled && !suspended && !reviewing && activeFile && !isRemoteRoot(activeFile.rootId) && repository && !repository.directory
      ? { read: readBlame, marks: readMarks, open: openAttributedCommit } : undefined,
    activeDirectory,
    directoryTabs,
    selectDirectory,
    revealFileTree: () => {
      const fileReview = activeTab ? requests.get(activeTab) : undefined;
      if (fileReview && activeTab) close(activeTab, fileReview);
      selectDirectory();
    },
    closeDirectories,
    tabTooltip,
    directoryFooter: enabled && !reviewing ? (location: GitLocation, path: string | undefined, revision: number) =>
      <EditorDirectoryGit location={location} revision={revision + setupRevision} setup={openDirectory} open={() => openDirectory(location, path)} /> : undefined,
    button: enabled && (request || summary) && statusLocation && <GitSetup key={owner} location={statusLocation} open={openDirectory}
      available={!request && summary?.value === null} failure={!request ? summary?.error : undefined}>
      <button ref={trigger} type="button" className="git-browser-summary git-editor-summary" lang="en" aria-label="Git Review"
      aria-description={details?.status && [gitBranch(details.status), ...(statusLabels.length ? statusLabels : ["Clean"])].join(" · ")}
      data-tooltip-label={details?.repository.name ?? "Git Review"} data-tooltip-detail={tooltip} data-tooltip-always="true" aria-expanded={reviewing}
      onClick={() => {
        if (request) close(owner, request);
        else if (activeFile) setRequests(current => new Map(current).set(owner, { sequence: 0, location: activeFile, view: "changes", directory: false }));
      }}><ToolbarIcon name="history" /><span>{details?.error ? "Git ⚠" : "Git"}</span>{details?.status && <>
        <span className="git-browser-branch">{gitBranch(details.status)}</span>
        <GitStatusMarks counts={counts} singleFile={!details.repository.directory} />
      </>}</button>
    </GitSetup>,
    notice: enabled && loadError && <div className="git-review-request-notice" lang="en">
      <span role="alert">Could not receive the Git Review request from Cross.</span>
      <button type="button" className="btn-icon" aria-label="Dismiss Git Review error" onClick={() => setLoadError(false)}><ToolbarIcon name="close" /></button>
    </div>,
    panel: enabled && [...requests].map(([key, review]) => <div key={key} hidden={!reviewing || key !== owner} className="git-review-editor-slot" lang="en">
      <Suspense fallback={<p role="status">Opening Git Review…</p>}>
        <GitReviewPanel sourceRevision={setupRevision} key={`${review.sequence}:${review.location.rootId}:${review.location.node}`} port={gitReviewPort} workspace={isRemoteRoot(review.location.rootId) ? remoteGitIndexPort : workspace} location={review.location} initialView={review.view} initialSelection={review.selection} attributedCommit={review.attributedCommit}
          {...wrapping} visible={reviewing && key === owner} hasUnsavedFile={key === owner && !review.directory && hasUnsavedFile}
          openFile={async location => { const destination = await openFile(location); close(key, review, destination); }}
          returnToBrowser={async () => { await returnToBrowser(); close(key, review); }} onClose={() => {
            close(key, review);
            requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
          }} />
      </Suspense>
    </div>),
  };
}
