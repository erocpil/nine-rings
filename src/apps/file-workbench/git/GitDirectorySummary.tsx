import { gitBranch, gitChangeInScope, gitStatusDetails, type GitRepository, type GitStatus } from "../../../features/git-review/model";

export function GitDirectorySummary({ repository, scope, status, error, readAt, expanded, compact = false, onClick }: {
  repository: GitRepository;
  scope: string;
  status?: GitStatus;
  error?: string;
  readAt: number;
  expanded?: boolean;
  compact?: boolean;
  onClick: () => void;
}) {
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
  const collapsed = scope && status?.changes.some(change => change.working === "?" && change.path.endsWith("/") && scope.startsWith(change.path));
  const message = changes ? (changes.length ? `${changes.length} changed` : collapsed ? "Untracked tree" : "Clean") : "Status unavailable";
  const labels = [
    { kind: "conflict", count: counts.conflict, label: "conflict" },
    { kind: "staged", count: counts.staged, label: "staged" },
    { kind: "working", count: counts.working, label: "unstaged" },
    { kind: "untracked", count: counts.untracked, label: "untracked" },
  ].filter(item => item.count > 0);
  const details = [branch, message, ...labels.map(item => `${item.count} ${item.label}`)].filter(Boolean).join(" · ");
  return <button type="button" className="git-browser-summary" lang="en" aria-label={compact ? "Open Directory Git Review" : "Git Review"} aria-expanded={expanded} aria-description={details}
    data-tooltip-label={repository.name} data-tooltip-always={compact || undefined} data-tooltip-detail={status ? gitStatusDetails(repository, status, [
      `Repository: ${status.changes.length} changed`, scope ? `Directory: ${scope} · ${message}` : message,
      ...labels.map(item => `${item.count} ${item.label}`),
      ...(collapsed ? ["Git grouped the untracked folders. Open Changes for the file list."] : []), ...(error ? [error] : []),
    ], readAt) : error} onClick={onClick}>
    {branch && <span className="git-browser-branch">{branch}</span>}
    {compact && branch && <span aria-hidden="true">·</span>}
    <span className="git-browser-count git-browser-total">{message}</span>
    {!compact && labels.map(({ kind, count, label }) => <span key={kind} className="git-browser-count" data-git-state={kind}>{count} {label}</span>)}
  </button>;
}
