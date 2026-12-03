import { useCallback, useState } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import type { GitChange, GitFileSelection, GitLocation, GitRepository } from "./model";
import { useGitQuery } from "./useGitQuery";

export type GitWorkspaceAction = ({ kind: "stage" | "unstage" } & GitFileSelection) | { kind: "commit" };

export interface GitWorkspacePort {
  prepare(location: GitLocation, repository: GitRepository, action: GitWorkspaceAction): Promise<{ revision: string; head: string | null; changes: GitChange[] }>;
  write(location: GitLocation, repository: GitRepository, action: GitWorkspaceAction, expected: string, message?: string): Promise<{ commit?: string | null }>;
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
  const load = useCallback(() => workspace.prepare(location, repository, action), [action, location, repository, workspace]);
  const preview = useGitQuery(load, attempt, false);
  const commit = action.kind === "commit";
  const title = commit ? "Commit Staged Changes" : action.kind === "stage" ? "Stage File" : "Unstage File";
  const close = () => { if (!busy) onClose(); };
  return <WorkspaceDialog title={title} onClose={close} dismissOnBackdrop={false}>
    <div className="git-workspace-content">
      <p className="git-workspace-path">{repository.key}</p>
      <p>{commit ? "Review the entire index. The commit will record the staged versions." : "This changes the index. Your working files and editor drafts are preserved."}</p>
      {!preview && <p role="status">Reading Git state…</p>}
      {preview?.value && <ul className="git-workspace-files" aria-label={commit ? "All Staged Files" : "Selected Files"}>
        {preview.value.changes.map(file => <li key={file.path}>{file.oldPath && `${file.oldPath} → `}{file.path}</li>)}
      </ul>}
      {commit && <label className="git-workspace-field">Commit Message
        <textarea className="settings-input" rows={4} value={message} disabled={busy} onChange={event => setMessage(event.target.value)} />
      </label>}
      {(error || preview?.error) && <p role="alert">{error || preview?.error}</p>}
      <div className="git-review-actions">
        <button type="button" disabled={busy || !preview?.value || Boolean(error) || (commit && !message.trim())} onClick={() => {
          if (!preview?.value) return;
          setBusy(true);
          void workspace.write(location, repository, action, preview.value.revision, commit ? message : undefined).then(result => {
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
