import { useEffect, useRef } from "react";
import type { BrowserDirectoryProvider } from "../lib/local-files/browser-contract";
import type { FileNode, FilePage, LocalFileFingerprint } from "../lib/local-files/service";
import type { LocalFileListOptions } from "../lib/local-files/tree";
import { readBrowserRefresh } from "../lib/local-files/browser-refresh";
import { FILE_WATCH_SAFETY_MS, observeFileChanges } from "../lib/local-files/file-watch";

const foreground = () => document.visibilityState !== "hidden" && document.hasFocus();

interface Snapshot {
  ready: boolean; nodes: FileNode[]; visibleIds: string[];
  apply: (page: FilePage, properties: Record<string, LocalFileFingerprint>) => void;
}
export function useFileBrowserRefresh({ enabled, identity, rootId, node, options, provider, snapshot, canRead, onError }: {
  enabled: boolean; identity: string; rootId: string; node: string; options: LocalFileListOptions;
  provider: BrowserDirectoryProvider; snapshot: Snapshot;
  canRead: () => boolean; onError: (message: string) => void;
}) {
  const latest = useRef({ snapshot, canRead, onError });
  latest.current = { snapshot, canRead, onError };
  const wakeIfDirty = useRef(() => {});
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let running = false, failed = false, dirty = false;
    let pollTimer: number | undefined, refreshTimer: number | undefined;
    let lastSweep = 0;
    const check = async () => {
      refreshTimer = undefined;
      if (!dirty || running || controller.signal.aborted || !foreground()) return;
      if (!latest.current.snapshot.ready) return;
      if (!latest.current.canRead()) {
        queue(500);
        return;
      }
      const before = latest.current.snapshot;
      dirty = false;
      running = true;
      lastSweep = Date.now();
      try {
        const result = await readBrowserRefresh(provider, rootId, node, options, before.nodes.length, before.visibleIds, controller.signal);
        if (controller.signal.aborted || !foreground()) return;
        if (!latest.current.snapshot.ready || latest.current.snapshot.nodes !== before.nodes || !latest.current.canRead()) {
          dirty = true;
          return;
        }
        failed = false;
        latest.current.snapshot.apply(result.page, result.properties);
      } catch (reason) {
        if (!controller.signal.aborted && !failed) { failed = true; latest.current.onError(`目录自动检查失败，可手动刷新：${String(reason)}`); }
      } finally {
        running = false;
        if (dirty) queue(50);
      }
    };
    const queue = (delay = 0) => {
      dirty = true;
      if (running || refreshTimer !== undefined || controller.signal.aborted || !foreground()) return;
      refreshTimer = window.setTimeout(() => { void check(); }, delay);
    };
    const watch = provider.watchDirectory && observeFileChanges(
      (signal, notify) => provider.watchDirectory!(rootId, node, signal, notify), () => queue(),
    );
    const resume = () => {
      if (!foreground()) return;
      watch?.ensure();
      queue();
    };
    wakeIfDirty.current = () => { if (dirty) queue(); };
    const poll = () => {
      if (foreground()) {
        watch?.ensure();
        // Very large loaded folders already have a longer idle gap between sweeps.
        const interval = Math.max(5000, Math.ceil(Math.min(10000, latest.current.snapshot.nodes.length) / 200) * 1000);
        const delay = Math.max(interval, watch?.active ? FILE_WATCH_SAFETY_MS : 0);
        if (Date.now() - lastSweep >= delay) queue();
      }
      pollTimer = window.setTimeout(poll, 5000);
    };
    watch?.ensure();
    pollTimer = window.setTimeout(poll, 250);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      wakeIfDirty.current = () => {};
      controller.abort();
      watch?.stop();
      clearTimeout(pollTimer);
      clearTimeout(refreshTimer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
    // identity includes every enumeration option; callbacks use the latest UI snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, identity, provider]);
  useEffect(() => { if (snapshot.ready) wakeIfDirty.current(); }, [snapshot.ready]);
}
