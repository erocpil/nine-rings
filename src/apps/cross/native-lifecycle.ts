import { createQuitConfirmation, QUIT_CONFIRMATION_MS } from "../../lib/quit-confirmation";
export function hasWorkbenchModal() {
  return Array.from(document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]'))
    .some(element => element.getClientRects().length > 0);
}

export type WorkbenchDiscardEdits = () => Promise<void>;
// Disk edits are discarded only after every affected tab has been confirmed.
// The "discard" decision still refers to deleting an untitled native document.
export type WorkbenchCloseDecision = "keep" | "discard" | WorkbenchDiscardEdits;
export type WorkbenchCloseStatus = "save" | "untitled" | "conflict" | "readonly" | "waiting";
export type WorkbenchCloseAction = "save" | "draft";
export type WorkbenchCloseProof = () => boolean;
export interface CloseComparison {
  source: string;
  disk: string;
  overwrite?: () => Promise<WorkbenchCloseProof>;
}
export interface WorkbenchDiscardPlan {
  decision: "discard" | WorkbenchDiscardEdits;
  valid: WorkbenchCloseProof;
}
export type WorkbenchCloseRequest = ((
  afterLeave?: (decision: WorkbenchCloseDecision) => void,
  allowDiscard?: boolean,
  reason?: "replace" | { prepared: WorkbenchCloseProof },
) => void) & {
  batch?: {
    inspect(): WorkbenchCloseStatus | null;
    /** Settles a clean, idle tab and proves it stays clean; null otherwise. */
    prepareClean?(): Promise<WorkbenchCloseProof | null>;
    planDiscard(): WorkbenchDiscardPlan;
    compare(): Promise<CloseComparison>;
    prepare(action: WorkbenchCloseAction, target?: import("./buffer-documents").BufferTarget): Promise<WorkbenchCloseProof>;
  };
};

// A tab is visible before its lazy view has read the native buffer. A pending
// Close belongs to that tab's ref, even if the selected tab changes meanwhile.
export interface WorkbenchCloseRef {
  current: WorkbenchCloseRequest | null;
  ready?: () => void;
}
export function registerCloseRequest(ref: WorkbenchCloseRef, request: WorkbenchCloseRequest) {
  ref.current = request;
  ref.ready?.();
  return () => { if (ref.current === request) ref.current = null; };
}
export function waitForCloseRequest(ref: WorkbenchCloseRef) {
  if (ref.current) return Promise.resolve();
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      delete ref.ready;
      resolve();
    };
    // Close requests are serialized by the window. A stalled load must
    // release the window without authorizing any removal.
    const timer = setTimeout(finish, 3000);
    ref.ready = finish;
  });
}

export interface WorkbenchCloseTransport {
  listen(request: () => void): Promise<() => void>;
  listenQuit?(request: () => void): Promise<() => void>;
  ready(): Promise<void>;
  confirm(): Promise<void>;
}
/** Actual exit never bypasses the active source host's leave decision; hiding keeps it mounted. */
export async function installWorkbenchClose(
  request: (confirm: () => void) => void,
  onError: (cause: unknown) => void,
  transport?: WorkbenchCloseTransport,
  onHint: (message: string) => void = () => {},
) {
  const port = transport ?? {
    async listen(callback) { const { listen } = await import("@tauri-apps/api/event"); return listen("workbench:request-close", callback); },
    async listenQuit(callback) { const { listen } = await import("@tauri-apps/api/event"); return listen("workbench:confirm-quit", callback); },
    async ready() { const { invoke } = await import("@tauri-apps/api/core"); await invoke("workbench_ready"); },
    async confirm() { const { invoke } = await import("@tauri-apps/api/core"); await invoke("workbench_confirm_close"); },
  } satisfies WorkbenchCloseTransport;
  let active = true;
  const unlisten = await port.listen(() => {
    if (!active) return;
    request(() => { if (active) void port.confirm().catch(onError); });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => { clearTimeout(timer); onHint(""); };
  const confirmation = createQuitConfirmation({
    hint: () => { onHint("再次按下 ⌘Q 退出（2 秒内）"); clearTimeout(timer); timer = setTimeout(clear, QUIT_CONFIRMATION_MS); },
    clear,
    save: async () => {},
    // The source host remains responsible for save/discard/cancel and job guards.
    quit: async () => { if (active) request(() => { if (active) void port.confirm().catch(onError); }); },
    error: onError,
  });
  const reset = () => { confirmation.reset(); clear(); };
  let unlistenQuit: (() => void) | undefined;
  try {
    unlistenQuit = await port.listenQuit?.(() => { if (active) void confirmation.request(); });
    await port.ready();
  } catch (cause) { active = false; unlisten(); unlistenQuit?.(); clear(); throw cause; }
  const focusEvents = typeof window === "undefined" ? undefined : window;
  focusEvents?.addEventListener("blur", reset);
  return () => { active = false; unlisten(); unlistenQuit?.(); focusEvents?.removeEventListener("blur", reset); clear(); };
}
