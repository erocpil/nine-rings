import { PDFDataRangeTransport } from "pdfjs-dist";

/** Range reads also work under WKWebView, where fetching Blob URLs can fail. */
export class PdfBlobRange extends PDFDataRangeTransport {
  private cancelled = false;

  constructor(private readonly blob: Blob, private readonly onError: (cause: unknown) => void) {
    super(blob.size, new Uint8Array());
  }

  requestDataRange(begin: number, end: number) {
    if (this.cancelled) return;
    void this.blob.slice(begin, end).arrayBuffer().then(buffer => {
      if (this.cancelled) return;
      if (buffer.byteLength !== end - begin) throw new Error("PDF 分段读取不完整");
      this.onDataRange(begin, new Uint8Array(buffer));
    }).catch(cause => {
      if (!this.cancelled) this.onError(cause);
    });
  }

  abort() { this.cancelled = true; }
}
