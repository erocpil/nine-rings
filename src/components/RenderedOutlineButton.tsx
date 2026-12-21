import type { RefObject } from "react";
import type { useDesktopDocumentPanels } from "../hooks/useDesktopDocumentPanels";
import { FocusModeIcon } from "./FocusModeBar";

type OutlinePanels = Pick<
  ReturnType<typeof useDesktopDocumentPanels>,
  "pinned" | "startDockDrag" | "enter" | "leave"
>;

/** The heading index updates after a debounce. Keep the desktop button in
 * place so a new first heading cannot move Source out from under a click. */
export function RenderedOutlineButton({
  trigger,
  panels,
  command,
  mobile,
  className,
  wrap,
}: {
  trigger: RefObject<HTMLButtonElement>;
  panels: OutlinePanels;
  command: { enabled: boolean; checked: boolean; run: () => void };
  mobile: boolean;
  className?: string;
  wrap?: boolean;
}) {
  if (mobile && !command.enabled) return null;
  const button = (
    <button
      ref={trigger}
      type="button"
      className={className}
      title={command.enabled ? "文档目录" : "文档目录（暂无标题）"}
      aria-label="文档目录"
      aria-expanded={command.enabled && command.checked}
      disabled={!command.enabled}
      data-document-panel-trigger="outline"
      data-pinned={(command.enabled && panels.pinned("outline")) || undefined}
      onPointerDown={(event) => {
        if (command.enabled) panels.startDockDrag("outline", event.nativeEvent);
      }}
      onPointerEnter={(event) => {
        if (command.enabled) panels.enter("outline", event.pointerType);
      }}
      onPointerLeave={panels.leave}
      onClick={(event) => {
        event.stopPropagation();
        command.run();
      }}
    >
      <FocusModeIcon name="outline" />
    </button>
  );
  return wrap ? <div className="document-outline-control">{button}</div> : button;
}
