import { useEffect, useLayoutEffect, useRef } from "react";
import { FILE_WATCH_SAFETY_MS, observeFileChanges, type SubscribeFileChanges } from "../lib/local-files/file-watch";
import {
  sameLocalFileFingerprint,
  type LocalFileFingerprint,
  type LocalFileSnapshot,
} from "../lib/local-files/file-model";

interface RevisionCheck<Snapshot extends LocalFileFingerprint & { revision: string }> {
  identity: string;
  enabled: boolean;
  background?: boolean;
  watch?: { key: string; subscribe: SubscribeFileChanges };
  baseline(): Snapshot | null;
  canCheck(): boolean;
  /** Null identifies a static snapshot. Omit stat for files with only a read capability. */
  stat?(): Promise<LocalFileFingerprint | null>;
  read(): Promise<Snapshot>;
  onChecked(
    change: Snapshot | null,
    baseline: Snapshot,
  ): void;
  onError(cause: unknown): void;
}

// Serialize background reads so many open tabs cannot start a burst of file I/O.
let backgroundChecks = Promise.resolve();
function enqueueBackgroundCheck(check: () => Promise<void>) {
  backgroundChecks = backgroundChecks.then(check, check);
}

/** Check the disk revision without taking ownership of the editor buffer. */
export function useLocalFileRevisionCheck<Snapshot extends LocalFileFingerprint & { revision: string } = LocalFileSnapshot>(options: RevisionCheck<Snapshot>) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const { identity, enabled, background } = options;
  const watchKey = options.watch?.key;
  const watchRef = useRef<ReturnType<typeof observeFileChanges>>();
  const onWatch = useRef(() => {});

  useEffect(() => {
    if (!enabled || watchKey === undefined) return;
    const watch = observeFileChanges(
      (signal, notify) => latest.current.watch?.subscribe(signal, notify) ?? Promise.resolve(false),
      () => onWatch.current(),
    );
    watchRef.current = watch;
    return () => {
      watch.stop();
      watchRef.current = undefined;
    };
  }, [identity, enabled, watchKey]);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let checking = false;
    let queuedFullCheck = false;
    let wakePending = false;
    let retry: number | undefined;
    let lastRead = 0;
    let deferredDownload = false;
    let observed: { baselineRevision: string; fingerprint: LocalFileFingerprint } | undefined;

    const canCheck = () =>
      live &&
      latest.current.enabled &&
      latest.current.identity === identity &&
      document.visibilityState !== "hidden" &&
      latest.current.canCheck();

    const check = async (full = false) => {
      const baseline = latest.current.baseline();
      if (!baseline || !canCheck()) {
        if (wakePending && retry === undefined && document.visibilityState !== "hidden" && document.hasFocus()) {
          retry = window.setTimeout(() => { retry = undefined; schedule(true); }, 400);
        }
        return;
      }
      if (checking) {
        if (full) queuedFullCheck = true;
        return;
      }
      checking = true;
      const fromEvent = wakePending;
      full ||= fromEvent;
      wakePending = false;
      const applicable = () =>
        canCheck() && latest.current.baseline() === baseline;
      try {
        const fingerprint = await latest.current.stat?.();
        if (!applicable() || fingerprint === null) return;
        // A focus change or native event isn't consent to fetch cloud data.
        // Keep the old baseline and any pending conflict until a real read.
        if (fingerprint?.downloadRequired) {
          deferredDownload = true;
          return;
        }
        const previous = observed?.baselineRevision === baseline.revision ? observed.fingerprint : baseline;
        const metadataChanged = fingerprint && !sameLocalFileFingerprint(fingerprint, previous);
        if (!full && !deferredDownload && !metadataChanged && Date.now() - lastRead < 15_000) return;
        const next = await latest.current.read();
        if (!applicable()) return;
        const { size, modifiedMs, fileIdentity, changeStamp } = next;
        observed = { baselineRevision: baseline.revision, fingerprint: { size, modifiedMs, fileIdentity, changeStamp } };
        lastRead = Date.now();
        deferredDownload = false;
        latest.current.onChecked(
          next.revision === baseline.revision ? null : next,
          baseline,
        );
      } catch (cause) {
        if (applicable()) latest.current.onError(cause);
      } finally {
        checking = false;
        if (queuedFullCheck || (fromEvent && canCheck() && latest.current.baseline() !== baseline)) {
          queuedFullCheck = false;
          schedule(true);
        }
      }
    };

    let pending: number | undefined;
    let queued = false;
    let requestedFull = false;
    const schedule = (full: boolean) => {
      if (!background) { void check(full); return; }
      requestedFull ||= full;
      if (pending !== undefined || queued) return;
      pending = window.setTimeout(() => {
        pending = undefined;
        queued = true;
        enqueueBackgroundCheck(async () => {
          queued = false;
          const fullCheck = requestedFull;
          requestedFull = false;
          if (document.hasFocus()) await check(fullCheck);
        });
      }, 350);
    };
    onWatch.current = () => { wakePending = true; schedule(true); };
    const resume = () => {
      watchRef.current?.ensure();
      schedule(true);
    };
    const activation = window.setTimeout(() => {
      if (document.hasFocus()) resume();
    }, 0);
    let lastSafety = Date.now();
    const timer = window.setInterval(() => {
      const watch = watchRef.current;
      if (watch) {
        if (document.visibilityState !== "hidden") watch.ensure();
        if (watch.active && !wakePending && Date.now() - lastSafety < FILE_WATCH_SAFETY_MS) return;
      }
      lastSafety = Date.now();
      schedule(false);
    }, background ? 5000 : 3000);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      live = false;
      onWatch.current = () => {};
      window.clearTimeout(retry);
      window.clearTimeout(activation);
      window.clearTimeout(pending);
      window.clearInterval(timer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [identity, enabled, background, watchKey]);
}
