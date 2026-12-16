import { expect, it, vi } from "vitest";
import { createLibrarySource } from "../../src/apps/cross/library/source";
import {
  LIBRARY_ROOT,
  type LibraryDocument,
  type LibraryDocumentPort,
  type LibraryChange,
} from "../../src/apps/cross/library/port";
import { saveLocalSource } from "../../src/lib/local-files/source-save";

const id = "d".repeat(32);
const key = `${LIBRARY_ROOT}:${id}`;
function fixture(draft: string | null = null) {
  let record: LibraryDocument = {
    source: "base",
    draft,
    modifiedMs: 5,
    revision: 1,
    version: 4,
  };
  const writes: { expected: number; change: LibraryChange }[] = [];
  let full = false;
  const parent = {
    assertActive: vi.fn(),
    saveCopy: vi.fn(async () => "saved" as const),
  };
  const port: LibraryDocumentPort = {
    read: vi.fn(async () => ({ ...record })),
    async write(request, expected, change) {
      expect(request).toBe(id);
      if (expected !== record.version) throw new Error("版本已变化");
      if (full && change.kind === "save") throw new Error("disk full");
      writes.push({ expected, change });
      const { version, modifiedMs, revision } = record;
      const save = change.kind === "save";
      record = {
        source: save ? change.source : record.source,
        draft:
          change.kind === "checkpoint" && change.source !== record.source
            ? change.source
            : null,
        version: version + 1,
        modifiedMs: modifiedMs + Number(save),
        revision: revision + Number(save),
      };
      return {
        version: record.version,
        modifiedMs: record.modifiedMs,
        revision: record.revision,
      };
    },
  };
  const host = createLibrarySource(id, parent, port);
  const copy = (source: string) => ({
    identity: key,
    baseSource: "base",
    baseRevision: "1",
    source,
    bom: false,
    lineEnding: "lf" as const,
    savedAt: 5,
  });
  return {
    parent,
    port,
    host,
    writes,
    copy,
    record: () => record,
    fail: (value: boolean) => {
      full = value;
    },
    conflict: () => {
      record = { ...record, version: record.version + 1, draft: "newer" };
    },
  };
}

it("reads the authoritative document and its separate recovery record once per tab", async () => {
  const { host, port, parent } = fixture("recover");
  const [base, draft] = await Promise.all([
    host.read(LIBRARY_ROOT, id),
    host.drafts.read(key),
  ]);
  expect(base).toMatchObject({
    source: "base",
    revision: "1",
    bom: false,
    lineEnding: "lf",
    size: 4,
  });
  expect(draft).toMatchObject({
    source: "recover",
    baseRevision: "1",
    baseSource: "base",
    identity: key,
  });
  expect(port.read).toHaveBeenCalledTimes(1);
  expect(await host.drafts.list()).toEqual([]);
  expect(host.canSaveOriginal("local")).toBe(false);
  expect(host.canSaveOriginal(LIBRARY_ROOT)).toBe(true);
  await expect(host.read("other", id)).rejects.toThrow("标签");
  await expect(host.drafts.remove("file:foo")).rejects.toThrow("标签");
  await expect(host.saveCopy("a/b:note", "body", base)).resolves.toBe("saved");
  expect(parent.saveCopy).toHaveBeenCalledWith("a_b_note.md", "body", base);
  await host.saveCopy("file.MD", "content", base);
  expect(parent.saveCopy).toHaveBeenLastCalledWith("file.MD", "content", base);
});

it("serializes checkpoint, explicit publish and cleanup without an extra write", async () => {
  const { host, copy, writes, record } = fixture();
  const base = await host.read(LIBRARY_ROOT, id);
  const [, saved] = await Promise.all([
    host.drafts.write(copy("text")),
    host.write(LIBRARY_ROOT, id, "text", base),
    host.drafts.remove(key),
  ]);
  expect(saved).toMatchObject({ source: "text", revision: "2" });
  expect(writes).toEqual([
    { expected: 4, change: { kind: "checkpoint", source: "text" } },
    { expected: 5, change: { kind: "save", source: "text" } },
  ]);
  expect(record().draft).toBeNull();
  await expect(host.drafts.write(copy("previous"))).rejects.toThrow("新版本");
  await expect(host.write(LIBRARY_ROOT, id, "stale", base)).rejects.toThrow(
    "新版本",
  );
  expect((await host.read(LIBRARY_ROOT, id)).source).toBe("text");
});

it("retains the latest draft after a failed publish and checks versions on cleanup", async () => {
  const { host, fail, record, conflict } = fixture();
  const base = await host.read(LIBRARY_ROOT, id);
  fail(true);
  await expect(host.write(LIBRARY_ROOT, id, "待保存", base)).rejects.toThrow(
    "disk full",
  );
  expect(record()).toMatchObject({
    draft: "待保存",
    source: "base",
    revision: 1,
  });
  fail(false);
  const next = await host.write(LIBRARY_ROOT, id, "待保存", base);
  expect(next.size).toBe(9);
  expect(record().draft).toBeNull();
  await host.drafts.write({
    identity: key,
    source: "new",
    baseRevision: "2",
    baseSource: "待保存",
    lineEnding: "lf",
    bom: false,
    savedAt: 8,
  });
  conflict();
  await expect(host.drafts.remove(key)).rejects.toThrow("版本");
  expect(record().draft).toBe("newer");
});
it("never silently promotes a retained draft, even if it is empty", async () => {
  const { host, copy, record, writes } = fixture("");
  expect((await host.drafts.read(key))?.source).toBe("");
  await host.drafts.write(copy(""));
  expect(writes).toEqual([]);
  await host.drafts.remove(key);
  expect(record().source).toBe("base");
  expect(writes).toEqual([{ expected: 4, change: { kind: "discardDraft" } }]);
  await host.drafts.write(copy("base"));
  expect(writes).toHaveLength(1);
});

it("checkpoints edits arriving after submission against the new revision", async () => {
  const { host, record, copy } = fixture();
  const base = await host.read(LIBRARY_ROOT, id);
  let current = "submitted",
    revised = base;
  const result = await saveLocalSource({
    saveDestination: "文档库",
    submitted: current,
    base,
    currentSource: () => current,
    write: (text, before) => host.write(LIBRARY_ROOT, id, text, before),
    committed: (value) => {
      revised = value;
      current = "edited later";
    },
    clearDraft: () => host.drafts.remove(key),
    keepDraft: (text, saved) =>
      host.drafts.write({
        ...copy(text),
        baseSource: saved.source,
        baseRevision: saved.revision,
      }),
  });
  expect(result.clean).toBe(false);
  expect(record()).toMatchObject({
    source: "submitted",
    draft: "edited later",
  });
  expect((await host.drafts.read(key))?.baseRevision).toBe(revised.revision);
  await host.write(LIBRARY_ROOT, id, current, revised);
  expect(record()).toMatchObject({ source: "edited later", draft: null });
});
