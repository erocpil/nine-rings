import { useEffect, useRef } from "react";
import type { BrowserFileOpen } from "../lib/local-files/browser-contract";
import {
  browserJobSettled,
  type BrowserOperationQueueCore,
} from "../lib/local-files/browser-queue-core";

/** The queue confirms the actual path, including any name chosen on conflict. */
export function useOpenCreatedBrowserFile(
  queue: BrowserOperationQueueCore,
  open: ((file: BrowserFileOpen) => Promise<void>) | undefined,
  report: (error: unknown) => void,
) {
  const openCurrent = useRef(open);
  openCurrent.current = open;
  const reportCurrent = useRef(report);
  reportCurrent.current = report;
  const enabled = Boolean(open);
  useEffect(() => {
    if (!enabled) return;
    const seen = new Set<number>();
    const pending: BrowserFileOpen[] = [];
    let active = true,
      opening = false;
    const refresh = () => {
      const jobs = queue.getSnapshot();
      for (const id of seen)
        if (!jobs.some((job) => job.id === id)) seen.delete(id);
      for (const job of jobs) {
        if (
          job.status !== "completed" ||
          seen.has(job.id) ||
          !job.operation.openAfterCreate
        )
          continue;
        const node = job.items[0]?.createdNode;
        if (!node) continue;
        seen.add(job.id);
        pending.push({
          rootId: job.operation.rootId,
          rootName: job.operation.rootName,
          node: {
            id: node,
            name: node.split("/").pop() ?? node,
            directory: false,
            size: 0,
          },
        });
      }
      if (
        opening ||
        !pending.length ||
        jobs.some((job) => !browserJobSettled(job))
      )
        return;
      opening = true;
      void Promise.resolve()
        .then(async () => {
          while (
            active &&
            pending.length &&
            queue.getSnapshot().every(browserJobSettled)
          ) {
            try {
              await openCurrent.current?.(pending.shift()!);
            } catch (cause) {
              if (active) reportCurrent.current(cause);
            }
          }
        })
        .finally(() => {
          opening = false;
          if (active) refresh();
        });
    };
    const unsubscribe = queue.subscribe(refresh);
    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [queue, enabled]);
}
