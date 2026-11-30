import { createContext, useContext } from "react";
import { createMemoryPanelPreferences } from "../lib/panel-preferences";

export const PanelPreferencesContext = createContext(createMemoryPanelPreferences());
export const usePanelPreferences = () => useContext(PanelPreferencesContext);
