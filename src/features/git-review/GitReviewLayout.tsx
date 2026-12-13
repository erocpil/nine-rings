import { useEffect, useRef, type ReactNode } from "react";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { CopyGitText } from "./GitPatch";
import type { GitChange } from "./model";

const fileStatuses: Record<string, string> = { A: "Added", D: "Deleted", M: "Modified", R: "Renamed", C: "Copied", T: "Type changed", U: "Unmerged", "?": "Untracked", "!": "Conflict" };
export function changedName(change: Pick<GitChange, "path" | "oldPath">) {
  return change.oldPath ? `${change.oldPath} → ${change.path}` : change.path;
}

export function GitCommandText({ command }: { command: string }) {
  return <div className="git-review-command-text"><code>{command}</code><CopyGitText text={command} label="Copy Git Command" /></div>;
}

export function GitCommand({ command }: { command: string }) {
  return <details className="git-review-command">
    <summary>Git command</summary>
    <GitCommandText command={command} />
  </details>;
}

export function QueryFeedback({ result, label, quiet = false }: { result?: { error?: string; refreshing?: boolean }; label: string; quiet?: boolean }) {
  if (!result) return <p className="git-review-message" role="status">Loading {label}…</p>;
  if (result.refreshing && !quiet) return <p className="git-review-message" role="status">Refreshing {label}…</p>;
  return result.error ? <p className="git-review-message" role="alert">{result.error}</p> : null;
}

export function ReviewSplit({ sidebar, details, showDetails, back, listLabel, focusInitialDetails = true }: {
  sidebar: ReactNode; details: ReactNode; showDetails: boolean; back: () => void; listLabel: string; focusInitialDetails?: boolean;
}) {
  const list = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const detailsWereShown = useRef(showDetails && !focusInitialDetails);

  useEffect(() => {
    if (showDetails && !detailsWereShown.current) backButton.current?.focus({ preventScroll: true });
    detailsWereShown.current = showDetails;
  }, [showDetails]);

  return <div className="git-review-columns" data-detail={showDetails || undefined}>
    <aside ref={list} className="git-review-sidebar" aria-label={listLabel} tabIndex={-1}>{sidebar}</aside>
    <div className="git-review-detail">
      <button ref={backButton} type="button" className="git-review-button git-review-back" aria-label={`Back to ${listLabel}`} onClick={() => {
        back();
        requestAnimationFrame(() => {
          const target = list.current?.querySelector<HTMLElement>(':is(button, [role="button"])[aria-pressed="true"]') ?? list.current;
          target?.focus({ preventScroll: true });
        });
      }}><ToolbarIcon name="arrowLeft" />{listLabel}</button>
      <div className="git-review-detail-content">{details}</div>
    </div>
  </div>;
}

export function FileRow({ change, marker, selected, select }: {
  change: GitChange; marker: string; selected: boolean; select: () => void;
}) {
  const separator = change.path.lastIndexOf("/");
  const description = fileStatuses[marker] ?? marker;
  return <button type="button" className="git-review-row" disabled={!change.addressable} aria-pressed={selected}
    aria-label={`${description}: ${changedName(change)}`} title={changedName(change)} onClick={select}>
    <span className="git-review-code" data-status={marker} aria-hidden="true">{marker}</span>
    <span className="git-review-file-label">
      <span>{change.path.slice(separator + 1)}</span>
      {change.oldPath ? <small>From {change.oldPath}{separator >= 0 && ` · To ${change.path.slice(0, separator + 1)}`}</small>
        : separator >= 0 && <small>{change.path.slice(0, separator + 1)}</small>}
    </span>
  </button>;
}
