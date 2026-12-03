import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ToolbarIcon } from "./ToolbarIcon";

export function FileBrowserToolbar({ primary, secondary }: { primary: ReactNode; secondary: ReactNode }) {
  const toolbar = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const extras = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [overflow, setOverflow] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const bar = toolbar.current, first = main.current, last = extras.current;
    if (!bar || !first || !last) return;
    let secondaryWidth = 0;
    const measure = () => {
      if (!bar.clientWidth) return;
      const style = getComputedStyle(bar);
      const available = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      // The open panel wraps and labels its controls. Fit the toolbar using their closed width.
      if (!last.parentElement?.hasAttribute("data-open")) secondaryWidth = last.getBoundingClientRect().width;
      setOverflow(first.scrollWidth + secondaryWidth + parseFloat(style.columnGap) > available + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const item of [bar, first, last]) observer.observe(item);
    return () => observer.disconnect();
  }, []);

  useEffect(() => { if (!overflow) setOpen(false); }, [overflow]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolbar.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  return <div ref={toolbar} className="file-browser-actions file-browser-priority-toolbar" role="toolbar" aria-label="双栏文件操作"
    data-overflow={overflow || undefined} onKeyDown={event => {
      if (!open || event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus();
    }}>
    <div ref={main} className="file-browser-toolbar-primary" role="group" aria-label="常用工具">{primary}</div>
    {overflow && <button ref={trigger} type="button" className="file-browser-toolbar-more" aria-label="更多工具" title="更多工具"
      aria-expanded={open} aria-controls={id} onClick={event => {
        event.currentTarget.focus({ preventScroll: true }); setOpen(value => !value);
      }}><ToolbarIcon name="chevronDown" /></button>}
    <div className="file-browser-toolbar-secondary-slot" data-open={open || undefined} id={id}>
      <div ref={extras} className="file-browser-toolbar-secondary">{secondary}</div>
    </div>
  </div>;
}
