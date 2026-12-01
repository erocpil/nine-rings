import type { RootContent } from "mdast";
import { writeDocumentSource } from "../document-source";
import { markdownAST } from "../gfm-parser";
import { deltaToMarkdown } from "../markdown-serializer";

export const MAX_LOCAL_MARKDOWN_ROUND_TRIP = 128 * 1024;
export const localMarkdownSerialization = { preserveTableWidths: true };

const structuralValue = (node: RootContent) => JSON.stringify(node, (key, value: unknown) =>
  key === "position" ? undefined : value);

export type LocalMarkdownRoundTrip = "exact" | "format" | "source-structure";

export function localMarkdownRoundTrip(source: string, serialized: string): LocalMarkdownRoundTrip {
  if (source.trimEnd() === serialized) return "exact";
  if (!source.includes("]:") && !serialized.includes("]:")) return "format";
  // Reference definitions can be expanded into links or omitted entirely.
  // Duplicate footnote definitions can collapse into one editable footnote.
  const sourceOnlyBlocks = (text: string) => markdownAST(text).children.flatMap(node =>
    node.type === "definition" ? [structuralValue(node)] :
      node.type === "footnoteDefinition" ? [`footnote:${node.identifier}`] : [],
  ).sort();
  return JSON.stringify(sourceOnlyBlocks(source)) === JSON.stringify(sourceOnlyBlocks(serialized))
    ? "format"
    : "source-structure";
}

const patchableBlockTypes = new Set<RootContent["type"]>([
  "paragraph", "heading", "list", "table", "footnoteDefinition",
]);

function withoutGeneratedFootnoteDivider(
  original: RootContent[], before: RootContent[], after: RootContent[],
) {
  const bodyEnd = (blocks: RootContent[]) => blocks.findIndex(node => node.type === "footnoteDefinition") - 1;
  const originalBody = original.filter(node => node.type !== "footnoteDefinition");
  if (originalBody.length === original.length || originalBody[originalBody.length - 1]?.type === "thematicBreak") return;
  const beforeDivider = bodyEnd(before), afterDivider = bodyEnd(after);
  if (before[beforeDivider]?.type !== "thematicBreak" || after[afterDivider]?.type !== "thematicBreak") return;
  // The editable model adds a divider before the collected footnotes.
  before.splice(beforeDivider, 1);
  after.splice(afterDivider, 1);
}

/** Preserve original separators and untouched blocks for a verified single
 * block edit. The application serializer remains the fallback. */
export function patchLocalMarkdownBlock(source: string, baseline: string, edited: string): string | null {
  if (source === baseline || Math.max(source.length, baseline.length, edited.length) > MAX_LOCAL_MARKDOWN_ROUND_TRIP) return null;
  const original = markdownAST(source).children;
  const before = markdownAST(baseline).children;
  const after = markdownAST(edited).children;
  // The serializer typically expands references and omits their definitions.
  // Keep original definitions in the source and align only projected blocks.
  const aligned = before.some(node => node.type === "definition") || after.some(node => node.type === "definition")
    ? original
    : original.filter(node => node.type !== "definition");
  withoutGeneratedFootnoteDivider(aligned, before, after);
  if (aligned.length !== before.length || before.length !== after.length) return null;

  let changed = -1;
  for (let index = 0; index < before.length; index++) {
    if (aligned[index].type !== before[index].type || before[index].type !== after[index].type) return null;
    if (structuralValue(before[index]) === structuralValue(after[index])) continue;
    if (changed >= 0) return null;
    changed = index;
  }
  if (changed < 0) return null;
  const originalNode = aligned[changed], changedNode = after[changed];
  if (!patchableBlockTypes.has(originalNode.type) ||
    structuralValue(originalNode) !== structuralValue(before[changed])) return null;

  const from = originalNode.position?.start.offset, to = originalNode.position?.end.offset;
  const nextFrom = changedNode.position?.start.offset, nextTo = changedNode.position?.end.offset;
  if (from === undefined || to === undefined || nextFrom === undefined || nextTo === undefined) return null;
  const candidate = source.slice(0, from) + edited.slice(nextFrom, nextTo) + source.slice(to);
  return deltaToMarkdown(writeDocumentSource(candidate, "markdown"), localMarkdownSerialization) === edited
    ? candidate
    : null;
}
