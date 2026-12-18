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

// Align unchanged blocks in both directions. A different earliest/latest
// match means the edit could refer to multiple raw spellings of the same block.
function uniqueMatches(wanted: string[], keys: string[]): number[] | null {
  const matches: number[] = [];
  let cursor = 0;
  for (const key of wanted) {
    const index = keys.indexOf(key, cursor);
    if (index < 0) return null;
    matches.push(index);
    cursor = index + 1;
  }
  cursor = keys.length;
  for (let i = wanted.length - 1; i >= 0; i--) {
    cursor = keys.lastIndexOf(wanted[i], cursor - 1);
    if (cursor !== matches[i]) return null;
  }
  return matches;
}

// A single paragraph or heading can be extended or shortened next to
// inserted/deleted blocks. Only pair it when a prefix or suffix survives in
// exactly one candidate. Lists and containers have different ownership rules.
function retainedProse(single: RootContent, key: string, candidates: RootContent[], keys: string[], start: number, end: number) {
  if (single.type !== "paragraph" && single.type !== "heading") return null;
  const text = (value: string) => single.type === "heading" ? value.replace(/^#{1,6} /, "") : value;
  const original = text(key);
  if (!original) return null;
  let match: number | null = null;
  for (let i = start; i < end; i++) {
    const node = candidates[i];
    if (node.type !== single.type || (node.type === "heading" && single.type === "heading" && node.depth !== single.depth)) continue;
    const candidate = text(keys[i]);
    if (!candidate || !(original.startsWith(candidate) || original.endsWith(candidate) ||
      candidate.startsWith(original) || candidate.endsWith(original))) continue;
    if (match !== null) return null;
    match = i;
  }
  return match;
}

// Align the shared subsequence in both directions. A repeated block can
// still be located when another unchanged block separates its occurrences.
function mixedPairs(before: RootContent[], after: RootContent[], oldKeys: string[], newKeys: string[]) {
  const oldSet = new Set(oldKeys), newSet = new Set(newKeys);
  const left = oldKeys.filter(key => newSet.has(key)), right = newKeys.filter(key => oldSet.has(key));
  const shared = left.length < right.length ? left : right;
  const oldAnchors = uniqueMatches(shared, oldKeys), newAnchors = uniqueMatches(shared, newKeys);
  if (!oldAnchors || !newAnchors) return null;
  const from: number[] = [], to: number[] = [];
  let i = 0, j = 0;
  for (let n = 0; n <= shared.length; n++) {
    const a = oldAnchors[n] ?? oldKeys.length, b = newAnchors[n] ?? newKeys.length;
    if (a - i === b - j) {
      while (i < a) { from.push(i++); to.push(j++); }
    } else if (i < a && j < b) {
      if (a - i > 1 && b - j > 1) return null;
      const oldMatch = a - i === 1 ? i : retainedProse(after[j], newKeys[j], before, oldKeys, i, a);
      const newMatch = b - j === 1 ? j : retainedProse(before[i], oldKeys[i], after, newKeys, j, b);
      if (oldMatch === null || newMatch === null) return null;
      from.push(oldMatch);
      to.push(newMatch);
    }
    if (n === shared.length) break;
    from.push(a);
    to.push(b);
    i = a + 1;
    j = b + 1;
  }
  return { from, to };
}

function lineStart(source: string, node: RootContent) {
  const offset = node.position?.start.offset;
  if (offset === undefined) return null;
  const start = source.lastIndexOf("\n", offset - 1) + 1;
  return source.slice(start, offset).trim() ? null : start;
}

function removeBlocks(source: string, raw: RootContent[], before: RootContent[], matches: number[]) {
  const patches: Patch[] = [];
  const lastContent = source.trimEnd().length;
  let kept = 0;
  for (const [i, node] of raw.entries()) {
    if (matches[kept] === i) { kept++; continue; }
    if (node.type !== before[i].type || !patchableBlockTypes.has(node.type)) return null;
    let start = lineStart(source, node);
    let end = node.position?.end.offset;
    if (start === null || end === undefined) return null;
    // Merge only touching ranges. Definitions between them stay in place.
    const previous = patches[patches.length - 1];
    if (previous?.end === start) {
      start = previous.start;
      patches.pop();
    }
    if (end < lastContent) {
      end += /^(?:[ \t]*\r?\n)+/.exec(source.slice(end))?.[0].length ?? 0;
    } else {
      // Retain the original trailing newlines and preceding hard-break spaces.
      const head = source.slice(0, start);
      const separator = head.indexOf("\n", head.trimEnd().length);
      if (separator < 0) return null;
      start = head[separator - 1] === "\r" ? separator - 1 : separator;
    }
    patches.push({ start, end, value: "" });
  }
  return patches;
}

function insertBlocks(source: string, raw: RootContent[], matches: number[], count: number, read: (start: number, end: number) => string | null) {
  if (!raw.length) return null;
  const patches: Patch[] = [];
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const separator = newline + newline;
  let next = 0;
  for (const [i, index] of [...matches, count].entries()) {
    if (index > next) {
      const text = read(next, index);
      if (text === null) return null;
      const added = text.replace(/\r?\n/g, newline);
      // Append before trailing definitions and EOF whitespace. Otherwise
      // insert at the next block's line start so its indentation survives.
      const append = i === raw.length;
      const at = append ? raw[i - 1].position?.end.offset : lineStart(source, raw[i]);
      if (at == null) return null;
      patches.push({ start: at, end: at, value: append ? separator + added : added + separator });
    }
    next = index + 1;
  }
  return patches;
}

// For pure insertions/deletions of single-line prose, the serializer already
// gives us block boundaries. Use the source AST for offsets and still verify
// the entire candidate. Complex structures take the full alignment path.
function simpleStructure(source: string, raw: RootContent[], baseline: string, edited: string) {
  if (!raw.length || raw.some(node => (node.type !== "paragraph" && node.type !== "heading") ||
    node.position?.start.line !== node.position?.end.line)) return null;
  const before = baseline.split("\n\n"), after = edited.split("\n\n");
  if (before.length !== raw.length || before.length === after.length) return null;
  const simple = (line: string) => /^(?:#{1,6} )?[\p{L}\p{N}]/u.test(line) && !line.includes("\n");
  if (!before.every(simple) || !after.every(simple) ||
    raw.some((node, i) => (node.type === "heading") !== before[i].startsWith("#"))) return null;
  const inserting = before.length < after.length;
  const matches = inserting ? uniqueMatches(before, after) : uniqueMatches(after, before);
  if (!matches) return null;
  const patches = inserting
    ? insertBlocks(source, raw, matches, after.length, (start, end) => after.slice(start, end).join("\n\n"))
    : removeBlocks(source, raw, raw, matches);
  return patches && applyPatches(source, patches);
}

function alignedBlocks(source: string, baseline: string, edited: string): string | null {
  const original = blocks(source);
  if (!original.notes.size) {
    const simple = simpleStructure(source, original.body, baseline, edited);
    if (simple !== null) return simple;
  }
  const before = blocks(baseline), after = blocks(edited);
  if (before.notes.size !== original.notes.size || after.notes.size !== original.notes.size) return null;
  // The serializer separates adjacent quotes or lists with an empty comment.
  // Ignore only synthetic separators when mapping back to source offsets.
  if (!source.includes("<!---->")) {
    for (const projection of [before, after]) {
      projection.body = projection.body.filter((node, i, nodes) => {
        if (node.type !== "html" || node.value !== "<!---->") return true;
        const type = nodes[i - 1]?.type;
        return (type !== "blockquote" && type !== "list") || nodes[i + 1]?.type !== type;
      });
    }
  }
  // The editable model collects footnotes after a generated separator.
  const hasSeparator = original.notes.size > 0 && before.body.length === original.body.length + 1;
  for (const projection of [before, after]) {
    if (hasSeparator && projection.body[projection.body.length - 1]?.type === "thematicBreak") projection.body.pop();
  }
  if (before.body.length !== original.body.length) return null;
  const patches: Patch[] = [];
  const oldIndices = before.body.map((_, i) => i), newIndices = after.body.map((_, i) => i);
  // Both keys come from the canonical serializer. Comparing its slices
  // avoids serializing each subtree again just to find stable boundaries.
  const oldKeys = before.body.map(node => baseline.slice(node.position?.start.offset, node.position?.end.offset));
  const newKeys = after.body.map(node => edited.slice(node.position?.start.offset, node.position?.end.offset));
  const removed = newKeys.length < oldKeys.length && uniqueMatches(newKeys, oldKeys);
  const inserted = newKeys.length > oldKeys.length && uniqueMatches(oldKeys, newKeys);
  const pairs = removed ? { from: removed, to: newIndices }
    : inserted ? { from: oldIndices, to: inserted }
    : mixedPairs(before.body, after.body, oldKeys, newKeys);
  // Preserve the existing positional path for equal-size edits to repeated blocks.
  if (!pairs && oldIndices.length !== newIndices.length) return null;
  const { from: kept, to: targets } = pairs ?? { from: oldIndices, to: newIndices };
  if (kept.length < oldIndices.length) {
    const deleted = removeBlocks(source, original.body, before.body, kept);
    if (!deleted) return null;
    patches.push(...deleted);
  }
  if (targets.length < newIndices.length) {
    const added = insertBlocks(source, kept.map(i => original.body[i]), targets, after.body.length, (first, limit) => {
      const start = after.body[first].position?.start.offset, end = after.body[limit - 1].position?.end.offset;
      if (start === undefined || end === undefined ||
        after.body.slice(first, limit).some(node => !patchableBlockTypes.has(node.type))) return null;
      return edited.slice(start, end);
    });
    if (!added) return null;
    patches.push(...added);
  }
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
  for (const [index, sourceIndex] of kept.entries()) {
    if (!collect(original.body[sourceIndex], before.body[sourceIndex], after.body[targets[index]])) return null;
  }
  // Notes may be interleaved with paragraphs or projected in citation order.
  for (const [id, node] of original.notes) {
    if (!collect(node, before.notes.get(id), after.notes.get(id))) return null;
  }
  return applyPatches(source, patches);
}

function applyPatches(source: string, patches: Patch[]) {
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

// An empty editor paragraph adds two newlines between blocks. Markdown
// parsing collapses this gap, so track it separately from the visible text.
// Never normalize whitespace inside a fenced block or another node.
function emptyParagraphs(text: string) {
  if (!text.includes("\n\n\n\n")) return null;
  const { body } = blocks(text);
  const gaps: { index: number; extra: number }[] = [];
  const patches: Patch[] = [];
  for (let i = 1; i < body.length; i++) {
    const start = body[i - 1].position?.end.offset, end = body[i].position?.start.offset;
    if (start === undefined || end === undefined || end - start < 4 ||
      !/^(?:\n\n)+$/.test(text.slice(start, end))) continue;
    gaps.push({ index: i, extra: end - start - 2 });
    patches.push({ start: start + 2, end, value: "" });
  }
  if (!gaps.length) return null;
  return {
    text: applyPatches(text, patches)!,
    adjust(source: string, remove: boolean) {
      const raw = blocks(source).body;
      if (raw.length !== body.length) return null;
      const newline = source.includes("\r\n") ? "\r\n" : "\n";
      const changes: Patch[] = [];
      for (const { index, extra } of gaps) {
        const end = lineStart(source, raw[index]);
        if (end === null) return null;
        const value = newline.repeat(extra);
        const start = remove ? end - value.length : end;
        if (remove && (start < 0 || source.slice(start, end) !== value)) return null;
        changes.push({ start, end, value: remove ? "" : value });
      }
      return applyPatches(source, changes);
    },
  };
}

/** Accept only candidates which reproduce the entire edited projection.
 * Unknown boundaries or semantic differences use the application serializer. */
export function patchLocalMarkdownBlock(source: string, baseline: string, edited: string): string | null {
  if (source === baseline || baseline === edited ||
    Math.max(source.length, baseline.length, edited.length) > MAX_LOCAL_MARKDOWN_ROUND_TRIP) return null;
  const oldGaps = emptyParagraphs(baseline), newGaps = emptyParagraphs(edited);
  const raw = oldGaps ? oldGaps.adjust(source, true) : source;
  if (raw === null) return null;
  const before = oldGaps?.text ?? baseline, after = newGaps?.text ?? edited;
  let candidate = before === after ? raw :
    alignedLines(raw, before, after) ?? alignedBlocks(raw, before, after);
  if (candidate !== null && newGaps) candidate = newGaps.adjust(candidate, false);
  if (candidate === null || candidate.length > MAX_LOCAL_MARKDOWN_ROUND_TRIP) return null;
  return deltaToMarkdown(writeDocumentSource(candidate, "markdown"), localMarkdownSerialization) === after
    ? candidate
    : null;
}
