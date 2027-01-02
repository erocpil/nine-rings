import type { FileDecodeMode } from "../../lib/local-files/file-model";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../../lib/runtime";
import type { BrowserFileOpen } from "../../lib/local-files/browser-contract";
export interface WorkbenchEditorSession { id: string; file: BrowserFileOpen & { libraryDocumentId?: string; bufferId?: string; bufferPath?: string; untitled?: boolean; sessionKey?: string; relocatedFrom?: string }; openRevision?: number }
export interface WorkbenchRelocationRequest { id: string; token: number; targetNode: string; targetRootId?: string }
export interface WorkbenchEditorState { files: WorkbenchEditorSession[]; current: string | null; revision: number; closing: { token: number; quit: boolean; phase?: "review" | "waiting" | "prepared" | "commit" | "finished" } | null; relocation?: WorkbenchRelocationRequest | null; restoredFiles?: readonly string[] }
export const editorSessionKey = (item: WorkbenchEditorSession) => item.file.sessionKey ?? item.id;
export async function showWorkbenchManual() {
  if (isTauriRuntime()) await invoke("workbench_show_manual");
  else window.open(new URL("./cross-manual.html", window.location.href), "_blank", "noopener");
}
export interface WorkbenchEditorPort {
  read(): Promise<WorkbenchEditorState>;
  listen(changed: () => void): Promise<() => void>;
  select(id: string): Promise<void>;
  reorder(id: string, anchor: string, after: boolean): Promise<void>;
  followLink?(sourceId: string, rootId: string, node: string, fragment?: string): Promise<string | null>;
  focusOtherWindow?(rootId: string, node: string): Promise<boolean>;
  openTreeFile?(rootId: string, node: string, replace?: { id: string; discardUntitled: boolean }, encoding?: FileDecodeMode): Promise<string>;
  remove(id: string, discardUntitled?: boolean): Promise<void>;
  /** `id` is present only for tabs owned by this window. */
  occupants?(rootId: string, node: string): Promise<{ id?: string }[]>;
  releaseTabs?(rootId: string, node: string, revision: number, ids: string[]): Promise<void>;
  confirm(token: number, id: string): Promise<void>;
  finish(token: number, cancelled: boolean, discardUntitled?: string[], commitPrepared?: boolean): Promise<void>;
  showBrowser(id?: string): Promise<void>;
  listenQuit?(request: () => void): Promise<() => void>;
  quit?(): Promise<void>;
  relocationReply?(token: number, revision?: string, reason?: string): Promise<void>;
  relocationPreferencesDone?(id: string, from: string): Promise<void>;
}
export const editorWindowPort: WorkbenchEditorPort = {
  read: () => invoke("workbench_editor_state"),
  listen: changed => listen("workbench:editor-changed", changed),
  select: id => invoke("workbench_editor_select", { id }),
  reorder: (id, anchor, after) => invoke("workbench_editor_reorder", { id, anchor, after }),
  followLink: (sourceId, rootId, node, fragment) => invoke("workbench_follow_editor_link", { sourceId, rootId, node, ...(fragment ? { fragment } : {}) }),
  async focusOtherWindow(rootId, node) {
    const tabs = await invoke<{ token: string; otherWindow: boolean }[]>("workbench_editor_occupants", { rootId, node });
    const existing = tabs.find(tab => tab.otherWindow);
    if (!existing) return false;
    await invoke("workbench_editor_occupants", { rootId, node, focus: existing.token });
    return true;
  },
  openTreeFile: (rootId, node, replace, encoding) => invoke("workbench_editor_open_tree_file", { rootId, node, ...(replace ? { replace } : {}), ...(encoding ? { encoding } : {}) }),
  remove: (id, discardUntitled) => invoke("workbench_editor_remove", { id, ...(discardUntitled ? { discardUntitled } : {}) }),
  occupants: (rootId, node) => invoke("workbench_editor_occupants", { rootId, node }),
  releaseTabs: (rootId, node, revision, ids) => invoke("workbench_editor_release_tabs", { rootId, node, revision, ids }),
  confirm: (token, id) => invoke("workbench_editor_confirm_file", { token, id }),
  finish: (token, cancelled, discardUntitled, commitPrepared) => invoke("workbench_editor_finish_close", { token, cancelled, ...(commitPrepared ? { commitPrepared } : {}), ...(discardUntitled?.length ? { discardUntitled } : {}) }),
  showBrowser: id => invoke("workbench_show_browser", { id: id ?? null }),
  listenQuit: request => listen("workbench:confirm-quit", request),
  quit: () => invoke("workbench_editor_request_quit"),
  relocationReply: (token, revision, reason) => invoke("workbench_editor_relocation_reply", { token, revision: revision ?? null, reason: reason ?? null }),
  relocationPreferencesDone: (id, from) => invoke("workbench_editor_relocation_preferences_done", { id, from }),
};
export const openWorkbenchEditor = (file: BrowserFileOpen) => invoke<void>("workbench_open_editor", { rootId: file.rootId, node: file.node.id, location: file.location ?? null, ...(file.headingFragment ? { headingFragment: file.headingFragment } : {}) });
export const readWorkbenchLinkOrigin = (sourceId: string) =>
  invoke<{ rootId: string; node: string } | null>("workbench_editor_link_origin", { sourceId });
export const showWorkbenchEditor = () => invoke<void>("workbench_show_editor");
export const workbenchWindowRole = () => invoke<"browser" | "editor" | undefined>("workbench_window_role");
export const notifyEditorSaved = (rootId: string, node: string) => invoke<void>("workbench_editor_saved", { rootId, node });

/** Coalesce event bursts while a read is in flight. The backend snapshot owns the session list. */
export async function watchWorkbenchEditor(port: WorkbenchEditorPort, update: (state: WorkbenchEditorState) => void, error: (cause: unknown) => void) {
  let live = true, revision = -1, reading = false, pending = false;
  const refresh = async () => {
    pending = true;
    if (reading) return;
    reading = true;
    try {
      while (live && pending) {
        pending = false;
        try {
          const state = await port.read();
          if (live && state.revision > revision) {
            revision = state.revision;
            update(state);
          }
        } catch (cause) {
          if (live) error(cause);
        }
      }
    } finally {
      reading = false;
    }
  };
  const unlisten = await port.listen(() => { void refresh(); });
  await refresh();
  return () => { live = false; unlisten(); };
}

export interface WorkbenchEditorPresence { present: boolean; revision: number }
export const readEditorPresence = () => invoke<WorkbenchEditorPresence>("workbench_editor_presence");
