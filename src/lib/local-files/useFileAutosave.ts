import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { FileAutosaveMode, FileSaveSchedule } from "./file-autosave";

interface Options {
  schedule: FileSaveSchedule;
  baseRef: RefObject<object>;
  mode: FileAutosaveMode;
  seconds: number;
  selected: boolean;
  dirty: boolean;
  saving: boolean;
  source: string;
  pending: boolean;
  blocked: boolean;
  canFlush(): boolean;
  save(onFailure: (message: string) => void): Promise<boolean>;
}

/** File identity is represented by a per-document schedule. Only an actual
 * editor input arms it. A tab being hidden for a tool or close review is
 * distinct from selecting another document. */
export function useFileAutosave({
  schedule, baseRef, mode, seconds, selected, dirty, saving, source, pending, blocked, canFlush, save,
}: Options) {
  const previous = useRef({ selected, schedule });
  const running = useRef<Promise<boolean>>();
  const [saved, setSaved] = useState(false);
  const [blurRequest, setBlurRequest] = useState(0);
  const [issue, setIssue] = useState<{ base: object | null; message: string }>();
  const failure = issue?.base === baseRef.current ? issue.message : "";
  useEffect(() => {
    if (issue && !failure) setIssue(undefined);
  }, [issue, failure]);

  // Changing the trigger should not publish an older unsaved edit.
  useLayoutEffect(() => schedule.reset(), [schedule, mode]);

  // A window can lose focus in the same turn as the first keystroke,
  // before React has committed dirty=true. Record the event immediately.
  useLayoutEffect(() => {
    if (mode !== "blur" || !selected || blocked || failure) return;
    const blur = () => {
      if (schedule.request("blur")) setBlurRequest(value => value + 1);
    };
    window.addEventListener("blur", blur);
    return () => window.removeEventListener("blur", blur);
  }, [blocked, failure, mode, schedule, selected]);

  useEffect(() => {
    if (!saved) return;
    if (dirty) { setSaved(false); return; }
    const timer = window.setTimeout(() => setSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [dirty, saved]);

  useEffect(() => {
    const switched = previous.current.schedule === schedule && previous.current.selected && !selected;
    previous.current = { selected, schedule };
    // An undo to the old baseline during a write becomes a new edit once
    // that write succeeds. Keep its schedule until the receipt arrives.
    if (mode === "off" || (!dirty && !saving)) {
      schedule.reset();
      return;
    }
    if (blocked || failure) return;
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      const wait = schedule.wait(mode, seconds);
      if (wait === undefined || saving) return;
      if (wait > 0 || !canFlush() || running.current) {
        timer = window.setTimeout(check, wait || 200);
        return;
      }
      // save reads the latest projection and consumes the schedule before
      // the first await, so typing during I/O arms a separate save.
      const fail = (message: string) => setIssue({ base: baseRef.current, message });
      const task = save(fail).then(clean => {
        if (clean) setSaved(true);
        return clean;
      }).catch(cause => {
        fail(String(cause));
        return false;
      }).finally(() => { running.current = undefined; });
      running.current = task;
    };
    if (mode === "tab" && switched) schedule.request("tab");
    check();
    return () => window.clearTimeout(timer);
  }, [baseRef, blocked, blurRequest, canFlush, dirty, failure, mode, pending, save, saving, schedule, seconds, selected, source]);

  return { saved, failure, running };
}
