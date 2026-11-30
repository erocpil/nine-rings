import { DOCUMENT_WORKSPACE_EVENT, readDocumentWorkspace, saveDocumentWorkspace } from "./document-workspace-layout";
import { WORKSPACE_LAYOUT_EVENT, readWorkspaceLayout, saveWorkspaceLayout } from "./workspace-layout";
import type { PanelPreferences } from "./panel-preferences";

export const browserPanelPreferences: PanelPreferences = {
  documentSnapshot: () => JSON.stringify(readDocumentWorkspace()),
  workspaceSnapshot: () => JSON.stringify(readWorkspaceLayout()),
  subscribe(notify) {
    const events = [DOCUMENT_WORKSPACE_EVENT, WORKSPACE_LAYOUT_EVENT, "storage"];
    events.forEach(event => window.addEventListener(event, notify));
    return () => events.forEach(event => window.removeEventListener(event, notify));
  },
  updateDocument: saveDocumentWorkspace,
  updateWorkspace: saveWorkspaceLayout,
};
