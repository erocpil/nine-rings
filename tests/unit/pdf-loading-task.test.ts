import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openReaderPdf } from "../../src/lib/pdf-loading-task";

const pdf = vi.hoisted(() => ({
  getDocument: vi.fn(),
  fromPort: vi.fn(),
}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  PDFWorker: { fromPort: pdf.fromPort },
  getDocument: pdf.getDocument,
}));

class ManagedPort {
  onmessage: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  terminate = vi.fn();
}

const password = vi.fn();
const payload = new Uint8Array([1, 2, 3]);
const doc = { numPages: 2 };
let port: ManagedPort;
let adapter: { destroy: ReturnType<typeof vi.fn> };
let task: {
  destroy: ReturnType<typeof vi.fn>;
  promise: Promise<typeof doc>;
  onPassword?: typeof password;
};
beforeEach(() => {
  vi.stubGlobal("location", new URL("https://example.test/view"));
  port = new ManagedPort();
  vi.stubGlobal("Worker", function StubWorker() {
    return port;
  });
  adapter = { destroy: vi.fn() };
  task = { destroy: vi.fn(async () => {}), promise: Promise.resolve(doc) };
  pdf.getDocument.mockReturnValue(task);
  pdf.fromPort.mockReturnValue(adapter);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("stops a worker before startup without transferring the input", async () => {
  const load = openReaderPdf({ data: payload }, password);
  const lateMessage = port.onmessage!;
  expect(pdf.getDocument).not.toHaveBeenCalled();
  const cleanup = load.destroy();
  expect(load.destroy()).toBe(cleanup);
  await cleanup;
  await expect(load.promise).rejects.toThrow("已取消");
  lateMessage();
  expect(pdf.getDocument).not.toHaveBeenCalled();
  expect(port.terminate).toHaveBeenCalledOnce();
});

it("forwards password and font settings and releases a loaded worker once", async () => {
  const load = openReaderPdf({ data: payload }, password);
  port.onmessage!();
  await expect(load.promise).resolves.toBe(doc);
  expect(task.onPassword).toBe(password);
  expect(pdf.fromPort).toHaveBeenCalledWith({ port });
  expect(pdf.getDocument).toHaveBeenCalledWith({
    data: payload,
    worker: adapter,
    isEvalSupported: false,
    cMapPacked: true,
    cMapUrl: "https://example.test/pdfjs-cmaps/",
  });
  await Promise.all([load.destroy(), load.destroy()]);
  expect(task.destroy).toHaveBeenCalledOnce();
  expect(adapter.destroy).toHaveBeenCalledOnce();
  expect(port.terminate).toHaveBeenCalledOnce();
});

it("reports a failed load and cleans up even when PDF.js teardown rejects", async () => {
  task.destroy.mockRejectedValue(new Error("teardown failed"));
  task.promise = Promise.reject(new Error("invalid PDF"));
  const load = openReaderPdf({ data: payload }, password);
  port.onmessage!();
  await expect(load.promise).rejects.toThrow("invalid PDF");
  await expect(load.destroy()).rejects.toThrow("teardown failed");
  expect(port.terminate).toHaveBeenCalledOnce();
  expect(adapter.destroy).toHaveBeenCalledOnce();
});

it("terminates the owned port if creating the PDF adapter throws", async () => {
  pdf.fromPort.mockImplementationOnce(() => {
    throw new Error("bad port");
  });
  const load = openReaderPdf({ data: payload }, password);
  port.onmessage!();
  await expect(load.promise).rejects.toThrow("bad port");
  await load.destroy();
  expect(port.terminate).toHaveBeenCalledOnce();
  expect(pdf.getDocument).not.toHaveBeenCalled();
});

it.each(["constructor", "script"])(
  "preserves the original input on %s failure",
  async (failure) => {
    if (failure === "constructor") vi.stubGlobal("Worker", undefined);
    const load = openReaderPdf({ data: payload }, password);
    if (failure === "script") {
      port.onerror!(new Event("error"));
      expect(port.terminate).toHaveBeenCalledOnce();
    }
    await expect(load.promise).resolves.toBe(doc);
    expect(pdf.fromPort).not.toHaveBeenCalled();
    expect(pdf.getDocument).toHaveBeenCalledOnce();
    expect(pdf.getDocument.mock.calls[0][0].data).toBe(payload);
    await load.destroy();
    expect(task.destroy).toHaveBeenCalledOnce();
  },
);
