import { useEffect, useLayoutEffect, useRef } from "react";
import { observeFileChanges } from "../../lib/local-files/file-watch";
import type { GitLocation, GitReviewPort } from "./model";

// Periodic checks also cover deep paths, remote mounts and backend limits.
export function useGitRefresh(port: GitReviewPort, location: GitLocation | undefined, refresh: () => void) {
  const rootId = location?.rootId, node = location?.node;
  const latest = useRef(refresh);
  useLayoutEffect(() => { latest.current = refresh; }, [refresh]);
  useEffect(() => {
    if (!rootId || node === undefined) return;
    let pending: number | undefined;
    let lastCheck = performance.now();
    const schedule = () => {
      if (document.hidden || pending !== undefined) return;
      pending = window.setTimeout(() => {
        pending = undefined;
        if (document.hidden) return;
        lastCheck = performance.now();
        latest.current();
        watcher?.ensure();
      }, 220);
    };
    const subscribe = port.watch?.({ rootId, node });
    const watcher = subscribe && observeFileChanges(subscribe, schedule);
    watcher?.ensure();
    const interval = port.pollInterval?.({ rootId, node }) ?? 6_000;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      watcher?.ensure();
      if (performance.now() - lastCheck >= (watcher?.active ? Math.max(18_000, interval) : interval - 500)) schedule();
    }, interval);
    const wake = () => { if (!document.hidden) { watcher?.ensure(); schedule(); } };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.clearTimeout(pending);
      window.clearInterval(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
      watcher?.stop();
    };
  }, [port, rootId, node]);
}
