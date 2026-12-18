import { useEffect, useLayoutEffect, useRef } from "react";
import { api } from "../lib/api";
import { bindDocumentHistory, documentNavigationBlocked, requestDocumentNavigation } from "../lib/document-navigation";
import type { Note } from "../types/models";
import { useNavigationStore } from "../stores/useNavigationStore";
import { useNotesStore } from "../stores/useNotesStore";

export function useDocumentNavigation({ noteId, enabled, flush, select }: {
  noteId: string | null; enabled: boolean; flush: () => Promise<void>; select: (note: Note) => void;
}) {
  const latest = useRef({ enabled, flush, select });
  latest.current = { enabled, flush, select };
  useLayoutEffect(() => {
    if (noteId) useNavigationStore.getState().activate(noteId);
  }, [noteId]);
  useEffect(() => { useNavigationStore.setState({ enabled }); }, [enabled]);
  useEffect(() => {
    // Always suppress browser history, including while a modal blocks the document.
    const mouse = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "mouseup") requestDocumentNavigation(event.button === 3 ? -1 : 1);
    };
    const phases = ["mousedown", "mouseup", "auxclick"] as const;
    for (const name of phases) window.addEventListener(name, mouse, true);
    return () => {
      for (const name of phases) window.removeEventListener(name, mouse, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (!enabled) return;
    let alive = true;
    const blocked = () => !latest.current.enabled || documentNavigationBlocked();
    const navigate = async (direction: -1 | 1) => {
      if (blocked() || useNavigationStore.getState().busy) return;
      let state = useNavigationStore.getState();
      if (!state.entries[state.index + direction]) return;
      const origin = useNotesStore.getState().selectedNote?.id;
      let revision = state.revision;
      let index = state.index + direction;
      useNavigationStore.setState({ busy: true });
      try {
        await latest.current.flush();
        while (alive && !blocked()) {
          state = useNavigationStore.getState();
          if (revision !== state.revision || useNotesStore.getState().selectedNote?.id !== origin) return;
          const location = state.entries[index];
          if (!location) return;
          const note = await api.notes.get(location.noteId);
          if (!alive || blocked() || revision !== useNavigationStore.getState().revision || useNotesStore.getState().selectedNote?.id !== origin) return;
          if (!note) {
            // The missing document can occupy several adjacent entries,
            // including the current one. Continue from the removed target's
            // gap rather than skipping the next surviving destination.
            index = state.entries.slice(0, index).filter(item => item.noteId !== location.noteId).length
              + (direction < 0 ? -1 : 0);
            state.remove(location.noteId);
            revision = useNavigationStore.getState().revision;
            continue;
          }
          useNavigationStore.getState().restore(index);
          if (note.id !== origin) latest.current.select(note);
          return;
        }
      } catch (error) {
        useNotesStore.setState({ error: `无法跳转，当前位置已保留：${error instanceof Error ? error.message : String(error)}` });
      } finally { if (alive) useNavigationStore.setState({ busy: false }); }
    };
    const unbind = bindDocumentHistory(navigate);
    return () => {
      alive = false;
      useNavigationStore.setState({ busy: false });
      unbind();
    };
  }, [enabled]);
}
