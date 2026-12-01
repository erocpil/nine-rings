import type { ReactNode } from "react";
import type { FileNode } from "../lib/local-files/file-model";
import type { FileBrowserMenuAction } from "./FileBrowserContextMenu";

export interface FileBrowserPaneLocation {
  rootId: string;
  node: string;
}

/** Optional presentation supplied by the composing application. */
export interface FileBrowserPaneExtension {
  directory(location: FileBrowserPaneLocation, revision: string, side: 0 | 1): ReactNode;
  fileBadge?(location: FileBrowserPaneLocation, item: FileNode): ReactNode;
  fileActions?(location: FileBrowserPaneLocation, item: FileNode, side: 0 | 1): FileBrowserMenuAction[];
  oppositePane?: { source: 0 | 1; content: ReactNode; close: () => void };
}
