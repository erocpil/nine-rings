import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "../hooks/useDialogFocus";
import { useBackdropPreview } from "../hooks/useBackdropPreview";
import { ToolbarIcon } from "./ToolbarIcon";

/** Shared, opaque workspace overlay; it does not replace the mounted editor. */
export function WorkspaceDialog({ title, onClose, children, initialFocusRef, restoreFocusRef, className, headingActions, subpage, previewBackdrop = false, dismissOnBackdrop = true }: {
  title: string; onClose: () => void; children: ReactNode; initialFocusRef?: RefObject<HTMLElement>;
  restoreFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  headingActions?: ReactNode;
  subpage?: { title: string; onBack: () => void };
  previewBackdrop?: boolean;
  dismissOnBackdrop?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const { previewing, handlers } = useBackdropPreview(previewBackdrop);
  useDialogFocus(panel, true, initialFocusRef ?? close, restoreFocusRef);
  useLayoutEffect(() => { back.current?.focus({ preventScroll: true }); }, [subpage?.title]);
  return createPortal(<div className={`workspace-dialog-backdrop${previewBackdrop ? " settings-preview-backdrop" : ""}${previewing ? " settings-peeking" : ""}`}
    {...handlers} onPointerDown={previewBackdrop ? handlers.onPointerDown : event => {
      if (event.target !== event.currentTarget) return;
      if (dismissOnBackdrop) onClose();
      else event.preventDefault();
    }}>
    <div ref={panel} className={className ? `workspace-dialog ${className}` : "workspace-dialog"} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
      onClick={() => {
        // Clicking non-focusable space can leave keyboard focus on body,
        // outside the dialog's Escape handler (notably after a file picker).
        if (panel.current && !panel.current.contains(document.activeElement))
          panel.current.focus({ preventScroll: true });
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          if (subpage) subpage.onBack();
          else onClose();
        }
        event.stopPropagation();
      }}>
      <div className="workspace-dialog-heading">
        {subpage && <button ref={back} type="button" className="btn-icon" aria-label={`返回${title}`} title={`返回${title}`} onClick={subpage.onBack}><ToolbarIcon name="chevronLeft" /></button>}
        <h2>{subpage?.title ?? title}</h2>
        {headingActions}
        <button ref={close} type="button" className="btn-icon" aria-label={`关闭${title}`} onClick={onClose}><ToolbarIcon name="close" /></button>
      </div>
      {children}
    </div>
  </div>, document.body);
}
