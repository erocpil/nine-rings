import { describe, expect, it, vi } from "vitest";
import {
  BufferSaveCancelled,
  createBufferDocumentHost,
  hasUnsavedSource,
  type BufferRecord,
  type BufferDocumentPort,
} from "../../src/apps/cross/buffer-documents";
import type { LocalSourceHost } from "../../src/lib/local-files/source-host";
import type { BrowserDirectoryProvider } from "../../src/lib/local-files/browser-contract";
import type { LocalFileSnapshot } from "../../src/lib/local-files/file-model";

function fixture(path: string | null = null) {
  let record: BufferRecord = {
    id: "buffer-1",
    name: "未命名",
    source: "",
    version: 1,
    path,
    baseSource: "",
    baseRevision: "base",
    createdAt: 1,
    bom: false,
    lineEnding: "lf",
  };
  const snapshot: LocalFileSnapshot = {
    source: "",
    revision: "base",
    size: 0,
    modifiedMs: 0,
    bom: false,
    lineEnding: "lf",
  };
  const versions: number[] = [];
  const port: BufferDocumentPort = {
    create: vi.fn(),
    discard: vi.fn(),
    read: async () => record,
    snapshot: vi.fn(async () => snapshot),
    stat: vi.fn(async () => ({
      modifiedMs: 1,
      size: 3,
      downloadRequired: true,
    })),
    checkpoint: async (_id, version, source) => {
      expect(version).toBe(record.version);
      versions.push(version);
      record = { ...record, source, version: version + 1 };
      return record;
    },
    save: vi.fn(async () => null),
  };
  const original = {
    drafts: { remove: vi.fn() },
    assertActive: vi.fn(),
    saveCopy: vi.fn(),
  } as unknown as LocalSourceHost;
  const binding = createBufferDocumentHost(
    record,
    original,
    {} as BrowserDirectoryProvider,
    vi.fn(),
    port,
  );
  const draft = (source: string) => ({
    identity: "test",
    source,
    baseSource: "",
    baseRevision: "base",
    bom: false,
    lineEnding: "lf" as const,
    savedAt: 1,
  });
  return {
    binding,
    port,
    snapshot,
    versions,
    original,
    draft,
    record: () => record,
  };
}
describe("unsaved editor content", () => {
  it("only skips an untitled prompt when both the original and current text are empty", () => {
    expect(hasUnsavedSource(true, "", "")).toBe(false);
    for (const text of [" ", "\n", "restored"]) {
      expect(hasUnsavedSource(true, text, "")).toBe(true);
      expect(hasUnsavedSource(true, text, text)).toBe(true);
      expect(hasUnsavedSource(true, "", text)).toBe(true);
    }
  });

  it("compares saved files to their exact source", () => {
    expect(hasUnsavedSource(false, "", "")).toBe(false);
    expect(hasUnsavedSource(false, "saved", "saved")).toBe(false);
    expect(hasUnsavedSource(false, "", "saved")).toBe(true);
    expect(hasUnsavedSource(false, " ", "")).toBe(true);
  });
});

describe("persistent workbench documents", () => {
  it("only requests metadata for a saved buffer using the bound session ID", async () => {
    const untitled = fixture();
    expect(await untitled.binding.host.stat!("root", "other")).toBeNull();
    expect(untitled.port.stat).not.toHaveBeenCalled();
    const saved = fixture("/selected/file.txt");
    expect(await saved.binding.host.stat!("root", "other")).toMatchObject({
      downloadRequired: true,
    });
    expect(saved.port.stat).toHaveBeenCalledExactlyOnceWith("buffer-1");
    expect(saved.port.snapshot).not.toHaveBeenCalled();
  });
  it("serializes checkpoints and explicit save; cancelling preserves the latest text", async () => {
    const value = fixture();
    const first = value.binding.host.drafts.write(value.draft("first"));
    const save = value.binding.host.write(
      "virtual",
      "buffer-1",
      "second",
      value.snapshot,
    );
    await first;
    await expect(save).rejects.toBeInstanceOf(BufferSaveCancelled);
    expect(value.record().source).toBe("second");
    expect(value.versions).toEqual([1, 2]);
    expect(value.original.drafts.remove).not.toHaveBeenCalled();
    expect(await value.binding.host.drafts.read("virtual")).toBeNull();
  });
  it("undo to initial text persists and failed checkpoints do not poison the queue", async () => {
    const value = fixture();
    await value.binding.host.drafts.write(value.draft("typed"));
    const checkpoint = value.port.checkpoint;
    value.port.checkpoint = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk full"));
    await expect(
      value.binding.host.drafts.write(value.draft("")),
    ).rejects.toThrow("disk full");
    expect(value.record().source).toBe("typed");
    value.port.checkpoint = checkpoint;
    await value.binding.host.drafts.write(value.draft(""));
    expect(value.record().source).toBe("");
  });
  it("first save updates identity metadata and later saves retain the selected path", async () => {
    const value = fixture();
    value.port.save = async (_id, source) => ({
      record: {
        ...value.record(),
        path: "/chosen/new.txt",
        name: "new.txt",
        source,
        baseSource: source,
        version: value.record().version + 1,
      },
      snapshot: { ...value.snapshot, source, revision: "saved" },
    });
    await expect(
      value.binding.host.write(
        "virtual",
        "buffer-1",
        "saved text",
        value.snapshot,
      ),
    ).resolves.toMatchObject({ source: "saved text" });
    expect(
      await value.binding.provider.details!("virtual", "buffer-1"),
    ).toMatchObject({ path: "/chosen/new.txt" });
    await value.binding.host.drafts.remove("virtual");
    expect(value.original.drafts.remove).not.toHaveBeenCalled();
  });
  it("saved documents expose recovery separately and explicit draft removal resets to saved text", async () => {
    const value = fixture("/chosen/new.txt");
    await value.binding.host.drafts.write(value.draft("pending"));
    expect(await value.binding.host.drafts.read("virtual")).toMatchObject({
      source: "pending",
      baseRevision: "base",
    });
    await value.binding.host.drafts.remove("virtual");
    expect(value.record().source).toBe("");
  });
});
it("checkpoints before publishing a chosen batch name, and never sends it for an existing file", async () => {
  const value = fixture();
  const target = { key: "window-key", name: "first.txt" };
  await expect(
    value.binding.host.writeNew!(target, "draft", value.snapshot),
  ).rejects.toThrow(BufferSaveCancelled);
  expect(value.record().source).toBe("draft");
  expect(value.port.save).toHaveBeenCalledWith(
    "buffer-1",
    "draft",
    value.snapshot,
    target,
  );
  const existing = fixture("/original.txt");
  await expect(
    existing.binding.host.writeNew!(target, "never", existing.snapshot),
  ).rejects.toThrow("已选定保存位置");
  expect(existing.port.save).not.toHaveBeenCalled();
});
