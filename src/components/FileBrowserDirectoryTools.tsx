import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { directoryButtonSlots } from "../lib/local-files/browser-directory-tools";
import type { ComponentProps } from "react";
import type { FileBrowserMenuAction } from "./FileBrowserContextMenu";
import { ToolbarIcon } from "./ToolbarIcon";

export interface DirectoryTool extends FileBrowserMenuAction {
  id: "back" | "forward" | "parent" | "home" | "refresh" | "list-settings" | "tree" | "hidden";
  icon: ComponentProps<typeof ToolbarIcon>["name"];
  run: () => void;
}

export function DirectoryButton({ tool }: { tool: DirectoryTool }) {
  return <button type="button" className="btn-icon" data-directory-tool={tool.id} aria-label={tool.label} title={tool.hint ?? tool.label}
    disabled={tool.disabled} aria-pressed={tool.checked} onClick={tool.run}><ToolbarIcon name={tool.icon} /></button>;
}

export function useDirectoryButtonSlots(form: RefObject<HTMLFormElement | null>, compact?: boolean) {
  const more = useRef<HTMLButtonElement>(null);
  const [slots, setSlots] = useState(0);
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const bar = form.current, button = more.current;
    if (!compact || !bar || !button) return;
    const badge = bar.querySelector(".file-browser-pane-badge");
    const filter = bar.querySelector(".file-browser-filter-tool");
    const measure = () => {
      if (!bar.clientWidth) return;
      const style = getComputedStyle(bar), gap = parseFloat(style.columnGap);
      const fixed = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        + [badge, filter, button].reduce((sum, item) => sum + (item ? item.getBoundingClientRect().width + gap : 0), 0);
      const active = document.activeElement;
      focused.current = active?.matches("[data-directory-tool]") && bar.contains(active) ? active : null;
      setSlots(directoryButtonSlots(bar.clientWidth, fixed, button.getBoundingClientRect().width + gap));
    };
    const observer = new ResizeObserver(measure);
    for (const element of [bar, badge, filter, button]) if (element) observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [compact, form]);
  useLayoutEffect(() => {
    if (focused.current && !focused.current.isConnected && document.activeElement === document.body) more.current?.focus({ preventScroll: true });
    focused.current = null;
  }, [slots]);
  return { slots, more };
}
