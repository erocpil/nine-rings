import { useEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { copyToClipboard } from "../../lib/clipboard";
import { SELECT_FOCUSED_CONTENT_EVENT } from "../../lib/shortcuts";

export function GitTextButton({ onActivate, ...props }: ComponentPropsWithoutRef<"span"> & { onActivate: () => void }) {
  // WebKit's native buttons suppress drag selection inside selectable text.
  return <span {...props} role="button" tabIndex={0} onClick={event => {
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || !event.currentTarget.contains(selection.anchorNode)) onActivate();
  }} onKeyDown={event => {
    if (!["Enter", " "].includes(event.key) || event.repeat) return;
    event.preventDefault();
    onActivate();
  }} />;
}

export function CopyGitText({ text, label, display, disabled }: { text: string; label: string; display?: string; disabled?: boolean }) {
  const [feedback, setFeedback] = useState("");
  const copy = () => {
    if (!disabled) void copyToClipboard(text, { reportFailure: true }).then(() => setFeedback("Copied"), () => setFeedback("Copy failed"));
  };
  return <>
    {display === undefined
      ? <button type="button" className="btn-icon" aria-label={label} aria-disabled={disabled || undefined} title={label} onBlur={() => setFeedback("")} onClick={copy}><ToolbarIcon name="copy" /></button>
      : <GitTextButton className="git-review-commit-id" aria-label={label} title={`${label}: ${text}`}
        onBlur={() => setFeedback("")} onActivate={copy}><code>{display}</code></GitTextButton>}
    {feedback && <span className="git-review-copy-feedback" role="status">{feedback}</span>}
  </>;
}

function patchRows(patch: string) {
  const lines = patch.split("\n", 4002);
  if (lines.length > 4001) return null;
  if (lines[lines.length - 1] === "") lines.pop();
  if (lines.length > 4000 || lines.some(line => line.length > 8192)) return null;
  let oldLine = 0, newLine = 0;
  let oldRemaining = 0, newRemaining = 0;
  return lines.map(text => {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      oldRemaining = Number(hunk[2] ?? 1);
      newRemaining = Number(hunk[4] ?? 1);
      return { text, kind: "range" };
    }
    const removed = oldRemaining > 0 && text.startsWith("-");
    const added = newRemaining > 0 && text.startsWith("+");
    const context = oldRemaining > 0 && newRemaining > 0 && text.startsWith(" ");
    if (removed || context) oldRemaining--;
    if (added || context) newRemaining--;
    const kind = added ? "added" : removed ? "removed" : context ? "context"
      : /^(?:diff --git |--- |\+\+\+ )/.test(text) ? "file" : "metadata";
    return { text, kind,
      before: removed || context ? oldLine++ : undefined,
      after: added || context ? newLine++ : undefined };
  });
}

export function GitPatch({ patch, text, wrap }: { patch?: string; text?: string; wrap: boolean }) {
  const rows = useMemo(() => patch ? patchRows(patch) : null, [patch]);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const area = body.current;
    if (!area) return;
    const select = () => {
      const selection = area.ownerDocument.getSelection();
      if (!selection) return;
      const range = area.ownerDocument.createRange();
      range.selectNodeContents(area);
      selection.removeAllRanges();
      selection.addRange(range);
    };
    area.addEventListener(SELECT_FOCUSED_CONTENT_EVENT, select);
    return () => area.removeEventListener(SELECT_FOCUSED_CONTENT_EVENT, select);
  }, []);
  return <div ref={body} className="git-review-patch" data-wrap={wrap || undefined} tabIndex={0}
    role="region" aria-label={patch ? "Git Patch" : "Untracked File Contents"}>
    {rows ? <div className="git-review-patch-lines">{rows.map(({ text, kind, before, after }, index) =>
      <div className="git-review-patch-line" key={index} data-patch-kind={kind}>
        <span className="git-review-line-number" aria-hidden="true">{before}</span>
        <span className="git-review-line-number" aria-hidden="true">{after}</span>
        <code>{text || "\u00a0"}</code>
      </div>)}</div> : <pre>{patch ?? text}</pre>}
  </div>;
}
