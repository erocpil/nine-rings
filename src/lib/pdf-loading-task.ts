import {
  getDocument, GlobalWorkerOptions, PDFWorker,
  type PDFDocumentLoadingTask, type PDFDocumentProxy,
} from "pdfjs-dist";
import type { DocumentInitParameters } from "pdfjs-dist/types/src/display/api";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

type ReaderSource = Pick<DocumentInitParameters, "data" | "range" | "rangeChunkSize" | "disableStream" | "disableAutoFetch">;
export interface PdfLoadingTask {
  promise: Promise<PDFDocumentProxy>;
  destroy(): Promise<void>;
}

/**
 * PDF.js 4.8 does not own the native thread until its handshake finishes.
 * Hold the port from construction so cancelling during startup releases it.
 */
export function openReaderPdf(
  source: ReaderSource,
  onPassword: (update: (password: string) => void, reason: number) => void,
): PdfLoadingTask {
  let port: Worker | undefined;
  let worker: PDFWorker | undefined;
  let task: PDFDocumentLoadingTask | undefined;
  let cleanup: Promise<void> | undefined;
  let cancel!: (reason: Error) => void;

  const promise = new Promise<PDFDocumentProxy>((resolve, reject) => {
    cancel = reject;
    function start() {
      if (cleanup) return;
      try {
        if (port) {
          port.onmessage = port.onerror = null;
          worker = PDFWorker.fromPort({ port });
        }
        task = getDocument({
          ...source, worker,
          cMapUrl: new URL(`${import.meta.env.BASE_URL}pdfjs-cmaps/`, location.href).href,
          cMapPacked: true,
          isEvalSupported: false,
        });
        task.onPassword = onPassword;
        task.promise.then(resolve, reject);
      } catch (error) {
        reject(error);
      }
    }

    try {
      port = new Worker(workerUrl, { type: "module" });
    } catch {
      // Embedded WebViews without module workers can use PDF.js's own fallback.
      start();
      return;
    }
    // Wait for the worker's ready message before transferring the only copy
    // of the input. A script load failure can then still use the fallback.
    port.onmessage = start;
    port.onerror = (event) => {
      event.preventDefault();
      port?.terminate();
      port = undefined;
      start();
    };
  });

  async function release() {
    cancel(new Error("已取消打开 PDF。"));
    try {
      await task?.destroy();
    } finally {
      if (port) {
        port.onmessage = port.onerror = null;
        port.terminate();
      }
      worker?.destroy();
    }
  }
  const destroy = () => cleanup ??= release();
  // Failed loads may leave the preview mounted to show an error.
  void promise.catch(() => destroy().catch(() => {}));
  return { promise, destroy };
}
