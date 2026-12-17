export const FILE_WATCH_SAFETY_MS = 30_000;
const REGISTRATION_TIMEOUT_MS = 15_000;
const DIAGNOSTIC_KEY = "nr:file-watch-events";
type WatchEvent = "registration" | "limit" | "mount" | "timeout" | "rescan" | "reset" | "restored";

// Keep only recent transitions for this window. Raw native errors can include
// filenames and grant details, and must never become diagnostic payloads.
function recordWatchEvent(cause: WatchEvent) {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(DIAGNOSTIC_KEY) ?? "[]");
    const events = Array.isArray(parsed) ? parsed.slice(-23) : [];
    const at = Date.now();
    const previous = events[events.length - 1];
    if (previous?.cause === cause && at - previous.at < 5000) return;
    sessionStorage.setItem(DIAGNOSTIC_KEY, JSON.stringify([...events, { at, cause }]));
  } catch { /* Storage is optional. */ }
}

function watchFailure(error: unknown): WatchEvent {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/OS file watch limit reached|文件监听数量已达上限|too many open files/i.test(message)) return "limit";
  if (message.includes("此文件系统使用定期检查")) return "mount";
  return "registration";
}

export type SubscribeFileChanges = (
  signal: AbortSignal,
  notify: (reset: boolean) => void,
) => Promise<boolean>;

type WatchNotice = { id: string; reset: boolean; rescan?: boolean };
const watchers = new Map<string, (reset: boolean) => void>();
let listening: Promise<void> | undefined;

async function startListener() {
  let expired = false;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new Error("File event listener timed out"));
    }, REGISTRATION_TIMEOUT_MS);
  });
  const listen = async () => {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const unlisten = await getCurrentWebviewWindow().listen<WatchNotice[]>("nr:local-files-changed", ({ payload }) => {
      if (expired || !Array.isArray(payload)) return;
      for (const notice of payload) {
        if (!notice || typeof notice.id !== "string" || typeof notice.reset !== "boolean") continue;
        const notify = watchers.get(notice.id);
        if (notify && notice.reset) recordWatchEvent(notice.rescan === true ? "rescan" : "reset");
        notify?.(notice.reset);
      }
    });
    if (expired) unlisten();
  };
  try {
    await Promise.race([listen(), timeout]);
  } catch (error) {
    listening = undefined;
    throw error;
  } finally {
    clearTimeout(timer!);
  }
}

/** Listen before subscribing and release the backend even if cancellation wins the registration race. */
export async function subscribeNativeFileChanges(
  signal: AbortSignal,
  notify: (reset: boolean) => void,
  register: (watchId: string) => Promise<void | boolean>,
  unregister: (watchId: string) => Promise<void>,
): Promise<boolean> {
  await (listening ??= startListener());
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  watchers.set(id, notify);
  const release = () => { void unregister(id).catch(() => {}); };
  const detach = () => {
    watchers.delete(id);
    // The host may have registered a route even if its reply never arrives.
    release();
  };
  signal.addEventListener("abort", detach, { once: true });
  let registered = false;
  try {
    if (await register(id) === false) return false;
    registered = true;
    if (signal.aborted) return false;
    return true;
  } finally {
    if (signal.aborted || !registered) {
      signal.removeEventListener("abort", detach);
      watchers.delete(id);
      // A registration racing an earlier unwatch may have completed after it.
      if (registered) release();
    }
  }
}

/** A failed or invalidated subscription can be re-established by the same safety poll. */
export function observeFileChanges(subscribe: SubscribeFileChanges, invalidate: () => void) {
  let controller: AbortController | undefined;
  let active = false;
  let stopped = false;
  let lastActivity = 0;
  let retryAt = 0;
  let failures = 0;
  let recovering = false;
  // Stagger renewals for expanded trees. No per-file timers or health IPC.
  const silentLimit = (10 + Math.random() * 2) * 60_000;
  const clear = () => {
    active = false;
    controller?.abort();
    controller = undefined;
  };
  const failed = (cause: WatchEvent) => {
    clear();
    recovering = true;
    recordWatchEvent(cause);
    retryAt = performance.now() + Math.min(60_000, 3000 * 2 ** Math.min(failures++, 5));
  };
  return {
    get active() { return active; },
    ensure() {
      const now = performance.now();
      if (stopped || now < retryAt) return;
      if (controller) {
        if (!active) {
          if (now - lastActivity >= REGISTRATION_TIMEOUT_MS) failed("timeout");
          return;
        }
        // A lost reset can leave a route looking healthy indefinitely.
        if (now - lastActivity < silentLimit) return;
        clear();
      }
      lastActivity = now;
      const attempt = controller = new AbortController();
      const notify = (reset: boolean) => {
        if (attempt.signal.aborted) return;
        lastActivity = performance.now();
        if (reset) { recovering = true; clear(); }
        invalidate();
      };
      const register = async () => {
        let available: boolean;
        try {
          available = await subscribe(attempt.signal, notify);
        } catch (error) {
          if (!attempt.signal.aborted) failed(watchFailure(error));
          return;
        }
        if (attempt.signal.aborted) return;
        if (available) {
          failures = 0;
          if (recovering) recordWatchEvent("restored");
          recovering = false;
          lastActivity = performance.now();
          active = true;
          // Catch changes between the initial read and watch registration.
          invalidate();
        } else clear();
      };
      void register();
    },
    stop() {
      stopped = true;
      clear();
    },
  };
}
