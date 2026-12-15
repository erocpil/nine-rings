import type { FileNode, FilePage } from "./file-model";
import { browserItemParent } from "./browser-state";
import { appendLocalFileNodes } from "./tree";

// Bound both I/O (including empty folders) and the size of the rendered tree.
// Serial reads allow at most one outstanding request when the user stops.
export const TREE_LIMITS = {
  local: { pages: 100, nodes: 5000 },
  remote: { pages: 24, nodes: 1000 },
};

interface ExpansionOptions {
  parent: string;
  items: readonly FileNode[];
  limits: { pages: number; nodes: number };
  signal: AbortSignal;
  cached(path: string): FilePage | undefined;
  read(path: string, offset: number): Promise<FilePage>;
}

/** Breadth first, limited to the currently listed root and its real children.
 * Results are staged so cancellation never reopens a collapsed branch. */
export async function expandBrowserTree({ parent, items, limits, signal, cached, read }: ExpansionOptions) {
  const queue: string[] = [], seen = new Set<string>(), updates = new Map<string, FilePage>();
  let failed = 0, pages = 0, nodes = 0, limited = false;
  const enqueue = (directory: string, entries: readonly FileNode[]) => {
    for (const item of entries) {
      if (!item.directory || item.link || seen.has(item.id) || browserItemParent(item.id) !== directory) continue;
      seen.add(item.id);
      queue.push(item.id);
    }
  };
  enqueue(parent, items);
  for (const path of queue) {
    signal.throwIfAborted();
    let page = cached(path);
    if (page) enqueue(path, page.nodes);
    while (!page || page.next !== null) {
      if (pages >= limits.pages || nodes >= limits.nodes) { limited = true; break; }
      pages++;
      try {
        const next = await read(path, page?.next ?? 0);
        signal.throwIfAborted();
        if (nodes + next.nodes.length > limits.nodes) { limited = true; break; }
        nodes += next.nodes.length;
        page = { nodes: page ? appendLocalFileNodes(page.nodes, next.nodes) : next.nodes, next: next.next };
        updates.set(path, page);
        enqueue(path, next.nodes);
      } catch {
        signal.throwIfAborted();
        failed++;
        break;
      }
    }
    if (limited) break;
  }
  return { updates, failed, limited, pages, nodes };
}
