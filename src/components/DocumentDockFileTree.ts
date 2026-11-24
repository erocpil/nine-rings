import { createContext, type RefObject } from "react";
import type { DockDrop } from "../lib/document-dock-layout";

export interface DocumentDockFileTree {
  visible: boolean;
  scope: RefObject<HTMLElement>;
  mount(node: HTMLDivElement | null): void;
  connectDrag(begin?: (event: PointerEvent) => void, openMenu?: (event: MouseEvent, trigger: HTMLElement) => void): void;
  showDropTarget(drop?: DockDrop): void;
}

export const DocumentDockFileTreeContext = createContext<DocumentDockFileTree | null>(null);
