import type { MouseEventHandler } from "react";
import { gitBranch, gitChangeCounts, gitChangeInScope, gitStatusDetails, type GitChangeCounts, type GitRepository, type GitStatus } from "../../../features/git-review/model";

const statusKinds = [
  { kind: "conflict", symbol: "!", label: "conflict" },
  { kind: "staged", symbol: "S", label: "staged" },
  { kind: "working", symbol: "W", label: "unstaged" },
  { kind: "untracked", symbol: "?", label: "untracked" },
] as const;

export function gitStatusLabels(counts: GitChangeCounts) {
  return statusKinds.filter(({ kind }) => counts[kind] > 0).map(({ kind, label }) => `${counts[kind]} ${label}`);
}

export function GitStatusMarks({ counts, singleFile = false }: { counts: GitChangeCounts; singleFile?: boolean }) {
  const states = statusKinds.filter(({ kind }) => counts[kind] > 0);
  return states.length > 0 && <span className="git-status-marks" aria-hidden="true">
    {states.map(({ kind, symbol }) => <span key={kind} className="git-status-mark" data-git-state={kind}>
      {symbol}{!singleFile && counts[kind]}
    </span>)}
  </span>;
}

export function GitDirectorySummary({ repository, scope, status, error, readAt, expanded, compact = false, shortcutHint, onClick }: {
  repository: GitRepository;
  scope: string;
  status?: GitStatus;
  error?: string;
  readAt: number;
  expanded?: boolean;
  compact?: boolean;
  shortcutHint?: string;
  onClick: MouseEventHandler<HTMLButtonElement>;
}) {
  const branch = status ? gitBranch(status) : null;
  const changes = status?.changes.filter(change => gitChangeInScope(change, scope));
  const counts = gitChangeCounts(changes ?? []);
  const collapsed = scope && status?.changes.some(change => change.working === "?" && change.path.endsWith("/") && scope.startsWith(change.path));
  const message = changes ? (changes.length ? `${changes.length} changed` : collapsed ? "Untracked tree" : "Clean") : "Status unavailable";
  const labels = gitStatusLabels(counts);
  const details = [branch, message, ...labels].filter(Boolean).join(" · ");
  const extraDetails = [error, shortcutHint].filter((value): value is string => Boolean(value));
  return <button type="button" className="git-browser-summary" lang="en" aria-label={compact ? "Open Directory Git Review" : "Git Review"} aria-expanded={expanded} aria-description={details}
    data-tooltip-label={repository.name} data-tooltip-always={compact || undefined} data-tooltip-detail={status ? gitStatusDetails(repository, status, [
      `Repository: ${status.changes.length} changed`, scope ? `Directory: ${scope} · ${message}` : message,
      ...labels,
      ...(collapsed ? ["Git grouped the untracked folders. Open Changes for the file list."] : []), ...extraDetails,
    ], readAt) : extraDetails.join("\n")} onClick={onClick}>
    {branch && <span className="git-browser-branch">{branch}</span>}
    <span className="git-browser-total" data-git-state={changes?.length ? undefined : collapsed ? "untracked" : status ? "clean" : undefined}>{message}</span>
    <GitStatusMarks counts={counts} />
  </button>;
}
