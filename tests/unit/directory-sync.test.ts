import { expect, it, vi } from "vitest";
import { createSyncRunner } from "../../src/apps/cross/directory-sync";
import {
  planUpdate,
  scanDirectories,
  syncOperation,
  type DirectorySyncPort,
  type Pair,
  type Inventory,
  type SyncEntry,
} from "../../src/lib/local-files/directory-sync";
import type { BrowserDirectory } from "../../src/lib/local-files/browser-compare";
import { isLocalOperationLocked } from "../../src/lib/local-files/operation-lock";

const directories: Pair<BrowserDirectory> = [
  { rootId: "left", node: "dir" },
  { rootId: "right", node: "dir" },
];
const file = (stamp: string): SyncEntry => ({
  kind: "file",
  revision: { digest: stamp.repeat(64), size: 1, stamp },
});
const folder = (identity: string): SyncEntry => ({
  kind: "directory",
  identity,
});
const excluded: SyncEntry = { kind: "excluded" };
const sample = () => {
  const left: Inventory = {
    identity: "l",
    entries: {
      a: file("a"),
      sub: folder("s"),
      "sub/f": file("b"),
      same: file("e"),
      link: excluded,
    },
  };
  const right: Inventory = {
    identity: "r",
    entries: { a: file("c"), extra: file("d"), same: file("e") },
  };
  const port: DirectorySyncPort = {
    scan: vi.fn(async (d) =>
      structuredClone(d.rootId === "left" ? left : right),
    ),
    writable: () => true,
    retire: vi.fn(async (s, t, identity, request) => {
      expect(s).toEqual(directories[0]);
      expect(identity).toBe("l");
      expect(request.expected).toEqual(right.entries[request.relative]);
      expect(isLocalOperationLocked(t.rootId, t.node)).toBe(true);
      delete right.entries[request.relative];
      return ".cross-recovery-test/" + request.relative;
    }),
    review: vi.fn(),
    copy: vi.fn(async (s, t, plan) => {
      expect(isLocalOperationLocked(s.rootId, s.node)).toBe(true);
      expect(isLocalOperationLocked(t.rootId, t.node)).toBe(true);
      const name = t.node.slice(4);
      const entry = left.entries[name];
      if (entry.kind !== "file") throw new Error();
      right.entries[name] = entry;
      return { parent: plan.target.parent, file: entry.revision };
    }),
    mkdir: vi.fn(async (_s, t) => {
      right.entries[t.node.slice(4)] = folder("created");
      return "created";
    }),
  };
  const controller = new AbortController();
  const scan = () => scanDirectories(port, directories, controller.signal);
  const host = {
    clean: vi.fn(async () => {}),
    assertActive: vi.fn(),
    notify: vi.fn(),
  };
  const runner = createSyncRunner(port, host);
  const prepare = async (mode: "update" | "mirror" = "update") => {
    const comparison = await scan();
    return syncOperation(
      {
        directories,
        from: 0,
        fingerprint: comparison.fingerprint,
        tasks: planUpdate(comparison, 0, mode).tasks,
        mode,
        ...(mode === "mirror" ? { confirmRemovals: true } : {}),
      },
      ["A", "B"],
    );
  };
  const execute = (op: Awaited<ReturnType<typeof prepare>>) =>
    runner(op, "", controller.signal, vi.fn(), vi.fn(), vi.fn());
  return { left, right, port, scan, prepare, execute, host, controller };
};
it("plans by content, creates parents first, preserves extras and verifies convergence", async () => {
  const { scan, prepare, execute, port, right } = sample();
  const comparison = await scan();
  expect(planUpdate(comparison, 0)).toMatchObject({
    same: 1,
    retained: 1,
    issues: ["link"],
  });
  expect(planUpdate(comparison, 1).tasks.map((t) => t.name)).toEqual([
    "a",
    "extra",
  ]);
  const op = await prepare();
  expect(op.nodes).toEqual(["a", "sub", "sub/f"]);
  expect((await execute(op)).verification).toContain("待更新 0 项");
  expect(port.copy).toHaveBeenCalledTimes(2);
  expect(right.entries.extra).toEqual(file("d"));
  expect(isLocalOperationLocked("right", "dir/sub/f")).toBe(false);
  expect(planUpdate(await scan(), 0).tasks).toEqual([]);
});
it("detects stale previews and mismatched tasks before dispatch", async () => {
  const { prepare, execute, port, right } = sample();
  const op = await prepare();
  right.entries.a = file("b");
  await expect(execute(op)).rejects.toThrow("过期");
  const next = await prepare();
  next.sync!.tasks[0].action = "mkdir";
  await expect(execute(next)).rejects.toThrow("过期");
  expect(port.copy).not.toHaveBeenCalled();
});
it("rejects overlap, missing parents, aliases, invalid and incomplete scans", async () => {
  const { left, right, scan, port } = sample();
  right.identity = "l";
  await expect(scan()).rejects.toThrow("同一个");
  right.identity = "s";
  await expect(scan()).rejects.toThrow("包含");
  right.identity = "r";
  right.entries.A = file("f");
  await expect(scan()).rejects.toThrow("位置");
  delete right.entries.A;
  delete left.entries.sub;
  await expect(scan()).rejects.toThrow("父目录");
  left.entries = { bad: file("x") };
  await expect(scan()).rejects.toThrow("无效");
  vi.mocked(port.scan).mockRejectedValueOnce(new Error("offline"));
  await expect(scan()).rejects.toThrow("offline");
});
it("blocks incompatible subtrees and excludes simultaneous directory writes while reviewing drafts", async () => {
  const { scan, prepare, execute, host, right, port } = sample();
  right.entries.sub = file("a");
  expect(planUpdate(await scan(), 0).issues).toEqual(["link", "sub", "sub/f"]);
  host.clean.mockRejectedValueOnce(new Error("draft"));
  await expect(execute(await prepare())).rejects.toThrow("draft");
  expect(port.copy).not.toHaveBeenCalled();
  expect(isLocalOperationLocked("left", "dir/a")).toBe(false);
});
it("never starts another file after cancellation", async () => {
  const { prepare, execute, controller, host, port } = sample();
  host.notify.mockImplementationOnce(() => controller.abort());
  const result = await execute(await prepare());
  expect(result).toMatchObject({ completed: 1, cancelled: true });
  expect(port.mkdir).not.toHaveBeenCalled();
});
it("requires separate approval and removes children first, protecting exclusions", async () => {
  const { right, port, prepare, execute } = sample();
  right.entries["a-dir"] = folder("other");
  right.entries["a-dir/child"] = file("a");
  right.entries["protected"] = folder("private");
  right.entries["protected/link"] = excluded;
  const op = await prepare("mirror");
  expect(op.nodes.slice(-3)).toEqual(["extra", "a-dir/child", "a-dir"]);
  delete op.sync!.confirmRemovals;
  await expect(execute(op)).rejects.toThrow("确认");
  expect(port.copy).not.toHaveBeenCalled();
  op.sync!.confirmRemovals = true;
  expect((await execute(op)).verification).toContain("待更新 0 项");
  expect(port.retire).toHaveBeenCalledTimes(3);
  expect(right.entries["protected"]).toEqual(folder("private"));
  expect(right.entries["protected/link"]).toEqual(excluded);
});
it("rescans both sides after publications and before the first removal", async () => {
  const { left, prepare, execute, host, port, right } = sample();
  const op = await prepare("mirror");
  host.notify.mockImplementationOnce(() => {
    left.entries.extra = file("c");
  });
  await expect(execute(op)).rejects.toThrow("移除前目录发生变化");
  expect(port.retire).not.toHaveBeenCalled();
  expect(right.entries.extra).toEqual(file("d"));
});
it("halts before removal if a fresh scan fails or changed permissions block the operation", async () => {
  const { prepare, execute, host, port, right } = sample();
  const op = await prepare("mirror");
  host.notify.mockImplementationOnce(() => {
    vi.mocked(port.scan).mockRejectedValueOnce(new Error("offline"));
  });
  await expect(execute(op)).rejects.toThrow("offline");
  expect(port.retire).not.toHaveBeenCalled();
  vi.mocked(port.retire).mockRejectedValueOnce(new Error("read only"));
  await expect(execute(await prepare("mirror"))).rejects.toThrow("read only");
  expect(right.entries.extra).toEqual(file("d"));
});
