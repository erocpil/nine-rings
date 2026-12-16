import "fake-indexeddb/auto";
import { isWellFormedUnicode } from "../../src/lib/unicode-text";
import { exportData } from "../../src/lib/storage/db-export-import";
import { idbAdapter } from "../../src/lib/storage/idb";
import { expect, it } from "vitest";
import {
  buildMarkdownImportInput,
  buildTextImportInput,
} from "../../src/lib/markdown-import";
import {
  previewNineRingsBackup,
  readLibraryBackup,
} from "../../src/apps/cross/library/backup-preview";
import {
  importSelection,
  prepareLibraryImport,
  previewSegments,
  toggleImportGroup,
  LIBRARY_IMPORT_BYTES,
  LIBRARY_SOURCE_BYTES,
} from "../../src/apps/cross/library/import-plan";

const raw = "# 无损\r\n\r\n*  保留空格\r\n";
const options = {
  date: "2026-12-17",
  mode: "document" as const,
  storagePath: "项目/随笔",
};
const backup = () => ({
  version: 2,
  config: { authorization: "private" },
  templates: [{ id: "template", name: "private", tags: [], concepts: [] }],
  notes: [
    {
      ...buildMarkdownImportInput("test.md", raw, options),
      id: "private-id",
      tags: ["private tag"],
      title: "同名",
    },
    {
      id: "two",
      title: "同名",
      storage_path: "项目/随笔",
      content: JSON.stringify({
        ops: [{ insert: "文本", attributes: { bold: true } }, { insert: "\n" }],
      }),
      tags: "[]",
    },
    {
      id: "three",
      storagePath: "项目",
      title: "无标题",
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "hello" }] },
        ],
      },
    },
    {
      ...buildTextImportInput(
        { fileName: "code.rs", source: "fn main() { }\n" },
        { ...options, storagePath: "编程" },
      ),
      id: "four",
    },
    { id: "diary", title: null, date: options.date, content: { ops: [] } },
  ],
});

it("previews the actual Markdown and plain-text import shapes, legacy SQLite JSON and ProseMirror", async () => {
  const data = backup();
  const snapshot = JSON.stringify(data);
  const preview = await readLibraryBackup(new Blob(["\uFEFF", snapshot]));
  expect(preview).toEqual(previewNineRingsBackup(data));
  expect(JSON.stringify(data)).toBe(snapshot);
  expect(
    preview.nodes.map(({ parentId, title, kind, source }) => [
      parentId,
      title,
      kind,
      source,
    ]),
  ).toEqual([
    [null, "项目", "group", ""],
    ["0", "随笔", "group", ""],
    ["1", "同名", "markdown", raw],
    ["1", "同名", "converted", "**文本**"],
    ["0", "无标题", "converted", "hello"],
    [null, "编程", "group", ""],
    ["5", "code", "text", "fn main() { }\n"],
    [null, options.date, "converted", ""],
  ]);
  expect(JSON.stringify(preview)).not.toContain("private");
});

it("reads an actual Nine Rings IndexedDB export without copying note identity or configuration", async () => {
  const source = raw + "\r\n𠀋 😀\r\n";
  const original = await idbAdapter.createNote({
    ...buildMarkdownImportInput("原稿.md", source, options),
    title: "原稿",
    tags: ["private-tag"],
  });
  const backup = await exportData();
  expect(JSON.parse(backup)).toHaveProperty("config");
  const { nodes } = await readLibraryBackup(new Blob([backup]));
  const leaf = nodes.find((node) => node.title === "原稿")!;
  const selected = importSelection(nodes, new Set([leaf.id]));
  expect(prepareLibraryImport(nodes, selected)).toEqual({
    firstDocument: 2,
    documents: [
      { parentIndex: null, title: "项目", source: "" },
      { parentIndex: 0, title: "随笔", source: "" },
      { parentIndex: 1, title: "原稿", source },
    ],
  });
  expect(JSON.stringify(nodes)).not.toContain(original.id);
  expect(JSON.stringify(nodes)).not.toContain("private-tag");
});

it("includes exactly the selected subtree and shared ancestors with new relative indexes", () => {
  const { nodes } = previewNineRingsBackup(backup());
  let selected = toggleImportGroup(nodes, new Set(), "0", true);
  expect([...selected]).toEqual(["2", "3", "4"]);
  selected = toggleImportGroup(nodes, selected, "1", false);
  selected = toggleImportGroup(nodes, selected, "6", true);
  let checks = importSelection(nodes, selected);
  expect(checks.get("0")).toBe("mixed");
  expect(checks.get("1")).toBe(false);
  expect(checks.get("5")).toBe(true);
  expect(prepareLibraryImport(nodes, checks)).toEqual({
    firstDocument: 1,
    documents: [
      { parentIndex: null, title: "项目", source: "" },
      { parentIndex: 0, title: "无标题", source: "hello" },
      { parentIndex: null, title: "编程", source: "" },
      { parentIndex: 2, title: "code", source: "fn main() { }\n" },
    ],
  });
  checks = importSelection(nodes, new Set(["2", "3"]));
  expect(checks.get("1")).toBe(true);
  expect(checks.get("0")).toBe("mixed");
  expect(prepareLibraryImport(nodes, checks).documents).toHaveLength(4);
  expect(() => prepareLibraryImport(nodes, new Map())).toThrow(/选择/);
  expect(() => prepareLibraryImport(nodes, new Map([["4", true]]))).toThrow(
    /选择/,
  );
});

it("keeps protected paths, encrypted payloads, deleted notes and their folders out of the preview", () => {
  const verifier = {
    ops: [],
    encrypted: {
      version: 1,
      protectionId: "secret",
      salt: "AAAAAAAAAAAAAAAAAAAAAA==",
      iterations: 600000,
      iv: "AAAAAAAAAAAAAAAA",
      data: "AAAAAAAAAAAAAAAAAAAAAA==",
    },
  };
  const data = {
    version: 2,
    protected_paths: [
      { path: "秘密", id: "secret", createdAt: "a", updatedAt: "b", verifier },
    ],
    notes: [
      { id: "1", title: "hide", content: verifier },
      {
        id: "2",
        title: "hide",
        storage_path: "秘密/隐私",
        content: { ops: [{ insert: "sensitive" }] },
      },
      {
        id: "3",
        title: "hide",
        storagePath: "a",
        deleted_at: "2025",
        content: { ops: [] },
      },
      { id: "4", title: "hide", deletedAt: "2025", content: { ops: [] } },
      {
        id: "5",
        title: "shown",
        storagePath: "秘密之外",
        content: { ops: [] },
      },
    ],
  };
  const result = previewNineRingsBackup(data);
  expect(result.nodes.map((n) => n.title)).toEqual(["秘密之外", "shown"]);
  expect(result.skipped).toEqual({
    protected: 2,
    trashed: 2,
    invalid: 0,
    oversized: 0,
  });
  expect(JSON.stringify(result)).not.toMatch(
    /hide|sensitive|encrypted|verifier|secret/,
  );
});

it("fails closed on protocol snapshots, malformed data, duplicate identifiers and unsafe properties", async () => {
  expect(() => previewNineRingsBackup({ header: {}, notes: [] })).toThrow();
  expect(() => previewNineRingsBackup({ version: 3, notes: [] })).toThrow();
  expect(() =>
    previewNineRingsBackup({ notes: [backup().notes[0], backup().notes[0]] }),
  ).toThrow(/重复/);
  expect(() =>
    previewNineRingsBackup(JSON.parse('{"notes":[],"__proto__":{}}')),
  ).toThrow(/不安全/);
  expect(() =>
    previewNineRingsBackup({
      notes: [{ id: "n", content: "not-json-secret" }],
    }),
  ).toThrow("备份中的 JSON 字段无效。");
  await expect(
    readLibraryBackup(new Blob(["private invalid text"])),
  ).rejects.toThrow(/无法解析/);
  await expect(
    readLibraryBackup(new Blob([new Uint8Array([255, 0, 245])])),
  ).rejects.toThrow(/UTF-8/);
  await expect(
    readLibraryBackup({ size: LIBRARY_IMPORT_BYTES + 1 } as Blob),
  ).rejects.toThrow(/64 MiB/);
});

it("reports invalid bodies, titles, paths and UTF-8 byte limits before adding their ancestors", () => {
  const note = {
    id: "",
    title: "正常",
    content: { ops: [] },
    storagePath: "独立",
  };
  const invalid = [
    { storagePath: "../outside" },
    { storage_path: "different" },
    { storagePath: "bad\u0085path" },
    { title: "n\ninvalid" },
    { title: "n".repeat(257) },
    { content: { type: "doc" } },
    { content: { ops: [null] } },
    { content: { ops: [], metadata: { markdownSource: "x\0yz" } } },
    { content: { ops: [], metadata: { markdownSource: "\ud800" } } },
  ];
  const preview = previewNineRingsBackup({
    notes: [
      ...invalid.map((fields, i) => ({ ...note, ...fields, id: String(i) })),
      {
        ...note,
        id: "big",
        content: {
          ops: [],
          metadata: {
            markdownSource: "中".repeat(Math.ceil(LIBRARY_SOURCE_BYTES / 3)),
          },
        },
      },
    ],
  });
  expect(preview.nodes).toEqual([]);
  expect(preview.skipped).toEqual({
    invalid: invalid.length,
    oversized: 1,
    trashed: 0,
    protected: 0,
  });
});
it("preserves every UTF-16 code unit across bounded preview segments", () => {
  const size = 32 * 1024;
  for (const text of [
    "",
    "x".repeat(size),
    "a".repeat(size - 1) + "\r\nkept",
    "x".repeat(size - 1) + "😀after",
    "one\n".repeat(size),
    "a".repeat(size * 3),
  ]) {
    const pages = previewSegments(text);
    expect(pages.join("")).toBe(text);
    for (const page of pages) {
      expect(page.length).toBeLessThanOrEqual(size);
      expect(isWellFormedUnicode(page)).toBe(true);
      expect(page).not.toMatch(/\r$/);
    }
  }
});

it("accepts supplementary Han characters and emoji in a title, a path and the Markdown source", () => {
  const source = "𠀋𝕒😀".repeat(200);
  const note = {
    id: "a",
    title: "😀".repeat(256),
    storage_path: "𠀋/𝕒",
    content: { ops: [], metadata: { markdownSource: source } },
  };
  const result = previewNineRingsBackup({ notes: [note] });
  expect(result.nodes.map((node) => node.title)).toEqual([
    "𠀋",
    "𝕒",
    note.title,
  ]);
  expect(result.nodes[2].source).toBe(source);
  for (const invalid of [
    null,
    {},
    123,
    "\udc00",
    "\udfff\ud800",
    "\ud800",
    "hi\ud800!",
  ])
    expect(isWellFormedUnicode(invalid)).toBe(false);
});
