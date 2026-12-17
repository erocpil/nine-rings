import { useEffect, useRef } from "react";
import type { LocalFileSnapshot } from "../../lib/local-files/file-model";

const MAX_DELAY_MS = 2000;
const pending = new Set<() => void>();
function flushPending() {
  for (const flush of [...pending]) flush();
}
function visibilityChanged() {
  if (document.visibilityState === "hidden") flushPending();
}
function register(flush: () => void) {
  if (!pending.size) {
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("pagehide", flushPending);
  }
  pending.add(flush);
  return () => {
    if (!pending.delete(flush) || pending.size) return;
    document.removeEventListener("visibilitychange", visibilityChanged);
    window.removeEventListener("pagehide", flushPending);
  };
}

interface Options {
  identity: string;
  base: LocalFileSnapshot | null;
  source: string;
  dirty: boolean;
  blocked: boolean;
  delay: number;
  canFlush(): boolean;
  checkpoint(): Promise<void>;
  onError(message: string): void;
}

/** Bound the debounce while typing. Only a return to the same disk baseline
 * can retire a draft here. Save, reload, relocation and discard own their cleanup. */
export function useEditorDraftCheckpoint({
  identity, base, source, dirty, blocked, delay, canFlush, checkpoint, onError,
}: Options) {
  const editing = useRef<{ identity: string; base: LocalFileSnapshot; since?: number }>();
  useEffect(() => {
    if (editing.current?.identity !== identity || editing.current?.base !== base) editing.current = undefined;
    if (!base || blocked || (!dirty && !editing.current)) return;
    const session = editing.current ??= { identity, base };
    const now = performance.now();
    session.since ??= now;
    let timer: number;
    let live = true;
    const flush = () => {
      window.clearTimeout(timer);
      if (!canFlush()) {
        timer = window.setTimeout(flush, 200);
        return;
      }
      unregister();
      session.since = undefined;
      if (!dirty) editing.current = undefined;
      void checkpoint().catch(cause => {
        if (live) onError(`草稿暂存失败：${String(cause)}`);
      });
    };
    const unregister = register(flush);
    if (!dirty) flush();
    else timer = window.setTimeout(flush, Math.max(0, Math.min(delay, MAX_DELAY_MS - (now - session.since))));
    return () => {
      live = false;
      unregister();
      window.clearTimeout(timer);
    };
  }, [base, blocked, canFlush, checkpoint, delay, dirty, identity, onError, source]);
}
