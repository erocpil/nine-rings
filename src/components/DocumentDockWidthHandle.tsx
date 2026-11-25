import { useEffect, useRef } from "react";
import type { DockSide } from "../lib/document-dock-layout";

interface WidthBounds {
  width: number;
  min: number;
  max: number;
}

interface Props {
  className: string;
  label: string;
  side: DockSide;
  bounds: WidthBounds | ((handle: HTMLElement) => WidthBounds | undefined);
  onStart?(): void;
  onPreview(width?: number): void;
  onCommit(width: number): void;
}

export function DocumentDockWidthHandle({
  className,
  label,
  side,
  bounds,
  onStart,
  onPreview,
  onCommit,
}: Props) {
  const stop = useRef<() => void>();
  useEffect(() => () => stop.current?.(), []);
  const keyboardBounds = typeof bounds === "function" ? undefined : bounds;
  const sign = side === "left" ? 1 : -1;
  const clamp = (width: number, { min, max }: WidthBounds) =>
    Math.min(max, Math.max(min, width));
  return (
    <div
      className={className}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={keyboardBounds ? 0 : undefined}
      aria-valuemin={keyboardBounds?.min}
      aria-valuemax={keyboardBounds?.max}
      aria-valuenow={keyboardBounds?.width}
      onKeyDown={(event) => {
        if (
          !keyboardBounds ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        )
          return;
        const { min, max, width } = keyboardBounds;
        const next =
          event.key === "Home"
            ? min
            : event.key === "End"
              ? max
              : event.key === "ArrowRight"
                ? width + sign * 16
                : event.key === "ArrowLeft"
                  ? width - sign * 16
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        onCommit(clamp(next, keyboardBounds));
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const handle = event.currentTarget;
        const range = typeof bounds === "function" ? bounds(handle) : bounds;
        if (!range) return;
        event.preventDefault();
        event.stopPropagation();
        stop.current?.();
        onStart?.();
        const { pointerId, clientX: startX } = event;
        const owner = handle.ownerDocument.body.style;
        const { cursor, userSelect, webkitUserSelect } = owner;
        owner.cursor = "col-resize";
        owner.userSelect = owner.webkitUserSelect = "none";
        const widthAt = (x: number) =>
          clamp(range.width + (x - startX) * sign, range);
        const finish = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          window.removeEventListener("pointercancel", cancel);
          window.removeEventListener("blur", finish);
          owner.cursor = cursor;
          owner.userSelect = userSelect;
          owner.webkitUserSelect = webkitUserSelect;
          onPreview();
          stop.current = undefined;
        };
        const move = (event: PointerEvent) => {
          if (event.pointerId === pointerId) onPreview(widthAt(event.clientX));
        };
        const up = (event: PointerEvent) => {
          if (event.pointerId !== pointerId) return;
          if (Math.abs(event.clientX - startX) >= 2)
            onCommit(widthAt(event.clientX));
          finish();
        };
        const cancel = (event: PointerEvent) => {
          if (event.pointerId === pointerId) finish();
        };
        stop.current = finish;
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", cancel);
        window.addEventListener("blur", finish);
      }}
    />
  );
}
