import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent } from "react";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { copyToClipboard } from "../../lib/clipboard";
import { SELECT_FOCUSED_CONTENT_EVENT } from "../../lib/shortcuts";
import { findTextMatches, type TextMatch } from "../../lib/search-matching";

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

export function CopyGitText({ text, label, display, disabled, flashSuccess }: {
  text: string; label: string; display?: string; disabled?: boolean; flashSuccess?: boolean;
}) {
  const [feedback, setFeedback] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const inPlace = display !== undefined;
  const copy = () => {
    if (!disabled) void copyToClipboard(text, { reportFailure: true }).then(() => {
      setFeedback("Copied");
      if (inPlace || flashSuccess) {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setFeedback(""), inPlace ? 1_000 : 2_000);
      }
    }, () => { clearTimeout(timer.current); setFeedback("Copy failed"); });
  };
  const copied = feedback === "Copied";
  const flash = flashSuccess && copied;
  return <>
    {display === undefined
      ? <button type="button" className="btn-icon" aria-label={label} aria-disabled={disabled || undefined} title={label}
        data-copy-success={flash || undefined} onBlur={() => { if (!flash) setFeedback(""); }} onClick={copy}><ToolbarIcon name={flash ? "check" : "copy"} /></button>
      : <GitTextButton className="git-review-commit-id" aria-label={label} title={`${label}: ${text}`}
        data-copy-success={copied || undefined} onBlur={() => { if (!copied) setFeedback(""); }} onActivate={copy}>
        <code>{display}</code>
        {copied && <span className="git-review-commit-id-feedback" role="status">Copied</span>}
      </GitTextButton>}
    {feedback && !(inPlace && copied) && <span className={flash ? "git-review-copy-announcement" : "git-review-copy-feedback"} role="status">{feedback}</span>}
  </>;
}

const hunkPattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function patchRows(patch: string) {
  const lines = patch.split("\n", 4002);
  if (lines.length > 4001) return null;
  if (lines[lines.length - 1] === "") lines.pop();
  if (lines.length > 4000 || lines.some(line => line.length > 8192)) return null;
  let oldLine = 0, newLine = 0;
  let oldRemaining = 0, newRemaining = 0;
  let offset = 0;
  return lines.map(text => {
    const from = offset;
    offset += text.length + 1;
    const hunk = hunkPattern.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      oldRemaining = Number(hunk[2] ?? 1);
      newRemaining = Number(hunk[4] ?? 1);
      return { text, kind: "range", from };
    }
    const removed = oldRemaining > 0 && text.startsWith("-");
    const added = newRemaining > 0 && text.startsWith("+");
    const context = oldRemaining > 0 && newRemaining > 0 && text.startsWith(" ");
    if (removed || context) oldRemaining--;
    if (added || context) newRemaining--;
    const kind = added ? "added" : removed ? "removed" : context ? "context"
      : /^(?:diff --git |--- |\+\+\+ )/.test(text) ? "file" : "metadata";
    return { text, kind, from,
      before: removed || context ? oldLine++ : undefined,
      after: added || context ? newLine++ : undefined };
  });
}

function highlight(text: string, from: number, match?: TextMatch) {
  if (!match || match.to <= from || match.from >= from + text.length) return text;
  const start = Math.max(0, match.from - from), end = match.to - from;
  return <>{text.slice(0, start)}<mark data-git-patch-target>{text.slice(start, end)}</mark>{text.slice(end)}</>;
}

function firstVisiblePatchRow(rows: HTMLCollection, top: number) {
  let low = 0, high = rows.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (rows[middle].getBoundingClientRect().bottom <= top) low = middle + 1;
    else high = middle;
  }
  return rows.item(low) as HTMLElement | null;
}

export function GitPatch({ patch, text, wrap, hunkAction }: { patch?: string; text?: string; wrap: boolean; hunkAction?: { label: string; run: (index: number) => void } }) {
  const rows = useMemo(() => patch ? patchRows(patch) : null, [patch]);
  const source = patch ?? text ?? "";
  const hunks = useMemo(() => patch ? Array.from(patch.matchAll(new RegExp(hunkPattern.source, "gm")), match => match.index) : [], [patch]);
  const [find, setFind] = useState(false);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [hunkIndex, setHunkIndex] = useState(-1);
  const [target, setTarget] = useState<"match" | "hunk">("match");
  const [fold, setFold] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(new Set);
  const matches = useMemo(() => findTextMatches(source, query, {}, 10_000), [source, query]);
  const matchCount = matches.length === 10_000 ? "10000+" : matches.length;
  const match = find && target === "match" ? matches[Math.min(matchIndex, matches.length - 1)] : undefined;
  const hunk = target === "hunk" ? hunks[hunkIndex] : undefined;
  const body = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const lines = useRef<HTMLDivElement>(null);
  const scrollAnchor = useRef<{ scroller: HTMLElement; offset: number; top: number; inset: number }>();
  const foldedAnchor = useRef<{ group: number; offset: number; inset: number }>();
  const input = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const rowGroups = useMemo(() => {
    if (!rows) return [];
    const groups: (typeof rows)[] = [];
    for (const row of rows) {
      const previous = groups[groups.length - 1];
      if (row.kind === "context" && previous?.[0].kind === "context") previous.push(row);
      else groups.push([row]);
    }
    return groups;
  }, [rows]);
  useLayoutEffect(() => {
    if (find) input.current?.focus();
  }, [find]);
  useLayoutEffect(() => {
    if (match || hunk !== undefined)
      body.current?.querySelector("[data-git-patch-target]")?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [match, hunk, rows]);
  useLayoutEffect(() => {
    const anchor = scrollAnchor.current;
    scrollAnchor.current = undefined;
    if (!anchor || !lines.current) return;
    const row = lines.current.querySelector<HTMLElement>(`[data-patch-offset="${anchor.offset}"]`)
      ?? Array.from(lines.current.querySelectorAll<HTMLElement>("[data-patch-end]")).find(group =>
        Number(group.dataset.patchOffset) <= anchor.offset && anchor.offset <= Number(group.dataset.patchEnd));
    if (!row) return;
    const bounds = row.getBoundingClientRect();
    const visibleTop = anchor.scroller.getBoundingClientRect().top;
    anchor.scroller.scrollTop += bounds.top + Math.min(anchor.inset, Math.max(0, bounds.height - 1)) - visibleTop - anchor.top;
    foldedAnchor.current = row.dataset.patchEnd === undefined ? undefined
      : { group: Number(row.dataset.patchOffset), offset: anchor.offset, inset: anchor.inset };
  }, [fold, expanded]);
  const captureFoldPosition = () => {
    const area = body.current;
    const scroller = area?.closest<HTMLElement>(".git-review-diff-body");
    if (!area || !scroller || !lines.current) return;
    const viewport = scroller.getBoundingClientRect();
    const top = Math.max(viewport.top, tools.current?.getBoundingClientRect().bottom ?? viewport.top);
    const row = firstVisiblePatchRow(lines.current.children, top);
    if (row?.dataset.patchOffset !== undefined) {
      const bounds = row.getBoundingClientRect();
      const inset = Math.max(0, top - bounds.top);
      const offset = Number(row.dataset.patchOffset);
      const folded = row.dataset.patchEnd !== undefined && foldedAnchor.current?.group === offset ? foldedAnchor.current : undefined;
      scrollAnchor.current = { scroller, offset: folded?.offset ?? offset, top: bounds.top + inset - viewport.top, inset: folded?.inset ?? inset };
    }
    const selection = area.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed && (area.contains(selection.anchorNode) || area.contains(selection.focusNode))) selection.removeAllRanges();
  };
  const stepHunk = (direction: number) => {
    setTarget("hunk");
    setHunkIndex(index => (index < 0 ? direction > 0 ? 0 : hunks.length - 1 : (index + direction + hunks.length) % hunks.length));
  };
  const stepMatch = (direction: number) => {
    if (!matches.length) return;
    setTarget("match");
    setMatchIndex(index => (Math.min(index, matches.length - 1) + direction + matches.length) % matches.length);
  };
  const findKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      event.stopPropagation();
      setTarget("match");
      setFind(true);
      input.current?.focus();
    }
  };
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
  const hunkEnd = hunk === undefined ? -1 : source.indexOf("\n", hunk);
  return <div className="git-review-patch-workspace" onKeyDown={findKey}>
    <div ref={tools} className="git-review-patch-tools" role="toolbar" aria-label="Patch Navigation">
      <button ref={searchButton} type="button" className="btn-icon" title="Find in Diff" aria-label="Find in Diff" aria-expanded={find}
        onClick={() => { setTarget("match"); setFind(open => !open); }}><ToolbarIcon name="search" /></button>
      {find && <>
        <input ref={input} className="git-review-filter" type="search" aria-label="Search patch" value={query} onChange={event => {
          setQuery(event.target.value); setMatchIndex(0); setTarget("match");
        }} onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") { event.preventDefault(); stepMatch(event.shiftKey ? -1 : 1); }
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setFind(false); searchButton.current?.focus(); }
        }} />
        <span role="status">{query ? matches.length ? (Math.min(matchIndex + 1, matches.length) + "/" + matchCount) : "0 matches" : ""}</span>
        <button type="button" className="btn-icon" title="Previous Match" aria-label="Previous Match" disabled={!matches.length} onClick={() => stepMatch(-1)}><ToolbarIcon name="chevronUp" /></button>
        <button type="button" className="btn-icon" title="Next Match" aria-label="Next Match" disabled={!matches.length} onClick={() => stepMatch(1)}><ToolbarIcon name="chevronDown" /></button>
      </>}
      {hunks.length > 0 && <>
        <button type="button" className="btn-icon" title="Previous Hunk" aria-label="Previous Hunk" onClick={() => stepHunk(-1)}><ToolbarIcon name="arrowUp" /></button>
        <button type="button" className="btn-icon" title="Next Hunk" aria-label="Next Hunk" onClick={() => stepHunk(1)}><ToolbarIcon name="arrowDown" /></button>
        <span aria-live="polite">{hunkIndex >= 0 && hunkIndex < hunks.length ? hunkIndex + 1 + "/" : ""}{hunks.length} hunks</span>
        {hunkAction && <button type="button" className="git-review-button" disabled={hunkIndex < 0 || hunkIndex >= hunks.length}
          onClick={() => hunkAction.run(hunkIndex)}>{hunkAction.label}</button>}
      </>}
      {rows?.some(row => row.kind === "context") && <button type="button" className="git-review-button"
        aria-pressed={fold} onClick={() => { captureFoldPosition(); setFold(enabled => !enabled); setExpanded(new Set()); }}>Fold Context</button>}
    </div>
    <div ref={body} className="git-review-patch" data-wrap={wrap || undefined} tabIndex={0}
      role="region" aria-label={patch ? "Git Patch" : "Untracked File Contents"}>
      {rows ? <div ref={lines} className="git-review-patch-lines">{rowGroups.map(group => {
        const first = group[0], last = group[group.length - 1];
        if (fold && first.kind === "context" && !expanded.has(first.from)
          && !(match && match.to > first.from && match.from <= last.from + last.text.length))
          return <button type="button" className="git-review-button git-review-context-fold" key={first.from}
            data-patch-offset={first.from} data-patch-end={last.from} onClick={() => {
              captureFoldPosition();
              body.current?.focus({ preventScroll: true });
              setExpanded(current => new Set(current).add(first.from));
            }}>Show {group.length} unchanged lines</button>;
        return group.map(({ text, kind, before, after, from }) =>
          <div className="git-review-patch-line" key={from} data-patch-offset={from} data-patch-kind={kind} data-git-patch-target={from === hunk || undefined}>
            <span className="git-review-line-number" aria-hidden="true">{before}</span>
            <span className="git-review-line-number" aria-hidden="true">{after}</span>
            <code>{highlight(text || "\u00a0", from, match)}</code>
          </div>);
      })}</div> : <pre>{highlight(source, 0, match ?? (hunk === undefined ? undefined
        : { from: hunk, to: hunkEnd < 0 ? source.length : hunkEnd }))}</pre>}
    </div>
  </div>;
}
