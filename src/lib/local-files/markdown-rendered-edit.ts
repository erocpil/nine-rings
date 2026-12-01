import type { RootContent } from "mdast";
import { writeDocumentSource } from "../document-source";
import { markdownAST } from "../gfm-parser";
import { deltaToMarkdown } from "../markdown-serializer";

export const MAX_LOCAL_MARKDOWN_ROUND_TRIP = 128 * 1024;
export const localMarkdownSerialization = { preserveTableWidths: true };

const structuralValue = (node: RootContent) => JSON.stringify(node, (key, value: unknown) =>
  key === "position" ? undefined : value);

/** Preserve the original separators and other blocks for a verified isolated
 * paragraph/heading edit. The application serializer remains the fallback. */
export function patchLocalMarkdownBlock(source: string, baseline: string, edited: string): string | null {
  if (source === baseline || Math.max(source.length, baseline.length, edited.length) > MAX_LOCAL_MARKDOWN_ROUND_TRIP) return null;
  const original = markdownAST(source).children;
  const before = markdownAST(baseline).children;
  const after = markdownAST(edited).children;
  if (original.length !== before.length || before.length !== after.length) return null;

  let changed = -1;
  for (let index = 0; index < before.length; index++) {
    if (original[index].type !== before[index].type || before[index].type !== after[index].type) return null;
    if (structuralValue(before[index]) === structuralValue(after[index])) continue;
    if (changed >= 0) return null;
    changed = index;
  }
  if (changed < 0) return null;
  const originalNode = original[changed], changedNode = after[changed];
  if ((originalNode.type !== "paragraph" && originalNode.type !== "heading") ||
    structuralValue(originalNode) !== structuralValue(before[changed])) return null;

  const from = originalNode.position?.start.offset, to = originalNode.position?.end.offset;
  const nextFrom = changedNode.position?.start.offset, nextTo = changedNode.position?.end.offset;
  if (from === undefined || to === undefined || nextFrom === undefined || nextTo === undefined) return null;
  const candidate = source.slice(0, from) + edited.slice(nextFrom, nextTo) + source.slice(to);
  return deltaToMarkdown(writeDocumentSource(candidate, "markdown"), localMarkdownSerialization) === edited
    ? candidate
    : null;
}
