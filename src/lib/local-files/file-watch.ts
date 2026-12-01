export const FILE_WATCH_SAFETY_MS = 30_000;

export type SubscribeFileChanges = (
  signal: AbortSignal,
  notify: (reset: boolean) => void,
) => Promise<boolean>;

type WatchNotice = { id: string; reset: boolean };
const watchers = new Map<string, (reset: boolean) => void>();
let listening: Promise<unknown> | undefined;

function listenForFileChanges() {
  return listening ??= import("@tauri-apps/api/webviewWindow").then(({ getCurrentWebviewWindow }) =>
    getCurrentWebviewWindow().listen<WatchNotice[]>("nr:local-files-changed", ({ payload }) => {
      if (!Array.isArray(payload)) return;
      for (const notice of payload) {
        if (notice && typeof notice.id === "string" && typeof notice.reset === "boolean") watchers.get(notice.id)?.(notice.reset);
      }
    }),
  ).catch(error => { listening = undefined; throw error; });
}

/** Listen before subscribing and release the backend even if cancellation wins the registration race. */
export async function subscribeNativeFileChanges(
  signal: AbortSignal,
  notify: (reset: boolean) => void,
  register: (watchId: string) => Promise<void | boolean>,
  unregister: (watchId: string) => Promise<void>,
): Promise<boolean> {
  await listenForFileChanges();
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  watchers.set(id, notify);
  const detach = () => { watchers.delete(id); };
  signal.addEventListener("abort", detach, { once: true });
  let registered = false;
  try {
    if (await register(id) === false) return false;
    registered = true;
    if (signal.aborted) return false;
    signal.addEventListener("abort", () => { void unregister(id).catch(() => {}); }, { once: true });
    return true;
  } finally {
    if (signal.aborted || !registered) {
      signal.removeEventListener("abort", detach);
      detach();
      if (registered) void unregister(id).catch(() => {});
    }
  }
}

/** A failed or invalidated subscription can be re-established by the same safety poll. */
export function observeFileChanges(subscribe: SubscribeFileChanges, invalidate: () => void) {
  let controller: AbortController | undefined;
  let active = false;
  let stopped = false;
  const clear = () => {
    active = false;
    controller?.abort();
    controller = undefined;
  };
  return {
    get active() { return active; },
    ensure() {
      if (controller || stopped) return;
      const attempt = controller = new AbortController();
      void subscribe(attempt.signal, reset => {
        if (attempt.signal.aborted) return;
        if (reset) clear();
        invalidate();
      }).then(available => {
        if (attempt.signal.aborted) return;
        if (available) {
          active = true;
          // Catch changes between the initial read and watch registration.
          invalidate();
        } else clear();
      }).catch(() => {
        if (!attempt.signal.aborted) clear();
      });
    },
    stop() {
      stopped = true;
      clear();
    },
  };
}
