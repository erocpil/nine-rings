import { useCallback, useRef, useState } from "react";
import { WorkspaceDialog } from "../../../components/WorkspaceDialog";
import type { GitCommit } from "../../../features/git-review/model";
import type { SourceLineMark } from "../../../lib/source-line-marks";
import { useGitQuery } from "../../../features/git-review/useGitQuery";
import "../../../features/git-review/git-review.css";

export interface LineBlamePort {
  read: (line: number, revision: string) => Promise<GitCommit | null>;
  marks: (revision: string) => Promise<SourceLineMark[]>;
  open: (commit: GitCommit) => void;
}

function LineAttribution({ read, line, revision, open }: Pick<LineBlamePort, "read" | "open"> & { line: number; revision: string }) {
  const load = useCallback(() => read(line, revision), [read, line, revision]);
  const result = useGitQuery(load);
  if (!result) return <p role="status">Loading line attribution…</p>;
  if (result.error) return <p role="alert">{result.error}</p>;
  const commit = result.value;
  if (!commit) return <p>No commit contains this line yet.</p>;
  return <>
    <p className="git-blame-subject">{commit.subject || "No commit message"}</p>
    <p className="git-blame-byline"><code title={commit.oid}>{commit.short}</code> · {commit.author} · <time dateTime={commit.date}>{commit.date.slice(0, 10)}</time></p>
    <button type="button" className="git-review-button" onClick={() => open(commit)}>Open Commit in History</button>
  </>;
}

export function GitLineBlame({ port, revision, blocked, line }: {
  port: LineBlamePort; revision: string; blocked?: string; line: () => number | null;
}) {
  const [request, setRequest] = useState<{ line: number | null; revision: string }>();
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={trigger} type="button" className="git-browser-summary git-line-blame" lang="en"
      aria-label="Git Blame" aria-haspopup="dialog" title={blocked ?? "Show the most recent commit for the current source line"}
      disabled={Boolean(blocked)} onClick={() => setRequest({ line: line(), revision })}>Blame</button>
    {request?.revision === revision && !blocked && <WorkspaceDialog title={request.line === null ? "Git Blame" : `Git Blame · Line ${request.line}`}
      restoreFocusRef={trigger} onClose={() => setRequest(undefined)}>
      {request.line === null ? <p>Place the cursor on a line saved in this file.</p> : <LineAttribution read={port.read} line={request.line} revision={revision}
        open={commit => { setRequest(undefined); port.open(commit); }} />}
    </WorkspaceDialog>}
  </>;
}
