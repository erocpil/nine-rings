import { normalizeDocumentWorkspace, type DocumentWorkspaceOrigin, type DocumentWorkspacePreferences } from "./document-workspace-layout";
import type { DocumentDockLayout } from "./document-dock-layout";
import { normalizeWorkspaceLayout, type WorkspaceLayout } from "./workspace-layout";

export interface PanelPreferences {
  documentSnapshot(): string;
  workspaceSnapshot(): string;
  subscribe(notify: () => void): () => void;
  updateDocument(change: (current: DocumentWorkspacePreferences) => DocumentWorkspacePreferences): boolean;
  updateWorkspace(patch: Partial<WorkspaceLayout>): boolean;
}

export function updateCompactPanel(port: PanelPreferences, origin: DocumentWorkspaceOrigin, patch: Partial<DocumentWorkspacePreferences["compact"]["local"]>) {
  return port.updateDocument(current => ({
    ...current, compact: { ...current.compact, [origin]: { ...current.compact[origin], ...patch } },
  }));
}

export function updatePanelDock(port: PanelPreferences, origin: DocumentWorkspaceOrigin, change: (dock?: DocumentDockLayout) => DocumentDockLayout | undefined) {
  return port.updateDocument(current => ({
    ...current, docks: { ...current.docks, [origin]: change(current.docks?.[origin]) },
  }));
}

export function createMemoryPanelPreferences(): PanelPreferences {
  let document = normalizeDocumentWorkspace(null);
  let workspace = normalizeWorkspaceLayout(null);
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(listener => listener());
  return {
    documentSnapshot: () => JSON.stringify(document),
    workspaceSnapshot: () => JSON.stringify(workspace),
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    updateDocument(change) {
      document = normalizeDocumentWorkspace(change(document));
      notify();
      return true;
    },
    updateWorkspace(patch) {
      workspace = normalizeWorkspaceLayout({ ...workspace, ...patch });
      notify();
      return true;
    },
  };
}
