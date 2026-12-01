import { useCallback, useEffect, useState } from "react";
import type { FileBrowserPaneExtension } from "../../../components/FileBrowserPaneExtension";
import type { BrowserSettingsStore } from "../../../lib/local-files/browser-workspace-contract";
import { gitBranch, worktreeNode, type GitLocation, type GitRepository, type GitStatus } from "../../../features/git-review/model";
import { useGitQuery } from "../../../features/git-review/useGitQuery";
import { gitReviewPort, openGitReview } from "./port";
import { useGitReviewEnabled } from "./settings";
import "../../../features/git-review/git-review.css";

type Snapshot = { repository: GitRepository; status?: GitStatus; byNode: Map<string, string> };

function key(location: GitLocation) {
  return JSON.stringify([location.rootId, location.node]);
}

function GitDirectory({ location: input, revision, publish, report }: {
  location: GitLocation; revision: string; publish: (key: string, snapshot: Snapshot | null) => void; report: (message: string) => void;
}) {
  const { rootId, node } = input;
  const [cycle, setCycle] = useState(0);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState !== "hidden") setCycle(value => value + 1); };
    const interval = window.setInterval(refresh, 6000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(interval); window.removeEventListener("focus", refresh); };
  }, []);
  const load = useCallback(async () => {
    const location = { rootId, node };
    const repository = await gitReviewPort.repository(location);
    if (!repository) return null;
    try {
      const status = await gitReviewPort.status(location, repository, false);
      return { repository, status, error: "" };
    } catch (error) { return { repository, error: String(error) }; }
  }, [rootId, node]);
  const result = useGitQuery(load, `${revision}:${cycle}`);
  const [last, setLast] = useState<{ key: string; repository: GitRepository; status?: GitStatus; error: string }>();
  const location = { rootId, node };
  const id = key(location);
  useEffect(() => {
    if (!result) return;
    const value = result.value;
    if (!value) {
      publish(id, null);
      setLast(undefined);
      return;
    }
    setLast({ key: id, ...value });
    const byNode = new Map<string, string>();
    for (const change of value.status?.changes ?? []) {
      const marker = change.conflict ? "!" : change.working === "?" ? "?" : change.index !== "." && change.working !== "."
        ? change.index + change.working : change.working !== "." ? change.working : change.index;
      byNode.set(worktreeNode(value.repository, change.path), marker);
    }
    publish(id, { repository: value.repository, status: value.status, byNode });
  }, [id, publish, result]);
  const value = last?.key === id ? last : undefined;
  if (!value) return null;
  const summary = value.status ? `${gitBranch(value.status)} · ${value.status.changes.length} changed` : "Status unavailable";
  return <div className="git-browser-summary" lang="en">
    <button type="button" className="git-review-button" aria-label="Open Git Review in Editor" title={value.error || summary}
      onClick={() => void openGitReview(location, "changes").catch(cause => report(String(cause)))}>
      <span>Git · {summary}</span>
    </button>
  </div>;
}

export function useBrowserGit(settings: BrowserSettingsStore, report: (error: string) => void): FileBrowserPaneExtension | undefined {
  const enabled = useGitReviewEnabled(settings);
  const [values, setValues] = useState(new Map<string, Snapshot>());
  const publish = useCallback((key: string, snapshot: Snapshot | null) => setValues(current => {
    if (!snapshot && !current.has(key)) return current;
    const next = new Map(current);
    next.delete(key);
    if (snapshot) next.set(key, snapshot);
    if (next.size > 32) next.delete(next.keys().next().value!);
    return next;
  }), []);
  useEffect(() => { if (!enabled) setValues(current => current.size ? new Map() : current); }, [enabled]);
  if (!enabled) return undefined;
  return {
    directory: (location, revision) => <GitDirectory key={key(location)} {...{ location, revision, publish, report }} />,
    fileBadge: (location, item) => {
      if (item.link) return null;
      const marker = values.get(key(location))?.byNode.get(item.id);
      const label = marker === "!" ? "Conflict" : marker === "?" ? "Untracked" : marker?.length === 2 ? "Staged and unstaged changes" : "Git change";
      return marker && <span className="git-browser-mark" title={label} aria-label={label}>{marker}</span>;
    },
    fileActions: (location, item) => {
      if (!values.get(key(location)) || item.link) return [];
      const target = { rootId: location.rootId, node: item.id };
      const open = (view: "changes" | "diff" | "history") => { void openGitReview(target, view).catch(cause => report(String(cause))); };
      return item.directory ? [{ label: "View Directory Git Changes", run: () => open("changes") }] : [
        { label: "View Git Diff", separator: true, run: () => open("diff") },
        { label: "View File History", run: () => open("history") },
      ];
    },
  };
}
