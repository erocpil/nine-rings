import { expandBrowserTree, TREE_LIMITS } from "../lib/local-files/browser-tree-expansion";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { useLocalFileTree, type LocalFileTreePort } from "./useLocalFileTree";
import type { BrowserDirectoryProvider } from "../lib/local-files/browser-contract";
import type { FileNode, FileRoot } from "../lib/local-files/file-model";
import { readBrowserPage } from "../lib/local-files/browser-refresh";
import { appendLocalFileNodes, localFileListKey, type ListedFilePage, type LocalFileListOptions } from "../lib/local-files/tree";

const EMPTY = { expanded: new Set<string>(), children: {} as Record<string, ListedFilePage> };

export function useFileBrowserTree({ enabled, visible, busy, rootId, node, roots, nodes, options, provider, supportsChanges, revision, onError, onAutoRefreshRecovered }: {
  enabled: boolean; visible: boolean; busy: boolean; rootId: string; node: string; roots: FileRoot[]; nodes: FileNode[];
  options: LocalFileListOptions; provider: BrowserDirectoryProvider; supportsChanges: (rootId: string) => boolean;
  revision: string; onError: (message: string) => void; onAutoRefreshRecovered?: () => void;
}) {
  const scope = useMemo(() => ({ rootId, node, provider, enabled }), [rootId, node, provider, enabled]);
  const base = `${rootId}:${node}`;
  const [state, setState] = useState({ scope, ...EMPTY });
  const { expanded, children } = state.scope === scope ? state : EMPTY;
  useEffect(() => {
    // Release large child pages even when the user stays in list view.
    setState(current => current.scope === scope ? current : { scope, ...EMPTY });
  }, [scope]);
  const requestScope = useMemo(() => ({ scope, options, pending: new Map<string, AbortController>() }), [scope, options]);
  const requests = requestScope.pending;
  const listingKey = localFileListKey(options);
  const [, updateRequests] = useState(0);
  const batch = useRef<AbortController | null>(null);
  const [expanding, setExpanding] = useState(false);
  const stop = useCallback(() => {
    batch.current?.abort();
    batch.current = null;
    setExpanding(false);
  }, []);
  // Also invalidate a batch if the root listing changed during the scan.
  useLayoutEffect(() => {
    stop();
    return () => { batch.current?.abort(); batch.current = null; };
  }, [requestScope, revision, visible, nodes, stop]);
  useEffect(() => () => {
    for (const request of requests.values()) request.abort();
  }, [requests]);

  const pages = useMemo(() => ({ ...children, [base]: { nodes, next: null, listingKey } }), [base, nodes, listingKey, children]);
  const watched = useMemo(() => new Set([...expanded, base]), [expanded, base]);
  const setPages = useCallback((action: SetStateAction<Record<string, ListedFilePage>>) => {
    setState(current => {
      if (current.scope !== scope) return current;
      const next = typeof action === "function" ? action(current.children) : action;
      return next === current.children ? current : { ...current, children: next };
    });
  }, [scope]);
  const directory = useMemo<LocalFileTreePort>(() => ({
    list: (root, path, offset, input) => provider.page(root, path, offset, input, new AbortController().signal),
    watch: (root, path, _file, signal, notify) => provider.watchDirectory?.(root, path, signal, notify) ?? Promise.resolve(false),
    supportsDirectoryChanges: supportsChanges,
  }), [provider, supportsChanges]);

  const { reload } = useLocalFileTree({ directory, active: visible && enabled, ready: enabled && Boolean(rootId),
    roots, expanded: watched, pages, options, busy: busy || expanding || requests.size > 0, baseDirectory: base, setPages, onError, onAutoRefreshRecovered });
  const previousRefresh = useRef({ revision, options });
  const reading = busy || expanding || requests.size > 0;
  useEffect(() => {
    if (reading || !visible || !enabled) return;
    if (previousRefresh.current.revision === revision && previousRefresh.current.options === options) return;
    previousRefresh.current = { revision, options };
    void reload().catch(error => onError(String(error)));
  }, [revision, options, reading, visible, enabled, reload, onError]);

  const expandAll = async () => {
    if (!enabled || !visible || requests.size || busy || batch.current) return;
    const operation = new AbortController();
    batch.current = operation;
    setExpanding(true);
    try {
      const limits = roots.find(root => root.id === rootId)?.remoteHost ? TREE_LIMITS.remote : TREE_LIMITS.local;
      const result = await expandBrowserTree({
        parent: node, items: nodes, limits, signal: operation.signal,
        cached: path => {
          const page = children[`${rootId}:${path}`];
          return page?.listingKey === listingKey ? page : undefined;
        },
        read: (path, offset) => readBrowserPage(provider, rootId, path, offset, options, operation.signal),
      });
      if (operation.signal.aborted) return;
      setState(current => {
        if (operation.signal.aborted) return current;
        const previous = current.scope === scope ? current : EMPTY;
        const expanded = new Set(previous.expanded), children = { ...previous.children };
        for (const [path, page] of result.updates) {
          const key = `${rootId}:${path}`;
          expanded.add(key);
          children[key] = { ...page, listingKey };
        }
        return { scope, expanded, children };
      });
      return result;
    } catch (error) {
      if (!operation.signal.aborted) onError(String(error));
    } finally {
      if (batch.current === operation) {
        batch.current = null;
        setExpanding(false);
      }
    }
  };
  const read = async (path: string, offset: number) => {
    if (batch.current) stop();
    const key = `${rootId}:${path}`;
    if (requests.has(key)) return;
    const request = new AbortController();
    requests.set(key, request);
    updateRequests(value => value + 1);
    try {
      const page = await readBrowserPage(provider, rootId, path, offset, options, request.signal);
      setPages(current => ({
        ...current, [key]: { ...page, nodes: offset ? appendLocalFileNodes(current[key]?.nodes ?? [], page.nodes) : page.nodes, listingKey },
      }));
    } catch (error) {
      if (!request.signal.aborted) onError(String(error));
    } finally {
      if (requests.get(key) === request) requests.delete(key);
      if (!request.signal.aborted) updateRequests(value => value + 1);
    }
  };
  const collapseAll = () => {
    stop();
    for (const request of requests.values()) request.abort();
    requests.clear();
    setState({ scope, ...EMPTY });
  };
  const toggle = (item: FileNode) => {
    const key = `${rootId}:${item.id}`;
    if (!enabled || !item.directory || item.link) return;
    if (batch.current) stop();
    if (expanded.has(key)) {
      for (const [path, request] of requests) if (path === key || path.startsWith(`${key}/`)) { request.abort(); requests.delete(path); }
      setState(current => ({
        scope, expanded: new Set([...current.expanded].filter(path => path !== key && !path.startsWith(`${key}/`))),
        children: Object.fromEntries(Object.entries(current.children).filter(([path]) => path !== key && !path.startsWith(`${key}/`))),
      }));
      return;
    }
    setState(current => current.scope === scope ? { ...current, expanded: new Set([...current.expanded, key]) }
      : { scope, expanded: new Set([key]), children: {} });
    void read(item.id, 0);
  };

  const flat = useMemo(() => {
    if (!enabled) return nodes;
    const result: FileNode[] = [];
    const append = (items: readonly FileNode[]) => {
      for (const item of items) {
        result.push(item);
        const key = `${rootId}:${item.id}`;
        const page = children[key];
        if (item.directory && !item.link && expanded.has(key) && page?.listingKey === listingKey) append(page.nodes);
      }
    };
    append(nodes);
    return result;
  }, [enabled, nodes, rootId, expanded, children, listingKey]);

  return {
    nodes: flat, toggle, collapseAll, hasExpanded: expanded.size > 0,
    expandAll, expanding, stop, canExpand: !busy && !requests.size && nodes.some(item => item.directory && !item.link),
    branch: (item: FileNode) => {
      const key = `${rootId}:${item.id}`;
      const page = children[key]?.listingKey === listingKey ? children[key] : undefined;
      const open = expanded.has(key);
      const loading = requests.has(key);
      return { open, loading, empty: open && page?.nodes.length === 0, more: open && !loading && (!page || page.next !== null) ? () => void read(item.id, page?.next ?? 0) : undefined };
    },
  };
}
