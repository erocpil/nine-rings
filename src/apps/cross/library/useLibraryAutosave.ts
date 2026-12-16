import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject } from "react";

interface AutosaveOptions {
  enabled: boolean;
  edited: MutableRefObject<boolean>;
  source: string;
  pending: boolean;
  dirty: boolean;
  blocked: boolean;
  canFlush: () => boolean;
  save: () => Promise<boolean>;
  checkpoint: () => Promise<void>;
  onFailure: (message: string) => void;
}

/** A recovered draft is not silently promoted. Start the debounce after an
 * edit, keep saving parked tabs, and let a concurrent close join the write. */
export function useLibraryAutosave({ enabled, edited, source, pending, dirty, blocked, canFlush, save, checkpoint, onFailure }: AutosaveOptions) {
  const running = useRef<Promise<boolean>>();
  const firstEdit = useRef<number>();
  const flush = useCallback(() => {
    if (running.current) return running.current;
    firstEdit.current = undefined;
    edited.current = false;
    const task = save().finally(() => { running.current = undefined; });
    running.current = task;
    return task;
  }, [edited, save]);
  useEffect(() => {
    if (!enabled || !(edited.current || pending)) {
      firstEdit.current = undefined;
      return;
    }
    if (blocked) return;
    let timer: number;
    const commit = () => {
      if (!canFlush()) {
        timer = window.setTimeout(commit, 200);
        return;
      }
      if (dirty) void flush();
      else {
        // Undo back to the last saved text also clears any intervening draft.
        edited.current = false;
        void checkpoint().catch(cause => onFailure(String(cause)));
      }
    };
    // Bound the debounce during continuous typing, but never interrupt IME.
    firstEdit.current ??= performance.now();
    timer = window.setTimeout(commit, Math.max(0, Math.min(600, firstEdit.current + 3000 - performance.now())));
    return () => window.clearTimeout(timer);
  }, [blocked, canFlush, checkpoint, dirty, edited, enabled, flush, onFailure, pending, source]);
  return { running, flush };
}
