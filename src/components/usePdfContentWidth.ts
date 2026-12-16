import { useEffect, useMemo, useReducer } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { samplePdfInk, spreadInk, type PdfContentWidth } from "../lib/local-files/pdf-content-width";
import { pdfSpreadRange, type PdfSpread } from "../lib/local-files/pdf-spread";

/** undefined means waiting for this page. null means ordinary fit-width. */
export function usePdfContentWidth(doc: PDFDocumentProxy | null, enabled: boolean, page: number, rotation: number, spread: PdfSpread) {
  const { first, last } = pdfSpreadRange(page, doc?.numPages ?? 1, spread);
  const key = [rotation, first, last].join("/");
  const cache = useMemo(() => doc && new Map<string, PdfContentWidth | null>(), [doc]);
  const [, refresh] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (!doc || !enabled || !cache || cache.has(key)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const sample = async (number: number) => {
      const paper = await doc.getPage(number);
      signal.throwIfAborted();
      return samplePdfInk(paper, rotation, signal);
    };
    const measure = async () => {
      const left = await sample(first);
      if (!left?.ink) return null;
      if (first === last) return { first, last, ...left.ink };
      const right = await sample(last);
      const ink = right && spreadInk(left.ink, right.ink, left.width, right.width);
      return ink && { first, last, ...ink };
    };
    // Avoid rasterizing every intermediate page during a fast scroll.
    const timer = setTimeout(() => {
      void measure().catch(() => null).then(bounds => {
        if (signal.aborted) return;
        if (cache.size >= 32) cache.delete(cache.keys().next().value!);
        cache.set(key, bounds);
        refresh();
      });
    }, 90);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [doc, enabled, key, first, last, rotation, cache]);
  return enabled && cache ? cache.get(key) : null;
}
