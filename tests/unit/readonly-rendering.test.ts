import { afterEach, describe, expect, it, vi } from "vitest";
import { getSchema } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import { DocumentStarterKit } from "../../src/extensions/DocumentStarterKit";
import { RawHTML } from "../../src/extensions/MarkdownExtras";
import {
  buildReadonlyDocument,
  prepareLocalReading,
  ReadingLayout,
  readingBlocks,
  segmentsFor,
  visibleReadingBlocks,
  readonlyRenderingEnabled,
  READONLY_RENDERING_EVENT,
  setReadonlyRenderingEnabled,
  shouldWindowLocalReading,
  handoffReadingAnchor,
  takeReadingAnchor,
} from "../../src/lib/readonly-rendering";
import {
  collapsedHeadingKeysForAll,
  extractHeadingSections,
} from "../../src/lib/heading-fold";

const schema = getSchema([DocumentStarterKit, RawHTML]);
const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const heading = (text: string) => ({
  type: "heading",
  attrs: { level: 2 },
  content: [{ type: "text", text }],
});

describe("readonly window model", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("keeps database windowing opt-in and notifies views when it changes", () => {
    const values = new Map<string, string>();
    const changes = vi.fn();
    const host = new EventTarget();
    host.addEventListener(READONLY_RENDERING_EVENT, changes);
    vi.stubGlobal("window", host);
    vi.stubGlobal("localStorage", {
      getItem: values.get.bind(values),
      setItem: values.set.bind(values),
    });
    expect(readonlyRenderingEnabled()).toBe(false);
    setReadonlyRenderingEnabled(true);
    expect(readonlyRenderingEnabled()).toBe(true);
    setReadonlyRenderingEnabled(false);
    expect(readonlyRenderingEnabled()).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
    vi.stubGlobal("localStorage", undefined);
    expect(readonlyRenderingEnabled()).toBe(false);
  });
  it("keeps the paragraph threshold and discounts isolated giant structures", () => {
    const reader = getSchema([
      DocumentStarterKit,
      Table,
      TableRow,
      TableCell,
      TableHeader,
    ]);
    const doc = (content: unknown[]) =>
      reader.nodeFromJSON({ type: "doc", content });
    const paragraphs = Array.from({ length: 399 }, () => paragraph("P"));
    expect(shouldWindowLocalReading(doc(paragraphs))).toBe(false);
    expect(shouldWindowLocalReading(doc([...paragraphs, heading("End")]))).toBe(
      true,
    );

    const code = (lines: number) => ({
      type: "codeBlock",
      content: [{ type: "text", text: Array(lines).fill("x").join("\n") }],
    });
    const table = (rows: number) => ({
      type: "table",
      content: Array.from({ length: rows }, () => ({
        type: "tableRow",
        content: [{ type: "tableCell", content: [paragraph("Cell")] }],
      })),
    });
    for (const structure of [table, code]) {
      expect(
        shouldWindowLocalReading(doc([heading("Title"), structure(500)])),
      ).toBe(false);
      const schemaFactory = vi.fn(() => reader);
      const single = {
        type: "doc",
        content: [heading("Title"), structure(500)],
      };
      expect(prepareLocalReading(single, schemaFactory).fullContent).toBe(
        single,
      );
      expect(schemaFactory).not.toHaveBeenCalled();
      const short = { type: "doc", content: Array(4).fill(structure(10)) };
      expect(prepareLocalReading(short, schemaFactory).fullContent).toBe(short);
      expect(schemaFactory).toHaveBeenCalledOnce();
      const large = { type: "doc", content: Array(4).fill(structure(100)) };
      expect(
        prepareLocalReading(large, schemaFactory).doc?.eq(doc(large.content)),
      ).toBe(true);
      expect(
        prepareLocalReading(
          { type: "doc", content: [...large.content, { type: "unknown" }] },
          schemaFactory,
        ).doc,
      ).toBeNull();
      const mixed = [
        table(120),
        code(130),
        structure(150),
        ...paragraphs.slice(0, 99),
      ];
      expect(shouldWindowLocalReading(doc(mixed))).toBe(false);
      expect(shouldWindowLocalReading(doc([...mixed, heading("End")]))).toBe(
        true,
      );
      const chunks = Array(8).fill(structure(50));
      const document = doc(chunks);
      expect(shouldWindowLocalReading(document)).toBe(true);
      const blocks = readingBlocks(document, new Set());
      const layout = new ReadingLayout(blocks, new Map());
      expect(layout.window(0, 700)[1]).toBeLessThan(4);
      const measured = new ReadingLayout(blocks, new Map([[0, 43]]));
      expect(measured.offsets[1]).toBe(43);
      expect(measured.atOffset(43)).toBe(1);
      expect(shouldWindowLocalReading(doc(chunks.slice(1)))).toBe(false);
    }
  });
  it("keeps one logical table and original positions across a partial window", () => {
    const reader = getSchema([
      DocumentStarterKit,
      Table,
      TableRow,
      TableCell,
      TableHeader,
    ]);
    const table = (rows: number, attrs = {}) => ({
      type: "table",
      content: Array.from({ length: rows }, (_, i) => ({
        type: "tableRow",
        content: [
          {
            type: "tableCell",
            attrs,
            content: [paragraph("row " + i + "x".repeat(60))],
          },
        ],
      })),
    });
    const input = {
      type: "doc",
      content: [heading("Start"), table(815), paragraph("Tail")],
    };
    const doc = prepareLocalReading(input, () => reader).doc!;
    expect(doc.childCount).toBe(3);
    expect(buildReadonlyDocument(input, reader)).toBeNull();
    expect(readingBlocks(doc, new Set())).toHaveLength(3);
    const blocks = readingBlocks(doc, new Set(), true);
    const layout = new ReadingLayout(blocks, new Map());
    const origin = doc.firstChild!.nodeSize;
    expect(blocks[1].pos).toBe(origin);
    expect(blocks[21].segment).toMatchObject({ first: 800, count: 15 });
    expect(blocks[22].pos).toBe(origin + doc.child(1).nodeSize);
    doc.child(1).forEach((row, offset, i) => {
      expect(layout.atPosition(origin + 1 + offset)).toBe(
        1 + Math.floor(i / 40),
      );
      expect(layout.atPosition(origin + offset + row.nodeSize)).toBe(
        1 + Math.floor(i / 40),
      );
    });
    const groups = visibleReadingBlocks(blocks, 19, 23);
    expect(groups).toHaveLength(2);
    expect(groups[0].pos).toBe(origin);
    expect(groups[0].number).toBe(2);
    expect(groups[0].parts).toHaveLength(3);
    expect(groups[1].number).toBe(3);
    for (const attrs of [{ colspan: 2 }, { rowspan: 2 }, { colwidth: [150] }]) {
      expect(segmentsFor(reader.nodeFromJSON(table(800, attrs)))).toBeNull();
    }
  });

  it("preserves code offsets, skips small or diagram fences and leaves code scrolling inside the block", () => {
    const code = (value: string, language = "js") =>
      schema.nodeFromJSON({
        type: "codeBlock",
        attrs: { language },
        content: [{ type: "text", text: value }],
      });
    const source =
      Array.from(
        { length: 801 },
        (_, i) => "line with some code and text " + i,
      ).join("\n") + "\n";
    const node = code(source);
    const segments = segmentsFor(node)!;
    expect(
      segments.map((part) => source.slice(part.offset, part.limit)).join(""),
    ).toBe(source);
    expect(segments.at(-1)).toMatchObject({ first: 800, count: 2, total: 802 });
    expect(segmentsFor(node)).toBe(segments);
    expect(segmentsFor(code(source.slice(0, 19000)))).toBeNull();
    const doc = schema.node("doc", null, node);
    expect(shouldWindowLocalReading(doc)).toBe(true);
    expect(readingBlocks(doc, new Set(), true)).toHaveLength(1);
    for (const language of ["flow", "Mermaid", "toc"])
      expect(segmentsFor(code(source, language))).toBeNull();
  });

  it("accepts heading fragments without allowing executable link schemes", () => {
    const linkedSchema = getSchema([DocumentStarterKit, Link]);
    const content = (href: string) => ({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "章节",
              marks: [{ type: "link", attrs: { href } }],
            },
          ],
        },
      ],
    });
    expect(
      buildReadonlyDocument(content("#1-中文章节"), linkedSchema),
    ).not.toBeNull();
    expect(
      buildReadonlyDocument(content("javascript:alert(1)"), linkedSchema),
    ).toBeNull();
  });
  it("accepts inline code combined with bold in the same document schema", () => {
    const document = buildReadonlyDocument(
      {
        ops: [
          {
            insert: "wait(lock, predicate)",
            attributes: { bold: true, code: true },
          },
          { insert: "\n" },
        ],
      },
      schema,
    );
    expect(document).not.toBeNull();
    expect(() => document!.check()).not.toThrow();
    expect(
      document!.firstChild!.firstChild!.marks.map((mark) => mark.type.name),
    ).toEqual(["bold", "code"]);
  });
  it("rejects unsupported nodes and marks instead of dropping content", () => {
    expect(
      buildReadonlyDocument(
        { type: "doc", content: [{ type: "table" }] },
        schema,
      ),
    ).toBeNull();
    expect(
      buildReadonlyDocument(
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "document link",
                  marks: [
                    { type: "link", attrs: { href: "nr://note/example" } },
                  ],
                },
              ],
            },
          ],
        },
        schema,
      ),
    ).toBeNull();
    expect(
      buildReadonlyDocument(
        {
          type: "doc",
          content: [{ type: "image", attrs: { src: "test.png" } }],
        },
        schema,
      ),
    ).toBeNull();
    expect(
      buildReadonlyDocument(
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "kept", marks: [{ type: "unknown" }] },
              ],
            },
          ],
        },
        schema,
      ),
    ).toBeNull();
    expect(
      buildReadonlyDocument(
        { type: "doc", content: [paragraph("x".repeat(50001))] },
        schema,
      ),
    ).toBeNull();
    expect(
      buildReadonlyDocument(
        { ops: [{ insert: "hello" }, { insert: "\n" }] },
        schema,
      )?.textContent,
    ).toBe("hello");
  });
  it("keeps original block numbers and final headings after folding", () => {
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        heading("one"),
        paragraph("a"),
        heading("two"),
        paragraph("b"),
        heading("last"),
        paragraph("c"),
      ],
    });
    const keys = collapsedHeadingKeysForAll(extractHeadingSections(doc));
    const blocks = readingBlocks(doc, new Set(keys));
    expect(blocks.map((block) => block.number)).toEqual([1, 3, 5]);
    expect(blocks.map((block) => block.node.textContent)).toEqual([
      "one",
      "two",
      "last",
    ]);
    const layout = new ReadingLayout(
      blocks,
      new Map(blocks.map((block) => [block.pos, 80])),
    );
    expect(layout.total).toBe(240);
    expect(layout.atPosition(doc.content.size - 1)).toBe(2);
    expect(layout.atOffset(10000)).toBe(2);
  });
  it("skips HTML comment blocks when numbering and estimating layout height", () => {
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "rawHtml",
          attrs: { source: "<!-- confluence-page-id: 1 -->" },
        },
        {
          type: "rawHtml",
          attrs: { source: "<!-- confluence-space-key: A -->" },
        },
        {
          type: "rawHtml",
          attrs: { source: "<!-- confluence-parent-page-id: 2 -->" },
        },
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "DOCA Flow" }],
        },
        paragraph("Body"),
      ],
    });
    expect(doc.childCount).toBe(5);
    const blocks = readingBlocks(doc, new Set());
    expect(
      blocks.map((block) => [
        block.number,
        block.node.type.name,
        block.node.textContent,
      ]),
    ).toEqual([
      [1, "heading", "DOCA Flow"],
      [2, "paragraph", "Body"],
    ]);
    expect(new ReadingLayout(blocks, new Map()).total).toBe(80 + 180);
  });
  it("limits mounting and resolves variable heights at exact boundaries", () => {
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: Array.from({ length: 5000 }, (_, index) =>
        paragraph(String(index)),
      ),
    });
    const blocks = readingBlocks(doc, new Set());
    const layout = new ReadingLayout(
      blocks,
      new Map([
        [blocks[0].pos, 20],
        [blocks[1].pos, 300],
      ]),
    );
    expect(layout.atOffset(19)).toBe(0);
    expect(layout.atOffset(20)).toBe(1);
    expect(layout.atOffset(320)).toBe(2);
    const [start, end] = layout.window(100000, 800);
    expect(end - start).toBeLessThan(30);
    expect(layout.atPosition(blocks[4999].pos)).toBe(4999);
  });
  it("consumes renderer handoffs once, separately per document", () => {
    handoffReadingAnchor("a", { position: 42, offset: 19 });
    expect(takeReadingAnchor("b")).toBeUndefined();
    expect(takeReadingAnchor("a")).toEqual({ position: 42, offset: 19 });
    expect(takeReadingAnchor("a")).toBeUndefined();
  });
});
