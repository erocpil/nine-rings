import { MAX_HIGHLIGHT_CODE_LENGTH } from "./code-language-options";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { editorDocumentFromContent } from "./editor-content-model";
import { collapsedHeadingContentRanges } from "./heading-fold";
import { isHtmlCommentBlock } from "./html-comment-block";
import { isRelativeMarkdownLink } from "./relative-document-link";
import { internalNoteId } from "./internal-note-link";

export const READONLY_RENDERING_KEY = "nr:experimentalReadonlyRendering";
export const READONLY_RENDERING_EVENT = "nine-rings:readonly-rendering-change";
export function readonlyRenderingEnabled(): boolean {
  try {
    return localStorage.getItem(READONLY_RENDERING_KEY) === "true";
  } catch {
    return false;
  }
}
export function setReadonlyRenderingEnabled(enabled: boolean): void {
  localStorage.setItem(READONLY_RENDERING_KEY, String(enabled));
  window.dispatchEvent(new Event(READONLY_RENDERING_EVENT));
}

const supportedNodes = new Set([
  "doc",
  "paragraph",
  "heading",
  "text",
  "hardBreak",
  "horizontalRule",
  "bulletList",
  "orderedList",
  "listItem",
  "blockquote",
  "codeBlock",
  "mathInline", "mathBlock", "htmlDetails", "footnotes", "footnoteDefinition",
  "rawHtml", "rawHtmlInline", "htmlAnchor", "markdownImage", "resizableImage", "table", "tableRow", "tableCell", "tableHeader",
]);
const supportedMarks = new Set([
  "bold",
  "italic",
  "strike",
  "code",
  "link",
  "textStyle",
  "inlineHighlight", "footnoteReference",
  "htmlStyle",
]);

/** Conservative gate: unknown node/mark types must never silently disappear. */
export function buildReadonlyDocument(
  content: unknown,
  schema: Schema,
  segmentLocal = false,
): PMNode | null {
  try {
    const json = editorDocumentFromContent(content);
    const supported = (node: {
      type?: string;
      content?: (typeof node)[];
      marks?: { type: string; attrs?: { href?: unknown } }[];
    }): boolean =>
      typeof node.type === "string" && supportedNodes.has(node.type) &&
      (node.marks ?? []).every(
        (mark) =>
          supportedMarks.has(mark.type) &&
          (mark.type !== "link" ||
            (/^(https?:|mailto:|tel:)/i.test(String(mark.attrs?.href ?? ""))
              || String(mark.attrs?.href ?? "").startsWith("#")
              || isRelativeMarkdownLink(String(mark.attrs?.href ?? ""))
              || internalNoteId(String(mark.attrs?.href ?? "")) !== null)),
      ) &&
      (node.content ?? []).every(supported);
    if (!json || !supported(json)) return null;
    const doc = schema.nodeFromJSON(json);
    doc.check();
    // Large unsplittable blocks still require the complete editor.
    let oversized = false;
    doc.forEach((node) => {
      if (node.nodeSize > 50000 && !(segmentLocal && segmentsFor(node))) oversized = true;
    });
    return oversized ? null : doc;
  } catch {
    return null;
  }
}

export interface ReadingBlock {
  node: PMNode;
  pos: number;
  number: number;
  segment?: ReadingSegment;
}

export interface ReadingSegment {
  origin: number;
  first: number;
  count: number;
  offset: number;
  limit: number;
  total: number;
}

const MIN_SEGMENT_ROWS = 800;
const SEGMENT_ROWS = 40;
const segmentCache = new WeakMap<PMNode, Omit<ReadingSegment, "origin">[] | null>();

// Segment only local, read-only structures. The complete node remains the
// source of truth for copy, folding, search, export and editing.
export function segmentsFor(node: PMNode) {
  if (node.type.name !== "table" && node.type.name !== "codeBlock") return null;
  if (!segmentCache.has(node)) segmentCache.set(node, buildSegments(node));
  return segmentCache.get(node);
}

function buildSegments(node: PMNode) {
  const total = readingRows(node);
  if (total < MIN_SEGMENT_ROWS) return null;
  const offsets: number[] = [];
  if (node.type.name === "table") {
    const columns = node.firstChild!.childCount;
    if (columns > 8) return null;
    let simple = true;
    node.forEach((row, offset, i) => {
      if (i % SEGMENT_ROWS === 0) offsets.push(offset);
      if (row.childCount !== columns) simple = false;
      row.forEach(cell => {
        if (cell.attrs.colspan !== 1 || cell.attrs.rowspan !== 1 || cell.attrs.colwidth) simple = false;
      });
    });
    if (!simple) return null;
  } else {
    // Keep syntax-highlighted and diagram fences in their existing renderer.
    if (node.content.size <= MAX_HIGHLIGHT_CODE_LENGTH || /^(mermaid|flow|toc)$/i.test(String(node.attrs.language ?? "").trim())) return null;
    const text = node.textContent;
    offsets.push(0);
    let row = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\n" && ++row % SEGMENT_ROWS === 0) offsets.push(i + 1);
    }
  }
  return offsets.map((offset, index) => ({
    first: index * SEGMENT_ROWS, count: Math.min(SEGMENT_ROWS, total - index * SEGMENT_ROWS),
    total, offset, limit: offsets[index + 1] ?? node.content.size,
  }));
}

export interface ReadingAnchor {
  selection?: number;
  position: number;
  offset: number;
}
export const MINIMUM_LOCAL_READING_BLOCKS = 400;

// Count an unsplit structure as at most a quarter of the threshold.
const MAX_ROWS_PER_BLOCK = MINIMUM_LOCAL_READING_BLOCKS / 4;
const codeRows = new WeakMap<PMNode, number>();
function readingRows(node: PMNode): number {
  if (node.type.name === "table") return node.childCount;
  if (node.type.name !== "codeBlock") return 1;
  const cached = codeRows.get(node);
  if (cached !== undefined) return cached;
  const text = node.textContent;
  let rows = 1;
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") rows++;
  codeRows.set(node, rows);
  return rows;
}

export function shouldWindowLocalReading(doc: PMNode): boolean {
  if (doc.childCount >= MINIMUM_LOCAL_READING_BLOCKS) return true;
  let rows = 0;
  doc.forEach(node => {
    rows += segmentsFor(node) ? MINIMUM_LOCAL_READING_BLOCKS : Math.min(MAX_ROWS_PER_BLOCK, readingRows(node));
  });
  return rows >= MINIMUM_LOCAL_READING_BLOCKS;
}

/** Check a cheap upper bound before constructing and validating every PM
 * node. Reuse the converted content for the full editor on either fallback. */
export function prepareLocalReading(content: unknown, schema: () => Schema) {
  const json = editorDocumentFromContent(content);
  const blocks = json?.content ?? [];
  let possible = blocks.length;
  if (possible < MINIMUM_LOCAL_READING_BLOCKS) {
    for (const block of blocks) {
      if (block.type === "table" && (block.content?.length ?? 0) >= MIN_SEGMENT_ROWS ||
        block.type === "codeBlock" && block.content?.some(child => (child.text?.length ?? 0) > MAX_HIGHLIGHT_CODE_LENGTH)) {
        possible = MINIMUM_LOCAL_READING_BLOCKS;
        break;
      }
      if (block.type === "codeBlock" || block.type === "table") possible += MAX_ROWS_PER_BLOCK - 1;
      if (possible >= MINIMUM_LOCAL_READING_BLOCKS) break;
    }
  }
  if (possible >= MINIMUM_LOCAL_READING_BLOCKS) {
    const doc = buildReadonlyDocument(json, schema(), true);
    if (doc && shouldWindowLocalReading(doc)) return { doc, fullContent: undefined };
  }
  return { doc: null, fullContent: json ?? undefined };
}

function estimatedBlockHeight(node: PMNode): number {
  // Initial estimates only. ResizeObserver supplies the rendered dimensions.
  if (isHtmlCommentBlock(node)) return 0;
  if (node.type.name === "heading") return 80;
  if (node.type.name === "table") return Math.max(180, readingRows(node) * 36);
  if (node.type.name === "codeBlock") return segmentsFor(node) ? 400 : Math.max(180, 40 + readingRows(node) * 24);
  return 180;
}

export interface VirtualReadingHandle {
  capture(): ReadingAnchor;
  reveal(position: number, offset?: number): void;
}
export function readingBlocks(
  doc: PMNode,
  collapsed: ReadonlySet<string>,
  segmentLocal = false,
): ReadingBlock[] {
  const ranges = collapsedHeadingContentRanges(doc, collapsed);
  const result: ReadingBlock[] = [];
  let rangeIndex = 0;
  let number = 0;
  doc.forEach((node, pos) => {
    // Keep HTML comments in the document for round-trip, but do not assign
    // block numbers or reading rows; otherwise they steal numbers and height.
    if (isHtmlCommentBlock(node)) return;
    number += 1;
    while (rangeIndex < ranges.length && ranges[rangeIndex].to <= pos)
      rangeIndex++;
    if (
      rangeIndex < ranges.length &&
      pos >= ranges[rangeIndex].from &&
      pos < ranges[rangeIndex].to
    )
      return;
    const parts = segmentLocal && node.type.name === "table" && segmentsFor(node);
    if (parts) {
      for (const part of parts) {
        result.push({ node, number, pos: part.first ? pos + 1 + part.offset : pos,
          segment: { ...part, origin: pos } });
      }
    } else result.push({ node, pos, number });
  });
  return result;
}

// Keep adjacent visible pieces inside one table, including while a
// native selection pins a growing range of rows.
export function visibleReadingBlocks(blocks: ReadingBlock[], start: number, end: number) {
  const groups: (ReadingBlock & { parts?: ReadingBlock[]; next?: PMNode })[] = [];
  for (let i = start; i < end;) {
    const block = blocks[i++];
    if (!block.segment) {
      groups.push({ ...block, next: blocks[i]?.node });
      continue;
    }
    const parts = [block];
    while (i < end && blocks[i].segment?.origin === block.segment.origin) parts.push(blocks[i++]);
    groups.push({ ...block, pos: block.segment.origin, parts, next: blocks[i]?.node });
  }
  return groups;
}

/** Rebuilt after measurements/folds, never on each scroll. Searches are O(log n). */
export class ReadingLayout {
  readonly offsets: number[] = [0];
  constructor(
    readonly blocks: ReadingBlock[],
    heights: ReadonlyMap<number, number>,
  ) {
    for (const block of blocks)
      this.offsets.push(
        this.total +
          (heights.get(block.pos) ?? (block.segment
            ? block.segment.count * 36
            : estimatedBlockHeight(block.node))),
      );
  }
  get total(): number {
    return this.offsets[this.offsets.length - 1];
  }
  atOffset(offset: number): number {
    let low = 0,
      high = this.blocks.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.offsets[mid + 1] <= offset) low = mid + 1;
      else high = mid;
    }
    return Math.max(0, Math.min(low, this.blocks.length - 1));
  }
  atPosition(position: number): number {
    let low = 0,
      high = this.blocks.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.blocks[mid].pos <= position) low = mid + 1;
      else high = mid;
    }
    return Math.max(0, low - 1);
  }
  window(top: number, height: number): [number, number] {
    const buffer = Math.max(600, height * 1.5);
    return [
      this.atOffset(Math.max(0, top - buffer)),
      Math.min(this.blocks.length, this.atOffset(top + height + buffer) + 1),
    ];
  }
}

// One-shot, in-memory handoff to the full editor. Never written into note data.
const handoffs = new Map<string, ReadingAnchor>();
export function handoffReadingAnchor(id: string, anchor: ReadingAnchor): void {
  if (handoffs.size >= 100) handoffs.delete(handoffs.keys().next().value!);
  handoffs.set(id, anchor);
}
export function takeReadingAnchor(id: string): ReadingAnchor | undefined {
  const anchor = handoffs.get(id);
  handoffs.delete(id);
  return anchor;
}
