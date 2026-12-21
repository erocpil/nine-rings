import { useEffect, useRef, type RefObject } from "react";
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
  // Enabling a stationary button does not dispatch another pointerenter.
  // Respect the same hover delay and docking rules as an ordinary entry.
  const waitingForHeadings = useRef(false);
  useEffect(() => {
    if (!command.enabled || !waitingForHeadings.current) return;
    waitingForHeadings.current = false;
    if (trigger.current?.matches(":hover")) panels.enter("outline", "mouse");
  }, [command.enabled, panels, trigger]);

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
        waitingForHeadings.current = !command.enabled && event.pointerType === "mouse";
        if (command.enabled) panels.enter("outline", event.pointerType);
      }}
      onPointerLeave={(event) => {
        waitingForHeadings.current = false;
        panels.leave(event);
      }}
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
