import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ToolbarIcon } from "../../../components/ToolbarIcon";
import { gitBranch, gitStatusDetails, type GitLocation } from "../../../features/git-review/model";
import { useGitQuery } from "../../../features/git-review/useGitQuery";
import type { BrowserSettingsStore } from "../../../lib/local-files/browser-workspace-contract";
import { gitOpenRequest, gitReviewPort, listenGitOpen, type GitOpenRequest } from "./port";
import { useGitReviewEnabled } from "./settings";

const GitReviewPanel = lazy(() => import("../../../features/git-review/GitReviewPanel").then(module => ({ default: module.GitReviewPanel })));

export function useEditorGit({ settings, activeTab, tabs, hasUnsavedFile, openFile, returnToBrowser }: {
  settings: BrowserSettingsStore;
  activeTab?: string;
  tabs: readonly { key: string; file?: GitLocation }[];
  hasUnsavedFile: boolean;
  openFile: (location: GitLocation) => Promise<void>;
  returnToBrowser: () => Promise<void>;
}) {
  const enabled = useGitReviewEnabled(settings);
  const [requests, setRequests] = useState(() => new Map<string, GitOpenRequest>());
  const owner = activeTab ?? "";
  const activeFile = tabs.find(tab => tab.key === owner)?.file;
  const request = requests.get(owner);
  const rootId = activeFile?.rootId, node = activeFile?.node;
  const [revision, setRevision] = useState(0);
  const loadStatus = useCallback(async () => {
    const location = { rootId: rootId!, node: node! };
    const repository = await gitReviewPort.repository(location);
    if (!repository) return null;
    const status = await gitReviewPort.status(location, repository, false);
    return { repository, status, at: Date.now() };
  }, [rootId, node]);
  const summary = useGitQuery(enabled && rootId && node ? loadStatus : null, revision, true);
  useEffect(() => {
    if (!enabled || !rootId || !node) return;
    const refresh = () => { if (!document.hidden && document.hasFocus()) setRevision(value => value + 1); };
    const timer = window.setInterval(refresh, 6000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [enabled, rootId, node]);
  const ownerRef = useRef(owner);
  const [loadError, setLoadError] = useState(false);
  const seen = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { ownerRef.current = owner; }, [owner]);
  useEffect(() => {
    const allowed = new Set(tabs.map(tab => tab.key));
    setRequests(current => {
      const retained = [...current].filter(([key]) => key === "" || allowed.has(key));
      return retained.length === current.size ? current : new Map(retained);
    });
  }, [tabs]);
  useEffect(() => {
    if (!enabled) {
      setRequests(current => current.size ? new Map() : current);
      setLoadError(false);
      return;
    }
    let live = true;
    let stop: (() => void) | undefined;
    const receive = async () => {
      const request = await gitOpenRequest();
      if (!live || !request || request.sequence <= seen.current) return;
      seen.current = request.sequence;
      setLoadError(false);
      setRequests(current => new Map(current).set(ownerRef.current, request));
    };
    const report = () => { if (live) setLoadError(true); };
    void listenGitOpen(() => { void receive().catch(report); }).then(unlisten => {
      if (!live) return unlisten();
      stop = unlisten;
      return receive();
    }).catch(report);
    return () => { live = false; stop?.(); };
  }, [enabled]);
  const close = (key: string, closing: GitOpenRequest, destination?: GitLocation) => setRequests(current => {
    if (current.get(key) !== closing) return current;
    const next = new Map(current);
    next.delete(key);
    if (destination) {
      const tab = tabs.find(({ file }) => file?.rootId === destination.rootId && file.node === destination.node);
      if (tab && current.get(tab.key) === requests.get(tab.key)) next.delete(tab.key);
    }
    return next;
  });
  const reviewing = enabled && Boolean(request);
  const details = summary?.value;
  const fileChange = details?.status.changes.find(change =>
    change.path === details.repository.scopePath || change.oldPath === details.repository.scopePath ||
    (change.working === "?" && change.path.endsWith("/") && details.repository.scopePath.startsWith(change.path)));
  const fileState = fileChange ? [
    fileChange.conflict ? "Merge conflict" : fileChange.working === "?" ? "Untracked" : `Index: ${fileChange.index} · Working tree: ${fileChange.working}`,
    fileChange.oldPath ? `Renamed from: ${fileChange.oldPath}` : "",
  ].filter(Boolean).join("\n") : "Git status: Clean";
  const tooltip = details ? gitStatusDetails(details.repository, details.status, [
    `File: ${details.repository.scopePath}`, fileState, hasUnsavedFile ? "Unsaved edits in this tab" : "",
  ].filter(Boolean), details.at) : summary?.error ?? (summary?.value === null ? "This file is outside an authorized Git working tree." : activeFile?.node);
  return {
    reviewing,
    button: enabled && (request || activeFile) && <button ref={trigger} type="button" className="git-browser-summary git-editor-summary" aria-label="Git Review"
      data-tooltip-label={details?.repository.name ?? "Git Review"} data-tooltip-detail={tooltip} data-tooltip-always="true" aria-expanded={reviewing}
      onClick={() => {
        if (request) close(owner, request);
        else if (activeFile) setRequests(current => new Map(current).set(owner, { sequence: 0, location: activeFile, view: "changes" }));
      }}><ToolbarIcon name="history" /><span>Git</span>{details && <span className="git-browser-branch">{gitBranch(details.status)}</span>}</button>,
    notice: enabled && loadError && <div className="git-review-request-notice" lang="en">
      <span role="alert">Could not receive the Git Review request from File Workbench.</span>
      <button type="button" className="btn-icon" aria-label="Dismiss Git Review error" onClick={() => setLoadError(false)}><ToolbarIcon name="close" /></button>
    </div>,
    panel: enabled && [...requests].map(([key, review]) => <div key={key} hidden={key !== owner} className="git-review-editor-slot" lang="en">
      <Suspense fallback={<p role="status">Opening Git Review…</p>}>
        <GitReviewPanel key={`${review.sequence}:${review.location.rootId}:${review.location.node}`} port={gitReviewPort} location={review.location} initialView={review.view}
          visible={key === owner} hasUnsavedFile={hasUnsavedFile} openFile={async location => { await openFile(location); close(key, review, location); }}
          returnToBrowser={async () => { await returnToBrowser(); close(key, review); }} onClose={() => {
            close(key, review);
            requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
          }} />
      </Suspense>
    </div>),
  };
}
