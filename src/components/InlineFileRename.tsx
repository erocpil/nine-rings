import { useLayoutEffect, useRef } from "react";
import type { useInlineFileRename } from "../hooks/useInlineFileRename";

export function InlineFileRename({ rename }: { rename: ReturnType<typeof useInlineFileRename> }) {
  const input = useRef<HTMLInputElement>(null);
  const entry = rename.entry!;
  const { name, directory } = entry.item;
  useLayoutEffect(() => {
    const dot = name.lastIndexOf(".");
    input.current?.focus({ preventScroll: true });
    input.current?.setSelectionRange(0, !directory && dot > 0 && dot < name.length - 1 ? dot : name.length);
  }, [name, directory]);
  const { cancelOutside } = rename;
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(field)) cancelOutside();
    };
    // Blank areas and controls that prevent focus changes do not emit blur.
    field.ownerDocument.addEventListener("pointerdown", outside, true);
    return () => field.ownerDocument.removeEventListener("pointerdown", outside, true);
  }, [cancelOutside]);
  return <input ref={input} type="text" className="file-inline-rename"
    aria-label="重命名" aria-busy={entry.job !== undefined || undefined} aria-invalid={Boolean(entry.error) || undefined} aria-describedby={entry.error ? rename.errorId : undefined}
    value={entry.value} maxLength={255} spellCheck={false} readOnly={entry.job !== undefined || entry.blocked}
    onChange={event => rename.change(event.target.value)}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onContextMenu={event => event.stopPropagation()}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        if (event.key === "Enter" && !event.repeat) rename.submit();
        if (event.key === "Escape") rename.cancel();
      }
    }} />;
}
