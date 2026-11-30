import type { ReactNode } from "react";
import type { FileNode } from "../lib/local-files/file-model";
import type { FileBrowserMenuAction } from "./FileBrowserContextMenu";

export interface FileBrowserPaneLocation {
  rootId: string;
  node: string;
}

/** Optional presentation supplied by the composing application. */
export interface FileBrowserPaneExtension {
  directory(location: FileBrowserPaneLocation, revision: string): ReactNode;
  fileBadge?(location: FileBrowserPaneLocation, item: FileNode): ReactNode;
  fileActions?(location: FileBrowserPaneLocation, item: FileNode): FileBrowserMenuAction[];
}
