import { useCallback, useState } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import type { GitChange, GitFileSelection, GitLocation, GitRepository, GitReviewPort } from "./model";
import { GitPatch } from "./GitPatch";
import { useGitQuery } from "./useGitQuery";

export type GitWorkspaceAction = ({ kind: "stage" | "unstage" } & GitFileSelection) | { kind: "commit" }
  | { kind: "stageFiles" | "unstageFiles"; files: GitFileSelection[] }
  | { kind: "resolveConflict"; path: string }
  | { kind: "fetchUpstream" | "fastForwardUpstream" | "pushUpstream" }
  | { kind: "createStash"; includeUntracked: boolean } | { kind: "applyStash" | "dropStash"; oid: string }
  | { kind: "stageHunk" | "unstageHunk"; path: string; hunk: number }
  | { kind: "createBranch" | "switchBranch"; branch: string }
  | { kind: "renameBranch"; branch: string; name: string } | { kind: "deleteBranch"; branch: string }
  | { kind: "addWorktree"; branch: string; path: string } | { kind: "removeWorktree"; path: string };

export interface GitStash { oid: string; date: string; title: string; untracked?: string | null }

interface GitWorktree { location: GitLocation | null; path: string | null; branch: string | null; head: string | null; removable?: boolean }
export interface GitBranches { current: string; branches: { name: string; oid: string }[]; worktrees: GitWorktree[] }
export interface GitWorkspaceReceipt { commit?: string | null; notice?: string; conflicts?: string[] }

export interface GitWorkspacePort {
  prepare(location: GitLocation, repository: GitRepository, action: GitWorkspaceAction): Promise<{ revision: string; head: string | null; changes: GitChange[]; patch?: string; detail?: string; resolution?: string }>;
  write(location: GitLocation, repository: GitRepository, action: GitWorkspaceAction, expected: string, message?: string): Promise<GitWorkspaceReceipt>;
  stashes(location: GitLocation, repository: GitRepository): Promise<GitStash[]>;
  branches(location: GitLocation, repository: GitRepository): Promise<GitBranches>;
  revealWorktree(location: GitLocation, repository: GitRepository, node: string): Promise<void>;
}

const actionTitles = {
  stage: "Stage File", unstage: "Unstage File", commit: "Commit Staged Changes",
  stageFiles: "Stage Selected Files", unstageFiles: "Unstage Selected Files",
  resolveConflict: "Mark Resolved",
  fetchUpstream: "Fetch Upstream", fastForwardUpstream: "Fast-Forward to Fetched Upstream", pushUpstream: "Push to Upstream",
  createStash: "Create Stash", applyStash: "Apply Stash", dropStash: "Delete Stash", stageHunk: "Stage Hunk", unstageHunk: "Unstage Hunk",
  createBranch: "Create Branch", switchBranch: "Switch Branch", renameBranch: "Rename Branch", deleteBranch: "Delete Branch",
  addWorktree: "Create Worktree", removeWorktree: "Remove Worktree",
};

export function GitWorkspaceDialog({ workspace, location, repository, action, onClose, onDone }: {
  workspace: GitWorkspacePort;
  location: GitLocation;
  repository: GitRepository;
  action: GitWorkspaceAction;
  onClose(): void;
  onDone(result: GitWorkspaceReceipt): void;
}) {
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [untracked, setUntracked] = useState(false);
  const load = useCallback(() => workspace.prepare(location, repository, action.kind === "createStash" ? { ...action, includeUntracked: untracked } : action), [action, location, repository, untracked, workspace]);
  const preview = useGitQuery(load, attempt, false);
  const commit = action.kind === "commit";
  const createStash = action.kind === "createStash";
  const applyStash = action.kind === "applyStash";
  const batch = action.kind === "stageFiles" || action.kind === "unstageFiles";
  const title = actionTitles[action.kind];
  const close = () => { if (!busy) onClose(); };
  return <WorkspaceDialog title={title} onClose={close} dismissOnBackdrop={false}>
    <div className="git-workspace-content">
      <p className="git-workspace-path">{repository.key}</p>
      <p>{commit ? "Review the entire index. The commit will record the staged versions."
        : createStash || applyStash ? "Save or resolve your drafts and close files in this worktree first. Applying a stash keeps the original record."
        : action.kind === "dropStash" ? "Permanently remove the reviewed entry from the stash list."
        : action.kind === "createBranch" ? "Create a local branch at the reviewed HEAD and stay on the current branch."
        : action.kind === "switchBranch" ? "Switch with a clean working tree and index. The editor will reopen affected clean tabs whose files still exist."
        : action.kind === "renameBranch" ? "Rename the selected local branch and preserve its commits."
        : action.kind === "deleteBranch" ? "Delete the selected local branch after checking that its commits are included in the current HEAD."
        : action.kind === "addWorktree" ? "Check out the selected local branch in a new directory within this grant."
        : action.kind === "removeWorktree" ? "Remove this linked checkout directory. Its local branch remains available."
        : batch ? "Review the explicit selection below. This updates the index and preserves working files and drafts."
        : action.kind === "resolveConflict" ? "Review and stage the saved result for this file. Other conflicts remain in the index."
        : action.kind === "fetchUpstream" ? "Fetch the configured upstream branch and update its local tracking reference."
        : action.kind === "fastForwardUpstream" ? "Move the current branch to the reviewed fetched commit. The Editor reopens affected clean tabs after the update."
        : action.kind === "pushUpstream" ? "Send the reviewed local commit to this configured upstream branch. Git will reject a non-fast-forward push."
        : "This changes the index. Your working files and editor drafts are preserved."}</p>
      {createStash && <label><input type="checkbox" checked={untracked} disabled={busy} onChange={event => { setError(""); setUntracked(event.target.checked); }} /> Include Untracked Files</label>}
      {!preview && <p role="status">Reading Git state…</p>}
      {preview?.value?.detail && <p className="git-workspace-detail">{preview.value.detail}</p>}
      {Boolean(preview?.value?.changes.length) && <ul className="git-workspace-files" aria-label={commit ? "All Staged Files" : "Selected Files"}>
        {preview?.value?.changes.map(file => <li key={file.path}>{file.oldPath && `${file.oldPath} → `}{file.path}</li>)}
      </ul>}
      {preview?.value?.patch && <div className="git-workspace-preview"><GitPatch patch={preview.value.patch} wrap /></div>}
      {preview?.value?.resolution !== undefined && <pre className="git-resolution-preview" aria-label="Saved Resolution" tabIndex={0}>{preview.value.resolution}</pre>}
      {(commit || createStash) && <label className="git-workspace-field">{commit ? "Commit Message" : "Stash Description"}
        {commit ? <textarea className="settings-input" rows={4} value={message} disabled={busy} onChange={event => setMessage(event.target.value)} />
          : <input className="settings-input" value={message} maxLength={256} disabled={busy} onChange={event => setMessage(event.target.value)} />}
      </label>}
      {(error || preview?.error) && <p role="alert">{error || preview?.error}</p>}
      <div className="git-review-actions">
        <button type="button" disabled={busy || !preview?.value || Boolean(error) || ((commit || createStash) && !message.trim())} onClick={() => {
          if (!preview?.value) return;
          setBusy(true);
          void workspace.write(location, repository, createStash ? { ...action, includeUntracked: untracked } : action, preview.value.revision, commit || createStash ? message : undefined).then(result => {
            onDone(result);
            onClose();
          }, cause => setError(String(cause))).finally(() => setBusy(false));
        }}>{busy ? "Working…" : title}</button>
        {(error || preview?.error) && <button type="button" disabled={busy} onClick={() => { setError(""); retry(value => value + 1); }}>Review Again</button>}
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
      </div>
    </div>
  </WorkspaceDialog>;
}

export function GitUpstreamDialog({ canFastForward, onClose, onAction }: {
  canFastForward: boolean; onClose(): void; onAction(action: GitWorkspaceAction): void;
}) {
  return <WorkspaceDialog title="Upstream" onClose={onClose}>
    <div className="git-workspace-content">
      <p>Choose an operation for the upstream configured on the current local branch. The confirmation shows the destination and commits.</p>
      {!canFastForward && <p>Open Git Review for a directory to fast-forward the local branch.</p>}
      <div className="git-review-actions">
        <button type="button" onClick={() => onAction({ kind: "fetchUpstream" })}>Fetch Upstream</button>
        <button type="button" disabled={!canFastForward} onClick={() => onAction({ kind: "fastForwardUpstream" })}>Fast-Forward to Fetched Upstream</button>
        <button type="button" onClick={() => onAction({ kind: "pushUpstream" })}>Push to Upstream</button>
      </div>
    </div>
  </WorkspaceDialog>;
}

export function GitBranchesDialog({ workspace, location, repository, onClose, onAction }: {
  workspace: GitWorkspacePort; location: GitLocation; repository: GitRepository;
  onClose(): void; onAction(action: GitWorkspaceAction): void;
}) {
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [destination, setDestination] = useState("");
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const load = useCallback(() => workspace.branches(location, repository), [location, repository, workspace]);
  const result = useGitQuery(load);
  const list = result?.value;
  const occupied = new Set(list?.worktrees.flatMap(tree => tree.branch ? [tree.branch] : []));
  const available = list?.branches.some(branch => branch.name === selected) && !occupied.has(selected) && selected !== list.current;
  return <WorkspaceDialog title="Branches and Worktrees" onClose={onClose}>
    <div className="git-workspace-content">
      <p className="git-workspace-path">{repository.key}</p>
      {!result && <p role="status">Reading branches and worktrees…</p>}
      {(result?.error || error) && <p role="alert">{result?.error || error}</p>}
      {list && <>
        <p><strong>Current Branch</strong> · {list.current || "Detached HEAD"}</p>
        <label className="git-workspace-field">Local Branch
          <select className="settings-input" value={selected} onChange={event => setSelected(event.target.value)}>
            <option value="">Select a branch</option>
            {list.branches.map(branch => <option key={branch.name} value={branch.name}>
              {branch.name} · {branch.oid.slice(0, 8)}{branch.name === list.current ? " · Current" : occupied.has(branch.name) ? " · Checked Out" : ""}
            </option>)}
          </select>
        </label>
        <div className="git-review-actions">
          <button type="button" disabled={!available || !repository.directory} onClick={() => onAction({ kind: "switchBranch", branch: selected })}>Switch Branch</button>
          <button type="button" disabled={!available} onClick={() => onAction({ kind: "deleteBranch", branch: selected })}>Delete Branch</button>
        </div>
        {!repository.directory && <p>Open Git Review for a directory to switch branches.</p>}
        <label className="git-workspace-field">New Branch Name
          <input className="settings-input" value={name} maxLength={1024} onChange={event => setName(event.target.value)} />
        </label>
        <div className="git-review-actions">
          <button type="button" disabled={!name.trim()} onClick={() => onAction({ kind: "createBranch", branch: name.trim() })}>Create Branch at HEAD</button>
          <button type="button" disabled={!available || !name.trim()} onClick={() => onAction({ kind: "renameBranch", branch: selected, name: name.trim() })}>Rename Selected Branch</button>
        </div>
        <label className="git-workspace-field">New Worktree Path
          <input className="settings-input" placeholder="Path relative to the authorized directory" value={destination} onChange={event => setDestination(event.target.value)} />
        </label>
        <div className="git-review-actions">
          <button type="button" disabled={!available || !destination.trim()} onClick={() => onAction({ kind: "addWorktree", branch: selected, path: destination.trim() })}>Create Worktree</button>
        </div>
        <strong>Worktrees</strong>
        <ul className="git-workspace-files git-worktree-list" aria-label="Worktrees">
          {list.worktrees.map((tree, index) => <li key={tree.path ?? index}>
            <span>{tree.branch ?? "Detached HEAD"}{tree.head && ` · ${tree.head.slice(0, 8)}`}</span>
            <span className="git-workspace-detail">{tree.path ?? "Unavailable within the current directory grant"}</span>
            {tree.location && <button type="button" disabled={opening} onClick={() => {
              setError("");
              setOpening(true);
              void workspace.revealWorktree(location, repository, tree.location!.node).then(onClose, cause => setError(String(cause))).finally(() => setOpening(false));
            }}>Open in Opposite Pane</button>}
            {tree.location && tree.removable && <button type="button" disabled={opening} onClick={() => onAction({ kind: "removeWorktree", path: tree.location!.node })}>Remove Worktree</button>}
          </li>)}
        </ul>
      </>}
    </div>
  </WorkspaceDialog>;
}

export function GitStashDialog({ port, workspace, location, repository, onClose, onAction }: {
  port: GitReviewPort; workspace: GitWorkspacePort; location: GitLocation; repository: GitRepository;
  onClose(): void; onAction(action: GitWorkspaceAction): void;
}) {
  const [stashId, setStashId] = useState<string>();
  const [selected, setSelected] = useState<{ file: GitChange; oid: string }>();
  const load = useCallback(() => workspace.stashes(location, repository), [location, repository, workspace]);
  const list = useGitQuery(load);
  const stash = list?.value?.find(item => item.oid === stashId) ?? list?.value?.[0];
  const loadFiles = useCallback(async () => {
    if (!stash) return [];
    const tracked = await port.commit(location, repository, stash.oid);
    const untracked = stash.untracked ? await port.commit(location, repository, stash.untracked) : [];
    return [...tracked.map(file => ({ file, oid: stash.oid })), ...untracked.map(file => ({ file, oid: stash.untracked! }))];
  }, [location, port, repository, stash]);
  const files = useGitQuery(stash ? loadFiles : null);
  const loadDiff = useCallback(() => port.diff(location, repository, "commit", selected!.file, selected!.oid), [location, port, repository, selected]);
  const diff = useGitQuery(selected ? loadDiff : null);
  return <WorkspaceDialog title="Stashes" onClose={onClose}>
    <div className="git-workspace-content">
      <p className="git-workspace-path">{repository.key}</p>
      {list?.value?.length ? <select className="settings-input" aria-label="Select Stash" value={stash?.oid} onChange={event => { setStashId(event.target.value); setSelected(undefined); }}>
        {list.value.map(item => <option key={item.oid} value={item.oid}>{item.title} · {item.date}</option>)}
      </select> : <p role="status">{list?.value ? "There are no stashes." : "Reading stashes…"}</p>}
      {(list?.error || files?.error || diff?.error) && <p role="alert">{list?.error || files?.error || diff?.error}</p>}
      {files?.value && <ul className="git-workspace-files" aria-label="Stash Files">{files.value.map(item => <li key={`${item.oid}:${item.file.path}`}>
        <button type="button" disabled={!item.file.addressable} onClick={() => setSelected(item)}>{item.file.oldPath && `${item.file.oldPath} → `}{item.file.path}</button>
      </li>)}</ul>}
      {diff?.value?.patch && <div className="git-workspace-preview"><GitPatch patch={diff.value.patch} wrap /></div>}
      {diff?.value?.summary && <p role="status">{diff.value.summary}</p>}
      <div className="git-review-actions">
        <button type="button" onClick={() => onAction({ kind: "createStash", includeUntracked: false })}>Create Stash</button>
        {stash && <button type="button" onClick={() => onAction({ kind: "applyStash", oid: stash.oid })}>Apply Stash</button>}
        {stash && <button type="button" onClick={() => onAction({ kind: "dropStash", oid: stash.oid })}>Delete Stash</button>}
      </div>
    </div>
  </WorkspaceDialog>;
}
