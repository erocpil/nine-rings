import { useEffect, useId, useRef, useState } from "react";

export interface DocumentTitleProperties {
  open: boolean;
  toggle(anchor: HTMLElement): void;
}

/** Editable mobile titles reveal their full name; read-only titles toggle properties. */
export function DocumentTitlePreview({ title, className = "", onOpenProperties, properties, revealOnClick = true }: { title: string; className?: string; onOpenProperties?: () => void; properties?: DocumentTitleProperties; revealOnClick?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      root.current?.querySelector("button")?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  if (properties) return <div className="document-title-preview">
    <button type="button" className={`note-title ${className}`} aria-label={`${title || "无标题"}的文档属性`} aria-haspopup="dialog"
      aria-expanded={properties.open} onClick={event => properties.toggle(event.currentTarget)}>{title || "无标题"}</button>
  </div>;
  if (!revealOnClick && !onOpenProperties) return <div className="document-title-preview"><span className={`note-title ${className}`}>{title || "无标题"}</span></div>;
  return <div className="document-title-preview" ref={root}>
    <button type="button" className={`note-title ${className}`} aria-label={onOpenProperties ? "文档属性" : "查看完整标题"}
      aria-expanded={onOpenProperties ? undefined : open} aria-describedby={open ? id : undefined}
      onClick={() => onOpenProperties ? onOpenProperties() : setOpen(value => !value)}>{title || "无标题"}</button>
    {open && <div className="document-title-tooltip" role="tooltip" id={id}>{title || "无标题"}</div>}
  </div>;
}
