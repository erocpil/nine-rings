import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  observeFileChanges,
  subscribeNativeFileChanges,
} from "../../src/lib/local-files/file-watch";

type Notice = { id: string; reset: boolean };
const tauri = vi.hoisted(() => ({
  dispatch: vi.fn<(event: { payload: Notice[] }) => void>(),
  listen: vi.fn(),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen: tauri.listen }),
}));

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("observeFileChanges", () => {
  it("revalidates at registration and after changes, then binds again after a reset", async () => {
    const invalidate = vi.fn();
    const subscriptions: {
      signal: AbortSignal;
      notify: (reset: boolean) => void;
    }[] = [];
    const subscribe = vi.fn(async (signal, notify) => {
      subscriptions.push({ signal, notify });
      return true;
    });
    const watch = observeFileChanges(subscribe, invalidate);
    watch.ensure();
    watch.ensure();
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(watch.active).toBe(false);
    await flush();
    expect(watch.active).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(1);
    subscriptions[0].notify(false);
    expect(invalidate).toHaveBeenCalledTimes(2);
    subscriptions[0].notify(true);
    expect(watch.active).toBe(false);
    expect(subscriptions[0].signal.aborted).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(3);
    subscriptions[0].notify(false);
    expect(invalidate).toHaveBeenCalledTimes(3);
    watch.ensure();
    await flush();
    expect(watch.active).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(4);
    watch.stop();
    expect(subscriptions[1].signal.aborted).toBe(true);
    watch.ensure();
    expect(subscribe).toHaveBeenCalledTimes(2);
  });

  it("lets safety polling retry a failed or unsupported backend", async () => {
    const subscribe = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("backend down"))
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const invalidate = vi.fn();
    const watch = observeFileChanges(subscribe, invalidate);
    for (let attempt = 0; attempt < 3; attempt++) {
      watch.ensure();
      await flush();
      expect(watch.active).toBe(attempt === 2);
    }
    expect(invalidate).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it("ignores late completion after disposal", async () => {
    const invalidate = vi.fn();
    const watch = observeFileChanges(async () => true, invalidate);
    watch.ensure();
    watch.stop();
    await flush();
    expect(watch.active).toBe(false);
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("native watch subscription", () => {
  beforeEach(() => {
    tauri.listen.mockImplementation((_event, dispatch) => {
      tauri.dispatch = dispatch;
      return Promise.resolve(() => {});
    });
  });

  it("filters subscriptions by opaque id and releases canceled registrations", async () => {
    const controller = new AbortController();
    const notify = vi.fn();
    const unregister = vi.fn(async () => {});
    let id = "";
    const active = subscribeNativeFileChanges(
      controller.signal,
      notify,
      async (watchId) => {
        id = watchId;
      },
      unregister,
    );
    expect(await active).toBe(true);
    tauri.dispatch({
      payload: [
        { id: "another", reset: false },
        { id, reset: false },
      ],
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith(false);
    controller.abort();
    expect(unregister).toHaveBeenCalledExactlyOnceWith(id);
    tauri.dispatch({ payload: [{ id, reset: true }] });
    expect(notify).toHaveBeenCalledTimes(1);

    const canceled = new AbortController();
    let doomed = "";
    const pending = subscribeNativeFileChanges(
      canceled.signal,
      notify,
      async (watchId) => {
        doomed = watchId;
        canceled.abort();
      },
      unregister,
    );
    expect(await pending).toBe(false);
    expect(unregister).toHaveBeenLastCalledWith(doomed);
    tauri.dispatch({ payload: [{ id: doomed, reset: false }] });
    expect(notify).toHaveBeenCalledTimes(1);
  });
});
