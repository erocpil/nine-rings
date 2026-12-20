import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  installWorkbenchClose,
  registerCloseRequest,
  waitForCloseRequest,
  type WorkbenchCloseRef,
  type WorkbenchCloseTransport,
} from "../../src/apps/cross/native-lifecycle";
import { exportLocalSource } from "../../src/lib/local-files/source-download";
function fixture() {
  let event = () => {};
  const unlisten = vi.fn();
  const transport: WorkbenchCloseTransport = {
    listen: vi.fn(async (callback) => {
      event = callback;
      return unlisten;
    }),
    ready: vi.fn(async () => {}),
    confirm: vi.fn(async () => {}),
  };
  const error = vi.fn(),
    request = vi.fn<(confirm: () => void) => void>();
  return { transport, unlisten, request, error, event: () => event() };
}
it("subscribes before ready; native close waits for editor confirmation and supports cancellation", async () => {
  const f = fixture();
  const dispose = await installWorkbenchClose(f.request, f.error, f.transport);
  expect(
    vi.mocked(f.transport.listen).mock.invocationCallOrder[0],
  ).toBeLessThan(vi.mocked(f.transport.ready).mock.invocationCallOrder[0]);
  f.event();
  expect(f.request).toHaveBeenCalledOnce();
  expect(f.transport.confirm).not.toHaveBeenCalled();
  // The editor cancels the first request, then confirms the next request.
  f.event();
  f.request.mock.calls[1][0]();
  expect(f.transport.confirm).toHaveBeenCalledOnce();
  dispose();
  f.event();
  f.request.mock.calls[0][0]();
  expect(f.unlisten).toHaveBeenCalledOnce();
  expect(f.transport.confirm).toHaveBeenCalledOnce();
  expect(f.request).toHaveBeenCalledTimes(2);
});
it("failed ready removes listener and cannot confirm late requests", async () => {
  const f = fixture();
  vi.mocked(f.transport.ready).mockRejectedValue(new Error("not ready"));
  await expect(
    installWorkbenchClose(f.request, f.error, f.transport),
  ).rejects.toThrow("not ready");
  expect(f.unlisten).toHaveBeenCalledOnce();
  f.event();
  expect(f.request).not.toHaveBeenCalled();
});
it("failed native confirmation is visible and can be retried", async () => {
  const f = fixture();
  vi.mocked(f.transport.confirm).mockRejectedValueOnce(new Error("IPC failed"));
  await installWorkbenchClose(f.request, f.error, f.transport);
  f.event();
  f.request.mock.calls[0][0]();
  await vi.waitFor(() =>
    expect(f.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: "IPC failed" }),
    ),
  );
  f.event();
  f.request.mock.calls[1][0]();
  expect(f.transport.confirm).toHaveBeenCalledTimes(2);
});
it("native copy success, cancellation and failure do not fall back to browser downloads", async () => {
  const save = vi.fn(async () => "saved" as const);
  await expect(exportLocalSource("test.c", "text", null, save)).resolves.toBe(
    true,
  );
  expect(save).toHaveBeenCalledWith("test.c", "text", null);
  await expect(
    exportLocalSource("test.c", "text", null, async () => "cancelled"),
  ).resolves.toBe(false);
  await expect(
    exportLocalSource("test.c", "text", null, async () => {
      throw new Error("disk full");
    }),
  ).rejects.toThrow("disk full");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("keeps an early close on the same tab and ignores stale view cleanup", async () => {
  vi.useFakeTimers();
  const ref: WorkbenchCloseRef = { current: null };
  const other: WorkbenchCloseRef = { current: null };
  const pending = waitForCloseRequest(ref);
  registerCloseRequest(other, vi.fn());
  expect(ref.ready).toBeDefined();
  const stale = registerCloseRequest(ref, vi.fn());
  await pending;
  expect(vi.getTimerCount()).toBe(0);
  const live = vi.fn();
  const remove = registerCloseRequest(ref, live);
  stale();
  await waitForCloseRequest(ref);
  expect(ref.current).toBe(live);
  remove();
  expect(ref.current).toBeNull();
});
it("expires an early close without invoking a late handler", async () => {
  vi.useFakeTimers();
  const ref: WorkbenchCloseRef = { current: null };
  const pending = waitForCloseRequest(ref);
  await vi.runAllTimersAsync();
  await pending;
  expect(ref.ready).toBeUndefined();
  expect(ref.current).toBeNull();
  const late = vi.fn();
  registerCloseRequest(ref, late);
  expect(late).not.toHaveBeenCalled();
});
it("quit needs two presses, expiry and blur reset it; disposal removes both listeners", async () => {
  vi.useFakeTimers();
  const events = new EventTarget();
  vi.stubGlobal("window", events);
  const f = fixture(),
    hint = vi.fn();
  let quit = () => {};
  const offQuit = vi.fn();
  f.transport.listenQuit = vi.fn(async (callback) => {
    quit = callback;
    return offQuit;
  });
  const dispose = await installWorkbenchClose(
    f.request,
    f.error,
    f.transport,
    hint,
  );
  quit();
  expect(hint).toHaveBeenLastCalledWith("再次按下 ⌘Q 退出（2 秒内）");
  expect(f.request).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  expect(hint).toHaveBeenLastCalledWith("");
  quit();
  expect(f.request).not.toHaveBeenCalled();
  events.dispatchEvent(new Event("blur"));
  quit();
  expect(f.request).not.toHaveBeenCalled();
  quit();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.request).toHaveBeenCalledOnce();
  expect(f.transport.confirm).not.toHaveBeenCalled();
  // Cancellation leaves native exit unauthorized. A new pair can retry.
  quit();
  quit();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.request).toHaveBeenCalledTimes(2);
  f.request.mock.calls[1][0]();
  expect(f.transport.confirm).toHaveBeenCalledOnce();
  dispose();
  quit();
  f.event();
  expect(offQuit).toHaveBeenCalledOnce();
  expect(f.unlisten).toHaveBeenCalledOnce();
  expect(f.request).toHaveBeenCalledTimes(2);
});
it("a failed quit subscription never signals native ready and removes close listener", async () => {
  const f = fixture();
  f.transport.listenQuit = vi.fn(async () => {
    throw new Error("listener failed");
  });
  await expect(
    installWorkbenchClose(f.request, f.error, f.transport),
  ).rejects.toThrow("listener failed");
  expect(f.transport.ready).not.toHaveBeenCalled();
  expect(f.unlisten).toHaveBeenCalledOnce();
  f.event();
  expect(f.request).not.toHaveBeenCalled();
});

it.each([
  "native/cross/src-tauri/tauri.conf.json",
  "src-tauri/tauri.conf.json",
])("%s leaves drag/drop to the shared DOM confirmation flow", (filename) => {
  const config = JSON.parse(
    readFileSync(new URL(`../../${filename}`, import.meta.url), "utf8"),
  );
  expect(config.app.windows[0].dragDropEnabled).toBe(false);
});
