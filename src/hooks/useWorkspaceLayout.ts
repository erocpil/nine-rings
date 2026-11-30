import { useMemo, useSyncExternalStore } from "react";
import type { WorkspaceLayout } from "../lib/workspace-layout";
import { usePanelPreferences } from "../components/PanelPreferencesContext";
export function useWorkspaceLayout() {
  const { subscribe, workspaceSnapshot } = usePanelPreferences();
  const value = useSyncExternalStore(subscribe, workspaceSnapshot, workspaceSnapshot);
  return useMemo(
    () => JSON.parse(value) as WorkspaceLayout,
    [value],
  );
}
