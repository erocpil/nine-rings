import { expect, it, vi } from "vitest";
import type { WorkbenchEditorSession } from "../../src/apps/cross/editor-window";
import {
  trashReleasingTabs,
  type TrashTabsHost,
} from "../../src/apps/cross/trash-tabs";
import type { BrowserJob } from "../../src/lib/local-files/browser-queue-core";

const tab = (name: string, extra = {}): WorkbenchEditorSession => ({
  id: `/r/${name}`,
  file: {
    rootId: "r",
    rootName: "R",
    node: { id: name, name, directory: false, size: 1 },
    ...extra,
  },
});

function setup(
  outcome: BrowserJob["status"] = "completed",
  files = [tab("a"), tab("b"), tab("c")],
) {
  let open = [...files];
  let current: string | null = "/r/b";
  let jobs: BrowserJob[] = [];
  const listeners = new Set<() => void>();
  const holds: boolean[] = [];
  const port = {
    read: async () => ({ files: open, current, revision: 7, closing: null }),
    occupants: vi.fn(async (): Promise<{ id?: string }[]> => [{ id: "/r/b" }]),
    releaseTabs: vi.fn(
      async (_r: string, _n: string, _v: number, ids: string[]) => {
        open = open.filter((item) => !ids.includes(item.id));
        current = open[0]?.id ?? null;
      },
    ),
    openTreeFile: vi.fn(async (_r: string, node: string) => {
      open.push(tab(node));
      current = `/r/${node}`;
      return current;
    }),
    select: vi.fn(async (id: string) => {
      current = id;
    }),
    reorder: vi.fn(async (id: string, anchor: string, after: boolean) => {
      const item = open.find((value) => value.id === id)!;
      open = open.filter((value) => value !== item);
      open.splice(
        open.findIndex((value) => value.id === anchor) + Number(after),
        0,
        item,
      );
    }),
  };
  const host: TrashTabsHost = {
    port,
    queue: {
      getSnapshot: () => jobs,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      isPaused: () => false,
    },
    busy: () => false,
    assertPathClean: async () => {},
    prepare: async () => () => true,
    hold: (held) => {
      holds.push(held);
    },
    report: vi.fn(),
  };
  const enqueue = vi.fn(() => {
    jobs = [{ id: 1, status: "queued" } as BrowserJob];
    queueMicrotask(() => {
      jobs = [{ id: 1, status: outcome } as BrowserJob];
      for (const listener of listeners) listener();
    });
    return 1;
  });
  const run = () => trashReleasingTabs(host, "r", "b", enqueue);
  return {
    host,
    port,
    enqueue,
    run,
    holds,
    ids: () => open.map((item) => item.id),
    current: () => current,
    setCurrent: (id: string) => {
      current = id;
    },
  };
}

it("releases clean tabs before enqueueing", async () => {
  const s = setup();
  s.enqueue.mockImplementationOnce(() => {
    expect(s.ids()).toEqual(["/r/a", "/r/c"]);
    return 1;
  });
  await s.run();
  expect(s.port.releaseTabs).toHaveBeenCalledWith("r", "b", 7, ["/r/b"]);
  expect(s.enqueue).toHaveBeenCalledTimes(1);
  expect(s.holds).toEqual([true, false]);
});

it.each<[string, (s: ReturnType<typeof setup>) => void]>([
  [
    "busy",
    (s) => {
      s.host.busy = () => true;
    },
  ],
  [
    "paused",
    (s) => {
      s.host.queue.isPaused = () => true;
    },
  ],
  [
    "unsupported",
    (s) => {
      s.host.port = { ...s.port, releaseTabs: undefined };
    },
  ],
  [
    "unoccupied",
    (s) => {
      s.port.occupants.mockResolvedValue([]);
    },
  ],
  [
    "other window",
    (s) => {
      s.port.occupants.mockResolvedValue([{ id: "/r/b" }, {}]);
    },
  ],
  [
    "draft",
    (s) => {
      s.host.assertPathClean = async () => {
        throw new Error("PATH_IN_USE");
      };
    },
  ],
  [
    "dirty",
    (s) => {
      s.host.prepare = async () => null;
    },
  ],
])("leaves a %s case to the queue", async (_name, arrange) => {
  const s = setup();
  arrange(s);
  await s.run();
  expect(s.port.releaseTabs).not.toHaveBeenCalled();
  expect(s.enqueue).toHaveBeenCalledTimes(1);
  expect(s.holds.at(-1) ?? false).toBe(false);
});

it("keeps disk-bound draft tabs", async () => {
  const s = setup("completed", [tab("b", { bufferId: "x" })]);
  await s.run();
  expect(s.port.releaseTabs).not.toHaveBeenCalled();
});

it("aborts when a tab changes or cannot be released", async () => {
  const s = setup();
  s.host.prepare = async () => () => false;
  await expect(s.run()).rejects.toThrow("未执行删除");
  s.host.prepare = async () => () => true;
  s.port.releaseTabs.mockRejectedValueOnce(new Error("stale"));
  await expect(s.run()).rejects.toThrow("stale");
  expect(s.enqueue).not.toHaveBeenCalled();
  expect(s.holds.at(-1)).toBe(false);
});

it("restores order and selection after a failed deletion", async () => {
  const s = setup("failed");
  s.setCurrent("/r/c");
  s.port.occupants.mockResolvedValue([{ id: "/r/a" }, { id: "/r/b" }]);
  await s.run();
  expect(s.ids()).toEqual(["/r/a", "/r/b", "/r/c"]);
  expect(s.current()).toBe("/r/c");
  expect(s.host.report).not.toHaveBeenCalled();
});

it("restores tabs when enqueueing throws and reports restore failures", async () => {
  const s = setup("failed");
  s.enqueue.mockImplementationOnce(() => {
    throw new Error("full");
  });
  await expect(s.run()).rejects.toThrow("full");
  expect(s.ids()).toEqual(["/r/a", "/r/b", "/r/c"]);
  s.port.openTreeFile.mockRejectedValueOnce(new Error("gone"));
  await s.run();
  expect(s.host.report).toHaveBeenLastCalledWith(
    expect.stringContaining("未能重新打开：b"),
  );
  s.port.occupants.mockResolvedValue([{ id: "/r/a" }]);
  s.port.reorder.mockRejectedValueOnce(new Error("io"));
  await s.run();
  expect(s.host.report).toHaveBeenLastCalledWith(
    expect.stringContaining("恢复标签时出错"),
  );
});
