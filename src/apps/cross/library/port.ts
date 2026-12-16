import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export const LIBRARY_ROOT = "cross-library";
export interface LibraryEntry {
  id: string;
  parentId: string | null;
  title: string;
  createdMs: number;
  modifiedMs: number;
  size: number;
  hasDraft: boolean;
}
export interface LibraryStamp {
  version: number;
  revision: number;
  modifiedMs: number;
}
export interface LibraryDocument extends LibraryStamp { source: string; draft: string | null }
export interface NewLibraryDocument { parentIndex: number | null; title: string; source: string }
export type LibraryChange = { kind: "save" | "checkpoint"; source: string } | { kind: "discardDraft" };
export interface LibraryDocumentPort {
  read(id: string): Promise<LibraryDocument>;
  write(id: string, expectedVersion: number, change: LibraryChange): Promise<LibraryStamp>;
}
export const libraryDocumentPort: LibraryDocumentPort = {
  read: id => invoke("workbench_library_read", { id }),
  write: (id, expectedVersion, change) => invoke("workbench_library_write", { id, expectedVersion, change }),
};
export const libraryBrowserPort = {
  list: () => invoke<LibraryEntry[]>("workbench_library_list"),
  search: (query: string) => invoke<string[]>("workbench_library_search", { query }),
  create: (title: string, parentId: string | null) => invoke<LibraryEntry>("workbench_library_create", { title, parentId }),
  importDocuments: (parentId: string | null, documents: NewLibraryDocument[]) => invoke<string[]>("workbench_library_import", { parentId, documents }),
  open: (id: string) => invoke<void>("workbench_library_open", { id }),
  listen: (refresh: () => void) => listen("workbench:library-changed", refresh),
};
