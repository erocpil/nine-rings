import type { GitChange, GitCommit, GitConflictVersions, GitDiff, GitHistory, GitHistoryTip, GitLocation, GitRepository, GitRevisionComparison, GitReviewPort, GitReviewSelection, GitReviewView, GitStatus } from "../../../features/git-review/model";
import { subscribeNativeFileChanges } from "../../../lib/local-files/file-watch";
import type { GitWorkspacePort } from "../../../features/git-review/GitWorkspaceActions";
import type { SourceLineMark } from "../../../lib/source-line-marks";
import { isRemoteRoot } from "../remote-files";

export interface GitOpenRequest {
  sequence: number;
  location: GitLocation;
  view: GitReviewView;
  directory: boolean;
  directoryPath?: string;
  selection?: GitReviewSelection;
  attributedCommit?: GitCommit;
}

async function read<T>(location: GitLocation, repository: GitRepository, kind: string, fields = {}) {
  const { invoke } = await import("@tauri-apps/api/core");
  const result = await invoke<{ kind: string; value: T }>("workbench_git_read", {
    location, repositoryKey: repository.key, query: { kind, ...fields },
  });
  if (result.kind !== kind) throw new Error("The Git query returned an unexpected result type.");
  return result.value;
}

export const gitReviewPort: GitReviewPort = {
  repositoryComparison: {
    compareRefs: (location, repository) => read(location, repository, "compareRefs"),
    compareTrees: (location, repository, left, right) => read(location, repository, "compareTrees", { left, right }),
    compareCommits: (location, repository, left, right, rightSide, offset) => read(location, repository, "compareCommits", { left, right, rightSide, offset }),
    comparePatch: (location, repository, left, right, { path, oldPath }, expanded) => read(location, repository, "comparePatch", { left, right, path, oldPath, expanded }),
  },
  pollInterval: location => isRemoteRoot(location.rootId) ? 18_000 : 6_000,
  watch: location => async (signal, notify) => {
    if (isRemoteRoot(location.rootId)) return false;
    const { invoke } = await import("@tauri-apps/api/core");
    return subscribeNativeFileChanges(signal, notify,
      watchId => invoke<boolean>("workbench_git_watch", { location, watchId }).then(result => result === true),
      watchId => invoke("local_files_unwatch", { watchId }));
  },
  async repository(location) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<GitRepository | null>("workbench_git_repository", { location });
  },
  status: (location, repository, full, refresh) => read<GitStatus>(location, repository, "status", { full, refresh }),
  history: (location, repository, reference, offset, scopeOnly, search, graph) => read<GitHistory>(location, repository, "history", { reference, offset, scopeOnly, search, graph }),
  historyCount: (location, repository, anchor, scopeOnly, search) => read<number | null>(location, repository, "historyCount", { anchor, scopeOnly, search }),
  historyTip: (location, repository, reference) => read<GitHistoryTip | null>(location, repository, "historyTip", { reference }),
  commit: (location, repository, oid, parent) => read<GitChange[]>(location, repository, "commit", { oid, parent }),
  diff: (location, repository, kindOfDiff, { path, oldPath }, oid, expanded, parent) => read<GitDiff>(location, repository, "diff", {
    kindOfDiff, path, oldPath, oid, expanded, parent,
  }),
  compare: (location, repository, before, after) => read<GitRevisionComparison>(location, repository, "compare", { before, after }),
  conflict: (location, repository, path) => read<GitConflictVersions>(location, repository, "conflict", { path }),
};

export const gitWorkspacePort: GitWorkspacePort = {
  async prepare(location, repository, action) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke("workbench_git_prepare", { location, repositoryKey: repository.key, action });
  },
  async write(location, repository, action, expected, message) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke("workbench_git_write", { location, repositoryKey: repository.key, action, expected, message });
  },
  async stashes(location, repository) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke("workbench_git_stashes", { location, repositoryKey: repository.key });
  },
  async branches(location, repository) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke("workbench_git_branches", { location, repositoryKey: repository.key });
  },
  async revealWorktree(location, repository, node) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke("workbench_git_reveal_worktree", { location, repositoryKey: repository.key, node });
  },
};

export const remoteGitIndexPort: GitWorkspacePort = { ...gitWorkspacePort, indexOnly: true };

export const readGitBlame = (location: GitLocation, repository: GitRepository, line: number, revision: string) =>
  read<GitCommit | null>(location, repository, "blame", { line, revision });
export const readGitLineMarks = (location: GitLocation, repository: GitRepository, revision: string) =>
  read<SourceLineMark[]>(location, repository, "lineChanges", { revision });

export async function parkGitTabs(location: GitLocation, repository: GitRepository, revision: number, ids: readonly string[]) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("workbench_git_park_tabs", { location, repositoryKey: repository.key, revision, ids });
}

export async function openGitReview(location: GitLocation, view: GitReviewView, selection?: GitReviewSelection) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("workbench_git_open", { location, view, selection });
}

export async function gitOpenRequest() {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<GitOpenRequest | null>("workbench_git_request");
}

export async function listenGitOpen(notify: () => void) {
  const { listen } = await import("@tauri-apps/api/event");
  return listen("workbench:git-open", notify);
}

export interface GitInitTarget { location: GitLocation; path: string; ignoreExists: boolean }
export interface GitInitOptions { targets: GitInitTarget[]; existing: GitInitTarget | null }

export async function gitInitOptions(location: GitLocation) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<GitInitOptions>("workbench_git_init_options", { location });
}

export async function initializeGit(location: GitLocation, target: GitInitTarget, branch: string, ignore: boolean) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string | null>("workbench_git_initialize", {
    location, target: target.location, expectedPath: target.path, branch, ignore,
  });
}
