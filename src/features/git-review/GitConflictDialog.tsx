import { useCallback, useState } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { worktreeNode, type GitConflictText, type GitLocation, type GitRepository, type GitReviewPort } from "./model";
import { useGitQuery } from "./useGitQuery";

function ConflictVersion({ label, version }: { label: string; version: GitConflictText | null }) {
  return <section className="git-conflict-version" aria-label={label}>
    <strong>{label}</strong>
    {version?.text != null ? <pre tabIndex={0}>{version.text || "Empty file"}</pre>
      : <p>{version?.note || "File absent in this version."}</p>}
  </section>;
}

export function GitConflictDialog({ port, location, repository, path, revision, onClose, openFile, onResolve }: {
  port: GitReviewPort; location: GitLocation; repository: GitRepository; path: string; revision: number | string;
  onClose(): void; openFile(location: GitLocation): Promise<void>; onResolve?: () => void;
}) {
  const [error, setError] = useState("");
  const load = useCallback(() => port.conflict(location, repository, path), [location, path, port, repository]);
  const result = useGitQuery(load, revision);
  const versions = result?.value;
  return <WorkspaceDialog title="Review Conflict" className="git-conflict-dialog" onClose={onClose}>
    <div className="git-workspace-content">
      <p className="git-workspace-path">{path}</p>
      {!result && <p role="status">Reading conflict versions…</p>}
      {(result?.error || error) && <p role="alert">{result?.error || error}</p>}
      {versions && <>
        <div className="git-conflict-versions">
          <ConflictVersion label="Base" version={versions.base} />
          <ConflictVersion label="Ours" version={versions.ours} />
          <ConflictVersion label="Theirs" version={versions.theirs} />
        </div>
        <ConflictVersion label="Saved Working Copy" version={versions.working} />
        {onResolve && <p>Edit and save the working copy in Editor, then review it before marking it resolved.</p>}
        <div className="git-review-actions">
          {versions.working && <button type="button" onClick={() => {
            setError("");
            void openFile({ rootId: location.rootId, node: worktreeNode(repository, path) }).then(onClose, cause => setError(String(cause)));
          }}>Open Working Copy</button>}
          {onResolve && <button type="button" onClick={onResolve}>Review Saved Resolution</button>}
        </div>
      </>}
    </div>
  </WorkspaceDialog>;
}
