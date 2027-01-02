import { expect, it, vi } from "vitest";
import { createWorkbenchOperations } from "../../src/apps/cross/operations";
import {
  moveWorkbenchFavorites,
  moveWorkbenchFilePreferences,
  moveWorkbenchReaderPreferences,
} from "../../src/apps/cross/file-path-state";
import { isLocalOperationLocked } from "../../src/lib/local-files/operation-lock";
import type { BrowserOperation } from "../../src/lib/local-files/browser-operation-contract";
import type { LocalDraftStore } from "../../src/lib/local-files/recovery";
import {
  BROWSER_FAVORITES_KEY,
  BROWSER_FILE_FAVORITES_KEY,
  readBrowserFavorites,
} from "../../src/lib/local-files/browser-preferences";

it("moves directory and file favorites by authorized root and subtree, without duplicating the destination on replay", () => {
  const directory = { rootId: "source", node: "docs", rootLabel: "Source" };
  const other = { rootId: "source", node: "docs-extra/readme.md" };
  const kept = {
    rootId: "target",
    node: "archive/readme.md",
    rootLabel: "Target",
  };
  const values = new Map([
    [BROWSER_FAVORITES_KEY, JSON.stringify([directory])],
    [
      BROWSER_FILE_FAVORITES_KEY,
      JSON.stringify([
        { ...directory, node: "docs/readme.md" },
        { ...directory, node: "docs/link.md", link: true },
        other,
        kept,
      ]),
    ],
  ]);
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  const dispatchEvent = vi.fn();
  vi.stubGlobal("window", { dispatchEvent });
  try {
    for (let attempt = 0; attempt < 2; attempt++)
      moveWorkbenchFavorites("source", "docs", "target", "archive", store);
    expect(readBrowserFavorites(store)).toEqual([
      { rootId: "target", node: "archive" },
    ]);
    expect(readBrowserFavorites(store, "file")).toEqual([
      kept,
      { rootId: "target", node: "archive/link.md", link: true },
      other,
    ]);
    expect(dispatchEvent).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

function setup(
  resolvePath?: (rootId: string, node: string) => Promise<string>,
  relocateAcrossRoots = false,
) {
  const files = {
    relocateAcrossRoots,
    transfer: vi.fn(async () => "dest/folder"),
    move: vi.fn(async () => "renamed"),
    relocateOpen: vi.fn(async () => "renamed"),
    create: vi.fn(async () => "created"),
    trash: vi.fn(async () => {}),
  };
  const drafts: LocalDraftStore = {
    list: vi.fn(async () => []),
    read: vi.fn(async () => null),
    write: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  };
  const notify = vi.fn(),
    assertActive = vi.fn();
  const operations = createWorkbenchOperations(
    { files, notify, assertActive, resolvePath },
    drafts,
  );
  const operation: BrowserOperation = {
    kind: "copy",
    rootId: "root",
    rootName: "Root",
    parent: "",
    nodes: ["folder"],
    targetRootId: "other",
    targetRootName: "Other",
    targetParent: "dest",
  };
  return { ...operations, files, drafts, notify, assertActive, operation };
}
it.each([
  "copy",
  "move",
  "rename",
  "batch-rename",
  "trash",
  "file",
  "directory",
] as const)(
  "standalone %s uses the shared executor, publishes mutation and releases both path locks",
  async (kind) => {
    const host = setup();
    const operation = {
      ...host.operation,
      kind,
      ...(["file", "directory"].includes(kind) ? { nodes: [] } : {}),
      ...(kind === "batch-rename" ? { names: { folder: "renamed" } } : {}),
    };
    host.queue.enqueue(operation, "renamed");
    expect(host.busy()).toBe(true);
    expect(() => host.assertIdle()).toThrow("目录操作");
    await vi.waitFor(() =>
      expect(host.queue.getSnapshot()[0].status).toBe("completed"),
    );
    expect(host.notify).toHaveBeenCalledOnce();
    expect(isLocalOperationLocked("root", "folder")).toBe(false);
    expect(isLocalOperationLocked("other", "dest/folder")).toBe(false);
    expect(host.busy()).toBe(false);
    expect(() => host.assertIdle()).not.toThrow();
    if (kind === "copy" || kind === "move")
      expect(host.files.transfer).toHaveBeenCalledWith(
        "root",
        "folder",
        "other",
        "dest",
        "folder",
        kind === "move",
        expect.any(Function),
        expect.any(AbortSignal),
      );
    host.dispose();
    expect(() => host.queue.enqueue(operation, "name")).toThrow();
  },
);
it("unresolved drafts or unavailable draft storage block filesystem mutations", async () => {
  for (const unavailable of [false, true]) {
    const host = setup();
    if (unavailable)
      vi.mocked(host.drafts.list).mockRejectedValue(
        new Error("draft storage failed"),
      );
    else
      vi.mocked(host.drafts.list).mockResolvedValue([
        { identity: "old-root:unsaved.c" } as Awaited<
          ReturnType<LocalDraftStore["list"]>
        >[number],
      ]);
    host.queue.enqueue(host.operation, "folder");
    await vi.waitFor(() =>
      expect(host.queue.getSnapshot()[0].status).toBe("failed"),
    );
    expect(host.files.transfer).not.toHaveBeenCalled();
    expect(host.notify).not.toHaveBeenCalled();
    host.dispose();
  }
});

it("reports the specific canonical draft in the affected directory, even if the file was removed", async () => {
  const host = setup(async (root, node) => `/fixture/${root}/${node}`);
  const draftIdentities = ["other:folder/same.md", "root:folder/same.md"];
  vi.mocked(host.drafts.list).mockResolvedValue(
    draftIdentities.map((identity) => ({ identity })) as Awaited<
      ReturnType<LocalDraftStore["list"]>
    >,
  );
  const listener = vi.fn();
  const unsubscribe = host.subscribeDraftBlocks(listener);
  await expect(host.assertPathClean("root", "folder")).rejects.toThrow(
    "关联恢复草稿",
  );
  expect(listener).toHaveBeenCalledExactlyOnceWith({
    identity: "root:folder/same.md",
    path: "/fixture/root/folder/same.md",
    unresolved: false,
  });
  unsubscribe();
  await expect(host.assertPathClean("other", "folder")).rejects.toThrow(
    "关联恢复草稿",
  );
  expect(listener).toHaveBeenCalledOnce();
  host.dispose();
});

it.each([
  ["revoked:folder/same.md", "folder/same.md"],
  ["legacy-draft-name", "legacy-draft-name"],
  ["root:../lost.md", "root:../lost.md"],
])(
  "provides a recovery target for unresolved draft %s",
  async (identity, path) => {
    const host = setup(async (root, node) => {
      if (root === "revoked") throw new Error("root authorization expired");
      return `/fixture/${root}/${node}`;
    });
    vi.mocked(host.drafts.list).mockResolvedValue([{ identity }] as Awaited<
      ReturnType<LocalDraftStore["list"]>
    >);
    const listener = vi.fn();
    host.subscribeDraftBlocks(listener);
    await expect(host.assertPathClean("root", "folder")).rejects.toThrow(
      "无法核验恢复草稿",
    );
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      identity,
      path,
      unresolved: true,
    });
    host.dispose();
  },
);
it("a single protected file can use the open-editor move handshake within the same root", async () => {
  const host = setup();
  host.files.move.mockRejectedValueOnce(new Error("PATH_IN_USE: open"));
  host.queue.enqueue({ ...host.operation, kind: "rename" }, "renamed");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("completed"),
  );
  expect(host.files.relocateOpen).toHaveBeenCalledWith(
    "root",
    "folder",
    "",
    "renamed",
    expect.any(AbortSignal),
  );
  expect(host.notify).toHaveBeenCalledWith({
    kind: "move",
    rootId: "root",
    node: "folder",
    targetRootId: "root",
    targetNode: "renamed",
  });

  host.files.transfer.mockRejectedValueOnce(new Error("PATH_IN_USE: open"));
  host.queue.enqueue({ ...host.operation, kind: "move" }, "");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[1].items[0].status).toBe("failed"),
  );
  expect(host.files.relocateOpen).toHaveBeenCalledOnce();
  host.dispose();
});

it("an interrupted editor move refreshes both paths without reporting a move", async () => {
  const host = setup();
  host.files.move.mockRejectedValueOnce(new Error("PATH_IN_USE: open"));
  host.files.relocateOpen.mockRejectedValueOnce(
    new Error("MOVE_RELOCATION_UNCERTAIN: restart required"),
  );
  host.queue.enqueue({ ...host.operation, kind: "rename" }, "renamed");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].items[0].status).toBe("uncertain"),
  );
  expect(host.notify).toHaveBeenCalledExactlyOnceWith({
    kind: "refresh",
    rootId: "root",
    node: "folder",
    targetRootId: "root",
    targetNode: "renamed",
  });
  host.dispose();
});

it("confirmed moves carry only the moved subtree's path-scoped preferences and can replay safely", () => {
  const values = new Map([
    ["cross:view:root:old/a.md", '{"readonly":false}'],
    ["cross:bookmarks:root:old/a.md", '[{"id":"a"}]'],
    ["cross:view:root:older/a.md", '{"readonly":true}'],
    [
      "nr:readingState:local-file:workbench:root:old/a.md",
      '{"headings":["heading"]}',
    ],
    [
      "nr:local-file-readonly-rules",
      '{"root:old":true,"root:old/a.md":false,"root:elsewhere":true}',
    ],
  ]);
  const storage: Storage = {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  moveWorkbenchFilePreferences("root:old", "root:dest", false, storage);
  expect(values.get("cross:view:root:dest/a.md")).toBe('{"readonly":false}');
  expect(values.get("cross:bookmarks:root:dest/a.md")).toBe('[{"id":"a"}]');
  expect(values.get("cross:view:root:older/a.md")).toBe('{"readonly":true}');
  expect(
    values.get("nr:readingState:local-file:workbench:root:dest/a.md"),
  ).toContain("heading");
  expect(JSON.parse(values.get("nr:local-file-readonly-rules")!)).toEqual({
    "root:dest": true,
    "root:dest/a.md": false,
    "root:elsewhere": true,
  });
  values.set("cross:view:root:old/a.md", '{"readonly":true}');
  moveWorkbenchFilePreferences("root:old", "root:dest", true, storage);
  expect(values.get("cross:view:root:dest/a.md")).toBe('{"readonly":false}');
  expect(values.has("cross:view:root:old/a.md")).toBe(false);
});
it("moves reading records for a renamed directory without changing layout or overwriting the destination", () => {
  const pdf = JSON.stringify(["root", "old/book.pdf"]);
  const epub = JSON.stringify(["root", "old/book.epub"]);
  const unrelated = JSON.stringify(["root", "older/other.pdf"]);
  const movedPdf = JSON.stringify(["new-root", "new/book.pdf"]);
  const destination = JSON.stringify(["new-root", "new/book.epub"]);
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  const records = {
    [pdf]: { fingerprint: "pdf", page: 2 },
    [epub]: { fingerprint: "epub", page: 4 },
    [destination]: { fingerprint: "other-epub", page: 7 },
    [unrelated]: { fingerprint: "other-pdf", page: 3 },
  };
  const progress = "cross:nr:file-browser-reading";
  const extras = "cross:nr:file-browser-reader-extras";
  const layout = "cross:reader-panel-layout";
  values.set(progress, JSON.stringify(records));
  values.set(extras, JSON.stringify({ [pdf]: { bookmarks: [{ page: 2 }] } }));
  values.set(layout, '{"version":1,"panels":["outline"],"width":280}');
  moveWorkbenchReaderPreferences("root", "old", "new-root", "new", storage);
  moveWorkbenchReaderPreferences("root", "old", "new-root", "new", storage);
  expect(JSON.parse(values.get(progress)!)).toEqual({
    [movedPdf]: records[pdf],
    [epub]: records[epub],
    [destination]: records[destination],
    [unrelated]: records[unrelated],
  });
  expect(JSON.parse(values.get(extras)!)).toEqual({
    [movedPdf]: { bookmarks: [{ page: 2 }] },
  });
  expect(values.get(layout)).toBe(
    '{"version":1,"panels":["outline"],"width":280}',
  );
});

it("a draft appearing after preflight is checked again before writing the destination", async () => {
  const host = setup();
  vi.mocked(host.drafts.list)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValue([
      { identity: "other:dest/folder/file.c" } as Awaited<
        ReturnType<LocalDraftStore["list"]>
      >[number],
    ]);
  host.queue.enqueue(host.operation, "folder");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("failed"),
  );
  expect(host.files.transfer).not.toHaveBeenCalled();
  expect(isLocalOperationLocked("root", "folder")).toBe(false);
  expect(isLocalOperationLocked("other", "dest/folder")).toBe(false);
  host.dispose();
});
it("a running native call stays busy after stop until it finishes; a queued job never starts", async () => {
  const host = setup();
  let finish: (() => void) | undefined;
  host.files.transfer.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = () => resolve("dest/folder");
      }),
  );
  host.queue.enqueue(host.operation, "folder");
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  host.queue.enqueue({ ...host.operation, nodes: ["second"] }, "second");
  host.queue.stopAll();
  expect(host.busy()).toBe(true);
  expect(() => host.assertIdle()).toThrow();
  finish!();
  await vi.waitFor(() => expect(host.busy()).toBe(false));
  expect(host.files.transfer).toHaveBeenCalledTimes(1);
  expect(host.notify).toHaveBeenCalledOnce();
  host.dispose();
});
it("a failed job settles, but a paused queue still blocks quit while later jobs stay queued", async () => {
  const host = setup();
  host.files.transfer.mockRejectedValueOnce(new Error("disk failure"));
  host.queue.enqueue(host.operation, "folder");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("failed"),
  );
  expect(host.queue.isPaused()).toBe(true);
  expect(host.busy()).toBe(false);
  expect(() => host.assertIdle()).not.toThrow();

  host.queue.resume();
  host.files.transfer.mockRejectedValueOnce(new Error("disk failure"));
  host.queue.enqueue(host.operation, "folder");
  host.queue.enqueue({ ...host.operation, nodes: ["second"] }, "second");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[1].status).toBe("failed"),
  );
  expect(host.queue.isPaused()).toBe(true);
  expect(host.queue.getSnapshot()[2].status).toBe("queued");
  expect(host.busy()).toBe(true);
  expect(() => host.assertIdle()).toThrow("目录操作因失败已暂停");
  expect(() => host.assertQuitIdle()).not.toThrow();
  host.queue.stop(host.queue.getSnapshot()[2].id);
  expect(host.queue.getSnapshot()[2].status).toBe("stopped");
  expect(host.busy()).toBe(false);
  expect(() => host.assertIdle()).not.toThrow();
  host.dispose();
});
it("a paused failed move after the source tab closed must not block quit forever", async () => {
  const host = setup(async (_, node) => "/root/" + node, true);
  try {
    vi.mocked(host.drafts.list).mockResolvedValue([
      { identity: "root:folder" },
    ] as Awaited<ReturnType<LocalDraftStore["list"]>>);
    host.files.relocateOpen.mockRejectedValueOnce(
      new Error("MOVE_RELOCATION_NOT_WRITTEN: 来源标签已关闭"),
    );
    host.queue.enqueue({ ...host.operation, kind: "move" }, "");
    host.queue.enqueue({ ...host.operation, nodes: ["second"] }, "second");
    await vi.waitFor(() =>
      expect(host.queue.getSnapshot()[0].status).toBe("failed"),
    );
    expect(host.files.relocateOpen).toHaveBeenCalled();
    expect(host.queue.getSnapshot()[0].error).toMatch(
      /来源标签已关闭|恢复草稿/,
    );
    expect(host.queue.isPaused()).toBe(true);
    expect(host.queue.getSnapshot()[1].status).toBe("queued");
    expect(host.busy()).toBe(true);
    expect(() => host.assertIdle()).toThrow("目录操作因失败已暂停");
    expect(() => host.assertQuitIdle()).not.toThrow();
  } finally {
    host.dispose();
  }
});
it.each(["PATH_IN_USE", "PATH_BUSY", "READ_ONLY"])(
  "a lone %s refusal leaves the queue ready for the next confirmed job",
  async (code) => {
    const host = setup();
    try {
      const trash = { ...host.operation, kind: "trash" as const };
      host.files.trash.mockRejectedValueOnce(new Error(`${code}: refused`));
      host.queue.enqueue(trash, "");
      await vi.waitFor(() =>
        expect(host.queue.getSnapshot()[0].status).toBe("failed"),
      );
      expect(host.queue.getSnapshot()[0].items[0].status).toBe("failed");
      expect(host.queue.isPaused()).toBe(false);
      host.queue.enqueue(trash, "");
      await vi.waitFor(() =>
        expect(host.queue.getSnapshot()[1].status).toBe("completed"),
      );
      expect(() => host.assertIdle()).not.toThrow();
    } finally {
      host.dispose();
    }
  },
);
it("a refusal with followers still pauses, names its cause, and only an idle retry resumes", async () => {
  const host = setup();
  try {
    const trash = { ...host.operation, kind: "trash" as const };
    host.files.trash.mockRejectedValueOnce(new Error("PATH_IN_USE: open"));
    const first = host.queue.enqueue(trash, "");
    const second = host.queue.enqueue(host.operation, "folder");
    await vi.waitFor(() =>
      expect(host.queue.getSnapshot()[0].status).toBe("failed"),
    );
    expect(host.queue.isPaused()).toBe(true);
    expect(() => host.assertIdle()).toThrow(
      "仍有 1 项未结束任务。请在操作队列中停止或继续后再读写文件。起因：#1 移入系统回收站（PATH_IN_USE: open）。",
    );
    const held = host.queue.retry(first);
    expect(host.queue.isPaused()).toBe(true);
    host.queue.stop(second);
    host.queue.stop(held);
    const resumed = host.queue.retry(held);
    expect(host.queue.isPaused()).toBe(false);
    await vi.waitFor(() =>
      expect(
        host.queue.getSnapshot().find((job) => job.id === resumed)?.status,
      ).toBe("completed"),
    );
    expect(host.files.transfer).not.toHaveBeenCalled();
  } finally {
    host.dispose();
  }
});
it("a relocation refusal keeps the queue paused", async () => {
  const host = setup();
  try {
    host.files.trash.mockRejectedValueOnce(
      new Error("MOVE_RELOCATION_NOT_WRITTEN: changed"),
    );
    host.queue.enqueue({ ...host.operation, kind: "trash" }, "");
    await vi.waitFor(() =>
      expect(host.queue.getSnapshot()[0].status).toBe("failed"),
    );
    expect(host.queue.isPaused()).toBe(true);
  } finally {
    host.dispose();
  }
});
it("an in-flight directory write still blocks quit", async () => {
  const host = setup();
  let finish: (() => void) | undefined;
  try {
    host.files.transfer.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = () => resolve("dest/folder");
        }),
    );
    host.queue.enqueue(host.operation, "folder");
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(host.queue.getSnapshot()[0].status).toBe("running");
    expect(() => host.assertQuitIdle()).toThrow("目录操作尚未结束");
    finish!();
    await vi.waitFor(() => expect(host.busy()).toBe(false));
    expect(() => host.assertQuitIdle()).not.toThrow();
  } finally {
    finish?.();
    host.dispose();
  }
});

it("canonical path protection permits unrelated drafts and catches overlapping roots", async () => {
  for (const related of [false, true]) {
    const host = setup(
      async (rootId, node) =>
        `${rootId === "alias" ? "/root" : `/${rootId}`}/${node}`,
    );
    vi.mocked(host.drafts.list).mockResolvedValue([
      {
        identity: related ? "alias:folder/file.c" : "alias:unrelated/file.c",
      } as Awaited<ReturnType<LocalDraftStore["list"]>>[number],
    ]);
    host.queue.enqueue(host.operation, "folder");
    await vi.waitFor(() =>
      expect(host.queue.getSnapshot()[0].status).toBe(
        related ? "failed" : "completed",
      ),
    );
    expect(host.files.transfer).toHaveBeenCalledTimes(related ? 0 : 1);
    host.dispose();
  }
});
it("destination drafts, malformed identities and failed root resolution block without writes", async () => {
  for (const identity of [
    "other:dest/folder/file.c",
    "invalid",
    "revoked:file.c",
  ]) {
    const host = setup(async (rootId, node) => {
      if (rootId === "revoked") throw new Error("授权已撤销");
      return `/${rootId}/${node}`;
    });
    vi.mocked(host.drafts.list).mockResolvedValue([
      { identity } as Awaited<ReturnType<LocalDraftStore["list"]>>[number],
    ]);
    host.queue.enqueue(host.operation, "folder");
    await vi.waitFor(() =>
      expect(host.queue.getSnapshot()[0].status).toBe("failed"),
    );
    expect(host.files.transfer).not.toHaveBeenCalled();
    expect(isLocalOperationLocked("root", "folder")).toBe(false);
    expect(isLocalOperationLocked("other", "dest/folder")).toBe(false);
    host.dispose();
  }
});
it("a native path protection rejection is a confirmed no-write failure rather than an uncertain write", async () => {
  const host = setup();
  host.files.transfer.mockRejectedValue(
    new Error("PATH_IN_USE: 文件仍在编辑器中打开"),
  );
  host.queue.enqueue(host.operation, "folder");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("failed"),
  );
  expect(host.queue.getSnapshot()[0].items[0].status).toBe("failed");
  expect(host.notify).not.toHaveBeenCalled();
  host.dispose();
});

it("a filesystem error merely mentioning a protected-path marker stays uncertain", async () => {
  const host = setup();
  host.files.transfer.mockRejectedValue(
    new Error("copy failed at /root/PATH_BUSY/file.c"),
  );
  host.queue.enqueue(host.operation, "folder");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("failed"),
  );
  expect(host.queue.getSnapshot()[0].items[0].status).toBe("uncertain");
  host.dispose();
});

it("only the editor may rename an exact source with a draft, including when the tab was just closed", async () => {
  const host = setup(async (_, node) => "/root/" + node);
  const blocked = vi.fn();
  host.subscribeDraftBlocks(blocked);
  vi.mocked(host.drafts.list).mockResolvedValue([
    { identity: "root:folder" },
  ] as Awaited<ReturnType<LocalDraftStore["list"]>>);
  const operation = {
    ...host.operation,
    kind: "rename" as const,
    inlineRename: true,
  };
  host.queue.enqueue(operation, "renamed");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("completed"),
  );
  expect(host.files.relocateOpen).toHaveBeenCalledWith(
    "root",
    "folder",
    "",
    "renamed",
    expect.any(AbortSignal),
    true,
  );
  expect(blocked).not.toHaveBeenCalled();
  host.files.relocateOpen.mockRejectedValueOnce(
    new Error("MOVE_RELOCATION_NOT_WRITTEN: 来源标签已关闭"),
  );
  host.queue.enqueue(operation, "next");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[1].status).toBe("failed"),
  );
  expect(blocked).toHaveBeenCalledWith({
    identity: "root:folder",
    path: "/root/folder",
    unresolved: false,
  });
  expect(host.files.move).not.toHaveBeenCalled();
  host.dispose();
});

it.each(["root:renamed", "alias:folder", "root:folder/note.md"])(
  "rejects a conflicting rename draft %s before either move route",
  async (identity) => {
    const host = setup(async (_, node) => "/root/" + node);
    vi.mocked(host.drafts.list).mockResolvedValue([
      { identity: "root:folder" },
      { identity },
    ] as Awaited<ReturnType<LocalDraftStore["list"]>>);
    host.queue.enqueue({ ...host.operation, kind: "rename" }, "renamed");
    await vi.waitFor(() =>
      expect(host.queue.getSnapshot()[0].status).toBe("failed"),
    );
    expect(host.files.move).not.toHaveBeenCalled();
    expect(host.files.relocateOpen).not.toHaveBeenCalled();
    host.dispose();
  },
);

it("moves draft owners serially across opted-in grants without launching a transfer", async () => {
  const host = setup(async (root, node) => `/fixture/${root}/${node}`, true);
  const nodes = ["draft.txt", "other.txt"];
  vi.mocked(host.drafts.list).mockResolvedValue(
    nodes.map((node) => ({ identity: `root:${node}` })) as Awaited<
      ReturnType<LocalDraftStore["list"]>
    >,
  );
  host.files.relocateOpen
    .mockResolvedValueOnce("dest/draft.txt")
    .mockRejectedValueOnce(
      new Error("MOVE_RELOCATION_NOT_WRITTEN: 来源标签已关闭"),
    );
  const blocked = vi.fn();
  host.subscribeDraftBlocks(blocked);
  host.queue.enqueue({ ...host.operation, kind: "move", nodes }, "");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("failed"),
  );
  expect(host.files.transfer).not.toHaveBeenCalled();
  expect(host.files.relocateOpen).toHaveBeenCalledTimes(2);
  expect(host.files.relocateOpen).toHaveBeenNthCalledWith(
    1,
    "root",
    "draft.txt",
    "dest",
    "draft.txt",
    expect.any(AbortSignal),
    undefined,
    "other",
  );
  expect(host.notify).toHaveBeenCalledWith({
    kind: "move",
    rootId: "root",
    node: nodes[0],
    targetRootId: "other",
    targetNode: "dest/draft.txt",
  });
  expect(host.queue.getSnapshot()[0].items.map((item) => item.status)).toEqual([
    "completed",
    "failed",
  ]);
  expect(blocked).toHaveBeenCalledWith(
    expect.objectContaining({ identity: "root:other.txt" }),
  );
  expect(isLocalOperationLocked("other", "dest/draft.txt")).toBe(false);
  host.dispose();
});
it("never migrates over a destination draft, even with a live source", async () => {
  const host = setup(async (root, node) => `/fixture/${root}/${node}`, true);
  vi.mocked(host.drafts.list).mockResolvedValue([
    { identity: "root:folder" },
    { identity: "other:dest/folder" },
  ] as Awaited<ReturnType<LocalDraftStore["list"]>>);
  host.queue.enqueue({ ...host.operation, kind: "move" }, "");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("failed"),
  );
  expect(host.files.relocateOpen).not.toHaveBeenCalled();
  expect(host.files.transfer).not.toHaveBeenCalled();
  host.dispose();
});
it("retries an ordinary move after the source tab closes and relocation reports it missing", async () => {
  const host = setup(async (root, node) => `/fixture/${root}/${node}`);
  host.files.transfer
    .mockRejectedValueOnce(new Error("PATH_IN_USE: 文件仍在编辑器中打开"))
    .mockResolvedValueOnce("dest/folder");
  host.files.relocateOpen.mockRejectedValueOnce(
    new Error("MOVE_RELOCATION_NOT_WRITTEN: 来源标签已关闭，请重试普通移动"),
  );
  host.queue.enqueue(
    {
      ...host.operation,
      kind: "move",
      targetRootId: "root",
      targetRootName: "Root",
    },
    "",
  );
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("completed"),
  );
  expect(host.files.transfer).toHaveBeenCalledTimes(2);
  expect(host.files.relocateOpen).toHaveBeenCalledOnce();
  expect(host.notify).toHaveBeenCalledWith({
    kind: "move",
    rootId: "root",
    node: "folder",
    targetRootId: "root",
    targetNode: "dest/folder",
  });
  host.dispose();
});

it("keeps an open editor protected when ordinary retry still sees PATH_IN_USE", async () => {
  const host = setup(async (root, node) => `/fixture/${root}/${node}`);
  host.files.move.mockRejectedValue(
    new Error("PATH_IN_USE: 文件仍在编辑器中打开"),
  );
  host.files.relocateOpen.mockRejectedValueOnce(
    new Error("MOVE_RELOCATION_NOT_WRITTEN: 来源标签已关闭，请重试普通移动"),
  );
  host.queue.enqueue({ ...host.operation, kind: "rename" }, "renamed");
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("failed"),
  );
  expect(host.files.move).toHaveBeenCalledTimes(2);
  expect(host.files.relocateOpen).toHaveBeenCalledOnce();
  expect(host.queue.getSnapshot()[0].error).toContain("PATH_IN_USE");
  host.dispose();
});

it("batch rename uses editor receipts per owner and ordinary moves only for clean closed files", async () => {
  const host = setup(async (root, node) => `/fixture/${root}/${node}`);
  vi.mocked(host.drafts.list).mockResolvedValue([
    { identity: "root:a" },
  ] as Awaited<ReturnType<LocalDraftStore["list"]>>);
  host.queue.enqueue(
    {
      ...host.operation,
      kind: "batch-rename",
      nodes: ["a", "b"],
      names: { a: "first", b: "second" },
    },
    "",
  );
  await vi.waitFor(() =>
    expect(host.queue.getSnapshot()[0].status).toBe("completed"),
  );
  expect(host.files.relocateOpen).toHaveBeenCalledWith(
    "root",
    "a",
    "",
    "first",
    expect.any(AbortSignal),
  );
  expect(host.files.move).toHaveBeenCalledOnce();
  expect(host.files.move).toHaveBeenCalledWith("root", "b", "", "second");
  host.dispose();
});
