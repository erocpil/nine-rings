import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { FILE_WATCH_SAFETY_MS, observeFileChanges } from "../lib/local-files/file-watch";
import type { BrowserDirectoryHost } from "../lib/local-files/browser-contract";
import type { FileRoot } from "../lib/local-files/file-model";
import { extendLocalFilePage, isLocalFileDirectoryVisible, localFileListKey, sameLocalFilePage, visibleLocalFileDirectories, type ListedFilePage, type LocalFileListOptions } from "../lib/local-files/tree";

export type LocalFileTreePort = Required<Pick<BrowserDirectoryHost["files"], "list" | "watch">> & {
  supportsDirectoryChanges(rootId: string): boolean;
};

export function useLocalFileTree({ directory, active, ready, roots, expanded, pages, options, busy, extraDirectory, baseDirectory, setPages, onError }: {
  directory: LocalFileTreePort;
  active: boolean; ready: boolean; roots: FileRoot[]; expanded: ReadonlySet<string>;
  pages: Record<string, ListedFilePage>; options: LocalFileListOptions; busy: boolean;
  extraDirectory?: string;
  baseDirectory?: string;
  setPages: Dispatch<SetStateAction<Record<string, ListedFilePage>>>; onError: (message: string) => void;
}) {
  const latest = useRef({ directory, active, ready, roots, expanded, pages, options, busy, extraDirectory, baseDirectory });
  latest.current = { directory, active, ready, roots, expanded, pages, options, busy, extraDirectory, baseDirectory };
  const alive = useRef(true);
  const failures = useRef(new Set<string>());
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
    for (const key of keys) {
      if (changed && !changed.has(key)) continue;
      if (!currentListing()) return;
      if (background && (!latest.current.active || document.visibilityState === "hidden" || !document.hasFocus() || latest.current.busy)) break;
      if (key !== latest.current.extraDirectory && !isLocalFileDirectoryVisible(key, latest.current.expanded, observedPages, rootIds, snapshot.options.showHidden, snapshot.baseDirectory)) continue;
      const at = key.indexOf(":"), rootId = key.slice(0, at), node = key.slice(at + 1);
      if (background && !includeSnapshots && !snapshot.directory.supportsDirectoryChanges(rootId)) continue;
      if (!latest.current.roots.some(root => root.id === rootId)) continue;
      try {
        // Retain the user's loaded extent instead of reverting a large folder
        // to its first page every time its contents change.
        const previousCount = snapshot.pages[key]?.nodes.length ?? 0;
        const page = await extendLocalFilePage(
          await readPage(rootId, node), offset => readPage(rootId, node, offset),
          current => currentListing() && current.nodes.length < previousCount,
        );
        if (!currentListing()) return;
        failures.current.delete(key);
        observedPages[key] = page;
        if (snapshot.pages[key]?.listingKey !== page.listingKey || !sameLocalFilePage(snapshot.pages[key], page)) updates.push({ key, before: snapshot.pages[key], page });
      } catch (error) {
        if (!currentListing() || (error instanceof DOMException && error.name === "AbortError")) return;
        if (!background) { manualError ??= `${node || rootId}：${String(error)}`; continue; }
        if (!failures.current.has(key)) { failures.current.add(key); onError(`目录自动刷新失败：${String(error)}`); }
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
    if (manualError) throw new Error(`部分目录刷新失败：${manualError}`);
  }, [onError, readPage, setPages]);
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
