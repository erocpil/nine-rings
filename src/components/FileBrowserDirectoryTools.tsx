import type { ComponentProps } from "react";
import type { FileBrowserMenuAction } from "./FileBrowserContextMenu";
import { ToolbarIcon } from "./ToolbarIcon";

export interface DirectoryTool extends FileBrowserMenuAction {
  id: "back" | "forward" | "parent" | "home" | "refresh" | "list-settings";
  icon: ComponentProps<typeof ToolbarIcon>["name"];
  run: () => void;
}

export function DirectoryButton({ tool }: { tool: DirectoryTool }) {
  return <button type="button" className="btn-icon" aria-label={tool.label} title={tool.hint ?? tool.label}
    disabled={tool.disabled} aria-pressed={tool.checked} onClick={tool.run}><ToolbarIcon name={tool.icon} /></button>;
}
