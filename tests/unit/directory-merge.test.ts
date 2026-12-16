import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import { createSyncRunner } from "../../src/apps/cross/directory-sync";
import { syncBaselines } from "../../src/apps/cross/sync-baselines";
import {
  commonVersions,
  validateBaseline,
} from "../../src/lib/local-files/directory-baseline";
import {
  recordMatchedPaths,
  reviewDirectories,
  syncPreview,
} from "../../src/lib/local-files/directory-merge";
import {
  syncOperation,
  type DirectorySyncPort,
  type Pair,
  type Inventory,
  type SyncEntry,
  type Side,
} from "../../src/lib/local-files/directory-sync";
import type { BrowserDirectory } from "../../src/lib/local-files/browser-compare";

const file = (s: string): SyncEntry => ({
  kind: "file",
  revision: { digest: s.repeat(64), size: 1, stamp: s },
});
const dir = (identity: string): SyncEntry => ({ kind: "directory", identity });
const locations: Pair<BrowserDirectory> = [
  { rootId: "l", node: "" },
  { rootId: "r", node: "" },
];
const fixture = (items: Record<string, SyncEntry> = {}) => {
  const db = crypto.randomUUID(),
    baselines = syncBaselines(db);
  const abort = new AbortController();
  const left: Inventory = { identity: "a", entries: structuredClone(items) },
    right: Inventory = { identity: "b", entries: structuredClone(items) };
  const side = (id: string) => (id === "l" ? left : right);
  const port: DirectorySyncPort = {
    scan: vi.fn(async (d) => structuredClone(side(d.rootId))),
    baselines,
    writable: () => true,
    review: vi.fn(),
    copy: vi.fn(async (s, t, plan) => {
      const item = side(s.rootId).entries[s.node];
      if (item.kind !== "file") throw new Error("file expected");
      side(t.rootId).entries[t.node] = structuredClone(item);
      return { parent: plan.target.parent, file: item.revision };
    }),
    mkdir: vi.fn(async (_s, t) => {
      side(t.rootId).entries[t.node] = dir("new");
      return "new";
    }),
    retire: vi.fn(async (_s, t) => {
      delete side(t.rootId).entries[t.node];
      return "recovery/" + t.node;
    }),
  };
  const runner = createSyncRunner(port, {
    assertActive: vi.fn(),
    notify: vi.fn(),
    clean: vi.fn(),
  });
  const scan = () => reviewDirectories(port, locations, abort.signal, "both");
  const record = async () =>
    recordMatchedPaths(port, locations, await scan(), abort.signal);
  const prepare = async (choices = new Map<string, Side>()) => {
    const comparison = await scan();
    const result = syncPreview(comparison, 0, "both", choices);
    return syncOperation(
      {
        directories: locations,
        from: 0,
        mode: "both",
        fingerprint: comparison.fingerprint,
        baselineRevision: comparison.baseline!.revision,
        choices: [...choices],
        tasks: result.tasks,
        confirmRemovals: true,
      },
      ["L", "R"],
    );
  };
  const execute = (op: ReturnType<typeof syncOperation>) =>
    runner(op, "", abort.signal, vi.fn(), vi.fn(), vi.fn());
  return { db, scan, record, left, right, port, abort, execute, prepare };
};
it("uses the same baseline after pane reversal, never after replacing a directory or grant", async () => {
  const { db, right, record, port, abort } = fixture({ item: file("a") });
  const baseline = (await record()).baseline!;
  expect(
    (await syncBaselines(db).read(baseline.key)).entries.get("item"),
  ).toEqual("a".repeat(64));
  const other = () =>
    reviewDirectories(port, [locations[1], locations[0]], abort.signal, "both");
  expect((await other()).baseline).toEqual(baseline);
  right.identity = "replaced";
  expect((await other()).baseline!.entries.size).toBe(0);
  right.identity = "b";
  expect(
    (
      await reviewDirectories(
        port,
        [{ rootId: "other", node: "" }, locations[0]],
        abort.signal,
        "both",
      )
    ).baseline!.entries.size,
  ).toBe(0);
});
it("merges additions both ways, omits unresolved conflicts and recognizes one-sided edits", async () => {
  const { left, right, scan, execute, prepare } = fixture({
    conflict: file("a"),
    shared: file("b"),
  });
  left.entries.a = file("c");
  right.entries.b = file("d");
  right.entries.conflict = file("e");
  const preview = syncPreview(await scan(), 0, "both");
  expect(preview.tasks.map((i) => [i.name, i.from])).toEqual([
    ["a", 0],
    ["b", 1],
  ]);
  expect(preview.conflicts[0].reason).toContain("同名");
  expect((await execute(await prepare())).verification).toContain("冲突 1");
  expect((await scan()).baseline!.entries.has("conflict")).toBe(false);
  right.entries.a = file("a");
  left.entries.b = file("b");
  const op = await prepare(new Map([["conflict", 1]]));
  expect(op.nodes).toEqual(["a", "b", "conflict"]);
  await execute(op);
  expect(left.entries).toEqual(right.entries);
  expect(left.entries.conflict).toEqual(file("e"));
  expect(syncPreview(await scan(), 0, "both").tasks).toEqual([]);
});
it("only proposes previously shared deletions, grouping a removed directory and checking new children", async () => {
  const { left, right, scan, record, execute, prepare } = fixture({
    f: dir("same"),
    "f/x": file("a"),
    other: file("b"),
  });
  await record();
  delete right.entries.f;
  delete right.entries["f/x"];
  expect(syncPreview(await scan(), 0, "both").tasks.map((i) => i.name)).toEqual(
    ["f/x", "f"],
  );
  left.entries["f/y"] = file("c");
  const conflict = syncPreview(await scan(), 0, "both");
  expect(conflict.tasks).toEqual([]);
  expect(conflict.conflicts[0].reason).toContain("删除");
  await execute(await prepare(new Map([["f", 0]])));
  expect(right.entries["f/y"]).toEqual(file("c"));
  delete left.entries.other;
  await execute(await prepare());
  expect(right.entries.other).toBeUndefined();
  expect((await scan()).baseline!.entries.has("other")).toBe(false);
});
it("requires decisions for delete-versus-edit, conflicting edits and ambiguous renames", async () => {
  const { left, right, scan, record } = fixture({
    edit: file("a"),
    deleted: file("b"),
    old: file("c"),
  });
  await record();
  left.entries.edit = file("b");
  right.entries.edit = file("c");
  delete left.entries.deleted;
  right.entries.deleted = file("d");
  delete right.entries.old;
  right.entries.new = file("c");
  const preview = syncPreview(await scan(), 0, "both");
  expect(preview.conflicts.map((c) => [c.name, c.reason])).toEqual([
    ["deleted", "一侧删除，另一侧有修改"],
    ["edit", "两侧均已修改"],
    ["new", "可能为改名后的新路径"],
    ["old", "可能已改名或移动"],
  ]);
  expect(preview.tasks).toEqual([]);
  const resolved = syncPreview(
    await scan(),
    0,
    "both",
    new Map([
      ["new", 1],
      ["old", 1],
      ["edit", 0],
      ["deleted", 1],
    ]),
  );
  expect(resolved.tasks.map((i) => [i.name, i.action])).toEqual([
    ["deleted", "create"],
    ["edit", "update"],
    ["new", "create"],
    ["old", "remove"],
  ]);
});
it("keeps old versions for failed items and advances only acknowledged writes after a disconnect", async () => {
  const { left, port, scan, record, execute, prepare } = fixture({
    a: file("a"),
    b: file("a"),
  });
  await record();
  left.entries.a = file("d");
  left.entries.b = file("e");
  const original = port.copy;
  port.copy = vi.fn((...args) =>
    args[0].node === "b"
      ? Promise.reject(new Error("offline"))
      : original(...args),
  );
  await expect(execute(await prepare())).rejects.toThrow("offline");
  const comparison = await scan();
  expect([...comparison.baseline!.entries]).toEqual([
    ["a", "d".repeat(64)],
    ["b", "a".repeat(64)],
  ]);
  expect(syncPreview(comparison, 0, "both").tasks.map((i) => i.name)).toEqual([
    "b",
  ]);
});
it("stops a stale review or an unavailable store before touching either directory", async () => {
  const { left, port, scan, abort, record, prepare, execute } = fixture({
    a: file("a"),
  });
  const latest = await scan();
  left.entries.b = file("b");
  await expect(
    recordMatchedPaths(port, locations, latest, abort.signal),
  ).rejects.toThrow("变化");
  const stale = await prepare();
  await record();
  await expect(execute(stale)).rejects.toThrow("基线");
  const op = await prepare();
  port.baselines!.commit = vi.fn(async () => {
    throw new Error("quota");
  });
  await expect(execute(op)).rejects.toThrow("quota");
  expect(port.copy).not.toHaveBeenCalled();
});
it("rejects corrupted records and a concurrent commit, bounding the stored directory pairs", async () => {
  const store = syncBaselines(crypto.randomUUID());
  const first = await store.read("0");
  await store.commit(first, new Map([["a", "dir"]]));
  await expect(store.commit(first, new Map())).rejects.toThrow("变化");
  const current = await store.read("0");
  await expect(
    store.commit(current, new Map([["a", "not a digest"]])),
  ).rejects.toThrow("无效");
  expect(() =>
    validateBaseline(
      { ...current, entries: new Map([["a/../b", "dir"]]) },
      "0",
    ),
  ).toThrow();
  expect(() =>
    validateBaseline(
      { ...current, entries: new Map([["A".repeat(6300000), "dir"]]) },
      "0",
    ),
  ).toThrow("过大");
  expect((await store.read("0")).entries.get("a")).toBe("dir");
  for (let i = 1; i <= 32; i++)
    await store.commit(await store.read(String(i)), new Map());
  expect((await store.read("0")).revision).toBe("");
});
it("protects excluded descendants and retains unresolved baselines", async () => {
  const { left, right, scan, record } = fixture({
    d: dir("d"),
    "d/a": file("a"),
  });
  await record();
  delete left.entries.d;
  delete left.entries["d/a"];
  right.entries["d/.git"] = { kind: "excluded" };
  const comparison = await scan();
  const preview = syncPreview(comparison, 0, "both", new Map([["d", 0]]));
  expect(preview.tasks).toEqual([]);
  expect(
    commonVersions(comparison.trees, comparison.baseline!).get("d/a"),
  ).toBe("a".repeat(64));
});
