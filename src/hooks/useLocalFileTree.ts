import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import {
  AUTO_REFRESH_RETRY_DELAYS_MS,
  AUTO_REFRESH_TRANSIENT_RETRIES,
  formatAutoRefreshFailure,
  isPermanentDirectoryListError,
  isTransientDirectoryListError,
} from "../lib/local-files/auto-refresh-errors";
import { FILE_WATCH_SAFETY_MS, observeFileChanges } from "../lib/local-files/file-watch";
import type { BrowserDirectoryHost } from "../lib/local-files/browser-contract";
import type { FileRoot } from "../lib/local-files/file-model";
import { extendLocalFilePage, isLocalFileDirectoryVisible, localFileListKey, sameLocalFilePage, visibleLocalFileDirectories, type ListedFilePage, type LocalFileListOptions } from "../lib/local-files/tree";

export type LocalFileTreePort = Required<Pick<BrowserDirectoryHost["files"], "list" | "watch">> & {
  supportsDirectoryChanges(rootId: string): boolean;
};

type RefreshFailure = { attempts: number; permanent: boolean; alerted: boolean };

const wait = (ms: number) => new Promise<void>(resolve => {
  window.setTimeout(resolve, ms);
});

export function useLocalFileTree({ directory, active, ready, roots, expanded, pages, options, busy, extraDirectory, baseDirectory, setPages, onError, onAutoRefreshRecovered }: {
  directory: LocalFileTreePort;
  active: boolean; ready: boolean; roots: FileRoot[]; expanded: ReadonlySet<string>;
  pages: Record<string, ListedFilePage>; options: LocalFileListOptions; busy: boolean;
  extraDirectory?: string;
  baseDirectory?: string;
  setPages: Dispatch<SetStateAction<Record<string, ListedFilePage>>>;
  onError: (message: string) => void;
  onAutoRefreshRecovered?: () => void;
}) {
  const latest = useRef({ directory, active, ready, roots, expanded, pages, options, busy, extraDirectory, baseDirectory });
  latest.current = { directory, active, ready, roots, expanded, pages, options, busy, extraDirectory, baseDirectory };
  const alive = useRef(true);
  const failures = useRef(new Map<string, RefreshFailure>());
  const reporters = useRef({ onError, onAutoRefreshRecovered });
  reporters.current = { onError, onAutoRefreshRecovered };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const readPage = useCallback(async (rootId: string, node = "", offset = 0) => {
    const { directory, options } = latest.current;
    const page = await directory.list(rootId, node, offset, options);
    if (!alive.current || latest.current.directory !== directory || latest.current.options !== options)
      throw new DOMException("目录显示条件已变化", "AbortError");
    return { ...page, listingKey: localFileListKey(options) };
  }, []);
  const reload = useCallback(async (background = false, includeSnapshots = false, changed?: ReadonlySet<string>) => {
    const snapshot = latest.current;
    const currentListing = () => alive.current && latest.current.directory === snapshot.directory && latest.current.options === snapshot.options && latest.current.baseDirectory === snapshot.baseDirectory;
    const rootIds = new Set(snapshot.roots.map(root => root.id));
    const keys = visibleLocalFileDirectories(snapshot.expanded, snapshot.pages, rootIds, snapshot.options.showHidden, snapshot.baseDirectory);
    // The inline directory already has a page from an explicit browse request.
    // Revalidate it on later refreshes without reading it again on activation.
    if (!includeSnapshots && snapshot.extraDirectory && !keys.includes(snapshot.extraDirectory)) keys.push(snapshot.extraDirectory);
    const updates: Array<{ key: string; before: ListedFilePage | undefined; page: ListedFilePage }> = [];
    const observedPages = { ...snapshot.pages };
    let manualError: string | undefined;
    let recoveredAlert = false;
    for (const key of keys) {
      if (changed && !changed.has(key)) continue;
      if (!currentListing()) return;
      if (background && (!latest.current.active || document.visibilityState === "hidden" || !document.hasFocus() || latest.current.busy)) break;
      if (key !== latest.current.extraDirectory && !isLocalFileDirectoryVisible(key, latest.current.expanded, observedPages, rootIds, snapshot.options.showHidden, snapshot.baseDirectory)) continue;
      const at = key.indexOf(":"), rootId = key.slice(0, at), node = key.slice(at + 1);
      if (background && !includeSnapshots && !snapshot.directory.supportsDirectoryChanges(rootId)) continue;
      if (!latest.current.roots.some(root => root.id === rootId)) continue;
      const prior = failures.current.get(key);
      // Permanent failures stay quiet until a manual refresh clears them.
      if (background && prior?.permanent && prior.alerted) continue;
      if (!background) failures.current.delete(key);

      const previousCount = snapshot.pages[key]?.nodes.length ?? 0;
      let attempt = 0;
      let lastError: unknown;
      while (true) {
        try {
          // Retain the user's loaded extent instead of reverting a large folder
          // to its first page every time its contents change.
          const page = await extendLocalFilePage(
            await readPage(rootId, node), offset => readPage(rootId, node, offset),
            current => currentListing() && current.nodes.length < previousCount,
          );
          if (!currentListing()) return;
          if (failures.current.get(key)?.alerted) recoveredAlert = true;
          failures.current.delete(key);
          observedPages[key] = page;
          if (snapshot.pages[key]?.listingKey !== page.listingKey || !sameLocalFilePage(snapshot.pages[key], page)) {
            updates.push({ key, before: snapshot.pages[key], page });
          }
          lastError = undefined;
          break;
        } catch (error) {
          lastError = error;
          if (!currentListing() || (error instanceof DOMException && error.name === "AbortError")) return;
          if (!background) break;
          const permanent = isPermanentDirectoryListError(error);
          const transient = isTransientDirectoryListError(error);
          if (permanent || !transient || attempt >= AUTO_REFRESH_TRANSIENT_RETRIES) break;
          const delay = AUTO_REFRESH_RETRY_DELAYS_MS[Math.min(attempt, AUTO_REFRESH_RETRY_DELAYS_MS.length - 1)] ?? 400;
          attempt += 1;
          await wait(delay);
          if (!currentListing()) return;
          if (!latest.current.active || document.visibilityState === "hidden" || !document.hasFocus() || latest.current.busy) break;
        }
      }

      if (lastError === undefined) continue;
      if (!background) {
        manualError ??= `${node || rootId}：${String(lastError)}`;
        continue;
      }
      const permanent = isPermanentDirectoryListError(lastError);
      const existing = failures.current.get(key);
      if (!existing?.alerted) {
        reporters.current.onError(formatAutoRefreshFailure(lastError, permanent));
        failures.current.set(key, { attempts: attempt, permanent, alerted: true });
      } else {
        failures.current.set(key, {
          attempts: attempt,
          permanent: permanent || existing.permanent,
          alerted: true,
        });
      }
    }
    if (!currentListing()) return;
    if (updates.length) setPages(current => {
      if (!currentListing()) return current;
      let next = current;
      for (const update of updates) {
        const rootId = update.key.slice(0, update.key.indexOf(":"));
        if (current[update.key] !== update.before
          || (update.key !== latest.current.extraDirectory && !latest.current.expanded.has(update.key))
          || !latest.current.roots.some(root => root.id === rootId)) continue;
        if (next === current) next = { ...current };
        next[update.key] = update.page;
      }
      return next;
    });
    if (recoveredAlert && ![...failures.current.values()].some(item => item.alerted)) {
      reporters.current.onAutoRefreshRecovered?.();
    }
    if (manualError) throw new Error(`部分目录刷新失败：${manualError}`);
  }, [readPage, setPages]);
  const watches = useRef(new Map<string, ReturnType<typeof observeFileChanges>>());
  const invalidate = useRef<(key: string) => void>(() => {});
  useEffect(() => {
    if (!active || !ready) return;
    const pending = new Set<string>();
    let disposed = false, running = false, all = true, includeSnapshots = true;
    let timer: number | undefined;
    let lastSafety = Date.now();
    const foreground = () => document.visibilityState !== "hidden" && document.hasFocus();
    const refresh = async () => {
      timer = undefined;
      if (disposed || !foreground() || (!all && !pending.size)) return;
      if (latest.current.busy) { schedule(500); return; }
      const keys = all ? undefined : new Set(pending);
      const snapshots = includeSnapshots;
      all = false;
      includeSnapshots = false;
      pending.clear();
      running = true;
      try { await reload(true, snapshots, keys); }
      finally {
        running = false;
        if (all || pending.size) schedule();
      }
    };
    const schedule = (delay = 0) => {
      if (disposed || running || timer !== undefined || !foreground()) return;
      timer = window.setTimeout(() => { void refresh(); }, delay);
    };
    invalidate.current = key => { pending.add(key); schedule(20); };
    const current = watches.current;
    const resume = () => {
      if (!foreground()) return;
      for (const watch of current.values()) watch.ensure();
      all = true;
      schedule();
    };
    const poll = window.setInterval(() => {
      if (!foreground()) return;
      for (const [key, watch] of current) {
        watch.ensure();
        if (!watch.active) pending.add(key);
      }
      if (Date.now() - lastSafety >= FILE_WATCH_SAFETY_MS) {
        lastSafety = Date.now();
        all = true;
      }
      schedule();
    }, 5000);
    schedule();
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.clearInterval(poll);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      for (const watch of current.values()) watch.stop();
      current.clear();
    };
  }, [active, ready, directory, options, baseDirectory, reload]);

  useEffect(() => {
    if (!active || !ready) return;
    const keys = new Set(visibleLocalFileDirectories(expanded, pages, new Set(roots.map(root => root.id)), options.showHidden, baseDirectory));
    if (extraDirectory) keys.add(extraDirectory);
    const current = watches.current;
    for (const [key, watch] of current) {
      if (keys.has(key)) continue;
      watch.stop();
      current.delete(key);
    }
    for (const key of keys) {
      if (current.has(key)) continue;
      const at = key.indexOf(":");
      const rootId = key.slice(0, at), node = key.slice(at + 1);
      if (!directory.supportsDirectoryChanges(rootId)) continue;
      const watch = observeFileChanges(
        (signal, notify) => directory.watch(rootId, node, false, signal, notify),
        () => invalidate.current(key),
      );
      current.set(key, watch);
      watch.ensure();
    }
  });
  return { readPage, reload };
}
