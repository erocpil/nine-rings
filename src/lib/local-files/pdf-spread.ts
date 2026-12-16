export type PdfSpread = "none" | "facing" | "cover";

export function pdfSpread(value: unknown): PdfSpread {
  return value === "facing" || value === "cover" ? value : "none";
}

export function pdfSpreadRange(page: number, total: number, spread: PdfSpread) {
  const single = spread === "none" || (spread === "cover" && page === 1);
  const first = single ? page : page - (page - (spread === "cover" ? 2 : 1)) % 2;
  const last = single ? page : Math.min(total, first + 1);
  const previous = first === 1 ? 0 : single ? first - 1 : Math.max(1, first - 2);
  return { first, last, previous, next: last + 1 };
}

interface Size { width: number; height: number }

/** Spreads reserve two columns even for the cover and the last unpaired
 * page. Combining actual viewport sizes also handles rotated mixed paper. */
export function pdfSpreadSize(first: Size, second?: Size) {
  return { width: first.width + (second ?? first).width, height: Math.max(first.height, second?.height ?? 0) };
}
