import "./document-chrome.css";
import { ToolbarIcon } from "./ToolbarIcon";
import { forwardRef, useEffect, useRef, type HTMLAttributes } from "react";

/** Source adapters supply title/permissions/actions; placement and typography
 * belong to common chrome rather than a database or disk-specific container. */
export const DocumentTitleBar = forwardRef<
  HTMLDivElement,
  HTMLAttributes<HTMLDivElement>
>(function DocumentTitleBar({ className = "", ...props }, ref) {
  return <div {...props} ref={ref} className={`note-title-row document-title-bar ${className}`} />;
});

/** The live toolbar remains the command source for selection and context menus.
 * Source/reading/editing presenters supply only applicable command buttons. */
export const DocumentToolbar = forwardRef<
  HTMLDivElement,
  HTMLAttributes<HTMLDivElement> & { kind?: "source" | "document" }
>(function DocumentToolbar(
  { className = "", kind = "document", onFocus, onBlur, ...props },
  ref,
) {
  const sizing = useRef<ResizeObserver>();
  useEffect(() => () => sizing.current?.disconnect(), []);
  return (
    <div
      role="toolbar"
      {...props}
      ref={ref}
      className={`document-toolbar ${kind === "source" ? "" : "editor-menu"} toolbar-full toolbar-scrollable ${className}`}
      onFocus={(event) => {
        onFocus?.(event);
        sizing.current?.disconnect();
        const toolbar = event.currentTarget;
        const target = event.target;
        if (event.defaultPrevented || target === toolbar || !toolbar.contains(target)
          || target.closest(".menu-dropdown-list")) return;
        // The document rail may settle one frame after a resize or dock change.
        // Only follow the focused control, never an ordinary wheel/track drag.
        const reveal = () => {
          if (document.activeElement !== target || toolbar.scrollWidth <= toolbar.clientWidth) return;
          const control = target.getBoundingClientRect();
          const left = toolbar.getBoundingClientRect().left + toolbar.clientLeft;
          const right = left + toolbar.clientWidth;
          if (control.left < left) toolbar.scrollLeft += control.left - left;
          else if (control.right > right) toolbar.scrollLeft += control.right - right;
        };
        reveal();
        sizing.current = new ResizeObserver(reveal);
        sizing.current.observe(toolbar);
      }}
      onBlur={(event) => {
        sizing.current?.disconnect();
        onBlur?.(event);
      }}
    />
  );
});

/** The lock reflects editing permission, independently of where content lives. */
export function DocumentAccessToggle({
  readonly = false,
  className = "",
  ...props
}: Omit<import("react").ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  readonly?: boolean;
}) {
  return (
    <button
      type="button"
      {...props}
      className={`note-readonly-badge note-readonly-action ${className}`}
      data-document-readonly={readonly}
      aria-pressed={readonly}
    >
      <ToolbarIcon name={readonly ? "lock" : "unlock"} />
    </button>
  );
}
