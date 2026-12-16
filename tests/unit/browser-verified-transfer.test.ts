import { expect, it, vi } from "vitest";
import {
  reviewComparedTransfers,
  type VerifiedTransferPort,
} from "../../src/lib/local-files/browser-verified-transfer";
import { createWorkbenchOperations } from "../../src/apps/cross/operations";
import { isLocalOperationLocked } from "../../src/lib/local-files/operation-lock";
import type { LocalDraftStore } from "../../src/lib/local-files/recovery";
import { retryBrowserItems } from "../../src/lib/local-files/browser-queue-core";
const file = { digest: "d".repeat(64), stamp: "v", size: 3 };
const review = {
  source: { parent: "a", file },
  target: { parent: "b", file: null },
};
const node = { id: "from/sub/f", name: "f", directory: false, size: 3 };
function setup() {
  const transfer = vi.fn<VerifiedTransferPort["copy"]>(async () => ({
    ...review.target,
    file,
  }));
  const port = {
    review: vi.fn(async () => structuredClone(review)),
    copy: transfer,
    writable: vi.fn(() => true),
  };
  const controller = new AbortController();
  const plan = () =>
    reviewComparedTransfers(
      [
        { name: "sub", status: "directory" },
        { name: "sub/f", status: "left", left: node },
        {
          name: "same",
          status: "metadata",
          left: { ...node, id: "from/same" },
          right: node,
        },
        {
          name: "link",
          status: "left",
          left: { ...node, id: "from/link", link: "file" },
        },
        {
          name: "orphan/f",
          status: "left",
          left: { ...node, id: "from/orphan/f" },
        },
      ],
      new Set(["sub/f", "same", "link", "orphan/f"]),
      [
        { rootId: "one", node: "from" },
        { rootId: "two", node: "to" },
      ],
      ["A", "B"],
      0,
      port,
      controller.signal,
      vi.fn(),
    );
  const files = {
    transferReviewed: transfer,
    transfer: vi.fn(),
    move: vi.fn(),
    trash: vi.fn(),
    create: vi.fn(),
  };
  const notify = vi.fn();
  const drafts: LocalDraftStore = {
    list: vi.fn(async () => []),
    read: vi.fn(),
    write: vi.fn(),
    remove: vi.fn(),
  };
  const operations = createWorkbenchOperations(
    {
      files,
      notify,
      assertActive: vi.fn(),
      resolvePath: async (root, path) => root + "/" + path,
    },
    drafts,
  );
  return { operations, files, port, plan, controller, drafts, notify };
}
it("reviews ordinary files only and freezes the reviewed version at enqueue", async () => {
  const { plan, operations, files, notify } = setup();
  const {
    items,
    operations: [copy],
  } = await plan();
  expect(items.map((i) => i.status)).toEqual([
    "ready",
    "conflict",
    "unknown",
    "conflict",
  ]);
  operations.queue.enqueue(copy, "");
  copy.reviewed![node.id].source.file!.stamp = "changed";
  await vi.waitFor(() => expect(operations.busy()).toBe(false));
  expect(files.transfer).not.toHaveBeenCalled();
  expect(files.transferReviewed).toHaveBeenCalledWith(
    { rootId: "one", node: node.id },
    { rootId: "two", node: "to/sub/f" },
    review,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ targetNode: "to/sub/f" }),
  );
  expect(isLocalOperationLocked("two", "to/sub/f")).toBe(false);
});
it("blocks a read-only receiver, failed inspection and aborted plans", async () => {
  const { plan, port, controller } = setup();
  port.writable.mockReturnValueOnce(false);
  await expect(plan()).rejects.toThrow("只读");
  port.review.mockRejectedValueOnce(new Error("offline"));
  const result = await plan();
  expect(result.operations).toHaveLength(0);
  expect(result.items[0].detail).toContain("offline");
  controller.abort();
  await expect(plan()).rejects.toThrow();
});
it("refuses a target draft before writing", async () => {
  const { plan, operations, files, drafts } = setup();
  vi.mocked(drafts.list).mockResolvedValue([
    { identity: "two:to/sub/f" },
  ] as Awaited<ReturnType<LocalDraftStore["list"]>>);
  operations.queue.enqueue((await plan()).operations[0], "");
  await vi.waitFor(() => expect(operations.busy()).toBe(false));
  expect(operations.queue.getSnapshot()[0].error).toContain("PATH_IN_USE");
  expect(files.transferReviewed).not.toHaveBeenCalled();
});
it("never retries a lost receipt, including during cancellation", async () => {
  const { plan, operations, files, notify } = setup();
  const queue = operations.queue;
  files.transferReviewed.mockImplementationOnce(async () => {
    queue.stopAll();
    throw new Error("TRANSFER_UNKNOWN: receipt");
  });
  queue.enqueue((await plan()).operations[0], "");
  await vi.waitFor(() => expect(operations.busy()).toBe(false));
  const job = queue.getSnapshot()[0];
  expect(job.items[0].status).toBe("uncertain");
  expect(retryBrowserItems(job)).toEqual([]);
  expect(queue.isPaused()).toBe(true);
  expect(notify).toHaveBeenCalledWith({
    kind: "refresh",
    rootId: "two",
    node: "to",
  });
});
it("does not treat ordinary copies as reviewed nested operations", async () => {
  const { plan, operations, files } = setup();
  const op = (await plan()).operations[0];
  operations.queue.enqueue({ ...op, reviewed: undefined }, "");
  await vi.waitFor(() => expect(operations.busy()).toBe(false));
  expect(operations.queue.getSnapshot()[0].error).toContain("当前目录");
  expect(files.transfer).not.toHaveBeenCalled();
});
