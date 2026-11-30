import { useMemo, useSyncExternalStore } from "react";
import type { DocumentWorkspacePreferences } from "../lib/document-workspace-layout";
import { usePanelPreferences } from "../components/PanelPreferencesContext";
export function useDocumentWorkspace() {
  const { subscribe, documentSnapshot } = usePanelPreferences();
  const value = useSyncExternalStore(subscribe, documentSnapshot, documentSnapshot);
  return useMemo(
    () => JSON.parse(value) as DocumentWorkspacePreferences,
    [value],
  );
}
