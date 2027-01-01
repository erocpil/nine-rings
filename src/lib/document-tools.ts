import type { Node } from "@tiptap/pm/model";
import { findSearchMatches } from "../extensions/SearchHighlights";
import { isHtmlCommentBlock } from "./html-comment-block";
import { searchPatternError, type SearchOptions } from "./search-matching";

/** Visible block count skips HTML-comment-only rawHtml nodes. */
export function documentVisibleBlockCount(doc: Node): number {
  let count = 0;
  doc.forEach((node) => {
    if (!isHtmlCommentBlock(node)) count += 1;
  });
  return count;
}

export function documentBlockOrdinal(doc: Node, position: number): number {
  if (!doc.childCount) return 0;
  const target = Math.min(
    doc.childCount - 1,
    doc
      .resolve(Math.max(0, Math.min(doc.content.size, position)))
      .index(0),
  );
  let number = 0;
  for (let index = 0; index <= target; index += 1) {
    if (!isHtmlCommentBlock(doc.child(index))) number += 1;
  }
  return number;
}
export function resolveDocumentBlockJump(
  doc: Node,
  value: string,
):
  | { position: number; number: number; error?: never }
  | { error: string; position?: never; number?: never } {
  const number = Number(value.trim());
  const total = documentVisibleBlockCount(doc);
  if (
    !/^\d+$/.test(value.trim()) ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    number > total
  )
    return { error: `请输入 1–${total} 的块号` };
  let position = 0;
  let seen = 0;
  for (let index = 0; index < doc.childCount; index += 1) {
    const node = doc.child(index);
    if (!isHtmlCommentBlock(node)) {
      seen += 1;
      if (seen === number) return { position, number };
    }
    position += node.nodeSize;
  }
  return { error: `请输入 1–${total} 的块号` };
}
export function evaluateDocumentFind(
  doc: Node,
  query: string,
  options: SearchOptions,
  engine: { ready: boolean; error: string },
  preserveWhitespace = false,
) {
  const error = options.regex
    ? engine.error ||
      (!engine.ready
        ? "正在加载 Perl 正则引擎…"
        : searchPatternError(query, options))
    : "";
  if (error) return { matches: [], error };
  try {
    return {
      matches: findSearchMatches(
        doc,
        query,
        preserveWhitespace,
        options.caseSensitive === true,
        options,
      ),
      error: "",
    };
  } catch {
    return { matches: [], error: "正则匹配超出执行限制，请简化表达式。" };
  }
}
