import type { Page } from "@playwright/test";

interface WorkerState { active: number; stalled: boolean; started: number }

/** Keep the first worker alive after its startup message, before it can parse. */
export async function stallFirstPdfWorker(page: Page) {
  await page.addInitScript(() => {
    const state: WorkerState = { active: 0, stalled: false, started: 0 };
    Object.assign(window, { __pdfWorkerTest: state });
    window.Worker = class extends window.Worker {
      private tracked = false;
      private blocked = false;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes("pdf.worker")) return;
        this.tracked = true;
        state.active++;
        this.blocked = ++state.started === 1;
        if (this.blocked) this.addEventListener("message", () => { state.stalled = true; }, { once: true });
      }
      postMessage(message: unknown, options?: Transferable[] | StructuredSerializeOptions) {
        if (!this.blocked) super.postMessage(message, options as StructuredSerializeOptions);
      }
      terminate() {
        if (this.tracked) state.active--;
        this.tracked = false;
        super.terminate();
      }
    };
  });
  return () => page.evaluate(() => (window as unknown as { __pdfWorkerTest: WorkerState }).__pdfWorkerTest);
}
