import { useCallback, useState } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import type { GitChange, GitFileSelection, GitLocation, GitRepository, GitReviewPort } from "./model";
import { GitPatch } from "./GitPatch";
import { useGitQuery } from "./useGitQuery";

export type GitWorkspaceAction = ({ kind: "stage" | "unstage" } & GitFileSelection) | { kind: "commit" }
  | { kind: "createStash"; includeUntracked: boolean } | { kind: "applyStash"; oid: string }
  | { kind: "stageHunk" | "unstageHunk"; path: string; hunk: number };

export interface GitStash { oid: string; date: string; title: string; untracked?: string | null }

export interface GitWorkspacePort {
  prepare(location: GitLocation, repository: GitRepository, action: GitWorkspaceAction): Promise<{ revision: string; head: string | null; changes: GitChange[]; patch?: string }>;
  write(location: GitLocation, repository: GitRepository, action: GitWorkspaceAction, expected: string, message?: string): Promise<{ commit?: string | null }>;
  stashes(location: GitLocation, repository: GitRepository): Promise<GitStash[]>;
}

export function GitWorkspaceDialog({ workspace, location, repository, action, onClose, onDone }: {
  workspace: GitWorkspacePort;
  location: GitLocation;
  repository: GitRepository;
  action: GitWorkspaceAction;
  onClose(): void;
  onDone(commit?: string | null): void;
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
  const title = commit ? "Commit Staged Changes" : createStash ? "Create Stash" : applyStash ? "Apply Stash"
    : action.kind === "stageHunk" ? "Stage Hunk" : action.kind === "unstageHunk" ? "Unstage Hunk" : action.kind === "stage" ? "Stage File" : "Unstage File";
  const close = () => { if (!busy) onClose(); };
  return <WorkspaceDialog title={title} onClose={close} dismissOnBackdrop={false}>
    <div className="git-workspace-content">
      <p className="git-workspace-path">{repository.key}</p>
      <p>{commit ? "Review the entire index. The commit will record the staged versions."
        : createStash || applyStash ? "Save or resolve your drafts and close files in this worktree first. Applying a stash keeps the original record."
        : "This changes the index. Your working files and editor drafts are preserved."}</p>
      {createStash && <label><input type="checkbox" checked={untracked} disabled={busy} onChange={event => { setError(""); setUntracked(event.target.checked); }} /> Include Untracked Files</label>}
      {!preview && <p role="status">Reading Git state…</p>}
      {preview?.value && <ul className="git-workspace-files" aria-label={commit ? "All Staged Files" : "Selected Files"}>
        {preview.value.changes.map(file => <li key={file.path}>{file.oldPath && `${file.oldPath} → `}{file.path}</li>)}
      </ul>}
      {preview?.value?.patch && <div className="git-workspace-preview"><GitPatch patch={preview.value.patch} wrap /></div>}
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
            onDone(result.commit);
            onClose();
          }, cause => setError(String(cause))).finally(() => setBusy(false));
        }}>{busy ? "Working…" : title}</button>
        {(error || preview?.error) && <button type="button" disabled={busy} onClick={() => { setError(""); retry(value => value + 1); }}>Review Again</button>}
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
      </div>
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
      </div>
    </div>
  </WorkspaceDialog>;
}
