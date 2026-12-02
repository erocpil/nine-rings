import type { ReactNode } from "react";
import type { FileNode } from "../lib/local-files/file-model";
import type { FileBrowserMenuAction } from "./FileBrowserContextMenu";

export interface FileBrowserPaneLocation {
  rootId: string;
  node: string;
}

export type FileBrowserCurrentItem = Pick<FileNode, "id" | "directory" | "link">;

export interface FileBrowserPreviewSource {
  tabId: string;
  directory?: FileBrowserPaneLocation;
  item?: FileBrowserCurrentItem;
  selectionRevision?: number;
}

/** Optional presentation supplied by the composing application. */
export interface FileBrowserPaneExtension {
  directory(location: FileBrowserPaneLocation, revision: string, side: 0 | 1, reportError: (message: string) => void): ReactNode;
  fileBadge?(location: FileBrowserPaneLocation, item: FileNode): ReactNode;
  fileActions?(location: FileBrowserPaneLocation, item: FileNode, side: 0 | 1, reportError: (message: string) => void): FileBrowserMenuAction[];
  oppositePane?: { source: 0 | 1; content: (source: FileBrowserPreviewSource) => ReactNode; close: () => void };
}
