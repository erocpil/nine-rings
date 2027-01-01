/** Pure HTML comment sources stay in the document for round-trip, but must not
 * occupy reading/editor block numbers or estimated layout height. */
export function isHtmlCommentSource(source: string): boolean {
  return /^<!--[\s\S]*-->$/.test(source.trim());
}

export function isHtmlCommentBlock(node: {
  type: { name: string };
  attrs?: Record<string, unknown> | null;
}): boolean {
  return (
    (node.type.name === "rawHtml" || node.type.name === "rawHtmlInline") &&
    isHtmlCommentSource(String(node.attrs?.source ?? ""))
  );
}
