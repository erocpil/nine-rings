import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { directoryButtonSlots, DIRECTORY_TOOLS, type DirectoryToolId } from "../lib/local-files/browser-directory-tools";
import type { FileBrowserMenuAction } from "./FileBrowserContextMenu";
import { ToolbarIcon } from "./ToolbarIcon";

export interface DirectoryAction extends FileBrowserMenuAction {
  id?: DirectoryToolId;
  running?: boolean;
}
export interface DirectoryTool extends DirectoryAction {
  id: DirectoryToolId;
  run: () => void;
}

export function DirectoryButton({ tool, divider, onOpen, expanded }: {
  tool: DirectoryAction & { id: DirectoryToolId }; divider?: boolean; expanded?: boolean; onOpen?(element: HTMLButtonElement): void;
}) {
  return <button type="button" className="btn-icon" data-directory-tool={tool.id} data-divider={divider || undefined}
    aria-label={tool.label} title={tool.hint ?? tool.label} disabled={tool.disabled} aria-pressed={tool.checked}
    aria-haspopup={tool.children ? "menu" : undefined} aria-expanded={tool.children ? Boolean(expanded) : undefined}
    onClick={event => tool.children ? onOpen?.(event.currentTarget) : tool.run?.()}><ToolbarIcon name={tool.running ? "close" : DIRECTORY_TOOLS[tool.id][1]} /></button>;
}

export function useDirectoryButtonSlots(form: RefObject<HTMLFormElement | null>, compact?: boolean, filterVisible = true) {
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
  }, [compact, form, filterVisible]);
  useLayoutEffect(() => {
    if (focused.current && !focused.current.isConnected && document.activeElement === document.body) more.current?.focus({ preventScroll: true });
    focused.current = null;
  }, [slots]);
  return { slots, more };
}
