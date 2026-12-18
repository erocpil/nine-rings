import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { editorDocumentFromContent } from "./editor-content-model";
import { collapsedHeadingContentRanges } from "./heading-fold";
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
    // A giant single structural block is not helped by top-level windowing.
    let oversized = false;
    doc.forEach((node) => {
      if (node.nodeSize > 50000) oversized = true;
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
}
export interface ReadingAnchor {
  selection?: number;
  position: number;
  offset: number;
}
export const MINIMUM_LOCAL_READING_BLOCKS = 400;

// Top-level windowing cannot split a table or fence. Count its rows, but
// never let one such block account for more than a quarter of the threshold.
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
    rows += Math.min(MAX_ROWS_PER_BLOCK, readingRows(node));
  });
  return rows >= MINIMUM_LOCAL_READING_BLOCKS;
}

/** A single table or code block can never fill the windowing budget.
 * Check a cheap upper bound before constructing and validating every PM
 * node. Reuse the converted content for the full editor on either fallback. */
export function prepareLocalReading(content: unknown, schema: () => Schema) {
  const json = editorDocumentFromContent(content);
  const blocks = json?.content ?? [];
  let possible = blocks.length;
  if (possible < MINIMUM_LOCAL_READING_BLOCKS) {
    for (const block of blocks) {
      if (block.type === "codeBlock" || block.type === "table") possible += MAX_ROWS_PER_BLOCK - 1;
      if (possible >= MINIMUM_LOCAL_READING_BLOCKS) break;
    }
  }
  if (possible >= MINIMUM_LOCAL_READING_BLOCKS) {
    const doc = buildReadonlyDocument(json, schema());
    if (doc && shouldWindowLocalReading(doc)) return { doc, fullContent: undefined };
  }
  return { doc: null, fullContent: json ?? undefined };
}

function estimatedBlockHeight(node: PMNode): number {
  // Initial estimates only. ResizeObserver supplies the rendered dimensions.
  if (node.type.name === "heading") return 80;
  if (node.type.name === "table") return Math.max(180, readingRows(node) * 36);
  if (node.type.name === "codeBlock") return Math.max(180, 40 + readingRows(node) * 24);
  return 180;
}

export interface VirtualReadingHandle {
  capture(): ReadingAnchor;
  reveal(position: number, offset?: number): void;
}
export function readingBlocks(
  doc: PMNode,
  collapsed: ReadonlySet<string>,
): ReadingBlock[] {
  const ranges = collapsedHeadingContentRanges(doc, collapsed);
  const result: ReadingBlock[] = [];
  let rangeIndex = 0;
  doc.forEach((node, pos, index) => {
    while (rangeIndex < ranges.length && ranges[rangeIndex].to <= pos)
      rangeIndex++;
    if (
      rangeIndex < ranges.length &&
      pos >= ranges[rangeIndex].from &&
      pos < ranges[rangeIndex].to
    )
      return;
    result.push({ node, pos, number: index + 1 });
  });
  return result;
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
          (heights.get(block.pos) ?? estimatedBlockHeight(block.node)),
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
