import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDocumentPanelPosition } from "../hooks/useDocumentPanelPosition";
import { ToolbarIcon } from "./ToolbarIcon";
import "../styles/editor-title-more.css";

export function EditorTitleMore({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const position = useDocumentPanelPosition({ open, triggerRef: trigger, panelRef: popup, compact: true, width: 246 });
  useEffect(() => {
    const button = trigger.current;
    if (!open || !button) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target) && !popup.current?.contains(event.target)) setOpen(false);
    };
    const observer = new ResizeObserver(() => { if (!button.getClientRects().length) setOpen(false); });
    observer.observe(button);
    const frame = requestAnimationFrame(() => popup.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true }));
    document.addEventListener("pointerdown", outside, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [open]);
  return <div ref={root} className="editor-title-secondary" onKeyDown={event => {
    if (!open || event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus();
  }}>
    <div className="editor-title-compact">
      <button ref={trigger} type="button" className="btn-icon" aria-label="更多文件操作" title="更多文件操作"
        aria-expanded={open} aria-controls={id} onClick={event => {
          event.currentTarget.focus({ preventScroll: true }); setOpen(value => !value);
        }}><ToolbarIcon name="chevronDown" /></button>
    </div>
    {open ? createPortal(<div ref={popup} id={id} style={position} className="editor-title-popup" role="group" aria-label="文件操作"
      onClick={event => {
        if (event.target instanceof Element && event.target.closest("button:not(:disabled)")) setOpen(false);
      }}>{children}</div>, document.body) : <div id={id} className="editor-title-extra" role="group" aria-label="文件操作">{children}</div>}
  </div>;
}
