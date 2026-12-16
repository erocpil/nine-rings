import type { PDFPageProxy } from "pdfjs-dist";

export interface InkRange { left: number; right: number }
export interface PdfContentWidth extends InkRange { first: number; last: number }

// Treat faint marks conservatively. Leave a margin around every detected
// pixel and never zoom into a lone page number, dust or an ambiguous sliver.
export function measurePdfInk({ width, height, data }: Pick<ImageData, "width" | "height" | "data">): InkRange | null {
  if (width < 16 || height < 16 || data.length !== width * height * 4) return null;
  let min = width, max = -1, count = 0, rows = 0;
  for (let y = 0, index = 0; y < height; y++) {
    const start = count;
    for (let x = 0; x < width; x++, index += 4) {
      if (data[index + 3] < 32 || Math.min(data[index], data[index + 1], data[index + 2]) > 238) continue;
      count++;
      min = Math.min(min, x);
      max = Math.max(max, x);
    }
    if (count > start) rows++;
  }
  if (count < 32 || rows < 4 || max - min + 1 < width * .12) return null;
  const center = (min + max + 1) / (2 * width);
  const half = Math.max(.18, ((max - min + 1) / 2 + Math.max(4, width * .025)) / width);
  const left = Math.max(0, center - half), right = Math.min(1, center + half);
  return right - left >= .96 || right - left < .28 ? null : { left, right };
}

export function spreadInk(first: InkRange | null, last: InkRange | null, firstWidth: number, lastWidth: number): InkRange | null {
  if (!first || !last || !(firstWidth > 0 && lastWidth > 0)) return null;
  const total = firstWidth + lastWidth;
  return { left: first.left * firstWidth / total, right: (firstWidth + last.right * lastWidth) / total };
}

export async function samplePdfInk(page: PDFPageProxy, rotation: number, signal: AbortSignal) {
  const base = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 });
  const viewport = page.getViewport({ scale: 480 / Math.max(base.width, base.height), rotation: base.rotation });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  signal.throwIfAborted();
  const render = page.render({ viewport, canvasContext: context, background: "#ffffff" });
  const cancel = () => render.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await render.promise;
    signal.throwIfAborted();
    return { width: base.width, ink: measurePdfInk(context.getImageData(0, 0, canvas.width, canvas.height)) };
  } finally {
    signal.removeEventListener("abort", cancel);
    canvas.width = canvas.height = 0;
  }
}
