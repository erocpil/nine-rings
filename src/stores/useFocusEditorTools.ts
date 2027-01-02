import { create } from "zustand";

/** Optional Playwright seed so specs can force expand/collapse before React boots. */
function readToolsSeed(): boolean | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const seeded = localStorage.getItem("nr:focus-editor-tools");
    if (seeded === "1" || seeded === "true") return true;
    if (seeded === "0" || seeded === "false") return false;
    if (localStorage.getItem("fixture-editor-tools") === "collapsed") return false;
  } catch {
    /* Ignore unavailable storage during early boot. */
  }
  return null;
}

/** Shared toolbar visibility across Cross and Nine Rings hosts.
 * null means each view uses its collapsed-by-default fallback (`?? false`).
 * Vite E2E servers default to expanded so regressions exercise the full chrome. */
export const useFocusEditorTools = create<{ expanded: boolean | null; setExpanded: (value: boolean | null) => void }>((set) => ({
  expanded: readToolsSeed() ?? (import.meta.env.VITE_E2E === "1" ? true : null),
  setExpanded: value => set({ expanded: value }),
}));
