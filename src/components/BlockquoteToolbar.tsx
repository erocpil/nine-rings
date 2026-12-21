import { QUOTE_ALERTS, type QuoteAlert } from "../lib/quote-alert-colors";
import { useRef, type MouseEventHandler } from "react";
import { EditorFoldIcon } from "./EditorFoldIcon";
import { BlockCopyButton } from "./BlockCopyButton";
import { ToolbarIcon } from "./ToolbarIcon";
import { blockquoteCaption } from "../lib/structured-block-display";

export function BlockquoteToolbar({ text, collapsed, toggle, onOpen, position, alert, title, copy }: {
  text: string;
  collapsed: boolean;
  toggle: () => void;
  onOpen?: MouseEventHandler<HTMLButtonElement>;
  position?: number;
  alert?: string;
  title?: string;
  copy(): Promise<void>;
}) {
  const kind = alert && Object.prototype.hasOwnProperty.call(QUOTE_ALERTS, alert) ? QUOTE_ALERTS[alert as QuoteAlert] : null;
  const suppressClickUntilRef = useRef(0);
  const touchRef = useRef<{ identifier: number; x: number; y: number; moved: boolean } | null>(null);
  return (
      <div className="blockquote-toolbar" data-pdf-exclude contentEditable={false}>
        <span className="structured-block-symbol" aria-hidden="true">{kind?.symbol ?? "❝"}</span>
        <span className="structured-block-caption">{title ?? kind?.label ?? (alert || blockquoteCaption(text, collapsed))}</span>
        <BlockCopyButton subject="引用块" copy={copy} />
        <button type="button" className="block-workspace-open" title="放大阅读引用块" aria-label="放大阅读引用块"
          onMouseDown={event => event.preventDefault()}
          data-workspace-position={position} onClick={onOpen}><ToolbarIcon name="expandDiagonal" /></button>
        <button
          type="button"
          className="blockquote-collapse-toggle"
          onMouseDown={(event) => event.preventDefault()}
          onTouchStart={(event) => {
            const touch = event.changedTouches[0];
            if (!touch) return;
            touchRef.current = {
              identifier: touch.identifier,
              x: touch.clientX,
              y: touch.clientY,
              moved: false,
            };
          }}
          onTouchMove={(event) => {
            const gesture = touchRef.current;
            if (!gesture) return;
            const touch = Array.from(event.touches)
              .find((item) => item.identifier === gesture.identifier);
            if (!touch || Math.hypot(touch.clientX - gesture.x, touch.clientY - gesture.y) > 12) {
              gesture.moved = true;
            }
          }}
          onTouchCancel={() => { touchRef.current = null; }}
          onTouchEnd={(event) => {
            const gesture = touchRef.current;
            touchRef.current = null;
            if (!gesture || gesture.moved) return;
            const touch = Array.from(event.changedTouches)
              .find((item) => item.identifier === gesture.identifier);
            if (!touch || Math.hypot(touch.clientX - gesture.x, touch.clientY - gesture.y) > 12) return;
            const now = Date.now();
            event.preventDefault();
            event.stopPropagation();
            suppressClickUntilRef.current = now + 500;
            toggle();
          }}
          onPointerUp={(event) => {
            if (event.pointerType !== "touch") return;
            const gesture = touchRef.current;
            if (!gesture || gesture.moved || Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 12) return;
            // Consume this gesture so its subsequent touchend cannot toggle again.
            touchRef.current = null;
            event.preventDefault();
            event.stopPropagation();
            const now = Date.now();
            suppressClickUntilRef.current = now + 500;
            toggle();
          }}
          onClick={() => {
            if (Date.now() < suppressClickUntilRef.current) return;
            toggle();
          }}
          aria-label={collapsed ? "展开引用块" : "折叠引用块"}
          aria-expanded={!collapsed}
          title={collapsed ? "展开引用块" : "折叠引用块"}
        ><span className="blockquote-fold-icon" aria-hidden="true"><EditorFoldIcon scope="block" expanded={!collapsed} /></span></button>
      </div>
  );
}
