import { useCallback, useEffect, useId, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import type { BrowserWorkspaceHost } from "../lib/local-files/browser-workspace-contract";
import { browserJobSettled } from "../lib/local-files/browser-queue-core";
import { fileSegments, type FileNode } from "../lib/local-files/file-model";

interface Rename {
  scope: string;
  rootId: string;
  rootName: string;
  item: FileNode;
  value: string;
  error?: string;
  job?: number;
  blocked?: boolean;
}

export function useInlineFileRename(queue: BrowserWorkspaceHost["queue"], scope: string, focusRow: (entry: Rename) => void) {
  const [state, setState] = useState<Rename>();
  const entry = state && state.scope === scope && scope ? state : undefined;
  const errorId = useId();
  const focus = useRef(focusRow);
  focus.current = focusRow;
  const click = useRef<{ key: string; time: number }>();
  const mouse = useRef(false);
  const pending = useRef<number>();
  useEffect(() => {
    click.current = undefined;
    setState(current => current?.scope !== scope && current?.job === undefined ? undefined : current);
  }, [scope]);
  const start = (rootId: string, rootName: string, item: FileNode) => {
    if (!scope || pending.current !== undefined) return false;
    click.current = undefined;
    setState({ scope, rootId, rootName, item, value: item.name });
    return true;
  };
  const pointerDown = (event: PointerEvent) => {
    mouse.current = event.pointerType === "mouse";
    if (!mouse.current) click.current = undefined;
  };
  const clickedNameAgain = (event: MouseEvent, key: string) => {
    const previous = click.current;
    const singleClick = mouse.current && event.detail === 1 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    click.current = singleClick ? { key: JSON.stringify([scope, key]), time: event.timeStamp } : undefined;
    const elapsed = event.timeStamp - (previous?.time ?? event.timeStamp);
    return Boolean(singleClick && previous?.key === click.current?.key && elapsed >= 400 && elapsed <= 2000
      && event.target instanceof Element && event.target.closest("[data-file-rename-name]"));
  };
  const dismiss = (value: Rename) => {
    setState(undefined);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) focus.current(value);
    });
  };
  // An outside press owns its own focus and may start another action. Only
  // Escape and explicit completion should try to return focus to the row.
  const cancelOutside = useCallback(() => {
    if (pending.current !== undefined) return;
    click.current = undefined;
    setState(current => current?.job === undefined ? undefined : current);
  }, []);
  const change = (value: string) => setState(current => current && { ...current, value, error: undefined });
  const submit = () => {
    if (!entry || entry.blocked || pending.current !== undefined) return;
    const name = entry.value.trim();
    if (name === entry.item.name) { dismiss(entry); return; }
    try {
      if (fileSegments(name).length !== 1) throw new Error();
    } catch {
      setState({ ...entry, error: "请输入有效的文件或目录名称。" });
      return;
    }
    if (queue.isPaused()) {
      setState({ ...entry, error: "操作队列已暂停，请到操作队列处理后重试。" });
      return;
    }
    const parent = entry.item.id.split("/").slice(0, -1).join("/");
    try {
      const job = queue.enqueue({ kind: "rename", inlineRename: true, rootId: entry.rootId, rootName: entry.rootName,
        parent, nodes: [entry.item.id], targetRootId: entry.rootId, targetRootName: entry.rootName, targetParent: parent }, name);
      pending.current = job;
      setState({ ...entry, job, error: undefined });
    } catch (cause) { setState({ ...entry, error: String(cause) }); }
  };
  useEffect(() => {
    if (state?.job === undefined) return;
    const inspect = () => {
      const job = queue.getSnapshot().find(item => item.id === state.job);
      if (!job || !browserJobSettled(job) || pending.current !== job.id) return;
      pending.current = undefined;
      if (job.progress.completed) {
        setState(undefined);
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) focus.current(state);
        });
      } else if (state.scope === scope) {
        const error = job.progress.skipped ? "同名项目已存在，请更换名称。" : job.error ?? "重命名已停止。";
        setState({ ...state, job: undefined, error, blocked: job.items.some(item => item.status === "uncertain") });
      } else setState(undefined);
    };
    const unsubscribe = queue.subscribe(inspect);
    inspect();
    return unsubscribe;
  }, [queue, scope, state]);
  return { entry, errorId, pointerDown, clickedNameAgain, start, change, submit, cancelOutside,
    cancel: () => { if (entry && entry.job === undefined) dismiss(entry); } };
}
