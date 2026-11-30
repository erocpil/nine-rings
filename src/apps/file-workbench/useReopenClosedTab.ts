import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../../lib/runtime";
import { hasWorkbenchModal } from "./native-lifecycle";

export function useReopenClosedTab(blocked: () => boolean, report: (error: unknown) => void) {
  const callbacks = useRef({ blocked, report });
  useEffect(() => { callbacks.current = { blocked, report }; }, [blocked, report]);
  const active = useRef(false);
  const pending = useRef(false);
  const reopen = useCallback(async () => {
    if (!active.current || pending.current || callbacks.current.blocked() || hasWorkbenchModal()) return;
    pending.current = true;
    try { await invoke("workbench_editor_reopen_closed_tab"); }
    catch (error) { if (active.current) callbacks.current.report(error); }
    finally { pending.current = false; }
  }, []);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let live = true; active.current = true;
    let stop: (() => void) | undefined;
    void listen("workbench:reopen-closed-tab", () => { void reopen(); }).then(unlisten => {
      if (live) stop = unlisten;
      else unlisten();
    }).catch(error => { if (live) callbacks.current.report(error); });
    return () => { live = false; active.current = false; stop?.(); };
  }, [reopen]);
  return reopen;
}
