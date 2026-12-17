import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  observeFileChanges,
  subscribeNativeFileChanges,
  type SubscribeFileChanges,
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
  afterEach(() => vi.restoreAllMocks());

  it("retires a stalled attempt and renews a silent route even if its reset was lost", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let release!: (available: boolean) => void;
    const subscribe = vi.fn<SubscribeFileChanges>().mockResolvedValue(true);
    subscribe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const invalidate = vi.fn();
    const watch = observeFileChanges(subscribe, invalidate);
    watch.ensure();
    const [first, late] = subscribe.mock.calls[0];
    now = 14_000;
    watch.ensure();
    expect(first.aborted).toBe(false);
    now = 16_000;
    watch.ensure();
    expect(first.aborted).toBe(true);
    now += 5000;
    watch.ensure();
    await flush();
    release(true);
    late(true);
    await flush();
    expect(watch.active).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(1);
    const [second, notify] = subscribe.mock.calls[1];
    now += 9 * 60_000;
    notify(false);
    now += 4 * 60_000;
    watch.ensure();
    expect(second.aborted).toBe(false);
    now += 12 * 60_000;
    watch.ensure();
    await flush();
    expect(second.aborted).toBe(true);
    expect(watch.active).toBe(true);
    expect(subscribe).toHaveBeenCalledTimes(3);
    expect(invalidate).toHaveBeenCalledTimes(3);
    watch.stop();
  });

  it("backs off repeated failures without suppressing polling or disclosing paths", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const stored = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: stored.get.bind(stored),
      setItem: stored.set.bind(stored),
    });
    try {
      const subscribe = vi
        .fn<() => Promise<boolean>>()
        .mockRejectedValueOnce(
          new Error("OS file watch limit reached. /private/name"),
        )
        .mockRejectedValueOnce(new Error("此文件系统使用定期检查"))
        .mockResolvedValue(true);
      const watch = observeFileChanges(subscribe, vi.fn());
      for (const elapsed of [0, 3000, 6000]) {
        now = elapsed;
        watch.ensure();
        await flush();
        expect(watch.active).toBe(false);
      }
      expect(subscribe).toHaveBeenCalledTimes(2);
      now = 10_000;
      watch.ensure();
      await flush();
      expect(watch.active).toBe(true);
      const log = [...stored.values()].join("");
      expect(log).toContain("limit");
      expect(log).toContain("mount");
      expect(log).toContain("restored");
      expect(log).not.toContain("private");
      watch.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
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
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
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
      now += 5000;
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

  it("replaces a stalled window listener and detaches its late reply", async () => {
    vi.resetModules();
    const { subscribeNativeFileChanges: subscribe } =
      await import("../../src/lib/local-files/file-watch");
    const unlisten = vi.fn();
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      tauri.listen.mockImplementationOnce(() => {
        resolve();
        return new Promise((accept) => {
          release = () => accept(unlisten);
        });
      });
    });
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const register = vi.fn(async () => {});
      const stop = vi.fn(async () => {});
      const listen = () =>
        subscribe(controller.signal, vi.fn(), register, stop);
      const waiting = expect(listen()).rejects.toThrow("timed out");
      await started;
      await vi.advanceTimersByTimeAsync(15_000);
      await waiting;
      expect(register).not.toHaveBeenCalled();
      expect(await listen()).toBe(true);
      release();
      await flush();
      expect(unlisten).toHaveBeenCalledTimes(1);
      controller.abort();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores malformed notices, keeps bounded reset reasons, and tolerates cleanup failures", async () => {
    let history = "[]";
    vi.stubGlobal("sessionStorage", {
      getItem: () => history,
      setItem: (_: string, value: string) => {
        history = value;
      },
    });
    try {
      const controller = new AbortController();
      let id = "";
      const notify = vi.fn();
      const unregister = vi.fn(async () => {
        throw new Error("gone");
      });
      await subscribeNativeFileChanges(
        controller.signal,
        notify,
        async (key) => {
          id = key;
        },
        unregister,
      );
      tauri.dispatch({ payload: null as never });
      tauri.dispatch({ payload: [{ id, reset: 1 } as never] });
      for (let i = 0; i < 30; i++) {
        const notice = { id, reset: true, rescan: i % 2 === 0 };
        tauri.dispatch({ payload: [notice, notice] });
      }
      expect(notify).toHaveBeenCalledTimes(60);
      expect(JSON.parse(history)).toHaveLength(24);
      expect(history).toContain("rescan");
      expect(history).not.toContain(id);
      controller.abort();
      expect(unregister).toHaveBeenCalledExactlyOnceWith(id);
      await flush();
    } finally {
      vi.unstubAllGlobals();
    }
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
