import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ToolbarIcon } from "./ToolbarIcon";
import "../styles/editor-title-more.css";

export function EditorTitleMore({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  return <div ref={root} className="editor-title-secondary" data-open={open || undefined} onKeyDown={event => {
    if (!open || event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus();
  }}>
    <button ref={trigger} type="button" className="btn-icon editor-title-more" aria-label="更多文件操作" title="更多文件操作"
      aria-expanded={open} aria-controls={id} onClick={event => {
        event.currentTarget.focus({ preventScroll: true }); setOpen(value => !value);
      }}><ToolbarIcon name="chevronDown" /></button>
    <div id={id} className="editor-title-extra" role="group" aria-label="文件操作">{children}</div>
  </div>;
}
