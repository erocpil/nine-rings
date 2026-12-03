import { browserDateText, type BrowserDisplay } from "../lib/local-files/browser-display";
import { useLayoutEffect, useState, type RefObject } from "react";
import type { FileNode, LocalFileFingerprint } from "../lib/local-files/file-model";

export const browserModifiedText = browserDateText;
/** Measure every loaded date, not only virtual rows, so scrolling cannot resize columns. */
export function useBrowserModifiedWidth(list: RefObject<HTMLDivElement>, nodes: readonly FileNode[], metadata: Record<string, LocalFileFingerprint>, display?: BrowserDisplay) {
  const [width, setWidth] = useState(145);
  useLayoutEffect(() => {
    let live = true;
    const measure = () => {
      if (display?.modified === false) return;
      const host = list.current?.closest(".file-browser-pane");
      const modified = '> [data-browser-column="modified"]';
      // Browser snapshots may have no date for directories. Prefer a file as
      // the reference so the measured DOM text contains the actual date glyphs.
      const cell = host?.querySelector<HTMLElement>(`.file-browser-row[data-directory="false"] ${modified}`)
        ?? host?.querySelector<HTMLElement>(`.file-browser-row ${modified}`);
      const header = host?.querySelector<HTMLElement>(".file-browser-column:last-child > button");
      const context = document.createElement("canvas").getContext("2d");
      if (!host || !header || !context) return;
      const textWidth = (texts: Iterable<string>, element: Element, fallback: string) => {
        const style = getComputedStyle(element); context.font = style.font || fallback;
        const spacing = Number.parseFloat(style.letterSpacing) || 0;
        let maximum = 0;
        for (const text of texts) maximum = Math.max(maximum, context.measureText(text).width + spacing * Math.max(0, text.length - 1));
        return maximum;
      };
      let maximum = textWidth(["修改时间 ↑", "修改时间 ↓"], header, "12px sans-serif");
      if (cell) {
        maximum = Math.max(maximum, textWidth(new Set(nodes.map(node => browserDateText(metadata[node.id]?.modifiedMs ?? node.modifiedMs, display?.dateFormat))), cell, "11px sans-serif"));
        const sample = document.createRange();
        sample.selectNodeContents(cell);
        maximum = Math.max(maximum, sample.getBoundingClientRect().width);
      }
      if (live) setWidth(Math.ceil(maximum) + 8); // Room for the resize handle and glyph rounding.
    };
    measure();
    void document.fonts.ready.then(() => { if (live) measure(); });
    document.fonts.addEventListener("loadingdone", measure);
    return () => { live = false; document.fonts.removeEventListener("loadingdone", measure); };
  }, [list, nodes, metadata, display?.dateFormat, display?.fontFamily, display?.fontSize, display?.modified]);
  return width;
}
