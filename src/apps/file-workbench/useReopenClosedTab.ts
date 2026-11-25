import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../../lib/runtime";
import { hasWorkbenchModal } from "./native-lifecycle";

export function useReopenClosedTab(blocked: () => boolean, report: (error: unknown) => void) {
  const callbacks = useRef({ blocked, report });
  useEffect(() => { callbacks.current = { blocked, report }; }, [blocked, report]);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let live = true;
    let pending = false;
    let stop: (() => void) | undefined;
    void listen("workbench:reopen-closed-tab", () => {
      if (!live || pending || callbacks.current.blocked() || hasWorkbenchModal()) return;
      pending = true;
      void invoke("workbench_editor_reopen_closed_tab")
        .catch(error => { if (live) callbacks.current.report(error); })
        .finally(() => { pending = false; });
    }).then(unlisten => {
      if (live) stop = unlisten;
      else unlisten();
    }).catch(error => { if (live) callbacks.current.report(error); });
    return () => { live = false; stop?.(); };
  }, []);
}
