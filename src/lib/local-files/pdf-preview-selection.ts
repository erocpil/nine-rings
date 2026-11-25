import { normalizeUnicode, type PDFPageProxy } from "pdfjs-dist";
import type { TextContent } from "pdfjs-dist/types/src/display/api";

// PDF.js replaces the presentation role with aria-owns for runs near links.
const textRun = "span[dir]";
export const pdfPreviewTextRuns = (layer: Element) => layer.querySelectorAll<HTMLElement>(textRun);

/** TextLayer measures fallback fonts as regular text. Use matching variants
 * for bold/italic PDF runs, while retaining the width PDF.js extracted. */
export function alignPdfTextVariants(
  page: PDFPageProxy,
  content: TextContent,
  layer: Element,
) {
  const spans = pdfPreviewTextRuns(layer);
  const items = content.items.filter((item) => "str" in item && item.str);
  if (items.length !== spans.length) return;
  const context = layer.ownerDocument.createElement("canvas").getContext("2d");
  if (!context) return;
  items.forEach((item, index) => {
    if (
      !("str" in item) ||
      item.dir !== "ltr" ||
      !item.width ||
      item.str.length < 2 ||
      item.transform[0] <= 0 ||
      item.transform[1] ||
      item.transform[2]
    )
      return;
    const span = spans[index];
    if (span.textContent !== item.str || !page.commonObjs.has(item.fontName))
      return;
    const font = page.commonObjs.get(item.fontName) as {
      bold?: boolean;
      black?: boolean;
      italic?: boolean;
      name?: string;
    };
    const name = (font?.name ?? "").replace(/^[A-Z]{6}\+/, "");
    // TeX Type 1 fonts often identify weight and slant only in the font name.
    const bold = font?.bold || /bold|demi|^(?:cm|sf|lm)bx/i.test(name);
    const black = font?.black || /black|heavy/i.test(name);
    const italic =
      font?.italic ||
      /italic|oblique|slanted|^(?:cm|sf|lm)(?:bx)?(?:ti|sl)\d/i.test(name);
    if (!bold && !black && !italic) return;
    const weight = black ? "900" : bold ? "700" : "400";
    const style = italic ? "italic" : "normal";
    context.font = `${style} ${weight} ${Math.abs(item.transform[3])}px ${span.style.fontFamily}`;
    const measured = context.measureText(item.str).width;
    if (!measured) return;
    span.style.fontWeight = weight;
    span.style.fontStyle = style;
    // Preserve PDF.js's rotation and browser minimum-font-size compensation.
    const transform = span.style.transform.replace(/scaleX\([^)]*\)\s*/, "");
    span.style.transform =
      `scaleX(${item.width / measured}) ${transform}`.trim();
  });
}

/** Copy the selected portions of PDF runs in text-layer order. Browsers may
 * infer extra newlines from positioned spans or drop the layer's explicit br. */
export function bindPdfPreviewCopy(root: HTMLElement) {
  const doc = root.ownerDocument;
  const copy = (event: ClipboardEvent) => {
    const selection = doc.getSelection();
    if (
      !event.clipboardData ||
      !selection ||
      selection.isCollapsed ||
      !root.contains(selection.anchorNode) ||
      !root.contains(selection.focusNode)
    )
      return;
    const sections: string[] = [];
    for (const layer of root.querySelectorAll(".textLayer")) {
      if (!layer.getClientRects().length) continue;
      for (let index = 0; index < selection.rangeCount; index++) {
        const range = selection.getRangeAt(index);
        if (!range.intersectsNode(layer)) continue;
        let text = "";
        for (const run of layer.querySelectorAll(`${textRun}, br[role="presentation"]`)) {
          if (!range.intersectsNode(run)) continue;
          if (run.tagName === "BR") {
            text += "\n";
            continue;
          }
          const offset = (node: Node, position: number) => {
            const prefix = doc.createRange();
            prefix.setStart(run, 0);
            prefix.setEnd(node, position);
            return prefix.toString().length;
          };
          const from = run.contains(range.startContainer)
            ? offset(range.startContainer, range.startOffset)
            : 0;
          const to = run.contains(range.endContainer)
            ? offset(range.endContainer, range.endOffset)
            : undefined;
          text += run.textContent?.slice(from, to) ?? "";
        }
        if (text) sections.push(text);
      }
    }
    if (!sections.length) return;
    const text = sections.reduce(
      (previous, section) =>
        previous + (previous && !previous.endsWith("\n") ? "\n" : "") + section,
      "",
    );
    event.clipboardData.setData(
      "text/plain",
      normalizeUnicode(text).replaceAll("\0", ""),
    );
    event.preventDefault();
    event.stopPropagation();
  };
  doc.addEventListener("copy", copy, true);
  return () => doc.removeEventListener("copy", copy, true);
}
