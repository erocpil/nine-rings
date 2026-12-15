import type { SubscribeFileChanges } from "../../lib/local-files/file-watch";

export interface GitLocation {
  rootId: string;
  node: string;
}

export interface GitRepository {
  key: string;
  name: string;
  repoNode: string;
  scopePath: string;
  directory: boolean;
  indexWrites?: boolean;
}

export interface GitChange {
  path: string;
  oldPath: string | null;
  index: string;
  working: string;
  conflict: boolean;
  addressable: boolean;
}

export interface GitStatus {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  changes: GitChange[];
  merge?: { remaining: number; unavailable: string | null };
}

export type GitChangeCounts = Record<"conflict" | "staged" | "working" | "untracked", number>;

export function gitChangeCounts(changes: readonly GitChange[]): GitChangeCounts {
  const counts = { conflict: 0, staged: 0, working: 0, untracked: 0 };
  for (const change of changes) {
    if (change.conflict) counts.conflict++;
    else if (change.working === "?") counts.untracked++;
    else {
      if (change.index !== ".") counts.staged++;
      if (change.working !== ".") counts.working++;
    }
  }
  return counts;
}

export interface GitCommit {
  oid: string;
  short: string;
  author: string;
  date: string;
  subject: string;
  parents?: string[];
  graph?: string[];
  filePath?: string;
}

export interface GitHistory {
  commits: GitCommit[];
  references: { oid: string; name: string; tag?: boolean }[];
  nextOffset: number | null;
  anchor: string | null;
  totalCommits: number | null;
  headBranch?: string;
}

export interface GitHistoryTip {
  oid: string | null;
  branch?: string;
}

export interface GitHistorySearch {
  field: "message" | "author" | "id";
  term: string;
  since?: string;
  until?: string;
}

export interface GitDiff {
  patch: string;
  text: string | null;
  summary?: string;
  limitBytes?: number;
}

export interface GitRevisionFile { oid: string; path: string }

export interface GitRevisionComparison {
  before: string | null;
  after: string | null;
  summary: string | null;
}

export interface GitConflictText { text: string | null; note: string | null }
export interface GitConflictVersions {
  base: GitConflictText | null;
  ours: GitConflictText | null;
  theirs: GitConflictText | null;
  working: GitConflictText | null;
}

export type GitReviewView = "changes" | "diff" | "history" | "compare";
export type GitDiffKind = "staged" | "working" | "untracked" | "commit";
export type GitFileSelection = Pick<GitChange, "path" | "oldPath">;
export interface GitCompareEndpoint { oid: string; label: string }
export interface GitCompareRefs { head: string | null; branch: string; references: GitHistory["references"] }
export interface GitCompareTrees { leftCount: number; rightCount: number; changes: GitChange[] }
export interface GitRepositoryComparison { left: GitCompareEndpoint; right: GitCompareEndpoint }
export interface GitComparePort {
  compareRefs(location: GitLocation, repository: GitRepository): Promise<GitCompareRefs>;
  compareTrees(location: GitLocation, repository: GitRepository, left: string, right: string): Promise<GitCompareTrees>;
  compareCommits(location: GitLocation, repository: GitRepository, left: string, right: string, rightSide: boolean, offset: number): Promise<GitCommit[]>;
  comparePatch(location: GitLocation, repository: GitRepository, left: string, right: string, file: GitFileSelection, expanded: boolean): Promise<GitDiff>;
}
export type GitReviewSelection =
  | ({ kind: "compare"; file?: GitFileSelection } & GitRepositoryComparison)
  | { kind: "changes"; scopeOnly: boolean; mode: Exclude<GitDiffKind, "commit">; file: GitFileSelection }
  | { kind: "history"; scopeOnly: boolean; anchor: string; offset: number; oid: string;
      reference?: GitHistory["references"][number]; file?: GitFileSelection; search?: GitHistorySearch; parent?: string; graph?: boolean; headBranch?: string };

export interface GitReviewPort {
  repositoryComparison?: GitComparePort;
  watch?(location: GitLocation): SubscribeFileChanges;
  pollInterval?(location: GitLocation): number;
  repository(location: GitLocation): Promise<GitRepository | null>;
  status(location: GitLocation, repository: GitRepository, full: boolean, refresh?: boolean): Promise<GitStatus>;
  history(location: GitLocation, repository: GitRepository, reference: string | null, offset: number, scopeOnly: boolean, search?: GitHistorySearch, graph?: boolean): Promise<GitHistory>;
  historyCount(location: GitLocation, repository: GitRepository, anchor: string, scopeOnly: boolean, search?: GitHistorySearch): Promise<number | null>;
  historyTip(location: GitLocation, repository: GitRepository, reference?: Pick<GitHistory["references"][number], "name" | "tag">): Promise<GitHistoryTip | null>;
  commit(location: GitLocation, repository: GitRepository, oid: string, parent?: string): Promise<GitChange[]>;
  diff(location: GitLocation, repository: GitRepository, mode: GitDiffKind, file: GitFileSelection, oid?: string, expanded?: boolean, parent?: string): Promise<GitDiff>;
  compare(location: GitLocation, repository: GitRepository, before: GitRevisionFile, after: GitRevisionFile): Promise<GitRevisionComparison>;
  conflict(location: GitLocation, repository: GitRepository, path: string): Promise<GitConflictVersions>;
}

export function gitBranch(status: GitStatus) {
  if (!status.head) return status.branch ? `${status.branch} (no commits yet)` : "No commits yet";
  return status.branch ?? `Detached HEAD · ${status.head.slice(0, 8)}`;
}

export function worktreeNode(repository: GitRepository, path: string) {
  return repository.repoNode ? `${repository.repoNode}/${path}` : path;
}

export function gitChangeInScope(change: GitChange, scope: string) {
  return !scope || [change.path, change.oldPath].some(path => path === scope || path?.startsWith(`${scope}/`));
}

export function gitStatusDetails(repository: GitRepository, status: GitStatus, notes: string[], refreshedAt: number) {
  return [
    repository.key, `Branch: ${gitBranch(status)}`,
    `HEAD: ${status.head ?? "No commits yet"}`,
    status.upstream && `Upstream: ${status.upstream} · ahead ${status.ahead} · behind ${status.behind}`,
    ...notes, `Updated: ${new Date(refreshedAt).toLocaleTimeString()}`,
  ].filter(Boolean).join("\n");
}

// Readable POSIX shell equivalents. These strings are displayed/copied only.
export function gitDirectoryCommand(path: string, ...args: string[]) {
  const quote = (arg: string) => /^[\w@%+=:,./-]+$/.test(arg) ? arg : "'" + arg.replace(/'/g, "'\\''") + "'";
  return ["git", "-C", path, ...args].map(quote).join(" ");
}

export function gitCommand(repository: GitRepository, ...args: string[]) {
  return gitDirectoryCommand(repository.key, "--literal-pathspecs", ...args);
}
