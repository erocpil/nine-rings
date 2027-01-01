import { create } from "zustand";
/** Shared toolbar visibility across Cross and Nine Rings hosts.
 * null means each view uses its collapsed-by-default fallback (`?? false`). */
export const useFocusEditorTools = create<{ expanded: boolean | null; setExpanded: (value: boolean | null) => void }>((set) => ({
  expanded: null,
  setExpanded: value => set({ expanded: value }),
}));
