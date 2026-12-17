import type { Nodes, RootContent } from "mdast";
import { writeDocumentSource } from "../document-source";
import { markdownAST } from "../gfm-parser";
import { deltaToMarkdown } from "../markdown-serializer";

export const MAX_LOCAL_MARKDOWN_ROUND_TRIP = 128 * 1024;
export const localMarkdownSerialization = { preserveTableWidths: true };

const structuralValue = (node: Nodes) => JSON.stringify(node, (key, value: unknown) =>
  key === "position" ? undefined : value);

export type LocalMarkdownRoundTrip = "exact" | "format" | "source-structure" | "html";

function sourceOnlyBlocks(text: string) {
  const definitions: string[] = [], html: string[] = [];
  function visit(node: Nodes) {
    if (node.type === "definition") definitions.push(structuralValue(node));
    if (node.type === "footnoteDefinition") definitions.push("footnote:" + node.identifier);
    if (node.type === "html") html.push(node.value);
    if ("children" in node) node.children.forEach(visit);
  }
  visit(markdownAST(text));
  return { definitions: JSON.stringify(definitions.sort()), html: JSON.stringify(html) };
}

export function localMarkdownRoundTrip(source: string, serialized: string): LocalMarkdownRoundTrip {
  if (source.trimEnd() === serialized) return "exact";
  const needsCheck = (text: string) => /\]:|<[a-z!/]/i.test(text);
  if (!needsCheck(source) && !needsCheck(serialized)) return "format";
  const before = sourceOnlyBlocks(source), after = sourceOnlyBlocks(serialized);
  if (before.definitions !== after.definitions) return "source-structure";
  return before.html !== after.html ? "html" : "format";
}

const patchableBlockTypes = new Set<RootContent["type"]>([
  "paragraph", "heading", "list", "table", "footnoteDefinition", "blockquote", "code", "math",
]);

// An inline mark later in the line may have a different spelling. Replace
// only the leading prose if it matches byte for byte in both sources.
function leadingProse(raw: string, before: string, after: string) {
  const leading = /^[\p{L}\p{M}\p{N} \t]+/u;
  const from = leading.exec(before)?.[0], to = leading.exec(after)?.[0];
  if (!from || !to || !raw.startsWith(from) || before.slice(from.length) !== after.slice(to.length)) return null;
  return to + raw.slice(from.length);
}

// Most typing changes only a few aligned lines. This path needs one
// whole-document verification, not four full parses.
function alignedLines(source: string, baseline: string, edited: string): string | null {
  const before = baseline.split("\n"), after = edited.split("\n");
  if (before.length !== after.length) return null;
  const raw = source.split("\n");
  if (raw.length < before.length || raw.slice(before.length).some(line => line.trim())) return null;
  const prose = /^(#{1,6} )?[\p{L}\p{N}]/u;
  for (let index = 0; index < before.length; index++) {
    if (before[index] === after[index]) continue;
    const from = prose.exec(before[index]), to = prose.exec(after[index]);
    if (!from || !to || from[1] !== to[1]) return null;
    const next = raw[index] === before[index] ? after[index] : leadingProse(raw[index], before[index], after[index]);
    if (next === null) return null;
    raw[index] = next;
  }
  return raw.join("\n");
}

function blocks(text: string) {
  const body: RootContent[] = [];
  const notes = new Map<string, Extract<RootContent, { type: "footnoteDefinition" }>>();
  for (const node of markdownAST(text).children) {
    if (node.type === "definition") continue;
    if (node.type === "footnoteDefinition") {
      // Match the parser's first-definition rule. Leave later duplicates in place.
      if (!notes.has(node.identifier)) notes.set(node.identifier, node);
    } else body.push(node);
  }
  return { body, notes };
}

type Patch = { start: number; end: number; value: string };
function replacement(raw: Nodes, next: Nodes, edited: string): Patch | null {
  const start = raw.position?.start.offset, end = raw.position?.end.offset;
  const from = next.position?.start.offset, to = next.position?.end.offset;
  if (start === undefined || end === undefined || from === undefined || to === undefined) return null;
  return { start, end, value: edited.slice(from, to) };
}

// A reference may appear as an inline link in the editor. Changing nearby
// prose should leave its spelling and definition intact.
function proseEdits(raw: RootContent, before: RootContent, after: RootContent, edited: string): Patch[] | null {
  if ((raw.type !== "paragraph" && raw.type !== "heading") ||
    before.type !== raw.type || after.type !== raw.type ||
    (before.type === "heading" && after.type === "heading" && before.depth !== after.depth) ||
    raw.children.length !== before.children.length || before.children.length !== after.children.length) return null;
  const patches: Patch[] = [];
  for (let index = 0; index < before.children.length; index++) {
    const original = raw.children[index], from = before.children[index], to = after.children[index];
    if (structuralValue(from) === structuralValue(to)) continue;
    if (original.type !== "text" || from.type !== "text" || to.type !== "text" || original.value !== from.value) return null;
    const patch = replacement(original, to, edited);
    if (!patch) return null;
    patches.push(patch);
  }
  return patches.length ? patches : null;
}

// Only splice the original source when there is a single, unambiguous gap.
// A run of identical rendered blocks can have different Markdown spellings.
function removeOneBlock(source: string, raw: RootContent[], before: RootContent[], after: RootContent[]) {
  let gap = 0;
  while (gap < after.length && structuralValue(before[gap]) === structuralValue(after[gap])) gap++;
  if (gap && structuralValue(before[gap - 1]) === structuralValue(before[gap])) return null;
  for (let i = gap; i < after.length; i++) {
    if (structuralValue(before[i + 1]) !== structuralValue(after[i])) return null;
  }
  const node = raw[gap];
  if (node.type !== before[gap].type || !patchableBlockTypes.has(node.type)) return null;
  const start = node.position?.start.offset, end = node.position?.end.offset;
  if (start === undefined || end === undefined) return null;
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  if (source.slice(lineStart, start).trim()) return null;
  const head = source.slice(0, lineStart), tail = source.slice(end);
  if (tail.trim()) return head + tail.replace(/^(?:[ \t]*\r?\n)+/, "");
  // At EOF keep the original final newline(s) and the preceding line's
  // trailing spaces. Only discard the separator before the deleted block.
  const separator = head.indexOf("\n", head.trimEnd().length);
  return separator < 0 ? null : head.slice(0, separator).replace(/\r$/, "") + tail;
}

function alignedBlocks(source: string, baseline: string, edited: string): string | null {
  const original = blocks(source), before = blocks(baseline), after = blocks(edited);
  if (before.notes.size !== original.notes.size || after.notes.size !== original.notes.size) return null;
  // The editable model collects footnotes after a generated separator.
  const hasSeparator = original.notes.size > 0 && before.body.length === original.body.length + 1;
  for (const projection of [before, after]) {
    if (hasSeparator && projection.body[projection.body.length - 1]?.type === "thematicBreak") projection.body.pop();
  }
  if (before.body.length !== original.body.length) return null;
  if (after.body.length === before.body.length - 1 && after.body.length)
    return removeOneBlock(source, original.body, before.body, after.body);
  if (after.body.length !== original.body.length) return null;

  const patches: Patch[] = [];
  function collect(raw: RootContent, from: RootContent | undefined, to: RootContent | undefined) {
    if (!from || !to || raw.type !== from.type || from.type !== to.type) return false;
    const previous = baseline.slice(from.position?.start.offset, from.position?.end.offset);
    if (previous === edited.slice(to.position?.start.offset, to.position?.end.offset)) return true;
    if (!patchableBlockTypes.has(raw.type)) return false;
    const prose = proseEdits(raw, from, to, edited);
    if (prose) {
      patches.push(...prose);
      return true;
    }
    if (structuralValue(raw) !== structuralValue(from)) return false;
    const patch = replacement(raw, to, edited);
    if (!patch) return false;
    patches.push(patch);
    return true;
  }
  for (const [index, node] of original.body.entries()) {
    if (!collect(node, before.body[index], after.body[index])) return null;
  }
  // Notes may be interleaved with paragraphs or projected in citation order.
  for (const [id, node] of original.notes) {
    if (!collect(node, before.notes.get(id), after.notes.get(id))) return null;
  }
  if (!patches.length) return null;
  const pieces: string[] = [];
  let cursor = 0;
  for (const { start, end, value } of patches.sort((a, b) => a.start - b.start)) {
    if (start < cursor || end < start) return null;
    pieces.push(source.slice(cursor, start), value);
    cursor = end;
  }
  return pieces.join("") + source.slice(cursor);
}

/** Accept only candidates which reproduce the entire edited projection.
 * Unknown boundaries or semantic differences use the application serializer. */
export function patchLocalMarkdownBlock(source: string, baseline: string, edited: string): string | null {
  if (source === baseline || baseline === edited ||
    Math.max(source.length, baseline.length, edited.length) > MAX_LOCAL_MARKDOWN_ROUND_TRIP) return null;
  const candidate = alignedLines(source, baseline, edited) ?? alignedBlocks(source, baseline, edited);
  if (candidate === null || candidate.length > MAX_LOCAL_MARKDOWN_ROUND_TRIP) return null;
  return deltaToMarkdown(writeDocumentSource(candidate, "markdown"), localMarkdownSerialization) === edited
    ? candidate
    : null;
}
