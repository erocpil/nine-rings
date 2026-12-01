import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { diffDocumentLines, type DiffLine } from "../lib/document-diff";
import "../styles/document-comparison.css";

interface DiffRow { kind: "same" | "changed"; same?: DiffLine[]; left?: DiffLine; right?: DiffLine }
const diffLabels = {
  zh: {
    showUnchanged: "显示相同行", identical: "此视图内容相同", columns: "逐行差异",
    changes: (removed: number, added: number) => `${removed} 行移除 / ${added} 行新增`,
    expansion: ["。相同行已折叠。", "。部分相同行已展开。", "。相同行已展开。"],
    coarse: "变更范围较大，变更区域按整段移除／新增展示，内容未省略。",
    unchanged: (count: number) => `${count} 行相同`,
    expand: (count: number) => `展开 ${count} 行相同内容`,
    collapse: (count: number) => `收起 ${count} 行相同内容`,
  },
  en: {
    showUnchanged: "Show Unchanged Lines", identical: "The contents are identical", columns: "Line-by-Line Diff",
    changes: (removed: number, added: number) => `${removed} removed / ${added} added`,
    expansion: [". Unchanged lines are collapsed.", ". Some unchanged lines are expanded.", ". Unchanged lines are expanded."],
    coarse: "Large changes are displayed as blocks of removed and added lines.",
    unchanged: (count: number) => `${count} unchanged lines`,
    expand: (count: number) => `Expand ${count} unchanged lines`,
    collapse: (count: number) => `Collapse ${count} unchanged lines`,
  },
};
function makeRows(lines: DiffLine[]): DiffRow[] {
  const rows: DiffRow[] = [];
  for (let index = 0; index < lines.length;) {
    if (lines[index].kind === "same") {
      const same: DiffLine[] = [];
      while (index < lines.length && lines[index].kind === "same") same.push(lines[index++]);
      rows.push({ kind: "same", same });
      continue;
    }
    const changed: DiffLine[] = [];
    while (index < lines.length && lines[index].kind !== "same") changed.push(lines[index++]);
    const removed = changed.filter(line => line.kind === "removed");
    const added = changed.filter(line => line.kind === "added");
    for (let offset = 0; offset < Math.max(removed.length, added.length); offset++) rows.push({ kind: "changed", left: removed[offset], right: added[offset] });
  }
  return rows;
}
function DiffLineView({ line, side, showWhitespace = false }: { line?: DiffLine; side: "left" | "right"; showWhitespace?: boolean }) {
  if (!line) return <div className="document-diff-line empty"><span className="document-diff-number"> </span><code>&nbsp;</code></div>;
  return <div className={`document-diff-line ${line.kind}`}><span className="document-diff-number">{line[side] ?? ""}</span><code data-whitespace-visible={showWhitespace || undefined}>{showWhitespace ? Array.from(line.text, (character, index) => character === " "
    ? <span className="diff-whitespace-space" key={index}>{character}</span>
    : character === "\t" ? <span className="diff-whitespace-tab" key={index}>{character}</span> : character) : line.text || "\u00a0"}</code></div>;
}

/** Shared raw-text diff: never serializes code through Markdown. */
export function TextDiffView({ left, right, leftLabel, rightLabel, showWhitespace, controls, language = "zh" }: {
  left: string; right: string; leftLabel: string; rightLabel: string;
  showWhitespace?: boolean; controls?: ReactNode; language?: keyof typeof diffLabels;
}) {
  const labels = diffLabels[language];
  const diff = useMemo(() => diffDocumentLines(left, right), [left, right]);
  const rows = useMemo(() => makeRows(diff.lines), [diff]);
  const [expansion, setExpansion] = useState({ diff, groups: new Set<number>() });
  // Expansion belongs to this comparison, never a previously viewed document.
  const expanded = expansion.diff === diff ? expansion.groups : new Set<number>();
  useEffect(() => {
    setExpansion(previous => previous.diff === diff ? previous : { diff, groups: new Set<number>() });
  }, [diff]);
  const foldable = rows.flatMap((row, index) => row.same && row.same.length > 1 ? [index] : []);
  const expandedCount = foldable.filter(index => expanded.has(index)).length;
  const allExpanded = foldable.length > 0 && expandedCount === foldable.length;
  const removed = diff.lines.filter(line => line.kind === "removed").length;
  const added = diff.lines.filter(line => line.kind === "added").length;
  const leftScroll = useRef<HTMLDivElement>(null);
  const rightScroll = useRef<HTMLDivElement>(null);
  const mirrored = useRef(new WeakMap<HTMLElement, { top: number; left: number }>());
  const pendingScroll = useRef<{ pane: HTMLDivElement; anchor: string; offset: number; left: number; focusAnchor?: string }[]>([]);
  const changeExpansion = (groups: Set<number>, index?: number) => {
    pendingScroll.current = [leftScroll.current, rightScroll.current].flatMap(pane => {
      if (!pane) return [];
      const top = pane.getBoundingClientRect().top + pane.clientTop;
      const anchors = index === undefined ? [...pane.querySelectorAll<HTMLElement>("[data-diff-anchor]")] : [];
      let anchor = index !== undefined ? pane.querySelector<HTMLElement>(`[data-diff-anchor="${index}"]`)
        : anchors.find(element => element.dataset.diffKind === "changed" && element.getBoundingClientRect().bottom > top && element.getBoundingClientRect().top < top + pane.clientHeight)
          ?? anchors.find(element => element.getBoundingClientRect().bottom > top);
      const focusAnchor = anchor?.contains(document.activeElement) ? anchor.dataset.diffAnchor : undefined;
      if (index !== undefined) {
        const following = pane.querySelector<HTMLElement>(`[data-diff-anchor="${index + 1}"]`);
        const followingTop = following?.getBoundingClientRect().top;
        // Expanding context above a change must keep that change on screen,
        // rather than replace it with the first line of the unchanged region.
        // On collapse, retain the following change if it is already visible.
        if (following && (groups.has(index) || followingTop! >= top && followingTop! < top + pane.clientHeight)) anchor = following;
      }
      return anchor ? [{ pane, anchor: anchor.dataset.diffAnchor!, offset: Math.max(0, anchor.getBoundingClientRect().top - top), left: pane.scrollLeft, focusAnchor }] : [];
    });
    setExpansion({ diff, groups });
  };
  useLayoutEffect(() => {
    for (const { pane, anchor, offset, left: scrollLeft, focusAnchor } of pendingScroll.current) {
      const element = pane.querySelector<HTMLElement>(`[data-diff-anchor="${anchor}"]`);
      if (!element) continue;
      pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientTop - offset;
      pane.scrollLeft = scrollLeft;
      if (focusAnchor !== undefined) pane.querySelector<HTMLButtonElement>(`[data-diff-anchor="${focusAnchor}"] button`)?.focus({ preventScroll: true });
      mirrored.current.set(pane, { top: pane.scrollTop, left: pane.scrollLeft });
    }
    pendingScroll.current = [];
  }, [expansion]);
  const syncScroll = (source: "left" | "right") => {
    const from = source === "left" ? leftScroll.current : rightScroll.current;
    const to = source === "left" ? rightScroll.current : leftScroll.current;
    if (!from || !to) return;
    const expected = mirrored.current.get(from);
    mirrored.current.delete(from);
    // Ignore only the event generated by our own assignment. A frame-wide lock
    // can drop the final trackpad update when both axes move in the same frame.
    if (expected && from.scrollTop === expected.top && from.scrollLeft === expected.left) return;
    if (to.scrollTop === from.scrollTop && to.scrollLeft === from.scrollLeft) return;
    to.scrollTop = from.scrollTop;
    to.scrollLeft = from.scrollLeft;
    mirrored.current.set(to, { top: to.scrollTop, left: to.scrollLeft });
  };
  return <>
    <div className="document-compare-controls">{controls}<label><input type="checkbox" checked={allExpanded}
      ref={element => { if (element) element.indeterminate = expandedCount > 0 && !allExpanded; }}
      disabled={!foldable.length} onChange={event => changeExpansion(new Set(event.target.checked ? foldable : []))} />{labels.showUnchanged}</label></div>
    <p role="status">{removed || added ? labels.changes(removed, added) : labels.identical}{labels.expansion[allExpanded ? 2 : expandedCount ? 1 : 0]}</p>
    {diff.coarse && <p>{labels.coarse}</p>}
    <div className="document-diff-header"><span>{leftLabel}</span><span>{rightLabel}</span></div>
    <div className="document-diff-columns" aria-label={labels.columns}>
      {(["left", "right"] as const).map(side => <div key={side} ref={side === "left" ? leftScroll : rightScroll} className="document-diff-scroll-pane" aria-label={side === "left" ? leftLabel : rightLabel} onScroll={() => syncScroll(side)}>
        {rows.map((row, index) => <div key={index} data-diff-anchor={index} data-diff-kind={row.kind} className={row.same && expanded.has(index) ? "document-diff-same-group" : undefined}>
          {row.same && row.same.length > 1 && !expanded.has(index)
            ? <button type="button" className="document-diff-collapsed" aria-label={labels.expand(row.same.length)} onClick={() => changeExpansion(new Set(expanded).add(index), index)}>⋯ {labels.unchanged(row.same.length)}</button>
            : row.same ? <>
              {row.same.length > 1 && <button type="button" className="document-diff-same-collapse" aria-label={labels.collapse(row.same.length)} title={labels.collapse(row.same.length)}
                onClick={() => { const next = new Set(expanded); next.delete(index); changeExpansion(next, index); }}><span aria-hidden="true">▾</span></button>}
              {row.same.map(line => <DiffLineView key={line.left} line={line} side={side} showWhitespace={showWhitespace} />)}
            </> : <DiffLineView line={row[side]} side={side} showWhitespace={showWhitespace} />}
        </div>)}
      </div>)}
    </div>
  </>;
}
