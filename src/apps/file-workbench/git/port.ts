import type { GitChange, GitDiff, GitDiffKind, GitHistory, GitLocation, GitRepository, GitReviewPort, GitReviewView, GitStatus } from "../../../features/git-review/model";

export interface GitOpenRequest {
  sequence: number;
  location: GitLocation;
  view: GitReviewView;
  directory: boolean;
  directoryPath?: string;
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
  async repository(location) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<GitRepository | null>("workbench_git_repository", { location });
  },
  status: (location, repository, full, refresh) => read<GitStatus>(location, repository, "status", { full, refresh }),
  history: (location, repository, reference, offset, scopeOnly) => read<GitHistory>(location, repository, "history", { reference, offset, scopeOnly }),
  historyCount: (location, repository, anchor, scopeOnly) => read<number | null>(location, repository, "historyCount", { anchor, scopeOnly }),
  commit: (location, repository, oid) => read<GitChange[]>(location, repository, "commit", { oid }),
  diff: (location, repository, kindOfDiff: GitDiffKind, change, oid) => read<GitDiff>(location, repository, "diff", {
    kindOfDiff, path: change.path, oldPath: change.oldPath, oid,
  }),
};

export async function openGitReview(location: GitLocation, view: GitReviewView) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("workbench_git_open", { location, view });
}

export async function gitOpenRequest() {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<GitOpenRequest | null>("workbench_git_request");
}

export async function listenGitOpen(notify: () => void) {
  const { listen } = await import("@tauri-apps/api/event");
  return listen("workbench:git-open", notify);
}
