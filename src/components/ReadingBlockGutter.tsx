import { useLayoutEffect, useRef, useState } from "react";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { HeadingSection } from "../lib/heading-fold";
import { outlineLabel } from "../lib/heading-links";
import { fencedBlockLabel } from "../lib/block-format-label";
import { BlockNumber } from "./BlockNumber";
import { EditorFoldIcon } from "./EditorFoldIcon";

/** Both database and disk readers use the same block identity and controls. */
export function ReadingBlockGutter({ node, number, displayNumber, active, showNumbers, showFolds = true, relative, alignment, section, folded, onToggleFold, onOpen }: {
  node: PMNode;
  number: number;
  displayNumber: number;
  active: boolean;
  showNumbers: boolean;
  showFolds?: boolean;
  relative: boolean;
  alignment: "left" | "right";
  section?: HeadingSection;
  folded: boolean;
  onToggleFold: () => void;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  const bandRef = useRef<HTMLDivElement>(null);
  const [bandBox, setBandBox] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (!active || !showNumbers) {
      setBandBox(null);
      return;
    }
    const band = bandRef.current;
    const row = band?.parentElement;
    const target = row?.querySelector<HTMLElement>(".vr-block .ProseMirror-activeline, .vr-block > :first-child");
    if (!row || !target) return;
    const sync = () => {
      const rowBox = row.getBoundingClientRect();
      const box = target.getBoundingClientRect();
      setBandBox({
        top: Math.max(0, box.top - rowBox.top),
        height: Math.max(0, box.height),
      });
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(target);
    observer.observe(row);
    return () => observer.disconnect();
  }, [active, showNumbers, number, node, displayNumber, folded]);
  return <>
    {showNumbers && active && <div ref={bandRef} className="editor-block-current-band" aria-hidden="true" data-block-index={number}
      style={bandBox ? { top: bandBox.top, height: bandBox.height } : { top: 0, bottom: 0 }} />}
    {!showNumbers && showFolds && <button type="button" className="editor-block-menu-target" aria-label={`第 ${number} 块操作`} aria-haspopup="menu"
      onMouseDown={event => event.preventDefault()} onClick={event => { event.stopPropagation(); onOpen(event.currentTarget); }} />}
    <div className="vr-gutter" contentEditable={false}>
      {showFolds && section && section.end > section.headingEnd && <button type="button" aria-label={`折叠切换 ${outlineLabel(section.text)}`} aria-expanded={!folded}
        title={folded ? "展开本节" : "折叠本节"} onMouseDown={event => event.preventDefault()}
        onClick={event => { event.stopPropagation(); onToggleFold(); }}>
        <EditorFoldIcon scope="heading" expanded={!folded} />
      </button>}
      {showNumbers && <BlockNumber number={number} displayNumber={displayNumber}
        className={`${active ? "active" : ""} ${relative && active ? `relative-current${alignment === "right" ? " relative-current-right" : ""}` : ""}`}
        format={node.type.name === "codeBlock" ? fencedBlockLabel(node.attrs.language) : node.type.name === "heading" ? `H${node.attrs.level}` : node.type.name}
        onOpen={onOpen} />}
    </div>
  </>;
}
